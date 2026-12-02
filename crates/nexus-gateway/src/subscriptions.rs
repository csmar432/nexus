//! 订阅平台（ChatGPT / Grok Build / Kiro / ZCode / Qoder / Claude / Antigravity / Gemini Web）
//! 接进通道模型的地方。
//!
//! 每个平台只回答两组问题：**号**（[`SubscriptionAccounts`]：有哪些号、谁能进队、给我 token）和
//! **目录**（[`ChannelGate`]：这个名字归不归你、你此刻能不能接）。lane、选路、账本、状态快照
//! 都不再认识具体平台——加一个平台就是在这个文件里再写一对 impl 加一个 `*_channel()`，
//! 再在 `platform::PLATFORMS` 里登记一行。
//!
//! `*_channel()` 造出来的是这个平台的「出厂样子」（id 就是平台 id）；用户建的通道由服务层
//! 换上自己的 id / 名字 / 前缀，号队换成 [`channel_lane`]，门禁套一层 [`MemberGate`]。

use crate::antigravity::AntigravityUpstream;
use crate::channel::{
    Capability, Channel, ChannelGate, ANTIGRAVITY, CHATGPT, CLAUDE, GEMINI_WEB, GROK, KIRO, QODER,
    ZCODE,
};
use crate::claude::{ClaudeRouting, ClaudeUpstream};
use crate::codex::{CodexConfig, CodexUpstream};
use crate::gemini_web::GeminiWebUpstream;
use crate::grok::GrokUpstream;
use crate::kiro::KiroUpstream;
use crate::lane::{
    chatgpt_quota_hint, BoxFuture, ChannelMembers, Lane, PlatformAccount, QuotaHint, RelayLane,
    Roster, SubscriptionAccounts, SubscriptionCandidate, SubscriptionSource,
};
use crate::qoder::{QoderRouting, QoderUpstream};
use crate::zcode::{ZcodeRoute, ZcodeRouting, ZcodeUpstream};
use nexus_antigravity::AntigravityService;
use nexus_chatgpt::ChatGptService;
use nexus_claude::ClaudeService;
use nexus_gemini_web::GeminiWebService;
use nexus_grok::GrokService;
use nexus_kiro::KiroService;
use nexus_qoder::QoderService;
use nexus_zcode::ZcodeService;
use std::sync::Arc;
use std::time::SystemTime;

/// 有没有一个开着、有凭证、没被判失效的号。三条通道的 `ready()` 都是这一句。
pub fn channel_ready(accounts: &dyn SubscriptionAccounts) -> bool {
    !accounts.candidates().is_empty()
}

/// Cursor 的出图门禁：号池里有没有号带 Grok Bot（上游代号 sand）权限。
///
/// 判据就是账号卡上 Bot 那一行的来源——`get-sand-access-status` 报的放行状态。实测
/// （2026-11-06，`examples/cursor_image_probe.rs`）放行的 pro / ultra 号出得了图，
/// 被拦的免费号一律 `permission_denied`。
///
/// 一个号的用量都还没拉过时**算能出**：那是「不知道」，不是「不能」。按不知道把模型藏起来，
/// 新装的应用会凭空少一个功能，而用户没有任何线索知道要先刷一次用量。
impl crate::channel::ImageCapableAccounts for nexus_accounts::AccountsService {
    fn any_image_capable(&self) -> bool {
        let Ok(list) = self.repo.list() else {
            return true;
        };
        let mut saw_snapshot = false;
        for account in &list {
            let Some(bot) = account.usage.as_ref().and_then(|u| u.bot.as_ref()) else {
                continue;
            };
            let Some(access) = bot.access.as_deref() else {
                continue;
            };
            saw_snapshot = true;
            if access == "granted" && account.has_usable_session() {
                return true;
            }
        }
        !saw_snapshot
    }
}

// ---------- ChatGPT ----------

