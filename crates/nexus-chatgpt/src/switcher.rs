//! Codex CLI / Codex Desktop 本机切号器：
//!
//! - **切前自动刷新 Token**：先经 `ChatGptService` 单飞续期，保证写入 `~/.codex/auth.json` 的永远是新鲜有效凭证，并同步回写 Nexus 密库；
//! - **一号一固定机器码**：每个 ChatGPT 账号在 Nexus `settings` 中持久化绑定独立三元组 UUID：
//!   1. `<codex_home>/installation_id`（Codex CLI 安装 ID）
//!   2. `<codex_app_support>/.codex-tpp-local-executor-installation-id`（Codex Desktop 执行器 ID）
//!   3. `<codex_app_support>/.codex-tpp-local-executor-installation-id.profile`（Codex Desktop 执行器 Profile ID）
//! - **原始机器码与原凭证永久保护**：首次切号前把出厂原 `auth.json` 与原机器码永久快照留档，绝不覆盖，支持一键无损还原；
//! - **原子落盘 & 零破坏**：先备份、再以临时文件 + `sync_all` + `0o600` + `rename` 原子替换，绝不碰 `config.toml`、`sessions/`、`memories/` 或 SQLite 聊天记录。

use crate::service::ChatGptService;
use nexus_core::{AppError, ChatGptAccountId, Result};
use nexus_store::keys::ChatGptSecret;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use uuid::Uuid;

const SETTING_ORIGINAL_SNAPSHOT: &str = "codex_switch/original_snapshot";
const SETTING_DEVICE_PREFIX: &str = "codex_switch/device/";
const MAX_BACKUPS: usize = 20;

fn default_true() -> bool {
    true
}

/// 绑定到单个 ChatGPT 账号的固定机器码三元组。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexDeviceIds {
    pub installation_id: String,
    pub executor_installation_id: String,
    pub executor_profile_id: String,
    pub created_at: String,
}

impl CodexDeviceIds {
    pub fn generate() -> Self {
        let now = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_else(|_| "1970-01-01T00:00:00Z".into());
        Self {
            installation_id: Uuid::new_v4().to_string(),
            executor_installation_id: Uuid::new_v4().to_string(),
            executor_profile_id: Uuid::new_v4().to_string(),
            created_at: now,
        }
    }
}

