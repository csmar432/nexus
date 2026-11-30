//! 登录、导入、刷额度、给网关发 access token。

use crate::callback::CallbackServer;
use crate::model::{
    ClaudeAccount, ClaudeAuthMode, ClaudeStatus, ClientProbe, ImportReport, LoginStart, LoginState,
};
use crate::oauth::{self, TokenSet};
use crate::protocol::{self, ImportPiece, OAuthCode};
use crate::repo::{ClaudeAccounts, SavedOauth, SavedToken};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use nexus_core::{AppError, ClaudeAccountId, Result, Secret};
use nexus_store::{Db, SecretStore};
use rand::Rng;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

struct Pending {
    state: String,
    verifier: String,
    expires_at: i64,
    note: Option<String>,
    cancelled: Arc<AtomicBool>,
    cancel_notify: Arc<tokio::sync::Notify>,
    server: Option<CallbackServer>,
    /// 授权码只能换一次。自动回调和手贴可能同时走到这里。
    used: Arc<AtomicBool>,
}

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(600);

pub struct ClaudeService {
    accounts: ClaudeAccounts,
    pending: Mutex<HashMap<String, Pending>>,
    latest_login: Mutex<Option<String>>,
    refresh_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl ClaudeService {
    pub fn new(db: Arc<Db>, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            accounts: ClaudeAccounts::new(db, secrets),
            pending: Mutex::new(HashMap::new()),
            latest_login: Mutex::new(None),
            refresh_locks: Mutex::new(HashMap::new()),
        }
    }

    /// 同步网关配置的出站代理（同时作用于推理与 OAuth 换票 / 资料 / 角色 / 额度请求）。
    pub fn set_proxy(&self, proxy_url: Option<String>) {
        crate::transport::set_outbound_proxy(proxy_url);
    }

