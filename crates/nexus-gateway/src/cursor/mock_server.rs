//! Cursor Connect-RPC 推理服务（将 Cursor 原生请求转译为 Claude / OpenAI / Provider 渠道）。
//!
//! 监听端点：
//! - `POST /cursor/mock/aiserver.v1.InferenceService/Stream`
//! - `POST /cursor/mock/agent.v1.AgentService/Run`
//!
//! 核心机制：
//! 1. 接收并解密 Cursor Connect-RPC 信封与 `InferenceStreamRequest` Protobuf 载荷；
//! 2. 映射为规范化 `ChatRequest`，并按客户端路由配置分发到目标通道（如 Claude Messages / OpenAI）；
//! 3. 逐帧监听上游产生的 `Delta`（文本、思考增量、Thinking 签名），转化为 `InferenceStreamResponse`；
//! 4. 结尾发送携带元数据与 Tool Calls 的信封，并以 `FLAG_END_STREAM` 正常关闭连接。

use super::proto_bridge::{
    encode_end_stream, encode_stream_error, encode_text_part, encode_thinking_part,
    encode_tool_call_part, from_inference_request,
};
use crate::channel::Capability;
use crate::connect::EnvelopeDecoder;
use crate::lane::Outcome;
use crate::normalized::Delta;
use crate::proto::InferenceStreamRequest;
use crate::server::Gateway;
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use prost::Message as _;
use std::sync::Arc;
use tokio::sync::mpsc;

const CONNECT_CONTENT_TYPE: &str = "application/connect+proto";
const CONNECT_VERSION_HEADER: &str = "connect-protocol-version";

