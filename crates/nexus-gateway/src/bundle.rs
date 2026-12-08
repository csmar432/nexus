//! 跨平台统一 JSON 账号凭证包（导入 / 导出 / 自动嗅探分拣 / 自动入通道）与本机局域网 IP 探测。
//!
//! 设计目标：
//! 1. **免选平台、全生态通吃导入**：自动识别 `nexus-accounts` 原生包、`sub2api-data` / `sub2api-bundle`、
//!    `CLIProxyAPI` (`auth-dir/*.json`)、官方客户端原生登录文件（`~/.codex/auth.json`、`~/.claude/.credentials.json`）、
//!    JSON 数组、NDJSON 以及多行混合文本；
//! 2. **全平台对称导出**：支持把本地已登录的 ChatGPT / Claude / Antigravity / Kiro / Grok / Qoder /
//!    ZCode / Gemini-Web / Cursor / API 供应商一键导出为 `nexus-accounts` 或 `sub2api-data` 兼容 JSON；
//! 3. **导完即用**：开启 `auto_channel`（默认 `true`）时，自动为新导入账号所属平台创建或并入同名通道、
//!    修正未就绪的默认通道，并立即热重建网关内存路由表。

use crate::service::{ChannelInput, ChannelPatch, GatewayService};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use nexus_accounts::NewAccount;
use nexus_core::{now_iso, AppError, Result};
use nexus_qoder::QoderBackend;
use nexus_store::key_providers::{self, ApiFormat, AuthField, KeyProviderInput};
use nexus_store::keys::{
    account_secret, antigravity_secret, chatgpt_secret, claude_secret, grok_secret,
    key_provider_secret, kiro_secret, qoder_secret, zcode_secret, AccountSecret, AntigravitySecret,
    ChatGptSecret, ClaudeSecret, GrokSecret, KiroSecret, QoderSecret, ZcodeSecret,
};
use nexus_zcode::ZcodeProvider;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const NEXUS_BUNDLE_TYPE: &str = "nexus-accounts";
pub const SUB2API_BUNDLE_TYPE: &str = "sub2api-data";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BundleFormat {
    #[default]
    Nexus,
    Sub2api,
    /// `CLIProxyAPI` `auth-dir/*.json` 扁平格式（单账号直接输出 JSON 对象，多账号输出数组）。
    #[serde(rename = "cliproxy")]
    CliProxy,
    /// Codex CLI 官方 `~/.codex/auth.json` 格式（仅导出 ChatGPT / Codex 账号）。
    CodexAuth,
}

impl BundleFormat {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("sub2api" | "sub2api-data" | "sub2api_data") => Self::Sub2api,
            Some("cliproxy" | "cpa" | "cliproxyapi") => Self::CliProxy,
            Some("codex_auth" | "codex-auth" | "auth.json" | "codex") => Self::CodexAuth,
            _ => Self::Nexus,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleExportOptions {
    #[serde(default)]
    pub format: BundleFormat,
    /// 可选平台过滤（如 `["chatgpt", "claude"]`）；为空则导出全部平台。
    #[serde(default)]
    pub platforms: Vec<String>,
    /// 可选账号 ID 过滤；为空则导出所选平台全部账号。
    #[serde(default)]
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleExportResult {
    pub format: BundleFormat,
    pub total: usize,
    pub by_platform: BTreeMap<String, usize>,
    /// 是否包含单次轮换（Single-Use Rotation）的 ChatGPT OAuth `refresh_token`。
    pub has_single_use_refresh: bool,
    /// 格式化后的 JSON 字符串（可直接写入 `.json` 文件或经管道传输）。
    pub json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleImportOptions {
    pub text: String,
    /// 可选平台提示（如 `"chatgpt"`）；留空或 `"auto"` 则按内容自动嗅探分拣。
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    /// 导入成功后是否自动创建/并入对应平台通道并热刷新网关（默认 `true`）。
    #[serde(default = "default_true")]
    pub auto_channel: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformImportStats {
    pub accepted: usize,
    pub failed: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleImportResult {
    pub accepted: usize,
    pub failed: usize,
    pub by_platform: BTreeMap<String, PlatformImportStats>,
    pub ensured_channels: Vec<String>,
    pub default_channel: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
}

/// 探测本机可用于局域网设备访问的 IPv4 地址（不发送任何实际网络包）。
pub fn local_lan_ipv4s() -> Vec<String> {
    let mut found = BTreeSet::new();
    for probe in ["198.18.0.1:80", "8.8.8.8:80", "114.114.114.114:80"] {
        if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(std::net::SocketAddr::V4(v4)) = sock.local_addr() {
                    let ip = v4.ip();
                    if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() {
                        found.insert(ip.to_string());
                    }
                }
            }
        }
    }
    found.into_iter().collect()
}

fn canonical_platform_name(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "auto" | "all" => None,
        "chatgpt" | "codex" | "openai-oauth" | "openai_oauth" => Some("chatgpt"),
        "claude" | "claude-code" | "claude_code" | "anthropic-oauth" => Some("claude"),
        "antigravity" | "google-antigravity" | "ag" => Some("antigravity"),
        "kiro" | "amazon-q" | "amazon_q" | "codewhisperer" => Some("kiro"),
        "grok" | "xai" => Some("grok"),
        "qoder" | "qoder-cn" | "cosy" => Some("qoder"),
        "zcode" | "zai" | "bigmodel" => Some("zcode"),
        "gemini-web" | "gemini_web" | "geminiweb" => Some("gemini-web"),
        "cursor" => Some("cursor"),
        "provider" | "key_provider" | "apikey" | "api_key" => Some("provider"),
        "openai" => Some("openai_ambiguous"),
        "anthropic" => Some("anthropic_ambiguous"),
        _ => None,
    }
}

fn str_field<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    None
}

fn decode_jwt_payload(token: &str) -> Option<Value> {
    let mut parts = token.trim().split('.');
    let _head = parts.next()?;
    let body = parts.next()?;
    let _sig = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(body)
        .or_else(|_| {
            let padded = format!("{body}{}", "=".repeat((4 - body.len() % 4) % 4));
            STANDARD.decode(padded)
        })
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn detect_jwt_platform(jwt: &str) -> Option<&'static str> {
    let claims = decode_jwt_payload(jwt)?;
    if claims.get("https://api.openai.com/auth").is_some()
        || claims.get("https://api.openai.com/profile").is_some()
    {
        return Some("chatgpt");
    }
    let iss = claims
        .get("iss")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if iss.contains("openai.com") {
        return Some("chatgpt");
    }
    if iss.contains("x.ai") || iss.contains("grok.com") {
        return Some("grok");
    }
    if iss.contains("cursor")
        || iss.contains("workos")
        || claims.get("type").and_then(Value::as_str) == Some("session")
    {
        return Some("cursor");
    }
    if iss.contains("z.ai") || iss.contains("bigmodel") || iss.contains("zhipu") {
        return Some("zcode");
    }
    None
}

fn classify_json_item(item: &Value, explicit_hint: Option<&str>) -> Option<&'static str> {
    if let Some(h) = explicit_hint.and_then(canonical_platform_name) {
        if h != "openai_ambiguous" && h != "anthropic_ambiguous" {
            return Some(h);
        }
    }

    let creds = item
        .get("credentials")
        .or_else(|| item.get("tokens"))
        .or_else(|| item.get("token"))
        .filter(|v| v.is_object())
        .unwrap_or(item);

