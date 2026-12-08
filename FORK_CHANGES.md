# Fork & Migration Changelog (`csmar432/nexus`)

## Upstream Origin & Attribution

- **Upstream Repository**: [roviix/nexus](https://github.com/roviix/nexus)
- **Upstream Baseline**: [`v0.10.2`](https://github.com/roviix/nexus/releases/tag/v0.10.2) (`85f3228`)
- **License**: MIT (unchanged; original copyright and attribution in [`LICENSE`](./LICENSE) are fully preserved)
- **Purpose of this Public Fork**: Maintain a ready-to-build `main` branch that tracks upstream `roviix/nexus` while integrating our pending community PRs—especially **Grok Build v3.32+** desktop switching compatibility, macOS ad-hoc signing fixes, account-level proxy pools, Windows Grok Bot injection, JSON export, and additional native providers.

---

## Integrated Custom Changes (on top of `roviix/nexus@v0.10.2`)

| # | Upstream PR | Branch / Commit | Summary of Changes |
|---|---|---|---|
| 1 | [roviix/nexus#25](https://github.com/roviix/nexus/pull/25) | `feat/grok-build-hot-fallback` (`6c34328`) | **Grok Build v3.32+ Hot-to-Cold Auto-Fallback & Bundle ID Perms Fix**: Grok Build v3.32.25+ rejects `cursor://cursorAuth?route=login&accessToken=...` deep links via the `Opf` gate (`reason: "carries-tokens"`). When hot-switch detects no `state.vscdb` update within 4 seconds, it automatically falls back to `switch_cold` (graceful quit → SQLite write → machine ID rotation → relaunch) and uses Bundle ID (`com.todesktop.230313mzl4w4u92`) in macOS `tccutil`/permissions probes. |
| 2 | [roviix/nexus#18](https://github.com/roviix/nexus/pull/18) | `fix/macos-signing` (`8d9a484`) | **macOS Ad-Hoc Signing, Notarization & Quarantine Fix**: Disables `hardenedRuntime` for unsigned ad-hoc macOS builds so `Nexus.app` launches without Gatekeeper/dyld crashes, verifies DMG signatures in CI, and adds `scripts/macos-fix-quarantine.sh` + documentation. |
| 3 | [roviix/nexus#19](https://github.com/roviix/nexus/pull/19) | `feat/codex-antigravity-json-export` (`d6d902d`) | **Codex & Antigravity JSON Credential Export**: Adds one-click export of Codex (`auth.json`) and Antigravity (`cliproxy`) JSON credentials in desktop UI and `nexusd`. |
| 4 | [roviix/nexus#20](https://github.com/roviix/nexus/pull/20) | `feat/account-proxy-nodes` (`9f70fd9`) | **Account-Level Proxy Node Pool**: Adds a managed outbound proxy node pool with per-account proxy binding and balanced automatic node assignment across `nexus-store`, `nexus-gateway`, and the desktop/web UI. |
| 5 | [roviix/nexus#21](https://github.com/roviix/nexus/pull/21) | `feat/windows-grokbot-inject` (`331270d`) | **Windows Grok Bot Injection Support**: Completes Windows support in `nexus-grokbot` using DPAPI + AES-256-GCM credential handling and native Windows process lifecycle management. |
| 6 | [roviix/nexus#22](https://github.com/roviix/nexus/pull/22) | `feat/workbuddy-codearts-providers` (`a4ca46f`) | **WorkBuddy & Huawei Cloud CodeArts Native Providers**: Adds `ApiFormat::Workbuddy` and `ApiFormat::Codearts` native provider adapters across `nexus-store`, `nexus-gateway`, `nexus-server`, and desktop UI. |
| 7 | [roviix/nexus#23](https://github.com/roviix/nexus/pull/23) | `feat/doubao-provider` (`5fea649`) | **Doubao Web Work-Mode Native Provider**: Adds `ApiFormat::Doubao` native provider adapter (inspired by `yyydsz/doubao2api`) cleanly integrated alongside PR #22. |

---

## Syncing with Upstream

To pull future releases from `roviix/nexus` into this fork:

```bash
git remote add upstream https://github.com/roviix/nexus.git
git fetch upstream --tags
git merge upstream/main
```
