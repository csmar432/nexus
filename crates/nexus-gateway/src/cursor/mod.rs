//! Cursor 客户端原生接入与 Connect-RPC 转译模块。
//!
//! 提供两大核心能力：
//! - Target 1: Cursor-to-Cursor 原生直通（本地号池自动轮询 / 跨机云端 Mesh 透传，伴随指纹归一化）
//! - Target 2: 跨协议模型转译（将 Claude Messages / OpenAI / DeepSeek 原生接入 Cursor Composer Agent，
//!   完整保留思考签名、Tool Calling 与 FastApply 混合分流保护）

pub mod agent_server;
pub mod control_plane;
pub mod cors;
pub mod mock_server;
pub mod model_catalog;
pub mod native_relay;
pub mod proto;
pub mod proto_bridge;
pub mod router;
pub mod split_tunnel;

use crate::channel::{Capability, ChannelRegistry, CHATGPT, CLAUDE, KIRO, MESH};
use crate::server::Gateway;
use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::{any, post};
use axum::Router;
use std::sync::Arc;

/// Cursor 发来的裸模型名补上通道前缀：`kiro-*` → Kiro、`gpt-4*` / `gpt-5*` / `o1` / `o3` → ChatGPT、
/// `claude-*` → Claude，落到这个平台排在最前的那条通道。
///
/// Mesh 认领的（对端节点共享的模型）不动。对应平台一条通道都没有时补的是平台自己的前缀：
/// 那是一块墓碑，会明确回「还没有 Kiro 通道」，而不是落到默认通道上拿别家的号去试。
pub fn qualify_bare(reg: &ChannelRegistry, model: &str) -> String {
    let m_lower = model.to_ascii_lowercase();
    let mesh_owns = || {
        reg.get(MESH)
            .is_some_and(|c| c.gate.owns(Capability::Chat, model))
    };
    let platform = if m_lower.starts_with("kiro-") {
        if mesh_owns() {
            return model.to_string();
        }
        KIRO
    } else if m_lower.contains("gpt-5")
        || m_lower.contains("gpt-4")
        || m_lower.starts_with("o1")
        || m_lower.starts_with("o3")
    {
        CHATGPT
    } else if m_lower.contains("claude-") {
        if mesh_owns() {
            return model.to_string();
        }
        CLAUDE
    } else {
        return model.to_string();
    };
    let head = reg.first_of_platform(platform).map_or(platform, |ch| ch.id);
    format!("{head}/{model}")
}

/// 构建 Cursor 专属路由树。
pub fn cursor_routes(gw: Arc<Gateway>) -> Router {
    Router::new()
        // Target 1 + 2: 智能双轨路由（官方模型直通，扩展模型转译，辅助 RPC 自动分流）
        .route("/route", any(router::handle_cursor_route))
        .route("/route/{*path}", any(router::handle_cursor_route))
        // Target 2: Connect-RPC 推理转译服务
        .route(
            "/mock/aiserver.v1.InferenceService/Stream",
            post(mock_server::handle_inference_stream),
        )
        .route(
            "/mock/agent.v1.AgentService/Run",
            post(mock_server::handle_inference_stream),
        )
        // Target 2 混合分流：非推理辅助 RPC（FastApply, RepositoryService 等）透传给官方底座
        .route(
            "/mock/{*path}",
            any(|headers: HeaderMap, req: Request| async move {
                let path = req.uri().path().to_string();
                let stripped = path
                    .strip_prefix("/cursor/mock")
                    .or_else(|| path.strip_prefix("/mock"))
                    .unwrap_or(&path);
                let subpath = if stripped.is_empty() || !stripped.starts_with('/') {
                    format!("/{stripped}")
                } else {
                    stripped.to_string()
                };
                let body = axum::body::to_bytes(req.into_body(), crate::server::MAX_BODY_BYTES)
                    .await
                    .unwrap_or_default();
                split_tunnel::transparent_proxy_to_cursor(headers, body, &subpath).await
            }),
        )
        // Target 1: 原生 Connect-RPC 透明中继与指纹归一化
        .route(
            "/native/{*path}",
            any(
                |State(gw): State<Arc<Gateway>>, headers: HeaderMap, req: Request| async move {
                    let path = req.uri().path().to_string();
                    let stripped = path
                        .strip_prefix("/cursor/native")
                        .or_else(|| path.strip_prefix("/native"))
                        .unwrap_or(&path);
                    let subpath = if stripped.is_empty() || !stripped.starts_with('/') {
                        format!("/{stripped}")
                    } else {
                        stripped.to_string()
                    };
                    let body = axum::body::to_bytes(req.into_body(), crate::server::MAX_BODY_BYTES)
                        .await
                        .unwrap_or_default();
                    native_relay::handle_native_relay(State(gw), headers, body, &subpath).await
                },
            ),
        )
        .layer(middleware::from_fn(cors::cursor_cors_middleware))
        .with_state(gw)
}

/// 供 `--test-backend-url=http://localhost:<port>` 使用的根路径回退服务：
/// 只有明确属于 Cursor 原生协议的路径（`/aiserver.v1.*`、`/agent.v1.*`、`/auth/*` 或带
/// `connect-protocol-version` / `x-cursor-*` 头的请求）才进入 Cursor 双轨路由，
/// 其余未知路径保持 404（由外层 `rewrite_payload_too_large` 翻成标准方言错误 JSON）。
pub fn cursor_direct_fallback(gw: Arc<Gateway>) -> Router {
    Router::new()
        .fallback(any(
            |State(gw): State<Arc<Gateway>>, headers: HeaderMap, req: Request| async move {
                let p = req.uri().path();
                let looks_cursor = p.starts_with("/aiserver.v1.")
                    || p.starts_with("/agent.v1.")
                    || p.starts_with("/auth/")
                    || p.starts_with("/oauth/")
                    || headers.contains_key("connect-protocol-version")
                    || headers.keys().any(|k| k.as_str().starts_with("x-cursor-"));
                if !looks_cursor {
                    return axum::http::StatusCode::NOT_FOUND.into_response();
                }
                router::handle_cursor_route(State(gw), headers, req).await
            },
        ))
        .layer(middleware::from_fn(cors::cursor_cors_middleware))
        .with_state(gw)
}
