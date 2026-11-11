//! 本地网关的统一出站代理与 HTTP 客户端池。
//!
//! 以前各通道自己建一个 `OnceLock<reqwest::Client>` 并硬编码 `.no_proxy()`：
//! - 好处：避免每次轮询状态时重复读 macOS 系统根证书库（每次 100~300ms）；
//! - 缺陷：当用户没开 Clash / Surge 的 TUN 虚拟网卡、只开了本地 HTTP 或 SOCKS5 代理端口
//!   （如 `127.0.0.1:7890`）时，网关所有通道都强制直连、全线超时。
//!
//! 这里把客户端缓存收口成「按当前 `proxy_url` 缓存一份」：
//! - 代理配置没变时，直接 `clone()` 复用已有客户端（零证书库开销、共享 HTTP/2 连接池）；
//! - 用户在网关设置里改了 `proxy_url` 后，热更新当前槽位并同步给 `nexus-claude` 的
//!   BoringSSL 传输层，**不用重启网关**，下一发请求立刻按新代理（或直连）走；
//! - 本机回环与内网地址（`127.0.0.1`、`localhost`、`::1`、局域网 Ollama）自动绕过代理。

use serde::Serialize;
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

const BYPASS_LOCAL: &str = "localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

#[derive(Default)]
struct CachedSlot {
    configured: bool,
    proxy_url: Option<String>,
    client: Option<reqwest::Client>,
}

static MAIN_SLOT: OnceLock<RwLock<CachedSlot>> = OnceLock::new();
static H2C_SLOT: OnceLock<RwLock<CachedSlot>> = OnceLock::new();
static MEDIA_SLOT: OnceLock<RwLock<CachedSlot>> = OnceLock::new();
static CONFIGURED_PROXY: OnceLock<RwLock<Option<String>>> = OnceLock::new();

/// 校验并规整用户输入的出站代理地址。空字符串返回 `Ok(None)`（表示直连）。
pub fn normalize_proxy_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let lower = trimmed.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))
        .or_else(|| lower.strip_prefix("socks5://"))
        .or_else(|| lower.strip_prefix("socks5h://"))
        .ok_or_else(|| {
            "代理地址需以 http://、https://、socks5:// 或 socks5h:// 开头，例如 http://127.0.0.1:7890"
                .to_string()
        })?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let hostport = authority.rsplit_once('@').map_or(authority, |(_, hp)| hp);
    let (host, port_str) = if let Some(v6) = hostport.strip_prefix('[') {
        let (h, tail) = v6
            .split_once(']')
            .ok_or_else(|| "代理 IPv6 地址缺少右括号 `]`".to_string())?;
        let p = tail
            .strip_prefix(':')
            .ok_or_else(|| "代理地址缺少端口号，例如 [::1]:7890".to_string())?;
        (h, p)
    } else {
        hostport
            .rsplit_once(':')
            .ok_or_else(|| "代理地址缺少端口号，例如 http://127.0.0.1:7890".to_string())?
    };
    if host.trim().is_empty() {
        return Err("代理地址缺少主机名".to_string());
    }
    let port: u16 = port_str
        .parse()
        .ok()
        .filter(|&p| p > 0)
        .ok_or_else(|| format!("代理端口无效：{port_str}"))?;
    let _ = port;

    // 让 reqwest::Proxy 自己也校验一遍，确保构建客户端时绝不会失败。
    reqwest::Proxy::all(trimmed).map_err(|e| format!("代理地址格式不合法：{e}"))?;
    Ok(Some(trimmed.to_string()))
}

/// 当前网关生效的出站代理地址（`None` = 直连）。
pub fn current_proxy() -> Option<String> {
    CONFIGURED_PROXY
        .get()
        .and_then(|s| s.read().expect("configured proxy").clone())
}

