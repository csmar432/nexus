/**
 * 模型：网关此刻能接的所有模型，一张卡一个。
 *
 * 两行筛选：第一行是来源（全部 / 某条通道 / 某台 Mesh 设备），第二行是类型、厂商和搜索。
 * 默认只摆已就绪通道的模型；卡片上的「试一下」对话模型开抽屉，出图 / 视频直接去体验页。
 */
import { useEffect, useMemo, useState } from "react";
import { channelOfModel, localChannels } from "../gateway/channels";
import { meshGetStatus } from "../ipc/api";
import type { LocalModel, Modality } from "../ipc/models";
import type { MeshPeer, MeshStatus } from "../ipc/types";
import { ModelCard } from "../relay/ModelCard";
import { useRelay } from "../relay/useRelay";
import { go, type Route } from "../shell/nav";
import { filterCards, groupLocal, modalityRail, vendorRail, type CardFilter } from "../ui/models";
import { Icon } from "../ui/primitives";
import { TryDrawer, type TryLane } from "./models/TryDrawer";
import "./models/models.css";

const MODALITY_LABEL: Record<Modality, string> = { chat: "对话", image: "图片", video: "视频" };

export function ModelsPage({ route, onGo }: { route: Route; onGo: (r: Route) => void }) {
  const relay = useRelay({ catalogs: true });
  const [meshStatus, setMeshStatus] = useState<MeshStatus | null>(null);
  /** 选中的通道：null 或 "all" = 查看全部已就绪通道 */
  const [channelFilter, setChannelFilter] = useState<string | null>(route.channel ?? "all");
  const [filter, setFilter] = useState<CardFilter>({ query: "", vendor: "all", modality: "all" });
  /** 打开「试一下」时预选的模型；null = 抽屉关着 */
  const [trying, setTrying] = useState<string | null>(null);

  useEffect(() => {
    if (route.channel) setChannelFilter(route.channel);
  }, [route.channel]);

  useEffect(() => {
    void meshGetStatus().then(setMeshStatus).catch(() => {});
    const timer = setInterval(() => {
      void meshGetStatus().then(setMeshStatus).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const peers: MeshPeer[] = useMemo(() => meshStatus?.peers ?? [], [meshStatus?.peers]);

  const channels = useMemo(
    () => localChannels(relay.gateway, relay.local, peers),
    [relay.gateway, relay.local, peers],
  );

  // Ready channels
  const readyChannels = useMemo(() => {
    return channels.filter((c) => {
      if (c.kind === "mesh") return true;
      return c.ready || (c.chatModels.length > 0 && c.lane.candidates.length > 0);
    });
  }, [channels]);

  // 全量或过滤后的模型列表
  const localShown = useMemo(() => {
    const allLocal = relay.local ?? [];

    // 构建远端 Mesh 虚拟模型
    const meshModels: LocalModel[] = [];
    for (const p of peers) {
      const pName = p.device_name.toLowerCase();
      const existing = allLocal.filter((m) => m.id.toLowerCase().startsWith(`${pName}/`));
      if (existing.length > 0) {
        meshModels.push(...existing);
      } else {
        meshModels.push(
          ...p.remote_models.map((m) => ({
            id: `${pName}/${m}`,
            vendor: "nexus-mesh" as const,
            vendorLabel: p.device_name,
            modality: "chat" as const,
            series: m,
            variant: "standard",
            aliases: [`mesh/${pName}/${m}`],
            note: `来自远端节点 [${p.device_name}] 共享的推理算力`,
          }))
        );
      }
    }

    const combined = [
      ...allLocal.filter((m) => channelFilter === "cursor" || !m.id.startsWith("cursor/")),
      ...meshModels,
    ];

    if (!channelFilter || channelFilter === "all") {
      // 默认全量：只展示就绪通道的模型
      const readyIds = new Set(readyChannels.map((c) => c.id.toLowerCase()));
      return combined.filter((m) => {
        const ch = channelOfModel(channels, m.id).toLowerCase();
        return readyIds.has(ch);
      });
    }

    // 选中具体通道
    const target = channelFilter.toLowerCase();
    const isPeer = peers.some((p) => p.device_name.toLowerCase() === target || p.node_id === channelFilter);
    if (isPeer) {
      return combined.filter((m) => m.id.toLowerCase().startsWith(`${target}/`));
    }
    return combined.filter((m) => channelOfModel(channels, m.id).toLowerCase() === target);
  }, [relay.local, peers, channelFilter, readyChannels, channels]);

  const groups = useMemo(() => groupLocal(localShown), [localShown]);
  const shown = useMemo(() => filterCards(groups, filter), [groups, filter]);
  const vendors = useMemo(() => vendorRail(groups, filter), [groups, filter]);
  const modalities = useMemo(() => modalityRail(groups, filter), [groups, filter]);

  const localIds = useMemo(() => localShown.map((m) => m.id), [localShown]);

  const lane: TryLane = {
    ready: Boolean(relay.gateway?.running),
    blocker: relay.gateway?.running
      ? undefined
      : {
          text: "本地网关未开启，暂无法在线调试",
          hint: "试用走的是本地网关的本地接口 (127.0.0.1)。可一键开启。",
          fix: () => {},
          fixLabel: "一键开启网关",
        },
    modelIds: localIds,
    foot: relay.gateway?.running
      ? `本地网关 · 端口 ${relay.gateway.running.addr.split(":").pop()}`
      : "本地网关未开启",
  };

  const loading = relay.local == null;

  return (
    <div className="mdl">
      {trying ? (
        <TryDrawer
          lane={lane}
          initialModel={trying}
          onClose={() => setTrying(null)}
          onGo={(r) => {
            setTrying(null);
            onGo(r);
          }}
        />
      ) : null}

      {/* 第一行：来源。Mesh 设备前面一枚网状标，和本机通道分得开。 */}
      <div className="mdl-bar">
        <div className="ti-tabs scroll-x mdl-sources" role="tablist" aria-label="来源">
          <button
            type="button"
            role="tab"
            aria-selected={channelFilter === "all"}
            className={`ti-tab${channelFilter === "all" ? " is-active" : ""}`}
            onClick={() => setChannelFilter("all")}
          >
            全部
            <span className="ti-tab-n">{localShown.length}</span>
          </button>
          {readyChannels.map((ch) => {
            const on = channelFilter === ch.id;
            const n = ch.chatModels.length + ch.imageModels.length + ch.videoModels.length;
            return (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={on}
                className={`ti-tab${on ? " is-active" : ""}`}
                title={ch.label}
                onClick={() => setChannelFilter(ch.id)}
              >
                {ch.kind === "mesh" ? <Icon name="mesh" size={13} /> : null}
                <span className="mdl-source-name truncate">{ch.label}</span>
                <span className="ti-tab-n">{n}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="ti-key is-icon tip-end"
          disabled={relay.loading}
          onClick={() => void relay.reload()}
          aria-label="刷新"
          data-tip="刷新"
        >
          <Icon name="refresh" size={14} className={relay.loading ? "is-spinning" : undefined} />
        </button>
      </div>

      {/* 第二行：类型、厂商、搜索。只有一个厂商时不摆厂商下拉 —— 单选项的下拉是噪音。 */}
      <div className="mdl-bar">
        <div className="ti-tabs is-sm" role="tablist" aria-label="类型">
          <button
            type="button"
            role="tab"
            aria-selected={filter.modality === "all"}
            className={`ti-tab${filter.modality === "all" ? " is-active" : ""}`}
            onClick={() => setFilter({ ...filter, modality: "all" })}
          >
            全部
            <span className="ti-tab-n">{modalities.reduce((n, k) => n + k.n, 0)}</span>
          </button>
          {modalities.map((k) => (
            <button
              key={k.id}
              type="button"
              role="tab"
              aria-selected={filter.modality === k.id}
              className={`ti-tab${filter.modality === k.id ? " is-active" : ""}`}
              onClick={() => setFilter({ ...filter, modality: k.id })}
            >
              {MODALITY_LABEL[k.id]}
              <span className="ti-tab-n">{k.n}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        {vendors.length > 1 || filter.vendor !== "all" ? (
          <label className="ti-select">
            <select
              value={filter.vendor}
              onChange={(e) => setFilter({ ...filter, vendor: e.target.value as CardFilter["vendor"] })}
              aria-label="厂商"
            >
              <option value="all">全部厂商</option>
              {vendors.map((v) => (
                <option key={v.vendor} value={v.vendor}>
                  {v.label}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={12} />
          </label>
        ) : null}
        <label className="ti-search mdl-search">
          <Icon name="search" size={13} />
          <input
            value={filter.query}
            placeholder="搜索模型"
            spellCheck={false}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") setFilter({ ...filter, query: "" });
            }}
          />
          {filter.query ? (
            <button type="button" className="ti-search-x" aria-label="清空" onClick={() => setFilter({ ...filter, query: "" })}>
              <Icon name="close" size={10} />
            </button>
          ) : null}
        </label>
      </div>

      {loading ? (
        <div className="mdl-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton mdl-skel" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="mdl-empty">
          <p>没有匹配的模型</p>
          <button
            type="button"
            className="ti-key is-sm"
            onClick={() => {
              setChannelFilter("all");
              setFilter({ query: "", vendor: "all", modality: "all" });
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <div className="mdl-grid">
          {shown.map((g) => (
            <ModelCard
              key={g.key}
              g={g}
              onTry={(id) =>
                g.modality === "image" || g.modality === "video"
                  ? onGo(go("playground", { view: g.modality, model: id }))
                  : setTrying(id)
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
