//! Cursor 原生协议透明中继、指纹归一化与 Mesh 全双工出借（Target 1 · Cursor-to-Cursor 本地号池 / 远端 Mesh 直通）。
//!
//! 监听端点：
//! - `ALL /cursor/native/*`（以及经 `--test-backend-url` 直达网关根路径的 `/aiserver.v1.*`、`/agent.v1.*`）
//!
//! 核心机制：
//! 1. **零风控指纹归一化**：从本地 Cursor 通道号池（`RelayLane`）取可用账号，或回退到 `crsr_` 凭证；
//!    统一抹除客户端散乱的机器指纹，按选定账号的静态 `DeviceIdentity` 重新生成 `x-cursor-checksum`、
//!    `x-client-key`、`x-session-id`、`x-cursor-config-version`，彻底防止多人共享或换机触发
//!    `"Too many computers"` 风控封号。
//! 2. **双域名精准路由**：`agent.v1.*` 与 `BackgroundComposerService` 路由至 `https://agent.global.api5.cursor.sh`，
//!    其余 `aiserver.v1.*` 路由至 `https://api2.cursor.sh`。
//! 3. **端到端加密全双工 Mesh 中继**：当用户在接入路由里指定了远端 Mesh 节点（`cursor:mesh:<node_id>`
//!    或 `<peer>/cursor`），本机不持有任何出借方账号凭证，而是通过 `MeshService::open_bidi_remote`
//!    建立 Noise_X 双向加密字节流，由出借方节点从它自己的本地号池取号、归一化指纹并出站。

use crate::headers::RequestNonce;
use crate::identity::DeviceIdentity;
use crate::lane::{Credential, Lane, Outcome};
use crate::normalized::Usage;
use crate::server::Gateway;
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use nexus_mesh::tunnel::{BidiUpstreamResponse, ConsumerBidiEvent};
use reqwest::header::{HeaderName, HeaderValue as ReqHeaderValue};
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

pub const DEFAULT_CURSOR_API2: &str = "https://api2.cursor.sh";
pub const AGENT_GLOBAL_API5: &str = "https://agent.global.api5.cursor.sh";

/// 根据 Connect-RPC 路径选择官方上游主机：`agent.v1.*` 走 `api5`，其余走 `api2`。
pub fn upstream_base_for_path(path_and_query: &str) -> &'static str {
    if path_and_query.contains("agent.v1.") || path_and_query.contains("BackgroundComposerService")
    {
        AGENT_GLOBAL_API5
    } else {
        DEFAULT_CURSOR_API2
    }
}

fn get_crsr_file_token() -> Option<String> {
    let p = std::env::var("NEXUS_CRSR_CREDENTIAL_FILE")
        .ok()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                let appdata = std::env::var("APPDATA").unwrap_or_default();
                std::path::PathBuf::from(appdata)
                    .join("com.roviix.nexus")
                    .join("crsr-agent-credential.json")
            } else if cfg!(target_os = "macos") {
                let home = std::env::var("HOME").unwrap_or_default();
                std::path::PathBuf::from(home)
                    .join("Library/Application Support/com.roviix.nexus/crsr-agent-credential.json")
            } else {
                let home = std::env::var("HOME").unwrap_or_default();
                std::path::PathBuf::from(home)
                    .join(".config/com.roviix.nexus/crsr-agent-credential.json")
            }
        });
    if p.exists() {
        if let Ok(content) = std::fs::read_to_string(&p) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(tok) = json.get("accessToken").and_then(|t| t.as_str()) {
                    if !tok.trim().is_empty() {
                        return Some(tok.trim().to_string());
                    }
                }
            }
        }
    }
    None
}

/// 这些头与单机身份强绑定：换号或跨机出借时必须剥掉，改用所选账号自己的静态 `DeviceIdentity` 重算。
fn is_fingerprint_or_hop_header(key_lower: &str) -> bool {
    matches!(
        key_lower,
        "host"
            | "content-length"
            | "transfer-encoding"
            | "connection"
            | "upgrade"
            | "authorization"
            | "x-cursor-checksum"
            | "x-client-key"
            | "x-session-id"
            | "x-cursor-config-version"
    )
}