    let has_base_url = str_field(creds, &["base_url", "baseUrl"])
        .or_else(|| str_field(item, &["base_url", "baseUrl"]))
        .is_some();
    let item_type = str_field(
        item,
        &["type", "auth_mode", "authMode", "auth_kind", "authKind"],
    )
    .unwrap_or("")
    .to_ascii_lowercase();

    if let Some(raw_plat) = str_field(item, &["platform", "vendor"]) {
        if let Some(mapped) = canonical_platform_name(raw_plat) {
            return match mapped {
                "openai_ambiguous" => {
                    if has_base_url || item_type == "apikey" || item_type == "api_key" {
                        Some("provider")
                    } else {
                        Some("chatgpt")
                    }
                }
                "anthropic_ambiguous" => {
                    if has_base_url {
                        Some("provider")
                    } else {
                        Some("claude")
                    }
                }
                other => Some(other),
            };
        }
    }

    // CLIProxyAPI auth-dir/*.json 用顶层 `type: "codex" | "claude" | "antigravity" | "kiro"`
    if !item_type.is_empty() {
        if let Some(mapped) = canonical_platform_name(&item_type) {
            if mapped != "provider"
                && mapped != "openai_ambiguous"
                && mapped != "anthropic_ambiguous"
            {
                return Some(mapped);
            }
        }
    }

    if has_base_url
        && (str_field(creds, &["api_key", "apiKey"]).is_some()
            || str_field(item, &["api_key", "apiKey"]).is_some())
    {
        return Some("provider");
    }

    if item.get("claudeAiOauth").is_some()
        || str_field(creds, &["accountUuid", "account_uuid"]).is_some()
    {
        return Some("claude");
    }

    let access = str_field(creds, &["access_token", "accessToken", "token"])
        .or_else(|| str_field(item, &["access_token", "accessToken"]));
    let refresh = str_field(creds, &["refresh_token", "refreshToken"])
        .or_else(|| str_field(item, &["refresh_token", "refreshToken"]));
    let id_tok = str_field(creds, &["id_token", "idToken"])
        .or_else(|| str_field(item, &["id_token", "idToken"]));
    let api_key = str_field(creds, &["api_key", "apiKey", "setup_token", "setupToken"])
        .or_else(|| str_field(item, &["api_key", "apiKey", "setup_token", "setupToken"]));

    if let Some(cookie) = str_field(creds, &["cookie"]).or_else(|| str_field(item, &["cookie"])) {
        if cookie.contains("__Secure-1PSID=") {
            return Some("gemini-web");
        }
    }

    if let Some(pat) = str_field(creds, &["pat"]).or_else(|| str_field(item, &["pat"])) {
        if pat.starts_with("pt-") {
            return Some("qoder");
        }
    }

    if let Some(k) = api_key.or(access) {
        if k.starts_with("sk-ant-") {
            return Some("claude");
        }
        if k.starts_with("xai-") {
            return Some("grok");
        }
        if k.starts_with("crsr_") {
            return Some("cursor");
        }
        if k.starts_with("pt-") {
            return Some("qoder");
        }
        if k.starts_with("aoa") {
            return Some("kiro");
        }
        if k.starts_with("ya29.") {
            return Some("antigravity");
        }
    }

    if let Some(rt) = refresh {
        if rt.starts_with("aor") {
            return Some("kiro");
        }
        if rt.starts_with("1//") {
            return Some("antigravity");
        }
        if rt.starts_with("sk-ant-ort") {
            return Some("claude");
        }
        if rt.starts_with("rt_") {
            // Codex OAuth refresh_token 常见 `rt_...`；若有 profileArn / clientId 则为 Kiro
            if str_field(
                creds,
                &["profileArn", "profile_arn", "clientId", "client_id"],
            )
            .is_some()
                || str_field(
                    item,
                    &["profileArn", "profile_arn", "clientId", "client_id"],
                )
                .is_some()
            {
                return Some("kiro");
            }
            return Some("chatgpt");
        }
    }

    if str_field(creds, &["profileArn", "profile_arn"]).is_some()
        || str_field(item, &["profileArn", "profile_arn"]).is_some()
    {
        return Some("kiro");
    }

    if str_field(creds, &["project_id", "projectId"]).is_some()
        || str_field(item, &["project_id", "projectId"]).is_some()
    {
        return Some("antigravity");
    }

    for tok in [access, id_tok].into_iter().flatten() {
        if let Some(p) = detect_jwt_platform(tok) {
            return Some(p);
        }
    }

    if str_field(creds, &["chatgpt_account_id", "chatgptAccountId"]).is_some()
        || item.get("tokens").is_some_and(Value::is_object)
    {
        return Some("chatgpt");
    }

    if let Some(k) = api_key {
        // ZCode 智谱/Z.AI 编码套餐 key 形如 `<id>.<secret>`（两段，非三段 JWT）
        if k.split('.').count() == 2 && !k.contains(char::is_whitespace) {
            return Some("zcode");
        }
    }

    if str_field(
        creds,
        &[
            "cursor_password",
            "cursorPassword",
            "workos_cursor_session_token",
        ],
    )
    .is_some()
    {
        return Some("cursor");
    }

    None
}

fn classify_plain_line(line: &str, explicit_hint: Option<&str>) -> Option<&'static str> {
    if let Some(h) = explicit_hint.and_then(canonical_platform_name) {
        if h != "openai_ambiguous" && h != "anthropic_ambiguous" {
            return Some(h);
        }
    }
    let t = line.trim();
    if t.is_empty() || t.starts_with('#') {
        return None;
    }
    if t.contains("__Secure-1PSID=") {
        return Some("gemini-web");
    }
    if t.starts_with("sk-ant-") {
        return Some("claude");
    }
    if t.starts_with("xai-") {
        return Some("grok");
    }
    if t.starts_with("pt-") || t.starts_with("cn pt-") || t.starts_with("global pt-") {
        return Some("qoder");
    }
    if t.contains("1//") {
        return Some("antigravity");
    }
    if t.starts_with("aoa") || t.starts_with("aor") {
        return Some("kiro");
    }
    if t.starts_with("crsr_") || t.contains("::eyJ") {
        return Some("cursor");
    }
    for seg in t.split("----").map(str::trim) {
        if seg.starts_with("eyJ") {
            if let Some(p) = detect_jwt_platform(seg) {
                return Some(p);
            }
        }
    }
    if t.contains('@') && t.contains("----") {
        return Some("cursor");
    }
    if t.starts_with("rt_") {
        return Some("chatgpt");
    }
    None
}

fn flatten_json_entries(val: Value, out: &mut Vec<Value>) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                flatten_json_entries(v, out);
            }
        }
        Value::Object(ref map) => {
            // `sub2api` 的 `DataImportRequest` 允许外包一层 `{"data": {"accounts": [...]}}`
            if let Some(inner_data) = map.get("data") {
                if inner_data.is_object() || inner_data.is_array() {
                    let before = out.len();
                    flatten_json_entries(inner_data.clone(), out);
                    if out.len() > before {
                        return;
                    }
                }
            }
            for key in ["accounts", "items", "contents"] {
                if let Some(Value::Array(arr)) = map.get(key) {
                    for v in arr {
                        flatten_json_entries(v.clone(), out);
                    }
                    return;
                }
            }
            out.push(val);
        }
        _ => {}
    }
}

