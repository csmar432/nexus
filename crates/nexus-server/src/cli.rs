//! `nexusd` 命令行解析与执行器（守护进程 `serve` + 全套运维 CLI 子命令）。

use crate::admin;
use crate::connect_ops;
use crate::rpc;
use crate::state::{resolve_data_dir, ServerState};
use nexus_core::{AppError, Result};
use nexus_gateway::routes::ClientRoute;
use nexus_gateway::{normalize_bind_host, ChannelInput, SettingsPatch};
use nexus_mesh::HostChannel;
use serde_json::{json, Value};
use std::io::Read;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

pub const DEFAULT_ADMIN_BIND: &str = "127.0.0.1";
pub const DEFAULT_ADMIN_PORT: u16 = 8788;

const HELP: &str = "\
Nexus Server & CLI (nexusd) —— 统一双协议推理网关、去中心化 Mesh 节点与内嵌 Web 管理控制台

用法:
  nexusd [--data-dir <目录>] <命令> [参数...]

核心守护进程:
  serve                         启动常驻网关与 Web 管理控制台（systemd / Docker 入口）
    --bind <IP>                   网关监听地址（如 127.0.0.1 仅本机，0.0.0.0 对外服务；写库持久化）
    --port <端口>                 网关监听端口（默认沿用库内设置 8787）
    --proxy <URL>                 可选出站代理（http:// / socks5:// / socks5h://）
    --admin-bind <IP>             Web 管理控制台监听地址（默认 127.0.0.1，环境变量 NEXUS_ADMIN_BIND）
    --admin-port <端口>           Web 管理控制台端口（默认 8788，环境变量 NEXUS_ADMIN_PORT）
    --no-admin                    不启动 Web 管理端口，仅运行推理网关与 Mesh 节点

口令与状态:
  status [--json]               查看网关运行配置、通道、各平台账号数与 Mesh 状态
  admin-token [--rotate]        查看或轮换 Web 管理控制台登录口令（Admin Token）
  gateway-key [--rotate]        查看或轮换推理网关客户端调用口令（API Key）
  usage [--days N] [--json]     查询本地网关请求账本与 Token 消耗统计

账号与供应商管理:
  accounts list [--platform P] [--json]
                                列出全部或指定平台的账号与额度摘要
  accounts import <平台> [--file <路径> | --stdin | <凭证文本>] [--note <备注>] [--backend global|cn]
                                无浏览器导入订阅凭证（claude / chatgpt / kiro / grok / qoder / zcode / antigravity / gemini-web / cursor）
  accounts add-provider --name <名称> --base-url <地址> --api-key <Key> --models <m1,m2> [--format openai_chat|anthropic|openai_responses]
                                添加第三方 OpenAI / Anthropic 兼容 API 供应商
  accounts refresh <平台> [ID]  立即向上游刷新账号实时配额（不填 ID 则刷该平台全部可用号）
  accounts enable|disable|remove <平台> <ID>
                                启用、暂停或删除指定账号

通道与路由:
  channels list [--json]        列出所有网关通道与号池就绪状态
  channels create --platform <平台> [--id <前缀>] [--label <名称>] [--members <id1,id2|all>]
                                创建网关通道并挑入账号（members=all 自动挑入该平台全部可用账号）
  channels default <通道ID>     设置裸模型名的默认路由通道
  channels delete <通道ID>      删除指定通道

本机 CLI 客户端一键接入（远程开发机 / Agent 服务器场景）:
  connect list                  检查服务器本机 Claude Code / Codex / OpenCode / Grok / Pi / DSH 接入状态
  connect apply <工具> --model <通道/模型> [--opus M] [--haiku M] [--fable M] [--1m]
                                将服务器本机指定 CLI 工具配置指向网关客户端专属口
  connect revert <工具>         还原客户端原始配置文件

Nexus Mesh 共享网络:
  mesh status [--json]          查看本节点身份指纹、已配对节点与出借通道
  mesh pair <配对码> [--name N] 作为使用方配对远端出借节点（借用住宅宽带出口与通道）
  mesh share <on|off>           开启或关闭本节点对外出借
  mesh code                     生成一次性 16 位动态配对码（10 分钟有效）
  mesh allow <通道ID> [--concurrency N] [--models m1,m2|*] [--off]
                                配置允许出借的本地通道与并发上限
  mesh unpair <节点ID>          解除与指定节点的配对

Cursor 零补丁客户端接入:
  cursor status                 检查本机 Cursor 是否在运行及接管状态
  cursor connect [--url <地址>] [--jwt <凭证>] [--shim]
                                零补丁拉起并接管本机 Cursor 指向指定 Nexus 网关
  cursor detach                 断开零补丁接管，还原官方默认直连与登录态

系统常驻守护进程:
  service generate [--user <用户>]
                                生成 Linux systemd 或 macOS launchd 常驻服务配置
  service install [--user <用户>]
                                将 nexusd 安装为系统开机自启常驻服务

环境变量:
  NEXUS_DATA_DIR                数据目录（Linux 默认 ~/.local/share/nexus 或 /var/lib/nexus）
  NEXUS_ADMIN_TOKEN             预设 Web 管理控制台口令（至少 12 位）
  NEXUS_ADMIN_BIND              Web 管理端口绑定 IP（默认 127.0.0.1）
  NEXUS_ADMIN_PORT              Web 管理端口（默认 8788）
  NEXUS_GATEWAY_BIND            serve 启动时覆盖网关绑定 IP
  NEXUS_GATEWAY_PORT            serve 启动时覆盖网关监听端口
";

fn take_opt(args: &mut Vec<String>, flag: &str) -> Result<Option<String>> {
    if let Some(pos) = args.iter().position(|a| a == flag) {
        args.remove(pos);
        if pos >= args.len() {
            return Err(AppError::invalid(format!("参数 `{flag}` 缺少取值。")));
        }
        return Ok(Some(args.remove(pos)));
    }
    let prefix = format!("{flag}=");
    if let Some(pos) = args.iter().position(|a| a.starts_with(&prefix)) {
        let raw = args.remove(pos);
        return Ok(Some(raw[prefix.len()..].to_string()));
    }
    Ok(None)
}

fn take_flag(args: &mut Vec<String>, flag: &str) -> bool {
    if let Some(pos) = args.iter().position(|a| a == flag) {
        args.remove(pos);
        true
    } else {
        false
    }
}

fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub async fn run_from_env() -> Result<()> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || take_flag(&mut args, "-h") || take_flag(&mut args, "--help") {
        if args.is_empty() {
            print!("{HELP}");
            return Ok(());
        }
        // 子命令带 --help 也打印总览帮助
        print!("{HELP}");
        return Ok(());
    }
    if take_flag(&mut args, "-V") || take_flag(&mut args, "--version") {
        println!("nexusd {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }

    let data_dir_opt = take_opt(&mut args, "--data-dir")?.map(PathBuf::from);
    let data_dir = resolve_data_dir(data_dir_opt.as_deref());

    let cmd = if args.is_empty() {
        "serve".to_string()
    } else {
        args.remove(0)
    };

    if cmd == "help" {
        print!("{HELP}");
        return Ok(());
    }

    let state = if cmd == "serve" {
        ServerState::open(&data_dir)?
    } else {
        ServerState::open_cli(&data_dir)?
    };

    match cmd.as_str() {
        "serve" => cmd_serve(state, args).await,
        "status" => cmd_status(state, args).await,
        "admin-token" => cmd_admin_token(state, args),
        "gateway-key" => cmd_gateway_key(state, args),
        "usage" => cmd_usage(state, args),
        "accounts" => cmd_accounts(state, args).await,
        "channels" => cmd_channels(state, args).await,
        "connect" => cmd_connect(state, args).await,
        "mesh" => cmd_mesh(state, args).await,
        "subkeys" => cmd_subkeys(state, args).await,
        "gateway" => cmd_gateway(state, args).await,
        "cursor" => cmd_cursor(state, args).await,
        "service" => cmd_service(state, args).await,
        other => Err(AppError::invalid(format!(
            "未知子命令 `{other}`。运行 `nexusd --help` 查看支持的命令。"
        ))),
    }
}

async fn cmd_serve(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let gw_bind = take_opt(&mut args, "--bind")?.or_else(|| env_nonempty("NEXUS_GATEWAY_BIND"));
    let gw_port: Option<u16> =
        match take_opt(&mut args, "--port")?.or_else(|| env_nonempty("NEXUS_GATEWAY_PORT")) {
            Some(raw) => Some(
                raw.parse::<u16>()
                    .map_err(|_| AppError::invalid(format!("非法网关端口：{raw}")))?,
            ),
            None => None,
        };
    let gw_proxy = take_opt(&mut args, "--proxy")?.or_else(|| env_nonempty("NEXUS_PROXY_URL"));

    let no_admin = take_flag(&mut args, "--no-admin")
        || env_nonempty("NEXUS_NO_ADMIN")
            .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let admin_bind_raw = take_opt(&mut args, "--admin-bind")?
        .or_else(|| env_nonempty("NEXUS_ADMIN_BIND"))
        .unwrap_or_else(|| DEFAULT_ADMIN_BIND.to_string());
    let admin_bind_ip: std::net::IpAddr = normalize_bind_host(&admin_bind_raw)
        .map_err(AppError::invalid)?
        .parse()
        .map_err(|e| AppError::invalid(format!("管理监听地址无效：{e}")))?;
    let admin_port: u16 =
        match take_opt(&mut args, "--admin-port")?.or_else(|| env_nonempty("NEXUS_ADMIN_PORT")) {
            Some(raw) => raw
                .parse::<u16>()
                .map_err(|_| AppError::invalid(format!("非法管理端口：{raw}")))?,
            None => DEFAULT_ADMIN_PORT,
        };

    if !args.is_empty() {
        return Err(AppError::invalid(format!(
            "serve 不认识多余参数：{}",
            args.join(" ")
        )));
    }

    if gw_bind.is_some() || gw_port.is_some() || gw_proxy.is_some() {
        state.gateway.update_settings(SettingsPatch {
            bind_host: gw_bind,
            port: gw_port,
            proxy_url: gw_proxy,
            autostart: Some(true),
            ..SettingsPatch::default()
        })?;
    }

    let (admin_token, token_created) = state.ensure_admin_token()?;
    let gw_key = state.gateway.api_key()?;

    state.mesh.ensure_worker_started().await;
    let gw_status = state.gateway.start().await?;
    let gw_running = gw_status
        .running
        .as_ref()
        .map(|r| r.addr.as_str())
        .unwrap_or("未监听");

    let (admin_shutdown_tx, admin_shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let admin_bound = if !no_admin {
        let target = SocketAddr::new(admin_bind_ip, admin_port);
        let (bound, _handle) = admin::bind_and_serve(target, state.clone(), async move {
            let _ = admin_shutdown_rx.await;
        })
        .await
        .map_err(|e| {
            AppError::invalid(format!("无法绑定管理端口 {target}：{e}"))
                .with_hint("用 --admin-port 换一个端口，或用 --no-admin 关闭管理端口。")
        })?;
        Some(bound)
    } else {
        None
    };

    nexus_store::activity::info(
        &state.db,
        "app",
        None,
        format!(
            "nexusd 已启动（网关 {gw_running}{}）",
            admin_bound
                .map(|a| format!(" · 管理台 http://{a}"))
                .unwrap_or_default()
        ),
    );

    println!("Nexus Server v{} 已启动", env!("CARGO_PKG_VERSION"));
    println!("  数据目录   : {}", state.data_dir.display());
    println!("  推理网关   : http://{gw_running}  (OpenAI /v1/chat/completions · Anthropic /v1/messages · Responses /v1/responses)");
    println!(
        "  网关口令   : {}…  (运行 `nexusd gateway-key` 查看完整口令)",
        &gw_key[..gw_key.len().min(10)]
    );
    if let Some(bound) = admin_bound {
        println!("  管理控制台 : http://{bound}");
        if !bound.ip().is_loopback() {
            println!("  [安全提示] 管理端口正监听非回环地址 ({bound})，生产公网环境建议前置 HTTPS 反向代理或通过 SSH 端口转发访问。");
        }
        if token_created {
            println!("  初始管理口令 (首次启动生成，请妥善保存):");
            println!("    {admin_token}");
        } else {
            println!(
                "  管理口令   : {}…  (运行 `nexusd admin-token` 查看或 `--rotate` 轮换)",
                &admin_token[..admin_token.len().min(10)]
            );
        }
    } else {
        println!("  管理控制台 : 已禁用 (--no-admin)");
    }

    wait_for_shutdown_signal().await;
    println!("\n收到退出信号，正在优雅关闭…");
    let _ = admin_shutdown_tx.send(());
    let _ = state.gateway.stop().await;
    Ok(())
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                match &mut sigterm {
                    Some(s) => { let _ = s.recv().await; }
                    None => std::future::pending::<()>().await,
                }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn cmd_status(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let as_json = take_flag(&mut args, "--json");
    let gw = state.gateway.status()?;
    let mesh = state.mesh.get_status().await;
    let counts = json!({
        "claude": state.claude.list()?.len(),
        "chatgpt": state.chatgpt.list()?.len(),
        "kiro": state.kiro.list()?.len(),
        "grok": state.grok.list()?.len(),
        "qoder": state.qoder.list()?.len(),
        "zcode": state.zcode.list()?.len(),
        "antigravity": state.antigravity.list()?.len(),
        "geminiWeb": state.gemini_web.list()?.len(),
        "cursor": state.accounts.repo.list()?.len(),
        "provider": nexus_store::key_providers::list(&state.db)?.len(),
    });
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "version": env!("CARGO_PKG_VERSION"),
                "dataDir": state.data_dir.display().to_string(),
                "gateway": gw,
                "accounts": counts,
                "mesh": mesh,
            }))
            .unwrap()
        );
        return Ok(());
    }

    println!("Nexus Server v{}", env!("CARGO_PKG_VERSION"));
    println!("  数据目录 : {}", state.data_dir.display());
    println!(
        "  网关配置 : {}:{} · 默认通道 `{}`{}",
        gw.settings.bind_host,
        gw.settings.port,
        gw.settings.default_channel,
        gw.settings
            .proxy_url
            .as_deref()
            .map(|p| format!(" · 出站代理 {p}"))
            .unwrap_or_default()
    );
    println!("  已建通道 : {} 条", gw.channels.len());
    for ch in &gw.channels {
        println!(
            "    - {}/ ({}, 平台 {}, 成员 {} 个, 就绪: {})",
            ch.id,
            ch.label,
            ch.platform,
            ch.members.len(),
            if ch.ready { "是" } else { "否" }
        );
    }
    println!(
        "  账号库存 : claude={} chatgpt={} kiro={} grok={} qoder={} zcode={} antigravity={} gemini-web={} provider={}",
        counts["claude"],
        counts["chatgpt"],
        counts["kiro"],
        counts["grok"],
        counts["qoder"],
        counts["zcode"],
        counts["antigravity"],
        counts["geminiWeb"],
        counts["provider"]
    );
    println!(
        "  Mesh 节点: {} (指纹 {} · 已配对远端 {} 台 · 授权使用方 {} 台)",
        mesh.node_id,
        mesh.fingerprint,
        mesh.peers.iter().filter(|p| !p.is_self).count(),
        mesh.authorized_peers.len()
    );
    Ok(())
}

