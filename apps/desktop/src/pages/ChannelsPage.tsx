import { useEffect, useMemo, useState } from "react";
import {
  defaultChannelId,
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
import { ACCOUNT_PLATFORMS, go, type AccountPlatform, type Route } from "../shell/nav";
import { Icon, Modal } from "../ui/primitives";

export function ChannelsPage({
  route,
  onGo,
}: {
  route: Route;
  onGo: (r: Route) => void;
}) {
  useEffect(() => {
    if (route.sub === "pool") {
      const targetPlatform = (route.channel && route.channel !== "mesh" ? route.channel : "cursor") as AccountPlatform;
      onGo(go("accounts", { platform: targetPlatform }));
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
  const [search, setSearch] = useState<string>(route.channel ?? "");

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

  // 新建通道：选厂商 → 去加号。通道就是某个厂商的账号池，加了号它才作为通道出现。
  const [newChannelOpen, setNewChannelOpen] = useState<boolean>(false);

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

  const defaultId = useMemo(
    () => defaultChannelId(relay.gateway, locals),
    [relay.gateway, locals],
  );

  const sharedHostChannels = useMemo(
    () => (meshStatus?.host_channels ?? []).filter((h) => h.enabled),
    [meshStatus?.host_channels],
  );

  async function handleSetDefault(id: string) {
    try {
      await gatewayApi.updateSettings({ defaultChannel: id });
      setActionNotice(`已将【${id}】设为全局默认路由通道`);
      await relay.reload();
    } catch (e: any) {
      setActionNotice(`设置失败: ${e?.message ?? e}`);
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
        throw new Error("这条通道还没有可出借的模型，先去添加账号。");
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
      setActionNotice(`已开启【${sharingModalChannel.label}】的 Mesh 共享并生成配对码`);
    } catch (e: any) {
      setActionNotice(`生成配对码失败: ${e?.message ?? e}`);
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
      setActionNotice(`已停止【${sharingModalChannel.label}】的 Mesh 共享`);
    } catch (e: any) {
      setActionNotice(`停止失败: ${e?.message ?? e}`);
    } finally {
      setSharingBusy(false);
    }
  }

  // Connect remote peer
  async function handlePairRemote() {
    const code = normalizePairingCode(pairCode);
    if (!code) {
      setPairingError("配对码不完整：应是 16 位字母数字，例如 NX-ABCD-EFGH-JKMN-PQRT");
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
      setActionNotice("远端通道已成功挂载！可在列表中立即调用");
    } catch (e: any) {
      setPairingError(e?.message ?? "配对连接失败，请检查配对码是否过期（有效期 10 分钟，只能用一次）");
    } finally {
      setPairingBusy(false);
    }
  }

  // 撤销一台使用方设备的授权（出借方）
  async function handleRevokeAuthorized(pubkey: string, name: string) {
    try {
      await meshRevokeAuthorizedPeer(pubkey);
      await loadMesh();
      setActionNotice(`已撤销【${name}】的授权，它的下一个请求会被拒绝`);
    } catch (e: any) {
      setActionNotice(`撤销失败: ${e?.message ?? e}`);
    }
  }

  // Unpair remote peer
  async function handleUnpairPeer(nodeId: string) {
    try {
      await meshUnpairDevice(nodeId);
      await loadMesh();
      await relay.reload();
      setActionNotice("已断开远端节点");
    } catch (e: any) {
      setActionNotice(`操作失败: ${e?.message ?? e}`);
    }
  }

  // Filter channels
  const query = search.trim().toLowerCase();

  // 通道 = 某个厂商的一池账号：加了号才出现。没有账号、也不是默认通道、也没在共享的厂商不预置，
  // 等用户点「新建通道」选厂商去加号。默认通道始终显示——它是一项设置，藏起来用户就没法改。
  const actualLocals = useMemo(
    () =>
      locals.filter((c) => {
        if (c.kind === "mesh") return false;
        if (c.id === defaultId) return true;
        if (sharedHostChannels.some((h) => h.channel_id === c.id)) return true;
        const l = c.lane;
        return l.candidates.length + l.missing.length + l.available.length > 0;
      }),
    [locals, defaultId, sharedHostChannels],
  );

  const searchLocals = useMemo(() => {
    if (!query) return actualLocals;
    return actualLocals.filter((ch) => {
      const matchName = ch.label.toLowerCase().includes(query) || ch.id.toLowerCase().includes(query);
      const matchVendor = ch.vendor.toLowerCase().includes(query);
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
      const slash = r.model.indexOf("/");
      let chId = slash > 0 ? r.model.slice(0, slash) : defaultId || "claude";
      const peerMatch = peers.find((p) => p.device_name.toLowerCase() === chId.toLowerCase() || p.node_id === chId);
      if (peerMatch) chId = peerMatch.device_name.toLowerCase();
      const list = map.get(chId) ?? [];
      if (!list.includes(toolName)) list.push(toolName);
      map.set(chId, list);
    }
    return map;
  }, [relay.gateway?.routes, defaultId, peers]);

  return (
    <div className="page-wrap" style={{ paddingBottom: 40 }}>
      {/* Toast notification */}
      {actionNotice ? (
        <div className="app-toast">
          <Icon name="check" size={14} style={{ color: "var(--accent)" }} />
          <span>{actionNotice}</span>
        </div>
      ) : null}

      {/* 单行集成顶栏：左侧筛选胶囊，右侧搜索+操作 */}
      <div className="channels-topbar">
        <div className="channels-topbar-left">
          <div className="tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              className={filter === "all" ? "tab is-active" : "tab"}
              onClick={() => setFilter("all")}
            >
              全部 {searchLocals.length + searchPeers.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "local"}
              className={filter === "local" ? "tab is-active" : "tab"}
              onClick={() => setFilter("local")}
            >
              本地 {searchLocals.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "remote"}
              className={filter === "remote" ? "tab is-active" : "tab"}
              onClick={() => setFilter("remote")}
            >
              Mesh 云端 {searchPeers.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "shared"}
              className={filter === "shared" ? "tab is-active" : "tab"}
              onClick={() => setFilter("shared")}
            >
              已共享 {sharedMatchesCount}
            </button>
          </div>
        </div>

        <div className="channels-topbar-right">
          <label className="search channels-search">
            <Icon name="search" size={13} />
            <input
              value={search}
              placeholder="搜索通道、模型、前缀"
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <button
                type="button"
                className="search-clear"
                onClick={() => setSearch("")}
                aria-label="清空"
              >
                <Icon name="close" size={12} />
              </button>
            ) : null}
          </label>

          <button
            type="button"
            className="btn btn-sm btn-soft"
            onClick={() => {
              setPairCode("");
              setPairAlias("");
              setPairingError(null);
              setConnectModalOpen(true);
            }}
          >
            <Icon name="mesh" size={13} style={{ marginRight: 5, color: "var(--accent)" }} />
            接入 Mesh
          </button>

          <button
            type="button"
            className="btn btn-sm btn-primary channels-new-btn"
            onClick={() => setNewChannelOpen(true)}
          >
            <Icon name="plus" size={13} />
            新建通道
          </button>

          <button
            type="button"
            className="btn btn-sm btn-icon btn-soft"
            disabled={relay.loading || loadingMesh}
            onClick={() => {
              void relay.reload();
              void loadMesh();
            }}
            title="刷新通道与网络"
            aria-label="刷新"
          >
            <Icon name="refresh" size={13} className={relay.loading || loadingMesh ? "is-spinning" : undefined} />
          </button>
        </div>
      </div>

      {/* 出借状态与已授权设备：只有在出借、或有人被授权时才出现 */}
      {sharedHostChannels.length > 0 || (meshStatus?.authorized_peers.length ?? 0) > 0 ? (
        <div className="card mesh-lend-panel">
          <div className="mesh-lend-head">
            <span className="mesh-lend-title">
              <Icon name="mesh" size={13} style={{ color: "var(--accent)" }} />
              Mesh 出借
            </span>
            {meshStatus?.connected ? (
              <span className="pill mesh-lend-state is-ok" title="出借隧道已连上协调服务器">
                <span className="pod-dot is-live" style={{ width: 5, height: 5 }} />
                {meshStatus.tunnel_encrypted ? "已连接 · TLS 加密" : "已连接 · 本机明文（仅调试）"}
              </span>
            ) : (
              <span className="pill mesh-lend-state is-bad" title={meshStatus?.tunnel_error ?? "正在连接协调服务器…"}>
                {meshStatus?.tunnel_error ? "未连接" : "连接中…"}
              </span>
            )}
            <span className="mesh-lend-fp mono" title="本机设备指纹。对方设备的列表里会显示同一个指纹，可以用来核对。">
              本机指纹 {meshStatus?.fingerprint}
            </span>
          </div>
          {!meshStatus?.connected && meshStatus?.tunnel_error ? (
            <div className="mesh-lend-err">{meshStatus.tunnel_error}</div>
          ) : null}
          {(meshStatus?.authorized_peers.length ?? 0) > 0 ? (
            <div className="mesh-lend-list">
              <div className="mesh-lend-sub">
                已授权的设备
                <span className="faint">　请求用对方设备的密钥端到端加密，协调服务器看不到内容</span>
              </div>
              {meshStatus?.authorized_peers.map((ap) => (
                <div key={ap.pubkey} className="mesh-lend-row">
                  <div className="mesh-lend-row-main">
                    <span className="mesh-lend-name truncate" title={ap.device_name}>
                      {ap.device_name || "未命名设备"}
                    </span>
                    <span className="mono faint mesh-lend-row-fp" title="对方设备的公钥指纹">
                      {ap.fingerprint}
                    </span>
                  </div>
                  <div className="mesh-lend-row-meta faint">
                    可用通道 {ap.channels.length > 0 ? ap.channels.join("、") : "无"}
                    {" · "}
                    {ap.last_seen_at > 0 ? `最近使用 ${relTime(ap.last_seen_at)}` : "尚未使用"}
                  </div>
                  <button
                    type="button"
                    className="btn btn-xs btn-soft text-bad"
                    onClick={() => void handleRevokeAuthorized(ap.pubkey, ap.device_name || "该设备")}
                    title="立即撤销授权：这台设备的下一个请求会被拒绝"
                  >
                    撤销授权
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Channels Grid */}
      <div className="channels-grid">
        {/* Remote Mesh Peers as Cloud Channel Cards */}
        {filteredPeers.map((peer) => {
          const displayName = peer.device_name;
          const prefix = displayName.toLowerCase();
          return (
            <div key={peer.node_id} className="card channel-card channel-cloud-card">
              <div className="channel-card-head" style={{ alignItems: "center" }}>
                <div className="channel-card-brand">
                  <div
                    className="channel-logo-box"
                    style={{
                      color: "var(--accent)",
                      background: "color-mix(in srgb, var(--accent) 8%, var(--wash-1))",
                      borderColor: "color-mix(in srgb, var(--accent) 22%, var(--line-soft))",
                    }}
                  >
                    <Icon name="mesh" size={17} />
                  </div>
                  <span className="channel-card-title truncate" title={displayName}>
                    {displayName}
                  </span>
                  <span className="channel-route-prefix mono" title={`${prefix}/*`}>
                    {prefix}/*
                  </span>
                </div>

                <div className="channel-card-badges">
                  <span className="pill pill-mesh-badge">Mesh 远端</span>
                  {peer.pubkey ? (
                    <span
                      className="pill pill-mesh-badge"
                      title="请求用配对时钉住的对端公钥端到端加密，协调服务器只能看到密文"
                    >
                      端到端加密
                    </span>
                  ) : null}
                  {peer.latency_ms > 0 ? (
                    <span className="pill pill-latency mono">
                      <span className="pod-dot is-live" style={{ width: 5, height: 5 }} />
                      {peer.latency_ms}ms
                    </span>
                  ) : null}
                </div>
              </div>

              {/* Source & Capacity Info */}
              <div className="channel-detail-box" style={{ padding: 0, background: "transparent", border: "none" }}>
                <div className="chan-metrics-grid">
                  <div
                    className="chan-metric-box"
                    title={`远端设备: ${peer.device_name}\n节点 ID: ${peer.node_id}${peer.fingerprint ? `\n公钥指纹: ${peer.fingerprint}` : ""}`}
                  >
                    <div className="chan-metric-head-row">
                      <span className="chan-metric-label">{peer.fingerprint ? "公钥指纹" : "远端节点"}</span>
                    </div>
                    <div className="chan-metric-content">
                      <span className="pod-dot is-live" />
                      <span className="chan-metric-val mono" title={peer.fingerprint || peer.node_id}>
                        {peer.fingerprint
                          ? peer.fingerprint.split("-").slice(0, 3).join("-")
                          : /* 节点 id 自己就带 node_ 前缀，再拼一次就成了 node_node_xxx。 */
                            `node_${peer.node_id.replace(/^node_/, "").slice(0, 8)}`}
                      </span>
                    </div>
                  </div>

                  <div
                    className="chan-metric-box chan-metric-clickable"
                    onClick={() => onGo(go("models", { channel: prefix }))}
                    title={`共 ${peer.remote_models.length} 款远端可用模型，点击前往模型广场查看`}
                  >
                    <div className="chan-metric-head-row">
                      <span className="chan-metric-label">可用模型</span>
                      <Icon name="arrow" size={11} className="chan-models-arrow faint" />
                    </div>
                    <div className="chan-metric-content">
                      <span className="chan-metric-val">
                        {peer.remote_models.length > 0 ? `${peer.remote_models.length} 款模型` : "待同步"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Card Foot */}
              <div className="channel-card-foot">
                <div className="chan-foot-left truncate">
                  <span className="chan-foot-k">接入:</span>
                  {(() => {
                    const pid = peer.device_name.toLowerCase();
                    const poweringList = poweringMap.get(pid) ?? poweringMap.get(peer.node_id) ?? [];
                    if (poweringList.length > 0) {
                      return (
                        <div className="chan-foot-clients truncate">
                          {poweringList.map((tool) => (
                            <span key={tool} className="chan-client-tag is-mesh" title={`已作为 ${tool} 的路由通道`}>
                              <span className="chan-client-name">{tool}</span>
                            </span>
                          ))}
                        </div>
                      );
                    }
                    return (
                      <span className="chan-client-tag is-mesh" title="远端 Mesh 节点待命中">
                        <Icon name="mesh" size={10} style={{ opacity: 0.8 }} />
                        远端待命
                      </span>
                    );
                  })()}
                </div>
                <div className="chan-foot-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-soft text-bad"
                    onClick={() => void handleUnpairPeer(peer.node_id)}
                    title="断开与此远端节点的互联挂载"
                  >
                    断开连接
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {/* Local Channels as Cards */}
        {filteredLocals.map((ch) => {
          const isDefault = ch.id === defaultId;
          const allModels = modelsOf(ch);
          const isShared = sharedHostChannels.some((h) => h.channel_id === ch.id);
          const prefix = ch.prefixes[0]?.replace(/\/$/, "") || ch.id;
          const poweringList = poweringMap.get(ch.id) ?? [];
          const totalCandidates = ch.lane.candidates.length;
          const readyCount = ch.lane.candidates.filter(usableCandidate).length;

          return (
            <div key={ch.id} className={`card channel-card${isDefault ? " is-default" : ""}`}>
              {/* Card Head: 单行标题 + 前缀 + 标签 */}
              <div className="channel-card-head" style={{ alignItems: "center" }}>
                <div className="channel-card-brand">
                  <div className="channel-logo-box">
                    <ChannelLogo id={ch.id} size={20} />
                  </div>
                  <span className="channel-card-title">{ch.label}</span>
                  {ch.id !== "cursor" ? (
                    <span className="channel-route-prefix mono">{prefix}/*</span>
                  ) : (
                    <span className="channel-route-prefix mono">cursor/* (原生直通)</span>
                  )}
                </div>

                <div className="channel-card-badges">
                  {ch.id === "cursor" ? (
                    <span className="pill pill-mesh-badge" style={{ background: "rgba(59, 130, 246, 0.15)", color: "var(--accent)" }}>
                      ● 原生直通
                    </span>
                  ) : null}
                  {isDefault ? (
                    <span className="pill pill-default-badge">★ 默认</span>
                  ) : ch.id !== "cursor" ? (
                    <button
                      type="button"
                      className="pill pill-set-default-btn"
                      onClick={() => void handleSetDefault(ch.id)}
                      title="设为全局默认路由通道"
                    >
                      设为默认
                    </button>
                  ) : null}
                  {isShared ? (
                    <span className="pill pill-shared-badge">↗ 共享中</span>
                  ) : null}
                </div>
              </div>

              {/* Metrics Grid: 账号数量（含前缀与策略）与可用模型 */}
              <div className="channel-detail-box" style={{ padding: 0, background: "transparent", border: "none" }}>
                <div className="chan-metrics-grid">
                  <div
                    className="chan-metric-box chan-metric-clickable"
                    onClick={() => onGo(go("accounts", { platform: ch.id as any }))}
                    title={
                      totalCandidates > 0
                        ? `共 ${totalCandidates} 个账号（${readyCount} 个就绪），点击前往账号库管理`
                        : "暂未绑定账号，点击前往添加"
                    }
                  >
                    <div className="chan-metric-head-row">
                      <span className="chan-metric-label">调度账号</span>
                    </div>
                    <div className="chan-metric-content">
                      <span className={`chan-acc-dot ${readyCount > 0 ? (readyCount < totalCandidates ? "is-warn" : "is-ok") : totalCandidates > 0 ? "is-err" : "is-off"}`} />
                      <span className="chan-metric-val">
                        {totalCandidates > 0 ? `${totalCandidates} 个账号` : "未配置账号"}
                      </span>
                      {readyCount < totalCandidates && totalCandidates > 0 && (
                        <span className="pill-tag is-warn" style={{ marginLeft: "auto", fontSize: "10px" }}>
                          {readyCount}/{totalCandidates} 可用
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="chan-metric-box chan-metric-clickable"
                    onClick={() => onGo(go("models", { channel: ch.id }))}
                    title={`共 ${allModels.length} 款可用模型，点击前往模型广场查看与调优`}
                  >
                    <div className="chan-metric-head-row">
                      <span className="chan-metric-label">可用模型</span>
                      <Icon name="arrow" size={11} className="chan-models-arrow faint" />
                    </div>
                    <div className="chan-metric-content">
                      <span className="chan-metric-val">
                        {allModels.length > 0 ? `${allModels.length} 款模型` : "全系可用"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Card Foot Actions: 单行合并展示接入客户端与操作按钮 */}
              <div className="channel-card-foot">
                <div className="chan-foot-left truncate">
                  <span className="chan-foot-k">接入:</span>
                  {poweringList.length > 0 ? (
                    <div className="chan-foot-clients truncate">
                      {poweringList.map((tool) => (
                        <span key={tool} className="chan-client-tag" title={`已作为 ${tool} 的路由通道`}>
                          <span className="chan-client-name">{tool}</span>
                        </span>
                      ))}
                    </div>
                  ) : isShared ? (
                    <span className="chan-client-tag is-mesh" title="出借至 Mesh 远端节点">
                      ☁️ Mesh 远端
                    </span>
                  ) : (
                    <span className="chan-client-idle">未接入</span>
                  )}
                </div>

                <div className="chan-foot-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-soft"
                    onClick={() => onGo(go("accounts", { platform: ch.id as AccountPlatform }))}
                  >
                    账号
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-soft"
                    disabled={Boolean(ch.unavailableReason)}
                    title={ch.unavailableReason ? "这条通道当前不可用，没有可出借的内容" : undefined}
                    onClick={() => openShareModal(ch)}
                  >
                    {isShared ? "管理出借" : "↗ 出借"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {filteredPeers.length + filteredLocals.length === 0 && !relay.loading && !loadingMesh ? (
        <div className="card card-pad" style={{ textAlign: "center", padding: "48px 24px", marginTop: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 6 }}>
            {query || filter !== "all" ? "没有符合条件的通道" : "还没有通道"}
          </div>
          <p className="faint" style={{ margin: "0 auto 16px", maxWidth: 420, fontSize: 13, lineHeight: 1.6 }}>
            {query || filter !== "all"
              ? "换个关键词，或切回「全部」。"
              : "通道就是某个厂商的一池账号。选一个厂商去添加账号，它就会出现在这里。"}
          </p>
          {query || filter !== "all" ? null : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setNewChannelOpen(true)}>
              <Icon name="plus" size={13} />
              新建通道
            </button>
          )}
        </div>
      ) : null}

      {/* Two-Stage Mesh Sharing Modal */}
      {sharingModalChannel ? (
        <Modal
          className="modal-mesh-dialog"
          onClose={() => setSharingModalChannel(null)}
          title={`Mesh 跨机共享 · ${sharingModalChannel.label}`}
          footer={
            !activeInvite ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  onClick={() => setSharingModalChannel(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={sharingBusy}
                  onClick={handleActivateShare}
                >
                  {sharingBusy ? "正在生成配对码…" : "开启共享并生成配对码"}
                </button>
              </>
            ) : (
              <div className="mesh-modal-foot-split">
                <button
                  type="button"
                  className="btn btn-sm btn-quiet text-bad mesh-stop-btn"
                  onClick={handleStopShare}
                  title="停止对外共享此通道"
                >
                  停止共享
                </button>

                <div className="mesh-foot-right">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      await navigator.clipboard.writeText(activeInvite.code);
                      setCopiedInvite(true);
                      setTimeout(() => setCopiedInvite(false), 2000);
                    }}
                  >
                    <Icon name={copiedInvite ? "check" : "copy"} size={13} />
                    <span>{copiedInvite ? "已复制配对码" : "复制配对码"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    onClick={() => setSharingModalChannel(null)}
                  >
                    完成
                  </button>
                </div>
              </div>
            )
          }
        >
          <div className="mesh-share-dialog">
            {!activeInvite ? (
              /* Stage 1: Read-Only Config & Explicit Confirmation */
              <div className="share-stage-one">
                <div className="mesh-connect-callout">
                  <Icon name="mesh" size={15} />
                  <div className="mesh-connect-callout-text">
                    将通道作为 Mesh 跨机通道共享给另一台设备。<b>账号凭证只留在本机、绝不离开</b>，对方只发推理请求、拿走模型输出，上游调用由本机代发。请求与回复端到端加密，经协调服务器转发时它只能看到密文。
                  </div>
                </div>

                <div className="mesh-field-group">
                  <div className="mesh-field-head">
                    <label className="mesh-field-label">最大远端并发限制</label>
                    <span className="mesh-field-opt">防冲撞本机窗口</span>
                  </div>
                  <div className="mesh-concurrency-row">
                    {[1, 2, 4, 8].map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`mesh-conc-btn${shareConcurrency === c ? " is-active" : ""}`}
                        onClick={() => setShareConcurrency(c)}
                      >
                        {c} 路并发
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mesh-field-group">
                  <div className="mesh-field-head">
                    <label className="mesh-field-label">本机保护</label>
                  </div>
                  <div className="mesh-field-desc">
                    外部请求受上面的并发上限约束，满了就排队；本机自用不走这条限制，随时可发。
                  </div>
                </div>
              </div>
            ) : (
              /* Stage 2: Active Pairing Code Display */
              <div className="share-stage-two">
                <div className="mesh-active-card">
                  <div className="mesh-active-banner">
                    <span className="pod-dot is-live" />
                    <span className="mesh-active-status">配对广播已就绪 · 等待远端接入</span>
                  </div>

                  <div
                    className="mesh-code-display-box"
                    onClick={async () => {
                      await navigator.clipboard.writeText(activeInvite.code);
                      setCopiedInvite(true);
                      setTimeout(() => setCopiedInvite(false), 2000);
                    }}
                    title="点击复制配对码"
                  >
                    <div className="mesh-code-num mono">{activeInvite.code}</div>
                    <div className={`mesh-code-copy-pill mono${copiedInvite ? " is-copied" : ""}`}>
                      <Icon name={copiedInvite ? "check" : "copy"} size={11} />
                      <span>{copiedInvite ? "已复制" : "点击复制"}</span>
                    </div>
                  </div>

                  <div className="mesh-active-meta-row">
                    <div className="mesh-active-meta-item">
                      <span className="mesh-meta-k">有效期剩余</span>
                      <span className="mono bold tabular-nums mesh-meta-v">
                        {Math.floor(inviteSecondsLeft / 60)
                          .toString()
                          .padStart(2, "0")}
                        :
                        {(inviteSecondsLeft % 60).toString().padStart(2, "0")}
                      </span>
                    </div>
                    <div className="mesh-active-meta-sep" />
                    <div className="mesh-active-meta-item">
                      <span className="mesh-meta-k">并发上限</span>
                      <span className="mono bold mesh-meta-v">{shareConcurrency} 路</span>
                    </div>
                  </div>
                </div>

                <div className="mesh-active-hint">
                  在另一台运行 Nexus 的设备上，进入<b>「通道 › 接入 Mesh」</b>填入此配对码。<b>码只能用一次</b>，10 分钟内有效；
                  配对码只在你们两台设备之间使用，协调服务器看不到它，也看不到之后的对话内容。
                </div>
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {/* Connect Remote Peer Modal */}
      {connectModalOpen ? (
        <Modal
          className="modal-mesh-dialog"
          onClose={() => setConnectModalOpen(false)}
          title="接入 Mesh 云端通道"
          footer={
            <>
              <button
                type="button"
                className="btn btn-sm btn-soft"
                onClick={() => setConnectModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={pairingBusy || normalizePairingCode(pairCode) === null}
                onClick={handlePairRemote}
              >
                {pairingBusy ? "连接配对中…" : "确认连接并挂载"}
              </button>
            </>
          }
        >
          <div className="connect-mesh-dialog">
            <div className="mesh-connect-callout">
              <Icon name="mesh" size={15} />
              <div className="mesh-connect-callout-text">
                在另一台运行 Nexus 的设备上，点击通道卡片的<b>「出借」</b>生成配对码（16 位，只能用一次）。
                配对时会交换设备密钥，之后的对话只有你们两台设备能读。本机指纹 <span className="mono">{meshStatus?.fingerprint ?? "…"}</span>
              </div>
            </div>

            <div className="mesh-field-group">
              <div className="mesh-field-head">
                <label className="mesh-field-label">动态配对码</label>
                <span className="mesh-field-badge">必填</span>
              </div>
              <div className="mesh-code-wrap">
                <input
                  className="mesh-code-input mono"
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
                {pairCode.length > 0 ? (
                  <span className="mesh-code-counter">{pairingProgress(pairCode)}/16</span>
                ) : null}
              </div>
            </div>

            <div className="mesh-field-group">
              <div className="mesh-field-head">
                <label className="mesh-field-label">通道别名</label>
                <span className="mesh-field-opt">可选</span>
              </div>
              <input
                className="input mesh-alias-input"
                value={pairAlias}
                placeholder="例如：家里台式机 (home-pc)"
                onChange={(e) => setPairAlias(e.target.value)}
              />
            </div>

            {pairingError ? (
              <div className="dialog-error">
                {pairingError}
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {/* New Channel: pick a vendor, then add a real account for it */}
      {newChannelOpen ? (
        <Modal
          onClose={() => setNewChannelOpen(false)}
          title="新建通道"
          footer={
            <button
              type="button"
              className="btn btn-sm btn-soft"
              onClick={() => setNewChannelOpen(false)}
            >
              取消
            </button>
          }
        >
          <div style={{ padding: 2 }}>
            <p className="faint" style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.6 }}>
              一条通道就是某个厂商的一池账号。选厂商去添加账号，添加后它就作为通道出现，可被各客户端路由（前缀 <code className="mono">厂商/*</code>）。
            </p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                gap: 10,
              }}
            >
              {ACCOUNT_PLATFORMS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="card"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "12px 14px",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  onClick={() => {
                    setNewChannelOpen(false);
                    onGo(go("accounts", { platform: p.id }));
                  }}
                >
                  <ChannelLogo id={p.id} size={20} />
                  <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{p.label}</span>
                    <span className="mono faint" style={{ fontSize: 11 }}>
                      {p.id}/*
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </Modal>
      ) : null}

    </div>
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
