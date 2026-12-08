//! 字节跳动豆包（Doubao）网页端「工作模式」原生协议适配。
//!
//! 协议出处：`yyydsz/doubao2api`（`internal/doubao/doubao.go`），基于豆包网页端
//! `POST https://www.doubao.com/chat/completion` 抓包核对：
//!
//! - 鉴权：用户登录态 `Cookie` 请求头（配合 `Origin: https://www.doubao.com` 与
//!   `Referer: https://www.doubao.com/chat/`）；
//! - 请求体：`messages[].content_block` 中 `block_type = 10000` 的 `text_block`，
//!   配合 `option.agent_mode = 1`、`conversation_mode = 2`、
//!   `sse_recv_event_options.support_chunk_delta = true`、`model_config.model_item_key`；
//! - SSE 事件：
//!   - `CHUNK_DELTA`：`{"text": "..."}` 正文增量；
//!   - `STREAM_CHUNK`：`patch_op[].patch_value.content_block[]` 中 `block_type = 10000`
//!     为正文回退、`block_type = 10040` 为思考过程（`thinking_block`）；
//!   - `SSE_REPLY_END`：结束信号，含 `msg_finish_attr.brief` 完整回答兜底。

use serde_json::{json, Value};
use uuid::Uuid;

pub const DEFAULT_BOT_ID: &str = "7338286299411103781";
pub const DEFAULT_ORIGIN: &str = "https://www.doubao.com";
const DEFAULT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

/// 豆包内置常用模型 key（用户也可在模型列表中自定义）。
pub const SEED_MODELS: &[&str] = &[
    "doubao-seed-2.0-pro",
    "doubao-seed-2.0-lite",
    "doubao-1.5-thinking-pro",
    "deepseek-r1",
    "deepseek-v3",
];

/// 解析一次豆包 SSE 事件提取出的增量内容。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DoubaoSsePiece {
    pub text: Option<String>,
    pub thinking: Option<String>,
    pub brief: Option<String>,
    pub finished: bool,
}

/// 组装发往 `https://www.doubao.com/chat/completion` 的请求头。
pub fn build_headers(raw_cookie: &str) -> Vec<(String, String)> {
    let cookie = raw_cookie
        .trim()
        .strip_prefix("Cookie:")
        .or_else(|| raw_cookie.trim().strip_prefix("cookie:"))
        .unwrap_or(raw_cookie.trim())
        .trim()
        .to_string();
    vec![
        ("Cookie".into(), cookie),
        ("Origin".into(), DEFAULT_ORIGIN.into()),
        ("Referer".into(), format!("{DEFAULT_ORIGIN}/chat/")),
        ("Accept".into(), "text/event-stream".into()),
        ("User-Agent".into(), DEFAULT_UA.into()),
    ]
}

/// 构造豆包 `/chat/completion` 请求 JSON。
pub fn encode_chat_body(model: &str, prompt_text: &str) -> Value {
    let msg_id = Uuid::new_v4().to_string();
    let block_id = Uuid::new_v4().to_string();
    let unique_key = Uuid::new_v4().to_string();
    let local_conv = format!("local_{}", &Uuid::new_v4().simple().to_string()[..16]);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let model_key = model.trim();

    json!({
        "client_meta": {
            "local_conversation_id": local_conv,
            "conversation_id": "",
            "bot_id": DEFAULT_BOT_ID,
            "last_section_id": "",
            "last_message_index": Value::Null,
        },
        "messages": [
            {
                "local_message_id": msg_id,
                "content_block": [
                    {
                        "block_type": 10000,
                        "content": {
                            "text_block": {
                                "text": prompt_text,
                                "icon_url": "",
                                "icon_url_dark": "",
                                "summary": "",
                            },
                            "pc_event_block": "",
                        },
                        "block_id": block_id,
                        "parent_id": "",
                        "meta_info": [],
                        "append_fields": [],
                    }
                ],
                "message_status": 0,
            }
        ],
        "option": {
            "create_time_ms": now_ms,
            "answer_with_suggest": false,
            "agent_mode": 1,
            "need_deep_think": 10001,
            "unique_key": unique_key,
            "start_seq": 0,
            "need_create_conversation": true,
            "conversation_init_option": { "need_ack_conversation": true },
            "sse_recv_event_options": { "support_chunk_delta": true },
            "support_lazy_fetch_stream": true,
            "is_old_user": true,
            "message_storage_type": 0,
            "conversation_mode": 2,
            "conversation_init_ext": {
                "model_item_key": model_key,
                "reasoning_effort": "medium",
                "mode_id": "0",
            },
            "model_config": {
                "model_item_key": model_key,
                "model_extra_params": {
                    "memory_profile": "256k",
                    "total_window_size": "256k",
                },
            },
            "aggregate_params": {
                "mention_skill_list": "[]",
                "mention_plugin_list": "[]",
                "mention_ext": "[{}]",
                "conversation_mode": "2",
                "mode_id": "0",
                "model_item_key": model_key,
                "agent_mode": "1",
                "reasoning_effort": "medium",
                "provider_id": "",
            },
        },
        "user_context": [],
        "ext": {
            "use_deep_think": "10001",
            "is_finish": "1",
        },
    })
}