fn cmd_admin_token(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    if take_flag(&mut args, "--rotate") {
        let fresh = state.rotate_admin_token()?;
        println!("{fresh}");
    } else {
        let (tok, _) = state.ensure_admin_token()?;
        println!("{tok}");
    }
    Ok(())
}

fn cmd_gateway_key(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    if take_flag(&mut args, "--rotate") {
        let fresh = state.gateway.rotate_api_key()?;
        println!("{fresh}");
    } else {
        let key = state.gateway.api_key()?;
        println!("{key}");
    }
    Ok(())
}

fn cmd_usage(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let as_json = take_flag(&mut args, "--json");
    let days: u32 = take_opt(&mut args, "--days")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(7);
    let summary = state.gateway.usage(days, 0)?;
    if as_json {
        println!("{}", serde_json::to_string_pretty(&summary).unwrap());
        return Ok(());
    }
    println!(
        "网关用量统计（最近 {} 天）: 请求 {} 次（错误 {}）· 输入 {} tok · 输出 {} tok · 缓存读 {} tok",
        days,
        summary.window.calls,
        summary.window.errors,
        summary.window.input_tokens,
        summary.window.output_tokens,
        summary.window.cache_read_tokens
    );
    println!(
        "今日合计（UTC）         : 请求 {} 次（错误 {}）· 输入 {} tok · 输出 {} tok",
        summary.today.calls,
        summary.today.errors,
        summary.today.input_tokens,
        summary.today.output_tokens
    );
    if !summary.by_channel.is_empty() {
        println!("按通道:");
        for row in &summary.by_channel {
            println!(
                "  - {:<16} {} 次 (错 {}) · {} tok",
                row.name, row.calls, row.errors, row.tokens
            );
        }
    }
    if !summary.by_model.is_empty() {
        println!("按模型 (Top 10):");
        for row in summary.by_model.iter().take(10) {
            println!(
                "  - {:<28} {} 次 (错 {}) · {} tok",
                row.name, row.calls, row.errors, row.tokens
            );
        }
    }
    Ok(())
}

