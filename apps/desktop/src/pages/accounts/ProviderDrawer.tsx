/**
 * 供应商详情抽屉。
 *
 * 标题区：名称、接口格式、此刻的处境，和几件最常按的事 —— 测连通、编辑、接入、「用这家」。
 * 下面先答「网关会不会用它」（通道一节，能就地放进 / 拿出来），再分两页：
 * - 概览与模型：上一次直连测试的结果、网关接力里的处境、声明的模型（点一下复制）；
 * - 凭证与配置：地址、接口格式、Key 放在哪个请求头里、Key 尾号、网站。
 * 页脚：什么时候加的；暂停 / 启用；两步删除。每个动作的结果都是一句 toast。
 */
import { useMemo, useState } from "react";
import { keyProviders } from "../../ipc/api";
import type { GatewayCandidateState, GatewayStatus, KeyProvider } from "../../ipc/types";
import { gatewayChanged } from "../../relay/gatewayBus";
import { confirm } from "../../ui/confirm";
import { CopyButton, Drawer, Health, Icon, Spinner } from "../../ui/primitives";
import { Tabs } from "../../ui/Segmented";
import { toast } from "../../ui/toast";
import { fmtMs } from "../../ui/traffic";
import { channelsOfAccount, isCurrentIn } from "./channelPlacement";
import { agoText, DrawerChannels, DrawerFoot, DrawerSection } from "./ChatGptProviderParts";
import { authHeaderLabel, formatLabel, formatPath, hostOf, providerHealth, type ProviderPingResult } from "./keyModel";
import { accountsChanged } from "./platformCounts";
import "./acct-chatgpt-provider.css";

type Tab = "overview" | "config";

const TABS: Array<{ value: Tab; label: string }> = [
  { value: "overview", label: "概览与模型" },
  { value: "config", label: "凭证与配置" },
];