/// 更新全局出站代理（同时同步给 Claude 订阅通道的 BoringSSL 传输层与 Gemini 网页通道）。
/// 返回代理设置是否真的发生了变化（变化时调用方可以刷新通道表）。
pub fn set_outbound_proxy(proxy_url: Option<String>) -> bool {
    let normalized = proxy_url
        .as_deref()
        .and_then(|s| normalize_proxy_url(Some(s)).ok().flatten());
    let cfg_lock = CONFIGURED_PROXY.get_or_init(|| RwLock::new(None));
    {
        let mut guard = cfg_lock.write().expect("configured proxy");
        if *guard == normalized {
            nexus_claude::transport::set_outbound_proxy(normalized);
            nexus_gemini_web::set_outbound_proxy(guard.clone());
            return false;
        }
        *guard = normalized.clone();
    }
    nexus_claude::transport::set_outbound_proxy(normalized.clone());
    nexus_gemini_web::set_outbound_proxy(normalized);
    true
}

fn apply_proxy(builder: reqwest::ClientBuilder, proxy_url: Option<&str>) -> reqwest::ClientBuilder {
    match proxy_url {
        Some(url) => match reqwest::Proxy::all(url) {
            Ok(proxy) => {
                let proxy = match reqwest::NoProxy::from_string(BYPASS_LOCAL) {
                    Some(no_proxy) => proxy.no_proxy(Some(no_proxy)),
                    None => proxy,
                };
                builder.proxy(proxy)
            }
            Err(err) => {
                tracing::warn!(%err, proxy = url, "出站代理配置无效，回退为直连");
                builder.no_proxy()
            }
        },
        None => builder.no_proxy(),
    }
}

fn get_or_build(
    slot_cell: &'static OnceLock<RwLock<CachedSlot>>,
    build_fn: impl FnOnce(Option<&str>) -> reqwest::Client,
) -> reqwest::Client {
    let wanted = current_proxy();
    let lock = slot_cell.get_or_init(|| RwLock::new(CachedSlot::default()));
    {
        let guard = lock.read().expect("client slot read");
        if guard.configured && guard.proxy_url == wanted {
            if let Some(c) = &guard.client {
                return c.clone();
            }
        }
    }
    let mut guard = lock.write().expect("client slot write");
    if guard.configured && guard.proxy_url == wanted {
        if let Some(c) = &guard.client {
            return c.clone();
        }
    }
    let built = build_fn(wanted.as_deref());
    guard.configured = true;
    guard.proxy_url = wanted;
    guard.client = Some(built.clone());
    built
}

/// 网关主出站客户端（ChatGPT / Grok / Kiro / ZCode / Qoder / Antigravity / Provider / Cursor）。
pub fn http_client() -> reqwest::Client {
    get_or_build(&MAIN_SLOT, |proxy| {
        let b = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .http2_keep_alive_interval(Duration::from_secs(10))
            .http2_keep_alive_timeout(Duration::from_secs(10))
            .http2_keep_alive_while_idle(true);
        apply_proxy(b, proxy)
            .build()
            .expect("reqwest 客户端初始化（只在 TLS 后端缺失时失败）")
    })
}