async fn cmd_accounts(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "list".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "list" => {
            let as_json = take_flag(&mut args, "--json");
            let platform = take_opt(&mut args, "--platform")?;
            let platforms: Vec<&str> = match platform.as_deref() {
                Some(p) => vec![p],
                None => vec![
                    "claude",
                    "chatgpt",
                    "kiro",
                    "grok",
                    "qoder",
                    "zcode",
                    "antigravity",
                    "gemini-web",
                    "cursor",
                    "provider",
                ],
            };
            let mut all = serde_json::Map::new();
            for p in &platforms {
                let cmd = match *p {
                    "claude" => "claude_list",
                    "chatgpt" => "chatgpt_list",
                    "kiro" => "kiro_list",
                    "grok" => "grok_list",
                    "qoder" => "qoder_list",
                    "zcode" => "zcode_list",
                    "antigravity" => "antigravity_list",
                    "gemini-web" => "gemini_web_list",
                    "cursor" => "accounts_list",
                    "provider" => "key_providers_list",
                    other => {
                        return Err(AppError::invalid(format!("不认识的平台 `{other}`。")));
                    }
                };
                let val = rpc::dispatch(state.clone(), cmd, json!({})).await?;
                all.insert((*p).to_string(), val);
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&Value::Object(all)).unwrap()
                );
                return Ok(());
            }
            let mut total = 0usize;
            for (plat, list_val) in &all {
                let Some(arr) = list_val.as_array() else {
                    continue;
                };
                if arr.is_empty() {
                    continue;
                }
                total += arr.len();
                println!("[{plat}] ({} 个):", arr.len());
                for item in arr {
                    let id = item.get("id").and_then(Value::as_str).unwrap_or("-");
                    let label = item
                        .get("label")
                        .or_else(|| item.get("email"))
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(id);
                    let enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                    let status = item
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("active");
                    let quota = summarize_quota_value(item);
                    println!(
                        "  - {}  (id: {})  [{}{}] {}",
                        label,
                        id,
                        status,
                        if enabled { "" } else { " · 已暂停" },
                        quota
                    );
                }
            }
            if total == 0 {
                println!("暂无任何账号。使用 `nexusd accounts import <平台> ...` 或打开 Web 管理台添加。");
            }
            Ok(())
        }
        "import" => {
            if args.is_empty() {
                return Err(AppError::invalid(
                    "用法: nexusd accounts import <平台> [--file <路径> | --stdin | <凭证文本>] [--note <备注>]",
                ));
            }
            let platform = args.remove(0);
            let file = take_opt(&mut args, "--file")?;
            let from_stdin = take_flag(&mut args, "--stdin");
            let note = take_opt(&mut args, "--note")?;
            let backend = take_opt(&mut args, "--backend")?;
            let email = take_opt(&mut args, "--email")?;

            let text = if let Some(path) = file {
                std::fs::read_to_string(&path)
                    .map_err(|e| AppError::invalid(format!("读取凭证文件 {path} 失败：{e}")))?
            } else if from_stdin {
                let mut buf = String::new();
                std::io::stdin().read_to_string(&mut buf)?;
                buf
            } else {
                args.join(" ")
            };
            if text.trim().is_empty() {
                return Err(AppError::invalid(
                    "未提供凭证内容：可传 `--file <文件>`、`--stdin` 或直接贴入凭证字符串。",
                ));
            }

            let res = match platform.as_str() {
                "claude" => {
                    rpc::dispatch(
                        state,
                        "claude_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "chatgpt" => {
                    rpc::dispatch(
                        state,
                        "chatgpt_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "kiro" => {
                    rpc::dispatch(
                        state,
                        "kiro_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "grok" => {
                    rpc::dispatch(
                        state,
                        "grok_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "qoder" => {
                    rpc::dispatch(
                        state,
                        "qoder_import_text",
                        json!({ "text": text, "note": note, "backend": backend }),
                    )
                    .await?
                }
                "zcode" => {
                    rpc::dispatch(
                        state,
                        "zcode_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "antigravity" => {
                    rpc::dispatch(
                        state,
                        "antigravity_import_text",
                        json!({ "text": text, "note": note }),
                    )
                    .await?
                }
                "gemini-web" => {
                    rpc::dispatch(
                        state,
                        "gemini_web_import",
                        json!({ "cookie": text, "email": email, "note": note }),
                    )
                    .await?
                }
                "cursor" => {
                    rpc::dispatch(
                        state,
                        "accounts_import_dump",
                        json!({ "text": text, "tag": note }),
                    )
                    .await?
                }
                other => {
                    return Err(AppError::invalid(format!(
                        "不支持导入的平台 `{other}`（API 供应商请用 `nexusd accounts add-provider`）。"
                    )));
                }
            };
            println!("{}", serde_json::to_string_pretty(&res).unwrap());
            Ok(())
        }
        "add-provider" => {
            let id = take_opt(&mut args, "--id")?;
            let name = take_opt(&mut args, "--name")?
                .ok_or_else(|| AppError::invalid("缺少 `--name <供应商名称>`。"))?;
            let base_url = take_opt(&mut args, "--base-url")?
                .ok_or_else(|| AppError::invalid("缺少 `--base-url <请求地址>`。"))?;
            let api_key = take_opt(&mut args, "--api-key")?
                .ok_or_else(|| AppError::invalid("缺少 `--api-key <API Key>`。"))?;
            let models_raw = take_opt(&mut args, "--models")?
                .ok_or_else(|| AppError::invalid("缺少 `--models <m1,m2>`。"))?;
            let format_raw =
                take_opt(&mut args, "--format")?.unwrap_or_else(|| "openai_chat".into());
            let auth_raw = take_opt(&mut args, "--auth")?.unwrap_or_else(|| "auth_token".into());
            let website = take_opt(&mut args, "--website")?;

            let api_format = match format_raw.as_str() {
                "openai_chat" | "openai" => "openai_chat",
                "anthropic" => "anthropic",
                "openai_responses" | "responses" => "openai_responses",
                other => {
                    return Err(AppError::invalid(format!(
                        "未知 API 格式 `{other}`（支持 openai_chat | anthropic | openai_responses）。"
                    )));
                }
            };
            let auth_field = match auth_raw.as_str() {
                "auth_token" | "bearer" => "auth_token",
                "api_key" | "x-api-key" => "api_key",
                other => {
                    return Err(AppError::invalid(format!(
                        "未知认证头类型 `{other}`（支持 auth_token | api_key）。"
                    )));
                }
            };
            let models: Vec<String> = models_raw
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            let saved = rpc::dispatch(
                state,
                "key_providers_save",
                json!({
                    "input": {
                        "id": id,
                        "name": name,
                        "website": website,
                        "baseUrl": base_url,
                        "apiFormat": api_format,
                        "authField": auth_field,
                        "apiKey": api_key,
                        "models": models,
                    }
                }),
            )
            .await?;
            println!("{}", serde_json::to_string_pretty(&saved).unwrap());
            Ok(())
        }
        "refresh" => {
            let Some(platform) = args.first().cloned() else {
                return Err(AppError::invalid(
                    "用法: nexusd accounts refresh <平台> [账号ID]",
                ));
            };
            let target_id = args.get(1).cloned();
            let (list_cmd, refresh_cmd) = match platform.as_str() {
                "claude" => ("claude_list", "claude_refresh_quota"),
                "chatgpt" => ("chatgpt_list", "chatgpt_refresh_usage"),
                "kiro" => ("kiro_list", "kiro_refresh_usage"),
                "grok" => ("grok_list", "grok_refresh_quota"),
                "qoder" => ("qoder_list", "qoder_refresh_usage"),
                "antigravity" => ("antigravity_list", "antigravity_refresh_quota"),
                "cursor" => ("accounts_list", "accounts_refresh_usage"),
                other => {
                    return Err(AppError::invalid(format!(
                        "平台 `{other}` 不支持在线额度刷新。"
                    )));
                }
            };
            let ids: Vec<String> = if let Some(id) = target_id {
                vec![id]
            } else {
                let list = rpc::dispatch(state.clone(), list_cmd, json!({})).await?;
                list.as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                    .collect()
            };
            for id in ids {
                match rpc::dispatch(state.clone(), refresh_cmd, json!({ "id": id })).await {
                    Ok(res) => println!("✓ {id}: {}", summarize_quota_value(&res)),
                    Err(err) => println!("✗ {id}: {}", err.message),
                }
            }
            Ok(())
        }
        "enable" | "disable" | "remove" => {
            if args.len() < 2 {
                return Err(AppError::invalid(format!(
                    "用法: nexusd accounts {sub} <平台> <账号ID>"
                )));
            }
            let platform = &args[0];
            let id = &args[1];
            if sub == "remove" {
                let cmd = match platform.as_str() {
                    "claude" => "claude_remove",
                    "chatgpt" => "chatgpt_remove",
                    "kiro" => "kiro_remove",
                    "grok" => "grok_remove",
                    "qoder" => "qoder_remove",
                    "zcode" => "zcode_remove",
                    "antigravity" => "antigravity_remove",
                    "gemini-web" => "gemini_web_remove",
                    "cursor" => "accounts_remove",
                    "provider" => "key_providers_delete",
                    other => return Err(AppError::invalid(format!("未知平台 `{other}`"))),
                };
                rpc::dispatch(state, cmd, json!({ "id": id })).await?;
                println!("已删除 {platform} 账号 {id}");
            } else {
                let enabled = sub == "enable";
                let cmd = match platform.as_str() {
                    "claude" => "claude_set_enabled",
                    "chatgpt" => "chatgpt_set_enabled",
                    "kiro" => "kiro_set_enabled",
                    "grok" => "grok_set_enabled",
                    "qoder" => "qoder_set_enabled",
                    "zcode" => "zcode_set_enabled",
                    "antigravity" => "antigravity_set_enabled",
                    "gemini-web" => "gemini_web_set_enabled",
                    "provider" => "key_providers_set_enabled",
                    other => {
                        return Err(AppError::invalid(format!(
                            "平台 `{other}` 不支持启停切换。"
                        )));
                    }
                };
                rpc::dispatch(state, cmd, json!({ "id": id, "enabled": enabled })).await?;
                println!(
                    "已{} {platform} 账号 {id}",
                    if enabled { "启用" } else { "暂停" }
                );
            }
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 accounts 子命令 `{other}`。"
        ))),
    }
}

fn summarize_quota_value(v: &Value) -> String {
    if let Some(p) = v
        .pointer("/usage/creditUsagePercent")
        .or_else(|| v.pointer("/creditUsagePercent"))
        .and_then(Value::as_f64)
    {
        return format!("已用 {p:.0}%");
    }
    if let Some(p) = v
        .pointer("/usage/primary/usedPercent")
        .or_else(|| v.pointer("/primary/usedPercent"))
        .and_then(Value::as_f64)
    {
        return format!("5h 窗口已用 {p:.0}%");
    }
    if let Some(p) = v.pointer("/kiroUsage/percent").and_then(Value::as_f64) {
        return format!("已用 {p:.0}%");
    }
    if let Some(p) = v.pointer("/qoderUsage/percent").and_then(Value::as_f64) {
        return format!("已用 {p:.1}%");
    }
    if let Some(p) = v
        .pointer("/antigravityUsage/percentUsed")
        .and_then(Value::as_f64)
    {
        return format!("已用 {p:.0}%");
    }
    if let Some(p) = v
        .pointer("/usage/totalPercentUsed")
        .or_else(|| v.pointer("/totalPercentUsed"))
        .and_then(Value::as_f64)
    {
        return format!("总额度已用 {p:.0}%");
    }
    if let Some(models) = v.get("models").and_then(Value::as_array) {
        return format!("{} 个模型", models.len());
    }
    String::new()
}

async fn cmd_channels(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "list".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "list" => {
            let as_json = take_flag(&mut args, "--json");
            let st = state.gateway.status()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&st.channels).unwrap());
                return Ok(());
            }
            println!("默认通道: {}", st.settings.default_channel);
            if st.channels.is_empty() {
                println!("尚未创建任何通道。用 `nexusd channels create --platform <平台> --members all` 创建。");
                return Ok(());
            }
            for ch in &st.channels {
                println!(
                    "  - {}/ ({}) · 平台={} · 成员={} · 就绪={} · 模型={} 个",
                    ch.id,
                    ch.label,
                    ch.platform,
                    ch.members.len(),
                    ch.ready,
                    ch.chat_models.len()
                );
            }
            Ok(())
        }
        "create" => {
            let platform = take_opt(&mut args, "--platform")?
                .ok_or_else(|| AppError::invalid("缺少 `--platform <平台>`。"))?;
            let id = take_opt(&mut args, "--id")?;
            let label = take_opt(&mut args, "--label")?;
            let members_raw = take_opt(&mut args, "--members")?;
            let members: Vec<String> = match members_raw.as_deref() {
                Some("all") => state
                    .gateway
                    .channel_accounts(&platform)?
                    .into_iter()
                    .filter(|a| a.enabled)
                    .map(|a| a.id)
                    .collect(),
                Some(csv) => csv
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect(),
                None => Vec::new(),
            };
            let st = state.gateway.create_channel(ChannelInput {
                platform,
                id,
                label,
                members,
                multiplier_bps: 10_000,
            })?;
            if let Some(created) = st.channels.last() {
                println!(
                    "已创建通道 `{}/`（成员 {} 个，当前默认通道 `{}`）",
                    created.id,
                    created.members.len(),
                    st.settings.default_channel
                );
            }
            Ok(())
        }
        "default" => {
            let Some(id) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd channels default <通道ID>"));
            };
            let s = state.gateway.update_settings(SettingsPatch {
                default_channel: Some(id),
                ..SettingsPatch::default()
            })?;
            println!("默认通道已设为 `{}`", s.default_channel);
            Ok(())
        }
        "delete" => {
            let Some(id) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd channels delete <通道ID>"));
            };
            rpc::dispatch(state, "gateway_channel_delete", json!({ "id": id })).await?;
            println!("已删除通道 `{id}/`");
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 channels 子命令 `{other}`。"
        ))),
    }
}