/// 处理来自 Cursor IDE 的 Connect-RPC 推理流请求。
pub async fn handle_inference_stream(
    State(gw): State<Arc<Gateway>>,
    _headers: HeaderMap,
    body: Bytes,
) -> Response {
    // 1. 拆解 Connect 信封
    let mut decoder = EnvelopeDecoder::default();
    decoder.push(&body);

    let envelope = match decoder.next_envelope() {
        Ok(Some(env)) => env,
        Ok(None) => {
            return bad_request_response("请求体缺少有效的 Connect-RPC 信封");
        }
        Err(err) => {
            return bad_request_response(&format!("信封解析失败: {err}"));
        }
    };

    // 2. 解码 InferenceStreamRequest Protobuf
    let stream_req = match InferenceStreamRequest::decode(&envelope.data[..]) {
        Ok(req) => req,
        Err(err) => {
            return bad_request_response(&format!("Protobuf 解码失败: {err}"));
        }
    };

    // 3. 转换为规范化请求并按客户端路由解析目标模型
    let mut chat_req = from_inference_request(&stream_req);
    chat_req.model = super::resolve_cursor_custom_model(&gw, &chat_req.model);

    // 4. 选路与门禁检查
    let reg = gw.registry();
    let route = reg.resolve(&chat_req.model, Capability::Chat);
    if let Some(reason) = route.channel.gate.unavailable_reason() {
        return connect_error_response("unavailable", reason);
    }
    if !route.channel.gate.ready() {
        return connect_error_response("resource_exhausted", "所选通道当前没有可用号源");
    }

    // 5. 管道化流式驱动（带首增量前最多 4 账号自动故障切换，对齐 server::relay）
    let (tx, rx) = mpsc::unbounded_channel::<Result<Bytes, std::io::Error>>();

    let lane = Arc::clone(&route.channel.lane);
    let upstream = Arc::clone(&route.channel.upstream);
    let target_model = chat_req.model.clone();

    tokio::spawn(async move {
        const MAX_FAILOVER_ATTEMPTS: usize = 4;
        let mut last_err_msg: Option<String> = None;

        for attempt in 0..MAX_FAILOVER_ATTEMPTS {
            let credential = match lane.acquire(&target_model).await {
                Ok(cred) => cred,
                Err(err) => {
                    let msg = last_err_msg
                        .as_deref()
                        .map(str::to_string)
                        .unwrap_or_else(|| err.to_string());
                    let err_chunk = encode_stream_error("resource_exhausted", &msg);
                    let _ = tx.send(Ok(Bytes::from(err_chunk)));
                    return;
                }
            };

            let emitted_delta = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let emitted_delta_flag = Arc::clone(&emitted_delta);
            let tx_delta = tx.clone();

            // 增量回调：转换为 Connect-RPC 二进制信封并推入下行通道
            let mut on_delta = move |delta: Delta| {
                let chunk_opt = match delta {
                    Delta::Text(text) if !text.is_empty() => Some(encode_text_part(&text)),
                    Delta::Thinking(th) if !th.is_empty() => {
                        Some(encode_thinking_part(&th, None, false))
                    }
                    Delta::ThinkingSignature(sig) if !sig.is_empty() => {
                        Some(encode_thinking_part("", Some(&sig), true))
                    }
                    Delta::RedactedThinking(data) if !data.is_empty() => {
                        Some(encode_thinking_part(&data, None, true))
                    }
                    _ => None,
                };

                if let Some(chunk) = chunk_opt {
                    emitted_delta_flag.store(true, std::sync::atomic::Ordering::Relaxed);
                    let _ = tx_delta.send(Ok(Bytes::from(chunk)));
                }
            };

            let stream_res = tokio::select! {
                r = upstream.stream(&credential, &chat_req, &mut on_delta) => r,
                // Cursor 那头停了：丢掉上游这一轮，别替它跑完白花额度。
                _ = tx.closed() => return,
            };

            match stream_res {
                Ok(completion) => {
                    // 如果产生 Tool Calls，以 ToolCallPart 逐个下发给 Cursor
                    for (idx, tc) in completion.tool_calls.iter().enumerate() {
                        let tool_chunk = encode_tool_call_part(tc, true, Some(idx as i32));
                        let _ = tx.send(Ok(Bytes::from(tool_chunk)));
                    }

                    // 若有未派发的思考签名，补充一帧以保全下一轮上下文
                    if let Some(sig) = completion.thinking_signature.as_deref() {
                        let sig_chunk = encode_thinking_part("", Some(sig), true);
                        let _ = tx.send(Ok(Bytes::from(sig_chunk)));
                    }

                    // 汇报用量与结局
                    lane.report(&credential, &target_model, Outcome::Ok(&completion.usage));

                    // 正常终止帧
                    let end_chunk = encode_end_stream();
                    let _ = tx.send(Ok(Bytes::from(end_chunk)));
                    return;
                }
                Err(err) => {
                    lane.report(&credential, &target_model, Outcome::Err(&err));
                    last_err_msg = Some(err.message.clone());
                    if !emitted_delta.load(std::sync::atomic::Ordering::Relaxed)
                        && attempt + 1 < MAX_FAILOVER_ATTEMPTS
                    {
                        tracing::warn!(
                            attempt = attempt + 1,
                            account = %credential.label,
                            error = %err.message,
                            "Cursor InferenceStream 上游首增量前出错，自动切换下一号源重试"
                        );
                        continue;
                    }
                    let err_chunk = encode_stream_error("internal", &err.message);
                    let _ = tx.send(Ok(Bytes::from(err_chunk)));
                    return;
                }
            }
        }
    });

    let body_stream = tokio_stream::wrappers::UnboundedReceiverStream::new(rx);

    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", CONNECT_CONTENT_TYPE)
        .header(CONNECT_VERSION_HEADER, "1")
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-expose-headers",
            "connect-protocol-version, content-type",
        )
        .body(Body::from_stream(body_stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn bad_request_response(msg: &str) -> Response {
    let err_bytes = encode_stream_error("invalid_argument", msg);
    Response::builder()
        .status(StatusCode::BAD_REQUEST)
        .header("content-type", CONNECT_CONTENT_TYPE)
        .header(CONNECT_VERSION_HEADER, "1")
        .body(Body::from(err_bytes))
        .unwrap_or_else(|_| StatusCode::BAD_REQUEST.into_response())
}

pub fn connect_error_response(code: &str, msg: &str) -> Response {
    let err_bytes = encode_stream_error(code, msg);
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", CONNECT_CONTENT_TYPE)
        .header(CONNECT_VERSION_HEADER, "1")
        .body(Body::from(err_bytes))
        .unwrap_or_else(|_| StatusCode::OK.into_response())
}
