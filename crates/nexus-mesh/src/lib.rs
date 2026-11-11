//! Nexus Mesh · 去中心化 AI 订阅共享与反向住宅网络扩展 crate。
//!
//! 一台设备（出借方）把自己的某个通道开放给另一台设备（使用方）调用，经一个**盲中继**
//! Broker 转发。请求与回复端到端加密：Broker 只搬运密文，看不到内容，也无权替任何人调用通道。
//! 加密、配对与信任模型见 [`e2e`]；Broker 见 [`broker`]。

pub mod broker;
pub mod e2e;
pub mod egress;
pub mod policy;
pub mod protocol;
pub mod tunnel;
pub mod types;

use broker::client::{
    open_tunnel, parse_broker_url, pump_sealed_response, tunnel_http_client, BrokerAddr,
};
use broker::{tls, MeshConsumerClient};
use e2e::{Identity, Registration, RequestHeader, ResponseOpener};
use egress::{L4Forwarder, WhitelistChecker};
use futures_util::future::BoxFuture;
use policy::ConcurrencyLimiter;
use protocol::{Duplex, TunnelFrame};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex, RwLock};
use tunnel::{PairConfirmRequest, ProviderHost};
pub use types::*;

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 配置变动保存回调钩子。
pub type MeshSaveHook = Arc<dyn Fn(&MeshConfig) + Send + Sync>;

/// 把配置里的并发规则同步给限流器：每条出借通道一个上限，其余走默认值。
fn apply_limits(limiter: &ConcurrencyLimiter, cfg: &MeshConfig) {
    limiter.set_limits(
        cfg.max_concurrency,
        cfg.host_channels
            .iter()
            .map(|c| (c.channel_id.clone(), c.max_concurrency)),
    );
}

/// 等出借隧道握手成功的最长时间。启用共享后立刻点「生成配对码」会撞上隧道还在建立的窗口。
const TUNNEL_READY_TIMEOUT: Duration = Duration::from_secs(8);
/// 配对码有效期（秒）。
const PAIRING_TTL_SECS: i64 = 600;

/// 设备名：去掉首尾空白与控制字符，最多 64 个字符。出借方与 Broker 用同一套规则，
/// 配对 MAC 才对得上。
fn clean_name(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(64)
        .collect()
}

/// 去掉模型名里的 `通道/` 前缀，只留裸模型名。
fn bare_model(channel_id: &str, model: &str) -> String {
    let m = model.trim();
    m.strip_prefix(&format!("{channel_id}/"))
        .or_else(|| m.split_once('/').map(|(_, s)| s))
        .unwrap_or(m)
        .to_string()
}

/// 当前开放共享的通道所提供的裸模型清单（去重）。
fn shared_models(cfg: &MeshConfig) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in cfg.host_channels.iter().filter(|c| c.enabled) {
        for m in &c.allowed_models {
            let clean = bare_model(&c.channel_id, m);
            if !clean.is_empty() && !out.contains(&clean) {
                out.push(clean);
            }
        }
    }
    out
}

/// 由模型名推断该走哪条通道。
///
/// 1. 模型名带着对端某条通道的前缀（`claude-work/claude-sonnet-5`）：就是那条；
/// 2. 对端只共享了一条通道：就是它；
/// 3. 按模型名归到平台：对端有一条 id 就叫这个平台的通道就用它，没有就用 id 以平台名开头的那条
///    （通道是用户自己建的，`claude-work` 也是一条 Claude 通道）；
/// 4. 都对不上就退回对端的第一条通道，让对端给出清楚的拒绝原因。
pub fn guess_channel(shared_channels: &[String], model: &str) -> String {
    let m = model.to_ascii_lowercase();
    if let Some((head, _)) = m.split_once('/') {
        if let Some(hit) = shared_channels
            .iter()
            .find(|s| s.eq_ignore_ascii_case(head))
        {
            return hit.clone();
        }
    }
    if shared_channels.len() == 1 {
        return shared_channels[0].clone();
    }
    let by_name = if m.contains("kiro") {
        Some("kiro")
    } else if m.contains("claude") {
        Some("claude")
    } else if m.contains("gpt") || m.starts_with("o1") || m.starts_with("o3") || m.starts_with("o4")
    {
        Some("chatgpt")
    } else if m.contains("gemini") {
        Some("antigravity")
    } else if m.contains("grok") {
        Some("grok")
    } else if m.contains("glm") {
        Some("zcode")
    } else if m.contains("qwen") || m.contains("deepseek") {
        Some("qoder")
    } else {
        None
    };
    if let Some(c) = by_name {
        if shared_channels.is_empty() || shared_channels.iter().any(|s| s == c) {
            return c.to_string();
        }
        let family = format!("{c}-");
        if let Some(hit) = shared_channels
            .iter()
            .find(|s| s.to_ascii_lowercase().starts_with(&family))
        {
            return hit.clone();
        }
    }
    shared_channels
        .first()
        .cloned()
        .unwrap_or_else(|| by_name.unwrap_or("claude").to_string())
}

/// 严格校验来自外部的通道与模型是否在本地开放共享配置中。
fn check_channel_and_model(cfg: &MeshConfig, channel_id: &str, model: &str) -> Result<(), String> {
    if cfg.role != MeshRole::Provider {
        return Err("本地节点未处于共享供给方 (Provider) 模式".to_string());
    }

    let cid = channel_id.trim().to_ascii_lowercase();
    let target_model = model.trim().to_ascii_lowercase();

    // 只认出借方亲手开的通道规则。没有任何规则、或这条通道没有规则，一律拒绝——
    // 旧版在"没有规则表"时会按 `share_platforms` 默认值放行 claude / chatgpt / cursor 的
    // 任意模型，等于出借方什么都没勾、对方却能用。
    let ch = cfg
        .host_channels
        .iter()
        .find(|c| c.channel_id.eq_ignore_ascii_case(&cid))
        .ok_or_else(|| format!("本地通道 [{channel_id}] 未开放共享"))?;

    if !ch.enabled {
        return Err(format!("本地通道 [{channel_id}] 的共享开关当前已关闭"));
    }

    if !ch.allowed_models.is_empty() {
        // 精确匹配（允许调用方带 `通道/` 前缀）。旧版还接受 `ends_with`，
        // 于是只开放了 `sonnet-5` 的人，`my-sonnet-5` 也放得进来——授权判断不能这样宽。
        let bare = target_model
            .strip_prefix(&format!("{cid}/"))
            .unwrap_or(&target_model);
        let allowed = ch.allowed_models.iter().any(|m| {
            let m_clean = m.trim().to_ascii_lowercase();
            let allowed_bare = m_clean.strip_prefix(&format!("{cid}/")).unwrap_or(&m_clean);
            bare == allowed_bare
        });
        if !allowed {
            return Err(format!(
                "本地通道 [{channel_id}] 未开放模型 [{model}] 的共享"
            ));
        }
    }
    Ok(())
}

/// 一个已由握手认证了公钥的使用方，能不能调这条通道的这个模型。
/// 先看它是不是出借方亲手授权过的设备、被授权了哪些通道，再看通道本身的共享规则。
fn authorize_peer(
    cfg: &MeshConfig,
    sender_pubkey: &str,
    channel: &str,
    model: &str,
) -> Result<(), (String, String)> {
    let Some(peer) = cfg
        .authorized_peers
        .iter()
        .find(|p| p.pubkey.eq_ignore_ascii_case(sender_pubkey))
    else {
        return Err((
            "UNAUTHORIZED".to_string(),
            "出借方没有授权这台设备（可能已被撤销），请重新配对".to_string(),
        ));
    };
    if !peer
        .channels
        .iter()
        .any(|c| c.eq_ignore_ascii_case(channel.trim()))
    {
        return Err((
            "CHANNEL_DENIED".to_string(),
            format!("出借方没有把通道 [{channel}] 授权给这台设备"),
        ));
    }
    check_channel_and_model(cfg, channel, model).map_err(|m| ("FORBIDDEN".to_string(), m))
}

/// 出借方当前等待使用方确认的配对码。每个码用一次就作废，支持同时保留多个待确认码（方便连续生成发给多个人）。
const MAX_PENDING_PAIRINGS: usize = 10;

struct PendingPairing {
    info: PairingCodeInfo,
    lookup_id: String,
    keys: e2e::PairingKeys,
    /// 发码当时开放的通道：使用方配对成功后被授权的就是这些。
    channels: Vec<String>,
}

/// 隧道层向出借方本机查询 / 通知的实现。
struct HostCore {
    config: Arc<RwLock<MeshConfig>>,
    identity: Arc<Identity>,
    pairing: Arc<Mutex<Vec<PendingPairing>>>,
    on_save: Option<MeshSaveHook>,
}

impl ProviderHost for HostCore {
    fn identity(&self) -> Arc<Identity> {
        Arc::clone(&self.identity)
    }

