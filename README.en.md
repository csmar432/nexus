<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128@2x.png" width="96" alt="Roviix Nexus Logo" />

# Nexus

**Open-Source Local AI Subscription Gateway · Zero-Patch Cursor Relay · E2EE P2P Mesh Pool**

Turn your existing ChatGPT, Claude, Cursor, Kiro, Gemini, and Grok subscriptions—plus custom API keys—into unified local OpenAI & Anthropic endpoints.

[![Release](https://img.shields.io/github/v/release/roviix/nexus?include_prereleases&sort=semver&style=flat-square)](https://github.com/roviix/nexus/releases/latest)
[![CI](https://github.com/roviix/nexus/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/roviix/nexus/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20(nexusd)-lightgrey?style=flat-square)
[![Website](https://img.shields.io/badge/Docs%20%26%20Web-roviix.github.io%2Fnexus-0f172a?style=flat-square)](https://roviix.github.io/nexus/)
[![LLMs.txt](https://img.shields.io/badge/GEO-llms.txt-10b981?style=flat-square)](./llms.txt)

[**📥 Download Latest Release (macOS / Windows)**](https://github.com/roviix/nexus/releases/latest) · [**🌐 Official Website**](https://roviix.github.io/nexus/) · [中文](./README.md) · **English**

<br/>

<a href="https://github.com/roviix/nexus/releases/latest">
  <img src="docs/images/channels.png" width="850" alt="Roviix Nexus Local AI Gateway, Sub-Keys & E2EE Mesh Dashboard" style="border-radius: 10px; box-shadow: 0 8px 30px rgba(0,0,0,0.25);" />
</a>

</div>

---

> [!NOTE]
> **Fork & Migration Notice**  
> This public repository ([`csmar432/nexus`](https://github.com/csmar432/nexus)) is **migrated / forked from the upstream open-source project [`roviix/nexus`](https://github.com/roviix/nexus)** (100% synced with latest [`v0.10.2`](https://github.com/roviix/nexus/releases/tag/v0.10.2) / `85f3228`, preserving the original MIT license and copyright).  
> It **fully retains all upstream `v0.10.1`–`v0.10.2` improvements** (Grok Build / Cursor dual-brand adaptation, The X Subscription mixed-pool anti-overdraft routing, SpaceXSI auth & lightweight request stream, universal JSON bundles, zero-restart `nexusd` Web Admin & CLI, ChatGPT E2EE Mesh) and fuses our 7 custom PRs plus cross-platform/`nexusd` compatibility fixes directly onto `main`:
> - **Grok Build v3.32+ Account Switching Compatibility** ([PR #25](https://github.com/roviix/nexus/pull/25)): Automatic hot-to-cold switch fallback (4s timeout) when Grok Build v3.32.25+ blocks `carries-tokens` deep links, plus Bundle ID lookup in macOS permission probes;
> - **macOS Ad-Hoc Signing & Quarantine Fix** ([PR #18](https://github.com/roviix/nexus/pull/18)): Disables `hardenedRuntime` for unsigned builds, verifies DMG signatures, and adds quarantine-removal script/docs;
> - **Codex & Antigravity JSON Export** ([PR #19](https://github.com/roviix/nexus/pull/19)): Extends `v0.10.1` universal bundles with one-click `auth.json` and `cliproxy` JSON export;
> - **Account-Level Proxy Node Pool (Desktop + `nexusd` Web Admin)** ([PR #20](https://github.com/roviix/nexus/pull/20) + `nexusd` RPC parity): Per-account proxy binding and balanced auto-assignment wired across both Desktop Tauri and headless `nexus-server` Web Admin RPC;
> - **Windows Grok Bot Injection** ([PR #21](https://github.com/roviix/nexus/pull/21)): Native Windows DPAPI + AES-256-GCM decryption and process control;
> - **WorkBuddy, Huawei Cloud CodeArts & Doubao Native Providers** ([PR #22](https://github.com/roviix/nexus/pull/22), [PR #23](https://github.com/roviix/nexus/pull/23)): Coexisting cleanly across desktop, gateway, and `nexusd`.
>
> See [**`FORK_CHANGES.md`**](./FORK_CHANGES.md) for the full itemized changelog and upstream sync instructions.

---

> **What is Roviix Nexus (`roviix/nexus`)?**  
> **Roviix Nexus** is an open-source (MIT), local-first AI API gateway, multi-account quota relay, and end-to-end encrypted P2P mesh pool built in Rust and Tauri v2 for **macOS, Windows, and headless Linux/Docker (`nexusd`)**. It exposes standard OpenAI (`/v1/chat/completions`, `/v1/responses`, `/v1/images/generations`) and Anthropic (`/v1/messages`) endpoints on localhost, connects **Claude Code, Cursor IDE, Codex CLI, OpenCode, Grok CLI, Pi, and DeepSeek Harness** in one click, and lets you share idle quota across devices via `Noise_X` E2EE tunnels without a public IP.

---

## 💡 Why Roviix Nexus?

Developers running **Claude Code**, **Cursor**, **Codex CLI**, or terminal coding agents run into the same four bottlenecks:

- 💸 **Subscriptions Locked Out of CLI Agents**: You already pay for ChatGPT Plus/Pro, Claude Pro/Max, Cursor, Kiro, or Google Antigravity, yet terminal agents force you to buy separate pay-as-you-go API keys;
- 🛑 **429 Rate Limits & Manual Account Switching**: Hitting a 5-hour or weekly quota cap mid-task forces manual logouts, token pasting, and broken prompt caches;
- 🧩 **Closed Cursor Composer Pipeline**: Standard HTTP proxies cannot speak Cursor's bidirectional `agent.v1` Connect-RPC protocol, while binary-patching `Cursor.app` breaks on every IDE update;
- 🌐 **Risky Multi-Device & Team Sharing**: Sharing idle quota between a home workstation, laptop, or trusted teammate typically requires port forwarding, VPS proxies, or exposing raw session tokens.

👉 **Nexus solves all four locally**: automatic sticky account failover, zero-byte-patch dual-track Cursor Connect-RPC takeover, one-click CLI config injection with backups, scoped sub-keys with running-tab billing, and single-port HTTPS E2EE P2P mesh sharing.

---

## ✨ Key Features

### 1. 🔀 Unified Multi-Dialect Local Gateway
A single localhost port (default `127.0.0.1:8787`) translates seamlessly across **OpenAI Chat Completions**, **OpenAI Responses**, **Anthropic Messages** (including `count_tokens`), and **OpenAI Images**:
- Full support for SSE streaming, Thinking / Reasoning effort budgets, Prompt Caching (`cache_control`), and lossless cross-protocol tool-call sanitization;
- Hot-reloadable **local outbound proxy** (`HTTP / HTTPS / SOCKS5 / SOCKS5H`) with automatic loopback/LAN bypass—preserving Claude's native BoringSSL TLS ClientHello fingerprint even through proxies.

### 2. 🔄 Smart Account Pools, Session Stickiness & Auto-Relay
Group accounts into custom routing channels (`{channel}/{model}` prefix or default channel):
- **Sticky Relay, Not Naive Round-Robin**: Stays pinned to the active healthy account to maximize upstream prompt cache hits, failing over automatically on 429 or quota exhaustion with single-flight token refresh deduplication;
- **Native Account Switchers**: Built-in **Cursor Switch Book** (writes `state.vscdb` directly with isolated per-account machine IDs and instant backup/restore) and **Google Antigravity Switcher**.

<div align="center">
  <img src="docs/images/accounts.png" width="800" alt="Nexus Multi-Platform AI Account Pool & Live Quota Dashboard" style="border-radius: 8px;" />
</div>

### 3. 🎯 Zero-Patch Dual-Track Cursor IDE Gateway
Connect Cursor IDE without modifying a single byte of `Cursor.app` (no macOS App Management permission required; survives Cursor updates) via `--test-backend-url`, `nexusd cursor connect`, or cross-platform one-liners (macOS / Windows / Linux):
- **Track 1 · Native Cursor Pool Relay (`Cursor → Cursor`)**: Relays chat streams, model catalogs, `@Codebase` indexing, `⌘K`, FastApply, Tab completion, and MCP services through your local Cursor pool or remote E2EE Mesh node, stripping local placeholder/sub-key tokens and normalizing static device fingerprints;
- **Track 2 · External Models in Cursor Composer (`External Models → Cursor Agent`)**: Broadcasts Claude, ChatGPT, Kiro, Gemini 4, ZCode, or custom API models directly into Cursor's model picker and drives local terminal commands, file edits, search, IDE Lints, local MCP servers, and Plan mode over `AgentService/Run` and `RunSSE + BidiAppend`.

### 4. ⚡ One-Click Client Onboarding & Snapshot Restore
Automatically backs up client config files before injection and restores them in one click:
- **Claude Code**: Configures `~/.claude/settings.json` with primary + Opus / Sonnet / Haiku / Fable tier mappings;
- **Codex CLI**: Configures `~/.codex/config.toml`;
- **Cursor IDE**: Launches with zero-patch native takeover and optional cold-start shim (legacy CRSR bundle patch also supported; see [docs/CRSR.md](docs/CRSR.md));
- **OpenCode** / **Grok CLI** / **Pi** (`~/.pi/agent/models.json`) / **DeepSeek Harness (`dsh`)** out of the box.

<div align="center">
  <img src="docs/images/connect.png" width="800" alt="Nexus One-Click Client Injection & Mobile QR Connect" style="border-radius: 8px;" />
</div>

### 5. 🌐 Nexus Mesh: End-to-End Encrypted P2P Sharing
Lend idle channels to your other machines or trusted peers over an outbound reverse tunnel:
- **One-Time 16-Character Pairing Codes**: `NX-ABCD-EFGH-JKMN-PQRT` (valid 10 minutes, single-use), supporting concurrent multi-peer codes, live channel permission updates, and instant device revocation;
- **No Public IP, Single Port 443**: Establishes persistent tunnels via `HTTPS Upgrade: nexus-tunnel/2` and multiplexes full-duplex streams via `nexus-rpc/2`, traversing corporate firewalls and HTTP proxies;
- **Zero-Knowledge Blind Relay**: Payloads are end-to-end encrypted with pinned public keys (`Noise_X`). Raw upstream tokens never leave the lender's machine; the coordinator (`nexus-broker`) relays only ciphertext, and per-channel concurrency caps (1 / 2 / 4 / 8) protect local usage. See [docs/MESH.md](docs/MESH.md).

### 6. 🔑 Scoped Sub-Keys, Running-Tab Billing & Headless `nexusd` Server
- **Sub-Keys & Reconcilable Running Tab**: Mint multiple `nx-...` sub-keys with channel allowlists, USD spending caps, RPM limits, `0.01x–100x` per-channel rate multipliers, restricted self-service Web Admin login, one-click tab settlement, and exportable billing receipts;
- **Headless Daemon `nexusd` + Embedded Web Admin**: A single Rust binary serving the gateway (`:8787`), embedded Titanium-White Web Admin (`:8788`, mobile QR & PWA ready), and full CLI (`nexusd serve / accounts / channels / connect / mesh / cursor / service`) for Linux servers, Docker, NAS, or macOS `launchd`.

---

## 📊 Comparison with Open-Source Alternatives

| Capability | **Roviix Nexus** (`roviix/nexus`) | **LiteLLM / New-API** | **CLIProxyAPI** | **CC-Switch** |
| :--- | :---: | :---: | :---: | :---: |
| **Native Subscription Drivers** (ChatGPT, Claude, Cursor, Kiro, Antigravity, Grok, ZCode, Qoder, Gemini) | ✅ **9 native drivers + API Keys** | ⚠️ Primarily standard API keys | ✅ Selected CLI subscriptions | ⚠️ Local profile switching |
| **1-Click CLI Config Injection & Backup** (Claude Code, Codex, OpenCode, Pi, DSH) | ✅ **GUI + CLI backup & revert** | ❌ Manual config editing | ❌ Manual config editing | ✅ Desktop profile switcher |
| **Zero-Patch Cursor Native Relay + External Models in Composer Agent** | ✅ **Dual-track Connect-RPC** | ❌ No `agent.v1` bidi runtime | ❌ Not supported | ❌ Not supported |
| **E2EE P2P Cross-Device Sharing** (No public IP, tokens stay local) | ✅ **Built-in `Noise_X` Mesh** | ❌ Requires public VPS hosting | ❌ Requires port exposure | ❌ No gateway sharing |
| **Sub-Key Quota / RPM / Multipliers & Running-Tab Ledger** | ✅ **Built-in micro-USD ledger** | ✅ Heavy centralized multi-tenant DB | ⚠️ Basic static keys | ❌ None |
| **Footprint & Deployment** | ✅ **~18MB Tauri Desktop + `nexusd` binary** | ⚠️ Python / Go + external DB | ✅ Lightweight CLI | ✅ Lightweight desktop app |

---

## 🧩 Supported Ecosystem

| Upstream Platform | Auth / Import Method | Highlights |
| :--- | :--- | :--- |
| **ChatGPT (Codex)** | Browser OAuth / Batch Session JSON | Direct Codex backend, GPT-5 / GPT-6.1 chat, Responses API, and `gpt-image-2` generation |
| **Claude** | Web OAuth / Credential Import | Native Anthropic Messages, Thinking streams, Prompt Caching, BoringSSL TLS fingerprint |
| **Cursor** | OAuth / Refresh Token / `crsr_` Key | Native Connect-RPC pool relay, isolated machine-ID switcher, `RunGenerateImage` |
| **Kiro** | AWS SSO / CLI Token Import | Flagship coding models with high concurrency and cross-protocol tool translation |
| **Google Antigravity** | OAuth / Token Import + Switcher | Gemini 4 (Carbon / Neon / Argon) & Claude/GPT quota buckets + local IDE switcher |
| **Google Gemini Web** | Web Session Import | Native Gemini chat and web image generation bridge |
| **Grok (xAI)** | xAI Auth / Refresh Token | Long-context reasoning streams and Grok CLI integration |
| **ZCode (Zhipu GLM)** | Auto-reads `~/.zcode` / API Key | Separate Individual & Team quota pools, low-latency GLM coding models |
| **Qoder** | Personal Access Token (PAT) | Dedicated Global and CN regional endpoints |
| **Custom API Providers** | Custom Base URL + API Key | OpenRouter, DeepSeek, Kimi, SiliconFlow, or any OpenAI / Anthropic compatible endpoint |

**Downstream Clients**: Claude Code, Cursor IDE, Codex CLI, OpenCode, Grok CLI, Pi, DeepSeek Harness (`dsh`), Chatbox, Cherry Studio, NextChat, and official Python / TypeScript OpenAI & Anthropic SDKs.

---

## 🚀 Quick Start

### Option 1: Desktop App (macOS & Windows)
1. **Download & Install** from [GitHub Releases](https://github.com/roviix/nexus/releases/latest):
   - **macOS**: `Nexus_<version>_macOS_universal.dmg` (Universal binary for Apple Silicon & Intel)
   - **Windows**: `Nexus_<version>_Windows_x64-setup.exe` (64-bit NSIS installer)
2. **Add Accounts & Channels**: Sign in via OAuth or paste credentials under **Accounts**, then create a routing channel under **Channels**.
3. **Connect Your Tools**: Click **Connect** next to Claude Code / Cursor / Codex CLI under **Connect**, or call localhost directly:

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $NEXUS_GATEWAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-sonnet-4-5",
    "messages": [{"role": "user", "content": "Hello, Nexus!"}]
  }'
```

### Option 2: Headless Server `nexusd` (Linux / Docker / Remote Devbox)
Run both the unified gateway (`:8787`) and embedded Web Admin (`:8788`) as a single binary on Linux servers, Docker, or NAS:

```bash
# Start via Docker Compose (builds embedded Web Admin automatically)
docker compose -f deploy/docker-compose.server.yml up -d --build

# Or manage directly with nexusd CLI
nexusd serve --bind 127.0.0.1 --port 8787 --admin-port 8788
nexusd admin-token                       # Print Web Admin login token
nexusd service install                   # Install as systemd (Linux) or launchd (macOS) daemon
nexusd cursor connect --url http://127.0.0.1:8787 --shim
```

---

<details>
<summary>🛠️ Developer Guide: Building from Source & Architecture (Click to expand)</summary>

### Prerequisites
- **Node.js** >= 22
- **Rust** >= 1.85 stable (via `rustup`)
- **Tauri v2** platform prerequisites (see [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Build & Quality Gates
```bash
git clone https://github.com/roviix/nexus.git
cd nexus

# Run desktop app in hot-reload dev mode
cd apps/desktop && npm ci && npm run dev

# Build single-binary headless server (embeds dist-web automatically)
./scripts/build-server.sh

# Run full CI gates
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd apps/desktop && npm run build:vite && npm run build:web && npm test
```

### Repository Layout
```text
nexus/
├── Cargo.toml                  # Rust Workspace (22 member crates)
├── crates/
│   ├── nexus-core/             # Pure domain types, error codes, and time utilities
│   ├── nexus-store/            # SQLite WAL read/write pool, migrations, and activity log
│   ├── nexus-gateway/          # Multi-dialect gateway, dual-track Cursor Connect-RPC, sub-keys & relay
│   ├── nexus-server/           # Headless daemon nexusd, embedded Web Admin & full ops CLI
│   ├── nexus-mesh/             # Noise_X E2EE P2P sharing, reverse tunnel & blind relay nexus-broker
│   ├── nexus-connect/          # Config injection & backup for Claude Code / Codex / OpenCode / Pi / DSH
│   ├── nexus-cursor/           # Cursor discovery, state.vscdb, machine IDs & --test-backend-url takeover
│   ├── nexus-switcher/         # Standalone Cursor Switch Book & snapshot restore
│   ├── nexus-accounts/         # Cursor account pool, OAuth polling & billing/usage parser
│   └── nexus-*/                # Native upstream drivers (chatgpt, claude, kiro, antigravity, gemini-web, grok, zcode, qoder...)
├── apps/desktop/               # Tauri v2 desktop app (src/) & embedded Web Admin frontend (web-admin/)
├── deploy/                     # Docker, Caddy, and systemd deployment assets for nexusd & nexus-broker
└── docs/                       # Deep-dive design docs:
                                # ARCHITECTURE.md / MESH.md / CLOUD_DEPLOYMENT.md / CRSR.md / SAND.md
```

</details>

<details>
<summary>❓ Frequently Asked Questions (FAQ) (Click to expand)</summary>

### 1. Can I use my ChatGPT Plus, Claude Pro, or Kiro subscription inside Claude Code and Codex CLI?
Yes. Add your accounts under **Accounts** via browser OAuth or token paste, assign them to a channel under **Channels**, and click **Connect** for Claude Code or Codex CLI. Nexus handles OpenAI ↔ Anthropic translation, Thinking budgets, and automatic 429 failover locally.

### 2. Does Cursor takeover modify `Cursor.app` or break when Cursor updates?
No. The default zero-patch mode uses Cursor's official `--test-backend-url` flag combined with local Connect-RPC control-plane rewriting. It modifies zero bytes of `Cursor.app`, requires no macOS App Management permission, survives IDE updates, and detaches cleanly in one click.

### 3. Where are my credentials stored? Is anything uploaded to the cloud?
All credentials, tokens, and request logs live strictly inside a local SQLite database on your machine (`0700` / `0600` permissions on macOS/Linux; `%APPDATA%` user ACL on Windows). **There is no cloud account and zero telemetry.** When optional Mesh sharing is enabled, raw tokens still never leave the lender's device—only `Noise_X` end-to-end encrypted payloads traverse the blind relay.

### 4. How can I share idle subscription quota across my desktop, laptop, or trusted teammates?
You can either mint scoped `nx-...` **Sub-Keys** with USD spending limits and RPM caps on `nexusd`, or enable **Nexus Mesh** (no public IP required) to generate a one-time 16-character pairing code with per-channel concurrency limits and instant revocation.

### 5. Why does macOS show "unverified developer" or "Nexus is damaged and can't be opened"?
Open-source community builds use ad-hoc code signing without paid Apple Developer ID notarization. On macOS 13–15 / Apple Silicon, browser downloads carry the `com.apple.quarantine` attribute, which causes Gatekeeper to show **"Nexus is damaged and can't be opened"**. After dragging `Nexus.app` into `/Applications`, run:

```bash
xattr -cr /Applications/Nexus.app
```

You can also run `bash scripts/macos-fix-quarantine.sh` to clear quarantine and verify the code signature. Subsequent in-app updates verify signatures via Tauri's minisign updater key.

</details>

---

## 💬 AI Exploration & Community

Join conversations on [GitHub Discussions](https://github.com/roviix/nexus/discussions) or connect with our developer group to share LLM engineering practices, Claude Code & Cursor workflows, and Mesh setups:

<div align="center">
  <img src="docs/images/wechat_qr.jpg" width="220" alt="WeChat Community QR Code" style="border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.15);" />
  <p style="margin-top: 10px; font-size: 13.5px; color: #555;">
    Scan the WeChat QR code above (WeChat ID: <code>ouyzam</code>) with note <strong>AI</strong> or <strong>Nexus</strong> to join the community group.
  </p>
</div>

---

## ⚠️ Disclaimer

- Nexus is intended solely for personal study, technical research, and legitimate multi-device workflow orchestration.
- This software operates using authorized user sessions or client interfaces that you own. Users are solely responsible for complying with upstream Terms of Service; do not use it for automated abuse or unauthorized commercial resale.
- This project is independent and not affiliated with, endorsed by, or sponsored by OpenAI, Anthropic, Cursor (Anysphere), xAI, AWS, Google, or Zhipu AI.
- Distributed "AS IS" under the [MIT License](./LICENSE), without warranty of any kind.

---

## 📄 License

Licensed under the [MIT License](./LICENSE). If Nexus streamlines your daily AI coding workflow, please consider giving the repo a **Star ⭐**!