impl GatewayService {
    /// 导出跨平台明文 JSON 凭证包（支持 `nexus-accounts` 原生格式或 `sub2api-data` 兼容格式）。
    pub fn export_bundle(&self, opts: BundleExportOptions) -> Result<BundleExportResult> {
        let want_platform = |p: &str| -> bool {
            opts.platforms.is_empty()
                || opts
                    .platforms
                    .iter()
                    .any(|w| canonical_platform_name(w).unwrap_or(w.trim()) == p)
        };
        let want_id =
            |id: &str| -> bool { opts.ids.is_empty() || opts.ids.iter().any(|w| w.trim() == id) };

        let mut accounts_json: Vec<Value> = Vec::new();
        let mut by_platform: BTreeMap<String, usize> = BTreeMap::new();
        let mut has_single_use_refresh = false;
        let is_sub2api = opts.format == BundleFormat::Sub2api;
        let is_cliproxy = opts.format == BundleFormat::CliProxy;
        let is_codex_auth = opts.format == BundleFormat::CodexAuth;
        let want_platform = |p: &str| -> bool {
            if is_codex_auth && p != "chatgpt" {
                return false;
            }
            want_platform(p)
        };

        let mut push_acct = |plat: &str, entry: Value| {
            *by_platform.entry(plat.to_string()).or_insert(0) += 1;
            accounts_json.push(entry);
        };

        // 1. ChatGPT
        if want_platform("chatgpt") {
            for a in self.chatgpt.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let access = self
                    .secrets
                    .get(&chatgpt_secret(&a.id, ChatGptSecret::Access))?
                    .map(|s| s.expose().to_string());
                let refresh = self
                    .secrets
                    .get(&chatgpt_secret(&a.id, ChatGptSecret::Refresh))?
                    .map(|s| s.expose().to_string());
                let id_token = self
                    .secrets
                    .get(&chatgpt_secret(&a.id, ChatGptSecret::IdToken))?
                    .map(|s| s.expose().to_string());
                if access.is_none() && refresh.is_none() {
                    continue;
                }
                if refresh.is_some() {
                    has_single_use_refresh = true;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(v) = id_token {
                    creds.insert("id_token".into(), Value::String(v));
                }
                creds.insert(
                    "chatgpt_account_id".into(),
                    Value::String(a.account_ref.clone()),
                );

                let name = a.email.clone().unwrap_or_else(|| a.account_ref.clone());
                if is_codex_auth {
                    let mut tokens = Map::new();
                    if let Some(v) = creds.get("id_token").cloned() {
                        tokens.insert("id_token".into(), v);
                    }
                    if let Some(v) = creds.get("access_token").cloned() {
                        tokens.insert("access_token".into(), v);
                    }
                    if let Some(v) = creds.get("refresh_token").cloned() {
                        tokens.insert("refresh_token".into(), v);
                    }
                    tokens.insert("account_id".into(), Value::String(a.account_ref.clone()));
                    push_acct(
                        "chatgpt",
                        json!({
                            "auth_mode": "chatgpt",
                            "OPENAI_API_KEY": Value::Null,
                            "tokens": tokens,
                            "last_refresh": now_iso(),
                        }),
                    );
                } else if is_cliproxy {
                    let mut entry = Map::new();
                    entry.insert("type".into(), Value::String("codex".into()));
                    if let Some(ref email) = a.email {
                        entry.insert("email".into(), Value::String(email.clone()));
                    }
                    entry.insert("account_id".into(), Value::String(a.account_ref.clone()));
                    if let Some(v) = creds.get("access_token").cloned() {
                        entry.insert("access_token".into(), v);
                    }
                    if let Some(v) = creds.get("refresh_token").cloned() {
                        entry.insert("refresh_token".into(), v);
                    }
                    if let Some(v) = creds.get("id_token").cloned() {
                        entry.insert("id_token".into(), v);
                    }
                    push_acct("chatgpt", Value::Object(entry));
                } else if is_sub2api {
                    push_acct(
                        "chatgpt",
                        json!({
                            "name": name,
                            "notes": a.note,
                            "platform": "openai",
                            "type": "oauth",
                            "credentials": creds,
                            "extra": { "email": a.email, "plan_type": a.plan_type },
                            "concurrency": 2,
                            "priority": 1,
                        }),
                    );
                } else {
                    push_acct(
                        "chatgpt",
                        json!({
                            "platform": "chatgpt",
                            "type": "oauth",
                            "name": name,
                            "email": a.email,
                            "plan": a.plan_type,
                            "enabled": a.enabled,
                            "note": a.note,
                            "credentials": creds,
                        }),
                    );
                }
            }
        }

        // 2. Claude
        if want_platform("claude") {
            for a in self.claude.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let access = self
                    .secrets
                    .get(&claude_secret(&a.id, ClaudeSecret::Access))?
                    .map(|s| s.expose().to_string());
                let refresh = self
                    .secrets
                    .get(&claude_secret(&a.id, ClaudeSecret::Refresh))?
                    .map(|s| s.expose().to_string());
                let api_key = self
                    .secrets
                    .get(&claude_secret(&a.id, ClaudeSecret::ApiKey))?
                    .map(|s| s.expose().to_string());
                if access.is_none() && refresh.is_none() && api_key.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(v) = api_key {
                    creds.insert("api_key".into(), Value::String(v));
                }
                creds.insert("account_uuid".into(), Value::String(a.account_ref.clone()));
                if let Some(ref em) = a.email {
                    creds.insert("email".into(), Value::String(em.clone()));
                }
                let s2a_type = match a.auth_mode.as_str() {
                    "setup_token" => "setup-token",
                    "api_key" => "apikey",
                    _ => "oauth",
                };
                if is_sub2api {
                    push_acct(
                        "claude",
                        json!({
                            "name": a.label,
                            "notes": a.note,
                            "platform": "anthropic",
                            "type": s2a_type,
                            "credentials": creds,
                            "extra": { "email": a.email, "plan": a.plan_type },
                            "concurrency": 2,
                            "priority": 1,
                        }),
                    );
                } else {
                    push_acct(
                        "claude",
                        json!({
                            "platform": "claude",
                            "type": a.auth_mode.as_str(),
                            "name": a.label,
                            "email": a.email,
                            "plan": a.plan_type,
                            "enabled": a.enabled,
                            "note": a.note,
                            "credentials": creds,
                        }),
                    );
                }
            }
        }