    fn authorize(
        &self,
        sender_pubkey: String,
        channel: String,
        model: String,
    ) -> BoxFuture<'static, Result<(), (String, String)>> {
        let config = Arc::clone(&self.config);
        Box::pin(async move {
            let verdict = {
                let cfg = config.read().await;
                authorize_peer(&cfg, &sender_pubkey, &channel, &model)
            };
            if verdict.is_ok() {
                // 记下最近使用时间。只改内存、不落盘：每个请求都写库太重。
                let mut cfg = config.write().await;
                if let Some(p) = cfg
                    .authorized_peers
                    .iter_mut()
                    .find(|p| p.pubkey.eq_ignore_ascii_case(&sender_pubkey))
                {
                    p.last_seen_at = now_secs();
                }
            }
            verdict
        })
    }

    fn confirm_pairing(
        &self,
        req: PairConfirmRequest,
    ) -> BoxFuture<'static, Result<String, String>> {
        let config = Arc::clone(&self.config);
        let identity = Arc::clone(&self.identity);
        let pairing = Arc::clone(&self.pairing);
        let on_save = self.on_save.clone();
        Box::pin(async move {
            let now = now_secs();
            let (channels, ack) = {
                let mut list = pairing.lock().await;
                if list.is_empty() {
                    return Err("这个配对码已经失效（用过了或已过期）".to_string());
                }
                let Some(idx) = list.iter().position(|p| p.lookup_id == req.lookup_id) else {
                    list.retain(|p| p.info.expires_at > now);
                    return Err("配对码不匹配或已经失效".to_string());
                };
                if list[idx].info.expires_at <= now {
                    list.remove(idx);
                    list.retain(|p| p.info.expires_at > now);
                    return Err("配对码已过期".to_string());
                }
                let consumer_pk = req.consumer_pubkey.to_ascii_lowercase();
                if e2e::key_from_hex(&consumer_pk).is_err() {
                    return Err("使用方的设备公钥格式不对".to_string());
                }
                // 只有知道配对码的人才算得出这个 MAC；它同时把使用方的公钥钉在这次配对上。
                if !e2e::verify_confirm_mac(
                    &list[idx].keys,
                    &req.lookup_id,
                    &identity.public_hex(),
                    &consumer_pk,
                    &req.consumer_name,
                    &req.confirm_mac,
                ) {
                    return Err("配对码签名不对".to_string());
                }
                let p = list.remove(idx); // 用一次就作废，不影响其它并发待确认码
                list.retain(|item| item.info.expires_at > now);
                (
                    p.channels,
                    e2e::ack_mac(&p.keys, &req.lookup_id, &consumer_pk),
                )
            };

            // 注意：上面的 pairing 锁已经放开，再去拿配置的写锁（避免与 get_status 互相等）。
            let mut cfg = config.write().await;
            let pubkey = req.consumer_pubkey.to_ascii_lowercase();
            let clean_device = clean_name(&req.consumer_name);
            if let Some(existing) = cfg
                .authorized_peers
                .iter_mut()
                .find(|p| p.pubkey.eq_ignore_ascii_case(&pubkey))
            {
                // 同一台设备再次输入配对码（例如出借方新开了第二条通道发码给老朋友）：合并新旧通道权限。
                existing.device_name = clean_device;
                existing.paired_at = now;
                for ch in channels {
                    if !existing
                        .channels
                        .iter()
                        .any(|c| c.eq_ignore_ascii_case(&ch))
                    {
                        existing.channels.push(ch);
                    }
                }
            } else {
                cfg.authorized_peers.push(AuthorizedPeer {
                    pubkey,
                    device_name: clean_device,
                    channels,
                    paired_at: now,
                    last_seen_at: 0,
                });
            }
            if let Some(save) = &on_save {
                save(&cfg);
            }
            Ok(ack)
        })
    }

    fn peer_catalog(
        &self,
        sender_pubkey: String,
    ) -> BoxFuture<'static, tunnel::sealed::PeerCatalogResult> {
        let config = Arc::clone(&self.config);
        Box::pin(async move {
            let cfg = config.read().await;
            if cfg.role != MeshRole::Provider {
                return Err((
                    "FORBIDDEN".to_string(),
                    "出借方当前未开启通道共享".to_string(),
                ));
            }
            let Some(peer) = cfg
                .authorized_peers
                .iter()
                .find(|p| p.pubkey.eq_ignore_ascii_case(&sender_pubkey))
            else {
                return Err((
                    "UNAUTHORIZED".to_string(),
                    "出借方没有授权这台设备（可能已被撤销），请重新配对".to_string(),
                ));
            };
            let mut channels = Vec::new();
            let mut models = Vec::new();
            for host in cfg.host_channels.iter().filter(|h| h.enabled) {
                if peer
                    .channels
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(&host.channel_id))
                {
                    channels.push(host.channel_id.clone());
                    for m in &host.allowed_models {
                        let clean = bare_model(&host.channel_id, m);
                        if !clean.is_empty() && !models.contains(&clean) {
                            models.push(clean);
                        }
                    }
                }
            }
            Ok((channels, models))
        })
    }
}

/// Mesh 统一业务服务控制器。
#[derive(Clone)]
pub struct MeshService {
    config: Arc<RwLock<MeshConfig>>,
    identity: Arc<Identity>,
    limiter: Arc<ConcurrencyLimiter>,
    forwarder: Arc<L4Forwarder>,
    tunnel_client: Arc<tunnel::TunnelClient>,
    consumer_client: Arc<RwLock<MeshConsumerClient>>,
    pairing: Arc<Mutex<Vec<PendingPairing>>>,
    on_save: Option<MeshSaveHook>,
    tunnel_handle: Arc<RwLock<Option<tokio::task::JoinHandle<()>>>>,
    stop_signal: Arc<AtomicBool>,
}

impl MeshService {
    pub fn new(config: MeshConfig) -> Self {
        Self::with_persistence(config, None)
    }