/// 组装发往 Cursor 官方后端的请求头：若有号池 `Credential` 则严格按该账号做指纹归一化；
/// 否则回退到 `crsr` 票据或保留客户端原有的 `Authorization`（用于本地辅助直通）。
pub fn build_normalized_outbound_request(
    client: &reqwest::Client,
    target_url: &str,
    inbound_headers: &[(String, String)],
    cred: Option<&Credential>,
) -> reqwest::RequestBuilder {
    let mut out_req = client.post(target_url);

    for (name, val) in inbound_headers {
        let key = name.trim().to_ascii_lowercase();
        if cred.is_some() {
            if is_fingerprint_or_hop_header(&key) {
                continue;
            }
        } else if key == "host" || key == "content-length" || key == "transfer-encoding" {
            continue;
        } else if key == "authorization"
            && (val.starts_with("Bearer crsr_") || val.trim().is_empty())
        {
            if let Some(tok) = get_crsr_file_token() {
                if let Ok(v) = ReqHeaderValue::from_str(&format!("Bearer {tok}")) {
                    out_req = out_req.header(HeaderName::from_static("authorization"), v);
                    continue;
                }
            }
        }
        if let Ok(k) = HeaderName::from_bytes(key.as_bytes()) {
            if let Ok(v) = ReqHeaderValue::from_str(val) {
                out_req = out_req.header(k, v);
            }
        }
    }

    if let Some(cred) = cred {
        let nonce = RequestNonce::now();
        let identity: &DeviceIdentity = &cred.identity;
        if let Ok(v) = ReqHeaderValue::from_str(&format!("Bearer {}", cred.access_token)) {
            out_req = out_req.header(HeaderName::from_static("authorization"), v);
        }
        if let Ok(v) = ReqHeaderValue::from_str(&identity.checksum(nonce.now_ms)) {
            out_req = out_req.header(HeaderName::from_static("x-cursor-checksum"), v);
        }
        if let Ok(v) = ReqHeaderValue::from_str(&identity.client_key()) {
            out_req = out_req.header(HeaderName::from_static("x-client-key"), v);
        }
        if let Ok(v) = ReqHeaderValue::from_str(&identity.session_id()) {
            out_req = out_req.header(HeaderName::from_static("x-session-id"), v);
        }
        if let Ok(v) = ReqHeaderValue::from_str(&identity.config_version()) {
            out_req = out_req.header(HeaderName::from_static("x-cursor-config-version"), v);
        }
        if !inbound_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("connect-protocol-version"))
        {
            out_req = out_req.header(
                HeaderName::from_static("connect-protocol-version"),
                ReqHeaderValue::from_static("1"),
            );
        }
        if !inbound_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("x-cursor-client-version"))
        {
            out_req = out_req.header(
                HeaderName::from_static("x-cursor-client-version"),
                ReqHeaderValue::from_static(crate::headers::IDE_CLIENT_VERSION),
            );
        }
        if !inbound_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("x-cursor-client-type"))
        {
            out_req = out_req.header(
                HeaderName::from_static("x-cursor-client-type"),
                ReqHeaderValue::from_static("ide"),
            );
        }
    } else if !inbound_headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("authorization"))
    {
        if let Some(tok) = get_crsr_file_token() {
            if let Ok(v) = ReqHeaderValue::from_str(&format!("Bearer {tok}")) {
                out_req = out_req.header(HeaderName::from_static("authorization"), v);
            }
        }
    }

    out_req
}

pub fn header_map_to_vec(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(headers.len());
    for (name, val) in headers {
        if let Ok(s) = val.to_str() {
            out.push((name.as_str().to_ascii_lowercase(), s.to_string()));
        }
    }
    out
}

/// 发往远端 Mesh 节点时预先剔除借用方本机的敏感 Authorization 与机器指纹头：
/// 借用方自己的本地登录态绝不发给远端出借人。
fn sanitize_headers_for_mesh(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (name, val) in headers {
        let k = name.as_str().to_ascii_lowercase();
        if is_fingerprint_or_hop_header(&k) || k == "cookie" {
            continue;
        }
        if let Ok(s) = val.to_str() {
            out.push((k, s.to_string()));
        }
    }
    out
}