    fn refresh_lock(&self, id: &ClaudeAccountId) -> Arc<tokio::sync::Mutex<()>> {
        self.refresh_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(id.as_str().to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn list(&self) -> Result<Vec<ClaudeAccount>> {
        self.accounts.list()
    }

    pub async fn start_login(&self, note: Option<String>) -> Result<LoginStart> {
        let verifier = random_token(32);
        let state = random_token(24);
        let authorize_url = protocol::authorize_url(&state, &protocol::code_challenge(&verifier));

        // 清理已过期会话，并通知任何仍在监听 54545 端口的旧回调退出释放端口，
        // 同时保留未过期未使用的 PKCE verifier 以防用户手贴上一页的回调地址。
        let had_active_listener = {
            let now = unix_now();
            let mut map = self.pending.lock().expect("claude login");
            map.retain(|_, p| {
                if p.expires_at < now || p.used.load(Ordering::SeqCst) {
                    p.cancelled.store(true, Ordering::SeqCst);
                    p.cancel_notify.notify_waiters();
                    false
                } else {
                    true
                }
            });
            let mut released = false;
            for p in map.values_mut() {
                if !p.cancelled.swap(true, Ordering::SeqCst) || p.server.is_some() {
                    released = true;
                }
                p.server.take();
                p.cancel_notify.notify_waiters();
            }
            released
        };
        if had_active_listener {
            tokio::task::yield_now().await;
        }

        let server = match CallbackServer::bind().await {
            Ok(server) => Some(server),
            Err(_) if had_active_listener => {
                tokio::time::sleep(Duration::from_millis(25)).await;
                match CallbackServer::bind().await {
                    Ok(server) => Some(server),
                    Err(err) => {
                        tracing::info!(%err, "54545 端口绑不上，退回手贴回调地址");
                        None
                    }
                }
            }
            Err(err) => {
                tracing::info!(%err, "54545 端口绑不上，退回手贴回调地址");
                None
            }
        };
        let callback_listening = server.is_some();
        self.pending.lock().expect("claude login").insert(
            state.clone(),
            Pending {
                state: state.clone(),
                verifier,
                expires_at: unix_now() + 600,
                note,
                cancelled: Arc::new(AtomicBool::new(false)),
                cancel_notify: Arc::new(tokio::sync::Notify::new()),
                server,
                used: Arc::new(AtomicBool::new(false)),
            },
        );
        *self.latest_login.lock().expect("claude latest login") = Some(state.clone());
        Ok(LoginStart {
            login_id: state,
            authorize_url,
            callback_listening,
        })
    }

    pub fn cancel_login(&self) {
        let mut map = self.pending.lock().expect("claude login");
        for (_, p) in map.drain() {
            p.cancelled.store(true, Ordering::SeqCst);
            p.cancel_notify.notify_waiters();
        }
        *self.latest_login.lock().expect("claude latest login") = None;
    }

    /// 等浏览器跳回 `localhost:54545/callback`，换票并落库。
    pub async fn wait_login(
        &self,
        session_id: &str,
        on_state: &(dyn Fn(LoginState) + Sync),
    ) -> Result<ClaudeAccount> {
        let (server, cancelled, cancel_notify) = {
            let mut pending = self.pending.lock().expect("claude login");
            if pending.is_empty() {
                return Err(AppError::new(
                    nexus_core::ErrorCode::Cancelled,
                    "已取消这次授权。",
                ));
            }
            let Some(slot) = pending.get_mut(session_id) else {
                return Err(AppError::invalid("这次授权已过期或不存在，重新发起一次。"));
            };
            (
                slot.server.take(),
                slot.cancelled.clone(),
                slot.cancel_notify.clone(),
            )
        };
        let Some(server) = server else {
            return Err(AppError::invalid("这次授权没有在本机监听回调。")
                .with_hint("把浏览器地址栏的回调地址贴进来完成。"));
        };
        let sid = session_id.to_string();
        let started = std::time::Instant::now();
        on_state(LoginState::Waiting {
            session_id: sid.clone(),
            elapsed_secs: 0,
        });
        let progress = async {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                on_state(LoginState::Waiting {
                    session_id: sid.clone(),
                    elapsed_secs: started.elapsed().as_secs(),
                });
            }
        };
        let is_cancelled = || cancelled.load(Ordering::SeqCst);
        let cancel_wait = async {
            if !cancelled.load(Ordering::SeqCst) {
                cancel_notify.notified().await;
            }
        };
        let received = tokio::select! {
            r = server.wait(session_id, CALLBACK_TIMEOUT, &is_cancelled) => r,
            _ = cancel_wait => Err(AppError::new(
                nexus_core::ErrorCode::Cancelled,
                "已取消这次授权。",
            )),
            _ = progress => unreachable!("进度循环不会自己结束"),
        };
        let received = match received {
            Ok(r) => r,
            Err(err) => {
                if err.code == nexus_core::ErrorCode::Cancelled {
                    on_state(LoginState::Cancelled { session_id: sid });
                } else {
                    self.pending
                        .lock()
                        .expect("claude login")
                        .remove(session_id);
                    on_state(LoginState::Failed {
                        session_id: sid,
                        message: err.message.clone(),
                        hint: err.hint.clone(),
                    });
                }
                return Err(err);
            }
        };
        match self
            .finish_code(
                protocol::OAuthCode {
                    code: received.code,
                    state: received.state,
                },
                None,
            )
            .await
        {
            Ok(account) => {
                on_state(LoginState::Succeeded {
                    session_id: sid,
                    account: Box::new(account.clone()),
                    created: true,
                });
                Ok(account)
            }
            Err(err) => {
                on_state(LoginState::Failed {
                    session_id: sid,
                    message: err.message.clone(),
                    hint: err.hint.clone(),
                });
                Err(err)
            }
        }
    }

    pub async fn import_text(&self, text: &str, note: Option<&str>) -> Result<ImportReport> {
        let pieces = protocol::classify_import_many(text);
        if pieces.is_empty() {
            return Err(AppError::invalid("认不出这份 Claude 凭证。").with_hint(
                "贴授权页回调地址、~/.claude/.credentials.json（支持 JSON 数组 / sub2api 包），或 sk-ant- 开头的 setup-token / API Key。",
            ));
        }
        let mut accounts = Vec::new();
        let mut skipped = Vec::new();
        for piece in pieces {
            let res = match piece {
                ImportPiece::Code(code) => self.finish_code(code, note).await,
                ImportPiece::Credentials(creds) => {
                    let expires_at = creds.expires_at_ms.and_then(rfc3339_ms);
                    self.accounts.save_oauth(SavedOauth {
                        account_ref: creds
                            .account_uuid
                            .clone()
                            .unwrap_or_else(|| stable_ref("oauth", &creds.access_token)),
                        email: creds.email,
                        plan: creds.plan,
                        access_token: creds.access_token,
                        refresh_token: creds.refresh_token,
                        expires_at,
                        note: note.map(str::to_string),
                    })
                }
                ImportPiece::SetupToken(token) => self.accounts.save_static(SavedToken {
                    account_ref: stable_ref("setup", &token),
                    mode: ClaudeAuthMode::SetupToken,
                    token,
                    note: note.map(str::to_string),
                }),
                ImportPiece::ApiKey(token) => self.accounts.save_static(SavedToken {
                    account_ref: stable_ref("apikey", &token),
                    mode: ClaudeAuthMode::ApiKey,
                    token,
                    note: note.map(str::to_string),
                }),
            };
            match res {
                Ok(acct) => accounts.push(acct),
                Err(err) => skipped.push(err.message),
            }
        }
        if accounts.is_empty() {
            let detail = skipped.first().cloned().unwrap_or_default();
            return Err(AppError::invalid(format!("Claude 凭证导入失败：{detail}")));
        }
        Ok(ImportReport { accounts, skipped })
    }

    pub fn probe_local(&self) -> ClientProbe {
        let path = credentials_path();
        let present = path.as_ref().is_some_and(|p| p.is_file());
        ClientProbe {
            present,
            path: path
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "~/.claude/.credentials.json".into()),
            also: (!present && cfg!(target_os = "macos")).then(|| KEYCHAIN_LABEL.into()),
        }
    }