async fn cmd_connect(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "list".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "list" => {
            let list = connect_ops::inspect_all(&state)?;
            for item in list {
                println!(
                    "  - {:<10} 状态={:?} 地址={} 模型={}",
                    item.tool,
                    item.points_to,
                    item.inspection.base_url.as_deref().unwrap_or("-"),
                    item.inspection.model.as_deref().unwrap_or("-")
                );
            }
            Ok(())
        }
        "apply" => {
            if args.is_empty() {
                return Err(AppError::invalid(
                    "用法: nexusd connect apply <claude|codex|opencode|grok|pi|dsh> --model <通道/模型>",
                ));
            }
            let tool = args.remove(0);
            let model = take_opt(&mut args, "--model")?
                .ok_or_else(|| AppError::invalid("缺少 `--model <通道/模型>`。"))?;
            let opus = take_opt(&mut args, "--opus")?;
            let haiku = take_opt(&mut args, "--haiku")?;
            let fable = take_opt(&mut args, "--fable")?;
            let context1m = take_flag(&mut args, "--1m");
            let route = ClientRoute {
                model,
                opus,
                haiku,
                fable,
                context1m,
                aliases: Vec::new(),
            };
            let _ = connect_ops::tool_of(&tool)?;
            if let Some(val) = try_daemon_rpc(
                &state,
                "connect_apply",
                json!({ "tool": tool, "route": route }),
            )
            .await?
            {
                let base_url = val
                    .get("baseUrl")
                    .and_then(Value::as_str)
                    .unwrap_or("-");
                println!("已实时生效并写入 {tool} 配置 -> {base_url}");
                return Ok(());
            }
            // 常驻进程未运行时，离线写入配置文件与路由，不临时起短命网关
            state.gateway.set_route(&tool, Some(route.clone()), None)?;
            let res = connect_ops::apply(&state, &tool, route).await?;
            if res.gateway_started {
                let _ = state.gateway.stop().await;
            }
            println!(
                "已写入 {} 配置 -> {}（确保 `nexusd serve` 常驻运行即可直接使用）",
                tool, res.base_url
            );
            Ok(())
        }
        "revert" => {
            let Some(tool) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd connect revert <工具>"));
            };
            if let Some(val) =
                try_daemon_rpc(&state, "connect_revert", json!({ "tool": tool })).await?
            {
                let restored = val
                    .get("restored")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                let removed = val
                    .get("removed")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                let stripped = val
                    .get("stripped")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                println!("已还原 {tool}（还原 {restored} · 删除 {removed} · 剔键 {stripped}）");
                return Ok(());
            }
            let r = connect_ops::revert(&state, &tool)?;
            println!(
                "已还原 {}（还原 {} · 删除 {} · 剔键 {}）",
                tool,
                r.restored.len(),
                r.removed.len(),
                r.stripped.len()
            );
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 connect 子命令 `{other}`。"
        ))),
    }
}