    pub fn with_persistence(mut config: MeshConfig, on_save: Option<MeshSaveHook>) -> Self {
        let mut modified = false;

        // 本机身份：没有就生成；有但坏了（被手改 / 损坏）就重新生成，之前的配对一并作废——
        // 带着对不上的密钥继续跑，只会让对方一直解不开。
        let identity = match config.identity.as_ref().map(MeshIdentity::to_identity) {
            Some(Ok(id)) => id,
            other => {
                if matches!(other, Some(Err(_))) {
                    tracing::error!("本机的 Mesh 设备密钥已损坏，重新生成（之前的配对全部作废）");
                    config.peers.retain(|p| p.is_self);
                    config.authorized_peers.clear();
                }
                let id = Identity::generate().expect("系统随机数不可用，无法生成设备密钥");
                config.identity = Some(MeshIdentity::from_identity(&id));
                modified = true;
                id
            }
        };
        // node_id 由公钥决定。旧版的随机 id 换成新的，本机自配条目跟着改。
        let derived = NodeId::of_identity(&identity);
        if config.node_id != derived {
            config.node_id = derived;
            modified = true;
        }
        for p in &mut config.peers {
            if p.is_self && p.node_id != config.node_id.0 {
                p.node_id = config.node_id.0.clone();
                modified = true;
            }
        }
        // 旧版（明文协议）配对留下的远端条目没有公钥，请求没法加密给它们，留着只会让人困惑地失败。
        let before = config.peers.len();
        config.peers.retain(|p| p.is_self || !p.pubkey.is_empty());
        if config.peers.len() != before {
            tracing::warn!(
                "已移除 {} 个旧版协议配对的节点，需要重新配对",
                before - config.peers.len()
            );
            modified = true;
        }

        let any_host_enabled = config.host_channels.iter().any(|h| h.enabled);
        if any_host_enabled && config.role != MeshRole::Provider {
            config.role = MeshRole::Provider;
            modified = true;
        }
        if modified {
            if let Some(ref save) = on_save {
                save(&config);
            }
        }

        let identity = Arc::new(identity);
        let limiter = Arc::new(ConcurrencyLimiter::new(config.max_concurrency));
        apply_limits(&limiter, &config);
        let whitelist = Arc::new(WhitelistChecker::new(config.allowed_domains.clone()));
        let forwarder = Arc::new(L4Forwarder::new(whitelist));
        let consumer_client = Arc::new(RwLock::new(MeshConsumerClient::new(
            config.broker_url.clone(),
        )));
        let is_provider = config.role == MeshRole::Provider || any_host_enabled;
        let stop_signal = Arc::new(AtomicBool::new(!is_provider));
        let tunnel_handle = Arc::new(RwLock::new(None));
        let config = Arc::new(RwLock::new(config));
        let pairing = Arc::new(Mutex::new(Vec::new()));

        let host: Arc<dyn ProviderHost> = Arc::new(HostCore {
            config: Arc::clone(&config),
            identity: Arc::clone(&identity),
            pairing: Arc::clone(&pairing),
            on_save: on_save.clone(),
        });
        let tunnel_client = Arc::new(tunnel::TunnelClient::new(Arc::clone(&limiter), host));

        let svc = Self {
            config,
            identity,
            limiter,
            forwarder,
            tunnel_client,
            consumer_client,
            pairing,
            on_save,
            tunnel_handle,
            stop_signal,
        };

        if is_provider {
            let svc_clone = svc.clone();
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    svc_clone.start_tunnel_worker().await;
                });
            }
        }

        svc
    }

    fn notify_save(&self, cfg: &MeshConfig) {
        if let Some(ref save) = self.on_save {
            save(cfg);
        }
    }

    /// 本机公钥指纹。
    pub fn fingerprint(&self) -> String {
        self.identity.fingerprint()
    }

    /// 获取实时运行状态。
    pub async fn get_status(&self) -> MeshStatus {
        // 先读配对码、再读配置，不要同时持有两把锁（见 `confirm_pairing`）。
        let now = now_secs();
        let (pairing_code_str, pairing_expires_in) = {
            let guard = self.pairing.lock().await;
            match guard.iter().rev().find(|p| p.info.expires_at > now) {
                Some(p) => (
                    Some(p.info.code.clone()),
                    Some((p.info.expires_at - now) as u64),
                ),
                None => (None, None),
            }
        };
        let cfg = self.config.read().await;
        let metrics = self.limiter.metrics();
        let connected = self.tunnel_client.is_registered();

        MeshStatus {
            role: cfg.role,
            node_id: cfg.node_id.to_string(),
            device_name: cfg.device_name.clone(),
            // 出借隧道真的握手成功才算已连接；"打算连"或"正在重连"都不算。
            connected,
            broker_url: cfg.broker_url.clone(),
            pairing_code: pairing_code_str,
            pairing_code_expires_in: pairing_expires_in,
            peers: cfg.peers.clone(),
            host_channels: cfg.host_channels.clone(),
            metrics,
            fingerprint: self.identity.fingerprint(),
            authorized_peers: cfg
                .authorized_peers
                .iter()
                .map(AuthorizedPeer::info)
                .collect(),
            tunnel_encrypted: connected && self.tunnel_client.is_secure(),
            tunnel_error: if connected {
                None
            } else {
                self.tunnel_client.last_error()
            },
        }
    }

    /// 等出借隧道握手成功。启用共享后马上要配对码时，隧道可能还在建立。
    async fn wait_for_tunnel(&self) -> Result<(), String> {
        let deadline = Instant::now() + TUNNEL_READY_TIMEOUT;
        loop {
            if self.tunnel_client.is_registered() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                let why = self
                    .tunnel_client
                    .last_error()
                    .map(|e| format!("（{e}）"))
                    .unwrap_or_default();
                return Err(format!(
                    "出借隧道还没连上协调服务器{why}，暂时无法生成可用的配对码。请检查网络后重试。"
                ));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }

    /// 生成配对码（有效 10 分钟，用一次就作废），并经隧道向协调 Broker 登记。
    ///
    /// 登记成功才返回：码只有在 Broker 那边登记了才有意义，登记不上还把码展示给用户，
    /// 对方输入后只会得到「配对码不存在」，却没人知道为什么。
    ///
    /// 配对码本身（74 位熵）只在两台设备之间传递，Broker 只见到由它派生的 `lookup_id`。
    pub async fn generate_pairing_code(&self) -> Result<PairingCodeInfo, String> {
        let (device_name, channels, models) = {
            let cfg = self.config.read().await;
            if !cfg.host_channels.iter().any(|c| c.enabled) {
                return Err("还没有开启共享的通道，先在通道卡片上点「出借」。".to_string());
            }
            (
                clean_name(&cfg.device_name),
                cfg.host_channels
                    .iter()
                    .filter(|c| c.enabled)
                    .map(|c| c.channel_id.clone())
                    .take(32)
                    .collect::<Vec<_>>(),
                shared_models(&cfg)
                    .into_iter()
                    .take(512)
                    .collect::<Vec<_>>(),
            )
        };

        self.wait_for_tunnel().await?;

        let secret = e2e::generate_pairing_secret().map_err(|e| e.to_string())?;
        let keys = e2e::derive_pairing_keys(&secret);
        let now = now_secs();
        let expires_at = now + PAIRING_TTL_SECS;
        let pubkey = self.identity.public_hex();
        let node_id = self.identity.node_id();
        let reg_mac = e2e::registration_mac(
            &keys,
            &Registration {
                lookup_id: &keys.lookup_id,
                node_id: &node_id,
                pubkey_hex: &pubkey,
                device_name: &device_name,
                channels: &channels,
                models: &models,
                expires_at,
            },
        );
        self.tunnel_client
            .register_pairing(TunnelFrame::PairRegister {
                lookup_id: keys.lookup_id.clone(),
                pubkey,
                device_name,
                channels: channels.clone(),
                models,
                expires_at,
                reg_mac,
            })
            .await
            .map_err(|e| format!("协调服务器拒绝了这个配对码：{e}"))?;

        let info = PairingCodeInfo {
            code: e2e::format_pairing_code(&secret),
            created_at: now,
            expires_at,
        };
        {
            let mut list = self.pairing.lock().await;
            list.retain(|p| p.info.expires_at > now);
            if list.len() >= MAX_PENDING_PAIRINGS {
                let drain_count = list.len() + 1 - MAX_PENDING_PAIRINGS;
                list.drain(..drain_count);
            }
            list.push(PendingPairing {
                info: info.clone(),
                lookup_id: keys.lookup_id.clone(),
                keys,
                channels,
            });
        }
        Ok(info)
    }

    /// 使用配对码配对远程设备。
    ///
    /// 1. 凭配对码派生出的 `lookup_id` 向 Broker 取回出借方的登记信息；
    /// 2. 用配对码派生的密钥验证登记信息的签名——Broker 换不掉出借方的公钥；
    /// 3. 把自己的公钥交给出借方（经 Broker 转交，带配对码签名），并验证出借方的回执；
    /// 4. 把出借方的公钥钉在本地，之后的请求只加密给这把钥匙。
    pub async fn pair_device(
        &self,
        code: &str,
        peer_name: Option<String>,
    ) -> Result<MeshPeer, String> {
        let secret = e2e::normalize_pairing_code(code).ok_or_else(|| {
            "配对码格式不对：应该是 NX- 开头、共 16 位字母数字，例如 NX-ABCD-EFGH-JKMN-PQRT"
                .to_string()
        })?;
        let keys = e2e::derive_pairing_keys(&secret);
        let now = now_secs();
        // 先克隆出客户端再去请求：别在持有 consumer 读锁的同时去等 config 写锁，
        // 否则和 `update_config`（先 config 后 consumer）互相等对方，死锁。
        let client = self.consumer_client.read().await.clone();

        let reg = client
            .resolve(&keys.lookup_id)
            .await
            .map_err(|e| format!("配对失败：{e}"))?;

        // 验证登记信息确实出自知道配对码的人，且没被中途改动。
        let signed = Registration {
            lookup_id: &keys.lookup_id,
            node_id: &reg.node_id,
            pubkey_hex: &reg.pubkey,
            device_name: &reg.device_name,
            channels: &reg.channels,
            models: &reg.models,
            expires_at: reg.expires_at,
        };
        if reg.lookup_id != keys.lookup_id
            || !e2e::verify_registration_mac(&keys, &signed, &reg.reg_mac)
        {
            return Err(
                "配对失败：出借方登记信息的签名对不上。配对码可能输错了，也可能协调服务器返回的内容被改动过"
                    .to_string(),
            );
        }
        let provider_pk = e2e::key_from_hex(&reg.pubkey)
            .map_err(|_| "配对失败：出借方的设备公钥格式不对".to_string())?;
        if e2e::node_id_of(&provider_pk) != reg.node_id {
            return Err("配对失败：出借方的节点 id 与它的公钥对不上".to_string());
        }
        if reg.expires_at + 60 < now {
            return Err("配对失败：配对码已过期（有效期 10 分钟）".to_string());
        }

        let my_name = clean_name(&self.config.read().await.device_name);
        let is_self = reg.node_id == self.identity.node_id();
        if !is_self {
            let my_pk = self.identity.public_hex();
            let mac = e2e::confirm_mac(&keys, &keys.lookup_id, &reg.pubkey, &my_pk, &my_name);
            let ack = client
                .confirm(&keys.lookup_id, &my_pk, &my_name, &mac)
                .await
                .map_err(|e| format!("配对失败：{e}"))?;
            if !e2e::verify_ack_mac(&keys, &keys.lookup_id, &my_pk, &ack) {
                return Err(
                    "配对失败：出借方的回执签名对不上，对方可能没有真的收下这次配对".to_string(),
                );
            }
        } else {
            // 自配（同机自测）：只消耗当前这一个码，别把发给别人的待确认码清掉。
            self.pairing
                .lock()
                .await
                .retain(|p| p.lookup_id != keys.lookup_id);
        }

        let mut cfg = self.config.write().await;
        let name = peer_name
            .map(|s| clean_name(&s))
            .filter(|s| !s.is_empty())
            .or_else(|| Some(clean_name(&reg.device_name)).filter(|s| !s.is_empty()))
            .unwrap_or_else(|| format!("Peer-{}", &secret[..4]));

        // 模型清单只采信对端登记的真实清单。为空且是本机自配时，才从本地出借通道补齐；
        // 绝不再按通道类型塞入过时的占位名。
        let mut remote_models = reg.models.clone();
        if remote_models.is_empty() && is_self {
            remote_models = shared_models(&cfg);
        }
        remote_models.dedup();

        let peer = MeshPeer {
            node_id: reg.node_id.clone(),
            device_name: name,
            status: "connected".to_string(),
            latency_ms: 0, // 未知：真实 RTT 等后续心跳 / 调用测得，不编一个假值
            is_self,
            shared_channels: reg.channels.clone(),
            remote_models,
            pubkey: reg.pubkey.to_ascii_lowercase(),
            fingerprint: e2e::fingerprint_of(&provider_pk),
            paired_at: now,
            last_seen_at: now,
        };
        cfg.peers.retain(|p| p.node_id != peer.node_id);
        cfg.peers.push(peer.clone());
        self.notify_save(&cfg);
        Ok(peer)
    }

    /// 解除设备配对（使用方一侧：不再使用这个出借节点）。
    pub async fn unpair_device(&self, peer_node_id: &str) -> bool {
        let mut cfg = self.config.write().await;
        let prev_len = cfg.peers.len();
        cfg.peers.retain(|p| p.node_id != peer_node_id);
        let removed = cfg.peers.len() < prev_len;
        if removed {
            self.notify_save(&cfg);
        }
        removed
    }

    /// 撤销对某台使用方设备的授权（出借方一侧）。立即生效：它的下一个请求会被拒绝。
    pub async fn revoke_authorized_peer(&self, pubkey: &str) -> bool {
        let mut cfg = self.config.write().await;
        let prev_len = cfg.authorized_peers.len();
        cfg.authorized_peers
            .retain(|p| !p.pubkey.eq_ignore_ascii_case(pubkey.trim()));
        let removed = cfg.authorized_peers.len() < prev_len;
        if removed {
            self.notify_save(&cfg);
        }
        removed
    }

    /// 更新针对特定对等设备的通道授权。
    pub async fn update_peer_channels(
        &self,
        peer_node_id: &str,
        shared_channels: Vec<String>,
    ) -> bool {
        let mut cfg = self.config.write().await;
        if let Some(peer) = cfg.peers.iter_mut().find(|p| p.node_id == peer_node_id) {
            peer.shared_channels = shared_channels;
            self.notify_save(&cfg);
            true
        } else {
            false
        }
    }

    /// 出借方更新某台已授权设备（按公钥）允许调用的通道集合。立即对下一发请求生效。
    pub async fn update_authorized_peer_channels(
        &self,
        pubkey: &str,
        channels: Vec<String>,
    ) -> bool {
        let mut cfg = self.config.write().await;
        let Some(peer) = cfg
            .authorized_peers
            .iter_mut()
            .find(|p| p.pubkey.eq_ignore_ascii_case(pubkey.trim()))
        else {
            return false;
        };
        let mut cleaned: Vec<String> = Vec::with_capacity(channels.len());
        for ch in channels {
            let trimmed = ch.trim().to_ascii_lowercase();
            if !trimmed.is_empty() && !cleaned.iter().any(|c| c == &trimmed) {
                cleaned.push(trimmed);
            }
        }
        peer.channels = cleaned;
        self.notify_save(&cfg);
        true
    }

    /// 计算某台已授权使用方此刻可见的共享通道与模型目录（出借方在响应 `_mesh_catalog` 同步时用）。
    pub async fn catalog_for_authorized_peer(
        &self,
        sender_pubkey: &str,
    ) -> Result<(Vec<String>, Vec<String>), (String, String)> {
        let cfg = self.config.read().await;
        if cfg.role != MeshRole::Provider {
            return Err((
                "FORBIDDEN".to_string(),
                "出借方当前未开启通道共享".to_string(),
            ));
        }
        let Some(peer) = cfg
            .authorized_peers
            .iter()
            .find(|p| p.pubkey.eq_ignore_ascii_case(sender_pubkey))
        else {
            return Err((
                "UNAUTHORIZED".to_string(),
                "出借方没有授权这台设备（可能已被撤销），请重新配对".to_string(),
            ));
        };
        let mut channels = Vec::new();
        let mut models = Vec::new();
        for host in cfg.host_channels.iter().filter(|h| h.enabled) {
            if peer
                .channels
                .iter()
                .any(|c| c.eq_ignore_ascii_case(&host.channel_id))
            {
                channels.push(host.channel_id.clone());
                for m in &host.allowed_models {
                    let clean = bare_model(&host.channel_id, m);
                    if !clean.is_empty() && !models.contains(&clean) {
                        models.push(clean);
                    }
                }
            }
        }
        Ok((channels, models))
    }

    /// 更新本地 Host 通道共享配置。
    pub async fn update_host_channel(&self, channel: HostChannel) -> bool {
        let mut cfg = self.config.write().await;
        if let Some(existing) = cfg
            .host_channels
            .iter_mut()
            .find(|ch| ch.channel_id == channel.channel_id)
        {
            *existing = channel;
        } else {
            cfg.host_channels.push(channel);
        }
        let any_enabled = cfg.host_channels.iter().any(|c| c.enabled);
        if any_enabled && cfg.role != MeshRole::Provider {
            cfg.role = MeshRole::Provider;
        }
        apply_limits(&self.limiter, &cfg);
        self.notify_save(&cfg);
        if any_enabled {
            self.start_tunnel_worker().await;
        }
        true
    }

    /// 更新本机设备名称。
    pub async fn update_device_name(&self, name: String) {
        let mut cfg = self.config.write().await;
        cfg.device_name = clean_name(&name);
        self.notify_save(&cfg);
    }

    /// 更新 Mesh 配置。设备密钥、节点 id、授权名单、已配对节点由配对流程决定，
    /// 不接受从外面整体覆盖。
    pub async fn update_config(&self, mut new_config: MeshConfig) {
        let mut cfg = self.config.write().await;
        new_config.identity = cfg.identity.clone();
        new_config.node_id = cfg.node_id.clone();
        new_config.authorized_peers = cfg.authorized_peers.clone();
        new_config.peers = cfg.peers.clone();
        *cfg = new_config;
        apply_limits(&self.limiter, &cfg);
        self.notify_save(&cfg);
        let mut consumer = self.consumer_client.write().await;
        *consumer = MeshConsumerClient::new(cfg.broker_url.clone());
    }

    /// 同步获取当前配对设备清单快照（供目录与路由无锁读取）。
    pub fn blocking_peers(&self) -> Vec<MeshPeer> {
        if let Ok(cfg) = self.config.try_read() {
            cfg.peers.clone()
        } else {
            vec![]
        }
    }

    /// 严格校验来自外部 Mesh 隧道调用的通道与模型是否在本地开放共享配置中。
    pub async fn is_channel_and_model_allowed(
        &self,
        channel_id: &str,
        model: &str,
    ) -> Result<(), String> {
        let cfg = self.config.read().await;
        check_channel_and_model(&cfg, channel_id, model)
    }

    /// 使用方主动经端到端加密隧道同步远端出借节点最新开放给我的通道与模型清单（无需重新配对）。
    pub async fn sync_peer_catalog(&self, peer_node_id: &str) -> Result<MeshPeer, String> {
        let is_self = {
            let cfg = self.config.read().await;
            cfg.peers
                .iter()
                .find(|p| p.node_id == peer_node_id)
                .ok_or_else(|| "没有找到这个 Mesh 节点".to_string())?
                .is_self
        };
        let (channels, models, latency_ms) = if is_self {
            let cfg = self.config.read().await;
            let chans: Vec<String> = cfg
                .host_channels
                .iter()
                .filter(|c| c.enabled)
                .map(|c| c.channel_id.clone())
                .collect();
            let mods = shared_models(&cfg);
            (chans, mods, 1u32)
        } else {
            let started = Instant::now();
            let mut rx = self
                .invoke_remote(peer_node_id, "_mesh_catalog", "sync", "{}".to_string())
                .await?;
            let mut buf = String::new();
            let mut finished = false;
            while let Some(frame) = rx.recv().await {
                match frame {
                    TunnelFrame::Delta { text, .. } => buf.push_str(&text),
                    TunnelFrame::Finish { .. } => {
                        finished = true;
                        break;
                    }
                    TunnelFrame::Error { message, .. } => {
                        return Err(format!("同步远端目录失败：{message}"));
                    }
                    _ => {}
                }
            }
            if !finished {
                return Err("同步远端目录时连接中断".to_string());
            }
            #[derive(serde::Deserialize)]
            struct Synced {
                channels: Vec<String>,
                models: Vec<String>,
            }
            let parsed: Synced =
                serde_json::from_str(&buf).map_err(|e| format!("解析远端目录失败：{e}"))?;
            (
                parsed.channels,
                parsed.models,
                started.elapsed().as_millis().max(1) as u32,
            )
        };

        let mut cfg = self.config.write().await;
        let peer = cfg
            .peers
            .iter_mut()
            .find(|p| p.node_id == peer_node_id)
            .ok_or_else(|| "没有找到这个 Mesh 节点".to_string())?;
        peer.shared_channels = channels;
        peer.remote_models = models;
        peer.latency_ms = latency_ms;
        peer.last_seen_at = now_secs();
        peer.status = "connected".to_string();
        let out = peer.clone();
        self.notify_save(&cfg);
        Ok(out)
    }

    /// 使用方：把一次调用加密后经 Broker 送到出借节点，返回解密后的事件流
    /// （`Delta` / `Finish` / `Error`）。
    ///
    /// 流不会无声地截断：任何不正常的结束（连接中断、解密失败、Broker 报错、出借方报错）
    /// 都以一个 `Error` 事件收尾。
    pub async fn invoke_remote(
        &self,
        peer_node_id: &str,
        channel: &str,
        model: &str,
        payload_json: String,
    ) -> Result<mpsc::Receiver<TunnelFrame>, String> {
        let peer = {
            let cfg = self.config.read().await;
            cfg.peers
                .iter()
                .find(|p| p.node_id == peer_node_id && !p.is_self)
                .cloned()
        }
        .ok_or_else(|| "没有找到这个 Mesh 节点，请重新配对".to_string())?;
        if peer.pubkey.is_empty() {
            return Err(
                "这个节点是用旧版本配对的，不支持端到端加密。请在「通道」页断开后重新配对"
                    .to_string(),
            );
        }
        let provider_pk = e2e::key_from_hex(&peer.pubkey)
            .map_err(|_| "本地保存的节点公钥格式不对，请重新配对".to_string())?;
        if e2e::node_id_of(&provider_pk) != peer.node_id {
            return Err("本地保存的节点信息对不上（公钥与节点 id 不一致），请重新配对".to_string());
        }

        let header = RequestHeader::new(channel, model, now_secs()).map_err(|e| e.to_string())?;
        let sealed = e2e::seal_request(
            &self.identity,
            &provider_pk,
            &header,
            payload_json.as_bytes(),
        )
        .map_err(|e| e.to_string())?;
        let client = self.consumer_client.read().await.clone();
        let resp = client.relay(&peer.node_id, sealed.bytes).await?;

        let opener = ResponseOpener::new(&self.identity, provider_pk, sealed.binding);
        let (tx, rx) = mpsc::channel(256);
        tokio::spawn(pump_sealed_response(resp, opener, tx));
        Ok(rx)
    }

    /// 使用方：向已配对的远端（或本机自配）节点打开一条端到端加密全双工 RPC 流
    /// （如 Cursor `agent.v1.AgentService/Run` 双向流）。
    pub async fn open_bidi_remote(
        &self,
        peer_node_id: &str,
        channel: &str,
        model: &str,
        path: &str,
        headers: Vec<(String, String)>,
    ) -> Result<tunnel::ConsumerBidiStream, String> {
        let peer = {
            let cfg = self.config.read().await;
            cfg.peers
                .iter()
                .find(|p| p.node_id == peer_node_id)
                .cloned()
        }
        .ok_or_else(|| "没有找到这个 Mesh 节点，请重新配对".to_string())?;

        if peer.is_self {
            let hook = self
                .get_bidi_hook()
                .ok_or_else(|| "本机原生 RPC 钩子尚未就绪".to_string())?;
            let (req_tx, req_rx) = mpsc::channel::<bytes::Bytes>(128);
            let (resp_tx, resp_rx) = mpsc::channel::<tunnel::ConsumerBidiEvent>(128);
            let ch = channel.to_string();
            let mdl = model.to_string();
            let p = path.to_string();
            tokio::spawn(async move {
                match hook(ch, mdl, p, headers, req_rx).await {
                    Ok(mut up) => {
                        if resp_tx
                            .send(tunnel::ConsumerBidiEvent::ResponseHead {
                                status: up.status,
                                headers: up.headers,
                            })
                            .await
                            .is_err()
                        {
                            return;
                        }
                        while let Some(item) = up.body_rx.recv().await {
                            match item {
                                Ok(b) => {
                                    if resp_tx
                                        .send(tunnel::ConsumerBidiEvent::Chunk(b))
                                        .await
                                        .is_err()
                                    {
                                        return;
                                    }
                                }
                                Err(msg) => {
                                    let _ = resp_tx
                                        .send(tunnel::ConsumerBidiEvent::Error {
                                            code: "STREAM_ERROR".into(),
                                            message: msg,
                                        })
                                        .await;
                                    return;
                                }
                            }
                        }
                        let _ = resp_tx.send(tunnel::ConsumerBidiEvent::Eof).await;
                    }
                    Err(msg) => {
                        let _ = resp_tx
                            .send(tunnel::ConsumerBidiEvent::Error {
                                code: "UPSTREAM_ERROR".into(),
                                message: msg,
                            })
                            .await;
                    }
                }
            });
            return Ok(tunnel::ConsumerBidiStream { req_tx, resp_rx });
        }

        if peer.pubkey.is_empty() {
            return Err("这个节点是用旧版本配对的，不支持端到端加密，请重新配对".to_string());
        }
        let provider_pk = e2e::key_from_hex(&peer.pubkey)
            .map_err(|_| "本地保存的节点公钥格式不对，请重新配对".to_string())?;
        if e2e::node_id_of(&provider_pk) != peer.node_id {
            return Err("本地保存的节点信息对不上（公钥与节点 id 不一致），请重新配对".to_string());
        }

        let req_header = e2e::BidiRequestHeader::new(channel, model, path, headers, now_secs())
            .map_err(|e| e.to_string())?;
        let (up_sealer, first_up) = e2e::start_bidi_up(&self.identity, &provider_pk, &req_header)
            .map_err(|e| e.to_string())?;
        let down_opener = e2e::BidiDownOpener::new(&self.identity, provider_pk, up_sealer.binding);

        let client = self.consumer_client.read().await.clone();
        let upgraded = client.open_bidi_rpc(&peer.node_id).await?;
        Ok(tunnel::bidi::drive_consumer_bidi(
            upgraded,
            up_sealer,
            first_up,
            down_opener,
        ))
    }

    /// 启动后台韧性反向安全隧道任务。
    async fn start_tunnel_worker(&self) {
        let mut handle_guard = self.tunnel_handle.write().await;
        if handle_guard.is_some() {
            return;
        }

        self.stop_signal.store(false, Ordering::SeqCst);
        let tunnel_client = Arc::clone(&self.tunnel_client);
        let stop_signal = Arc::clone(&self.stop_signal);
        let config = Arc::clone(&self.config);
        let identity = Arc::clone(&self.identity);

        let handle = tokio::spawn(async move {
            let mut backoff = 1u64;
            let mut net = TunnelNet::default();
            while !stop_signal.load(Ordering::Relaxed) {
                let (broker_url, device_name, auth_token, port) = {
                    let c = config.read().await;
                    (
                        c.broker_url.clone(),
                        c.device_name.clone(),
                        c.auth_token.clone(),
                        c.tunnel_port,
                    )
                };

                tracing::info!(%broker_url, "正在发起 Mesh Provider 反向隧道连接...");
                match run_tunnel_once(
                    &tunnel_client,
                    &stop_signal,
                    &identity,
                    &mut net,
                    &broker_url,
                    &device_name,
                    auth_token,
                    port,
                )
                .await
                {
                    Ok(lasted) => {
                        // 只有隧道稳稳连了一阵才把退避清零。刚连上就被断（比如 Broker 拒绝握手）
                        // 还按 1 秒重连，会无限刷日志、反复占 Broker 的连接。
                        if lasted >= Duration::from_secs(30) {
                            backoff = 1;
                        }
                        tracing::warn!("Provider 反向隧道连接断开，即将按退避算法重连");
                    }
                    Err(e) => {
                        tracing::warn!(error = %e, "连接 Broker 隧道失败，{backoff} 秒后重试");
                        tunnel_client.set_last_error(Some(e));
                    }
                }

                for _ in 0..(backoff * 2) {
                    if stop_signal.load(Ordering::Relaxed) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                backoff = (backoff * 2).min(30);
            }
        });

        *handle_guard = Some(handle);
    }

    /// 切换共享开关状态。
    pub async fn set_sharing_enabled(&self, enabled: bool) {
        let mut cfg = self.config.write().await;
        if enabled {
            cfg.role = MeshRole::Provider;
            self.start_tunnel_worker().await;
        } else {
            cfg.role = MeshRole::Disabled;
            self.stop_signal.store(true, Ordering::SeqCst);
            self.tunnel_client.stop();
            let mut handle_guard = self.tunnel_handle.write().await;
            if let Some(h) = handle_guard.take() {
                h.abort();
            }
            self.pairing.lock().await.clear();
        }
        self.notify_save(&cfg);
    }

    /// 确保后台反向隧道工作协程已启动（若当前处于 Provider 状态或开放了 Host 通道）。
    pub async fn ensure_worker_started(&self) {
        let cfg = self.config.read().await;
        let is_provider =
            cfg.role == MeshRole::Provider || cfg.host_channels.iter().any(|h| h.enabled);
        if is_provider {
            self.start_tunnel_worker().await;
        }
    }

    /// 注册本地通道真实执行钩子 (由上层 nexus-gateway 接入真实模型分发)。
    pub fn set_invoke_hook(&self, hook: Option<tunnel::client::MeshInvokeHook>) {
        self.tunnel_client.set_invoke_hook(hook);
    }

    /// 获取本地通道真实执行钩子。
    pub fn get_invoke_hook(&self) -> Option<tunnel::client::MeshInvokeHook> {
        self.tunnel_client.get_invoke_hook()
    }

    /// 注册全双工原生 RPC 执行钩子（如 Cursor 原生协议中继出借）。
    pub fn set_bidi_hook(&self, hook: Option<tunnel::MeshBidiHook>) {
        self.tunnel_client.set_bidi_hook(hook);
    }

    pub fn get_bidi_hook(&self) -> Option<tunnel::MeshBidiHook> {
        self.tunnel_client.get_bidi_hook()
    }

    /// 获取消费方客户端。
    pub fn consumer_client(&self) -> Arc<RwLock<MeshConsumerClient>> {
        Arc::clone(&self.consumer_client)
    }

    /// 获取底层隧道客户端。
    pub fn tunnel_client(&self) -> Arc<tunnel::TunnelClient> {
        Arc::clone(&self.tunnel_client)
    }

    /// 获取底层 L4 转发器。
    pub fn forwarder(&self) -> Arc<L4Forwarder> {
        Arc::clone(&self.forwarder)
    }
}

/// 出借隧道的网络层状态，跨重连复用：建 TLS 配置要读一遍系统证书库，不值得每秒重来一次。
#[derive(Default)]
struct TunnelNet {
    /// 独立隧道端口的 TLS 连接器。
    connector: Option<tokio_rustls::TlsConnector>,
    /// HTTP 升级用的客户端（只讲 HTTP/1.1）。
    http: Option<reqwest::Client>,
}

/// 连独立的隧道端口（裸 TCP；https 的协调服务器再套一层 TLS）。返回流以及它是否加密。
async fn dial_raw(
    net: &mut TunnelNet,
    addr: &BrokerAddr,
    port: u16,
) -> Result<(Box<dyn Duplex>, bool), String> {
    let target = if addr.host.contains(':') {
        format!("[{}]:{port}", addr.host)
    } else {
        format!("{}:{port}", addr.host)
    };
    let tcp = tokio::time::timeout(
        Duration::from_secs(15),
        tokio::net::TcpStream::connect(&target),
    )
    .await
    .map_err(|_| format!("连接协调服务器的隧道端口 {target} 超时"))?
    .map_err(|e| format!("连不上协调服务器的隧道端口 {target}：{e}"))?;
    let _ = tcp.set_nodelay(true);
    if !addr.https {
        return Ok((Box::new(tcp), false));
    }

    let conn = match &net.connector {
        Some(c) => c.clone(),
        None => {
            let c = tls::client_connector()?;
            net.connector = Some(c.clone());
            c
        }
    };
    let name = tls::server_name(&addr.host)?;
    let secured = tokio::time::timeout(Duration::from_secs(15), conn.connect(name, tcp))
        .await
        .map_err(|_| "与协调服务器的 TLS 握手超时".to_string())?
        .map_err(|e| format!("与协调服务器的 TLS 握手失败（证书无效，或被中间人拦截）：{e}"))?;
    Ok((Box::new(secured), true))
}

/// 建立一次出借隧道连接并跑完整个会话。返回这次连接持续了多久。
///
/// `port` 为空（默认）时经协调服务器的 HTTP(S) 入口做协议升级，只需要 443；填了才连独立的隧道端口。
#[allow(clippy::too_many_arguments)]
async fn run_tunnel_once(
    tunnel: &Arc<tunnel::TunnelClient>,
    stop: &Arc<AtomicBool>,
    identity: &Identity,
    net: &mut TunnelNet,
    broker_url: &str,
    device_name: &str,
    auth_token: Option<String>,
    port: Option<u16>,
) -> Result<Duration, String> {
    let addr = parse_broker_url(broker_url)?;
    let (wire, secure): (Box<dyn Duplex>, bool) = match port {
        Some(port) => dial_raw(net, &addr, port).await?,
        None => {
            let http = match &net.http {
                Some(c) => c.clone(),
                None => {
                    let c = tunnel_http_client()?;
                    net.http = Some(c.clone());
                    c
                }
            };
            (Box::new(open_tunnel(&http, broker_url).await?), addr.https)
        }
    };
    tunnel.set_secure(secure);

    let handshake = TunnelFrame::Handshake {
        node_id: identity.node_id(),
        token: auth_token,
        role: "provider".to_string(),
        client_version: env!("CARGO_PKG_VERSION").to_string(),
        device_name: Some(clean_name(device_name)),
        pubkey: Some(identity.public_hex()),
    };

    let tunnel_ping = Arc::clone(tunnel);
    let stop_ping = Arc::clone(stop);
    let ping_task = tokio::spawn(async move {
        while !stop_ping.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_secs(15)).await;
            let now = now_secs() as u64;
            if tunnel_ping
                .send_frame(TunnelFrame::Ping { timestamp: now })
                .await
                .is_err()
            {
                break;
            }
        }
    });

    let started = Instant::now();
    tunnel
        .run_session_with_handshake(wire, Some(handshake))
        .await;
    ping_task.abort();
    Ok(started.elapsed())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    fn host_channel(id: &str, enabled: bool, limit: usize, models: &[&str]) -> HostChannel {
        HostChannel {
            channel_id: id.to_string(),
            label: id.to_string(),
            tier: "tier1_local".to_string(),
            enabled,
            max_concurrency: limit,
            allowed_models: models.iter().map(|m| m.to_string()).collect(),
        }
    }

    fn unreachable_cfg() -> MeshConfig {
        MeshConfig {
            broker_url: "http://127.0.0.1:1".to_string(),
            ..MeshConfig::default()
        }
    }

    fn strs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    // ── 通道推断 ──

    #[test]
    fn the_channel_is_inferred_from_what_the_peer_actually_shares() {
        // 对端只共享一条:就是它,模型名不管。
        assert_eq!(guess_channel(&strs(&["kiro"]), "claude-sonnet-5"), "kiro");
        // 多条:按模型名归类。
        let both = strs(&["claude", "chatgpt"]);
        assert_eq!(guess_channel(&both, "claude-sonnet-5"), "claude");
        assert_eq!(guess_channel(&both, "gpt-6.1-sol"), "chatgpt");
        assert_eq!(guess_channel(&both, "o3-mini"), "chatgpt");
        // 归到的通道对端没共享:退回对端的第一条,让对端给出清楚的拒绝原因。
        assert_eq!(guess_channel(&both, "gemini-3"), "claude");
        assert_eq!(guess_channel(&both, "totally-unknown"), "claude");
        // 对端没登记通道:纯按名字。
        assert_eq!(guess_channel(&[], "grok-4.7"), "grok");
        assert_eq!(guess_channel(&[], "glm-5"), "zcode");
        assert_eq!(guess_channel(&[], "deepseek-v4"), "qoder");
        assert_eq!(guess_channel(&[], "mystery"), "claude");
        // 用户自己建的通道:带着前缀就认前缀,不带就认同一个平台名开头的那条。
        let custom = strs(&["chatgpt-alt", "claude-work"]);
        assert_eq!(
            guess_channel(&custom, "claude-work/claude-sonnet-5"),
            "claude-work"
        );
        assert_eq!(guess_channel(&custom, "claude-sonnet-5"), "claude-work");
        assert_eq!(guess_channel(&custom, "gpt-6.1-sol"), "chatgpt-alt");
        assert_eq!(guess_channel(&custom, "mystery"), "chatgpt-alt");
    }

    #[test]
    fn device_names_are_cleaned_the_same_way_everywhere() {
        assert_eq!(clean_name("  家里的台式机\n"), "家里的台式机");
        assert_eq!(clean_name("a\u{0}b\u{7}c"), "abc");
        assert_eq!(clean_name(&"长".repeat(100)).chars().count(), 64);
        assert_eq!(
            clean_name(&clean_name("  x  ")),
            "x",
            "幂等:出借方 / Broker / 使用方各清一遍结果不变"
        );
        assert_eq!(
            bare_model("claude", "claude/claude-sonnet-5"),
            "claude-sonnet-5"
        );
        assert_eq!(bare_model("kiro", "other/gpt"), "gpt");
        assert_eq!(bare_model("kiro", " plain "), "plain");
    }

    // ── 授权 ──

    #[tokio::test]
    async fn authorization_is_exact_and_denies_when_nothing_was_opened() {
        let service = MeshService::new(MeshConfig {
            role: MeshRole::Provider,
            host_channels: vec![
                host_channel("claude", true, 2, &["claude-sonnet-5"]),
                host_channel("chatgpt", false, 1, &["gpt-6.1-sol"]),
            ],
            ..MeshConfig::default()
        });
        let allowed = |ch: &'static str, m: &'static str| {
            let s = service.clone();
            async move { s.is_channel_and_model_allowed(ch, m).await.is_ok() }
        };

        // 开放的通道 + 开放的模型（带不带通道前缀都行，大小写不敏感）。
        assert!(allowed("claude", "claude-sonnet-5").await);
        assert!(allowed("claude", "claude/claude-sonnet-5").await);
        assert!(allowed("Claude", "CLAUDE-SONNET-5").await);

        // 没开放的模型：包括"后缀碰巧相同"的名字——旧版 ends_with 会放行它们。
        assert!(!allowed("claude", "claude-haiku-4-5").await);
        assert!(!allowed("claude", "my-claude-sonnet-5").await);
        assert!(!allowed("claude", "sonnet-5").await);

        // 开关关着的通道、根本没配规则的通道：拒绝。
        assert!(!allowed("chatgpt", "gpt-6.1-sol").await);
        assert!(!allowed("grok", "grok-4.7").await);

        // 回归：什么规则都没有时，旧版会按 share_platforms 默认值放行 claude / chatgpt / cursor。
        let bare = MeshService::new(MeshConfig {
            role: MeshRole::Provider,
            ..MeshConfig::default()
        });
        for ch in ["claude", "chatgpt", "cursor"] {
            assert!(
                bare.is_channel_and_model_allowed(ch, "any-model")
                    .await
                    .is_err(),
                "没开放任何通道时，{ch} 不能被调用"
            );
        }

        // 共享被整体关闭后，所有通道都拒绝。
        service.set_sharing_enabled(false).await;
        assert!(!allowed("claude", "claude-sonnet-5").await);
    }

    #[test]
    fn a_peer_key_is_checked_before_the_channel_rules() {
        let mut cfg = MeshConfig {
            role: MeshRole::Provider,
            host_channels: vec![
                host_channel("claude", true, 2, &["claude-sonnet-5"]),
                host_channel("chatgpt", true, 2, &[]),
            ],
            ..MeshConfig::default()
        };
        cfg.authorized_peers = vec![AuthorizedPeer {
            pubkey: "ab".repeat(32),
            device_name: "笔记本".into(),
            channels: strs(&["claude"]),
            paired_at: 0,
            last_seen_at: 0,
        }];
        let code = |r: Result<(), (String, String)>| r.err().map(|e| e.0);

        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"ab".repeat(32),
                "claude",
                "claude-sonnet-5"
            )),
            None
        );
        // 大小写不敏感地认公钥。
        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"AB".repeat(32),
                "Claude",
                "claude-sonnet-5"
            )),
            None
        );
        // 不认识的公钥:无论通道开没开都拒绝。
        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"cd".repeat(32),
                "claude",
                "claude-sonnet-5"
            ))
            .as_deref(),
            Some("UNAUTHORIZED")
        );
        // 通道开着、但没授权给这台设备。
        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"ab".repeat(32),
                "chatgpt",
                "gpt-6.1-sol"
            ))
            .as_deref(),
            Some("CHANNEL_DENIED")
        );
        // 授权了通道、但模型没开放。
        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"ab".repeat(32),
                "claude",
                "claude-opus-5"
            ))
            .as_deref(),
            Some("FORBIDDEN")
        );
        // 出借方整体关闭共享。
        cfg.role = MeshRole::Disabled;
        assert_eq!(
            code(authorize_peer(
                &cfg,
                &"ab".repeat(32),
                "claude",
                "claude-sonnet-5"
            ))
            .as_deref(),
            Some("FORBIDDEN")
        );
    }

    // ── 身份与迁移 ──

    fn saved_configs() -> (Arc<StdMutex<Vec<MeshConfig>>>, MeshSaveHook) {
        let saved = Arc::new(StdMutex::new(Vec::new()));
        let s = Arc::clone(&saved);
        (
            saved,
            Arc::new(move |c: &MeshConfig| s.lock().unwrap().push(c.clone())),
        )
    }

    fn peer(node_id: &str, is_self: bool, pubkey: &str) -> MeshPeer {
        MeshPeer {
            node_id: node_id.to_string(),
            device_name: node_id.to_string(),
            status: "connected".into(),
            latency_ms: 0,
            is_self,
            shared_channels: vec![],
            remote_models: vec![],
            pubkey: pubkey.to_string(),
            fingerprint: String::new(),
            paired_at: 0,
            last_seen_at: 0,
        }
    }

    /// 旧版（明文协议）留下的配置：没有身份、node_id 是随机串、远端配对条目带令牌没有公钥。
    fn v1_config_json() -> String {
        serde_json::json!({
            "role": "provider",
            "node_id": "node_0123456789abcdef0123456789abcdef",
            "device_name": "旧的名字",
            "broker_url": "https://nexus.roviix.com",
            "auth_token": null,
            "share_platforms": ["claude"],
            "max_concurrency": 4,
            "allowed_domains": [],
            "peers": [
                { "node_id": "node_remote_old", "device_name": "朋友的电脑", "status": "connected",
                  "latency_ms": 0, "is_self": false, "shared_channels": ["claude"],
                  "remote_models": ["claude-sonnet-5"], "token": "peer_deadbeef",
                  "paired_at": 1, "last_seen_at": 1 },
                { "node_id": "node_0123456789abcdef0123456789abcdef", "device_name": "自己",
                  "status": "connected", "latency_ms": 0, "is_self": true, "shared_channels": [],
                  "remote_models": [], "paired_at": 1, "last_seen_at": 1 }
            ],
            "host_channels": []
        })
        .to_string()
    }

    #[tokio::test]
    async fn an_old_config_is_upgraded_in_place_and_the_new_identity_is_stable() {
        let old: MeshConfig = serde_json::from_str(&v1_config_json()).unwrap();
        assert!(old.identity.is_none() && old.authorized_peers.is_empty());

        let (saved, hook) = saved_configs();
        let svc = MeshService::with_persistence(old, Some(hook));
        let status = svc.get_status().await;

        // node_id 现在由公钥决定。
        assert!(status.node_id.starts_with("node_") && status.node_id.len() == 37);
        assert_ne!(status.node_id, "node_0123456789abcdef0123456789abcdef");
        assert_eq!(status.fingerprint.len(), 24);
        // 旧的远端配对(带令牌没公钥)用不了了:移除。自配条目跟着新 id 走。
        assert_eq!(status.peers.len(), 1, "{:?}", status.peers);
        assert!(status.peers[0].is_self);
        assert_eq!(status.peers[0].node_id, status.node_id);

        // 升级结果落了盘,带着身份。重启(从落盘的 JSON 加载)后 id 与指纹不变。
        let last = saved
            .lock()
            .unwrap()
            .last()
            .cloned()
            .expect("升级后应当保存");
        assert!(last.identity.is_some());
        let json = serde_json::to_string(&last).unwrap();
        let reloaded: MeshConfig = serde_json::from_str(&json).unwrap();
        let svc2 = MeshService::new(reloaded);
        let status2 = svc2.get_status().await;
        assert_eq!(status2.node_id, status.node_id);
        assert_eq!(status2.fingerprint, status.fingerprint);
        svc.set_sharing_enabled(false).await;
        svc2.set_sharing_enabled(false).await;
    }

    #[tokio::test]
    async fn a_corrupted_identity_is_replaced_and_everything_that_depended_on_it_is_dropped() {
        let mut cfg = unreachable_cfg();
        let good = cfg.identity.clone().unwrap();
        // 私钥被改坏:与公钥对不上。
        cfg.identity = Some(MeshIdentity {
            public: good.public.clone(),
            secret: MeshIdentity::generate().unwrap().secret,
        });
        cfg.authorized_peers = vec![AuthorizedPeer {
            pubkey: "ab".repeat(32),
            device_name: "x".into(),
            channels: vec![],
            paired_at: 0,
            last_seen_at: 0,
        }];
        cfg.peers = vec![peer("node_r", false, &"cd".repeat(32))];
        let (saved, hook) = saved_configs();
        let svc = MeshService::with_persistence(cfg, Some(hook));
        let st = svc.get_status().await;
        assert!(st.authorized_peers.is_empty(), "旧密钥签发的授权不能留着");
        assert!(st.peers.is_empty());
        assert_ne!(
            saved
                .lock()
                .unwrap()
                .last()
                .unwrap()
                .identity
                .as_ref()
                .unwrap()
                .public,
            good.public,
            "身份被重新生成并保存"
        );
    }

    #[tokio::test]
    async fn the_identity_cannot_be_overwritten_or_leaked_through_the_config_api() {
        let svc = MeshService::new(unreachable_cfg());
        let before = svc.get_status().await;
        svc.update_host_channel(host_channel("claude", true, 1, &["m"]))
            .await;
        svc.set_sharing_enabled(false).await;

        // 前端传回一份没有身份、没有授权名单、没有配对表的“整体配置”。
        let from_ui = MeshConfig {
            device_name: "改了名".to_string(),
            broker_url: "https://other.example".to_string(),
            identity: None,
            node_id: NodeId("node_fake".to_string()),
            authorized_peers: vec![],
            peers: vec![],
            ..unreachable_cfg()
        };
        svc.update_config(from_ui).await;
        let after = svc.get_status().await;
        assert_eq!(after.device_name, "改了名");
        assert_eq!(after.broker_url, "https://other.example");
        assert_eq!(after.node_id, before.node_id, "node_id 由密钥决定,不能被改");
        assert_eq!(after.fingerprint, before.fingerprint);

        // Debug 输出里没有私钥。
        let cfg = MeshConfig::default();
        let secret = cfg
            .identity
            .as_ref()
            .unwrap()
            .to_identity()
            .unwrap()
            .secret_hex();
        let dbg = format!("{cfg:?} {:?}", cfg.identity);
        assert!(!dbg.contains(&secret), "Debug 不能打印私钥");
    }

    // ── 配对确认（出借方一侧） ──

    fn core(svc: &MeshService) -> HostCore {
        HostCore {
            config: Arc::clone(&svc.config),
            identity: Arc::clone(&svc.identity),
            pairing: Arc::clone(&svc.pairing),
            on_save: None,
        }
    }

    /// 给出借方塞一个待确认的码,返回 (配对秘密派生的钥匙, lookup_id)。
    async fn arm(svc: &MeshService, expires_in: i64) -> (e2e::PairingKeys, String) {
        let secret = e2e::generate_pairing_secret().unwrap();
        let keys = e2e::derive_pairing_keys(&secret);
        let lookup = keys.lookup_id.clone();
        let now = now_secs();
        svc.pairing.lock().await.push(PendingPairing {
            info: PairingCodeInfo {
                code: e2e::format_pairing_code(&secret),
                created_at: now,
                expires_at: now + expires_in,
            },
            lookup_id: lookup.clone(),
            keys: e2e::derive_pairing_keys(&secret),
            channels: strs(&["claude"]),
        });
        (keys, lookup)
    }

    fn confirm_req(
        svc: &MeshService,
        keys: &e2e::PairingKeys,
        lookup: &str,
        consumer: &Identity,
        name: &str,
    ) -> PairConfirmRequest {
        PairConfirmRequest {
            lookup_id: lookup.to_string(),
            consumer_pubkey: consumer.public_hex(),
            consumer_name: name.to_string(),
            confirm_mac: e2e::confirm_mac(
                keys,
                lookup,
                &svc.identity.public_hex(),
                &consumer.public_hex(),
                name,
            ),
        }
    }

    #[tokio::test]
    async fn the_lender_authorises_exactly_the_key_that_proved_it_knew_the_code() {
        let svc = MeshService::new(unreachable_cfg());
        let consumer = Identity::generate().unwrap();
        let c = core(&svc);

        // 没有待确认的码。
        let (keys, lookup) = arm(&svc, 600).await;
        svc.pairing.lock().await.clear();
        let err = c
            .confirm_pairing(confirm_req(&svc, &keys, &lookup, &consumer, "笔记本"))
            .await;
        assert!(err.unwrap_err().contains("失效"));

        // lookup 对不上 / 过期 / 签名不对。
        let (keys, lookup) = arm(&svc, 600).await;
        let mut wrong = confirm_req(&svc, &keys, &lookup, &consumer, "笔记本");
        wrong.lookup_id = "0".repeat(32);
        assert!(c
            .confirm_pairing(wrong)
            .await
            .unwrap_err()
            .contains("不匹配"));

        let mut forged = confirm_req(&svc, &keys, &lookup, &consumer, "笔记本");
        forged.confirm_mac = "00".repeat(32);
        assert!(c
            .confirm_pairing(forged)
            .await
            .unwrap_err()
            .contains("签名"));
        // 冒用别人的公钥(MAC 是给另一把公钥算的)也不行。
        let other = Identity::generate().unwrap();
        let mut swapped = confirm_req(&svc, &keys, &lookup, &consumer, "笔记本");
        swapped.consumer_pubkey = other.public_hex();
        assert!(c
            .confirm_pairing(swapped)
            .await
            .unwrap_err()
            .contains("签名"));
        assert!(svc.get_status().await.authorized_peers.is_empty());
        assert!(!svc.pairing.lock().await.is_empty(), "失败的尝试不该烧掉码");

        svc.pairing.lock().await.clear();
        let (keys2, lookup2) = arm(&svc, -1).await; // 已过期
        let expired = confirm_req(&svc, &keys2, &lookup2, &consumer, "笔记本");
        assert!(c
            .confirm_pairing(expired)
            .await
            .unwrap_err()
            .contains("过期"));
        assert!(svc.pairing.lock().await.is_empty());

        // 正确的确认:授权这把公钥,回执 MAC 可被使用方验证,码随即作废。
        let (keys, lookup) = arm(&svc, 600).await;
        let ack = c
            .confirm_pairing(confirm_req(&svc, &keys, &lookup, &consumer, "  笔记本  "))
            .await
            .unwrap();
        assert!(e2e::verify_ack_mac(
            &keys,
            &lookup,
            &consumer.public_hex(),
            &ack
        ));
        let peers = svc.get_status().await.authorized_peers;
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].pubkey, consumer.public_hex());
        assert_eq!(peers[0].device_name, "笔记本");
        assert_eq!(peers[0].channels, strs(&["claude"]));
        let again = c
            .confirm_pairing(confirm_req(&svc, &keys, &lookup, &consumer, "笔记本"))
            .await;
        assert!(again.is_err(), "同一个码不能第二次使用");

        // 同一台设备重新配对:更新名字并合并通道而不是堆叠。
        let (keys, lookup) = arm(&svc, 600).await;
        c.confirm_pairing(confirm_req(&svc, &keys, &lookup, &consumer, "新名字"))
            .await
            .unwrap();
        let peers = svc.get_status().await.authorized_peers;
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].device_name, "新名字");

        // 多个人并发配对：连续生成 3 个配对码，3 台不同设备按任意顺序确认，互不顶掉。
        let c1 = Identity::generate().unwrap();
        let c2 = Identity::generate().unwrap();
        let c3 = Identity::generate().unwrap();
        let (k1, l1) = arm(&svc, 600).await;
        let (k2, l2) = arm(&svc, 600).await;
        let (k3, l3) = arm(&svc, 600).await;
        assert!(c
            .confirm_pairing(confirm_req(&svc, &k2, &l2, &c2, "老王"))
            .await
            .is_ok());
        assert!(c
            .confirm_pairing(confirm_req(&svc, &k1, &l1, &c1, "小李"))
            .await
            .is_ok());
        assert!(c
            .confirm_pairing(confirm_req(&svc, &k3, &l3, &c3, "阿张"))
            .await
            .is_ok());
        assert_eq!(svc.get_status().await.authorized_peers.len(), 4);

        // 动态调整已授权设备的可用通道。
        assert!(
            svc.update_authorized_peer_channels(
                &c1.public_hex(),
                strs(&["claude", "chatgpt", "cursor"])
            )
            .await
        );
        let p_c1 = svc
            .get_status()
            .await
            .authorized_peers
            .into_iter()
            .find(|p| p.pubkey == c1.public_hex())
            .unwrap();
        assert_eq!(p_c1.channels, strs(&["claude", "chatgpt", "cursor"]));
    }

    // ── 状态与限流 ──

    #[tokio::test]
    async fn status_reports_a_real_connection_not_an_intention() {
        // 指到连不上的地址：开启共享后角色变了，但隧道没握手，就不能显示"已连接"。
        let service = MeshService::new(unreachable_cfg());
        assert_eq!(service.get_status().await.role, MeshRole::Disabled);

        service.set_sharing_enabled(true).await;
        let status = service.get_status().await;
        assert_eq!(status.role, MeshRole::Provider);
        assert!(!status.connected, "没有握手成功的隧道，不能报已连接");
        assert!(!status.tunnel_encrypted);

        service.set_sharing_enabled(false).await;
        assert_eq!(service.get_status().await.role, MeshRole::Disabled);
    }

    #[tokio::test]
    async fn host_channel_limits_reach_the_limiter() {
        let service = MeshService::new(unreachable_cfg());
        service
            .update_host_channel(host_channel("claude", true, 1, &["m"]))
            .await;
        service
            .update_host_channel(host_channel("chatgpt", true, 3, &["m"]))
            .await;
        let l = &service.limiter;
        let _c1 = l.try_acquire("claude").unwrap();
        assert!(l.try_acquire("claude").is_err(), "claude 上限 1");
        let _g: Vec<_> = (0..3).map(|_| l.try_acquire("chatgpt").unwrap()).collect();
        assert!(l.try_acquire("chatgpt").is_err(), "chatgpt 上限 3");

        // 改完规则立即生效。
        service
            .update_host_channel(host_channel("claude", true, 2, &["m"]))
            .await;
        assert!(l.try_acquire("claude").is_ok());
        service.set_sharing_enabled(false).await;
    }

    #[tokio::test]
    async fn unpairing_only_forgets_a_node_on_the_consuming_side() {
        let mut cfg = unreachable_cfg();
        cfg.peers = vec![peer("node_r", false, &"cd".repeat(32))];
        let svc = MeshService::new(cfg);
        assert!(svc.update_peer_channels("node_r", strs(&["chatgpt"])).await);
        assert!(!svc.update_peer_channels("nope", vec![]).await);
        assert_eq!(
            svc.get_status().await.peers[0].shared_channels,
            strs(&["chatgpt"])
        );
        assert!(svc.unpair_device("node_r").await);
        assert!(!svc.unpair_device("node_r").await);
    }

    #[tokio::test]
    async fn calling_an_unknown_or_legacy_peer_fails_with_an_actionable_message() {
        let svc = MeshService::new(unreachable_cfg());
        let err = svc
            .invoke_remote("node_nobody", "claude", "m", "{}".into())
            .await
            .err()
            .unwrap();
        assert!(err.contains("重新配对"), "{err}");

        // 公钥与 node_id 对不上(本地存的数据被改过):拒绝发出任何请求。
        let mut cfg = unreachable_cfg();
        let real = Identity::generate().unwrap();
        cfg.peers = vec![peer(
            "node_not_the_hash_of_that_key",
            false,
            &real.public_hex(),
        )];
        let svc = MeshService::new(cfg);
        let err = svc
            .invoke_remote("node_not_the_hash_of_that_key", "claude", "m", "{}".into())
            .await
            .err()
            .unwrap();
        assert!(err.contains("对不上"), "{err}");
    }
}