    pub async fn import_local(&self, note: Option<&str>) -> Result<ImportReport> {
        let file = read_credentials_file();
        let keychain = if file.as_deref().is_some_and(has_oauth) {
            None
        } else {
            tokio::task::spawn_blocking(read_keychain)
                .await
                .ok()
                .flatten()
        };
        let Some(text) = prefer_local_blob(file, keychain) else {
            return Err(AppError::invalid("这台电脑上没找到 Claude Code 的登录态。").with_hint(
                "先在这台电脑上用 claude 登录一次，或改用「粘贴」。凭证在 ~/.claude/.credentials.json，macOS 上也可能在钥匙串「Claude Code-credentials」。",
            ));
        };
        self.import_text(&text, note).await
    }

    pub async fn refresh_quota(&self, id: &ClaudeAccountId) -> Result<ClaudeAccount> {
        let account = self.accounts.get(id)?;
        if account.auth_mode == ClaudeAuthMode::ApiKey {
            let _ = self.accounts.set_error(
                id,
                account.status,
                "API Key 不走订阅额度。用量在 Anthropic Console。",
            );
            return self.accounts.get(id);
        }
        let token = self.access_token(id).await?;
        match oauth::usage(token.expose()).await {
            Ok(quota) => self.accounts.set_usage(id, &quota),
            Err(err) => {
                let _ = self.accounts.set_error(id, account.status, &err.message);
                Err(err)
            }
        }
    }

    pub fn set_enabled(&self, id: &ClaudeAccountId, enabled: bool) -> Result<ClaudeAccount> {
        self.accounts.set_enabled(id, enabled)
    }

    pub fn set_note(&self, id: &ClaudeAccountId, note: Option<&str>) -> Result<ClaudeAccount> {
        self.accounts.set_note(id, note)
    }