/// 解析豆包单条 SSE 事件（`CHUNK_DELTA` / `STREAM_CHUNK` / `SSE_REPLY_END`）。
pub fn parse_sse_event(event: &str, v: &Value) -> DoubaoSsePiece {
    let mut out = DoubaoSsePiece::default();
    match event.trim() {
        "CHUNK_DELTA" => {
            if let Some(t) = v
                .get("text")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                out.text = Some(t.to_string());
            }
        }
        "STREAM_CHUNK" => {
            let mut texts = String::new();
            let mut thinkings = String::new();
            if let Some(ops) = v.get("patch_op").and_then(Value::as_array) {
                for op in ops {
                    let Some(blocks) = op
                        .pointer("/patch_value/content_block")
                        .and_then(Value::as_array)
                    else {
                        continue;
                    };
                    for b in blocks {
                        match b.get("block_type").and_then(Value::as_i64) {
                            Some(10000) => {
                                if let Some(t) = b
                                    .pointer("/content/text_block/text")
                                    .and_then(Value::as_str)
                                {
                                    texts.push_str(t);
                                }
                            }
                            Some(10040) => {
                                let t = b
                                    .pointer("/content/thinking_block/streaming_title")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                                    .or_else(|| {
                                        b.pointer("/content/thinking_block/finish_title")
                                            .and_then(Value::as_str)
                                            .filter(|s| !s.is_empty())
                                    });
                                if let Some(s) = t {
                                    if !thinkings.is_empty() {
                                        thinkings.push('\n');
                                    }
                                    thinkings.push_str(s);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            if !texts.is_empty() {
                out.text = Some(texts);
            }
            if !thinkings.is_empty() {
                out.thinking = Some(thinkings);
            }
        }
        "SSE_REPLY_END" => {
            out.finished = true;
            if let Some(brief) = v
                .pointer("/msg_finish_attr/brief")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                out.brief = Some(brief.to_string());
            }
        }
        _ => {
            // 兼容某些不带 event 名的 CHUNK_DELTA 帧
            if let Some(t) = v
                .get("text")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                out.text = Some(t.to_string());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_doubao_work_mode_request() {
        let body = encode_chat_body("doubao-seed-2.0-pro", "你好，介绍下 Rust");
        assert_eq!(body["option"]["agent_mode"], 1);
        assert_eq!(body["option"]["conversation_mode"], 2);
        assert_eq!(
            body["option"]["model_config"]["model_item_key"],
            "doubao-seed-2.0-pro"
        );
        assert_eq!(
            body["messages"][0]["content_block"][0]["content"]["text_block"]["text"],
            "你好，介绍下 Rust"
        );
    }

    #[test]
    fn parses_chunk_delta_stream_chunk_and_reply_end() {
        let d = parse_sse_event("CHUNK_DELTA", &json!({"text": "Hello"}));
        assert_eq!(d.text.as_deref(), Some("Hello"));
        assert!(!d.finished);

        let sc = parse_sse_event(
            "STREAM_CHUNK",
            &json!({
                "patch_op": [{
                    "patch_value": {
                        "content_block": [
                            {"block_type": 10040, "content": {"thinking_block": {"streaming_title": "思考中"}}},
                            {"block_type": 10000, "content": {"text_block": {"text": "正文"}}}
                        ]
                    }
                }]
            }),
        );
        assert_eq!(sc.thinking.as_deref(), Some("思考中"));
        assert_eq!(sc.text.as_deref(), Some("正文"));

        let end = parse_sse_event(
            "SSE_REPLY_END",
            &json!({"end_type": 1, "msg_finish_attr": {"brief": "完整回答"}}),
        );
        assert!(end.finished);
        assert_eq!(end.brief.as_deref(), Some("完整回答"));
    }

    #[test]
    fn build_headers_strips_cookie_prefix() {
        let h = build_headers("Cookie: sessionid=abc; ttwid=def");
        assert_eq!(h[0], ("Cookie".into(), "sessionid=abc; ttwid=def".into()));
    }
}