        // 3. Antigravity
        if want_platform("antigravity") {
            for a in self.antigravity.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let access = self
                    .secrets
                    .get(&antigravity_secret(&a.id, AntigravitySecret::Access))?
                    .map(|s| s.expose().to_string());
                let refresh = self
                    .secrets
                    .get(&antigravity_secret(&a.id, AntigravitySecret::Refresh))?
                    .map(|s| s.expose().to_string());
                if access.is_none() && refresh.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(ref pid) = a.project_id {
                    creds.insert("project_id".into(), Value::String(pid.clone()));
                }
                if let Some(ref em) = a.email {
                    creds.insert("email".into(), Value::String(em.clone()));
                }
                if is_cliproxy {
                    let mut entry = Map::new();
                    entry.insert("type".into(), Value::String("antigravity".into()));
                    if let Some(ref em) = a.email {
                        entry.insert("email".into(), Value::String(em.clone()));
                    }
                    if let Some(ref pid) = a.project_id {
                        entry.insert("project_id".into(), Value::String(pid.clone()));
                    }
                    if let Some(v) = creds.get("access_token").cloned() {
                        entry.insert("access_token".into(), v);
                    }
                    if let Some(v) = creds.get("refresh_token").cloned() {
                        entry.insert("refresh_token".into(), v);
                    }
                    push_acct("antigravity", Value::Object(entry));
                } else if is_sub2api {
                    push_acct(
                        "antigravity",
                        json!({
                            "name": a.label,
                            "notes": a.note,
                            "platform": "antigravity",
                            "type": "oauth",
                            "credentials": creds,
                            "extra": { "email": a.email, "project_id": a.project_id, "tier": a.tier },
                            "concurrency": 3,
                            "priority": 1,
                        }),
                    );
                } else {
                    push_acct(
                        "antigravity",
                        json!({
                            "platform": "antigravity",
                            "type": "oauth",
                            "name": a.label,
                            "email": a.email,
                            "project_id": a.project_id,
                            "tier": a.tier,
                            "enabled": a.enabled,
                            "note": a.note,
                            "credentials": creds,
                        }),
                    );
                }
            }
        }

        // 4. Kiro
        if want_platform("kiro") {
            for a in self.kiro.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let access = self
                    .secrets
                    .get(&kiro_secret(&a.id, KiroSecret::Access))?
                    .map(|s| s.expose().to_string());
                let refresh = self
                    .secrets
                    .get(&kiro_secret(&a.id, KiroSecret::Refresh))?
                    .map(|s| s.expose().to_string());
                let client_id = self
                    .secrets
                    .get(&kiro_secret(&a.id, KiroSecret::ClientId))?
                    .map(|s| s.expose().to_string());
                let client_secret = self
                    .secrets
                    .get(&kiro_secret(&a.id, KiroSecret::ClientSecret))?
                    .map(|s| s.expose().to_string());
                if access.is_none() && refresh.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(v) = client_id {
                    creds.insert("client_id".into(), Value::String(v));
                }
                if let Some(v) = client_secret {
                    creds.insert("client_secret".into(), Value::String(v));
                }
                if let Some(ref arn) = a.stored_profile_arn() {
                    creds.insert("profileArn".into(), Value::String(arn.clone()));
                }
                if let Some(ref m) = a.auth_method {
                    creds.insert("authMethod".into(), Value::String(m.clone()));
                }
                if let Some(ref em) = a.email {
                    creds.insert("email".into(), Value::String(em.clone()));
                }
                push_acct(
                    "kiro",
                    json!({
                        "platform": "kiro",
                        "type": "oauth",
                        "name": a.label,
                        "email": a.email,
                        "enabled": a.enabled,
                        "note": a.note,
                        "notes": a.note,
                        "credentials": creds,
                    }),
                );
            }
        }

        // 5. Grok
        if want_platform("grok") {
            for a in self.grok.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let access = self
                    .secrets
                    .get(&grok_secret(&a.id, GrokSecret::Access))?
                    .map(|s| s.expose().to_string());
                let refresh = self
                    .secrets
                    .get(&grok_secret(&a.id, GrokSecret::Refresh))?
                    .map(|s| s.expose().to_string());
                let id_token = self
                    .secrets
                    .get(&grok_secret(&a.id, GrokSecret::IdToken))?
                    .map(|s| s.expose().to_string());
                let api_key = self
                    .secrets
                    .get(&grok_secret(&a.id, GrokSecret::ApiKey))?
                    .map(|s| s.expose().to_string());
                if access.is_none() && refresh.is_none() && api_key.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(v) = id_token {
                    creds.insert("id_token".into(), Value::String(v));
                }
                if let Some(v) = api_key {
                    creds.insert("api_key".into(), Value::String(v));
                }
                push_acct(
                    "grok",
                    json!({
                        "platform": "grok",
                        "type": if a.auth_kind.as_str() == "api_key" { "apikey" } else { "oauth" },
                        "name": a.label(),
                        "email": a.email,
                        "enabled": a.enabled,
                        "note": a.note,
                        "notes": a.note,
                        "credentials": creds,
                    }),
                );
            }
        }

        // 6. Qoder
        if want_platform("qoder") {
            for a in self.qoder.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let pat = self
                    .secrets
                    .get(&qoder_secret(&a.id, QoderSecret::Pat))?
                    .map(|s| s.expose().to_string());
                let Some(pat) = pat else { continue };
                push_acct(
                    "qoder",
                    json!({
                        "platform": "qoder",
                        "type": "pat",
                        "name": a.label,
                        "email": a.email,
                        "backend": a.backend.as_str(),
                        "enabled": a.enabled,
                        "note": a.note,
                        "credentials": {
                            "pat": pat,
                            "backend": a.backend.as_str(),
                        },
                    }),
                );
            }
        }

        // 7. ZCode
        if want_platform("zcode") {
            for a in self.zcode.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let api_key = self
                    .secrets
                    .get(&zcode_secret(&a.id, ZcodeSecret::ApiKey))?
                    .map(|s| s.expose().to_string());
                let jwt = self
                    .secrets
                    .get(&zcode_secret(&a.id, ZcodeSecret::Jwt))?
                    .map(|s| s.expose().to_string());
                if api_key.is_none() && jwt.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = api_key {
                    creds.insert("api_key".into(), Value::String(v));
                }
                if let Some(v) = jwt {
                    creds.insert("access_token".into(), Value::String(v));
                }
                creds.insert("provider".into(), Value::String(a.provider.as_str().into()));
                push_acct(
                    "zcode",
                    json!({
                        "platform": "zcode",
                        "type": a.plan.as_str(),
                        "name": a.label,
                        "provider": a.provider.as_str(),
                        "enabled": a.enabled,
                        "note": a.note,
                        "credentials": creds,
                    }),
                );
            }
        }

        // 8. Gemini Web
        if want_platform("gemini-web") {
            for a in self.gemini_web.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let Ok(cookie) = self.gemini_web.cookie(a.id.as_str()) else {
                    continue;
                };
                push_acct(
                    "gemini-web",
                    json!({
                        "platform": "gemini-web",
                        "type": "cookie",
                        "name": a.label,
                        "email": a.email,
                        "enabled": a.enabled,
                        "note": a.note,
                        "credentials": {
                            "cookie": cookie.expose(),
                        },
                    }),
                );
            }
        }

        // 9. Cursor
        if want_platform("cursor") {
            for a in self.accounts.repo.list()? {
                if !want_id(a.id.as_str()) {
                    continue;
                }
                let refresh = self
                    .secrets
                    .get(&account_secret(&a.id, AccountSecret::Refresh))?
                    .map(|s| s.expose().to_string());
                let access = self
                    .secrets
                    .get(&account_secret(&a.id, AccountSecret::Access))?
                    .map(|s| s.expose().to_string());
                let api_key = self
                    .secrets
                    .get(&account_secret(&a.id, AccountSecret::ApiKey))?
                    .map(|s| s.expose().to_string());
                let cursor_pw = self
                    .secrets
                    .get(&account_secret(&a.id, AccountSecret::CursorPassword))?
                    .map(|s| s.expose().to_string());
                if refresh.is_none() && access.is_none() && api_key.is_none() {
                    continue;
                }
                let mut creds = Map::new();
                if let Some(v) = access {
                    creds.insert("access_token".into(), Value::String(v));
                }
                if let Some(v) = refresh {
                    creds.insert("refresh_token".into(), Value::String(v));
                }
                if let Some(v) = api_key {
                    creds.insert("api_key".into(), Value::String(v));
                }
                if let Some(v) = cursor_pw {
                    creds.insert("cursor_password".into(), Value::String(v));
                }
                push_acct(
                    "cursor",
                    json!({
                        "platform": "cursor",
                        "type": "oauth",
                        "name": a.email,
                        "email": a.email,
                        "note": a.note,
                        "credentials": creds,
                    }),
                );
            }
        }

        // 10. API Key Providers
        if want_platform("provider") {
            for p in key_providers::list(&self.db)? {
                if !want_id(&p.id) {
                    continue;
                }
                let Some(secret) = self.secrets.get(&key_provider_secret(&p.id))? else {
                    continue;
                };
                let creds = json!({
                    "api_key": secret.expose(),
                    "base_url": p.base_url,
                    "api_format": p.api_format.as_str(),
                    "auth_field": p.auth_field.as_str(),
                    "models": p.models,
                    "website": p.website,
                });
                if is_sub2api {
                    let s2a_plat = if p.api_format == ApiFormat::Anthropic {
                        "anthropic"
                    } else {
                        "openai"
                    };
                    push_acct(
                        "provider",
                        json!({
                            "name": p.name,
                            "platform": s2a_plat,
                            "type": "apikey",
                            "credentials": creds,
                            "concurrency": 5,
                            "priority": 1,
                        }),
                    );
                } else {
                    push_acct(
                        "provider",
                        json!({
                            "platform": "provider",
                            "type": "apikey",
                            "id": p.id,
                            "name": p.name,
                            "enabled": p.enabled,
                            "credentials": creds,
                        }),
                    );
                }
            }
        }

        let total = accounts_json.len();
        let envelope = if is_cliproxy || is_codex_auth {
            if accounts_json.len() == 1 {
                accounts_json.into_iter().next().unwrap()
            } else {
                Value::Array(accounts_json)
            }
        } else if is_sub2api {
            json!({
                "type": SUB2API_BUNDLE_TYPE,
                "version": 1,
                "exported_at": now_iso(),
                "proxies": [],
                "accounts": accounts_json,
            })
        } else {
            json!({
                "type": NEXUS_BUNDLE_TYPE,
                "version": 1,
                "exported_at": now_iso(),
                "accounts": accounts_json,
            })
        };
        let rendered = serde_json::to_string_pretty(&envelope)
            .map_err(|e| AppError::internal(format!("序列化导出 JSON 失败：{e}")))?;

        Ok(BundleExportResult {
            format: opts.format,
            total,
            by_platform,
            has_single_use_refresh,
            json: rendered,
        })
    }

    /// 跨平台万能导入：自动嗅探 JSON 包、单文件、数组、多行文本并落库，可选自动创建/并入通道。
    pub async fn import_bundle(&self, opts: BundleImportOptions) -> Result<BundleImportResult> {
        let raw = opts.text.trim();
        if raw.is_empty() {
            return Err(AppError::invalid("导入内容为空。"));
        }
        let hint = opts
            .platform
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));
        let global_note = opts
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let mut result = BundleImportResult::default();
        let mut touched_platforms: BTreeSet<String> = BTreeSet::new();

        // 先尝试按 JSON 流解析（兼容整包 JSON、JSON 数组、NDJSON、多个 JSON 文件直接拼接）
        let mut json_items: Vec<Value> = Vec::new();
        let mut parsed_any_json = false;
        if raw.starts_with('{') || raw.starts_with('[') {
            let stream = serde_json::Deserializer::from_str(raw).into_iter::<Value>();
            for item in stream {
                match item {
                    Ok(v) => {
                        parsed_any_json = true;
                        flatten_json_entries(v, &mut json_items);
                    }
                    Err(_) => break,
                }
            }
        }

        if parsed_any_json {
            for item in json_items {
                let Some(plat) = classify_json_item(&item, hint) else {
                    Self::record_import_err(
                        &mut result,
                        "unknown",
                        "有一条 JSON 记录无法识别所属平台（缺少特征凭证字段）".to_string(),
                    );
                    continue;
                };
                let item_note = global_note
                    .map(str::to_string)
                    .or_else(|| str_field(&item, &["note", "notes"]).map(str::to_string));
                match self
                    .import_one_json_item(plat, &item, item_note.as_deref())
                    .await
                {
                    Ok(n) if n > 0 => {
                        Self::record_import_ok(&mut result, plat, n);
                        touched_platforms.insert(plat.to_string());
                    }
                    Ok(_) => {}
                    Err(e) => {
                        Self::record_import_err(&mut result, plat, e.message);
                    }
                }
            }
        } else {
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                if trimmed.starts_with('{') || trimmed.starts_with('[') {
                    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                        let mut sub = Vec::new();
                        flatten_json_entries(v, &mut sub);
                        for item in sub {
                            if let Some(plat) = classify_json_item(&item, hint) {
                                match self.import_one_json_item(plat, &item, global_note).await {
                                    Ok(n) if n > 0 => {
                                        Self::record_import_ok(&mut result, plat, n);
                                        touched_platforms.insert(plat.to_string());
                                    }
                                    Ok(_) => {}
                                    Err(e) => Self::record_import_err(&mut result, plat, e.message),
                                }
                            }
                        }
                        continue;
                    }
                }
                let Some(plat) = classify_plain_line(trimmed, hint) else {
                    Self::record_import_err(
                        &mut result,
                        hint.unwrap_or("unknown"),
                        format!(
                            "无法识别该行凭证格式：{}",
                            trimmed.chars().take(28).collect::<String>()
                        ),
                    );
                    continue;
                };
                match self.import_one_plain_line(plat, trimmed, global_note).await {
                    Ok(n) if n > 0 => {
                        Self::record_import_ok(&mut result, plat, n);
                        touched_platforms.insert(plat.to_string());
                    }
                    Ok(_) => {}
                    Err(e) => Self::record_import_err(&mut result, plat, e.message),
                }
            }
        }

        if result.accepted == 0 {
            let first = result
                .errors
                .first()
                .cloned()
                .unwrap_or_else(|| "未发现有效账号凭证。".to_string());
            return Err(AppError::invalid(format!("未能导入任何账号：{first}")).with_hint(
                "支持 nexus-accounts / sub2api-data 整包 JSON、CLIProxyAPI JSON、~/.codex/auth.json、~/.claude/.credentials.json 或批量凭证行。",
            ));
        }

        if opts.auto_channel {
            for plat in &touched_platforms {
                if let Ok(Some(ch_id)) = self.ensure_platform_channel_enrolled(plat) {
                    if !result.ensured_channels.contains(&ch_id) {
                        result.ensured_channels.push(ch_id);
                    }
                }
            }
            self.rebuild();
        }

        result.default_channel = self.settings().default_channel;
        Ok(result)
    }

    fn record_import_ok(res: &mut BundleImportResult, plat: &str, count: usize) {
        res.accepted += count;
        res.by_platform
            .entry(plat.to_string())
            .or_default()
            .accepted += count;
    }

    fn record_import_err(res: &mut BundleImportResult, plat: &str, msg: String) {
        res.failed += 1;
        let entry = res.by_platform.entry(plat.to_string()).or_default();
        entry.failed += 1;
        if entry.errors.len() < 5 {
            entry.errors.push(msg.clone());
        }
        if res.errors.len() < 10 {
            res.errors.push(format!("[{plat}] {msg}"));
        }
    }

    async fn import_one_json_item(
        &self,
        plat: &str,
        item: &Value,
        note: Option<&str>,
    ) -> Result<usize> {
        let creds = item
            .get("credentials")
            .filter(|v| v.is_object())
            .unwrap_or(item);
        let serialized = serde_json::to_string(item)
            .map_err(|e| AppError::internal(format!("序列化条目失败：{e}")))?;

        match plat {
            "chatgpt" => {
                let outcome = self.chatgpt.import_dump(&serialized, note).await?;
                Ok((outcome.created + outcome.updated) as usize)
            }
            "claude" => {
                let report = self.claude.import_text(&serialized, note).await?;
                Ok(report.accounts.len())
            }
            "antigravity" => {
                let _acct = self
                    .antigravity
                    .import_text(&serialized, note.map(str::to_string))
                    .await?;
                Ok(1)
            }
            "kiro" => {
                let report = self.kiro.import_dump(&serialized, note).await?;
                Ok(report.accepted as usize)
            }
            "grok" => {
                if let Some(api_key) =
                    str_field(creds, &["api_key", "apiKey"]).filter(|k| k.starts_with("xai-"))
                {
                    self.grok.import_text(api_key, note).await?;
                } else {
                    let target = if item.get("credentials").is_some() {
                        serde_json::to_string(creds).unwrap_or(serialized)
                    } else {
                        serialized
                    };
                    self.grok.import_text(&target, note).await?;
                }
                Ok(1)
            }
            "qoder" => {
                let pat = str_field(creds, &["pat", "token", "api_key"])
                    .ok_or_else(|| AppError::invalid("Qoder JSON 缺少 `pat` 字段"))?;
                let backend_str = str_field(creds, &["backend"])
                    .or_else(|| str_field(item, &["backend"]))
                    .unwrap_or("global");
                let report = self
                    .qoder
                    .import_text(pat, QoderBackend::parse(backend_str), note)
                    .await?;
                Ok(report.accounts.len())
            }
            "zcode" => {
                let token = str_field(
                    creds,
                    &["api_key", "apiKey", "access_token", "jwt", "token"],
                )
                .ok_or_else(|| AppError::invalid("ZCode JSON 缺少 `api_key` 或 `jwt` 字段"))?;
                let prov_str = str_field(creds, &["provider"])
                    .or_else(|| str_field(item, &["provider"]))
                    .unwrap_or("zai");
                let report = self
                    .zcode
                    .import_text(token, ZcodeProvider::parse(prov_str), note)?;
                Ok(report.created + report.updated)
            }
            "gemini-web" => {
                let cookie = str_field(creds, &["cookie"])
                    .ok_or_else(|| AppError::invalid("Gemini-Web JSON 缺少 `cookie` 字段"))?;
                let email = str_field(item, &["email"])
                    .or_else(|| str_field(creds, &["email"]))
                    .map(str::to_string);
                self.gemini_web
                    .import_cookie(cookie, email, note.map(str::to_string))?;
                Ok(1)
            }
            "cursor" => {
                let email = str_field(item, &["email", "name"])
                    .or_else(|| str_field(creds, &["email"]))
                    .unwrap_or("");
                let token = str_field(
                    creds,
                    &[
                        "refresh_token",
                        "refreshToken",
                        "access_token",
                        "accessToken",
                        "api_key",
                        "apiKey",
                    ],
                )
                .ok_or_else(|| AppError::invalid("Cursor JSON 缺少 token 字段"))?;
                let pw = str_field(creds, &["cursor_password", "cursorPassword"]);
                let line = match (email.is_empty(), pw) {
                    (false, Some(p)) => format!("{email}----{p}----{token}"),
                    (false, None) => format!("{email}----{token}"),
                    (true, _) => token.to_string(),
                };
                self.import_cursor_lines(&line, note)
            }
            "provider" => {
                let name = str_field(item, &["name"])
                    .or_else(|| str_field(creds, &["name"]))
                    .unwrap_or("导入供应商")
                    .to_string();
                let base_url = str_field(creds, &["base_url", "baseUrl"])
                    .or_else(|| str_field(item, &["base_url", "baseUrl"]))
                    .ok_or_else(|| AppError::invalid("API 供应商缺少 `base_url`"))?
                    .to_string();
                let api_key = str_field(creds, &["api_key", "apiKey"])
                    .or_else(|| str_field(item, &["api_key", "apiKey"]))
                    .ok_or_else(|| AppError::invalid("API 供应商缺少 `api_key`"))?
                    .to_string();
                let fmt_raw = str_field(creds, &["api_format", "apiFormat"])
                    .or_else(|| str_field(item, &["platform"]))
                    .unwrap_or("openai_chat");
                let api_format = match fmt_raw.to_ascii_lowercase().as_str() {
                    "anthropic" => ApiFormat::Anthropic,
                    "openai_responses" | "responses" => ApiFormat::OpenaiResponses,
                    "workbuddy" | "codebuddy" => ApiFormat::Workbuddy,
                    "codearts" | "codeart" => ApiFormat::Codearts,
                    "doubao" => ApiFormat::Doubao,
                    _ => ApiFormat::OpenaiChat,
                };
                let auth_raw =
                    str_field(creds, &["auth_field", "authField"]).unwrap_or("auth_token");
                let auth_field = if auth_raw.eq_ignore_ascii_case("api_key")
                    || auth_raw.eq_ignore_ascii_case("x-api-key")
                {
                    AuthField::ApiKey
                } else {
                    AuthField::AuthToken
                };
                let mut models: Vec<String> = creds
                    .get("models")
                    .or_else(|| item.get("models"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                if models.is_empty() {
                    if let Some(mapping) = creds.get("model_mapping").and_then(Value::as_object) {
                        models.extend(mapping.keys().cloned());
                    }
                }
                if models.is_empty() {
                    models.push(if api_format == ApiFormat::Anthropic {
                        "claude-sonnet-4-5".to_string()
                    } else {
                        "gpt-4.1".to_string()
                    });
                }
                let website = str_field(creds, &["website"])
                    .or_else(|| str_field(item, &["website"]))
                    .map(str::to_string);
                let existing_id = str_field(item, &["id"])
                    .and_then(|id| key_providers::get(&self.db, id).ok().map(|p| p.id))
                    .or_else(|| {
                        key_providers::find_by_name(&self.db, &name)
                            .ok()
                            .flatten()
                            .map(|p| p.id)
                    });
                key_providers::save(
                    &self.db,
                    self.secrets.as_ref(),
                    KeyProviderInput {
                        id: existing_id,
                        name,
                        website,
                        base_url,
                        api_format,
                        auth_field,
                        models,
                        enabled: item.get("enabled").and_then(Value::as_bool),
                        api_key: Some(api_key),
                    },
                )?;
                Ok(1)
            }
            other => Err(AppError::invalid(format!("不支持导入平台 `{other}`"))),
        }
    }

    async fn import_one_plain_line(
        &self,
        plat: &str,
        line: &str,
        note: Option<&str>,
    ) -> Result<usize> {
        match plat {
            "chatgpt" => {
                let out = self.chatgpt.import_dump(line, note).await?;
                Ok((out.created + out.updated) as usize)
            }
            "claude" => {
                let rep = self.claude.import_text(line, note).await?;
                Ok(rep.accounts.len())
            }
            "antigravity" => {
                self.antigravity
                    .import_text(line, note.map(str::to_string))
                    .await?;
                Ok(1)
            }
            "kiro" => {
                let rep = self.kiro.import_dump(line, note).await?;
                Ok(rep.accepted as usize)
            }
            "grok" => {
                self.grok.import_text(line, note).await?;
                Ok(1)
            }
            "qoder" => {
                let rep = self
                    .qoder
                    .import_text(line, QoderBackend::Global, note)
                    .await?;
                Ok(rep.accounts.len())
            }
            "zcode" => {
                let rep = self.zcode.import_text(line, ZcodeProvider::Zai, note)?;
                Ok(rep.created + rep.updated)
            }
            "gemini-web" => {
                self.gemini_web
                    .import_cookie(line, None, note.map(str::to_string))?;
                Ok(1)
            }
            "cursor" => self.import_cursor_lines(line, note),
            other => Err(AppError::invalid(format!(
                "纯文本行暂不支持直接导入 `{other}`"
            ))),
        }
    }

    fn import_cursor_lines(&self, text: &str, note: Option<&str>) -> Result<usize> {
        let (accepted, _) = nexus_accounts::preview_import(text);
        if accepted.is_empty() {
            return Err(AppError::invalid("未能解析出有效的 Cursor 账号凭证。"));
        }
        let mut count = 0usize;
        for parsed in accepted {
            let mut new_acct: NewAccount = parsed.into();
            if let Some(n) = note {
                new_acct.note = Some(n.to_string());
            }
            self.accounts.repo.upsert(new_acct)?;
            count += 1;
        }
        Ok(count)
    }

    /// 确保 `platform_id` 拥有一条就绪通道并把全部已启用的账号纳管进去；
    /// 若当前 `default_channel` 未就绪（如初始 `cursor` 或悬空通道），顺手切到这条新就绪的通道。
    pub fn ensure_platform_channel_enrolled(&self, platform_id: &str) -> Result<Option<String>> {
        if platform_id == "cursor" {
            let emails: Vec<String> = self
                .accounts
                .repo
                .list()?
                .into_iter()
                .filter(|a| a.archived_at.is_none())
                .map(|a| a.email)
                .collect();
            if !emails.is_empty() {
                let _ = self.enroll(&emails);
            }
            return Ok(None);
        }

        let Some(_info) = crate::platform::platform(platform_id) else {
            return Ok(None);
        };
        let enabled_ids: Vec<String> = self
            .channel_accounts(platform_id)?
            .into_iter()
            .filter(|a| a.enabled)
            .map(|a| a.id)
            .collect();
        if enabled_ids.is_empty() {
            return Ok(None);
        }

        let existing_for_plat: Vec<_> = self
            .store
            .list()
            .into_iter()
            .filter(|c| c.platform == platform_id)
            .collect();

        let target_channel_id = if existing_for_plat.is_empty() {
            let st = self.create_channel(ChannelInput {
                platform: platform_id.to_string(),
                id: None,
                label: None,
                members: enabled_ids,
                multiplier_bps: 10_000,
            })?;
            st.channels
                .last()
                .map(|c| c.id.to_string())
                .unwrap_or_else(|| platform_id.to_string())
        } else {
            let primary = existing_for_plat
                .iter()
                .find(|c| c.id == platform_id)
                .unwrap_or(&existing_for_plat[0]);
            let already_assigned: BTreeSet<String> = existing_for_plat
                .iter()
                .flat_map(|c| c.members.list().into_iter().map(|m| m.id))
                .collect();
            let mut next_members: Vec<String> =
                primary.members.list().into_iter().map(|m| m.id).collect();
            let mut changed = false;
            for id in enabled_ids {
                if !already_assigned.contains(&id) && !next_members.contains(&id) {
                    next_members.push(id);
                    changed = true;
                }
            }
            let pid = primary.id.clone();
            if changed {
                self.update_channel(
                    &pid,
                    ChannelPatch {
                        label: None,
                        members: Some(next_members),
                        multiplier_bps: None,
                    },
                )?;
            }
            pid
        };

        // 如果当前默认通道不可用（如出厂 `cursor` 或成员为 0 的空通道），自动切到刚就绪的通道。
        let st = self.status()?;
        let cur_def = st.settings.default_channel.trim();
        let def_ready = st
            .channels
            .iter()
            .find(|c| c.id == cur_def)
            .is_some_and(|c| c.ready);
        if !def_ready && cur_def != crate::channel::MESH {
            let _ = self.update_settings(crate::service::SettingsPatch {
                default_channel: Some(target_channel_id.clone()),
                ..Default::default()
            });
        }

        Ok(Some(target_channel_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::SubscriptionServices;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use nexus_accounts::AccountsService;
    use nexus_antigravity::AntigravityService;
    use nexus_chatgpt::ChatGptService;
    use nexus_claude::ClaudeService;
    use nexus_cursor::Cursor;
    use nexus_gemini_web::GeminiWebService;
    use nexus_grok::GrokService;
    use nexus_kiro::KiroService;
    use nexus_mesh::{MeshConfig, MeshService};
    use nexus_qoder::QoderService;
    use nexus_store::{Db, SecretStore, SqliteSecrets};
    use nexus_zcode::ZcodeService;
    use std::sync::Arc;

    fn make_fake_jwt(payload: Value) -> String {
        let head = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        format!("{head}.{body}.fakesig")
    }

    fn test_gateway() -> Arc<GatewayService> {
        let dir = tempfile::tempdir().unwrap();
        let db = Arc::new(Db::open(dir.path().join("test.db")).unwrap());
        let secrets: Arc<dyn SecretStore> = Arc::new(SqliteSecrets::new(db.clone()));
        let cursor = Arc::new(Cursor::at(dir.path().join("cursor")));
        let accounts = Arc::new(AccountsService::new(db.clone(), secrets.clone()));
        let subs = SubscriptionServices {
            chatgpt: Arc::new(ChatGptService::new(db.clone(), secrets.clone())),
            grok: Arc::new(GrokService::new(db.clone(), secrets.clone())),
            kiro: Arc::new(KiroService::new(db.clone(), secrets.clone())),
            zcode: Arc::new(ZcodeService::new(db.clone(), secrets.clone())),
            qoder: Arc::new(QoderService::new(db.clone(), secrets.clone())),
            claude: Arc::new(ClaudeService::new(db.clone(), secrets.clone())),
            antigravity: Arc::new(AntigravityService::new(db.clone(), secrets.clone())),
            gemini_web: Arc::new(GeminiWebService::new(db.clone(), secrets.clone())),
            mesh: Arc::new(MeshService::new(MeshConfig::default())),
        };
        // Keep TempDir path open in SQLite (already opened file handle)
        std::mem::forget(dir);
        Arc::new(GatewayService::with_services(
            db, secrets, cursor, accounts, subs,
        ))
    }

    #[tokio::test]
    async fn sub2api_bundle_mixed_import_and_nexus_roundtrip() {
        let gw1 = test_gateway();
        let cg_jwt = make_fake_jwt(json!({
            "exp": 1999999999i64,
            "https://api.openai.com/profile": { "email": "alice@openai.test" },
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acct_alice_001",
                "chatgpt_plan_type": "pro"
            }
        }));

        let s2a_bundle = json!({
            "type": "sub2api-data",
            "version": 1,
            "accounts": [
                {
                    "name": "Alice Pro",
                    "notes": "主力号",
                    "platform": "openai",
                    "type": "oauth",
                    "credentials": {
                        "access_token": cg_jwt,
                        "refresh_token": "rt_alice_secret_refresh_token_12345"
                    }
                },
                {
                    "name": "Bob Claude",
                    "notes": "Claude Max",
                    "platform": "anthropic",
                    "type": "oauth",
                    "credentials": {
                        "access_token": "oat_bob_claude_access_123456",
                        "refresh_token": "sk-ant-ort01-bob_refresh_123456",
                        "account_uuid": "uuid-bob-001"
                    },
                    "extra": {
                        "email": "bob@claude.test",
                        "plan": "Max"
                    }
                },
                {
                    "name": "Carol Antigravity",
                    "platform": "antigravity",
                    "type": "oauth",
                    "credentials": {
                        "access_token": "ya29.carol_ag_token_123456",
                        "refresh_token": "1//0g_carol_offline_refresh_token",
                        "project_id": "cloudaicompanion-carol",
                        "email": "carol@google.test"
                    }
                },
                {
                    "name": "DeepSeek API",
                    "platform": "openai",
                    "type": "apikey",
                    "credentials": {
                        "api_key": "sk-ds-1234567890",
                        "base_url": "https://api.deepseek.com/v1",
                        "models": ["deepseek-chat", "deepseek-reasoner"]
                    }
                }
            ]
        });

        let imp = gw1
            .import_bundle(BundleImportOptions {
                text: s2a_bundle.to_string(),
                platform: None,
                note: None,
                auto_channel: true,
            })
            .await
            .expect("sub2api mixed bundle should import cleanly");

        assert_eq!(imp.accepted, 4);
        assert_eq!(imp.failed, 0);
        assert_eq!(imp.ensured_channels.len(), 4);
        assert_ne!(imp.default_channel, "cursor");

        // Export in Nexus format and import into a brand-new GatewayService!
        let exported = gw1
            .export_bundle(BundleExportOptions {
                format: BundleFormat::Nexus,
                platforms: Vec::new(),
                ids: Vec::new(),
            })
            .expect("export_bundle should succeed");
        assert_eq!(exported.total, 4);
        assert!(exported.has_single_use_refresh);

        let gw2 = test_gateway();
        let imp2 = gw2
            .import_bundle(BundleImportOptions {
                text: exported.json.clone(),
                platform: None,
                note: None,
                auto_channel: true,
            })
            .await
            .expect("re-importing nexus-accounts bundle should succeed");
        assert_eq!(imp2.accepted, 4);
        assert_eq!(imp2.failed, 0);
        assert_eq!(gw2.chatgpt.list().unwrap().len(), 1);
        assert_eq!(gw2.claude.list().unwrap().len(), 1);
        assert_eq!(gw2.antigravity.list().unwrap().len(), 1);
        assert_eq!(key_providers::list(&gw2.db).unwrap().len(), 1);

        // Idempotent re-import into the same instance updates existing rows without duplicates
        let imp3 = gw2
            .import_bundle(BundleImportOptions {
                text: exported.json,
                platform: None,
                note: None,
                auto_channel: true,
            })
            .await
            .expect("idempotent re-import should succeed");
        assert_eq!(imp3.accepted, 4);
        assert_eq!(imp3.failed, 0);
        assert_eq!(key_providers::list(&gw2.db).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn cpa_type_tagged_json_array_auto_classifies() {
        let gw = test_gateway();
        let cg_jwt = make_fake_jwt(json!({
            "exp": 1999999999i64,
            "https://api.openai.com/profile": { "email": "dev@openai.test" },
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acct_dev_002",
                "chatgpt_plan_type": "plus"
            }
        }));
        let cpa_files = json!([
            {
                "type": "codex",
                "access_token": cg_jwt,
                "refresh_token": "rt_dev_refresh_99999"
            },
            {
                "type": "claude",
                "accessToken": "oat_cpa_claude_999",
                "refreshToken": "sk-ant-ort01-cpa_999",
                "email": "cpa@claude.test"
            }
        ]);

        let imp = gw
            .import_bundle(BundleImportOptions {
                text: cpa_files.to_string(),
                platform: None,
                note: Some("来自 CPA".into()),
                auto_channel: true,
            })
            .await
            .unwrap();
        assert_eq!(imp.accepted, 2);
        assert_eq!(imp.by_platform["chatgpt"].accepted, 1);
        assert_eq!(imp.by_platform["claude"].accepted, 1);
    }

    #[tokio::test]
    async fn codex_auth_and_cliproxy_export_round_trip_for_chatgpt_and_antigravity() {
        let gw = test_gateway();
        let cg_jwt = make_fake_jwt(json!({
            "exp": 1999999999i64,
            "https://api.openai.com/profile": { "email": "codex-export@openai.test" },
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acct_codex_exp_01",
                "chatgpt_plan_type": "pro"
            }
        }));
        let seed = json!([
            {
                "type": "codex",
                "access_token": cg_jwt,
                "refresh_token": "rt_codex_export_token_00001"
            },
            {
                "type": "antigravity",
                "email": "ag-export@google.test",
                "project_id": "gcp-proj-export-01",
                "access_token": "ya29.fake_ag_export",
                "refresh_token": "1//fake_ag_refresh_01"
            }
        ]);
        let imp = gw
            .import_bundle(BundleImportOptions {
                text: seed.to_string(),
                platform: None,
                note: None,
                auto_channel: false,
            })
            .await
            .unwrap();
        assert_eq!(imp.accepted, 2);

        // 1. Codex 原生 ~/.codex/auth.json 导出并可原样导入回新库
        let codex_auth = gw
            .export_bundle(BundleExportOptions {
                format: BundleFormat::CodexAuth,
                platforms: vec![],
                ids: vec![],
            })
            .unwrap();
        assert_eq!(codex_auth.total, 1);
        assert_eq!(codex_auth.by_platform.get("chatgpt"), Some(&1));
        let parsed_auth: Value = serde_json::from_str(&codex_auth.json).unwrap();
        assert_eq!(parsed_auth["auth_mode"], "chatgpt");
        assert_eq!(parsed_auth["tokens"]["account_id"], "acct_codex_exp_01");
        assert_eq!(
            parsed_auth["tokens"]["refresh_token"],
            "rt_codex_export_token_00001"
        );

        // 2. Antigravity CLIProxyAPI 扁平格式导出并可原样导入回新库
        let ag_cpa = gw
            .export_bundle(BundleExportOptions {
                format: BundleFormat::CliProxy,
                platforms: vec!["antigravity".into()],
                ids: vec![],
            })
            .unwrap();
        assert_eq!(ag_cpa.total, 1);
        let parsed_ag: Value = serde_json::from_str(&ag_cpa.json).unwrap();
        assert_eq!(parsed_ag["type"], "antigravity");
        assert_eq!(parsed_ag["email"], "ag-export@google.test");
        assert_eq!(parsed_ag["project_id"], "gcp-proj-export-01");
        assert_eq!(parsed_ag["refresh_token"], "1//fake_ag_refresh_01");

        // 3. 两个导出文件都能原样导入到一个全新网关
        let gw2 = test_gateway();
        let imp_codex = gw2
            .import_bundle(BundleImportOptions {
                text: codex_auth.json,
                platform: None,
                note: None,
                auto_channel: false,
            })
            .await
            .unwrap();
        assert_eq!(imp_codex.accepted, 1);
        assert_eq!(imp_codex.by_platform["chatgpt"].accepted, 1);

        let imp_ag = gw2
            .import_bundle(BundleImportOptions {
                text: ag_cpa.json,
                platform: None,
                note: None,
                auto_channel: false,
            })
            .await
            .unwrap();
        assert_eq!(imp_ag.accepted, 1);
        assert_eq!(imp_ag.by_platform["antigravity"].accepted, 1);
    }
}
