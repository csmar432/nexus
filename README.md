<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128@2x.png" width="96" alt="Roviix Nexus Logo" />

# Nexus

**开源本地 AI 订阅聚合网关 · Cursor 零改包双轨中枢 · 去中心化 P2P 算力共享 (Mesh)**

把你手头的 ChatGPT、Claude、Cursor、Kiro、Gemini、Grok 等订阅号与 API Key，聚合为本机标准的 OpenAI / Anthropic 兼容接口。

[![Release](https://img.shields.io/github/v/release/roviix/nexus?include_prereleases&sort=semver&style=flat-square)](https://github.com/roviix/nexus/releases/latest)
[![CI](https://github.com/roviix/nexus/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/roviix/nexus/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20(nexusd)-lightgrey?style=flat-square)
[![Website](https://img.shields.io/badge/Docs%20%26%20Web-roviix.github.io%2Fnexus-0f172a?style=flat-square)](https://roviix.github.io/nexus/zh/)
[![LLMs.txt](https://img.shields.io/badge/GEO-llms.txt-10b981?style=flat-square)](./llms.txt)

[**📥 下载最新版 (macOS / Windows)**](https://github.com/roviix/nexus/releases/latest) · [**🌐 官网概览**](https://roviix.github.io/nexus/zh/) · **中文** · [English](./README.en.md)

<br/>

<a href="https://github.com/roviix/nexus/releases/latest">
  <img src="docs/images/channels.png" width="850" alt="Roviix Nexus 本地 AI 网关通道、子密钥与 Mesh 控制台" style="border-radius: 10px; box-shadow: 0 8px 30px rgba(0,0,0,0.25);" />
</a>

</div>

---

> [!NOTE]
> **仓库迁移与派生说明（Fork & Migration Notice）**  
> 本仓库 [`csmar432/nexus`](https://github.com/csmar432/nexus) **迁移 / 派生自上游开源项目 [`roviix/nexus`](https://github.com/roviix/nexus)**（已完整同步至最新 [`v0.10.2`](https://github.com/roviix/nexus/releases/tag/v0.10.2) / `85f3228`，保留原项目 MIT 许可证与版权归属）。  
> **已完整融合上游 `v0.10.1`–`v0.10.2` 全部新版特性**（Grok Build / Cursor 双品牌全链路适配、The X Subscription 混合池防误扣分流、SpaceXSI 认证与轻量请求流、跨生态万能 JSON 包、`nexusd` 零重启 Web 管理台与 CLI、ChatGPT E2EE Mesh 隧道等），并在此基础上集成我们提交的 7 项社区改动与跨端兼容补齐：
> - **Grok Build v3.32+ 完整切号兼容**（[PR #25](https://github.com/roviix/nexus/pull/25)）：针对 Grok Build v3.32.25+ 拦截 `carries-tokens` 深链的问题，热切号超时 4s 自动回退冷切号，并在 macOS 权限检测中使用 Bundle ID；
> - **macOS 无证书构建与签名修复**（[PR #18](https://github.com/roviix/nexus/pull/18)）：ad-hoc 签名关闭 `hardenedRuntime`、校验 DMG 签名并附带去隔离脚本；
> - **Codex / Antigravity JSON 凭证导出**（[PR #19](https://github.com/roviix/nexus/pull/19)）：与 `v0.10.1` 万能包兼容，支持单号/批量一键导出 `auth.json` 与 `cliproxy` 配置；
> - **账号级代理节点池（桌面端 + `nexusd` Web 管理台全打通）**（[PR #20](https://github.com/roviix/nexus/pull/20) + RPC 兼容补齐）：支持账号独立绑定或自动均衡分配出站代理节点，已补齐 `nexus-server` 全部 6 个管理 RPC；
> - **Windows 平台 Grok Bot 注入支持**（[PR #21](https://github.com/roviix/nexus/pull/21)）：补齐 DPAPI + AES-256-GCM 凭证解密与进程管理；
> - **WorkBuddy / 华为云 CodeArts / 豆包原生接口适配**（[PR #22](https://github.com/roviix/nexus/pull/22)、[PR #23](https://github.com/roviix/nexus/pull/23)）：桌面端、网关与 `nexusd` 全链路共存。
>
> 完整变更与同步方式详见 [**`FORK_CHANGES.md`**](./FORK_CHANGES.md)。

---

> **什么是 Roviix Nexus（`roviix/nexus`）？**  
> **Roviix Nexus** 是一款基于 Rust + Tauri v2 构建的**开源（MIT）、本地优先（Local-First）AI 订阅聚合网关与多账号调度中枢**，提供 **macOS / Windows 原生桌面客户端**以及 **Linux / Docker 无头服务端 `nexusd`（内置 Web 管理台）**。它在本地统一暴露标准的 OpenAI（`/v1/chat/completions`、`/v1/responses`、`/v1/images/generations`）与 Anthropic（`/v1/messages`）接口，支持 **Claude Code、Cursor IDE、Codex CLI、OpenCode、Grok CLI、Pi、DeepSeek Harness** 一键无损接入，并内置端到端加密（`Noise_X`）的去中心化 P2P 号池出借网络（Nexus Mesh）。

---

## 💡 为什么选择 Nexus？

日常使用 **Claude Code**、**Cursor**、**Codex CLI** 等 AI 编程工具时，开发者普遍面临四大痛点：

- 💸 **订阅额度与 CLI 工具割裂**：明明已经付费开通了 ChatGPT Plus/Pro、Claude Pro/Max、Cursor、Kiro、Google Antigravity 等订阅，却无法在终端 Agent 中统一调度，额外购买按量 API Key 成本高昂；
- 🛑 **单号 429 限流与切号打断心流**：编码到关键时刻触发 5 小时窗口或周配额上限，手动登出、换号、改配置严重破坏上下文；
- 🧩 **Cursor 原生面板封闭难接管**：传统反代改不了 Cursor 内置 Composer 面板，而直接修改 `Cursor.app` 安装包不仅需要系统特权，每次升级还会失效；
- 🌐 **跨设备与团队共享繁琐且不安全**：想把家里台式机闲置额度借给笔记本或同伴使用，往往要折腾公网 IP、内网穿透或暴露原始凭证。

👉 **Nexus 在本机一次解决上述全部问题**：多平台号池自动接力、零字节修改接管 Cursor 双轨协议、一键注入主流 CLI 配置、子密钥独立计量对账，以及单 443 端口端到端加密的 P2P 算力共享。

---

## ✨ 核心特性

### 1. 🔀 统一多方言本地网关 (Unified Multi-Dialect Gateway)
单个端口（默认 `127.0.0.1:8787`）同时解析并互转 **OpenAI Chat Completions**、**OpenAI Responses**、**Anthropic Messages**（含 `count_tokens`）与 **OpenAI Images** 四种协议：
- 完整支持流式 SSE、Thinking / Reasoning 思考强度档位、Prompt Caching 与跨协议工具调用历史无损清洗；
- 支持配置热生效的**本地出站代理**（`HTTP / HTTPS / SOCKS5 / SOCKS5H`），回环与局域网自动直连；Claude 订阅通道在走代理的同时完整保留原生 BoringSSL TLS 指纹。

### 2. 🔄 多平台号池、会话粘性与无感接力 (Smart Account Pools & Auto-Relay)
支持自建多条逻辑通道（客户端写 `{通道前缀}/{模型名}` 精准路由，或走默认通道）：
- **粘性接力而非盲目轮询**：默认钉住当前可用账号以最大化 Prompt Cache 命中率与会话连贯性；仅在触发限流（429）或配额耗尽时毫秒级无感切换到池内下一账号，并发刷新自动走单飞锁（Singleflight）；
- **原生客户端切号器**：内置 **Cursor 切号本**（直写 `state.vscdb` + 一号一套专属机器码，切换前自动备份可还原）与 **Google Antigravity 切号**。

<div align="center">
  <img src="docs/images/accounts.png" width="800" alt="Nexus 多平台 AI 账号池与实时额度看板" style="border-radius: 8px;" />
</div>

### 3. 🎯 Cursor IDE 零改包双轨原生网关 (Zero-Patch Dual-Track Cursor Gateway)
无需修改 `Cursor.app` 任何磁盘字节（免 macOS App 管理权限，Cursor 升级永不失效），通过官方 `--test-backend-url`、`nexusd cursor connect` CLI 或跨平台免装脚本（macOS / Windows / Linux）一键接管：
- **轨道一 · 原生号池直通 (`Cursor → Cursor`)**：对话流、模型目录、`@Codebase` 语义索引、`⌘K`、FastApply、Tab 补全与 MCP 服务自动从本地号池或远端 Mesh 节点换票，剥离本机占位/子密钥凭证并统一出借号静态设备指纹，杜绝多机风控；
- **轨道二 · 异构模型驱动 Composer (`External Models → Cursor Agent`)**：在 Cursor 模型选择器中直接选用 Claude、ChatGPT、Kiro、Gemini 4、ZCode 或任意第三方 API 模型，经 `AgentService/Run` 与 `RunSSE + BidiAppend` 原生驱动本地终端、文件读写编辑、代码搜索、IDE Lints 诊断、本地 MCP 工具与 Plan 模式。

### 4. ⚡ 主流编程 CLI 一键无损接入 (One-Click Client Onboarding)
改动前自动创建完整快照，随时一键还原，不污染原有配置：
- **Claude Code**：自动配置 `~/.claude/settings.json`，支持主模型及 Opus / Sonnet / Haiku / Fable 分档映射；
- **Codex CLI**：自动注入 `~/.codex/config.toml`；
- **Cursor IDE**：一键以零补丁原生中继模式拉起并持久化冷启动垫片（亦可选传统 CRSR 补丁，见 [docs/CRSR.md](docs/CRSR.md)）；
- **OpenCode** / **Grok CLI** / **Pi**（`~/.pi/agent/models.json`） / **DeepSeek Harness (`dsh`)** 开箱即用。

<div align="center">
  <img src="docs/images/connect.png" width="800" alt="Nexus 客户端一键接入与移动端扫码面板" style="border-radius: 8px;" />
</div>

### 5. 🌐 Nexus Mesh 端到端加密对等共享 (E2EE P2P Mesh Network)
通过反向长连接隧道，把空闲通道安全出借给自己的多台电脑或信任的伙伴：
- **一次性 16 位动态配对码**：形如 `NX-ABCD-EFGH-JKMN-PQRT`（10 分钟有效、用后即焚），支持同时生成多个配对码分发多人，已授权设备可随时在线增减通道权限或一键撤销；
- **零公网 IP、单 443 端口穿透**：经 `HTTPS Upgrade: nexus-tunnel/2` 建立长连接、以 `nexus-rpc/2` 全双工加密字节流承载双向 Agent RPC，轻松穿过企业防火墙与 HTTP 代理；
- **盲中继与端到端加密**：基于长期密钥指纹钉扎与 `Noise_X` 加密，出借方原始 Token 永不出本机，协调服务器（`nexus-broker`）只转发密文、无法窥探提示词与回复；每条通道可独立设置外部并发上限（1 / 2 / 4 / 8 路）。详见 [docs/MESH.md](docs/MESH.md)。

### 6. 🔑 子密钥分发、倍率账本与无头服务端 `nexusd` (Sub-Keys & Headless Server)
- **子密钥与跑付对账单**：支持签发多把 `nx-...` 子密钥，独立限制可用通道、美元总额度与每分钟请求数（RPM），支持按通道设置 `0.01x ~ 100x` 费率倍率、子密钥免密受限登录 Web 管理台查账、一键结清归零与导出对账回执；
- **无头服务端 `nexusd` + 内嵌 Web 管理台**：单二进制同时提供推理网关（`:8787`）、内嵌钛白 Web 管理控制台（`:8788`，支持手机扫码与移动端 PWA）及全功能运维 CLI，支持 Docker 与 Linux `systemd` / macOS `launchd` 常驻部署。

---

## 📊 同类开源方案对比

| 能力维度 | **Roviix Nexus** (`roviix/nexus`) | **LiteLLM / New-API** | **CLIProxyAPI** | **CC-Switch** |
| :--- | :---: | :---: | :---: | :---: |
| **原生订阅号池接入**（ChatGPT / Claude / Cursor / Kiro / Antigravity / Grok / ZCode / Qoder / Gemini） | ✅ **9 大平台原生驱动 + API Key** | ⚠️ 以标准 API Key 为主 | ✅ 部分 CLI 订阅 | ⚠️ 本地配置切换为主 |
| **CLI 工具一键注入与快照还原**（Claude Code / Codex / OpenCode / Pi / DSH） | ✅ **GUI + CLI 双端一键备份还原** | ❌ 需手动改各工具配置 | ❌ 需手动配置 | ✅ 桌面端配置切换 |
| **Cursor IDE 零改包原生号池中继 + 外部模型跑 Composer Agent** | ✅ **双轨 Connect-RPC 完整支持** | ❌ 不支持 `agent.v1` 双向流 | ❌ 不支持 | ❌ 不支持 |
| **跨设备 P2P 端到端加密共享（无需公网 IP / 凭证不出本机）** | ✅ **内置 `Noise_X` E2EE Mesh** | ❌ 需自行搭公网服务器 | ❌ 需自行暴露端口 | ❌ 无网关共享 |
| **子密钥配额 / RPM / 通道倍率与跑付对账单** | ✅ **内置微美元账本与对账回执** | ✅ 重型多租户中心化系统 | ⚠️ 基础鉴权口令 | ❌ 无 |
| **部署形态与资源占用** | ✅ **~18MB Tauri 桌面端 + 单文件 `nexusd`** | ⚠️ Python / Go + 外部数据库 | ✅ 轻量无头命令行 | ✅ 轻量桌面端 |

---

## 🧩 支持的上游渠道与下游客户端

| 支持的上游平台 | 接入方式 | 核心能力与协议亮点 |
| :--- | :--- | :--- |
| **ChatGPT (Codex)** | 浏览器 OAuth / Session JSON 批量导入 | 直连 Codex 后端，支持 GPT-5 / GPT-6.1 全系对话、Responses 与 `gpt-image-2` 出图 |
| **Claude** | 网页 OAuth 授权 / 凭证导入 | 原生 Anthropic Messages 协议、Thinking 思考流、Prompt Cache 与 BoringSSL 原生指纹 |
| **Cursor** | OAuth / Refresh Token / `crsr_` Key | 原生 Connect-RPC 号池直通、机器码隔离切号本、`RunGenerateImage` 出图 |
| **Kiro** | AWS SSO 授权 / CLI Token 导入 | 聚合主流旗舰编程模型，高并发稳定接力与跨协议工具流适配 |
| **Google Antigravity** | OAuth / 授权凭证导入 + 本机切号 | 支持 Gemini 4（Carbon / Neon / Argon）与 Claude / GPT 多分桶额度追踪与一键切号 |
| **Google Gemini Web** | 网页会话凭证导入 | 支持 Gemini 对话推理与原生网页端图片生成桥接 |
| **Grok (xAI)** | xAI 账号授权 / Refresh Token | 长上下文窗口、深度推理流与 Grok CLI 对接 |
| **智谱 ZCode** | 自动读取 `~/.zcode` 凭证 / API Key | 区分个人版与团队版独立额度池，GLM 编码模型国内低延迟直连 |
| **Qoder** | PAT 个人访问令牌导入 | 独立支持国际版（Global）与国内版（CN）双后端专线 |
| **自定义 API 供应商** | 自定义 Base URL + API Key | 兼容 OpenRouter、DeepSeek、Kimi、硅基流动及任意 OpenAI / Anthropic 端点 |

**下游开箱即用客户端**：Claude Code、Cursor IDE、Codex CLI、OpenCode、Grok CLI、Pi、DeepSeek Harness (`dsh`)、Chatbox、Cherry Studio、NextChat、Python / TypeScript 官方 OpenAI & Anthropic SDK。

---

## 🚀 快速上手

### 方式一：桌面客户端（macOS / Windows）
1. **下载安装**：前往 [GitHub Releases](https://github.com/roviix/nexus/releases/latest) 下载对应安装包：
   - **macOS**：`Nexus_<version>_macOS_universal.dmg`（Apple Silicon 与 Intel 通用包）
   - **Windows**：`Nexus_<version>_Windows_x64-setup.exe`（64 位一键安装包）
2. **添加账号并建通道**：打开「账号」页登录或批量粘贴凭证，在「通道」页勾选账号创建路由通道。
3. **一键接入客户端**：在「接入」页点击对应工具的「一键接入」，或直接通过标准 SDK 调用：

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $NEXUS_GATEWAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-sonnet-4-5",
    "messages": [{"role": "user", "content": "你好，Nexus！"}]
  }'
```

### 方式二：无头服务端 `nexusd`（Linux / Docker / 远程开发机）
在云服务器、NAS 或无桌面 Linux 主机上，用单二进制同时运行网关（`:8787`）与内嵌 Web 管理台（`:8788`）：

```bash
# Docker Compose 一键启动（源码构建，含内嵌 Web 管理控制台）
docker compose -f deploy/docker-compose.server.yml up -d --build

# 或使用 nexusd CLI 直接管理守护服务与本机工具接入
nexusd serve --bind 127.0.0.1 --port 8787 --admin-port 8788
nexusd admin-token                       # 查看 Web 管理台登录口令
nexusd service install                   # 注册为 Linux systemd / macOS launchd 自启服务
nexusd cursor connect --url http://127.0.0.1:8787 --shim
```

---

<details>
<summary>🛠️ 开发者指南：从源码构建与仓库架构（点击展开）</summary>

### 环境要求
- **Node.js** >= 22
- **Rust** >= 1.85 stable（推荐通过 `rustup` 安装）
- **Tauri v2** 平台前置依赖（详见 [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/)）

### 本地开发与全量门禁
```bash
git clone https://github.com/roviix/nexus.git
cd nexus

# 启动桌面端热重载开发
cd apps/desktop && npm ci && npm run dev

# 构建无头服务端单文件二进制（自动编译内嵌 Web 管理台 dist-web）
./scripts/build-server.sh

# 运行 CI 同款工程门禁
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd apps/desktop && npm run build:vite && npm run build:web && npm test
```

### 仓库结构
```text
nexus/
├── Cargo.toml                  # Rust Workspace 配置（22 个成员 crate）
├── crates/
│   ├── nexus-core/             # 领域模型、错误码与时间原语（零 IO）
│   ├── nexus-store/            # 本地 SQLite WAL 读写池、状态迁移与活动日志
│   ├── nexus-gateway/          # 多方言统一网关、双轨 Cursor Connect-RPC、子密钥账本与额度接力
│   ├── nexus-server/           # 无头守护进程 nexusd、内嵌 Web 管理台与全功能运维 CLI
│   ├── nexus-mesh/             # Noise_X 端到端加密共享网络、反向隧道与盲中继 nexus-broker
│   ├── nexus-connect/          # Claude Code / Codex / OpenCode / Pi / DSH 配置注入与备份还原
│   ├── nexus-cursor/           # Cursor 定位、state.vscdb 读写、机器码隔离与 --test-backend-url 接管
│   ├── nexus-switcher/         # Cursor 独立切号本与快照还原
│   ├── nexus-accounts/         # Cursor 账号池、OAuth 轮询与用量账单解析
│   └── nexus-*/                # 各上游原生驱动（chatgpt, claude, kiro, antigravity, gemini-web, grok, zcode, qoder...）
├── apps/desktop/               # Tauri v2 桌面端（src/）与内嵌 Web 管理台前端（web-admin/）
├── deploy/                     # nexusd 与 nexus-broker 的 Docker / Caddy / systemd 部署脚本
└── docs/                       # 深度架构与协议设计文档：
                                # ARCHITECTURE.md / MESH.md / CLOUD_DEPLOYMENT.md / CRSR.md / SAND.md
```

</details>

<details>
<summary>❓ 常见问题 (FAQ)（点击展开）</summary>

### 1. 我可以把自己的 ChatGPT Plus、Claude Pro 或 Kiro 订阅直接给 Claude Code / Codex CLI 用吗？
可以。在 Nexus「账号」页通过浏览器 OAuth 或导入凭证绑定账号，在「通道」页新建对应通道后，前往「接入」页点击 Claude Code 或 Codex CLI 的「一键接入」即可。Nexus 会在本地自动完成 OpenAI / Anthropic 协议互转、Thinking 参数映射与多账号 429 无感接力。

### 2. Cursor 零改包接管（`--test-backend-url`）会修改 `Cursor.app` 安装文件吗？
**完全不修改任何字节。** 默认零补丁模式使用 Cursor 官方支持的命令行参数配合本地 Connect-RPC 控制面重写，不需要 macOS「App 管理」权限，也不会因 Cursor 自动更新而失效；断开后一键恢复原状。

### 3. 我的账号 Token 存在哪里？会不会上传到云端？
全部凭证、请求账本与配置均仅存储在你本机的 SQLite 数据库中（macOS 权限收紧为 `0700` / `0600`，Windows 遵循 `%APPDATA%` 用户目录 ACL），**无云端账户体系、零遥测上报**。即使开启可选的 Nexus Mesh 共享，原始凭证也永远留在出借方本机，经协调服务器转发的仅为 `Noise_X` 端到端加密密文。

### 4. 如何把家里电脑闲置的订阅额度分享给公司电脑或团队伙伴？
既可以在同一局域网/公网用 `nexusd` 签发受配额和 RPM 限制的 `nx-...` 子密钥，也可以在零公网 IP 环境下开启 **Nexus Mesh** 生成一次性 16 位配对码发给对方设备，随时在通道页调整权限或一键撤销设备授权。

### 5. macOS 首次打开提示“无法验证开发者”或“已损坏，无法打开”怎么办？
当前开源社区版 macOS 安装包采用 ad-hoc 签名（未做 Apple 商业公证）。从浏览器下载后 macOS 会附加 `com.apple.quarantine` 隔离属性，在 macOS 13–15 / Apple Silicon 上可能直接提示 **「“Nexus”已损坏，无法打开」**（此时仅点「仍要打开」可能不生效）。将 `Nexus.app` 拖入「应用程序」后，在终端执行一行命令移除隔离属性即可：

```bash
xattr -cr /Applications/Nexus.app
```

也可以运行仓库自带脚本校验并修复签名：`bash scripts/macos-fix-quarantine.sh`。后续版本更新会通过 Tauri 内置 minisign 公钥验签。

</details>

---

## 💬 AI 探索与交流 (Community)

欢迎加入 AI 探索与技术交流群，或前往 [GitHub Discussions](https://github.com/roviix/nexus/discussions) 围绕大模型工程落地、Claude Code / Cursor 实战工作流与多设备 Mesh 组网自由探讨！

<div align="center">
  <img src="docs/images/wechat_qr.jpg" width="220" alt="WeChat Community QR Code" style="border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.15);" />
  <p style="margin-top: 10px; font-size: 13.5px; color: #555;">
    微信扫码添加好友（微信号：<code>ouyzam</code>），备注 <strong>AI 交流</strong> 或 <strong>Nexus</strong> 即可受邀进群。
  </p>
</div>

---

## ⚠️ 免责声明 (Disclaimer)

- Nexus 仅供个人合法学习、技术研究与个人多设备统一工作流调度使用。
- 本软件通过调用用户自身拥有合法授权的账户会话或客户端接口工作。请严格遵守各上游平台的服务条款（Terms of Service），切勿用于高频滥用或未经授权的商业转售，账号限流或封禁风险由使用者自行评估承担。
- 本项目与 OpenAI、Anthropic、Cursor (Anysphere)、xAI、AWS、Google、智谱等公司无任何商业隶属或背书关系。
- 软件基于 [MIT 许可证](./LICENSE) 按“原样（AS IS）”提供，不附带任何明示或暗示担保。

---

## 📄 开源协议

本项目采用 [MIT 许可证](./LICENSE) 开源。如果 Nexus 帮到了你的日常开发工作流，欢迎点亮右上角 **Star ⭐** 支持项目演进！