/// 强制 HTTP/2 prior-knowledge（或 ALPN h2）的 Cursor 分流客户端。
pub fn h2_prior_client() -> reqwest::Client {
    get_or_build(&H2C_SLOT, |proxy| {
        // 注意：经 HTTP 代理时代理握手本身是 HTTP/1.1 CONNECT，不能设 http2_prior_knowledge（那是明文 h2c），
        // 对 https 目标由 TLS ALPN 自然谈出 h2，同时兼容直连与代理模式。
        let b = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .http2_keep_alive_interval(Duration::from_secs(10))
            .http2_keep_alive_timeout(Duration::from_secs(10))
            .http2_keep_alive_while_idle(true);
        apply_proxy(b, proxy)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// 媒体大文件下载客户端（带 120s 超时，同样跟随网关出站代理）。
pub fn media_http_client() -> Result<reqwest::Client, String> {
    Ok(get_or_build(&MEDIA_SLOT, |proxy| {
        let b = reqwest::Client::builder().timeout(Duration::from_secs(120));
        apply_proxy(b, proxy)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    }))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestOutcome {
    pub ok: bool,
    pub proxy_url: String,
    pub latency_ms: u64,
    pub message: String,
}

/// 测试一个代理地址是否可达并能建立出站隧道。
///
/// 先验代理端口 TCP 可连，再经该代理对 `https://www.cloudflare.com/cdn-cgi/trace`（或 `https://api.openai.com`）
/// 做一次轻量 HEAD/GET 握手；即使目标回 4xx，只要 TLS 走通就证明代理工作正常。
pub async fn test_outbound_proxy(raw_proxy: &str) -> Result<ProxyTestOutcome, String> {
    let Some(proxy_url) = normalize_proxy_url(Some(raw_proxy))? else {
        return Err("先填一个代理地址再测试，例如 http://127.0.0.1:7890".to_string());
    };
    let proxy = reqwest::Proxy::all(&proxy_url).map_err(|e| format!("代理格式无效：{e}"))?;
    let client = reqwest::Client::builder()
        .proxy(proxy)
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("初始化测试客户端失败：{e}"))?;

    let started = Instant::now();
    let targets = [
        "https://cp.cloudflare.com/generate_204",
        "https://api.anthropic.com",
    ];
    let mut last_err = String::new();
    for target in targets {
        match client.get(target).send().await {
            Ok(resp) => {
                let latency_ms = started.elapsed().as_millis() as u64;
                let code = resp.status().as_u16();
                return Ok(ProxyTestOutcome {
                    ok: true,
                    proxy_url,
                    latency_ms,
                    message: format!("代理连通（HTTP {code} · {latency_ms} ms）"),
                });
            }
            Err(err) => {
                last_err = err.to_string();
            }
        }
    }

    Ok(ProxyTestOutcome {
        ok: false,
        proxy_url,
        latency_ms: started.elapsed().as_millis() as u64,
        message: format!("经代理出网失败：{last_err}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn normalizes_and_validates_proxy_urls() {
        assert_eq!(normalize_proxy_url(None).unwrap(), None);
        assert_eq!(normalize_proxy_url(Some("   ")).unwrap(), None);
        assert_eq!(
            normalize_proxy_url(Some(" http://127.0.0.1:7890 ")).unwrap(),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            normalize_proxy_url(Some("socks5h://127.0.0.1:7891")).unwrap(),
            Some("socks5h://127.0.0.1:7891".to_string())
        );
        assert_eq!(
            normalize_proxy_url(Some("socks5://[::1]:1080")).unwrap(),
            Some("socks5://[::1]:1080".to_string())
        );
        assert!(normalize_proxy_url(Some("127.0.0.1:7890")).is_err());
        assert!(normalize_proxy_url(Some("http://127.0.0.1")).is_err());
        assert!(normalize_proxy_url(Some("http://:7890")).is_err());
    }

    #[tokio::test]
    async fn http_client_routes_external_traffic_to_configured_local_proxy_and_bypasses_loopback() {
        // 起一个本地假代理，验证配了代理后外部 HTTP 请求真的打到了这个代理端口。
        let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let seen_clone = seen.clone();

        let proxy_task = tokio::spawn(async move {
            let (mut sock, _) = proxy_listener.accept().await.unwrap();
            let mut buf = vec![0u8; 1024];
            let n = sock.read(&mut buf).await.unwrap();
            *seen_clone.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).into_owned();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                .await
                .unwrap();
        });

        // 本地回环目标服务：应当绕过代理直连。
        let local_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local_port = local_listener.local_addr().unwrap().port();
        let local_task = tokio::spawn(async move {
            let (mut sock, _) = local_listener.accept().await.unwrap();
            let mut buf = vec![0u8; 1024];
            let _ = sock.read(&mut buf).await.unwrap();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nlocal")
                .await
                .unwrap();
        });

        let b = reqwest::Client::builder().connect_timeout(Duration::from_secs(5));
        let client = apply_proxy(b, Some(&format!("http://127.0.0.1:{proxy_port}")))
            .build()
            .unwrap();

        let local_res = client
            .get(format!("http://127.0.0.1:{local_port}/ping"))
            .send()
            .await
            .unwrap();
        assert_eq!(local_res.text().await.unwrap(), "local");
        local_task.await.unwrap();

        let ext_res = client.get("http://example.com/hello").send().await.unwrap();
        assert_eq!(ext_res.text().await.unwrap(), "ok");
        proxy_task.await.unwrap();
        assert!(
            seen.lock().unwrap().contains("example.com"),
            "外部请求应当经过本地代理"
        );
    }
}
