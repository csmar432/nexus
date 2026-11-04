import { useEffect, useMemo, useState } from "react";
import {
  channelOfModel,
  defaultChannelOf,
  localChannels,
  modelsOf,
  usableCandidate,
  type LocalChannel,
} from "../gateway/channels";
import { cleanPairingInput, normalizePairingCode, pairingProgress } from "../gateway/pairing";
import {
  gateway as gatewayApi,
  meshGeneratePairingCode,
  meshGetStatus,
  meshPairDevice,
  meshRevokeAuthorizedPeer,
  meshSetSharing,
  meshUnpairDevice,
  meshUpdateHostChannel,
} from "../ipc/api";
import type { HostChannel, MeshPeer, MeshStatus, PairingCodeInfo } from "../ipc/types";
import { ChannelLogo } from "../relay/ChannelPicker";
import { useRelay } from "../relay/useRelay";
import { go, type AccountPlatform, type Route } from "../shell/nav";
import { Icon, Modal } from "../ui/primitives";
import { ChannelEditor, platformLabel, type EditorTarget } from "./channels/ChannelEditor";
import "./channels/channels.css";

export function ChannelsPage({
  route,
  onGo,
}: {
  route: Route;
  onGo: (r: Route) => void;
}) {
  useEffect(() => {
    // 「号池」以前就是某个平台的账号页；现在通道是用户建的，号在通道里挑——Cursor 的号池仍在账号页，
    // 别的打开这条通道的编辑框（见 ChannelsMainView 里对 `sub=pool` / `sub=edit` 的处理）。
    if (route.sub === "pool" && (!route.channel || route.channel === "cursor")) {
      onGo(go("accounts", { platform: "cursor" }));
    } else if (route.sub === "models") {
      onGo(go("models", { channel: route.channel || "cursor" }));
    }
  }, [route.sub, route.channel, onGo]);

  return <ChannelsMainView route={route} onGo={onGo} />;
}