impl SubscriptionAccounts for ChatGptService {
    fn channel(&self) -> &'static str {
        CHATGPT
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 ChatGPT 账号列表失败");
                return Vec::new();
            }
        };
        let mut active: Vec<_> = list
            .into_iter()
            .filter(|a| {
                a.enabled && a.status == nexus_chatgpt::ChatGptStatus::Active && a.has_refresh
            })
            .collect();
        // 混合号池里优先排付费套餐（Pro / ProLite / Team / Plus），免费号殿后兜底。
        active.sort_by(|a, b| {
            nexus_chatgpt::plan_tier_rank(b.plan_type.as_deref())
                .cmp(&nexus_chatgpt::plan_tier_rank(a.plan_type.as_deref()))
        });
        active
            .into_iter()
            .map(|a| SubscriptionCandidate {
                label: a.label(),
                quota: chatgpt_quota_hint(a.usage.as_ref()),
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            ChatGptService::access_token(
                self,
                &nexus_core::ChatGptAccountId::from_raw(id.to_string()),
            )
            .await
        })
    }

    fn token_expiry(&self, access_token: &str) -> Option<SystemTime> {
        nexus_chatgpt::oauth::jwt_expiry(access_token).map(SystemTime::from)
    }
}

/// ChatGPT 通道的门禁：模型名在静态目录或上游拉到的目录里就认（剥掉档位后缀比）。
pub struct ChatGptGate {
    pub accounts: Arc<ChatGptService>,
}

/// 这个号实际能用的对话模型。上游目录拉到过就以它为准（若首位已是 `gpt-6*` 系列如 `gpt-6.2-sol`，
/// 原样保持上游最新旗舰排序；若首位仍是 `gpt-5*`，则将 `gpt-6-astra` 提至首位）；
/// 还没拉到则用静态表，且不把 Astra 排在默认位——很多号对它 400。
pub fn merge_chatgpt_chat_models(live: &[String]) -> Vec<String> {
    if live.is_empty() {
        return crate::codex::protocol::CODEX_MODELS
            .iter()
            .filter(|s| **s != crate::codex::protocol::PREFERRED_CHAT_MODEL)
            .map(|s| (*s).to_string())
            .collect();
    }
    let mut out = live.to_vec();
    let top_is_gpt6_family = out
        .first()
        .is_some_and(|m| m.trim().to_ascii_lowercase().starts_with("gpt-6"));
    if !top_is_gpt6_family {
        if let Some(i) = out
            .iter()
            .position(|m| m.eq_ignore_ascii_case(crate::codex::protocol::PREFERRED_CHAT_MODEL))
        {
            let preferred = out.remove(i);
            out.insert(0, preferred);
        }
    }
    out
}

pub fn chatgpt_chat_models(accounts: &ChatGptService) -> Vec<String> {
    let live: Vec<String> = accounts.models().into_iter().map(|m| m.slug).collect();
    merge_chatgpt_chat_models(&live)
}

impl ChannelGate for ChatGptGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        match cap {
            Capability::Chat => {
                let base = crate::codex::protocol::split_effort_suffix(base_model)
                    .0
                    .to_ascii_lowercase();
                crate::codex::protocol::is_codex_model(&base)
                    || self
                        .accounts
                        .models()
                        .iter()
                        .any(|m| m.slug.eq_ignore_ascii_case(&base))
            }
            Capability::Image => crate::codex::protocol::is_codex_image_model(base_model),
            Capability::Video => false,
        }
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => chatgpt_chat_models(&self.accounts),
            Capability::Image => crate::codex::protocol::CODEX_IMAGE_MODELS
                .iter()
                .map(|s| s.to_string())
                .collect(),
            Capability::Video => Vec::new(),
        }
    }
}

pub fn chatgpt_channel(lane: Arc<dyn Lane>, accounts: Arc<ChatGptService>) -> Channel {
    Channel {
        id: CHATGPT,
        platform: CHATGPT,
        label: "ChatGPT",
        vendor: "openai",
        prefixes: crate::codex::protocol::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(CodexUpstream::new(
            CodexConfig::default(),
            Some(accounts.clone()),
        )),
        gate: Arc::new(ChatGptGate { accounts }),
        passthrough: true,
    }
}

// ---------- Grok Build ----------