/// 首次切号前永久保存的出厂原始快照。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OriginalSnapshot {
    installation_id: Option<String>,
    executor_installation_id: Option<String>,
    executor_profile_id: Option<String>,
    auth_backup_path: Option<String>,
    captured_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSwitchStatus {
    pub codex_home: String,
    pub active_account_ref: Option<String>,
    pub active_email: Option<String>,
    pub current_installation_id: Option<String>,
    pub has_original_backup: bool,
    pub backup_count: usize,
    pub codex_desktop_running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSwitchOptions {
    /// 强制刷新一次 OAuth Token（默认 false：剩余不足 24h 时自动刷新）。
    #[serde(default)]
    pub force_refresh: bool,
    /// 为当前账号重新生成并固定一套全新机器码（默认 false：复用本号已固定的机器码）。
    #[serde(default)]
    pub rotate_device_id: bool,
    /// 切号后清理 `~/.codex/models_cache.json`，防止 Plus / Pro 套餐模型缓存串用。
    #[serde(default = "default_true")]
    pub clear_models_cache: bool,
}

impl Default for CodexSwitchOptions {
    fn default() -> Self {
        Self {
            force_refresh: false,
            rotate_device_id: false,
            clear_models_cache: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSwitchOutcome {
    pub account_id: String,
    pub email: Option<String>,
    pub account_ref: String,
    pub refreshed_token: bool,
    pub device_ids: CodexDeviceIds,
    pub device_rotated: bool,
    pub backup_path: Option<String>,
    pub models_cache_cleared: bool,
    pub codex_desktop_running: bool,
    pub warning: Option<String>,
}

/// Codex 切号涉及的本机目录布局（支持单测注入临时目录）。
#[derive(Debug, Clone)]
pub struct CodexPaths {
    pub codex_home: PathBuf,
    pub app_support_dir: Option<PathBuf>,
    pub backup_root: PathBuf,
}

impl CodexPaths {
    pub fn detect(backup_root: PathBuf) -> Result<Self> {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .ok_or_else(|| AppError::invalid("找不到用户主目录（HOME / USERPROFILE）。"))?;

        let codex_home = std::env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".codex"));

        let app_support_dir = detect_codex_app_support(&home);

        Ok(Self {
            codex_home,
            app_support_dir,
            backup_root,
        })
    }

    fn auth_json(&self) -> PathBuf {
        self.codex_home.join("auth.json")
    }

    fn installation_id_file(&self) -> PathBuf {
        self.codex_home.join("installation_id")
    }

    fn models_cache_file(&self) -> PathBuf {
        self.codex_home.join("models_cache.json")
    }

    fn executor_id_file(&self) -> Option<PathBuf> {
        self.app_support_dir
            .as_ref()
            .map(|d| d.join(".codex-tpp-local-executor-installation-id"))
    }

    fn executor_profile_file(&self) -> Option<PathBuf> {
        self.app_support_dir
            .as_ref()
            .map(|d| d.join(".codex-tpp-local-executor-installation-id.profile"))
    }
}

fn detect_codex_app_support(home: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let dir = home.join("Library/Application Support/Codex");
        return dir.is_dir().then_some(dir);
    }
    #[cfg(target_os = "windows")]
    {
        let dir = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
            .join("Codex");
        return dir.is_dir().then_some(dir);
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let dir = home.join(".config/Codex");
        return dir.is_dir().then_some(dir);
    }
}

fn read_trimmed(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn atomic_write_secret(path: &Path, content: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.nexus.{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        std::process::id()
    );
    let tmp = path.with_file_name(tmp_name);
    {
        let mut f = fs::File::create(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
        }
        f.write_all(content)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

fn decode_jwt_email(token: &str) -> Option<String> {
    use base64::Engine;
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    v.get("email")
        .and_then(Value::as_str)
        .or_else(|| {
            v.pointer("/https:~1~1api.openai.com~1profile/email")
                .and_then(Value::as_str)
        })
        .map(str::to_string)
}

fn read_active_auth_meta(auth_path: &Path) -> (Option<String>, Option<String>) {
    let Ok(raw) = fs::read_to_string(auth_path) else {
        return (None, None);
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return (None, None);
    };
    let tokens = v.get("tokens").unwrap_or(&v);
    let account_ref = tokens
        .get("account_id")
        .and_then(Value::as_str)
        .map(str::to_string);
    let email = tokens
        .get("id_token")
        .and_then(Value::as_str)
        .and_then(decode_jwt_email)
        .or_else(|| {
            tokens
                .get("access_token")
                .and_then(Value::as_str)
                .and_then(decode_jwt_email)
        });
    (account_ref, email)
}

fn is_codex_desktop_running() -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/pgrep")
            .args(["-f", "Codex Framework\\.framework|Codex \\(Aperitif\\)"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq Codex.exe", "/NH"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains("Codex.exe"))
            .unwrap_or(false)
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        false
    }
}

fn device_setting_key(id: &ChatGptAccountId) -> String {
    format!("{SETTING_DEVICE_PREFIX}{}", id.as_str())
}

fn prune_old_backups(root: &Path) {
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() || p.file_name().and_then(|n| n.to_str()) == Some("original") {
                return None;
            }
            let m = e.metadata().ok()?.modified().ok()?;
            Some((m, p))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old) in dirs.into_iter().skip(MAX_BACKUPS) {
        let _ = fs::remove_dir_all(old);
    }
}

fn count_backups(root: &Path) -> usize {
    let Ok(rd) = fs::read_dir(root) else {
        return 0;
    };
    rd.flatten()
        .filter(|e| {
            let p = e.path();
            p.is_dir() && p.file_name().and_then(|n| n.to_str()) != Some("original")
        })
        .count()
}

fn snapshot_current_files(paths: &CodexPaths, target_dir: &Path) -> Result<Option<PathBuf>> {
    let auth = paths.auth_json();
    let inst = paths.installation_id_file();
    if !auth.exists() && !inst.exists() {
        return Ok(None);
    }
    fs::create_dir_all(target_dir)?;
    if auth.exists() {
        let bytes = fs::read(&auth)?;
        atomic_write_secret(&target_dir.join("auth.json"), &bytes)?;
    }
    if inst.exists() {
        let bytes = fs::read(&inst)?;
        atomic_write_secret(&target_dir.join("installation_id"), &bytes)?;
    }
    if let Some(exec) = paths.executor_id_file().filter(|p| p.exists()) {
        let bytes = fs::read(&exec)?;
        atomic_write_secret(&target_dir.join("executor_installation_id"), &bytes)?;
    }
    if let Some(prof) = paths.executor_profile_file().filter(|p| p.exists()) {
        let bytes = fs::read(&prof)?;
        atomic_write_secret(&target_dir.join("executor_profile_id"), &bytes)?;
    }
    Ok(Some(target_dir.to_path_buf()))
}

impl ChatGptService {
    /// 读取本机 Codex CLI / Desktop 当前激活账号与机器码状态。
    pub fn codex_switch_status(&self, paths: &CodexPaths) -> Result<CodexSwitchStatus> {
        let (active_account_ref, active_email) = read_active_auth_meta(&paths.auth_json());
        let current_installation_id = read_trimmed(&paths.installation_id_file());
        let has_original_backup = nexus_store::settings::get_or::<Option<OriginalSnapshot>>(
            &self.repo_db(),
            SETTING_ORIGINAL_SNAPSHOT,
            None,
        )
        .is_some();
        Ok(CodexSwitchStatus {
            codex_home: paths.codex_home.display().to_string(),
            active_account_ref,
            active_email,
            current_installation_id,
            has_original_backup,
            backup_count: count_backups(&paths.backup_root),
            codex_desktop_running: is_codex_desktop_running(),
        })
    }

    /// 查看某个账号当前绑定的固定机器码三元组（若尚未分配则返回 `None`）。
    pub fn codex_device_ids(&self, id: &ChatGptAccountId) -> Result<Option<CodexDeviceIds>> {
        Ok(nexus_store::settings::get_or::<Option<CodexDeviceIds>>(
            &self.repo_db(),
            &device_setting_key(id),
            None,
        ))
    }

    /// 确保首次切号前已留存原始出厂快照（永不覆盖）。
    fn ensure_original_snapshot(&self, paths: &CodexPaths) -> Result<()> {
        let db = self.repo_db();
        if nexus_store::settings::get_or::<Option<OriginalSnapshot>>(
            &db,
            SETTING_ORIGINAL_SNAPSHOT,
            None,
        )
        .is_some()
        {
            return Ok(());
        }
        let orig_dir = paths.backup_root.join("original");
        let saved = snapshot_current_files(paths, &orig_dir)?;
        let snap = OriginalSnapshot {
            installation_id: read_trimmed(&paths.installation_id_file()),
            executor_installation_id: paths.executor_id_file().and_then(|p| read_trimmed(&p)),
            executor_profile_id: paths.executor_profile_file().and_then(|p| read_trimmed(&p)),
            auth_backup_path: saved
                .map(|d| d.join("auth.json"))
                .filter(|p| p.exists())
                .map(|p| p.display().to_string()),
            captured_at: OffsetDateTime::now_utc()
                .format(&Rfc3339)
                .unwrap_or_else(|_| "1970-01-01T00:00:00Z".into()),
        };
        nexus_store::settings::set(&db, SETTING_ORIGINAL_SNAPSHOT, &snap)?;
        Ok(())
    }

    /// 读取或为该账号分配一套永久固定的独立机器码。
    fn ensure_account_device_ids(
        &self,
        id: &ChatGptAccountId,
        rotate: bool,
    ) -> Result<(CodexDeviceIds, bool)> {
        let db = self.repo_db();
        let key = device_setting_key(id);
        if !rotate {
            if let Some(existing) =
                nexus_store::settings::get_or::<Option<CodexDeviceIds>>(&db, &key, None)
            {
                return Ok((existing, false));
            }
        }
        let fresh = CodexDeviceIds::generate();
        nexus_store::settings::set(&db, &key, &fresh)?;
        Ok((fresh, true))
    }

    /// 完备且谨慎地将本机 Codex CLI / Desktop 切换到指定 ChatGPT 账号。
    pub async fn switch_codex_account(
        &self,
        id: &ChatGptAccountId,
        paths: &CodexPaths,
        opts: CodexSwitchOptions,
    ) -> Result<CodexSwitchOutcome> {
        let account = self.get(id)?;
        let mut warning: Option<String> = None;

        // 1. 切前刷新 Token（确保写入 auth.json 的永远是新鲜有效凭证）
        let before_access = self
            .repo_secret(id, ChatGptSecret::Access)?
            .map(|s| s.expose().to_string());
        let access_secret = if opts.force_refresh {
            match self.force_refresh_token(id).await {
                Ok(t) => t,
                Err(err) => {
                    // 若网络暂时抖动但现有 access_token 仍有效，给出明确告警而非静默写过期票
                    match self.access_token(id).await {
                        Ok(fallback) => {
                            warning = Some(format!("强制刷新失败（{err}），已使用当前未过期 Token 完成切号"));
                            fallback
                        }
                        Err(_) => return Err(err),
                    }
                }
            }
        } else {
            self.access_token(id).await?
        };
        let refreshed_token = before_access.as_deref() != Some(access_secret.expose());

        let refresh_secret = self.repo_secret(id, ChatGptSecret::Refresh)?;
        let id_token_secret = self.repo_secret(id, ChatGptSecret::IdToken)?;

        // 2. 留存出厂原始快照 + 本次切号前滚动备份
        self.ensure_original_snapshot(paths)?;
        let (prev_ref, _) = read_active_auth_meta(&paths.auth_json());
        let ts = OffsetDateTime::now_utc().unix_timestamp();
        let tag = prev_ref
            .as_deref()
            .unwrap_or("empty")
            .chars()
            .take(12)
            .collect::<String>();
        let backup_dir = paths.backup_root.join(format!("{ts}-{tag}"));
        let backup_path = snapshot_current_files(paths, &backup_dir)?
            .map(|p| p.display().to_string());
        prune_old_backups(&paths.backup_root);

        // 3. 获取或分配该账号专属的固定机器码三元组
        let (device_ids, device_rotated) =
            self.ensure_account_device_ids(id, opts.rotate_device_id)?;

        // 4. 按官方 Codex CLI 精确结构原子写入 auth.json（chmod 0600）
        let now_rfc3339 = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_else(|_| "1970-01-01T00:00:00Z".into());
        let mut tokens_obj = serde_json::Map::new();
        if let Some(ref idt) = id_token_secret {
            tokens_obj.insert("id_token".into(), json!(idt.expose()));
        }
        tokens_obj.insert("access_token".into(), json!(access_secret.expose()));
        if let Some(ref rt) = refresh_secret {
            tokens_obj.insert("refresh_token".into(), json!(rt.expose()));
        }
        tokens_obj.insert("account_id".into(), json!(account.account_ref));

        let auth_payload = json!({
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": Value::Null,
            "tokens": Value::Object(tokens_obj),
            "last_refresh": now_rfc3339,
        });
        let auth_bytes = serde_json::to_vec_pretty(&auth_payload)?;
        atomic_write_secret(&paths.auth_json(), &auth_bytes)?;

        // 5. 原子写入该账号专属固定机器码（CLI + Codex Desktop 执行器）
        atomic_write_secret(
            &paths.installation_id_file(),
            device_ids.installation_id.as_bytes(),
        )?;
        if let Some(exec_file) = paths.executor_id_file() {
            atomic_write_secret(
                &exec_file,
                format!("{}\n", device_ids.executor_installation_id).as_bytes(),
            )?;
        }
        if let Some(prof_file) = paths.executor_profile_file() {
            atomic_write_secret(
                &prof_file,
                format!("{}\n", device_ids.executor_profile_id).as_bytes(),
            )?;
        }

        // 6. 清理过期套餐模型缓存（绝不动 config.toml / sessions / sqlite）
        let mut models_cache_cleared = false;
        if opts.clear_models_cache {
            let cache = paths.models_cache_file();
            if cache.exists() && fs::remove_file(&cache).is_ok() {
                models_cache_cleared = true;
            }
        }

        let codex_desktop_running = is_codex_desktop_running();
        if codex_desktop_running && warning.is_none() {
            warning = Some(
                "检测到 Codex 桌面端正在运行：Codex CLI 新会话已即时生效；若需桌面端立即切换，请重启一次 ChatGPT / Codex 桌面端。"
                    .into(),
            );
        }

        Ok(CodexSwitchOutcome {
            account_id: account.id.as_str().to_string(),
            email: account.email,
            account_ref: account.account_ref,
            refreshed_token,
            device_ids,
            device_rotated,
            backup_path,
            models_cache_cleared,
            codex_desktop_running,
            warning,
        })
    }

    /// 一键还原首次切号前的原始 `auth.json` 与原始机器码。
    pub fn restore_codex_original(&self, paths: &CodexPaths) -> Result<CodexSwitchStatus> {
        let db = self.repo_db();
        let snap = nexus_store::settings::get_or::<Option<OriginalSnapshot>>(
            &db,
            SETTING_ORIGINAL_SNAPSHOT,
            None,
        )
        .ok_or_else(|| AppError::invalid("尚未找到切号前的原始快照，无需还原。"))?;

        if let Some(ref auth_bak) = snap.auth_backup_path {
            let src = PathBuf::from(auth_bak);
            if src.exists() {
                let bytes = fs::read(&src)?;
                atomic_write_secret(&paths.auth_json(), &bytes)?;
            }
        }
        if let Some(ref inst) = snap.installation_id {
            atomic_write_secret(&paths.installation_id_file(), inst.as_bytes())?;
        }
        if let (Some(exec_file), Some(ref val)) =
            (paths.executor_id_file(), &snap.executor_installation_id)
        {
            atomic_write_secret(&exec_file, format!("{val}\n").as_bytes())?;
        }
        if let (Some(prof_file), Some(ref val)) =
            (paths.executor_profile_file(), &snap.executor_profile_id)
        {
            atomic_write_secret(&prof_file, format!("{val}\n").as_bytes())?;
        }
        let cache = paths.models_cache_file();
        if cache.exists() {
            let _ = fs::remove_file(&cache);
        }
        self.codex_switch_status(paths)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::TokenSet;
    use nexus_core::Secret;
    use nexus_store::{Db, MemorySecrets};
    use std::sync::Arc;
    use tempfile::tempdir;

    fn make_jwt(email: &str, account_id: &str, exp: i64) -> String {
        use base64::Engine;
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"alg":"RS256","typ":"JWT"}"#);
        let body = json!({
            "email": email,
            "exp": exp,
            "https://api.openai.com/auth": {
                "chatgpt_account_id": account_id,
                "chatgpt_plan_type": "pro",
                "chatgpt_user_id": "user-test-1"
            }
        });
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&body).unwrap());
        format!("{header}.{payload}.sig")
    }

    #[tokio::test]
    async fn switch_pins_unique_device_id_per_account_and_restores_original() {
        let tmp = tempdir().unwrap();
        let codex_home = tmp.path().join("codex");
        let app_support = tmp.path().join("app_support");
        let backup_root = tmp.path().join("backups");
        fs::create_dir_all(&codex_home).unwrap();
        fs::create_dir_all(&app_support).unwrap();

        // Seed factory original state
        fs::write(codex_home.join("installation_id"), "orig-cli-id").unwrap();
        fs::write(
            app_support.join(".codex-tpp-local-executor-installation-id"),
            "orig-exec-id\n",
        )
        .unwrap();
        fs::write(
            app_support.join(".codex-tpp-local-executor-installation-id.profile"),
            "orig-prof-id\n",
        )
        .unwrap();
        fs::write(
            codex_home.join("auth.json"),
            r#"{"auth_mode":"chatgpt","tokens":{"account_id":"orig-acct"}}"#,
        )
        .unwrap();
        fs::write(codex_home.join("models_cache.json"), r#"{"stale":true}"#).unwrap();

        let paths = CodexPaths {
            codex_home: codex_home.clone(),
            app_support_dir: Some(app_support.clone()),
            backup_root,
        };

        let db = Arc::new(Db::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecrets::new());
        let svc = ChatGptService::new(db, secrets);
        let far_exp = OffsetDateTime::now_utc().unix_timestamp() + 86400 * 10;
        let far_dt = OffsetDateTime::from_unix_timestamp(far_exp).unwrap();

        let a = svc
            .add_tokens(
                TokenSet {
                    access_token: Secret::new(make_jwt("a@example.com", "acct-a", far_exp)),
                    refresh_token: Some(Secret::new("rt-a")),
                    id_token: Some(Secret::new(make_jwt("a@example.com", "acct-a", far_exp))),
                    expires_at: far_dt,
                },
                None,
            )
            .unwrap()
            .account;
        let b = svc
            .add_tokens(
                TokenSet {
                    access_token: Secret::new(make_jwt("b@example.com", "acct-b", far_exp)),
                    refresh_token: Some(Secret::new("rt-b")),
                    id_token: Some(Secret::new(make_jwt("b@example.com", "acct-b", far_exp))),
                    expires_at: far_dt,
                },
                None,
            )
            .unwrap()
            .account;

        // 1. Switch to A -> pins A's unique device IDs & clears stale models_cache.json
        let out_a1 = svc
            .switch_codex_account(&a.id, &paths, CodexSwitchOptions::default())
            .await
            .unwrap();
        assert_eq!(out_a1.account_ref, "acct-a");
        assert!(out_a1.device_rotated);
        assert!(out_a1.models_cache_cleared);
        assert!(!codex_home.join("models_cache.json").exists());
        assert_ne!(out_a1.device_ids.installation_id, "orig-cli-id");

        // 2. Switch to B -> gets a DIFFERENT fixed device ID
        let out_b = svc
            .switch_codex_account(&b.id, &paths, CodexSwitchOptions::default())
            .await
            .unwrap();
        assert_eq!(out_b.account_ref, "acct-b");
        assert_ne!(
            out_b.device_ids.installation_id,
            out_a1.device_ids.installation_id
        );

        // 3. Switch back to A -> reuses A's EXACT fixed device ID
        let out_a2 = svc
            .switch_codex_account(&a.id, &paths, CodexSwitchOptions::default())
            .await
            .unwrap();
        assert!(!out_a2.device_rotated);
        assert_eq!(
            out_a2.device_ids.installation_id,
            out_a1.device_ids.installation_id
        );
        assert_eq!(
            read_trimmed(&codex_home.join("installation_id")).as_deref(),
            Some(out_a1.device_ids.installation_id.as_str())
        );

        // 4. Restore original -> brings back factory auth.json + original 3 IDs
        let restored = svc.restore_codex_original(&paths).unwrap();
        assert_eq!(restored.active_account_ref.as_deref(), Some("orig-acct"));
        assert_eq!(
            restored.current_installation_id.as_deref(),
            Some("orig-cli-id")
        );
        assert_eq!(
            read_trimmed(&app_support.join(".codex-tpp-local-executor-installation-id")).as_deref(),
            Some("orig-exec-id")
        );
    }
}