function ChannelsMainView({
  route,
  onGo,
}: {
  route: Route;
  onGo: (r: Route) => void;
}) {
  const relay = useRelay({ catalogs: true });
  const [meshStatus, setMeshStatus] = useState<MeshStatus | null>(null);
  const [loadingMesh, setLoadingMesh] = useState<boolean>(true);
  const [filter, setFilter] = useState<"all" | "local" | "remote" | "shared">("all");
  const [search, setSearch] = useState<string>(route.sub ? "" : route.channel ?? "");

  useEffect(() => {
    if (route.channel && !route.sub) {
      setSearch(route.channel);
    }
  }, [route.channel, route.sub]);

  // Mesh Modals state
  const [connectModalOpen, setConnectModalOpen] = useState<boolean>(false);
  const [sharingModalChannel, setSharingModalChannel] = useState<LocalChannel | null>(null);
  const [activeInvite, setActiveInvite] = useState<PairingCodeInfo | null>(null);
  const [inviteSecondsLeft, setInviteSecondsLeft] = useState<number>(600);

  // 新建 / 编辑通道：选平台 → 起名字和前缀 → 挑号。通道是用户建的，同一个平台可以建好几条。
  const [editor, setEditor] = useState<EditorTarget | null>(null);

  // Pairing form
  const [pairCode, setPairCode] = useState<string>("");
  const [pairAlias, setPairAlias] = useState<string>("");
  const [pairingBusy, setPairingBusy] = useState<boolean>(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  // Sharing form
  const [shareConcurrency, setShareConcurrency] = useState<number>(2);
  const [sharingBusy, setSharingBusy] = useState<boolean>(false);
  const [copiedInvite, setCopiedInvite] = useState<boolean>(false);

  // Action status message
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  async function loadMesh() {
    setLoadingMesh(true);
    try {
      const s = await meshGetStatus();
      setMeshStatus(s);
    } catch {
    } finally {
      setLoadingMesh(false);
    }
  }

  useEffect(() => {
    void loadMesh();
    const timer = setInterval(() => {
      void loadMesh();
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  // Countdown timer for active invite
  useEffect(() => {
    if (!activeInvite) return;
    const interval = setInterval(() => {
      const now = Math.floor(Date.now() / 1000);
      const left = Math.max(0, activeInvite.expires_at - now);
      setInviteSecondsLeft(left);
    }, 1000);
    return () => clearInterval(interval);
  }, [activeInvite]);

  // Notice auto-dismiss
  useEffect(() => {
    if (!actionNotice) return;
    const t = setTimeout(() => setActionNotice(null), 3500);
    return () => clearTimeout(t);
  }, [actionNotice]);

  const peers: MeshPeer[] = useMemo(
    () => meshStatus?.peers ?? [],
    [meshStatus?.peers],
  );

  const locals = useMemo(
    () => localChannels(relay.gateway, relay.local, peers),
    [relay.gateway, relay.local, peers],
  );

  // 设置里写的默认通道。它可能已经被删了：那样谁都不标「默认」，页面顶上提示去另设一条。
  const defaultInfo = useMemo(() => defaultChannelOf(relay.gateway, locals), [relay.gateway, locals]);
  const defaultId = defaultInfo.id;

  /** 关掉编辑框；是从别的页面带着 `?sub=…` 打开的，顺手把地址收回来，刷新页面不会再弹。 */
  function closeEditor() {
    setEditor(null);
    if (route.sub === "new" || route.sub === "edit" || route.sub === "pool") onGo(go("channels"));
  }

  // 从别的页面带着 `?sub=new&channel=<平台>` / `?sub=edit&channel=<通道>` 过来：直接打开编辑框。
  useEffect(() => {
    if (!relay.gateway) return;
    if (route.sub === "new") {
      setEditor({ mode: "create", platform: route.channel ?? null });
    } else if ((route.sub === "edit" || route.sub === "pool") && route.channel) {
      const ch = locals.find((c) => c.id === route.channel && c.kind !== "mesh" && c.id !== "cursor");
      if (ch) setEditor({ mode: "edit", channel: ch });
      else if (route.sub === "pool") onGo(go("accounts", { platform: route.channel as AccountPlatform }));
    }
    // 只在地址变了时打开一次；之后关不关归用户。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.sub, route.channel, Boolean(relay.gateway)]);

  const sharedHostChannels = useMemo(
    () => (meshStatus?.host_channels ?? []).filter((h) => h.enabled),
    [meshStatus?.host_channels],
  );

  async function handleSetDefault(id: string) {
    try {
      await gatewayApi.updateSettings({ defaultChannel: id });
      setActionNotice("已设为默认通道");
      await relay.reload();
    } catch (e: any) {
      setActionNotice(`设置失败：${e?.message ?? e}`);
    }
  }

  // Open sharing modal with TWO-STAGE state machine
  function openShareModal(ch: LocalChannel) {
    const existing = (meshStatus?.host_channels ?? []).find(
      (h) => h.channel_id === ch.id,
    );
    const concurrency = existing ? existing.max_concurrency : 2;
    setShareConcurrency(concurrency);
    setSharingModalChannel(ch);
    setCopiedInvite(false);
    setActiveInvite(null); // 两段式：点开时不生成配对码，由用户显式点击
  }

  // Stage 1 -> Stage 2: Explicit confirmation to share and generate code
  async function handleActivateShare() {
    if (!sharingModalChannel) return;
    setSharingBusy(true);
    try {
      const cleanModels = modelsOf(sharingModalChannel).map((m) => {
        const idx = m.indexOf("/");
        return idx >= 0 ? m.slice(idx + 1) : m;
      });
      if (cleanModels.length === 0) {
        throw new Error("这条通道还没有可出借的模型");
      }
      const hostChannel: HostChannel = {
        channel_id: sharingModalChannel.id,
        label: sharingModalChannel.label,
        tier: "tier1_local",
        enabled: true,
        max_concurrency: shareConcurrency,
        allowed_models: cleanModels,
      };
      await meshUpdateHostChannel(hostChannel);
      await meshSetSharing(true);
      await loadMesh();
      const invite = await meshGeneratePairingCode();
      setActiveInvite(invite);
      setInviteSecondsLeft(600);
      setActionNotice(`已开始出借「${sharingModalChannel.label}」`);
    } catch (e: any) {
      setActionNotice(`生成配对码失败：${e?.message ?? e}`);
    } finally {
      setSharingBusy(false);
    }
  }

  // Stop sharing
  async function handleStopShare() {
    if (!sharingModalChannel) return;
    setSharingBusy(true);
    try {
      await meshUpdateHostChannel({
        channel_id: sharingModalChannel.id,
        label: sharingModalChannel.label,
        tier: "tier1_local",
        enabled: false,
        max_concurrency: shareConcurrency,
        allowed_models: [],
      });
      await loadMesh();
      setActiveInvite(null);
      setActionNotice(`已停止出借「${sharingModalChannel.label}」`);
    } catch (e: any) {
      setActionNotice(`停止失败：${e?.message ?? e}`);
    } finally {
      setSharingBusy(false);
    }
  }

  // Connect remote peer
  async function handlePairRemote() {
    const code = normalizePairingCode(pairCode);
    if (!code) {
      setPairingError("配对码应为 16 位，形如 NX-ABCD-EFGH-JKMN-PQRT");
      return;
    }
    setPairingBusy(true);
    setPairingError(null);
    try {
      await meshPairDevice(code, pairAlias.trim() || undefined);
      setConnectModalOpen(false);
      setPairCode("");
      setPairAlias("");
      await loadMesh();
      await relay.reload();
      setActionNotice("已连接");
    } catch (e: any) {
      setPairingError(e?.message ?? "连接失败：配对码可能已过期或已被使用");
    } finally {
      setPairingBusy(false);
    }
  }

  // 撤销一台使用方设备的授权（出借方）
  async function handleRevokeAuthorized(pubkey: string, name: string) {
    try {
      await meshRevokeAuthorizedPeer(pubkey);
      await loadMesh();
      setActionNotice(`已撤销「${name}」的授权`);
    } catch (e: any) {
      setActionNotice(`撤销失败：${e?.message ?? e}`);
    }
  }

  // Unpair remote peer
  async function handleUnpairPeer(nodeId: string) {
    try {
      await meshUnpairDevice(nodeId);
      await loadMesh();
      await relay.reload();
      setActionNotice("已断开");
    } catch (e: any) {
      setActionNotice(`操作失败：${e?.message ?? e}`);
    }
  }

  // Filter channels
  const query = search.trim().toLowerCase();

  // 用户建的通道一律列出来——建了就在，删了才没。Cursor 不是建出来的：它的号池里放了号才露面
  // （对话中转已经停用，留着它只为生图和老路由）。它还是默认通道时，顶上会提示另设一条。
  const actualLocals = useMemo(
    () =>
      locals.filter((c) => {
        if (c.kind === "mesh") return false;
        if (c.id !== "cursor") return true;
        return c.lane.candidates.length + c.lane.missing.length > 0;
      }),
    [locals],
  );
  const userChannelCount = useMemo(() => actualLocals.filter((c) => c.id !== "cursor").length, [actualLocals]);
  /** 默认通道还是出厂的 Cursor：它的对话中转已经停用，裸名请求会被拒。有了自己的通道才提这一句。 */
  const defaultIsDeadCursor = Boolean(
    defaultInfo.channel?.id === "cursor" && defaultInfo.channel.unavailableReason && userChannelCount > 0,
  );

  const searchLocals = useMemo(() => {
    if (!query) return actualLocals;
    return actualLocals.filter((ch) => {
      const matchName = ch.label.toLowerCase().includes(query) || ch.id.toLowerCase().includes(query);
      const matchVendor =
        ch.vendor.toLowerCase().includes(query) ||
        ch.platform.toLowerCase().includes(query) ||
        platformLabel(ch.platform).toLowerCase().includes(query);
      const matchModels = modelsOf(ch).some((m) => m.toLowerCase().includes(query));
      return matchName || matchVendor || matchModels;
    });
  }, [actualLocals, query]);

  const searchPeers = useMemo(() => {
    if (!query) return peers;
    return peers.filter((p) => {
      const matchName = p.device_name.toLowerCase().includes(query) || p.node_id.toLowerCase().includes(query);
      const matchModels = p.remote_models.some((m) => m.toLowerCase().includes(query));
      return matchName || matchModels;
    });
  }, [peers, query]);

  const filteredLocals = useMemo(() => {
    if (filter === "remote") return [];
    if (filter === "shared") {
      return searchLocals.filter((ch) => sharedHostChannels.some((h) => h.channel_id === ch.id));
    }
    return searchLocals;
  }, [searchLocals, filter, sharedHostChannels]);

  const filteredPeers = useMemo(() => {
    if (filter === "local" || filter === "shared") return [];
    return searchPeers;
  }, [searchPeers, filter]);

  const sharedMatchesCount = useMemo(() => {
    return searchLocals.filter((ch) => sharedHostChannels.some((h) => h.channel_id === ch.id)).length;
  }, [searchLocals, sharedHostChannels]);

  // 计算各通道实际供能的具体客户端软件
  const poweringMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const routes = relay.gateway?.routes ?? {};
    const clientNames: Record<string, string> = {
      cursor: "Cursor IDE",
      claude: "Claude Code",
      codex: "Codex CLI",
      opencode: "OpenCode",
      grok: "Grok CLI",
      pi: "Pi",
      dsh: "DeepSeek Harness",
    };
    for (const [tool, r] of Object.entries(routes)) {
      if (!r?.model) continue;
      const toolName = clientNames[tool] || tool;
      // 前缀按通道自己报的认：别名（codex/、xai/）落到这个平台排在最前的那条，Mesh 节点按设备名。
      const slash = r.model.indexOf("/");
      let chId = slash > 0 ? channelOfModel(locals, r.model) : defaultId;
      const peerMatch = peers.find((p) => p.device_name.toLowerCase() === chId.toLowerCase() || p.node_id === chId);
      if (peerMatch) chId = peerMatch.device_name.toLowerCase();
      const list = map.get(chId) ?? [];
      if (!list.includes(toolName)) list.push(toolName);
      map.set(chId, list);
    }
    return map;
  }, [relay.gateway?.routes, defaultId, peers, locals]);

  const authorized = meshStatus?.authorized_peers ?? [];
  const refreshing = relay.loading || loadingMesh;

  async function copyInvite(code: string) {
    await navigator.clipboard.writeText(code).catch(() => {});
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  }

  return (
    <div className="chn">
      {actionNotice ? (
        <div className="chn-toast" role="status">
          <Icon name="check" size={13} />
          <span>{actionNotice}</span>
        </div>
      ) : null}

      {/* 一行：筛选在左，搜索与动作在右。主动作只有「新建通道」一枚墨色键。 */}
      <div className="chn-bar">
        <div className="ti-tabs" role="tablist" aria-label="筛选">
          {(
            [
              ["all", "全部", searchLocals.length + searchPeers.length],
              ["local", "本地", searchLocals.length],
              ["remote", "远端", searchPeers.length],
              ["shared", "出借中", sharedMatchesCount],
            ] as const
          ).map(([id, label, n]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              className={`ti-tab${filter === id ? " is-active" : ""}`}
              onClick={() => setFilter(id)}
            >
              {label}
              <span className="ti-tab-n">{n}</span>
            </button>
          ))}
        </div>
        {/* 右边这一组整体换行：窗口窄到放不下时一起掉到第二行、仍然靠右，不会拆成两截。 */}
        <div className="chn-actions">
          <label className="ti-search chn-search">
            <Icon name="search" size={13} />
            <input
              value={search}
              placeholder="搜索通道或模型"
              spellCheck={false}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setSearch("");
              }}
            />
            {search ? (
              <button type="button" className="ti-search-x" onClick={() => setSearch("")} aria-label="清空">
                <Icon name="close" size={10} />
              </button>
            ) : null}
          </label>
          <button
            type="button"
            className="ti-key"
            onClick={() => {
              setPairCode("");
              setPairAlias("");
              setPairingError(null);
              setConnectModalOpen(true);
            }}
          >
            <Icon name="mesh" size={14} />
            接入 Mesh
          </button>
          <button type="button" className="ti-key is-ink" onClick={() => setEditor({ mode: "create" })}>
            <Icon name="plus" size={14} />
            新建通道
          </button>
          <button
            type="button"
            className="ti-key is-icon tip-end"
            disabled={refreshing}
            onClick={() => {
              void relay.reload();
              void loadMesh();
            }}
            aria-label="刷新"
            data-tip="刷新"
          >
            <Icon name="refresh" size={14} className={refreshing ? "is-spinning" : undefined} />
          </button>
        </div>
      </div>

      {/* 默认通道被删了、或还是停用了的 Cursor：没写前缀的请求会被拒，提醒一句去另设一条。
          一条通道都没有时不提：下面的空状态就是让人去建，建好的第一条自动成为默认。 */}
      {relay.gateway && !defaultInfo.channel && defaultId !== "mesh" && userChannelCount > 0 ? (
        <div className="chn-banner" role="status">
          <Icon name="alert" size={14} />
          <span>
            默认通道 <span className="mono">{defaultId}/</span> 已经不在了：没写前缀的请求现在会被拒绝。在下面挑一条通道「设为默认」。
          </span>
        </div>
      ) : defaultIsDeadCursor ? (
        <div className="chn-banner" role="status">
          <Icon name="alert" size={14} />
          <span>默认通道还是 Cursor，它的对话中转已经停用：没写前缀的请求会被拒绝。在下面挑一条通道「设为默认」。</span>
        </div>
      ) : null}

      {/* 出借：只有在出借、或有设备被授权时才出现。 */}
      {sharedHostChannels.length > 0 || authorized.length > 0 ? (
        <section className="chn-lend" aria-label="Mesh 出借">
          <header className="chn-lend-head">
            <span className="chn-lend-title">
              <Icon name="mesh" size={14} />
              Mesh 出借
            </span>
            {meshStatus?.connected ? (
              <span className="chn-state is-ok" title="出借隧道已连上协调服务器">
                {meshStatus.tunnel_encrypted ? "已连接 · TLS" : "已连接 · 明文（仅调试）"}
              </span>
            ) : (
              <span className={`chn-state${meshStatus?.tunnel_error ? " is-bad" : ""}`} title={meshStatus?.tunnel_error ?? undefined}>
                {meshStatus?.tunnel_error ? "未连接" : "连接中…"}
              </span>
            )}
            <span className="grow" />
            <span className="chn-fp" title="本机设备指纹：对方设备上显示的是同一串，可以用来核对">
              本机指纹 <span className="mono">{meshStatus?.fingerprint}</span>
            </span>
          </header>
          {!meshStatus?.connected && meshStatus?.tunnel_error ? <p className="chn-lend-err">{meshStatus.tunnel_error}</p> : null}
          {authorized.length > 0 ? (
            <ul className="chn-lend-list" aria-label="已授权的设备">
              {authorized.map((ap) => (
                <li key={ap.pubkey} className="chn-lend-row">
                  <span className="chn-lend-name truncate" title={ap.device_name}>
                    {ap.device_name || "未命名设备"}
                  </span>
                  <span className="chn-lend-fp mono" title="对方设备的公钥指纹">
                    {ap.fingerprint}
                  </span>
                  <span className="grow" />
                  <span className="chn-lend-meta">
                    {ap.channels.length > 0 ? ap.channels.join("、") : "无可用通道"}
                    {" · "}
                    {ap.last_seen_at > 0 ? relTime(ap.last_seen_at) : "尚未使用"}
                  </span>
                  <button
                    type="button"
                    className="ti-key is-sm is-quiet is-danger"
                    onClick={() => void handleRevokeAuthorized(ap.pubkey, ap.device_name || "该设备")}
                    title="撤销后，这台设备的下一个请求会被拒绝"
                  >
                    撤销授权
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <div className="chn-grid">
        {/* 远端设备：接进来的 Mesh 节点。 */}
        {filteredPeers.map((peer) => {
          const prefix = peer.device_name.toLowerCase();
          const clients = poweringMap.get(prefix) ?? poweringMap.get(peer.node_id) ?? [];
          // 节点 id 自己就带 node_ 前缀，再拼一次就成了 node_node_xxx。
          const node = peer.fingerprint ? peer.fingerprint.split("-").slice(0, 3).join("-") : `node_${peer.node_id.replace(/^node_/, "").slice(0, 8)}`;
          return (
            <article key={peer.node_id} className="chn-card">
              <header className="chn-card-head">
                <span className="chn-logo is-peer" aria-hidden>
                  <Icon name="mesh" size={16} />
                </span>
                <div className="chn-names">
                  <span className="chn-name truncate" title={peer.device_name}>
                    {peer.device_name}
                  </span>
                  <span className="chn-prefix mono truncate" title={`${prefix}/*`}>
                    {prefix}/*
                  </span>
                </div>
                <div className="chn-badges">
                  {peer.pubkey ? (
                    <span className="chn-badge is-icon" aria-label="端到端加密" data-tip="端到端加密">
                      <Icon name="lock" size={11} />
                    </span>
                  ) : null}
                  {peer.latency_ms > 0 ? <span className="chn-badge is-ok mono">{peer.latency_ms} ms</span> : null}
                </div>
              </header>
              <div className="chn-stats">
                <div className="chn-stat" title={`节点 ${peer.node_id}${peer.fingerprint ? `\n公钥指纹 ${peer.fingerprint}` : ""}`}>
                  <span className="chn-stat-k">{peer.fingerprint ? "公钥指纹" : "节点"}</span>
                  <span className="chn-stat-v mono">{node}</span>
                </div>
                <button type="button" className="chn-stat is-link" onClick={() => onGo(go("models", { channel: prefix }))}>
                  <span className="chn-stat-k">模型</span>
                  <span className="chn-stat-v">
                    {peer.remote_models.length > 0 ? `${peer.remote_models.length} 个` : "待同步"}
                    <Icon name="chevron" size={11} className="chn-stat-go" />
                  </span>
                </button>
              </div>
              <footer className="chn-card-foot">
                <Clients list={clients} />
                <button
                  type="button"
                  className="ti-key is-sm is-quiet is-danger"
                  onClick={() => void handleUnpairPeer(peer.node_id)}
                  title="断开与这台设备的连接"
                >
                  断开
                </button>
              </footer>
            </article>
          );
        })}

        {/* 本地通道：用户建的（某个平台 + 挑进来的号），以及 Cursor。 */}
        {filteredLocals.map((ch) => {
          const isDefault = ch.id === defaultId;
          const isCursor = ch.id === "cursor";
          const allModels = modelsOf(ch);
          const isShared = sharedHostChannels.some((h) => h.channel_id === ch.id);
          const prefix = ch.prefixes[0]?.replace(/\/$/, "") || ch.id;
          const aliases = ch.prefixes.slice(1).map((p) => p.replace(/\/$/, ""));
          // 号数按挑进来的算（含暂停、掉登录、删掉的），能用的按接力队里的算。
          const total = isCursor ? ch.lane.candidates.length : Math.max(ch.members.length, ch.lane.candidates.length);
          const ready = ch.lane.candidates.filter(usableCandidate).length;
          const tone = total === 0 ? "is-off" : ready === 0 ? "is-bad" : ready < total ? "is-warn" : "is-ok";
          const unit = ch.platform === "provider" ? "家" : "个";
          const platformName = platformLabel(ch.platform);
          const openEditor = () => setEditor({ mode: "edit", channel: ch });
          return (
            <article key={ch.id} className={`chn-card${isDefault ? " is-default" : ""}`}>
              <header className="chn-card-head">
                <span className="chn-logo" aria-hidden>
                  <ChannelLogo id={ch.platform} size={18} />
                </span>
                <div className="chn-names">
                  <span className="chn-name truncate">{ch.label}</span>
                  <span
                    className="chn-prefix mono truncate"
                    title={isCursor ? "原生直通" : aliases.length ? `也认 ${aliases.map((a) => `${a}/`).join("、")}` : undefined}
                  >
                    {prefix}/*{!isCursor && platformName.toLowerCase() !== ch.label.toLowerCase() ? ` · ${platformName}` : ""}
                  </span>
                </div>
                {/* 「设为默认」排在最前：它平时是透明的，排在后面会把看得见的徽记从右边缘推开。 */}
                <div className="chn-badges">
                  {isDefault ? null : ch.id !== "cursor" ? (
                    <button type="button" className="chn-set-default" onClick={() => void handleSetDefault(ch.id)} title="裸模型名、没写前缀的请求走这条通道">
                      设为默认
                    </button>
                  ) : null}
                  {isShared ? <span className="chn-badge">出借中</span> : null}
                  {isDefault ? (
                    <span className="chn-badge is-accent" title="裸模型名、没写前缀的请求走这条通道">
                      默认
                    </span>
                  ) : null}
                  {!isCursor ? (
                    <button type="button" className="chn-card-edit" onClick={openEditor} aria-label={`编辑 ${ch.label}`} data-tip="编辑">
                      <Icon name="pencil" size={12} />
                    </button>
                  ) : null}
                </div>
              </header>
              <div className="chn-stats">
                <button
                  type="button"
                  className="chn-stat is-link"
                  onClick={isCursor ? () => onGo(go("accounts", { platform: "cursor" })) : openEditor}
                  title={total > 0 ? `${total} ${unit}${ch.platform === "provider" ? "供应商" : "号"}，${ready} ${unit}可用` : "还没挑号进来"}
                >
                  <span className="chn-stat-k">{ch.platform === "provider" ? "供应商" : "账号"}</span>
                  <span className="chn-stat-v">
                    <span className={`chn-dot ${tone}`} aria-hidden />
                    {total > 0 ? `${total} ${unit}` : isCursor ? "未添加" : "未挑号"}
                    {total > 0 && ready < total ? <span className="chn-stat-warn">{ready} {unit}可用</span> : null}
                    <Icon name="chevron" size={11} className="chn-stat-go" />
                  </span>
                </button>
                <button type="button" className="chn-stat is-link" onClick={() => onGo(go("models", { channel: ch.id }))}>
                  <span className="chn-stat-k">模型</span>
                  <span className="chn-stat-v">
                    {allModels.length > 0 ? `${allModels.length} 个` : "全部可用"}
                    <Icon name="chevron" size={11} className="chn-stat-go" />
                  </span>
                </button>
              </div>
              <footer className="chn-card-foot">
                <Clients list={poweringMap.get(ch.id) ?? []} />
                <button
                  type="button"
                  className="ti-key is-sm is-quiet"
                  disabled={Boolean(ch.unavailableReason)}
                  title={ch.unavailableReason ? "这条通道当前不可用" : undefined}
                  onClick={() => openShareModal(ch)}
                >
                  {isShared ? "管理出借" : "出借"}
                </button>
              </footer>
            </article>
          );
        })}
      </div>

      {/* 一条自己的通道都没有（全新安装）：就算接着 Mesh 设备，也把「新建通道」摆出来。 */}
      {userChannelCount === 0 && !query && (filter === "all" || filter === "local") && relay.gateway && filteredPeers.length + filteredLocals.length > 0 ? (
        <div className="chn-empty is-inline">
          <p className="chn-empty-title">还没有自己的通道</p>
          <p className="chn-empty-sub">选一个平台、挑几个号，它就是一条通道；客户端写上它的前缀就走它</p>
          <button type="button" className="ti-key is-ink is-sm" onClick={() => setEditor({ mode: "create" })}>
            <Icon name="plus" size={13} />
            新建通道
          </button>
        </div>
      ) : null}

      {filteredPeers.length + filteredLocals.length === 0 && !relay.loading && !loadingMesh ? (
        <div className="chn-empty">
          <p className="chn-empty-title">{query || filter !== "all" ? "没有匹配的通道" : "还没有通道"}</p>
          {query || filter !== "all" ? null : (
            <>
              <p className="chn-empty-sub">选一个平台、挑几个号，它就是一条通道；客户端写上它的前缀就走它</p>
              <button type="button" className="ti-key is-ink is-sm" onClick={() => setEditor({ mode: "create" })}>
                <Icon name="plus" size={13} />
                新建通道
              </button>
            </>
          )}
        </div>
      ) : null}

      {/* 出借：先定并发上限，再显式点一下生成配对码。 */}
      {sharingModalChannel ? (
        <Modal
          className="chn-modal"
          onClose={() => setSharingModalChannel(null)}
          title={`出借 · ${sharingModalChannel.label}`}
          footer={
            !activeInvite ? (
              <>
                <button type="button" className="ti-key" onClick={() => setSharingModalChannel(null)}>
                  取消
                </button>
                <button type="button" className="ti-key is-ink" disabled={sharingBusy} onClick={handleActivateShare}>
                  {sharingBusy ? "正在生成…" : "开始出借并生成配对码"}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="ti-key is-quiet is-danger" onClick={handleStopShare}>
                  停止出借
                </button>
                <span className="grow" />
                <button type="button" className="ti-key" onClick={() => setSharingModalChannel(null)}>
                  完成
                </button>
                <button type="button" className="ti-key is-ink" onClick={() => void copyInvite(activeInvite.code)}>
                  <Icon name={copiedInvite ? "check" : "copy"} size={13} />
                  {copiedInvite ? "已复制" : "复制配对码"}
                </button>
              </>
            )
          }
        >
          {!activeInvite ? (
            <div className="chn-dialog">
              <p className="chn-dialog-lead">把这条通道借给另一台设备使用。账号凭证只留在本机，请求与回复端到端加密。</p>
              <div className="chn-field">
                <div className="chn-field-head">
                  <span className="chn-field-k">远端并发上限</span>
                  <span className="chn-field-hint">超出的请求排队，本机自用不受限</span>
                </div>
                <div className="ti-tabs" role="radiogroup" aria-label="远端并发上限">
                  {[1, 2, 4, 8].map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={shareConcurrency === c}
                      className={`ti-tab${shareConcurrency === c ? " is-active" : ""}`}
                      onClick={() => setShareConcurrency(c)}
                    >
                      {c} 路
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="chn-dialog">
              <button
                type="button"
                className={`chn-code${copiedInvite ? " is-copied" : ""}`}
                onClick={() => void copyInvite(activeInvite.code)}
                title="复制配对码"
              >
                <span className="chn-code-num mono">{activeInvite.code}</span>
                <span className="chn-code-hint">{copiedInvite ? "已复制" : "点击复制"}</span>
              </button>
              <div className="chn-code-meta">
                <span>
                  剩余
                  <b className="mono">
                    {String(Math.floor(inviteSecondsLeft / 60)).padStart(2, "0")}:{String(inviteSecondsLeft % 60).padStart(2, "0")}
                  </b>
                </span>
                <span>
                  并发上限
                  <b className="mono">{shareConcurrency} 路</b>
                </span>
              </div>
              <p className="chn-dialog-lead">在另一台设备的「通道 › 接入 Mesh」里输入。配对码只能用一次。</p>
            </div>
          )}
        </Modal>
      ) : null}

      {/* 接入 Mesh：填对方给的配对码。 */}
      {connectModalOpen ? (
        <Modal
          className="chn-modal"
          onClose={() => setConnectModalOpen(false)}
          title="接入 Mesh"
          footer={
            <>
              <button type="button" className="ti-key" onClick={() => setConnectModalOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="ti-key is-ink"
                disabled={pairingBusy || normalizePairingCode(pairCode) === null}
                onClick={handlePairRemote}
              >
                {pairingBusy ? "连接中…" : "连接"}
              </button>
            </>
          }
        >
          <div className="chn-dialog">
            <p className="chn-dialog-lead">在另一台设备的通道卡片上点「出借」，把生成的配对码填在这里。</p>
            <label className="chn-field">
              <span className="chn-field-head">
                <span className="chn-field-k">配对码</span>
                {pairCode.length > 0 ? <span className="chn-field-hint mono">{pairingProgress(pairCode)} / 16</span> : null}
              </span>
              <input
                className="chn-input chn-code-input mono"
                value={pairCode}
                placeholder="NX-XXXX-XXXX-XXXX-XXXX"
                maxLength={32}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setPairCode(cleanPairingInput(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && normalizePairingCode(pairCode) !== null && !pairingBusy) {
                    void handlePairRemote();
                  }
                }}
                autoFocus
              />
            </label>
            <label className="chn-field">
              <span className="chn-field-head">
                <span className="chn-field-k">名称</span>
                <span className="chn-field-hint">可选</span>
              </span>
              <input className="chn-input" value={pairAlias} placeholder="例如：家里的台式机" onChange={(e) => setPairAlias(e.target.value)} />
            </label>
            {pairingError ? <p className="chn-dialog-err">{pairingError}</p> : null}
            <p className="chn-dialog-foot">
              本机指纹 <span className="mono">{meshStatus?.fingerprint ?? "…"}</span>
            </p>
          </div>
        </Modal>
      ) : null}

      {/* 新建 / 编辑通道。 */}
      {editor ? (
        <ChannelEditor
          key={editor.mode === "edit" ? `edit:${editor.channel.id}` : `new:${editor.platform ?? ""}`}
          target={editor}
          channels={locals}
          clientsOf={(id) => poweringMap.get(id) ?? []}
          isDefault={(id) => id === defaultId}
          isLent={(id) => sharedHostChannels.some((h) => h.channel_id === id)}
          onClose={closeEditor}
          onDone={(_status, notice) => {
            closeEditor();
            setActionNotice(notice);
            void relay.reload();
            void loadMesh();
          }}
          onGo={onGo}
        />
      ) : null}
    </div>
  );
}

/** 卡片底栏左边：哪些客户端此刻把请求路由到这条通道。没有就一句淡淡的「未接入」。 */
function Clients({ list }: { list: string[] }) {
  if (!list.length) return <span className="chn-clients is-idle">未接入</span>;
  return (
    <span className="chn-clients truncate" title={list.join("、")}>
      <span className="chn-clients-k">接入</span>
      {list.join("、")}
    </span>
  );
}

/** 秒级时间戳 → “3 分钟前”。 */
function relTime(unixSecs: number): string {
  const d = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
  if (d < 60) return "刚刚";
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`;
  if (d < 86400) return `${Math.floor(d / 3600)} 小时前`;
  return `${Math.floor(d / 86400)} 天前`;
}
