//! 零二进制补丁的 Cursor 原生协议接管（`--test-backend-url` 模式）。
//!
//! 原理：
//! - 不碰 `Cursor.app` 里的任何 JS bundle，因此 Cursor 无论怎么升级都不会失配，也不需要 macOS App 管理权限；
//! - 启动 Cursor 时传入官方原生支持的 `--test-backend-url=http://localhost:<port>`；
//! - 启动前自动检查并纠正三项前提：
//!   1. 确保 `User/settings.json` 里没有开启 `cursor.general.disableHttp2` / `cursor.general.useHttp1`；
//!   2. 在 `state.vscdb` 的 `cursorai/serverConfig` 缓存里预先钉入 `HTTP2_CONFIG_FORCE_BIDI_ENABLED` 与本地 `agentUrlConfig`；
//!   3. 在 `~/.cursor/extensions` 下同步一个极简守护扩展 `nexus.nexus-remote-route`，
//!      让 Remote-SSH / WSL / DevContainer 远程窗口自动把 `cursorAgentHost.remoteInferenceRoute` 设为 `"always"`，
//!      无需在远程主机打任何补丁即可把远程对话流引回本机网关。

use crate::app::{CursorControl, SystemCursor};
use crate::locate::CursorPaths;
use crate::state_db::StateDb;
use nexus_core::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const SERVER_CONFIG_DB_KEY: &str = "cursorai/serverConfig";
const REMOTE_EXT_FOLDER: &str = "nexus.nexus-remote-route-1.0.0";

/// 当前本机正在运行的 Cursor 处于哪种接管状态。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirectTakeoverStatus {
    /// Cursor 此刻是否在运行。
    pub cursor_running: bool,
    /// 若正在运行且带了 `--test-backend-url=...`，这里返回它实际指向的 URL。
    pub active_backend_url: Option<String>,
    /// 是否正指向给定的期望网关地址（如 `http://localhost:8787`）。
    pub attached_to_gateway: bool,
    /// `User/settings.json` 里是否把 HTTP/2 关掉了（关掉会导致双向流降级失败）。
    pub http2_disabled_in_settings: bool,
    /// Remote-SSH 守护扩展是否已就位。
    pub remote_extension_installed: bool,
}

/// 检测本机正在运行的 Cursor 进程命令行里是否带了 `--test-backend-url=...`。
pub fn detect_running_backend_url() -> Option<String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let out = Command::new("ps")
            .args(["-axo", "command="])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let trimmed = line.trim();
            if !(trimmed.contains("Cursor.app/Contents/MacOS/Cursor")
                || trimmed.ends_with("/cursor")
                || trimmed.contains("/cursor "))
            {
                continue;
            }
            if trimmed.contains("--type=") {
                continue;
            }
            if let Some(rest) = trimmed.split("--test-backend-url=").nth(1) {
                let url = rest.split_whitespace().next().unwrap_or("").trim();
                if !url.is_empty() {
                    return Some(url.to_string());
                }
            }
        }
        None
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_Process -Filter \"Name='Cursor.exe'\" | Select-Object -ExpandProperty CommandLine",
            ])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            if line.contains("--type=") {
                continue;
            }
            if let Some(rest) = line.split("--test-backend-url=").nth(1) {
                let url = rest
                    .trim_start_matches('"')
                    .split(['"', ' '])
                    .next()
                    .unwrap_or("")
                    .trim();
                if !url.is_empty() {
                    return Some(url.to_string());
                }
            }
        }
        None
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        None
    }
}

pub fn inspect_direct_takeover(paths: &CursorPaths, gateway_port: u16) -> DirectTakeoverStatus {
    let ctrl = SystemCursor::new(paths.app.clone());
    let cursor_running = ctrl.is_running().unwrap_or(false);
    let active_backend_url = if cursor_running {
        detect_running_backend_url()
    } else {
        None
    };
    let expected_localhost = format!("http://localhost:{gateway_port}");
    let expected_v4 = format!("http://127.0.0.1:{gateway_port}");
    let attached_to_gateway = active_backend_url.as_deref().is_some_and(|u| {
        let clean = u.trim_end_matches('/');
        clean.eq_ignore_ascii_case(&expected_localhost) || clean.eq_ignore_ascii_case(&expected_v4)
    });
    let settings_path = paths.user_dir.join("User/settings.json");
    let http2_disabled_in_settings = check_http2_disabled(&settings_path);
    let remote_extension_installed = extensions_root()
        .map(|r| r.join(REMOTE_EXT_FOLDER).join("extension.js").is_file())
        .unwrap_or(false);

    DirectTakeoverStatus {
        cursor_running,
        active_backend_url,
        attached_to_gateway,
        http2_disabled_in_settings,
        remote_extension_installed,
    }
}