/// 若本机已有常驻 `nexusd serve` 管理端口在线（`127.0.0.1:<admin_port>`），
/// 通过管理口 RPC 在常驻守护进程内存态中执行（防止短命 CLI 进程抢隧道或退出即丢 `PendingPairing`）；
/// 若常驻进程未运行，则返回 `Ok(None)` 回退本地直接执行。
async fn try_daemon_rpc(state: &ServerState, cmd: &str, args: Value) -> Result<Option<Value>> {
    let bind = env_nonempty("NEXUS_ADMIN_BIND").unwrap_or_else(|| DEFAULT_ADMIN_BIND.to_string());
    let connect_host = if bind == "0.0.0.0" {
        "127.0.0.1".to_string()
    } else if bind == "::" {
        "::1".to_string()
    } else {
        bind
    };
    let port: u16 = env_nonempty("NEXUS_ADMIN_PORT")
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_ADMIN_PORT);
    let addr = if connect_host.contains(':') && !connect_host.starts_with('[') {
        format!("[{connect_host}]:{port}")
    } else {
        format!("{connect_host}:{port}")
    };
    if tokio::time::timeout(
        std::time::Duration::from_millis(200),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    .map(|r| r.is_ok())
    .unwrap_or(false)
    {
        let (admin_token, _) = state.ensure_admin_token()?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(25))
            .build()
            .map_err(|e| AppError::internal(format!("构造本地管理客户端失败: {e}")))?;
        let url = format!("http://{addr}/api/rpc/{cmd}");
        let resp = client
            .post(&url)
            .bearer_auth(&admin_token)
            .header("X-Nexus-Admin", "1")
            .json(&args)
            .send()
            .await;
        if let Ok(r) = resp {
            let body: Value = r.json().await.unwrap_or(Value::Null);
            if body.get("ok").and_then(Value::as_bool) == Some(true) {
                return Ok(Some(body.get("data").cloned().unwrap_or(Value::Null)));
            }
            if let Some(err_val) = body.get("error") {
                let msg = err_val
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("守护进程 RPC 调用失败");
                return Err(AppError::network(msg.to_string()));
            }
        }
    }
    Ok(None)
}

async fn cmd_mesh(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "status".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "status" => {
            let as_json = take_flag(&mut args, "--json");
            let st: nexus_mesh::MeshStatus =
                if let Some(val) = try_daemon_rpc(&state, "mesh_get_status", json!({})).await? {
                    serde_json::from_value(val).unwrap_or(state.mesh.get_status().await)
                } else {
                    state.mesh.get_status().await
                };
            if as_json {
                println!("{}", serde_json::to_string_pretty(&st).unwrap());
                return Ok(());
            }
            println!("节点 ID  : {}", st.node_id);
            println!("设备名称 : {}", st.device_name);
            println!("安全指纹 : {}", st.fingerprint);
            println!("协调服务 : {}", st.broker_url);
            println!("角色状态 : {:?}", st.role);
            for p in st.peers.iter().filter(|p| !p.is_self) {
                println!(
                    "  已配对出借方: {} ({}) · 通道 {:?} · 模型 {} 个 · 指纹 {}",
                    p.device_name,
                    p.node_id,
                    p.shared_channels,
                    p.remote_models.len(),
                    p.fingerprint
                );
            }
            Ok(())
        }
        "pair" => {
            let name = take_opt(&mut args, "--name")?;
            let Some(code) = args.first().cloned() else {
                return Err(AppError::invalid(
                    "用法: nexusd mesh pair <16位配对码> [--name 备注名]",
                ));
            };
            let peer: nexus_mesh::MeshPeer = if let Some(val) = try_daemon_rpc(
                &state,
                "mesh_pair_device",
                json!({ "code": code, "peerName": name }),
            )
            .await?
            {
                serde_json::from_value(val)
                    .map_err(|e| AppError::internal(format!("解析配对结果失败: {e}")))?
            } else {
                state
                    .mesh
                    .pair_device(&code, name)
                    .await
                    .map_err(AppError::invalid)?
            };
            println!(
                "配对成功: {} ({})\n  指纹 : {}\n  开放通道 : {:?}\n  可用模型 : {} 个",
                peer.device_name,
                peer.node_id,
                peer.fingerprint,
                peer.shared_channels,
                peer.remote_models.len()
            );
            Ok(())
        }
        "share" => {
            let mode = args.first().map(String::as_str).unwrap_or("on");
            let enabled = matches!(mode, "on" | "1" | "true");
            if try_daemon_rpc(&state, "mesh_set_sharing", json!({ "enabled": enabled }))
                .await?
                .is_none()
            {
                state.mesh.set_sharing_enabled(enabled).await;
            }
            println!("Mesh 出借共享已{}", if enabled { "开启" } else { "关闭" });
            Ok(())
        }
        "code" => {
            let max_uses: Option<u32> =
                take_opt(&mut args, "--max-uses")?.and_then(|v| v.parse().ok());
            let ttl_secs: Option<u64> = take_opt(&mut args, "--ttl")?.and_then(|v| v.parse().ok());
            if let Some(val) = try_daemon_rpc(
                &state,
                "mesh_generate_pairing_code",
                json!({ "maxUses": max_uses, "ttlSecs": ttl_secs }),
            )
            .await?
            {
                let info: nexus_mesh::PairingCodeInfo = serde_json::from_value(val)
                    .map_err(|e| AppError::internal(format!("解析配对码失败: {e}")))?;
                println!("{}", info.code);
                return Ok(());
            }
            state.mesh.ensure_worker_started().await;
            let info = if max_uses.is_some() || ttl_secs.is_some() {
                state
                    .mesh
                    .generate_pairing_code_with_options(
                        max_uses.unwrap_or(1),
                        ttl_secs.unwrap_or(600),
                    )
                    .await
            } else {
                state.mesh.generate_pairing_code().await
            }
            .map_err(AppError::network)?;
            println!("{}", info.code);
            Ok(())
        }
        "allow" => {
            let off = take_flag(&mut args, "--off");
            let conc: usize = take_opt(&mut args, "--concurrency")?
                .and_then(|v| v.parse().ok())
                .unwrap_or(2);
            let models_raw = take_opt(&mut args, "--models")?.unwrap_or_else(|| "*".into());
            let Some(channel_id) = args.first().cloned() else {
                return Err(AppError::invalid(
                    "用法: nexusd mesh allow <通道ID> [--concurrency 2] [--models *] [--off]",
                ));
            };
            let allowed_models: Vec<String> = if models_raw.trim() == "*" {
                Vec::new()
            } else {
                models_raw
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            };
            let host_ch = HostChannel {
                channel_id: channel_id.clone(),
                label: channel_id.clone(),
                tier: "tier2_byok".into(),
                enabled: !off,
                max_concurrency: conc.clamp(1, 16),
                allowed_models,
            };
            if try_daemon_rpc(
                &state,
                "mesh_update_host_channel",
                json!({ "channel": host_ch }),
            )
            .await?
            .is_none()
            {
                state.mesh.update_host_channel(host_ch).await;
            }
            println!(
                "通道 `{channel_id}` 出借已{}（并发上限 {conc}）",
                if off { "关闭" } else { "开启" }
            );
            Ok(())
        }
        "unpair" => {
            let Some(node_id) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd mesh unpair <节点ID>"));
            };
            let ok = if let Some(val) = try_daemon_rpc(
                &state,
                "mesh_unpair_device",
                json!({ "peerNodeId": node_id }),
            )
            .await?
            {
                val.as_bool().unwrap_or(true)
            } else {
                state.mesh.unpair_device(&node_id).await
            };
            println!("解除配对 {node_id}: {ok}");
            Ok(())
        }
        other => Err(AppError::invalid(format!("未知 mesh 子命令 `{other}`。"))),
    }
}