impl SubscriptionAccounts for GrokService {
    fn channel(&self) -> &'static str {
        GROK
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Grok 账号列表失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| a.usable())
            .map(|a| SubscriptionCandidate {
                label: a.label(),
                quota: grok_quota_hint(a.usage.as_ref()),
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            GrokService::access_token(self, &nexus_core::GrokAccountId::from_raw(id.to_string()))
                .await
        })
    }

    fn token_expiry(&self, access_token: &str) -> Option<SystemTime> {
        nexus_grok::oauth::jwt_expiry(access_token).map(SystemTime::from)
    }
}

/// Grok 的额度线索：周额度用满（`creditUsagePercent ≥ 99.5`）且周期还没过 → 到线。
pub fn grok_quota_hint(usage: Option<&nexus_grok::GrokQuota>) -> QuotaHint {
    let Some(u) = usage else {
        return QuotaHint::default();
    };
    QuotaHint {
        percent_used: u.credit_usage_percent,
        exhausted: u.is_exhausted_now(),
        third_party_included: None,
    }
}

pub struct GrokGate {
    pub accounts: Arc<GrokService>,
}

impl ChannelGate for GrokGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        match cap {
            Capability::Chat => {
                nexus_grok::is_grok_model(base_model)
                    && !nexus_grok::is_grok_media_model(base_model)
            }
            Capability::Image => nexus_grok::is_grok_image_model(base_model),
            Capability::Video => nexus_grok::is_grok_video_model(base_model),
        }
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => self.accounts.models(),
            Capability::Image => nexus_grok::GROK_IMAGE_MODELS
                .iter()
                .map(|s| s.to_string())
                .collect(),
            Capability::Video => nexus_grok::GROK_VIDEO_MODELS
                .iter()
                .map(|s| s.to_string())
                .collect(),
        }
    }

    /// 免费 / X Basic 档在 Imagine 服务端是零额度：有号也出不了图。只有已知付费、或还没探过
    /// （让它去撞一次，撞回 402/403 就记下来）的号才算能接媒体。
    fn media_ready(&self) -> bool {
        self.accounts
            .list()
            .map(|l| {
                l.iter()
                    .any(|a| a.usable() && a.media_eligible != Some(false))
            })
            .unwrap_or(false)
    }
}

pub fn grok_channel(lane: Arc<dyn Lane>, accounts: Arc<GrokService>) -> Channel {
    Channel {
        id: GROK,
        platform: GROK,
        label: "Grok Build",
        vendor: "xai",
        prefixes: nexus_grok::protocol::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(GrokUpstream::new(Some(accounts.clone()))),
        gate: Arc::new(GrokGate { accounts }),
        passthrough: true,
    }
}

// ---------- Kiro ----------

impl SubscriptionAccounts for KiroService {
    fn channel(&self) -> &'static str {
        KIRO
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Kiro 账号列表失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| a.enabled && a.status == nexus_kiro::KiroStatus::Active && a.has_refresh)
            .map(|a| {
                // 快照已经到顶、重置日未到、没开超额的号不派。请求中途才打满的，仍靠上游 402 接力。
                let (percent_used, exhausted) = nexus_kiro::usage::quota_hint(a.usage.as_ref());
                SubscriptionCandidate {
                    label: a.label(),
                    quota: QuotaHint {
                        percent_used,
                        exhausted,
                        third_party_included: None,
                    },
                    id: a.id.as_str().to_string(),
                }
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            KiroService::access_token(self, &nexus_core::KiroAccountId::from_raw(id.to_string()))
                .await
        })
    }

    fn token_expiry(&self, access_token: &str) -> Option<SystemTime> {
        nexus_kiro::oauth::jwt_expiry(access_token).map(SystemTime::from)
    }
}

pub struct KiroGate {
    pub accounts: Arc<KiroService>,
}

impl ChannelGate for KiroGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        // 裸的 `claude-*` 是 Cursor 的；这里只认 `kiro-claude-*`。
        cap == Capability::Chat && nexus_kiro::is_kiro_model(base_model)
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => self.accounts.models(),
            _ => Vec::new(),
        }
    }
}

