//! 华为云 CodeArts（盘古助手 / 码道）原生协议与 `SDK-HMAC-SHA256` 签名。
//!
//! 协议出处：`niyouqianma/workbuddy2api-hub`（`wb_codearts.py`、`wb_codearts_crypto.py`）
//! 及 `zhuweiyou/codearts2api`：
//!
//! - 聊天端点：`POST https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions`
//! - 签名算法：华为云 `SDK-HMAC-SHA256`（CanonicalURI 每段 percent-encode 且末尾补 `/`、
//!   全头小写排序、payload 哈希填 `X-Sdk-Content-Sha256`、可选 STS `X-Security-Token`）；
//! - 福利模型（如 `deepseek-v4-flash-0731`、`deepseek-v4-pro-0813`、`glm-5.3-flash`）
//!   需附带 `maas_type: benefit` 请求头。
//!
//! 凭证支持三种写法（存入 `KeyProvider` 的 `api_key`）：
//! 1. JSON：`{"access_key":"...","secret_key":"...","security_token":"...","auth_token":"..."}`
//! 2. 冒号分段：`ak:sk`、`ak:sk:security_token` 或 `ak:sk:security_token:auth_token`
//! 3. 裸 token：直接走 `x-auth-token`（兼容代理转发场景）

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const SIGNING_ALGORITHM: &str = "SDK-HMAC-SHA256";
pub const HEADER_MAAS_TYPE: &str = "maas_type";
pub const MAAS_BENEFIT: &str = "benefit";

/// 限时福利模型清单（出处：`wb_codearts.py` `SEED_BENEFIT_MODELS`）。
pub const BENEFIT_MODELS: &[&str] = &[
    "deepseek-v4-flash-0731",
    "deepseek-v4-pro-0813",
    "glm-5.3-flash",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeArtsCredentials {
    pub access_key: Option<String>,
    pub secret_key: Option<String>,
    pub security_token: Option<String>,
    pub auth_token: Option<String>,
}

#[derive(Deserialize)]
struct JsonCreds {
    #[serde(alias = "accessKey", alias = "ak")]
    access_key: Option<String>,
    #[serde(alias = "secretKey", alias = "sk")]
    secret_key: Option<String>,
    #[serde(alias = "securityToken", alias = "sts_token")]
    security_token: Option<String>,
    #[serde(alias = "authToken", alias = "x_auth_token", alias = "access_token")]
    auth_token: Option<String>,
}

impl CodeArtsCredentials {
    pub fn parse(raw: &str) -> Self {
        let trimmed = raw.trim();
        if trimmed.starts_with('{') {
            if let Ok(parsed) = serde_json::from_str::<JsonCreds>(trimmed) {
                return Self {
                    access_key: parsed.access_key.filter(|s| !s.trim().is_empty()),
                    secret_key: parsed.secret_key.filter(|s| !s.trim().is_empty()),
                    security_token: parsed.security_token.filter(|s| !s.trim().is_empty()),
                    auth_token: parsed.auth_token.filter(|s| !s.trim().is_empty()),
                };
            }
        }
        let parts: Vec<&str> = trimmed.split(':').collect();
        if parts.len() >= 2 && !parts[0].trim().is_empty() && !parts[1].trim().is_empty() {
            return Self {
                access_key: Some(parts[0].trim().to_string()),
                secret_key: Some(parts[1].trim().to_string()),
                security_token: parts
                    .get(2)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                auth_token: parts
                    .get(3)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            };
        }
        Self {
            access_key: None,
            secret_key: None,
            security_token: None,
            auth_token: if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            },
        }
    }
}

pub fn is_benefit_model(model: &str) -> bool {
    let m = model.trim();
    BENEFIT_MODELS.iter().any(|b| b.eq_ignore_ascii_case(m))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex_lower(&digest)
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        let h = Sha256::digest(key);
        k[..32].copy_from_slice(&h);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer.finalize());
    out
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn pct_encode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        let unreserved = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