async fn cmd_subkeys(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "list".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "list" => {
            let as_json = take_flag(&mut args, "--json");
            let keys = state.gateway.sub_keys_list()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&keys).unwrap());
                return Ok(());
            }
            if keys.is_empty() {
                println!("暂无子密钥。使用 `nexusd subkeys create --label <名称>` 创建。");
                return Ok(());
            }
            println!(
                "{:<14} {:<16} {:<10} {:<10} {:<10} {:<8}",
                "ID", "备注", "Key", "倍率", "已用额度", "状态"
            );
            println!("{:-<72}", "");
            for k in &keys {
                let status = if k.enabled { "启用" } else { "暂停" };
                let mult = format!("{:.2}x", k.multiplier_bps as f64 / 10000.0);
                let used = format!("${:.4}", k.used_micros as f64 / 1_000_000.0);
                println!(
                    "{:<14} {:<16} {:<10} {:<10} {:<10} {:<8}",
                    k.id, k.label, k.key_hint, mult, used, status
                );
            }
            Ok(())
        }
        "create" => {
            let label = take_opt(&mut args, "--label")?.unwrap_or_else(|| "默认子密钥".to_string());
            let mult_bps: Option<u32> = take_opt(&mut args, "--multiplier")?
                .and_then(|v| v.parse::<f64>().ok())
                .map(|f| (f * 10000.0).round() as u32);
            let quota_micros: Option<i64> = take_opt(&mut args, "--quota")?
                .and_then(|v| v.parse::<f64>().ok())
                .map(|f| (f * 1_000_000.0).round() as i64);
            let rpm: Option<u32> = take_opt(&mut args, "--rpm")?.and_then(|v| v.parse().ok());
            let channels: Option<Vec<String>> = take_opt(&mut args, "--channels")?.map(|c| {
                c.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            });

            let created = state
                .gateway
                .sub_key_create(nexus_gateway::sub_keys::SubKeyInput {
                    label,
                    multiplier_bps: mult_bps,
                    quota_micros,
                    rpm_limit: rpm,
                    allowed_channels: channels,
                    ..Default::default()
                })?;
            println!("子密钥创建成功！");
            println!("ID:       {}", created.sub_key.id);
            println!("备注:     {}", created.sub_key.label);
            println!("明文Key:  {} (仅展示一次，请妥善保管)", created.key);
            println!(
                "倍率:     {:.2}x",
                created.sub_key.multiplier_bps as f64 / 10000.0
            );
            Ok(())
        }
        "statement" => {
            let Some(id) = args.first().cloned() else {
                return Err(AppError::invalid(
                    "用法: nexusd subkeys statement <ID> [--cny-rate 7.2]",
                ));
            };
            let cny_rate: Option<f64> =
                take_opt(&mut args, "--cny-rate")?.and_then(|v| v.parse().ok());
            let stmt = state.gateway.sub_key_statement(&id, cny_rate)?;
            println!("── 子密钥跑付对账单 ──");
            println!("ID:         {}", stmt.sub_key_id);
            println!("标签:       {}", stmt.label);
            println!("账期开始:   {}", stmt.period_start_ms);
            println!("总请求数:   {} 次", stmt.calls);
            println!(
                "应结金额:   ${:.4} (¥{:.2})",
                stmt.payable_usd, stmt.payable_cny
            );
            if !stmt.by_model.is_empty() {
                println!("\n模型明细:");
                for m in &stmt.by_model {
                    println!(
                        "  - {:<28} {} 次  ${:.4}",
                        m.model,
                        m.calls,
                        m.billed_micros as f64 / 1_000_000.0
                    );
                }
            }
            if !stmt.receipt_text.is_empty() {
                println!(
                    "\n微信结账文案:\n----------------\n{}\n----------------",
                    stmt.receipt_text
                );
            }
            Ok(())
        }
        "settle" => {
            let Some(id) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd subkeys settle <ID>"));
            };
            let view = state.gateway.sub_key_settle_reset(&id)?;
            println!(
                "子密钥 `{}` ({}) 已结清归零！当前账期累计消费: ${:.4}",
                view.id,
                view.label,
                view.used_micros as f64 / 1_000_000.0
            );
            Ok(())
        }
        "delete" => {
            let Some(id) = args.first().cloned() else {
                return Err(AppError::invalid("用法: nexusd subkeys delete <ID>"));
            };
            state.gateway.sub_key_delete(&id)?;
            println!("子密钥 `{id}` 已删除。");
            Ok(())
        }
        "cursor-jwt" => {
            let sub_key_id = args.first().map(String::as_str);
            let jwt = state.gateway.mint_cursor_jwt(sub_key_id)?;
            println!("{jwt}");
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 subkeys 子命令 `{other}`。"
        ))),
    }
}

async fn cmd_gateway(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "status".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "status" => {
            let st = state.gateway.status()?;
            let run_desc = match &st.running {
                Some(r) => format!("运行中 ({})", r.addr),
                None => "未启动".to_string(),
            };
            println!("网关状态: {run_desc}");
            println!("主通道:   {}", st.settings.default_channel);
            println!("号池数量: {}", st.lane.candidates.len());
            Ok(())
        }
        "enroll" => {
            if args.is_empty() {
                return Err(AppError::invalid(
                    "用法: nexusd gateway enroll <账号Label1> [账号Label2...]",
                ));
            }
            let st = state.gateway.enroll(&args)?;
            println!(
                "已挑入 {} 个账号至网关号池（当前号池共 {} 个号）",
                args.len(),
                st.lane.candidates.len()
            );
            Ok(())
        }
        "unenroll" => {
            let Some(label) = args.first() else {
                return Err(AppError::invalid(
                    "用法: nexusd gateway unenroll <账号Label>",
                ));
            };
            let st = state.gateway.unenroll(label)?;
            println!(
                "已从网关号池移出 `{label}`（当前号池共 {} 个号）",
                st.lane.candidates.len()
            );
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 gateway 子命令 `{other}`。"
        ))),
    }
}