pub fn kiro_channel(lane: Arc<dyn Lane>, accounts: Arc<KiroService>) -> Channel {
    Channel {
        id: KIRO,
        platform: KIRO,
        label: "Kiro",
        vendor: "aws",
        prefixes: nexus_kiro::protocol::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(KiroUpstream::new(accounts.clone())),
        gate: Arc::new(KiroGate { accounts }),
        passthrough: false,
    }
}

// ---------- ZCode ----------

impl SubscriptionAccounts for ZcodeService {
    fn channel(&self) -> &'static str {
        ZCODE
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 ZCode 账号列表失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| {
                a.enabled
                    && a.status == nexus_zcode::ZcodeStatus::Active
                    && a.has_credential()
                    // 体验套餐进不了队：它的网关每个请求都要验证码票据，本地网关还没有求解器。
                    // 号照样留在列表里（用户能看见、能删），只是不当候选。
                    && a.plan == nexus_zcode::ZcodePlan::CodingPlan
            })
            .map(|a| SubscriptionCandidate {
                label: a.label(),
                quota: QuotaHint::default(),
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            ZcodeService::credential(self, &nexus_core::ZcodeAccountId::from_raw(id.to_string()))
                .await
        })
    }

    /// 编码套餐的凭证是永久 API key，根本不是 JWT，没有过期时刻可读。
    fn token_expiry(&self, _access_token: &str) -> Option<SystemTime> {
        None
    }
}

/// 从 lane 的 label 回头问「这个号走哪条上游」。
///
/// `Credential` 只带 label 和 token，装不下服务商与套餐档，而这两者决定 URL 和认证头。
impl ZcodeRouting for ZcodeService {
    fn route(&self, label: &str) -> Option<ZcodeRoute> {
        let list = self.list().ok()?;
        let hit = list
            .into_iter()
            .find(|a| a.label().eq_ignore_ascii_case(label))?;
        Some(ZcodeRoute {
            provider: hit.provider,
            plan: hit.plan,
        })
    }
}

pub struct ZcodeGate {
    pub accounts: Arc<ZcodeService>,
}

impl ChannelGate for ZcodeGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        cap == Capability::Chat && nexus_zcode::is_zcode_model(base_model)
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => self.accounts.models(),
            _ => Vec::new(),
        }
    }
}

pub fn zcode_channel(lane: Arc<dyn Lane>, accounts: Arc<ZcodeService>) -> Channel {
    Channel {
        id: ZCODE,
        platform: ZCODE,
        label: "ZCode",
        vendor: "zhipu",
        prefixes: nexus_zcode::protocol::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(ZcodeUpstream::new(accounts.clone())),
        gate: Arc::new(ZcodeGate { accounts }),
        passthrough: false,
    }
}

// ---------- Qoder ----------

impl SubscriptionAccounts for QoderService {
    fn channel(&self) -> &'static str {
        QODER
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Qoder 账号列表失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| a.enabled && a.has_credential())
            .map(|a| SubscriptionCandidate {
                label: a.label(),
                quota: QuotaHint::default(),
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            QoderService::credential(self, &nexus_core::QoderAccountId::from_raw(id.to_string()))
                .await
        })
    }

    /// job token 的过期时刻在账号行上，不在 token 字符串里。过期了 `credential` 会重换。
    fn token_expiry(&self, _access_token: &str) -> Option<SystemTime> {
        None
    }
}

impl QoderRouting for QoderService {
    fn identity(&self, label: &str) -> Option<nexus_qoder::QoderIdentity> {
        QoderService::identity_of_label(self, label).or_else(|| {
            let hit = self
                .list()
                .ok()?
                .into_iter()
                .find(|a| a.label().eq_ignore_ascii_case(label))?;
            QoderService::identity_of_label(self, &hit.label())
        })
    }

    fn invalidate(&self, label: &str) {
        QoderService::invalidate_label(self, label);
        if let Ok(list) = self.list() {
            if let Some(hit) = list
                .into_iter()
                .find(|a| a.label().eq_ignore_ascii_case(label))
            {
                let canon = hit.label();
                if canon != label {
                    QoderService::invalidate_label(self, &canon);
                }
            }
        }
    }
}