fn canonical_uri(path: &str) -> String {
    let p = if path.is_empty() { "/" } else { path };
    let mut encoded = p.split('/').map(pct_encode).collect::<Vec<_>>().join("/");
    if !encoded.ends_with('/') {
        encoded.push('/');
    }
    encoded
}

fn canonical_query(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut pairs: Vec<(String, String)> = raw
        .split('&')
        .filter(|s| !s.is_empty())
        .map(|pair| match pair.split_once('=') {
            Some((k, v)) => (k.to_string(), v.to_string()),
            None => (pair.to_string(), String::new()),
        })
        .collect();
    pairs.sort();
    pairs
        .into_iter()
        .map(|(k, v)| format!("{}={}", pct_encode(&k), pct_encode(&v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn utc_sdk_date_now() -> String {
    let now = time::OffsetDateTime::now_utc();
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
    )
}

/// 生成华为云 `SDK-HMAC-SHA256` 签名头集合（与 `wb_codearts_crypto.py::sign_request` 逐项对齐）。
#[allow(clippy::too_many_arguments)]
pub fn sign_sdk_hmac_sha256(
    method: &str,
    url: &str,
    base_headers: &[(String, String)],
    body: &[u8],
    access_key: &str,
    secret_key: &str,
    security_token: Option<&str>,
    x_date: Option<&str>,
) -> Vec<(String, String)> {
    let parsed = reqwest::Url::parse(url).ok();
    let host = parsed
        .as_ref()
        .map(|u| match u.port() {
            Some(p) => format!("{}:{p}", u.host_str().unwrap_or("")),
            None => u.host_str().unwrap_or("").to_string(),
        })
        .unwrap_or_default();
    let path = parsed.as_ref().map(|u| u.path()).unwrap_or("/");
    let query = parsed.as_ref().and_then(|u| u.query()).unwrap_or("");

    let date = x_date.map(str::to_string).unwrap_or_else(utc_sdk_date_now);
    let payload_hash = sha256_hex(body);

    let mut headers_map: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in base_headers {
        headers_map.insert(k.to_ascii_lowercase(), v.trim().to_string());
    }
    headers_map.insert("x-sdk-date".into(), date.clone());
    headers_map.insert("host".into(), host.clone());
    headers_map.insert("x-sdk-content-sha256".into(), payload_hash.clone());
    if let Some(st) = security_token.filter(|s| !s.is_empty()) {
        headers_map.insert("x-security-token".into(), st.to_string());
    }

    let mut canonical_headers = String::new();
    let mut signed_keys = Vec::with_capacity(headers_map.len());
    for (k, v) in &headers_map {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v);
        canonical_headers.push('\n');
        signed_keys.push(k.as_str());
    }
    let signed_headers = signed_keys.join(";");
    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.to_ascii_uppercase(),
        canonical_uri(path),
        canonical_query(query),
        canonical_headers,
        signed_headers,
        payload_hash,
    );
    let string_to_sign = format!(
        "{SIGNING_ALGORITHM}\n{date}\n{}",
        sha256_hex(canonical_request.as_bytes()),
    );
    let sig = hex_lower(&hmac_sha256(
        secret_key.as_bytes(),
        string_to_sign.as_bytes(),
    ));
    let auth_header = format!(
        "{SIGNING_ALGORITHM} Access={access_key}, SignedHeaders={signed_headers}, Signature={sig}"
    );

    let mut out = vec![
        ("X-Sdk-Date".into(), date),
        ("X-Sdk-Content-Sha256".into(), payload_hash),
        ("Authorization".into(), auth_header),
    ];
    if let Some(st) = security_token.filter(|s| !s.is_empty()) {
        out.push(("X-Security-Token".into(), st.to_string()));
    }
    out
}

/// 为 CodeArts 聊天请求组装签名与业务头。
pub fn build_chat_headers(
    url: &str,
    raw_key: &str,
    model: &str,
    extra_headers: &[(String, String)],
    body: &[u8],
) -> Vec<(String, String)> {
    let creds = CodeArtsCredentials::parse(raw_key);
    let mut base = extra_headers.to_vec();
    if !base
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
    {
        base.push(("content-type".into(), "application/json".into()));
    }
    if let Some(ref at) = creds.auth_token {
        base.push(("x-auth-token".into(), at.clone()));
    }
    if is_benefit_model(model) {
        base.push((HEADER_MAAS_TYPE.into(), MAAS_BENEFIT.into()));
    }

    if let (Some(ak), Some(sk)) = (creds.access_key.as_deref(), creds.secret_key.as_deref()) {
        let signed = sign_sdk_hmac_sha256(
            "POST",
            url,
            &base,
            body,
            ak,
            sk,
            creds.security_token.as_deref(),
            None,
        );
        base.extend(signed);
    } else if let Some(ref at) = creds.auth_token {
        base.push(("Authorization".into(), format!("Bearer {at}")));
    }
    base
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_colon_and_bare_credentials() {
        let j = CodeArtsCredentials::parse(
            r#"{"access_key":"AK1","secret_key":"SK1","security_token":"ST1","auth_token":"AT1"}"#,
        );
        assert_eq!(j.access_key.as_deref(), Some("AK1"));
        assert_eq!(j.secret_key.as_deref(), Some("SK1"));
        assert_eq!(j.security_token.as_deref(), Some("ST1"));
        assert_eq!(j.auth_token.as_deref(), Some("AT1"));

        let c = CodeArtsCredentials::parse("AK2:SK2:ST2:AT2");
        assert_eq!(c.access_key.as_deref(), Some("AK2"));
        assert_eq!(c.auth_token.as_deref(), Some("AT2"));

        let b = CodeArtsCredentials::parse("bare-token-only");
        assert!(b.access_key.is_none());
        assert_eq!(b.auth_token.as_deref(), Some("bare-token-only"));
    }

    #[test]
    fn sdk_hmac_sha256_produces_deterministic_huawei_signature() {
        let body = br#"{"model":"GLM-5.2","stream":true}"#;
        let base = vec![("content-type".into(), "application/json".into())];
        let signed = sign_sdk_hmac_sha256(
            "POST",
            "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions",
            &base,
            body,
            "AK_TEST_01",
            "SK_TEST_SECRET",
            Some("STS_TOKEN_01"),
            Some("20261201T080000Z"),
        );
        let auth = signed
            .iter()
            .find(|(k, _)| k == "Authorization")
            .map(|(_, v)| v.as_str())
            .unwrap();
        assert!(auth.starts_with("SDK-HMAC-SHA256 Access=AK_TEST_01, SignedHeaders="));
        assert!(auth.contains("x-sdk-content-sha256;x-sdk-date;x-security-token"));
        assert!(auth.contains("Signature="));

        // 同一输入必须稳定产出完全一致的签名
        let signed2 = sign_sdk_hmac_sha256(
            "POST",
            "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions",
            &base,
            body,
            "AK_TEST_01",
            "SK_TEST_SECRET",
            Some("STS_TOKEN_01"),
            Some("20261201T080000Z"),
        );
        assert_eq!(signed, signed2);
    }

    #[test]
    fn benefit_models_attach_maas_type_header() {
        assert!(is_benefit_model("deepseek-v4-flash-0731"));
        assert!(!is_benefit_model("GLM-5.2"));
        let headers = build_chat_headers(
            "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions",
            "AK1:SK1",
            "deepseek-v4-flash-0731",
            &[],
            b"{}",
        );
        assert!(headers
            .iter()
            .any(|(k, v)| k == HEADER_MAAS_TYPE && v == MAAS_BENEFIT));
    }
}