    pub fn remove(&self, id: &ClaudeAccountId) -> Result<()> {
        self.accounts.remove(id)?;
        self.refresh_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id.as_str());
        Ok(())
    }

    pub fn auth_mode_of_label(&self, label: &str) -> Option<ClaudeAuthMode> {
        self.route_of_label(label).map(|(mode, _)| mode)
    }

    /// 网关出站要知道这是哪一种票、账号锚点是谁（写进 `metadata.user_id`）。
    pub fn route_of_label(&self, label: &str) -> Option<(ClaudeAuthMode, String)> {
        self.accounts
            .by_label(label)
            .ok()
            .flatten()
            .map(|a| (a.auth_mode, a.account_ref))
    }

    /// 网关每次拿号都走这里。快过期的 OAuth 会先刷新，刷新失败把号标成需要重新授权。
    pub async fn access_token(&self, id: &ClaudeAccountId) -> Result<Secret> {
        let account = self.accounts.get(id)?;
        if account.status == ClaudeStatus::Dead || !account.enabled {
            return Err(AppError::unauthorized("这个 Claude 账号停用了。"));
        }
        if account.auth_mode == ClaudeAuthMode::ApiKey {
            return self
                .accounts
                .api_key(id)?
                .ok_or_else(|| AppError::unauthorized("这把 API Key 不在了。"));
        }
        let expires = self.expiry_of(id)?;
        let stale = ClaudeAccounts::expires_soon(expires.as_deref(), unix_now());
        if account.auth_mode == ClaudeAuthMode::Oauth
            && (stale || self.accounts.access(id)?.is_none())
        {
            self.refresh_oauth(id).await?;
        }
        self.accounts.access(id)?.ok_or_else(|| {
            AppError::unauthorized("没有可用的 Claude 登录态。").with_hint("重新授权一次。")
        })
    }

    async fn finish_code(&self, code: OAuthCode, note: Option<&str>) -> Result<ClaudeAccount> {
        let (verifier, state, saved_note, used, expired) = {
            let pending = self.pending.lock().expect("claude login");
            if pending.is_empty() {
                return Err(AppError::invalid("还没有开始授权。")
                    .with_hint("先点「打开授权页」，登录后再把回调地址贴回来。"));
            }
            let target = match code.state.as_deref() {
                Some(got) => pending.get(got).ok_or_else(|| {
                    AppError::invalid("授权回调的 state 对不上。")
                        .with_hint("重新打开授权页，不要混用已失效的链接。")
                })?,
                None => {
                    let latest = self
                        .latest_login
                        .lock()
                        .expect("claude latest login")
                        .clone();
                    latest
                        .as_deref()
                        .and_then(|k| pending.get(k))
                        .ok_or_else(|| {
                            AppError::invalid("还没有开始授权。")
                                .with_hint("先点「打开授权页」，登录后再把回调地址贴回来。")
                        })?
                }
            };
            (
                target.verifier.clone(),
                target.state.clone(),
                target.note.clone(),
                target.used.clone(),
                target.expires_at < unix_now(),
            )
        };
        if expired {
            self.pending.lock().expect("claude login").remove(&state);
            return Err(AppError::invalid("这次授权过期了。").with_hint("重新打开授权页。"));
        }
        if used.swap(true, Ordering::SeqCst) {
            return Err(AppError::invalid("这次授权已经用过了。"));
        }
        let tokens = oauth::exchange_code(&code.code, &verifier, &state).await?;
        self.pending.lock().expect("claude login").remove(&state);
        let note = note.map(str::to_string).or(saved_note);
        self.store_tokens(tokens, None, note.as_deref()).await
    }

    async fn refresh_oauth(&self, id: &ClaudeAccountId) -> Result<()> {
        let lock = self.refresh_lock(id);
        let guard = lock.lock().await;
        let _account = self.accounts.get(id)?;
        let expires = self.expiry_of(id)?;
        if !ClaudeAccounts::expires_soon(expires.as_deref(), unix_now())
            && self.accounts.access(id)?.is_some()
        {
            return Ok(());
        }
        let refresh = self.accounts.refresh_token(id)?.ok_or_else(|| {
            AppError::unauthorized("这个号没有 refresh token，续不上。").with_hint("重新授权一次。")
        })?;
        match oauth::refresh(refresh.expose()).await {
            Ok(tokens) => {
                let expires_at = rfc3339_in(tokens.expires_in);
                // 续期换到的新票先落库，随即释放该账号的刷新锁，绝不跨 profile / roles 网络查询持锁！
                self.accounts.store_access(
                    id,
                    &tokens.access_token,
                    tokens.refresh_token.as_deref(),
                    expires_at.as_deref(),
                )?;
                drop(guard);
                self.enrich_profile_after_refresh(id, tokens).await;
                Ok(())
            }
            // 换票端点说这把登录作废了：要用户重新授权，号先退出号池。
            Err(err) if err.code == nexus_core::ErrorCode::Unauthorized => {
                let _ = self
                    .accounts
                    .set_error(id, ClaudeStatus::NeedsLogin, &err.message);
                Err(err)
            }
            // 暂时续不上（网络、5xx、限流）：别把号标成要重新授权——那会把一个好号踢出号池，
            // 直到用户手动去点。提前 5 分钟换票，旧 token 多半还能用，先顶着。
            Err(err) => {
                let still_valid = !ClaudeAccounts::expires_soon(
                    expires.as_deref(),
                    unix_now() - REFRESH_GRACE_SECS,
                ) && self.accounts.access(id)?.is_some();
                if still_valid {
                    tracing::warn!(account = %id, %err, "Claude 续期暂时失败，先用还没过期的旧 token");
                    return Ok(());
                }
                Err(err)
            }
        }
    }

    async fn enrich_profile_after_refresh(&self, id: &ClaudeAccountId, tokens: TokenSet) {
        let profile = oauth::profile(&tokens.access_token).await.ok();
        if let Err(err) = oauth::roles(&tokens.access_token).await {
            tracing::warn!("读取 Claude CLI 角色失败：{err}");
        }
        let email = profile
            .as_ref()
            .and_then(protocol::email_from_profile)
            .or(tokens.email);
        let plan = profile.as_ref().and_then(protocol::plan_from_profile);
        let _ = self
            .accounts
            .touch_profile(id, email.as_deref(), plan.as_deref());
    }

    async fn store_tokens(
        &self,
        tokens: TokenSet,
        existing: Option<&ClaudeAccountId>,
        note: Option<&str>,
    ) -> Result<ClaudeAccount> {
        let expires_at = rfc3339_in(tokens.expires_in);
        // 续期换到的票先落库，再去查资料：refresh token 已经轮换，查资料卡住或进程退出，
        // 新票也不能跟着丢。
        if let Some(id) = existing {
            self.accounts.store_access(
                id,
                &tokens.access_token,
                tokens.refresh_token.as_deref(),
                expires_at.as_deref(),
            )?;
        }
        let profile = oauth::profile(&tokens.access_token).await.ok();
        // 官方客户端换票后马上查角色。查不到不影响这次登录。
        if let Err(err) = oauth::roles(&tokens.access_token).await {
            tracing::warn!("读取 Claude CLI 角色失败：{err}");
        }
        let email = profile
            .as_ref()
            .and_then(protocol::email_from_profile)
            .or(tokens.email);
        let plan = profile.as_ref().and_then(protocol::plan_from_profile);
        let uuid = profile
            .as_ref()
            .and_then(protocol::uuid_from_profile)
            .or(tokens.account_uuid);
        if let Some(id) = existing {
            self.accounts
                .touch_profile(id, email.as_deref(), plan.as_deref())?;
            return self.accounts.get(id);
        }
        let account_ref = uuid.unwrap_or_else(|| stable_ref("oauth", &tokens.access_token));
        self.accounts.save_oauth(SavedOauth {
            account_ref,
            email,
            plan,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at,
            note: note.map(str::to_string),
        })
    }

    fn expiry_of(&self, id: &ClaudeAccountId) -> Result<Option<String>> {
        self.accounts.access_expires_at(id)
    }
}