fn relay_client() -> reqwest::Client {
    crate::outbound::http_client()
}

/// 检查当前网关的 `cursor` 客户端路由是否指向某台远端 Mesh 出借节点的 Cursor 原生通道。
///
/// 支持三种配置写法：
/// - `cursor:mesh:<node_id>`（接入页显式选中「Mesh · <设备名>」）
/// - `<node_id>/cursor` 或 `mesh/<node_id>/cursor`
/// - `<peer_device_slug>/cursor`（且该设备开放了 `cursor` 通道）
pub fn resolve_mesh_cursor_peer(gw: &Gateway) -> Option<String> {
    let mesh = gw.mesh.as_ref()?;
    let configured = gw
        .routes
        .read()
        .ok()
        .and_then(|r| r.get("cursor").map(|cr| cr.model.trim().to_string()))?;
    if configured.is_empty() {
        return None;
    }
    if let Some(node_id) = configured.strip_prefix("cursor:mesh:") {
        let id = node_id.trim();
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    let stripped = configured.strip_prefix("mesh/").unwrap_or(&configured);
    let (head, tail) = stripped.split_once('/')?;
    if !tail.eq_ignore_ascii_case("cursor") && !tail.to_ascii_lowercase().starts_with("cursor:") {
        return None;
    }
    let head_lower = head.trim().to_ascii_lowercase();
    for peer in mesh.blocking_peers() {
        let name_clean = peer.device_name.trim().to_ascii_lowercase();
        let name_slug = name_clean.replace(' ', "-");
        if peer.node_id.eq_ignore_ascii_case(&head_lower)
            || name_clean == head_lower
            || name_slug == head_lower
        {
            return Some(peer.node_id);
        }
    }
    None
}

async fn acquire_local_cursor_cred(
    gw: &Gateway,
    need_pool: bool,
) -> Option<(Arc<dyn Lane>, Credential)> {
    if !need_pool {
        return None;
    }
    let reg = gw.registry();
    let cursor_ch = reg.get(crate::channel::CURSOR)?;
    let cred = cursor_ch.lane.acquire("auto").await.ok()?;
    Some((cursor_ch.lane.clone(), cred))
}

async fn execute_outbound_request(
    out_req: reqwest::RequestBuilder,
    target_url: &str,
    lane_report: Option<(Arc<dyn Lane>, Credential)>,
) -> Response {
    match out_req.send().await {
        Ok(upstream_res) => {
            let code_u16 = upstream_res.status().as_u16();
            if let Some((lane, cred)) = lane_report {
                if code_u16 == 401 || code_u16 == 403 {
                    lane.report(
                        &cred,
                        "auto",
                        Outcome::Err(&crate::error::UpstreamError::new(
                            crate::error::UpstreamKind::Auth,
                            code_u16,
                            "Cursor 上游鉴权拒绝",
                        )),
                    );
                } else if code_u16 == 429 {
                    lane.report(
                        &cred,
                        "auto",
                        Outcome::Err(&crate::error::UpstreamError::new(
                            crate::error::UpstreamKind::RateLimit,
                            429,
                            "Cursor 上游限流",
                        )),
                    );
                } else if (200..300).contains(&code_u16) {
                    lane.report(&cred, "auto", Outcome::Ok(&Usage::default()));
                }
            }

            let status = StatusCode::from_u16(code_u16).unwrap_or(StatusCode::BAD_GATEWAY);
            let mut res_builder = Response::builder().status(status);

            if let Some(headers_mut) = res_builder.headers_mut() {
                for (name, val) in upstream_res.headers() {
                    let key = name.as_str().to_ascii_lowercase();
                    if key == "content-length" || key == "transfer-encoding" {
                        continue;
                    }
                    if let Ok(v) = HeaderValue::from_bytes(val.as_bytes()) {
                        headers_mut.insert(name.clone(), v);
                    }
                }
            }

            let stream = upstream_res.bytes_stream();
            res_builder
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Err(err) => {
            tracing::error!(error = %err, target = %target_url, "Cursor 原生中继出站失败");
            StatusCode::BAD_GATEWAY.into_response()
        }
    }
}

///Connect-RPC 错误帧构造：当 Mesh 节点离线或拒绝时，给 Cursor IDE 返回可读的 Connect 错误而不是空 502。
fn connect_error_response(status: StatusCode, code: &str, message: &str) -> Response {
    let body = serde_json::json!({
        "code": code,
        "message": message,
    })
    .to_string();
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .header("connect-protocol-version", "1")
        .body(Body::from(body))
        .unwrap_or_else(|_| status.into_response())
}

/// 经 Mesh 全双工加密隧道将单次缓冲请求转发至远端出借节点。
async fn relay_unary_via_mesh(
    mesh: &nexus_mesh::MeshService,
    peer_node_id: &str,
    headers: &HeaderMap,
    req_body: Bytes,
    path_and_query: &str,
) -> Response {
    let clean_headers = sanitize_headers_for_mesh(headers);
    let bidi = match mesh
        .open_bidi_remote(peer_node_id, "cursor", "*", path_and_query, clean_headers)
        .await
    {
        Ok(s) => s,
        Err(err) => {
            return connect_error_response(
                StatusCode::BAD_GATEWAY,
                "unavailable",
                &format!("Mesh Cursor 出借节点不可用：{err}"),
            );
        }
    };

    if !req_body.is_empty() {
        let _ = bidi.req_tx.send(req_body).await;
    }
    drop(bidi.req_tx);

    turn_bidi_events_into_response(bidi.resp_rx).await
}

/// 经 Mesh 全双工加密隧道转发持续流式请求（如 `agent.v1.AgentService/Run` 双向流）。
async fn relay_stream_via_mesh<S>(
    mesh: &nexus_mesh::MeshService,
    peer_node_id: &str,
    headers: &HeaderMap,
    mut inbound_stream: S,
    path_and_query: &str,
) -> Response
where
    S: futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + Unpin + 'static,
{
    let clean_headers = sanitize_headers_for_mesh(headers);
    let bidi = match mesh
        .open_bidi_remote(peer_node_id, "cursor", "*", path_and_query, clean_headers)
        .await
    {
        Ok(s) => s,
        Err(err) => {
            return connect_error_response(
                StatusCode::BAD_GATEWAY,
                "unavailable",
                &format!("Mesh Cursor 出借节点不可用：{err}"),
            );
        }
    };

    let req_tx = bidi.req_tx;
    tokio::spawn(async move {
        while let Some(Ok(chunk)) = inbound_stream.next().await {
            if !chunk.is_empty() && req_tx.send(chunk).await.is_err() {
                break;
            }
        }
    });

    turn_bidi_events_into_response(bidi.resp_rx).await
}

async fn turn_bidi_events_into_response(
    mut resp_rx: mpsc::Receiver<ConsumerBidiEvent>,
) -> Response {
    let first = resp_rx.recv().await;
    let (status, resp_headers) = match first {
        Some(ConsumerBidiEvent::ResponseHead { status, headers }) => (status, headers),
        Some(ConsumerBidiEvent::Error { code, message }) => {
            return connect_error_response(
                StatusCode::BAD_GATEWAY,
                &code.to_ascii_lowercase(),
                &format!("Mesh 出借节点拒绝：{message}"),
            );
        }
        _ => {
            return connect_error_response(
                StatusCode::BAD_GATEWAY,
                "unavailable",
                "Mesh 出借节点在返回响应头前断开了连接",
            );
        }
    };

    let mut builder =
        Response::builder().status(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY));
    if let Some(hmap) = builder.headers_mut() {
        for (k, v) in resp_headers {
            let kl = k.to_ascii_lowercase();
            if kl == "content-length" || kl == "transfer-encoding" {
                continue;
            }
            if let (Ok(hn), Ok(hv)) = (
                axum::http::HeaderName::from_bytes(kl.as_bytes()),
                HeaderValue::from_str(&v),
            ) {
                hmap.insert(hn, hv);
            }
        }
    }

    let (body_tx, body_rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(128);
    tokio::spawn(async move {
        while let Some(ev) = resp_rx.recv().await {
            match ev {
                ConsumerBidiEvent::Chunk(c) => {
                    if body_tx.send(Ok(c)).await.is_err() {
                        break;
                    }
                }
                ConsumerBidiEvent::Error { message, .. } => {
                    let _ = body_tx.send(Err(std::io::Error::other(message))).await;
                    break;
                }
                ConsumerBidiEvent::Eof | ConsumerBidiEvent::ResponseHead { .. } => break,
            }
        }
    });

    builder
        .body(Body::from_stream(ReceiverStream::new(body_rx)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// 处理来自 Cursor IDE 的原生缓冲请求（本地号池归一化 / 远端 Mesh 透传 + 控制面重写）。
pub async fn handle_native_relay(
    State(gw): State<Arc<Gateway>>,
    headers: HeaderMap,
    req_body: Bytes,
    path_and_query: &str,
) -> Response {
    let is_server_cfg = super::control_plane::is_server_config_path(path_and_query);
    let is_statsig = super::control_plane::is_statsig_bootstrap_path(path_and_query);
    let is_relay_target = super::control_plane::is_relay_target_path(path_and_query);

    // 若配置了远端 Mesh Cursor 出借节点，且属于对话/模型面 RPC，走 E2EE 全双工中继！
    if is_relay_target && !is_server_cfg && !is_statsig {
        if let (Some(mesh), Some(peer_node_id)) = (&gw.mesh, resolve_mesh_cursor_peer(&gw)) {
            return relay_unary_via_mesh(mesh, &peer_node_id, &headers, req_body, path_and_query)
                .await;
        }
    }

    let base = upstream_base_for_path(path_and_query);
    let target_url = format!("{base}{path_and_query}");
    let client = relay_client();
    let in_headers = header_map_to_vec(&headers);
    let cred_pair = acquire_local_cursor_cred(&gw, is_relay_target || is_server_cfg).await;
    let out_req = build_normalized_outbound_request(
        &client,
        &target_url,
        &in_headers,
        cred_pair.as_ref().map(|(_, c)| c),
    )
    .body(req_body);

    let res = execute_outbound_request(out_req, &target_url, cred_pair).await;
    if !is_server_cfg && !is_statsig {
        return res;
    }

    // 控制面拦截改写：GetServerConfig（拢回 api5 + 强制 HTTP/2）与 BootstrapStatsig（关 local_loop）
    if !res.status().is_success() {
        return res;
    }
    let (mut parts, body) = res.into_parts();
    let Ok(raw_bytes) = axum::body::to_bytes(body, crate::server::MAX_BODY_BYTES).await else {
        return StatusCode::BAD_GATEWAY.into_response();
    };
    let ct = parts
        .headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let rewritten = if is_server_cfg {
        let local_url = gw
            .local_cursor_url()
            .unwrap_or_else(|| "http://localhost:8787".to_string());
        super::control_plane::rewrite_server_config_body(&raw_bytes, ct.as_deref(), &local_url)
    } else {
        super::control_plane::rewrite_statsig_bootstrap_body(&raw_bytes, ct.as_deref())
    };
    parts.headers.remove(axum::http::header::CONTENT_LENGTH);
    Response::from_parts(parts, Body::from(rewritten))
}

/// 处理以流式 Body 形式传入的原生 Connect-RPC 请求（如 `agent.v1.AgentService/Run` 双向长流）。
pub async fn handle_native_relay_stream<S>(
    State(gw): State<Arc<Gateway>>,
    headers: HeaderMap,
    inbound_stream: S,
    path_and_query: &str,
) -> Response
where
    S: futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + Unpin + 'static,
{
    let is_relay_target = super::control_plane::is_relay_target_path(path_and_query);
    if is_relay_target {
        if let (Some(mesh), Some(peer_node_id)) = (&gw.mesh, resolve_mesh_cursor_peer(&gw)) {
            return relay_stream_via_mesh(
                mesh,
                &peer_node_id,
                &headers,
                inbound_stream,
                path_and_query,
            )
            .await;
        }
    }

    let base = upstream_base_for_path(path_and_query);
    let target_url = format!("{base}{path_and_query}");
    let client = relay_client();
    let in_headers = header_map_to_vec(&headers);
    let cred_pair = acquire_local_cursor_cred(&gw, is_relay_target).await;
    let reqwest_body = reqwest::Body::wrap_stream(inbound_stream);
    let out_req = build_normalized_outbound_request(
        &client,
        &target_url,
        &in_headers,
        cred_pair.as_ref().map(|(_, c)| c),
    )
    .body(reqwest_body);

    execute_outbound_request(out_req, &target_url, cred_pair).await
}

/// 兼容旧签名的 Body 包装入口。
pub async fn handle_native_relay_body(
    State(gw): State<Arc<Gateway>>,
    headers: HeaderMap,
    reqwest_body: reqwest::Body,
    path_and_query: &str,
) -> Response {
    let base = upstream_base_for_path(path_and_query);
    let target_url = format!("{base}{path_and_query}");
    let client = relay_client();
    let in_headers = header_map_to_vec(&headers);
    let is_relay_target = super::control_plane::is_relay_target_path(path_and_query);
    let cred_pair = acquire_local_cursor_cred(&gw, is_relay_target).await;
    let out_req = build_normalized_outbound_request(
        &client,
        &target_url,
        &in_headers,
        cred_pair.as_ref().map(|(_, c)| c),
    )
    .body(reqwest_body);

    execute_outbound_request(out_req, &target_url, cred_pair).await
}

/// 出借方一侧的执行器：当远端已授权设备经 Mesh 双向流调用本机 `cursor` 通道时，
/// 从本机 Cursor `RelayLane` 取可用账号（凭证不出本机）、归一化 `x-cursor-checksum` 等指纹头，
/// 向官方 `api2.cursor.sh` 或 `agent.global.api5.cursor.sh` 发起真实的 HTTP/2 双向流。
pub async fn serve_lender_cursor_bidi(
    lane: Arc<dyn Lane>,
    ledger: Arc<crate::ledger::Ledger>,
    path_and_query: String,
    inbound_headers: Vec<(String, String)>,
    mut req_rx: mpsc::Receiver<Bytes>,
) -> Result<BidiUpstreamResponse, String> {
    let started = std::time::Instant::now();
    let cred = lane
        .acquire("auto")
        .await
        .map_err(|e| format!("出借方 Cursor 号池暂无可用账号：{e}"))?;

    let base = upstream_base_for_path(&path_and_query);
    let target_url = format!("{base}{path_and_query}");
    let client = relay_client();

    let req_stream = async_byte_stream_from_mpsc(&mut req_rx);
    let out_req =
        build_normalized_outbound_request(&client, &target_url, &inbound_headers, Some(&cred))
            .body(reqwest::Body::wrap_stream(req_stream));

    let upstream_res = match out_req.send().await {
        Ok(r) => r,
        Err(err) => {
            let up_err = crate::error::UpstreamError::new(
                crate::error::UpstreamKind::Upstream,
                502,
                format!("连接 Cursor 官方上游失败：{err}"),
            );
            lane.report(&cred, "auto", Outcome::Err(&up_err));
            ledger.record_lent(
                "cursor",
                &cred.label,
                "cursor-native",
                crate::ledger::LentOutcome::Failed(&up_err),
                started.elapsed().as_millis() as u64,
            );
            return Err(up_err.message);
        }
    };

    let status = upstream_res.status().as_u16();
    let mut resp_headers = Vec::new();
    for (name, val) in upstream_res.headers() {
        let k = name.as_str().to_ascii_lowercase();
        if k == "content-length" || k == "transfer-encoding" {
            continue;
        }
        if let Ok(v) = val.to_str() {
            resp_headers.push((k, v.to_string()));
        }
    }

    if status == 401 || status == 403 || status == 429 {
        let kind = if status == 429 {
            crate::error::UpstreamKind::RateLimit
        } else {
            crate::error::UpstreamKind::Auth
        };
        let up_err = crate::error::UpstreamError::new(
            kind,
            status,
            format!("Cursor 官方返回 HTTP {status}"),
        );
        lane.report(&cred, "auto", Outcome::Err(&up_err));
        ledger.record_lent(
            "cursor",
            &cred.label,
            "cursor-native",
            crate::ledger::LentOutcome::Failed(&up_err),
            started.elapsed().as_millis() as u64,
        );
    } else if (200..300).contains(&status) {
        lane.report(&cred, "auto", Outcome::Ok(&Usage::default()));
    }

    let (body_tx, body_rx) = mpsc::channel::<Result<Bytes, String>>(128);
    let label = cred.label.clone();
    tokio::spawn(async move {
        let mut byte_stream = upstream_res.bytes_stream();
        let mut total_bytes = 0usize;
        while let Some(chunk_res) = byte_stream.next().await {
            match chunk_res {
                Ok(b) => {
                    total_bytes += b.len();
                    if body_tx.send(Ok(b)).await.is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = body_tx.send(Err(format!("上游流读取中断：{e}"))).await;
                    return;
                }
            }
        }
        if (200..300).contains(&status) {
            let turn_ms = started.elapsed().as_millis() as u64;
            let done = crate::normalized::Completion {
                text: String::new(),
                thinking: String::new(),
                tool_calls: Vec::new(),
                finish_reason: crate::normalized::FinishReason::Stop,
                usage: Usage {
                    output_tokens: (total_bytes / 4) as u32,
                    ..Usage::default()
                },
                usage_measured: false,
                routed_model: Some("cursor-native".into()),
                ttft_ms: None,
                turn_ms,
                raw_response: None,
                thinking_signature: None,
                redacted_thinking: None,
            };
            ledger.record_lent(
                "cursor",
                &label,
                "cursor-native",
                crate::ledger::LentOutcome::Served(&done),
                turn_ms,
            );
        }
    });

    Ok(BidiUpstreamResponse {
        status,
        headers: resp_headers,
        body_rx,
    })
}

fn async_byte_stream_from_mpsc(
    rx: &mut mpsc::Receiver<Bytes>,
) -> impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
    let owned_rx = std::mem::replace(rx, mpsc::channel(1).1);
    ReceiverStream::new(owned_rx).map(Ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_agent_v1_to_api5_and_aiserver_to_api2() {
        assert_eq!(
            upstream_base_for_path("/agent.v1.AgentService/Run"),
            AGENT_GLOBAL_API5
        );
        assert_eq!(
            upstream_base_for_path("/aiserver.v1.BackgroundComposerService/List"),
            AGENT_GLOBAL_API5
        );
        assert_eq!(
            upstream_base_for_path("/aiserver.v1.AiService/AvailableModels"),
            DEFAULT_CURSOR_API2
        );
        assert_eq!(
            upstream_base_for_path("/aiserver.v1.RepositoryService/SyncMerkleSubtreeV2"),
            DEFAULT_CURSOR_API2
        );
    }

    #[test]
    fn normalizes_device_fingerprint_headers_for_pooled_account() {
        let jwt =
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhdXRoa2l0fHVzZXJfUE9PTDEiLCJleHAiOjk5OTk5OTk5OTl9.sig";
        let cred = Credential {
            label: "pool@example.com".into(),
            access_token: jwt.into(),
            identity: DeviceIdentity::derived(jwt),
        };
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let inbound = vec![
            (
                "authorization".to_string(),
                "Bearer borrower_secret".to_string(),
            ),
            (
                "x-cursor-checksum".to_string(),
                "borrower_checksum".to_string(),
            ),
            (
                "x-client-key".to_string(),
                "borrower_client_key".to_string(),
            ),
            ("x-session-id".to_string(), "borrower_session".to_string()),
            (
                "content-type".to_string(),
                "application/connect+proto".to_string(),
            ),
        ];
        let req = build_normalized_outbound_request(
            &client,
            "https://agent.global.api5.cursor.sh/agent.v1.AgentService/Run",
            &inbound,
            Some(&cred),
        )
        .build()
        .unwrap();

        let h = req.headers();
        assert_eq!(
            h.get("authorization").unwrap().to_str().unwrap(),
            format!("Bearer {jwt}")
        );
        assert_eq!(
            h.get("x-client-key").unwrap().to_str().unwrap(),
            cred.identity.client_key()
        );
        assert_eq!(
            h.get("x-session-id").unwrap().to_str().unwrap(),
            cred.identity.session_id()
        );
        assert!(
            h.get("x-cursor-checksum")
                .unwrap()
                .to_str()
                .unwrap()
                .ends_with(&cred.identity.machine_id),
            "checksum 必须绑定出借方账号的静态 machine_id，而不是借用方的"
        );
    }
}