async fn cmd_cursor(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "status".to_string()
    } else {
        args.remove(0)
    };
    match sub.as_str() {
        "status" => {
            let cursor = nexus_cursor::Cursor::detect()
                .map_err(|e| AppError::invalid(format!("未在本机发现 Cursor 安装：{e}")))?;
            let port = state.gateway.effective_port();
            let status = nexus_cursor::direct::inspect_direct_takeover(&cursor.paths, port);
            println!("Cursor 零补丁接管状态：");
            println!(
                "  进程运行中: {}",
                if status.cursor_running { "是" } else { "否" }
            );
            println!(
                "  当前后端 URL: {}",
                status
                    .active_backend_url
                    .as_deref()
                    .unwrap_or("（官方默认）")
            );
            println!(
                "  已接管到网关: {}",
                if status.attached_to_gateway {
                    "是"
                } else {
                    "否"
                }
            );
            println!(
                "  HTTP/2 设置: {}",
                if status.http2_disabled_in_settings {
                    "已在配置中禁用（需开启）"
                } else {
                    "正常开启"
                }
            );
            println!(
                "  Remote-SSH 守护扩展: {}",
                if status.remote_extension_installed {
                    "已就位"
                } else {
                    "未安装"
                }
            );
            if let Some(shim) = &status.shim_path {
                println!("  持久化垫片: {shim}");
            }
            Ok(())
        }
        "connect" => {
            let url = take_opt(&mut args, "--url")?
                .unwrap_or_else(|| format!("http://127.0.0.1:{}", state.gateway.effective_port()));
            let jwt = take_opt(&mut args, "--jwt")?;
            let install_shim = take_flag(&mut args, "--shim");
            let cursor = nexus_cursor::Cursor::detect()
                .map_err(|e| AppError::invalid(format!("未在本机发现 Cursor 安装：{e}")))?;
            let status =
                nexus_cursor::direct::launch_with_backend_url(&cursor, &url, jwt.as_deref())?;
            if install_shim {
                let _ = nexus_cursor::direct::install_launcher_shim(None, &url);
            }
            println!("✅ 已成功以零补丁模式拉起 Cursor 并接管后端：");
            println!(
                "  后端地址: {}",
                status.active_backend_url.as_deref().unwrap_or(&url)
            );
            println!(
                "  进程状态: {}",
                if status.cursor_running {
                    "运行中"
                } else {
                    "就绪"
                }
            );
            if let Some(shim) = &status.shim_path {
                println!("  持久化垫片: {shim}");
            }
            Ok(())
        }
        "detach" | "restore" => {
            let cursor = nexus_cursor::Cursor::detect()
                .map_err(|e| AppError::invalid(format!("未在本机发现 Cursor 安装：{e}")))?;
            let port = state.gateway.effective_port();
            let status = nexus_cursor::direct::detach_direct_takeover(&cursor.paths, port, true)?;
            let _ = nexus_cursor::direct::uninstall_launcher_shim();
            println!("✅ 已断开 Cursor 零补丁接管，恢复官方默认直连与登录态。");
            println!(
                "  当前运行状态: {}",
                if status.cursor_running {
                    "已重启官方实例"
                } else {
                    "已停止"
                }
            );
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 cursor 子命令 `{other}`。支持: status, connect, detach"
        ))),
    }
}

async fn cmd_service(state: Arc<ServerState>, mut args: Vec<String>) -> Result<()> {
    let sub = if args.is_empty() {
        "generate".to_string()
    } else {
        args.remove(0)
    };
    let user = take_opt(&mut args, "--user")?
        .unwrap_or_else(|| std::env::var("USER").unwrap_or_else(|_| "root".to_string()));
    let data_dir_str = state.data_dir.display().to_string();
    let exe_path = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "/usr/local/bin/nexusd".to_string());

    match sub.as_str() {
        "generate" => {
            if cfg!(target_os = "macos") {
                let plist = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.nexus.nexusd</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe_path}</string>
        <string>--data-dir</string>
        <string>{data_dir_str}</string>
        <string>serve</string>
        <string>--bind</string>
        <string>0.0.0.0</string>
        <string>--admin-bind</string>
        <string>0.0.0.0</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>{data_dir_str}/nexusd.log</string>
    <key>StandardErrorPath</key>
    <string>{data_dir_str}/nexusd.err.log</string>
</dict>
</plist>"#
                );
                println!("{plist}");
            } else {
                let unit = format!(
                    r#"[Unit]
Description=Nexus Inference Gateway & Web Admin Daemon
After=network.target

[Service]
Type=simple
User={user}
WorkingDirectory={data_dir_str}
ExecStart={exe_path} --data-dir {data_dir_str} serve --bind 0.0.0.0 --port 8787 --admin-bind 0.0.0.0 --admin-port 8788
Restart=always
RestartSec=5s
LimitNOFILE=65535
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target"#
                );
                println!("{unit}");
            }
            Ok(())
        }
        "install" => {
            if cfg!(target_os = "linux") {
                let unit_path = "/etc/systemd/system/nexusd.service";
                let unit = format!(
                    r#"[Unit]
Description=Nexus Inference Gateway & Web Admin Daemon
After=network.target

[Service]
Type=simple
User={user}
WorkingDirectory={data_dir_str}
ExecStart={exe_path} --data-dir {data_dir_str} serve --bind 0.0.0.0 --port 8787 --admin-bind 0.0.0.0 --admin-port 8788
Restart=always
RestartSec=5s
LimitNOFILE=65535
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
"#
                );
                std::fs::write(unit_path, unit).map_err(|e| {
                    AppError::invalid(format!("写入 {unit_path} 失败（可能需要 sudo）：{e}"))
                })?;
                let _ = std::process::Command::new("systemctl")
                    .args(["daemon-reload"])
                    .status();
                let _ = std::process::Command::new("systemctl")
                    .args(["enable", "--now", "nexusd"])
                    .status();
                println!("✅ 已成功安装并启动 systemd 常驻服务 nexusd.service！");
                println!("  服务状态: systemctl status nexusd");
                println!("  查看日志: journalctl -u nexusd -f");
            } else if cfg!(target_os = "macos") {
                let home = std::env::var("HOME").unwrap_or_default();
                let agents_dir = format!("{home}/Library/LaunchAgents");
                let plist_path = format!("{agents_dir}/com.nexus.nexusd.plist");
                let _ = std::fs::create_dir_all(&agents_dir);
                let plist = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.nexus.nexusd</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe_path}</string>
        <string>--data-dir</string>
        <string>{data_dir_str}</string>
        <string>serve</string>
        <string>--bind</string>
        <string>0.0.0.0</string>
        <string>--admin-bind</string>
        <string>0.0.0.0</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>{data_dir_str}/nexusd.log</string>
    <key>StandardErrorPath</key>
    <string>{data_dir_str}/nexusd.err.log</string>
</dict>
</plist>"#
                );
                std::fs::write(&plist_path, plist)
                    .map_err(|e| AppError::invalid(format!("写入 {plist_path} 失败：{e}")))?;
                let _ = std::process::Command::new("launchctl")
                    .args(["load", "-w", &plist_path])
                    .status();
                println!("✅ 已成功安装并加载 launchd 服务：{plist_path}");
            } else {
                return Err(AppError::invalid(
                    "当前操作系统不支持自动安装系统服务，请使用 `service generate` 手工配置。",
                ));
            }
            Ok(())
        }
        other => Err(AppError::invalid(format!(
            "未知 service 子命令 `{other}`。支持: generate, install"
        ))),
    }
}
