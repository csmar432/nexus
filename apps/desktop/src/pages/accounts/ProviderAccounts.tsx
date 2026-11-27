/**
 * 账号页的「供应商」：用户自己的 API Key 供应商，网关通道里的一个个「号」。
 *
 * 和别的平台同一副骨架：工具栏（状态胶囊、搜索名称 / 地址 / 模型、接口格式筛子，「更多」里是
 * 全部测连通和重置接力状态）、卡片网格（末行左边是它在哪几条通道里，右边一枚测连通）、
 * 点卡片滑出详情抽屉（连通结果、模型清单、地址与 Key；页脚暂停 / 删除）。
 * 添加 / 编辑走 `KeyProviderModal`；新建时底部「同时放入通道」，加完就能在接入里选它。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { laneOf } from "../../gateway/channels";
import { errorText, gateway, keyProviders } from "../../ipc/api";
import type { ApiFormat, GatewayCandidateState, GatewayStatus, KeyProvider } from "../../ipc/types";
import { gatewayChanged, onGatewayChanged } from "../../relay/gatewayBus";
import { go, type Route } from "../../shell/nav";
import { Empty, ErrorNote, Icon } from "../../ui/primitives";
import { Select } from "../../ui/Select";
import { toast } from "../../ui/toast";
import { fmtMs } from "../../ui/traffic";
import { AccountsToolbar, FilterRow, type MenuItem, type StatusPillItem } from "./AccountsToolbar";
import { ChannelChips, type ChannelPick } from "./ChannelChips";
import { placeAndToast } from "./channelPlacement";
import { eachLimit, SkeletonCards } from "./ChatGptProviderParts";
import { GatewayCard } from "./GatewayCard";
import { KeyProviderModal } from "./KeyProviderModal";
import {
  FORMAT_ORDER,
  formatLabel,
  hostOf,
  primaryModel,
  providerBucket,
  providerHealth,
  providerMatches,
  type ProviderBucket,
  type ProviderPingResult,
} from "./keyModel";
import { accountsChanged } from "./platformCounts";
import { ProviderDrawer } from "./ProviderDrawer";
import "./acct-chatgpt-provider.css";

type View = "all" | ProviderBucket;
type FormatFilter = "all" | ApiFormat;

/** 一张供应商卡的高度（量过：没有提示行时 166）。骨架照它画，加载完不跳。 */
const CARD_HEIGHT = 166;

let cachedProviders: KeyProvider[] | null = null;
let cachedProviderStatus: GatewayStatus | null = null;