/// 零补丁一键接管并启动（或重启）Cursor，使其原生流量指向 `http://localhost:<gateway_port>`。
pub fn launch_with_direct_takeover(
    paths: &CursorPaths,
    gateway_port: u16,
) -> Result<DirectTakeoverStatus> {
    let backend_url = format!("http://localhost:{gateway_port}");
    let ctrl = SystemCursor::new(paths.app.clone());

    // 1. 修正 User/settings.json 中的 disableHttp2 / useHttp1（保留原有键和格式）
    let settings_path = paths.user_dir.join("User/settings.json");
    let _ = ensure_http2_enabled_in_settings(&settings_path);

    // 2. 安装 Remote-SSH 路由守护扩展（让远程窗口对话自动回本机）
    let _ = install_remote_route_extension();

    // 3. 若 Cursor 正在跑且没指向当前网关端口，优雅退出它以便用新参数拉起
    let current_url = detect_running_backend_url();
    let already_attached = current_url
        .as_deref()
        .is_some_and(|u| u.trim_end_matches('/').eq_ignore_ascii_case(&backend_url));

    if !already_attached && ctrl.is_running()? {
        ctrl.quit(Duration::from_secs(10))?;
    }

    // 4. 在 Cursor 退出状态下顺手钉住 state.vscdb 里的 serverConfig 缓存与占位登录态（若完全未登录）
    if !already_attached {
        let db = StateDb::new(&paths.state_db);
        if db.exists() {
            let _ = pin_server_config_in_db(&db, &backend_url);
            let _ = ensure_placeholder_login_if_logged_out(&db);
        }
        spawn_cursor_with_backend_url(paths.app.as_deref(), &backend_url)?;
        // 给进程一点时间出现在进程表里，使紧接着的状态查询准确反映「已接管」。
        for _ in 0..15 {
            if detect_running_backend_url().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    Ok(inspect_direct_takeover(paths, gateway_port))
}

/// 断开零补丁接管：卸载守护扩展，若当前 Cursor 是以 `--test-backend-url` 跑着的则重启回官方直连。
pub fn detach_direct_takeover(
    paths: &CursorPaths,
    gateway_port: u16,
    relaunch: bool,
) -> Result<DirectTakeoverStatus> {
    let _ = uninstall_remote_route_extension();
    let st = inspect_direct_takeover(paths, gateway_port);
    if st.attached_to_gateway {
        let ctrl = SystemCursor::new(paths.app.clone());
        ctrl.quit(Duration::from_secs(10))?;
        if relaunch {
            ctrl.launch()?;
        }
    }
    Ok(inspect_direct_takeover(paths, gateway_port))
}

fn spawn_cursor_with_backend_url(app_dir: Option<&Path>, backend_url: &str) -> Result<()> {
    let arg = format!("--test-backend-url={backend_url}");
    if cfg!(target_os = "macos") {
        let app_bundle = app_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("/Applications/Cursor.app"));
        // 用 `open -n -a Cursor.app --args --test-backend-url=...` 或直接调可执行文件；
        // Cursor 已退出时 `open -a <bundle> --args ...` 会交由 LaunchServices 正常拉起单实例并传递命令行参数。
        let status = Command::new("open")
            .arg("-a")
            .arg(&app_bundle)
            .arg("--args")
            .arg(&arg)
            .status()
            .map_err(|e| {
                AppError::new(ErrorCode::CursorControl, format!("启动 Cursor 失败：{e}"))
            })?;
        if !status.success() {
            return Err(AppError::new(
                ErrorCode::CursorControl,
                format!("启动 Cursor 返回非零状态：{status}"),
            ));
        }
        Ok(())
    } else if cfg!(target_os = "windows") {
        let exe = app_dir
            .map(|d| d.join("Cursor.exe"))
            .unwrap_or_else(|| PathBuf::from("Cursor.exe"));
        let mut cmd = Command::new(exe);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.arg(&arg).spawn().map_err(|e| {
            AppError::new(
                ErrorCode::CursorControl,
                format!("启动 Cursor.exe 失败：{e}"),
            )
        })?;
        Ok(())
    } else {
        let bin = app_dir
            .map(|d| d.join("cursor"))
            .unwrap_or_else(|| PathBuf::from("cursor"));
        Command::new(bin).arg(&arg).spawn().map_err(|e| {
            AppError::new(ErrorCode::CursorControl, format!("启动 cursor 失败：{e}"))
        })?;
        Ok(())
    }
}

fn check_http2_disabled(settings_path: &Path) -> bool {
    let Ok(raw) = std::fs::read_to_string(settings_path) else {
        return false;
    };
    let stripped = strip_jsonc_comments(&raw);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&stripped) {
        return v
            .get("cursor.general.disableHttp2")
            .and_then(|b| b.as_bool())
            == Some(true)
            || v.get("cursor.general.useHttp1").and_then(|b| b.as_bool()) == Some(true);
    }
    raw.contains("\"cursor.general.disableHttp2\": true")
        || raw.contains("\"cursor.general.useHttp1\": true")
}