pub struct QoderGate {
    pub accounts: Arc<QoderService>,
}

impl ChannelGate for QoderGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        cap == Capability::Chat && nexus_qoder::protocol::known_model(base_model)
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => self.accounts.models(),
            _ => Vec::new(),
        }
    }
}

pub fn qoder_channel(lane: Arc<dyn Lane>, accounts: Arc<QoderService>) -> Channel {
    Channel {
        id: QODER,
        platform: QODER,
        label: "Qoder",
        vendor: "qoder",
        prefixes: nexus_qoder::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(QoderUpstream::new(accounts.clone())),
        gate: Arc::new(QoderGate { accounts }),
        passthrough: false,
    }
}

impl SubscriptionAccounts for ClaudeService {
    fn channel(&self) -> &'static str {
        CLAUDE
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label.clone(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Claude 账号列表失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| {
                a.enabled
                    && a.status == nexus_claude::ClaudeStatus::Active
                    && (a.has_refresh || a.has_token || a.has_api_key)
            })
            .map(|a| {
                let quota = a.usage.as_ref().map(|u| crate::lane::QuotaHint {
                    percent_used: u.credit_usage_percent,
                    exhausted: u.credit_usage_percent.is_some_and(|p| p >= 100.0),
                    third_party_included: None,
                });
                SubscriptionCandidate {
                    label: a.label.clone(),
                    quota: quota.unwrap_or_default(),
                    id: a.id.as_str().to_string(),
                }
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move {
            ClaudeService::access_token(
                self,
                &nexus_core::ClaudeAccountId::from_raw(id.to_string()),
            )
            .await
        })
    }

    fn token_expiry(&self, _access_token: &str) -> Option<SystemTime> {
        None
    }
}

impl ClaudeRouting for ClaudeService {
    fn route(&self, label: &str) -> Option<(nexus_claude::ClaudeAuthMode, String)> {
        ClaudeService::route_of_label(self, label).or_else(|| {
            let hit = self
                .list()
                .ok()?
                .into_iter()
                .find(|a| a.label.eq_ignore_ascii_case(label))?;
            ClaudeService::route_of_label(self, &hit.label)
        })
    }
}

pub struct ClaudeGate {
    pub accounts: Arc<ClaudeService>,
}

impl ChannelGate for ClaudeGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        cap == Capability::Chat && nexus_claude::owns_model(base_model)
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => nexus_claude::MODELS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            _ => Vec::new(),
        }
    }
}

pub fn claude_channel(lane: Arc<dyn Lane>, accounts: Arc<ClaudeService>) -> Channel {
    Channel {
        id: CLAUDE,
        platform: CLAUDE,
        label: "Claude",
        vendor: "anthropic",
        prefixes: nexus_claude::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(ClaudeUpstream::new(accounts.clone())),
        gate: Arc::new(ClaudeGate { accounts }),
        passthrough: false,
    }
}

// ---------- Antigravity ----------

impl SubscriptionAccounts for AntigravityService {
    fn channel(&self) -> &'static str {
        ANTIGRAVITY
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let mut list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Antigravity 账号列表失败");
                return Vec::new();
            }
        };
        // 混合套餐号池按 ULTRA > PRO > 未知 > FREE 稳定排序（同档位内保持用户原有顺序），
        // 优先让高档位账号承接 Claude 5.5 / Gemini 4 前沿模型，避免 Free 号排在队首白撞权限墙。
        list.sort_by_key(|a| {
            let tier = a
                .tier
                .as_deref()
                .or_else(|| a.usage.as_ref().and_then(|u| u.tier.as_deref()))
                .unwrap_or("")
                .to_ascii_uppercase();
            match tier.as_str() {
                t if t.contains("ULTRA") || t.contains("HELIUM") => 0u8,
                t if t.contains("PRO") || t.contains("PREMIUM") || t.contains("ADVANCED") => 1u8,
                t if t.contains("FREE") || t.contains("STARTER") => 3u8,
                _ => 2u8,
            }
        });
        list.into_iter()
            .filter(|a| a.enabled && a.status == nexus_antigravity::AntigravityStatus::Active)
            .map(|a| {
                let (percent_used, exhausted) = nexus_antigravity::quota_hint(a.usage.as_ref());
                SubscriptionCandidate {
                    label: a.label(),
                    quota: QuotaHint {
                        percent_used,
                        exhausted,
                        third_party_included: None,
                    },
                    id: a.id.as_str().to_string(),
                }
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move { self.access_token(id).await })
    }

    fn token_expiry(&self, _access_token: &str) -> Option<SystemTime> {
        None
    }
}