export function ProviderAccounts({ onGo }: { tabs: ReactNode; onGo: (r: Route) => void }) {
  const [list, setList] = useState<KeyProvider[] | null>(() => cachedProviders);
  const [status, setStatus] = useState<GatewayStatus | null>(() => cachedProviderStatus);
  const [error, setError] = useState<unknown>(null);
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState<FormatFilter>("all");
  const [modal, setModal] = useState<KeyProvider | null | "closed">("closed");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pinging, setPinging] = useState<Set<string>>(() => new Set());
  const [pings, setPings] = useState<Record<string, ProviderPingResult>>({});
  const [bulkPing, setBulkPing] = useState(false);

  const reloadStatus = useCallback(async () => {
    // 网关状态只为拿通道和接力位置；读不到不该把供应商列表一起拖倒。
    try {
      const next = await gateway.status();
      cachedProviderStatus = next;
      setStatus(next);
    } catch {
      setStatus(null);
    }
  }, []);

  const load = useCallback(async () => {
    const [p] = await Promise.allSettled([keyProviders.list(), reloadStatus()]);
    if (p.status === "fulfilled") {
      const next = [...p.value];
      cachedProviders = next;
      setList(next);
      setError(null);
    } else {
      setError(p.reason);
      setList((prev) => prev ?? []);
    }
  }, [reloadStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  // 别处动了网关（抽屉里放进 / 拿出通道、侧栏开关网关），卡上的通道小标跟着变。
  useEffect(() => onGatewayChanged(() => void reloadStatus()), [reloadStatus]);

  // 网关开着时状态会随请求变（冷却、接力）：隔一会儿跟一次。
  useEffect(() => {
    if (!status?.running) return;
    const t = window.setInterval(() => void reloadStatus(), 5000);
    return () => window.clearInterval(t);
  }, [status?.running, reloadStatus]);

  // 供应商可以分几条通道建：并成一份看每一家的状态。
  const lane = useMemo(() => laneOf(status, "provider"), [status]);
  const stateOf = useCallback(
    (p: KeyProvider): GatewayCandidateState | null =>
      lane.candidates.find((c) => c.label.toLowerCase() === p.name.toLowerCase())?.state ?? null,
    [lane],
  );
  const bucketOf = useCallback((p: KeyProvider) => providerBucket(p, stateOf(p), pings[p.id]), [stateOf, pings]);

  const providers = useMemo(() => list ?? [], [list]);

  // 每个筛子上的数都是「点下去会剩几个」：别的筛子照旧下着，只跳过自己那一维。
  const searched = useMemo(() => providers.filter((p) => providerMatches(p, query)), [providers, query]);
  const formatted = useMemo(
    () => (format === "all" ? searched : searched.filter((p) => p.apiFormat === format)),
    [searched, format],
  );
  const shown = useMemo(() => (view === "all" ? formatted : formatted.filter((p) => bucketOf(p) === view)), [formatted, view, bucketOf]);

  const statusItems = useMemo(() => {
    const by: Record<ProviderBucket, number> = { ok: 0, attention: 0, paused: 0 };
    for (const p of formatted) by[bucketOf(p)] += 1;
    const items: StatusPillItem<View>[] = [{ value: "all", label: "全部", count: formatted.length }];
    if (by.ok || view === "ok") items.push({ value: "ok", label: "可用", count: by.ok, dot: "long_lived" });
    if (by.attention || view === "attention") {
      items.push({
        value: "attention",
        label: "需要处理",
        count: by.attention,
        dot: "dead",
        title: "开着却出不了流量：直连测试没通，或网关正因报错晾着它",
      });
    }
    if (by.paused || view === "paused") {
      items.push({ value: "paused", label: "已暂停", count: by.paused, icon: "power", title: "暂停的供应商留在通道里，但不接请求" });
    }
    return items;
  }, [formatted, view, bucketOf]);

  // 接口格式筛子：只有一种格式时没意义，不摆。
  const formats = useMemo(() => FORMAT_ORDER.filter((f) => providers.some((p) => p.apiFormat === f)), [providers]);
  const formatOptions = useMemo(() => {
    const pool = view === "all" ? searched : searched.filter((p) => bucketOf(p) === view);
    // 正选着的那种格式即使此刻一家都没有也留在下拉里，不然键上会突然改口。
    const shownFormats = format === "all" || formats.includes(format) ? formats : [...formats, format];
    return [
      { value: "all" as FormatFilter, label: "全部格式", meta: pool.length },
      ...shownFormats.map((f) => ({ value: f as FormatFilter, label: formatLabel(f), meta: pool.filter((p) => p.apiFormat === f).length })),
    ];
  }, [searched, view, bucketOf, formats, format]);

  const selected = useMemo(() => providers.find((p) => p.id === selectedId) ?? null, [providers, selectedId]);
  const pingTargets = useMemo(() => shown.filter((p) => p.enabled), [shown]);

  function marking(id: string, on: boolean) {
    setPinging((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** 直连这家发一句。`quiet` 给「全部测连通」用：一家一句太吵，最后统一说。 */
  async function ping(p: KeyProvider, quiet = false): Promise<boolean> {
    marking(p.id, true);
    try {
      const r = await keyProviders.ping(p.id);
      setPings((m) => ({ ...m, [p.id]: { ok: true, r, at: Date.now() } }));
      if (!quiet) toast.ok(`「${p.name}」连得通 · ${fmtMs(r.durationMs)}`);
      return true;
    } catch (err) {
      setPings((m) => ({ ...m, [p.id]: { ok: false, error: errorText(err), at: Date.now() } }));
      if (!quiet) toast.error(`「${p.name}」连不上`, { detail: err });
      return false;
    } finally {
      marking(p.id, false);
      if (!quiet) void reloadStatus();
    }
  }

  async function pingAll() {
    const targets = pingTargets;
    if (!targets.length) return;
    setBulkPing(true);
    const bad: string[] = [];
    await eachLimit(targets, 3, async (p) => {
      if (!(await ping(p, true))) bad.push(p.name);
    });
    setBulkPing(false);
    void reloadStatus();
    if (bad.length === 0) {
      toast.ok(targets.length > 1 ? `${targets.length} 家都连得通` : `「${targets[0]!.name}」连得通`);
    } else {
      toast.error(bad.length === targets.length && targets.length > 1 ? `${bad.length} 家都连不上` : `${bad.length} 家连不上`, {
        detail: bad.map((n) => `「${n}」`).join(""),
      });
    }
  }

  async function resetLane() {
    try {
      setStatus(await keyProviders.resetLane());
      gatewayChanged();
      toast.ok("已重置接力状态");
    } catch (err) {
      toast.error("没能重置接力状态", { detail: err });
    }
  }

  async function statusChanged() {
    await reloadStatus();
    gatewayChanged();
  }

  async function saved(p: KeyProvider, pick: ChannelPick | null, created: boolean) {
    setModal("closed");
    await load();
    // 模型清单变了，模型页、接入页列的 `provider/…` 也跟着变。
    gatewayChanged();
    if (!created) {
      toast.ok(`已保存「${p.name}」`);
      return;
    }
    accountsChanged();
    toast.ok(`已添加「${p.name}」`);
    if (pick?.on) {
      // 放之前重读一次：放进已有通道是「整份换掉」它的通道集合，拿旧快照会把别处刚加的冲掉。
      const fresh = await gateway.status().catch(() => status);
      await placeAndToast({ status: fresh, platform: "provider", accountIds: [p.id], target: pick.target, unit: "家", onChanged: reloadStatus });
    }
  }

  const more: MenuItem[] = [
    {
      label: "全部测连通",
      hint: pingTargets.length > 0 ? `逐家直连发一句，看眼前 ${pingTargets.length} 家通不通` : "眼前没有开着的供应商",
      icon: "gauge",
      disabled: bulkPing || pingTargets.length === 0,
      onSelect: () => void pingAll(),
    },
    {
      label: "重置接力状态",
      hint: "清掉耗尽 / 冷却记录，号会重新参与接力",
      icon: "undo",
      sep: true,
      onSelect: () => void resetLane(),
    },
  ];

  const loaded = list !== null;
  const showBar = !loaded || providers.length > 0;

  return (
    <>
      {showBar ? (
        <AccountsToolbar<View>
          status={loaded ? { value: view, items: statusItems, onChange: setView } : undefined}
          search={{ value: query, onChange: setQuery, placeholder: "搜索名称、地址、模型" }}
          filter={
            formats.length > 1 || format !== "all"
              ? {
                  label: "筛选",
                  active: format !== "all" ? 1 : 0,
                  onClear: () => setFormat("all"),
                  children: (
                    <FilterRow label="格式">
                      <Select<FormatFilter> value={format} options={formatOptions} onChange={setFormat} label="接口格式" size="sm" />
                    </FilterRow>
                  ),
                }
              : undefined
          }
          more={loaded ? more : []}
          add={{ label: "添加供应商", onClick: () => setModal(null) }}
        />
      ) : null}

      <ErrorNote error={error} onRetry={() => void load()} />

      {!loaded ? (
        <SkeletonCards height={CARD_HEIGHT} count={2} />
      ) : providers.length === 0 ? (
        // 读失败时上面那条错误已经说了，别再补一句「还没有供应商」：那是另一件事。
        error ? null : (
          <Empty
            icon="key"
            title="还没有供应商"
            action={
              <button type="button" className="btn btn-primary" onClick={() => setModal(null)}>
                <Icon name="plus" size={14} />
                添加供应商
              </button>
            }
          >
            一把 API Key、一个 OpenAI / Anthropic 兼容地址、一张模型清单，放进通道后接入里哪个客户端都能用它。
          </Empty>
        )
      ) : shown.length === 0 ? (
        <Empty
          icon={null}
          title="没有对得上的供应商"
          action={
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery("");
                setFormat("all");
                setView("all");
              }}
            >
              清除筛选
            </button>
          }
        >
          换个关键词，或者放宽筛选。
        </Empty>
      ) : (
        <div className="accts">
          {shown.map((p) => (
            <ProviderCard
              key={p.id}
              p={p}
              status={status}
              state={stateOf(p)}
              ping={pings[p.id]}
              pinging={pinging.has(p.id)}
              highlighted={p.id === selectedId}
              onOpen={() => setSelectedId(p.id)}
              onPing={() => void ping(p)}
              onChanged={reloadStatus}
            />
          ))}
        </div>
      )}

      {selected ? (
        <ProviderDrawer
          provider={selected}
          status={status}
          state={stateOf(selected)}
          ping={pings[selected.id]}
          pinging={pinging.has(selected.id)}
          onClose={() => setSelectedId(null)}
          onPing={() => void ping(selected)}
          onEdit={() => setModal(selected)}
          onChanged={load}
          onStatusChanged={statusChanged}
          onConnect={() =>
            onGo(
              go("connect", {
                channel: "provider",
                model: primaryModel(selected) ? `provider/${primaryModel(selected)}` : undefined,
              }),
            )
          }
        />
      ) : null}

      {modal !== "closed" ? (
        <KeyProviderModal
          initial={modal}
          status={status}
          onClose={() => setModal("closed")}
          onSaved={(p, pick) => void saved(p, pick, modal === null)}
        />
      ) : null}
    </>
  );
}

function ProviderCard({
  p,
  status,
  state,
  ping,
  pinging,
  highlighted,
  onOpen,
  onPing,
  onChanged,
}: {
  p: KeyProvider;
  status: GatewayStatus | null;
  state: GatewayCandidateState | null;
  ping: ProviderPingResult | undefined;
  pinging: boolean;
  highlighted: boolean;
  onOpen: () => void;
  onPing: () => void;
  onChanged: () => Promise<void>;
}) {
  const health = p.enabled ? providerHealth(state) : null;
  const failed = ping && !ping.ok ? ping : null;
  const tone = !p.enabled ? "none" : failed || health?.tone === "bad" ? "bad" : health?.tone === "warn" ? "warn" : "ok";

  const kv = (
    <>
      <div>
        <span>连通</span>
        <b title={ping?.ok ? `${ping.r.model} · ${fmtMs(ping.r.durationMs)}` : "还没测过"}>{ping?.ok ? fmtMs(ping.r.durationMs) : "—"}</b>
      </div>
      <div>
        <span>模型 · {p.models.length}</span>
        <div className="chip-row">
          {p.models.slice(0, 3).map((m) => (
            <span key={m} className="chip" title={m}>
              {m.length > 18 ? `${m.slice(0, 16)}…` : m}
            </span>
          ))}
          {p.models.length > 3 ? (
            <span className="chip" title={p.models.slice(3).join("、")}>
              +{p.models.length - 3}
            </span>
          ) : null}
        </div>
      </div>
    </>
  );

  return (
    <GatewayCard
      logo={<Icon name="key" size={14} />}
      title={p.name}
      plan={formatLabel(p.apiFormat)}
      planClass="plan"
      badges={!p.enabled ? <span className="pill pill-quiet">已暂停</span> : undefined}
      dimmed={!p.enabled}
      highlighted={highlighted}
      tone={tone}
      compact
      kv={failed ? undefined : kv}
      emptyState={failed ? { title: "连不上", hint: failed.error, tone: "bad" } : undefined}
      spend={
        <span className="qf-meta">
          <span className="mono">{hostOf(p.baseUrl)}</span>
          {p.keyTail ? (
            <>
              <i className="qf-sep">·</i>
              <span className="mono">••••{p.keyTail}</span>
            </>
          ) : null}
        </span>
      }
      problem={health && health.tone !== "ok" ? health.text : null}
      refreshing={pinging}
      refreshLabel="测连通"
      chips={
        <ChannelChips
          status={status}
          platform="provider"
          platformLabel="供应商"
          accountId={p.id}
          addable={p.enabled}
          unit="家"
          onChanged={onChanged}
        />
      }
      onOpen={onOpen}
      onRefresh={onPing}
    />
  );
}