/// 续期暂时失败时，旧 token 离真正过期还剩至少一分钟才接着用。`expires_soon` 按提前
/// `REFRESH_AHEAD_SECS` 算，往回挪这么多秒就是「还剩 60 秒以上」。
const REFRESH_GRACE_SECS: i64 = protocol::REFRESH_AHEAD_SECS - 60;

fn random_token(n: usize) -> String {
    let mut raw = vec![0u8; n];
    rand::rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

fn stable_ref(kind: &str, token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    format!("{kind}:{}", hex_prefix(&digest, 8))
}

fn hex_prefix(bytes: &[u8], n: usize) -> String {
    bytes.iter().take(n).map(|b| format!("{b:02x}")).collect()
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn rfc3339_in(secs: i64) -> Option<String> {
    let dt = OffsetDateTime::from_unix_timestamp(unix_now() + secs).ok()?;
    dt.format(&Rfc3339).ok()
}

fn rfc3339_ms(ms: i64) -> Option<String> {
    let dt = OffsetDateTime::from_unix_timestamp(ms / 1000).ok()?;
    dt.format(&Rfc3339).ok()
}

fn credentials_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|h| !h.is_empty()))?;
    Some(
        PathBuf::from(home)
            .join(".claude")
            .join(".credentials.json"),
    )
}

const KEYCHAIN_LABEL: &str = "钥匙串 Claude Code-credentials";
#[cfg(target_os = "macos")]
const KEYCHAIN_SERVICE: &str = "Claude Code-credentials";

fn read_credentials_file() -> Option<String> {
    let path = credentials_path()?;
    std::fs::read_to_string(path).ok()
}

fn has_oauth(text: &str) -> bool {
    matches!(
        protocol::classify_import(text),
        Some(protocol::ImportPiece::Credentials(_))
    )
}