pub struct AntigravityGate {
    pub accounts: Arc<AntigravityService>,
}

impl ChannelGate for AntigravityGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        match cap {
            Capability::Chat => nexus_antigravity::owns_model(base_model),
            Capability::Image => nexus_antigravity::is_image_model(base_model),
            Capability::Video => false,
        }
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            Capability::Chat => self.accounts.active_catalog_models(),
            Capability::Image => nexus_antigravity::ANTIGRAVITY_IMAGE_MODELS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            Capability::Video => Vec::new(),
        }
    }
}

impl SubscriptionAccounts for GeminiWebService {
    fn channel(&self) -> &'static str {
        GEMINI_WEB
    }

    fn accounts(&self) -> Vec<PlatformAccount> {
        self.list()
            .unwrap_or_default()
            .into_iter()
            .map(|a| PlatformAccount {
                label: a.label.clone(),
                enabled: a.enabled,
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn candidates(&self) -> Vec<SubscriptionCandidate> {
        let list = match self.list() {
            Ok(l) => l,
            Err(err) => {
                tracing::warn!(%err, "读 Gemini 网页账号失败");
                return Vec::new();
            }
        };
        list.into_iter()
            .filter(|a| a.enabled && a.status == nexus_gemini_web::GeminiWebStatus::Active)
            .map(|a| SubscriptionCandidate {
                label: a.label,
                quota: QuotaHint::default(),
                id: a.id.as_str().to_string(),
            })
            .collect()
    }

    fn access_token<'a>(
        &'a self,
        id: &'a str,
    ) -> BoxFuture<'a, nexus_core::Result<nexus_core::Secret>> {
        Box::pin(async move { self.cookie(id) })
    }

    fn token_expiry(&self, _access_token: &str) -> Option<SystemTime> {
        None
    }
}

pub struct GeminiWebGate {
    pub accounts: Arc<GeminiWebService>,
}

impl ChannelGate for GeminiWebGate {
    fn ready(&self) -> bool {
        channel_ready(self.accounts.as_ref())
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        match cap {
            Capability::Chat => nexus_gemini_web::owns_model(base_model),
            Capability::Image => nexus_gemini_web::is_image_model(base_model),
            Capability::Video => false,
        }
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        match cap {
            // 出图那一项走 `/v1/images`，不摆在对话目录里（拿对话口调它照样能走）。
            Capability::Chat => nexus_gemini_web::catalog_ids()
                .into_iter()
                .filter(|id| !nexus_gemini_web::is_image_model(id))
                .collect(),
            Capability::Image => vec![nexus_gemini_web::IMAGE_MODEL.to_string()],
            Capability::Video => Vec::new(),
        }
    }
}

pub fn gemini_web_channel(lane: Arc<dyn Lane>, accounts: Arc<GeminiWebService>) -> Channel {
    Channel {
        id: GEMINI_WEB,
        platform: GEMINI_WEB,
        label: "Gemini Web",
        vendor: "google",
        prefixes: nexus_gemini_web::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(GeminiWebUpstream::new(accounts.clone())),
        gate: Arc::new(GeminiWebGate { accounts }),
        passthrough: false,
    }
}