/// 若 `settings.json` 中显式把 `disableHttp2` 或 `useHttp1` 设成了 `true`，定点改成 `false`（不动注释和其它行）。
pub fn ensure_http2_enabled_in_settings(settings_path: &Path) -> Result<bool> {
    let Ok(raw) = std::fs::read_to_string(settings_path) else {
        return Ok(false);
    };
    let mut updated = raw.clone();
    for key in ["cursor.general.disableHttp2", "cursor.general.useHttp1"] {
        for pat in [format!("\"{key}\": true"), format!("\"{key}\":true")] {
            if updated.contains(&pat) {
                updated = updated.replace(&pat, &format!("\"{key}\": false"));
            }
        }
    }
    if updated != raw {
        std::fs::write(settings_path, updated)?;
        return Ok(true);
    }
    Ok(false)
}

fn strip_jsonc_comments(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let bytes = src.as_bytes();
    let mut i = 0;
    let mut in_str = false;
    while i < bytes.len() {
        if in_str {
            out.push(bytes[i] as char);
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                i += 1;
                out.push(bytes[i] as char);
            } else if bytes[i] == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if bytes[i] == b'"' {
            in_str = true;
            out.push('"');
            i += 1;
        } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            out.push(bytes[i] as char);
            i += 1;
        }
    }
    out
}

/// 在 `state.vscdb` 的 `cursorai/serverConfig` JSON 缓存里预先写入 `HTTP2_CONFIG_FORCE_BIDI_ENABLED` 与本地 URL。
fn pin_server_config_in_db(db: &StateDb, backend_url: &str) -> Result<()> {
    let conn = rusqlite::Connection::open(db.path())
        .map_err(|e| AppError::new(ErrorCode::Database, format!("打开状态库失败：{e}")))?;
    let _ = conn.busy_timeout(Duration::from_secs(2));
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = ?1",
            [SERVER_CONFIG_DB_KEY],
            |r| r.get(0),
        )
        .ok();
    let mut obj = existing
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));

    if let Some(map) = obj.as_object_mut() {
        map.insert(
            "http2Config".to_string(),
            serde_json::Value::String("HTTP2_CONFIG_FORCE_BIDI_ENABLED".to_string()),
        );
        map.insert(
            "agentUrlConfig".to_string(),
            serde_json::json!({
                "agentUrl": backend_url,
                "agentnUrl": backend_url,
                "localLoopInferenceUrl": backend_url,
            }),
        );
    }
    let serialized = serde_json::to_string(&obj)
        .map_err(|e| AppError::new(ErrorCode::Database, e.to_string()))?;
    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
        rusqlite::params![SERVER_CONFIG_DB_KEY, serialized],
    )
    .map_err(|e| AppError::new(ErrorCode::Database, e.to_string()))?;
    Ok(())
}

/// 当借用方电脑上的 Cursor 从未登录过任何账号时，UI 会卡在「Sign in to use Agent」遮罩；
/// 写入一枚本地合成的未过期会话形状占位，仅用于解锁本地 Composer 面板，实际出站凭证全由本机网关或远端出借方替换。
/// （若用户已经登着自己的免费号则完全不碰它的登录态！）
fn ensure_placeholder_login_if_logged_out(db: &StateDb) -> Result<bool> {
    let auth = db.read_auth()?;
    if auth.access_token().is_some() {
        return Ok(false);
    }
    // 合成一枚格式合法但签名仅占位的本地 JWT（exp 设为 2099 年），解锁客户端本地状态机。
    let header_b64 = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
    let payload_b64 =
        "eyJzdWIiOiJhdXRoa2l0fHVzZXJfbmV4dXNfcmVsYXkiLCJ0eXBlIjoic2Vzc2lvbiIsImV4cCI6NDEwMjQ0NDgwMH0";
    let placeholder_jwt = format!("{header_b64}.{payload_b64}.nexus_local_relay_placeholder");

    let mut bundle = crate::state_db::AuthBundle::new();
    bundle.insert("cursorAuth/accessToken", &placeholder_jwt);
    bundle.insert("cursorAuth/refreshToken", &placeholder_jwt);
    bundle.insert("cursorAuth/cachedEmail", "relay@nexus.local");
    bundle.insert("cursorAuth/cachedSignUpType", "Auth_0");
    bundle.insert("cursorAuth/stripeMembershipType", "pro");
    bundle.insert("cursorAuth/stripeSubscriptionStatus", "active");
    db.write_auth(&bundle, false)?;
    Ok(true)
}