/// 文件里已经是一份 OAuth 就用文件，免得再去碰钥匙串。
/// 两边都有时用过期更晚的那份。都认不出就把原文交回去，让导入去说该贴什么。
fn prefer_local_blob(file: Option<String>, keychain: Option<String>) -> Option<String> {
    match (file, keychain) {
        (Some(file), Some(keychain)) if has_oauth(&file) && has_oauth(&keychain) => {
            let file_exp = oauth_expiry(&file);
            let key_exp = oauth_expiry(&keychain);
            if key_exp > file_exp {
                Some(keychain)
            } else {
                Some(file)
            }
        }
        (Some(file), _) if has_oauth(&file) => Some(file),
        (_, Some(keychain)) if has_oauth(&keychain) => Some(keychain),
        (Some(file), keychain) => Some(file).or(keychain),
        (None, keychain) => keychain,
    }
}

fn oauth_expiry(text: &str) -> i64 {
    match protocol::classify_import(text) {
        Some(protocol::ImportPiece::Credentials(creds)) => creds.expires_at_ms.unwrap_or(0),
        _ => 0,
    }
}

/// macOS 上 Claude Code 把 OAuth 放在登录钥匙串，服务名 `Claude Code-credentials`。
/// 只在用户点「从本机导入」时读。文件里已经有 token 就不会走到这里。
fn read_keychain() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let user = std::env::var("USER").ok();
        if let Some(user) = user.as_deref() {
            if let Some(text) = security_password(&["-a", user]) {
                return Some(text);
            }
        }
        security_password(&[])
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(target_os = "macos")]
fn security_password(extra: &[&str]) -> Option<String> {
    let mut args = vec!["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"];
    args.extend_from_slice(extra);
    let out = std::process::Command::new("/usr/bin/security")
        .args(&args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8(out.stdout).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

#[cfg(test)]
mod local_import_tests {
    use super::*;

    fn blob(token: &str, expires: i64) -> String {
        format!(
            r#"{{"claudeAiOauth":{{"accessToken":"{token}","refreshToken":"rt","expiresAt":{expires}}}}}"#
        )
    }

    #[test]
    fn a_usable_file_wins_over_an_older_keychain_entry() {
        let file = blob("file-token", 200);
        let keychain = blob("key-token", 100);
        let chosen = prefer_local_blob(Some(file.clone()), Some(keychain)).unwrap();
        assert!(chosen.contains("file-token"));
    }

    #[test]
    fn a_newer_keychain_entry_wins_when_both_are_oauth() {
        let file = blob("file-token", 100);
        let keychain = blob("key-token", 900);
        let chosen = prefer_local_blob(Some(file), Some(keychain)).unwrap();
        assert!(chosen.contains("key-token"));
    }

    #[test]
    fn keychain_fills_in_when_the_file_has_no_token() {
        let chosen = prefer_local_blob(Some("{}".into()), Some(blob("key-token", 1))).unwrap();
        assert!(chosen.contains("key-token"));
    }

    #[test]
    fn route_of_label_matches_case_insensitively_and_per_account_locks_are_isolated() {
        let svc = ClaudeService::new(
            Arc::new(Db::open_in_memory().unwrap()),
            Arc::new(nexus_store::MemorySecrets::new()),
        );
        let acct = svc
            .accounts
            .save_oauth(SavedOauth {
                account_ref: "ABCDEF123456".into(),
                email: Some("Alice.Upper@Example.COM".into()),
                plan: Some("max".into()),
                access_token: "at_1".into(),
                refresh_token: Some("rt_1".into()),
                expires_at: rfc3339_in(3600),
                note: None,
            })
            .unwrap();
        assert_eq!(acct.label, "Alice.Upper@Example.COM");
        // RelayLane 把标签转小写后仍然能找回原账号路由。
        let (mode, account_ref) = svc
            .route_of_label("alice.upper@example.com")
            .expect("case-insensitive label match");
        assert_eq!(mode, ClaudeAuthMode::Oauth);
        assert_eq!(account_ref, "ABCDEF123456");

        let api = svc
            .accounts
            .save_static(SavedToken {
                account_ref: "apikey:DEADBEEF1234".into(),
                mode: ClaudeAuthMode::ApiKey,
                token: "sk-ant-api03-test".into(),
                note: None,
            })
            .unwrap();
        assert_eq!(
            svc.auth_mode_of_label(&api.label.to_ascii_lowercase()),
            Some(ClaudeAuthMode::ApiKey)
        );

        // 两个不同账号各自拥有独立的单飞锁，互不阻塞。
        let lock_a = svc.refresh_lock(&acct.id);
        let lock_b = svc.refresh_lock(&api.id);
        assert!(!Arc::ptr_eq(&lock_a, &lock_b));
        assert!(Arc::ptr_eq(&lock_a, &svc.refresh_lock(&acct.id)));
    }
}
