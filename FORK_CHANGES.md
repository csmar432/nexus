# Fork & Migration Changelog (`csmar432/nexus`)

## Upstream Origin & Attribution

- **Upstream Repository**: [roviix/nexus](https://github.com/roviix/nexus)
- **Upstream Baseline**: [`v0.10.2`](https://github.com/roviix/nexus/releases/tag/v0.10.2) (`85f3228`, synced 100% with latest `upstream/main`)
- **License**: MIT (unchanged; original copyright and attribution in [`LICENSE`](./LICENSE) are fully preserved)
- **Purpose of this Public Fork**: Maintain a ready-to-build `main` branch that **fully preserves all upstream `v0.10.1` / `v0.10.2` improvements** while cleanly fusing our 7 community PRs and cross-platform / `nexusd` Web Admin compatibility fixes.

---

## Upstream `v0.10.1`–`v0.10.2` Improvements Fully Fused

All recent upstream enhancements from `roviix/nexus` are intact on `main`:

- **Grok Build & Cursor Dual-Brand Adaptation (`v0.10.2`)**: Automatic detection of both `Grok Build` and `Cursor` across macOS / Windows / Linux (picking the newest `product.json` version and most recently written `state.vscdb`), dynamic `grok-build://` & `cursor://` URL protocols, `--test-backend-url` dual-shim zero-patch takeover, Remote-SSH `~/.grok-build-server` support, and `grok-4.7-build-fast` model catalog/pricing.
- **The X Subscription Mixed-Pool Anti-Overdraft Routing (`v0.10.2`)**: Distinguishes X Subscription (weekly shared pool + prepaid credits) vs. legacy Cursor monthly dual-bucket plans, preferring legacy included API quota for third-party models (`claude*` / `gemini*` / `gpt*`) without blocking X-only pools.
- **SpaceXSI Auth & Lightweight Request Stream (`v0.10.2`)**: Supports `<uuid>::<jwt>` SpaceXSI/xAI OIDC sessions, Brave/Chromium incognito OAuth launch, `gateway_recent_usage` visibility-aware polling, and offline request history review.
- **Universal JSON Bundles, `nexusd` Zero-Restart UX & Protocol Alignment (`v0.10.1`)**: Auto-sniffing JSON import/export across desktop & `nexusd` CLI/Web Admin, ChatGPT `Noise_X` E2EE Mesh tunneling, Antigravity `v1internal` stack, and ISO/IEC 18004 QR LAN connect.

---

## Integrated Custom Changes & Compatibility Fixes (on top of `roviix/nexus@v0.10.2`)

| # | Upstream PR | Branch / Commit | Summary of Changes & Compatibility Notes |
|---|---|---|---|
| 1 | [roviix/nexus#25](https://github.com/roviix/nexus/pull/25) | `feat/grok-build-hot-fallback` (`6c34328`) | **Grok Build v3.32+ Hot-to-Cold Auto-Fallback & Bundle ID Perms Fix**: Grok Build v3.32.25+ rejects `cursor://cursorAuth?route=login&accessToken=...` deep links via the `Opf` gate (`reason: "carries-tokens"`). When hot-switch detects no `state.vscdb` update within 4 seconds, it automatically falls back to `switch_cold` (graceful quit → SQLite write → machine ID rotation → relaunch) and uses Bundle ID (`com.todesktop.230313mzl4w4u92`) in macOS `tccutil`/permissions probes. Works seamlessly on top of `v0.10.2` dual-brand detection. |
| 2 | [roviix/nexus#18](https://github.com/roviix/nexus/pull/18) | `fix/macos-signing` (`8d9a484`) | **macOS Ad-Hoc Signing, Notarization & Quarantine Fix**: Disables `hardenedRuntime` for unsigned ad-hoc macOS builds so `Nexus.app` launches without Gatekeeper/dyld crashes, verifies DMG signatures in CI, and adds `scripts/macos-fix-quarantine.sh` + documentation. |
| 3 | [roviix/nexus#19](https://github.com/roviix/nexus/pull/19) | `feat/codex-antigravity-json-export` (`d6d902d`) | **Codex & Antigravity JSON Credential Export**: Extends `v0.10.1` universal bundle export with one-click single/batch export of Codex (`auth.json`) and Antigravity (`cliproxy`) JSON formats across desktop UI and `nexusd`. |
| 4 | [roviix/nexus#20](https://github.com/roviix/nexus/pull/20) | `feat/account-proxy-nodes` (`9f70fd9`) + `nexusd` RPC parity | **Account-Level Proxy Node Pool (Desktop + `nexusd` Web Admin)**: Adds a managed outbound proxy node pool with per-account proxy binding and balanced automatic node assignment across `nexus-store`, `nexus-gateway`, desktop Tauri IPC, **and `nexus-server` (`nexusd`) Web Admin RPC**. |
| 5 | [roviix/nexus#21](https://github.com/roviix/nexus/pull/21) | `feat/windows-grokbot-inject` (`331270d`) | **Windows Grok Bot Injection Support**: Completes Windows support in `nexus-grokbot` using DPAPI + AES-256-GCM credential handling and native Windows process lifecycle management (coexisting cleanly with macOS Grok Bot & `v0.10.2` Grok Build IDE). |
| 6 | [roviix/nexus#22](https://github.com/roviix/nexus/pull/22) | `feat/workbuddy-codearts-providers` (`a4ca46f`) | **WorkBuddy & Huawei Cloud CodeArts Native Providers**: Adds `ApiFormat::Workbuddy` and `ApiFormat::Codearts` native provider adapters across `nexus-store`, `nexus-gateway`, `nexus-server`, and desktop UI. |
| 7 | [roviix/nexus#23](https://github.com/roviix/nexus/pull/23) | `feat/doubao-provider` (`5fea649`) | **Doubao Web Work-Mode Native Provider**: Adds `ApiFormat::Doubao` native provider adapter (inspired by `yyydsz/doubao2api`), conflict-resolved and coexisting cleanly with PR #22 (`Workbuddy` / `Codearts`) across Rust & TypeScript. |
| 8 | Fork Enhancement | `main` (`codex-switcher`) | **Codex CLI / Desktop Safe Account Switcher (`crates/nexus-chatgpt/src/switcher.rs`)**: Pre-switch singleflight OAuth token refresh, per-account fixed 3-UUID machine IDs (`~/.codex/installation_id` + Codex Desktop `.codex-tpp-local-executor-installation-id` & `.profile`), immutable factory original snapshot + 20-slot rolling backups + one-click restore, atomic `0o600` writes, stale `models_cache.json` cleanup, wired across Desktop Tauri, `nexusd` RPC, and `ChatGptDrawer.tsx`. |

---

## Syncing with Upstream

To pull future releases from `roviix/nexus` into this fork:

```bash
git remote add upstream https://github.com/roviix/nexus.git
git fetch upstream --tags
git merge upstream/main
```