export function ProviderDrawer({
  provider: p,
  status,
  state,
  ping,
  pinging,
  onClose,
  onPing,
  onEdit,
  onChanged,
  onStatusChanged,
  onConnect,
}: {
  provider: KeyProvider;
  /** 页面拉着的网关状态：通道成员、「正在用」都看它。 */
  status: GatewayStatus | null;
  state: GatewayCandidateState | null;
  ping: ProviderPingResult | undefined;
  pinging: boolean;
  onClose: () => void;
  onPing: () => void;
  onEdit: () => void;
  /** 改了供应商本身（启停、删除）之后，页面重读列表和网关状态。 */
  onChanged: () => Promise<void>;
  /** 只动了通道 / 接力之后，页面重读网关状态。 */
  onStatusChanged: () => Promise<void>;
  onConnect?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [using, setUsing] = useState(false);
  const health = p.enabled ? providerHealth(state) : null;
  const mine = channelsOfAccount(status, "provider", p.id);
  const isLive = mine.some((c) => isCurrentIn(c, p.id));

  async function useIt() {
    setUsing(true);
    try {
      const next = await keyProviders.prefer(p.name);
      await onStatusChanged();
      if (channelsOfAccount(next, "provider", p.id).some((c) => isCurrentIn(c, p.id))) {
        toast.ok(`网关现在先用「${p.name}」`);
      } else {
        toast.info(`网关这会儿还在用别家`, { detail: "它此刻接不了请求（冷却或额度到线），恢复后才会轮到它。" });
      }
    } catch (err) {
      toast.error(`没能让网关先用「${p.name}」`, { detail: err });
    } finally {
      setUsing(false);
    }
  }

  async function setEnabled(on: boolean) {
    if (!on && isLive) {
      const ok = await confirm("网关正在用这家。暂停后下一个请求会换一家，进行中的对话会丢上游缓存。", {
        title: `暂停「${p.name}」？`,
        okLabel: "暂停",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await keyProviders.setEnabled(p.id, on);
      gatewayChanged();
      await onChanged();
      toast.ok(on ? `已启用「${p.name}」` : `已暂停「${p.name}」，网关不会再用它`);
    } catch (err) {
      toast.error(on ? `没能启用「${p.name}」` : `没能暂停「${p.name}」`, { detail: err });
    }
  }

  async function remove() {
    try {
      await keyProviders.remove(p.id);
    } catch (err) {
      toast.error(`没能删除「${p.name}」`, { detail: err });
      throw err;
    }
    toast.ok(`已删除「${p.name}」`);
    accountsChanged();
    gatewayChanged();
    onClose();
    await onChanged();
  }

  const useKey = isLive ? (
    <button type="button" className="btn btn-sm dr-cta" disabled title="网关此刻正先用这家">
      <Icon name="gateway" size={13} />
      网关正在用
    </button>
  ) : (
    <button
      type="button"
      className="btn btn-sm btn-primary dr-cta"
      disabled={using || !p.enabled || mine.length === 0}
      title={!p.enabled ? "它暂停着：先在页脚启用" : mine.length === 0 ? "先把它放进一条通道" : "让网关在它所在的通道里先用这家"}
      onClick={() => void useIt()}
    >
      {using ? <Spinner /> : <Icon name="gateway" size={13} />}
      用这家
    </button>
  );

  const head = (
    <div className="dr-id">
      <div className="dr-title">
        <Icon name="key" size={18} />
        <span className="dr-email selectable truncate" title={p.name}>
          {p.name}
        </span>
        <CopyButton value={p.name} icon label="复制名称" />
      </div>
      <div className="dr-badges">
        <span className="plan">{formatLabel(p.apiFormat)}</span>
        <span className="dr-meta">
          {!p.enabled ? <span>已暂停</span> : health && health.tone !== "ok" ? <Health tone={health.tone}>{health.text}</Health> : null}
          <span className="mono">{hostOf(p.baseUrl)}</span>
          <span>{p.models.length} 个模型</span>
        </span>
      </div>
      <div className="dr-actions">
        <button
          type="button"
          className="btn btn-sm btn-icon btn-soft"
          data-tip={pinging ? "测连通中…" : "测连通"}
          aria-label="测连通"
          disabled={pinging}
          onClick={onPing}
        >
          <Icon name="refresh" size={14} className={pinging ? "is-spinning" : undefined} />
        </button>
        <button type="button" className="btn btn-sm btn-soft" onClick={onEdit}>
          <Icon name="pencil" size={12} />
          编辑
        </button>
        {onConnect ? (
          <button type="button" className="btn btn-sm btn-quiet" onClick={onConnect}>
            接入
          </button>
        ) : null}
        {useKey}
      </div>
    </div>
  );

  const foot = (
    <DrawerFoot
      meta={`${agoText(p.createdAt)}添加`}
      enabled={p.enabled}
      onToggle={setEnabled}
      deleteWarning={
        isLive
          ? "会连同 API Key 一起从本机删掉，不可恢复。网关正在用它，客户端路由指着它的模型会换到别家。"
          : "会连同 API Key 一起从本机删掉，不可恢复；客户端路由指着它的模型会换到别家。"
      }
      onDelete={remove}
    />
  );

  return (
    <Drawer label={`供应商详情 ${p.name}`} onClose={onClose} head={head} footer={foot}>
      <div className="dr-body">
        <DrawerChannels
          status={status}
          platform="provider"
          platformLabel="供应商"
          accountId={p.id}
          enabled={p.enabled}
          addable={p.enabled}
          unit="家"
          onChanged={onStatusChanged}
        />

        <Tabs<Tab> size="sm" value={tab} items={TABS} onChange={setTab} label="供应商详情分页" className="cgp-tabs" />

        {tab === "overview" ? (
          <div className="cgp-pane">
            <PingSection ping={ping} pinging={pinging} health={health} onPing={onPing} />
            <ModelsSection models={p.models} />
          </div>
        ) : (
          <div className="cgp-pane">
            <DrawerSection title="接口">
              <div className="kv">
                <Row label="地址" value={p.baseUrl} copy={p.baseUrl} mono />
                <Row label="接口格式" value={`${formatLabel(p.apiFormat)} · ${formatPath(p.apiFormat)}`} />
                <Row label="认证头" value={authHeaderLabel(p.apiFormat, p.authField)} mono />
                <Row label="API Key" value={p.keyTail ? `••••${p.keyTail}` : "—"} mono />
                {p.website ? <Row label="网站" value={p.website} copy={p.website} mono /> : null}
              </div>
              <p className="cgp-none">Key 只存在本机，这里只看得到尾号。要换 Key、地址或模型，点上面的「编辑」。</p>
            </DrawerSection>
          </div>
        )}
      </div>
    </Drawer>
  );
}

/** 上一次直连测试（不经过网关）和它此刻在网关接力里的处境。 */
function PingSection({
  ping,
  pinging,
  health,
  onPing,
}: {
  ping: ProviderPingResult | undefined;
  pinging: boolean;
  health: ReturnType<typeof providerHealth>;
  onPing: () => void;
}) {
  const at = ping ? `${agoText(new Date(ping.at).toISOString())}测的` : undefined;
  return (
    <DrawerSection title="连通" aside={pinging ? "正在测…" : at}>
      {!ping ? (
        <div className="cgp-line">
          <span className="cgp-none">还没测过。直连这家发一句，看 Key、地址、模型通不通。</span>
          <button type="button" className="btn btn-sm" disabled={pinging} onClick={onPing}>
            {pinging ? <Spinner /> : <Icon name="refresh" size={12} />}
            测一次
          </button>
        </div>
      ) : (
        <>
          <div className="kv">
            {ping.ok ? (
              <>
                <Row label="结果" value={`连得通 · ${fmtMs(ping.r.durationMs)}`} />
                <Row label="模型" value={ping.r.model || "—"} mono />
                {ping.r.text ? <Row label="回复" value={`“${ping.r.text.trim()}”`} /> : null}
              </>
            ) : (
              <Row label="结果" value="连不上" tone="bad" />
            )}
            {health && health.tone !== "ok" ? <Row label="接力" value={health.text} tone={health.tone === "bad" ? "bad" : undefined} /> : null}
          </div>
          {/* 上游的原话整段给出来：一行截断的「403：积分…」看不出该去充值还是换 Key。 */}
          {!ping.ok ? <p className="cgp-reason selectable">{ping.error}</p> : null}
        </>
      )}
    </DrawerSection>
  );
}

/** 声明的模型：点一下复制。多了给一个筛子。 */
function ModelsSection({ models }: { models: string[] }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? models.filter((m) => m.toLowerCase().includes(q)) : models;
  }, [models, query]);

  async function copy(m: string) {
    try {
      await navigator.clipboard.writeText(m);
      toast.ok(`已复制 ${m}`);
    } catch (err) {
      toast.error("没能复制", { detail: err });
    }
  }

  const search =
    models.length > 8 ? (
      <label className="ti-search cgp-model-search">
        <Icon name="search" size={12} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc 先清空；空了再交给抽屉去关（Esc 栈认 defaultPrevented）。
            if (e.key === "Escape" && query) {
              e.preventDefault();
              setQuery("");
            }
          }}
          placeholder="筛选模型"
          spellCheck={false}
          aria-label="筛选模型"
        />
      </label>
    ) : undefined;

  return (
    <DrawerSection title={`模型 · ${models.length}`} aside={search}>
      {shown.length > 0 ? (
        <div className="cgp-models">
          {shown.map((m) => (
            <button key={m} type="button" className="cgp-model" title="点一下复制" onClick={() => void copy(m)}>
              <span className="truncate">{m}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="cgp-none">{models.length ? "没有对得上的模型。" : "还没声明模型，点「编辑」加几个。"}</p>
      )}
      {models.length ? (
        <p className="cgp-none">
          网关里写成 <code className="mono">provider/模型名</code>；几家都声明同一个模型时按通道里的顺序接力。
        </p>
      ) : null}
    </DrawerSection>
  );
}

function Row({
  label,
  value,
  copy,
  mono,
  tone,
}: {
  label: string;
  value: string;
  copy?: string;
  mono?: boolean;
  tone?: "bad";
}) {
  return (
    <div className="kv-row">
      <span className="kv-k">{label}</span>
      <span className="kv-v">
        <span className={`truncate${mono ? " mono" : ""}${tone === "bad" ? " cgp-v-bad" : ""}`} title={value}>
          {value}
        </span>
        {copy ? <CopyButton value={copy} icon label={`复制${label}`} /> : null}
      </span>
    </div>
  );
}