pub fn antigravity_channel(lane: Arc<dyn Lane>, accounts: Arc<AntigravityService>) -> Channel {
    Channel {
        id: ANTIGRAVITY,
        platform: ANTIGRAVITY,
        label: "Antigravity",
        vendor: "google",
        prefixes: nexus_antigravity::ROUTE_PREFIXES,
        lane,
        upstream: Arc::new(AntigravityUpstream::new(accounts.clone())),
        gate: Arc::new(AntigravityGate { accounts }),
        passthrough: false,
    }
}

/// ChatGPT 订阅单号默认最大并发在途请求数（对齐真实人类单机 Codex CLI 并发密度，防风控限流）。
pub const DEFAULT_CHATGPT_MAX_INFLIGHT: usize = 2;

/// 读取 ChatGPT 单号最大并发上限（环境变量 `NEXUS_CHATGPT_MAX_INFLIGHT_PER_ACCOUNT`，钳制在 `1..=16`，默认 `2`）。
pub fn chatgpt_max_inflight() -> usize {
    std::env::var("NEXUS_CHATGPT_MAX_INFLIGHT_PER_ACCOUNT")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.clamp(1, 16))
        .unwrap_or(DEFAULT_CHATGPT_MAX_INFLIGHT)
}

/// 不挑号的接力队：平台里开着的号全部进队。只剩测试和探针在用——用户建的通道走 [`channel_lane`]。
pub fn subscription_lane(accounts: Arc<dyn SubscriptionAccounts>) -> RelayLane {
    let is_chatgpt = accounts.channel() == CHATGPT;
    let lane = RelayLane::new(
        vec![Arc::new(SubscriptionSource::new(accounts)) as Arc<dyn crate::lane::Source>],
        Arc::new(Roster::open()),
    );
    if is_chatgpt {
        lane.with_max_inflight(chatgpt_max_inflight())
    } else {
        lane
    }
}

/// 用户建的一条通道的接力队：平台的号都是候选，只有挑进这条通道的那几个真进队。
/// 名单和通道表共用一份，在界面上加号 / 移号立刻生效。
pub fn channel_lane(
    accounts: Arc<dyn SubscriptionAccounts>,
    members: Arc<ChannelMembers>,
) -> RelayLane {
    let is_chatgpt = accounts.channel() == CHATGPT;
    let lane = RelayLane::new(
        vec![Arc::new(SubscriptionSource::new(accounts)) as Arc<dyn crate::lane::Source>],
        Arc::new(Roster::bound(members)),
    );
    if is_chatgpt {
        lane.with_max_inflight(chatgpt_max_inflight())
    } else {
        lane
    }
}

/// 用户建的通道的门禁：目录、认领照平台的来，「此刻能不能接」看这条通道自己队里的号——
/// 同平台另一条通道里有号，不代表这一条有。
pub struct MemberGate {
    pub inner: Arc<dyn ChannelGate>,
    pub lane: Arc<RelayLane>,
}

impl ChannelGate for MemberGate {
    fn ready(&self) -> bool {
        self.lane.has_candidates()
    }

    fn owns(&self, cap: Capability, base_model: &str) -> bool {
        self.inner.owns(cap, base_model)
    }

    fn models(&self, cap: Capability) -> Vec<String> {
        self.inner.models(cap)
    }

    fn media_ready(&self) -> bool {
        self.inner.media_ready() && self.lane.has_candidates()
    }

    fn unavailable_reason(&self) -> Option<&'static str> {
        self.inner.unavailable_reason()
    }

    fn claims_bare(&self, base_model: &str) -> bool {
        self.inner.claims_bare(base_model)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_catalog_puts_astra_first_when_the_account_has_it() {
        let live = vec!["gpt-5.4".into(), "gpt-6-astra".into(), "gpt-5.5".into()];
        assert_eq!(
            merge_chatgpt_chat_models(&live)[0],
            crate::codex::protocol::PREFERRED_CHAT_MODEL
        );
    }

    #[test]
    fn empty_live_catalog_does_not_default_to_astra() {
        let models = merge_chatgpt_chat_models(&[]);
        assert_eq!(models[0], crate::codex::protocol::DEFAULT_CHAT_MODEL);
        assert!(!models
            .iter()
            .any(|m| m == crate::codex::protocol::PREFERRED_CHAT_MODEL));
    }
}
