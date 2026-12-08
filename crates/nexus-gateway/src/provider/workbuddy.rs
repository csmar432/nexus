//! 腾讯 WorkBuddy / CodeBuddy 原生协议适配。
//!
//! 协议出处：`niyouqianma/workbuddy2api-hub`（`wb_identity.py`、`wb_accounts.py`），
//! 基于 WorkBuddy 独立桌面客户端 5.9.4（国际版 `www.workbuddy.ai`）与 5.11.3（国内版
//! `copilot.tencent.com` / `www.workbuddy.cn`）抓包与解包核对：
//!
//! - 鉴权头：`Authorization: Bearer <accessToken>` + 可选 `X-User-Id`（若用户输入
//!   `<token>::<uid>` 或 JWT 内含 `uid`/`sub`，自动提取）；
//! - 身份头：`X-IDE-Type: WorkBuddy`、`X-IDE-Name: WorkBuddy`、`X-IDE-Version`、
//!   `X-Product: SaaS`、`X-Agent-Intent: craft`、`X-Agent-Purpose: conversation`、
//!   `X-Agent-Type: main` 与对应版本的 `User-Agent`；
//! - 会话头族：`X-Conversation-ID`（带连字符 UUID）、`X-Conversation-Request-ID`、
//!   `X-Conversation-Message-ID`、`X-Root-Request-ID`（32 位无连字符 hex），
//!   缺失会触发上游 400 / code `11-128`（`conversation id missing`）。

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use uuid::Uuid;

pub const CN_REALM_MARKERS: &[&str] = &["copilot.tencent.com", "codebuddy.cn", "workbuddy.cn"];

const DESKTOP_VERSION_INTL: &str = "5.9.4";
const DESKTOP_UA_INTL: &str = "WorkBuddy/5.9.4 workbuddy-ai/5.9.4 CLI/2.165.0";
const DESKTOP_VERSION_CN: &str = "5.11.3";
const DESKTOP_UA_CN: &str = "WorkBuddy/5.11.3 WorkBuddy/5.11.3 CLI/2.176.0";

/// 根据 base_url 判断是否走国内版 WorkBuddy 身份头。
pub fn is_cn_realm(base_url: &str) -> bool {
    let lower = base_url.to_ascii_lowercase();
    CN_REALM_MARKERS.iter().any(|m| lower.contains(m))
}

/// 拆解 `<access_token>` 或 `<access_token>::<user_id>`；未显式提供 uid 时尝试从 JWT payload 提取。
pub fn parse_token_and_uid(raw_key: &str) -> (String, Option<String>) {
    let trimmed = raw_key.trim();
    if let Some((tok, uid)) = trimmed.split_once("::") {
        let token = tok.trim().to_string();
        let uid = uid.trim();
        let uid_opt = if uid.is_empty() {
            extract_jwt_uid(&token)
        } else {
            Some(uid.to_string())
        };
        return (token, uid_opt);
    }
    let token = trimmed.to_string();
    let uid = extract_jwt_uid(&token);
    (token, uid)
}

fn extract_jwt_uid(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    for key in ["uid", "user_id", "userId", "sub"] {
        if let Some(s) = v
            .get(key)
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

/// 组装发往 WorkBuddy 上游的完整身份与会话请求头。
pub fn build_headers(base_url: &str, raw_key: &str) -> Vec<(String, String)> {
    let (token, uid) = parse_token_and_uid(raw_key);
    let cn = is_cn_realm(base_url);
    let conv_id = Uuid::new_v4().to_string();
    let req_id = Uuid::new_v4().simple().to_string();
    let msg_id = Uuid::new_v4().simple().to_string();

    let mut headers = vec![
        ("Authorization".into(), format!("Bearer {token}")),
        ("X-IDE-Type".into(), "WorkBuddy".into()),
        ("X-IDE-Name".into(), "WorkBuddy".into()),
        (
            "X-IDE-Version".into(),
            if cn {
                DESKTOP_VERSION_CN
            } else {
                DESKTOP_VERSION_INTL
            }
            .into(),
        ),
        ("X-Product".into(), "SaaS".into()),
        ("X-Agent-Intent".into(), "craft".into()),
        ("X-Agent-Purpose".into(), "conversation".into()),
        ("X-Agent-Type".into(), "main".into()),
        (
            "User-Agent".into(),
            if cn { DESKTOP_UA_CN } else { DESKTOP_UA_INTL }.into(),
        ),
        ("X-Conversation-ID".into(), conv_id),
        ("X-Conversation-Request-ID".into(), req_id.clone()),
        ("X-Conversation-Message-ID".into(), msg_id),
        ("X-Root-Request-ID".into(), req_id),
    ];
    if let Some(u) = uid {
        headers.push(("X-User-Id".into(), u));
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn realm_detection_distinguishes_cn_and_intl() {
        assert!(is_cn_realm("https://copilot.tencent.com"));
        assert!(is_cn_realm("https://www.workbuddy.cn/v2"));
        assert!(is_cn_realm("https://www.codebuddy.cn"));
        assert!(!is_cn_realm("https://www.workbuddy.ai"));
    }

    #[test]
    fn builds_required_session_and_identity_headers() {
        let headers = build_headers("https://www.workbuddy.ai", "wb_tok_123::user_99");
        let get = |k: &str| {
            headers
                .iter()
                .find(|(hk, _)| hk.eq_ignore_ascii_case(k))
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("Authorization"), Some("Bearer wb_tok_123"));
        assert_eq!(get("X-User-Id"), Some("user_99"));
        assert_eq!(get("X-IDE-Type"), Some("WorkBuddy"));
        assert_eq!(get("User-Agent"), Some(DESKTOP_UA_INTL));
        assert!(get("X-Conversation-ID").is_some());
        assert_eq!(
            get("X-Conversation-Request-ID").map(str::len),
            Some(32),
            "request id 必须是 32 位无连字符 hex"
        );
    }
}
