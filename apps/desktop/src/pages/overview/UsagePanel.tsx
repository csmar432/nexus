/**
 * 概览上的「用量」：本地网关处理过的请求与 tokens。
 *
 * 头上一行：标题、模型筛选、统计范围（今天 / 7 天 / 30 天）。
 * 左边是数：tokens 合计与构成（一条分段条）、请求数、缓存命中、首字、失败率；右边是请求走势。
 * 选了某个模型时只摆这一模型真有的数（tokens、请求、失败率）—— 账本里按模型只记了这几样，
 * 输入 / 输出的拆分和首字中位数都是全局的，不能按比例编一个出来。走势图始终是全部模型。
 *
 * 账本里一条都还没有（`since == null`）时，整张卡换成四步引导（`SetupGuide`）：
 * 这时候摆一张空图没有用，告诉用户还差哪一步才有用。
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { gateway } from "../../ipc/api";
import type { UsageNamed, UsageSummary, UsageTotals } from "../../ipc/types";
import type { Route } from "../../shell/nav";
import { formatModelName } from "../../ui/models";
import { pollWhileVisible } from "../../ui/pollWhileVisible";
import { Icon, useEscapeLayer } from "../../ui/primitives";
import { compactNumber, errorRate, errorTone, fmtMs, isUnused, niceMax, trafficPoints, type TrafficPoint, type UsageRange } from "../../ui/traffic";
import { SetupGuide } from "./SetupGuide";
import type { SetupFacts } from "./setup";

export type { UsageRange } from "../../ui/traffic";

const RANGES: { id: UsageRange; label: string }[] = [
  { id: 1, label: "今天" },
  { id: 7, label: "7 天" },
  { id: 30, label: "30 天" },
];

const usageCache = new Map<UsageRange, UsageSummary>();

export function UsagePanel({
  range,
  onRange,
  gatewayRunning,
  setup,
  startingGateway,
  onStartGateway,
  onGo,
  reloadKey,
  onDataLoaded,
}: {
  range: UsageRange;
  onRange: (r: UsageRange) => void;
  gatewayRunning: boolean;
  /** 四步引导要看的数：网关快照与 Cursor 账号数，父级已经读着，传进来不再另读一遍。 */
  setup: SetupFacts;
  startingGateway: boolean;
  onStartGateway: () => void;
  onGo: (r: Route) => void;
  /** 变了就重拉：父级按「刷新」时递增。 */
  reloadKey: number;
  onDataLoaded?: (data: UsageSummary) => void;
}) {
  const [snapshot, setSnapshot] = useState(() => ({ range, data: usageCache.get(range), failed: false }));
  const [retry, setRetry] = useState(0);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const data = (snapshot.range === range ? snapshot.data : usageCache.get(range)) ?? null;
  const failed = snapshot.range === range && snapshot.failed;
  const model = data?.byModel.some((m) => m.name === selectedModel) ? selectedModel : null;

  useEffect(() => pollWhileVisible(async (current) => {
    try {
      const result = await gateway.usage(range);
      if (!current()) return;
      usageCache.set(range, result);
      setSnapshot({ range, data: result, failed: false });
      onDataLoaded?.(result);
    } catch {
      if (current()) setSnapshot({ range, data: usageCache.get(range), failed: true });
    }
  }, gatewayRunning ? 15_000 : 0), [range, gatewayRunning, reloadKey, onDataLoaded, retry]);

  const activeTotals: UsageTotals = useMemo(() => {
    if (!data) return { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, ttftP50Ms: null, durationP50Ms: null };
    return range === 1 ? data.today : data.window;
  }, [data, range]);

  // 账本里一条都没有：换范围也还是空的，整张卡换成四步引导。网关开着时上面的轮询照跑，
  // 第一条请求一进账本，这里自己变回用量走势。
  if (!failed && isUnused(data)) {
    return <SetupGuide facts={setup} startingGateway={startingGateway} onStartGateway={onStartGateway} onGo={onGo} />;
  }

  return (
    <section className="ovw-card ovw-usage" aria-label="用量">
      <header className="ovw-card-head">
        <h2 className="ovw-card-title">用量</h2>
        <span className="grow" />
        {data && data.byModel.length > 0 ? <ModelSelect models={data.byModel} selectedModel={model} onSelect={setSelectedModel} /> : null}
        <div className="ti-tabs is-sm" role="tablist" aria-label="统计范围">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="tab"
              className={`ti-tab${range === r.id ? " is-active" : ""}`}
              aria-selected={range === r.id}
              onClick={() => onRange(r.id)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </header>

      {failed ? (
        <div className="ovw-blank" role="status">
          <p className="ovw-blank-title">{data ? "刷新失败，当前显示上次的用量" : "读不到用量记录"}</p>
          <button type="button" className="ti-key is-sm" onClick={() => {
            setSnapshot({ range, data: usageCache.get(range), failed: false });
            setRetry((n) => n + 1);
          }}>
            重试
          </button>
        </div>
      ) : null}
      {data ? (
        <Body data={data} range={range} activeTotals={activeTotals} selectedModel={model} />
      ) : !failed ? (
        <div className="ovw-usage-body" aria-busy="true" aria-label="正在读取用量">
          <div className="skeleton" style={{ height: 196 }} />
          <div className="skeleton" style={{ height: 196 }} />
        </div>
      ) : null}
    </section>
  );
}

/** 模型筛选：一枚键帽，点开一列候选（多于 5 个时带搜索）。选回「全部模型」就是清除。 */
function ModelSelect({
  models,
  selectedModel,
  onSelect,
}: {
  models: UsageNamed[];
  selectedModel: string | null;
  onSelect: (m: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);

  // Esc 走全局的层栈：只收这一层，不连带关掉底下开着的请求详情或弹窗。
  useEscapeLayer(open, () => setOpen(false));

  // 点外面收起。
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const filtered = useMemo(() => {
    if (!search.trim()) return models;
    const q = search.trim().toLowerCase();
    return models.filter((m) => m.name.toLowerCase().includes(q) || formatModelName(m.name).toLowerCase().includes(q));
  }, [models, search]);

  const pick = (m: string | null) => {
    onSelect(m);
    setOpen(false);
    setSearch("");
  };

  return (
    <div className="ovw-pick" ref={popoverRef}>
      <button
        type="button"
        className={`ti-key is-sm ovw-pick-btn${open ? " is-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{selectedModel ? formatModelName(selectedModel) : "全部模型"}</span>
        <Icon name="chevron" size={11} className="ovw-pick-chev" />
      </button>

      {open ? (
        <div className="ovw-pick-pop" role="listbox">
          {models.length > 5 ? (
            <label className="ti-search">
              <Icon name="search" size={13} />
              <input type="text" placeholder="搜索模型" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
            </label>
          ) : null}
          <div className="ovw-pick-list">
            <button type="button" role="option" aria-selected={selectedModel === null} className={`ovw-pick-opt${selectedModel === null ? " is-on" : ""}`} onClick={() => pick(null)}>
              <span className="ovw-pick-name">全部模型</span>
              <span className="ovw-pick-meta num">{models.reduce((acc, m) => acc + m.calls, 0)} 次</span>
            </button>
            {filtered.map((m) => (
              <button
                key={m.name}
                type="button"
                role="option"
                aria-selected={selectedModel === m.name}
                className={`ovw-pick-opt${selectedModel === m.name ? " is-on" : ""}`}
                onClick={() => pick(m.name)}
                title={m.name}
              >
                <span className="ovw-pick-name truncate">{formatModelName(m.name)}</span>
                <span className="ovw-pick-meta num">{m.calls} 次</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Body({
  data,
  range,
  activeTotals,
  selectedModel,
}: {
  data: UsageSummary;
  range: UsageRange;
  activeTotals: UsageTotals;
  selectedModel: string | null;
}) {
  const modelStat = useMemo(() => (selectedModel ? (data.byModel.find((m) => m.name === selectedModel) ?? null) : null), [data.byModel, selectedModel]);

  const calls = modelStat ? modelStat.calls : activeTotals.calls;
  const errors = modelStat ? modelStat.errors : activeTotals.errors;
  const input = activeTotals.inputTokens;
  const cache = activeTotals.cacheReadTokens;
  const output = activeTotals.outputTokens;
  const totalTokens = modelStat ? modelStat.tokens : input + output + cache;
  // 一笔缓存读取都没记到（多半是上游不报）时命中率无从说起：写「—」，不写一个像量出来的「0%」。
  const cacheHit = cache > 0 ? hitRate(cache, cache + input) : "—";
  const tone = errorTone(errors, calls);
  const points = useMemo(() => trafficPoints(data, range, new Date().getHours()), [data, range]);

  const parts = [
    { id: "input", label: "输入", n: input },
    { id: "cache", label: "缓存读取", n: cache },
    { id: "output", label: "输出", n: output },
  ];

  return (
    <div className="ovw-usage-body">
      <div className="ovw-usage-stats">
        <div>
          <div className="ovw-total">
            <span className="ovw-total-v num">{compactNumber(totalTokens)}</span>
            <span className="ovw-total-unit">Tokens</span>
          </div>
          <p className="ovw-total-sub num">
            {calls.toLocaleString()} 次请求
            {modelStat ? ` · ${formatModelName(modelStat.name)}` : ""}
          </p>
        </div>

        {modelStat ? null : (
          <div className="ovw-mix">
            <div className="ovw-mix-bar" role="img" aria-label={parts.map((x) => `${x.label} ${compactNumber(x.n)}`).join("，")}>
              {parts.map((x) => (x.n > 0 ? <i key={x.id} className={`is-${x.id}`} style={{ flexGrow: x.n }} /> : null))}
            </div>
            <dl className="ovw-mix-legend">
              {parts.map((x) => (
                <div key={x.id}>
                  <dt>
                    <i className={`is-${x.id}`} aria-hidden />
                    {x.label}
                  </dt>
                  <dd className="num">{x.n > 0 ? compactNumber(x.n) : "—"}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        <dl className="ovw-facts">
          {modelStat ? null : (
            <div>
              <dt>缓存命中</dt>
              <dd className="num">{cacheHit}</dd>
            </div>
          )}
          {modelStat ? null : (
            <div>
              <dt>首字</dt>
              <dd className="num">{fmtMs(activeTotals.ttftP50Ms)}</dd>
            </div>
          )}
          <div>
            <dt>失败率</dt>
            <dd className={`num${tone ? ` is-${tone}` : ""}`}>{errorRate(errors, calls)}</dd>
          </div>
        </dl>
      </div>

      <div className="ovw-usage-chart">
        <div className="ovw-legend" aria-hidden>
          {/* 筛了模型时左边那些数变了、图没变：说一句它画的是谁，免得两边对不上。 */}
          {modelStat ? <span className="ovw-legend-note">走势：全部模型</span> : null}
          <span>
            <i className="is-ok" />
            请求
          </span>
          <span>
            <i className="is-err" />
            失败
          </span>
        </div>
        <Chart points={points} empty={range === 1 ? "今天还没有请求" : `这 ${range} 天没有请求`} />
      </div>
    </div>
  );
}

/** 命中率：不到 1% 写「<1%」，免得四舍五入成「0%」又像没命中过。 */
function hitRate(hit: number, total: number): string {
  const pct = (hit / total) * 100;
  return pct < 1 ? "<1%" : `${Math.round(pct)}%`;
}

/* ── 折线图 ───────────────────────────────────────────────────────────────── */

function linePath(pts: [number, number][]): string {
  return pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
}

function areaPath(pts: [number, number][]): string {
  if (pts.length < 2) return "";
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  return `${linePath(pts)} L${last[0]} 100 L${first[0]} 100 Z`;
}

function Chart({ points, empty }: { points: TrafficPoint[]; empty: string }) {
  const [at, setAt] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const n = points.length;
  const max = useMemo(() => niceMax(points.map((p) => p.calls)), [points]);
  const hasAny = points.some((p) => p.calls > 0);

  const xAt = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const yAt = (v: number) => 100 - (v / max) * 100;
  const okPts: [number, number][] = points.map((p, i) => [xAt(i), yAt(p.calls)]);

  const track = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = plot.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || n === 0) return;
    const rel = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    setAt(n <= 1 ? 0 : Math.round(rel * (n - 1)));
  };

  const hovered = at != null ? points[at] : undefined;
  const flip = at != null && n > 1 && at / (n - 1) > 0.5;

  return (
    <div className="chart">
      <div className="chart-y">
        <span className="num">{compactNumber(max)}</span>
        <span className="num">{max >= 2 ? compactNumber(max / 2) : ""}</span>
        <span className="num">0</span>
      </div>

      <div ref={plot} className="chart-plot" onPointerMove={track} onPointerDown={track} onPointerLeave={() => setAt(null)}>
        {[0, 25, 50, 75].map((pct) => (
          <i key={pct} className="chart-grid" style={{ top: `${pct}%` }} />
        ))}
        <i className="chart-grid is-base" style={{ bottom: 0 }} />

        {hasAny ? (
          <svg className="chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <defs>
              <linearGradient id="usage-fill-ok" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" className="chart-stop-ok" style={{ stopOpacity: 0.18 }} />
                <stop offset="100%" className="chart-stop-ok" style={{ stopOpacity: 0 }} />
              </linearGradient>
            </defs>
            <path d={areaPath(okPts)} fill="url(#usage-fill-ok)" />
            <path d={linePath(okPts)} className="chart-line chart-line-ok" vectorEffect="non-scaling-stroke" />
          </svg>
        ) : (
          <p className="chart-empty">{empty}</p>
        )}

        {hasAny ? points.map((p, i) => (p.errors > 0 ? <span key={p.key} className="chart-mark" style={{ left: `${xAt(i)}%`, top: `${yAt(p.errors)}%` }} aria-hidden /> : null)) : null}

        {hasAny && n > 0 && at == null ? <span className="chart-end" style={{ left: `${xAt(n - 1)}%`, top: `${okPts[n - 1]![1]}%` }} aria-hidden /> : null}

        {hasAny && hovered && at != null ? (
          <>
            <span className="chart-cursor" style={{ left: `${xAt(at)}%` }} aria-hidden />
            <span className="chart-dot is-ok" style={{ left: `${xAt(at)}%`, top: `${okPts[at]![1]}%` }} aria-hidden />
            {hovered.errors > 0 ? <span className="chart-dot is-err" style={{ left: `${xAt(at)}%`, top: `${yAt(hovered.errors)}%` }} aria-hidden /> : null}
            <div className={`chart-tip${flip ? " is-flip" : ""}`} style={{ left: `${xAt(at)}%` }}>
              <p className="chart-tip-title">{hovered.title}</p>
              {hovered.calls === 0 ? (
                <p className="chart-tip-none">没有请求</p>
              ) : (
                <>
                  <div className="chart-tip-row">
                    <i className="is-ok" />
                    <span>请求</span>
                    <b className="num">{hovered.calls}</b>
                  </div>
                  {hovered.errors ? (
                    <div className="chart-tip-row">
                      <i className="is-err" />
                      <span>失败</span>
                      <b className="num">{hovered.errors}</b>
                    </div>
                  ) : null}
                  <div className="chart-tip-row is-foot">
                    <span>Tokens</span>
                    <b className="num">{compactNumber(hovered.tokens)}</b>
                  </div>
                </>
              )}
            </div>
          </>
        ) : null}
      </div>

      <div className="chart-x">
        {points.map((p, i) =>
          p.tick ? (
            <span key={p.key} className={`chart-xl${i === n - 1 ? " is-now" : ""}${n > 1 && i === 0 ? " is-first" : n > 1 && i === n - 1 ? " is-last" : ""}`} style={{ left: `${xAt(i)}%` }}>
              {p.tick}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}