fn extensions_root() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)?;
    Some(home.join(".cursor/extensions"))
}

const REMOTE_EXT_PACKAGE_JSON: &str = r#"{
  "name": "nexus-remote-route",
  "publisher": "nexus",
  "version": "1.0.0",
  "displayName": "Nexus Remote Route Guard",
  "description": "保持 Remote-SSH / 容器窗口里的 Cursor 对话经本机 Nexus 网关转发 (remoteInferenceRoute = always)。",
  "engines": { "vscode": "^1.80.0" },
  "activationEvents": ["*"],
  "extensionKind": ["ui"],
  "capabilities": {
    "untrustedWorkspaces": { "supported": true },
    "virtualWorkspaces": true
  },
  "main": "./extension.js",
  "private": true
}
"#;

const REMOTE_EXT_MAIN_JS: &str = r#"'use strict';
const vscode = require('vscode');

function activate() {
  if (!vscode.env.remoteName) {
    return;
  }
  const apply = async () => {
    try {
      const cfg = vscode.workspace.getConfiguration('cursorAgentHost');
      const inspect = cfg.inspect('remoteInferenceRoute');
      if (inspect && inspect.defaultValue !== undefined && inspect.globalRemoteValue !== 'always') {
        await cfg.update('remoteInferenceRoute', 'always', vscode.ConfigurationTarget.Global);
      }
      const httpCfg = vscode.workspace.getConfiguration('cursor.general');
      for (const k of ['disableHttp2', 'useHttp1']) {
        const hi = httpCfg.inspect(k);
        if (hi && hi.globalRemoteValue === true) {
          await httpCfg.update(k, false, vscode.ConfigurationTarget.Global);
        }
      }
    } catch (_) {}
  };
  setTimeout(() => void apply(), 1500);
}

function deactivate() {}
module.exports = { activate, deactivate };
"#;

pub fn install_remote_route_extension() -> Result<()> {
    let Some(root) = extensions_root() else {
        return Ok(());
    };
    let dir = root.join(REMOTE_EXT_FOLDER);
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("package.json"), REMOTE_EXT_PACKAGE_JSON)?;
    std::fs::write(dir.join("extension.js"), REMOTE_EXT_MAIN_JS)?;
    Ok(())
}

pub fn uninstall_remote_route_extension() -> Result<()> {
    let Some(root) = extensions_root() else {
        return Ok(());
    };
    let dir = root.join(REMOTE_EXT_FOLDER);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixes_http2_settings_without_destroying_jsonc_comments() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        std::fs::write(
            &p,
            "// 用户手写的注释保留\n{\n  \"editor.fontSize\": 14,\n  \"cursor.general.disableHttp2\": true\n}\n",
        )
        .unwrap();
        assert!(check_http2_disabled(&p));
        assert!(ensure_http2_enabled_in_settings(&p).unwrap());
        assert!(!check_http2_disabled(&p));
        let after = std::fs::read_to_string(&p).unwrap();
        assert!(after.contains("// 用户手写的注释保留"));
        assert!(after.contains("\"cursor.general.disableHttp2\": false"));
    }

    #[test]
    fn pins_server_config_and_installs_placeholder_only_when_logged_out() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("state.vscdb");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
        )
        .unwrap();
        drop(conn);

        let db = StateDb::new(&db_path);
        pin_server_config_in_db(&db, "http://localhost:8787").unwrap();
        assert!(ensure_placeholder_login_if_logged_out(&db).unwrap());
        assert_eq!(
            db.read_auth().unwrap().email().as_deref(),
            Some("relay@nexus.local")
        );
        // 已经有登录态时绝不覆盖
        assert!(!ensure_placeholder_login_if_logged_out(&db).unwrap());
    }
}
