/**
 * 账单页：上面是订阅实付（Stripe 门户），下面是用量花费（dashboard）。
 *
 * 两套数不是同一口径。门户说的是「下个月扣多少、有没有券」；用量说的是
 * 「这个账期 Auto / API 烧了多少」。混在一个大数里会把 $0 Ultra 和花了 $21
 * 的用量叠成一句糊涂话，所以分成两段。
 *
 * 都不套卡：大数直接坐在分区（`DrawerSection`）里，下面几行发丝线隔开的键值；排行、发票、调用明细
 * 这几张表去外框和竖线，只留极淡的横线，悬停那一行浅洗一层。颜色只给状态（点、条）和 Auto / API
 * 两类花费。动作的结果一律 toast；只有打开时自动查账单没查成，才在那一段里留一条带原因的状态条。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Account, AccountBilling, BillingDiscount, BillingInvoice, ModelUsage, UsageEventItem, UsageEventsReport } from "../../ipc/types";
import { accounts } from "../../ipc/api";
import { Banner, ErrorNote, Icon, Spinner } from "../../ui/primitives";
import { Segmented } from "../../ui/Segmented";
import { toast } from "../../ui/toast";
import { canQueryUsage, canUseDashboard } from "../../ui/accounts";
import { compactNumber } from "../../ui/traffic";
import {
  collectionLabel,
  discountOffText,
  discountStateLabel,
  durationText,
  intervalLabel,
  invoiceStatusLabel,
  productName,
  subStatusAlert,
  subStatusLabel,
} from "../../ui/billing";
import {
  bonusSpend,
  creditPoints,
  daysText,
  meterColor,
  meterWidth,
  money,
  moneyFx,
  moneyShort,
  onDemandText,
  pctText,
  planRegime,
  shortDate,
  shortDateTime,
  spendPace,
  startOfLocalDay,
  type SpendPace,
} from "../../ui/usage";
import { agoText, DrawerSection } from "./ChatGptProviderParts";
import { Dot, KvRow } from "./CursorDrawerParts";

export function BillTab({ account, onReload }: { account: Account; onReload: () => Promise<void> }) {
  const u = account.usage;
  const [range, setRange] = useState<BillRange>("cycle");

  return (
    <div className="cdr-pane">
      <SubscriptionBill account={account} onReload={onReload} />
      {u ? (
        <UsageSpend account={account} range={range} onRange={setRange} />
      ) : (
        <DrawerSection title="用量花费">
          <p className="cgp-none">还没查过用量。刷一次用量，这里才有花费明细。</p>
        </DrawerSection>
      )}
    </div>
  );
}

/* ── 订阅实付 ─────────────────────────────────────────────────────────────── */

/**
 * 订阅账单：套餐 · 付费周期 · 折扣结论领头，下一次实付是那个大数，打了折就把标价划掉摆在前面。
 * 下面只留大数说不清的几件事（优惠券、账期、订阅出了状况），不再把标价、应付、账期、币种
 * 摆成四格又说一遍。
 */
function SubscriptionBill({ account, onReload }: { account: Account; onReload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  /** 打开时自动查的那一次没查成：留在这一段里说，「检查订阅账单」就是重试。手动查失败只 toast。 */
  const [autoError, setAutoError] = useState<unknown>(null);
  const tried = useRef(false);
  const b = account.billing;
  const can = canUseDashboard(account);
  const isXSub = planRegime(account.usage) === "x";

  async function check(auto: boolean) {
    setBusy(true);
    try {
      await accounts.refreshBilling(account.id);
    } catch (err) {
      if (auto) setAutoError(err);
      else toast.error("没读到订阅账单", { detail: err });
      setBusy(false);
      return;
    }
    setAutoError(null);
    await onReload();
    setBusy(false);
    if (!auto) toast.ok("订阅账单已更新");
  }

  useEffect(() => {
    // X 订阅新号的账单与预充值已迁至 grok.com/dashboard/billing，不自动打旧版 Cursor Stripe 门户制造报错；仍保留下方手动按钮查历史发票。
    if (tried.current || b || !can || isXSub) return;
    tried.current = true;
    void check(true);
    // 只在第一次打开、还没有快照时自动查。失败后交给按钮，避免抽屉一开就连打门户。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id]);

  const refresh = (
    <button
      type="button"
      className="btn btn-sm btn-icon btn-quiet"
      data-tip={busy ? "正在读账单…" : "检查订阅账单"}
      aria-label="检查订阅账单"
      disabled={busy || !can}
      onClick={() => void check(false)}
    >
      <Icon name="refresh" size={13} className={busy ? "is-spinning" : undefined} />
    </button>
  );

  if (!b) {
    const waiting = !autoError && (busy || (can && !isXSub && !tried.current));
    return (
      <DrawerSection title="订阅账单" aside={isXSub ? "The X Subscription" : undefined}>
        {waiting ? (
          <p className="cdr-wait">
            <Spinner />
            正在读 Stripe 账单门户…
          </p>
        ) : (
          <>
            <p className="cgp-none">
              {isXSub
                ? "The X Subscription 的订阅账单、席位与预充值积分已迁至 grok.com/dashboard/billing 统一管理；若该账号由旧版 Cursor 迁来且留有历史 Stripe 发票，仍可手动读取。"
                : can
                  ? "还没查过订阅实付。查一次会打开 Cursor 的 Stripe 门户，读套餐标价、优惠券和历史发票；门户密钥不会留下。"
                  : "现在查不了订阅账单：要一把 refresh_token，或一把还活着的 session token。"}
            </p>
            <ErrorNote error={autoError} />
            {can ? (
              <div className="cdr-acts">
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void check(false)}>
                  {busy ? <Spinner /> : <Icon name="refresh" size={13} />}
                  {isXSub ? "尝试读取旧版 Stripe 发票" : "检查订阅账单"}
                </button>
              </div>
            ) : null}
          </>
        )}
      </DrawerSection>
    );
  }

  const ccy = b.currency;
  const list = b.listPrice;
  const payable = b.currentAmount;
  const discounted = b.discountState === "active" && list != null && payable != null && payable < list;
  const cadence = [productName(b), intervalLabel(b.interval)].filter(Boolean).join(" · ");
  const alert = subStatusAlert(b.subscriptionStatus);
  const coupon = b.discount && b.discountState !== "none" ? b.discount : null;
  const period = b.currentPeriodStart != null || b.currentPeriodEnd != null;
  const invoices = b.invoices ?? [];

  return (
    <>
      <DrawerSection
        title="订阅账单"
        aside={
          <>
            {agoText(b.fetchedAt)}更新
            {refresh}
          </>
        }
      >
        <div className="cdr-bill">
          <span className="cdr-bill-k">
            <span className="truncate">{cadence || "订阅"}</span>
            <DiscountTag state={b.discountState} />
          </span>
          <span className="cdr-hero">
            {discounted ? (
              <>
                <s className="cdr-hero-was mono">{moneyFx(list, ccy)}</s>
                <span className="cdr-hero-arrow" aria-hidden>
                  →
                </span>
              </>
            ) : null}
            <span className="cdr-hero-num mono">{moneyFx(payable ?? list, ccy)}</span>
            <span className="cdr-hero-k">下次实付</span>
          </span>
          <span className="cdr-bill-sub">{renewalCopy(b)}</span>
        </div>
        {coupon || period || alert ? (
          <div className="kv">
            {coupon ? <CouponRow discount={coupon} currency={ccy} /> : null}
            {period ? (
              <KvRow
                label="账期"
                value={`${shortDateTime(b.currentPeriodStart)} → ${shortDateTime(b.currentPeriodEnd)}`}
                sub={collectionLabel(b.collectionMethod) || undefined}
                mono
              />
            ) : null}
            {/* 订阅中是默认态，摆出来是噪音：出了状况（试用、欠费、已取消…）才占一行。 */}
            {alert ? (
              <KvRow
                label="订阅"
                value={
                  <>
                    <Dot tone={alert} />
                    {subStatusLabel(b.subscriptionStatus)}
                  </>
                }
              />
            ) : null}
          </div>
        ) : null}
      </DrawerSection>

      <DrawerSection title="历史发票" aside={invoices.length ? `${invoices.length} 张` : undefined}>
        {!invoices.length ? (
          <p className="cgp-none">门户里没有发票。新号或团队成员常见。</p>
        ) : (
          <div className="inv-rows">
            {invoices.map((inv, i) => (
              <InvoiceRow key={`${inv.number ?? inv.created ?? i}`} inv={inv} fallbackCurrency={ccy} />
            ))}
          </div>
        )}
      </DrawerSection>
    </>
  );
}

/** 折扣结论：中性小标，结论只由前面那颗点说 —— 生效绿；结束了、说不准琥珀；没有折扣不点。 */
function DiscountTag({ state }: { state: AccountBilling["discountState"] }) {
  const dot = state === "active" ? "ok" : state === "expired" || state === "unknown" ? "warn" : null;
  return (
    <span className="cdr-tag">
      {dot ? <Dot tone={dot} /> : null}
      {state === "unknown" ? "折扣未知" : discountStateLabel(state)}
    </span>
  );
}

/** 优惠券一行：减多少是值，叫什么、怎么个有效法是前面那句弱字。 */
function CouponRow({ discount, currency }: { discount: BillingDiscount; currency?: string }) {
  const off = discountOffText(discount, currency);
  const name = discount.name || "优惠券";
  const how = durationText(discount);
  const until = discount.endsAt ? shortDate(discount.endsAt) : null;
  const sub = (
    <>
      {off ? name : null}
      {off && (how || until) ? " · " : null}
      {how}
      {how && until ? " · " : null}
      {until ? (
        <>
          至 <span className="mono">{until}</span>
        </>
      ) : null}
    </>
  );
  return (
    <KvRow
      label="优惠券"
      value={off || name}
      sub={off || how || until ? sub : undefined}
      mono={Boolean(off)}
      hint={[name, how, until ? `至 ${until}` : "", off].filter(Boolean).join(" · ")}
    />
  );
}

function InvoiceRow({ inv, fallbackCurrency }: { inv: BillingInvoice; fallbackCurrency?: string }) {
  const ccy = inv.currency ?? fallbackCurrency;
  const coupons = (inv.discounts ?? []).map((d) => d.name).filter(Boolean).join(" · ");
  const line = inv.lines?.[0]?.description || inv.description || "发票";
  const paid = inv.amountPaid ?? inv.total;
  const listed = inv.subtotal;
  const cut = listed != null && paid != null && paid < listed;
  // 已付是常态，不着色；待付、收不回来的才多一颗琥珀点。
  const dot = inv.status === "open" || inv.status === "uncollectible" ? "warn" : null;
  return (
    <div className="inv-row cdr-trow">
      <span className="inv-when mono">{shortDate(inv.created)}</span>
      <span className="inv-what">
        <span className="truncate" title={line}>
          {line}
        </span>
        {coupons ? <small className="truncate">{coupons}</small> : null}
      </span>
      <span className="inv-st cdr-inv-st">
        {dot ? <Dot tone={dot} /> : null}
        {invoiceStatusLabel(inv.status) || "—"}
      </span>
      <span className="inv-pay mono">
        {cut ? <s>{moneyFx(listed, ccy)}</s> : null}
        <b>{moneyFx(paid, ccy)}</b>
      </span>
    </div>
  );
}

/** 大数下面那一句：什么时候续、按什么价续。标价和券名已经在上面和下面，这里不再说一遍。 */
function renewalCopy(b: AccountBilling): ReactNode {
  const when = b.currentPeriodEnd ? <span className="mono">{shortDate(b.currentPeriodEnd)}</span> : null;
  if (b.cancelAtPeriodEnd) {
    return when ? <>已预约在 {when} 取消，到期不再扣款</> : <>已预约在账期末取消，到期不再扣款</>;
  }
  switch (b.discountState) {
    case "active":
      return when ? <>{when} 续费，已算上当前折扣</> : <>下次续费已算上当前折扣</>;
    case "expired":
      return when ? <>券已经用完，{when} 起按标价续费</> : <>券已经用完，下次按标价续费</>;
    case "none":
      return when ? <>{when} 按这个价续费，当前没有折扣</> : <>当前没有折扣</>;
    default:
      return <>门户没给全折扣信息，下次扣多少还说不准；再检查一次</>;
  }
}

/* ── 用量花费 ─────────────────────────────────────────────────────────────── */

type BillRange = "cycle" | "week" | "today";

const RANGE_LABEL: Record<BillRange, string> = { cycle: "本账期", week: "近 7 天", today: "今天" };
const RANGE_HEAD: Record<BillRange, string> = { cycle: "本期消费", week: "近 7 天消费", today: "今天消费" };
const RANGE_ITEMS = (Object.keys(RANGE_LABEL) as BillRange[]).map((value) => ({ value, label: RANGE_LABEL[value] }));

interface RangeView {
  /** 这段时间花了多少，美分；没有这个数时为 null（写「—」，不写 $0.00）。 */
  cents: number | null;
  models: ModelUsage[];
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

function rangeView(u: NonNullable<Account["usage"]>, range: BillRange): RangeView {
  if (range !== "cycle") {
    const w = range === "week" ? u.week : u.today;
    const models = [...(w?.byModel ?? [])].sort((a, b) => b.cents - a.cents);
    return {
      cents: w?.cents ?? null,
      models,
      tokens: { input: w?.inputTokens ?? 0, output: w?.outputTokens ?? 0, cacheRead: w?.cacheReadTokens ?? 0, cacheWrite: w?.cacheWriteTokens ?? 0 },
    };
  }
  const models = [...(u.byModel ?? [])].sort((a, b) => b.cents - a.cents);
  const sum = (pick: (m: ModelUsage) => number) => models.reduce((s, m) => s + pick(m), 0);
  return {
    cents: u.spendCents ?? (models.length ? sum((m) => m.cents) : null),
    models,
    tokens: {
      input: u.inputTokens ?? sum((m) => m.input),
      output: u.outputTokens ?? sum((m) => m.output),
      cacheRead: u.cacheReadTokens ?? sum((m) => m.cacheRead),
      cacheWrite: u.cacheWriteTokens ?? sum((m) => m.cacheWrite),
    },
  };
}

function UsageSpend({
  account,
  range,
  onRange,
}: {
  account: Account;
  range: BillRange;
  onRange: (r: BillRange) => void;
}) {
  const u = account.usage!;
  const now = Date.now();
  const hasWindows = Boolean(u.today && u.week);
  const shown: BillRange = hasWindows ? range : "cycle";
  const view = rangeView(u, shown);
  const pace = spendPace(u, now);

  const byTier = view.models.reduce(
    (acc, m) => {
      if (m.tier === 2) acc.auto += m.cents;
      else if (m.tier === 1) acc.api += m.cents;
      else acc.other += m.cents;
      return acc;
    },
    { auto: 0, api: 0, other: 0 },
  );
  const tierTotal = byTier.auto + byTier.api + byTier.other;

  return (
    <>
      <DrawerSection
        title="用量花费"
        aside={hasWindows ? <Segmented size="sm" value={shown} items={RANGE_ITEMS} onChange={onRange} label="花费范围" /> : undefined}
      >
        {u.via === "apiKey" ? (
          <Banner tone="warn" title="基础用量" hint="session 不可用，花费来自 crsr_ API Key 兑票后的逐条事件：没有账期百分比和 Stripe 订阅详情。" />
        ) : null}
        <div className="cdr-bill">
          <span className="cdr-bill-k">{RANGE_HEAD[shown]}</span>
          <span className="cdr-hero">
            <span className="cdr-hero-num mono">{money(view.cents)}</span>
          </span>
          <span className="cdr-bill-sub">{shown === "cycle" ? cycleSub(u, pace) : windowSub(view, shown, u.spendCents ?? null, pace)}</span>
        </div>
        {tierTotal > 0 ? (
          <TierSplit auto={byTier.auto} api={byTier.api} other={byTier.other} total={tierTotal} />
        ) : shown !== "cycle" ? (
          <p className="cgp-none">{shown === "today" ? "今天还没有消费。" : "近 7 天没有消费。"}</p>
        ) : null}
        {!hasWindows && canQueryUsage(account) ? <p className="cgp-none">刷新一次用量，就能按「今天 / 近 7 天」看花费。</p> : null}
      </DrawerSection>

      {shown === "cycle" && pace ? <PaceSection pace={pace} usage={u} /> : null}

      <DrawerSection title="按模型消费" aside={view.models.length ? `${view.models.length} 个模型 · 按花费排序` : undefined}>
        {view.models.length === 0 ? (
          <p className="cgp-none">{shown === "cycle" ? "这个账期还没有按模型的消费明细。" : "这段时间没有按模型的消费明细。"}</p>
        ) : (
          <ModelRanking rows={view.models} />
        )}
      </DrawerSection>

      {view.tokens.input || view.tokens.output ? (
        <DrawerSection title="Tokens" aside={RANGE_LABEL[shown]}>
          <div className="cdr-stats">
            <Stat k="输入" v={compactNumber(view.tokens.input)} />
            <Stat k="输出" v={compactNumber(view.tokens.output)} />
            <Stat k="缓存读" v={compactNumber(view.tokens.cacheRead)} />
            <Stat k="缓存写" v={compactNumber(view.tokens.cacheWrite)} />
          </div>
        </DrawerSection>
      ) : null}

      <UsageEventsSection account={account} range={shown} />
    </>
  );
}

const Sep = () => (
  <span className="cdr-sep" aria-hidden>
    ·
  </span>
);

/**
 * 本账期大数下面那一句。四本账各说各的：订阅额度还剩多少、按需扣了多少、免费加量白送了多少、积分还剩几个。
 * 以前拿 included + bonus 对着额度算「超支」，一个 Pro 号会显示成「超支 $68」，可那是白送的。
 */
function cycleSub(u: NonNullable<Account["usage"]>, pace: SpendPace | null): ReactNode {
  if (pace?.budget != null) {
    const bonus = bonusSpend(u);
    const onDemandUsed = u.onDemandEnabled && (u.onDemandUsedCents ?? 0) > 0 ? u.onDemandUsedCents! : null;
    return (
      <>
        额度 <b className="mono">{money(pace.budget)}</b>
        <Sep />
        还剩 <b className="mono">{money(pace.remaining)}</b>
        {onDemandUsed != null ? (
          <>
            <Sep />
            按需 <b className="mono">{money(onDemandUsed)}</b>
          </>
        ) : null}
        {bonus != null ? (
          <>
            <Sep />
            免费加量 <b className="mono">{money(bonus)}</b>
          </>
        ) : null}
        {u.creditGrantRemainingCents != null ? (
          <>
            <Sep />
            赠送积分 <b className="mono">{creditPoints(u.creditGrantRemainingCents)}</b>
          </>
        ) : null}
      </>
    );
  }
  if (u.cycleStart || u.cycleEnd) {
    return (
      <>
        账期{" "}
        <b className="mono">
          {shortDateTime(u.cycleStart)} → {shortDateTime(u.cycleEnd)}
        </b>
      </>
    );
  }
  return null;
}

/** 今天 / 近 7 天大数下面那一句：日均、和本期日均比、占本期多少。 */
function windowSub(view: RangeView, shown: BillRange, cycleSpend: number | null, pace: SpendPace | null): ReactNode {
  const cents = view.cents;
  if (cents == null) return null;
  const share = cycleSpend != null && cycleSpend > 0 ? Math.min(100, (cents / cycleSpend) * 100) : null;
  const vsAvg = shown === "today" && pace && pace.perDay > 0 ? ((cents - pace.perDay) / pace.perDay) * 100 : null;
  const parts: ReactNode[] = [];
  if (shown === "week") {
    parts.push(
      <>
        日均 <b className="mono">{money(cents / 7)}</b>
      </>,
    );
  }
  if (vsAvg != null && pace) {
    parts.push(
      <>
        本期日均 <b className="mono">{money(pace.perDay)}</b>
      </>,
      Math.abs(vsAvg) < 5 ? (
        "和日均差不多"
      ) : (
        <>
          比日均{vsAvg > 0 ? "高" : "低"} <b className="mono">{Math.round(Math.abs(vsAvg))}%</b>
        </>
      ),
    );
  }
  if (share != null) {
    parts.push(
      <>
        占本期 <b className="mono">{share < 1 && cents > 0 ? "<1" : Math.round(share)}%</b>
      </>,
    );
  }
  return parts.map((p, i) => (
    <span key={i}>
      {i > 0 ? <Sep /> : null}
      {p}
    </span>
  ));
}

/** 花费按 Auto / 点名 API / 其他分色的一根条 + 图例。分类的颜色是数据，不是状态，留着。 */
function TierSplit({ auto, api, other, total }: { auto: number; api: number; other: number; total: number }) {
  const parts = [
    { key: "auto", label: "Auto", cents: auto },
    { key: "api", label: "点名 API", cents: api },
    { key: "other", label: "其他", cents: other },
  ].filter((p) => p.cents > 0);
  const pct = (c: number) => Math.round((c / total) * 100);
  return (
    <div className="bill-split">
      <div className="bill-split-cap">
        <span>花费构成</span>
        <span className="mono">共 {money(total)}</span>
      </div>
      <span className="bill-split-bar">
        {parts.map((p) => (
          <i key={p.key} className={`is-${p.key}`} style={{ width: `${(p.cents / total) * 100}%` }} title={`${p.label} ${money(p.cents)} · ${pct(p.cents)}%`} />
        ))}
      </span>
      <span className="bill-legend">
        {parts.map((p) => (
          <span key={p.key}>
            <i className={`is-${p.key}`} />
            {p.label} <b className="mono">{money(p.cents)}</b>
            <span className="bill-legend-pct mono">{pct(p.cents)}%</span>
          </span>
        ))}
      </span>
    </div>
  );
}

/** 四格数字的一格：标签、数（等宽）、一句弱字。`tone` 只点一颗点，数本身不染色；`text` 是写成词的值。 */
function Stat({ k, v, sub, tone, text }: { k: string; v: ReactNode; sub?: ReactNode; tone?: "warn" | "bad"; text?: boolean }) {
  return (
    <div className="cdr-stat">
      <span className="cdr-stat-k">{k}</span>
      <span className={text ? "cdr-stat-v" : "cdr-stat-v mono"}>
        {tone ? <Dot tone={tone} /> : null}
        {v}
      </span>
      {sub ? <span className="cdr-stat-sub">{sub}</span> : null}
    </div>
  );
}

function PaceSection({ pace, usage: u }: { pace: SpendPace; usage: NonNullable<Account["usage"]> }) {
  const od = onDemandText(u);
  const over = pace.budget != null && pace.projected > pace.budget;
  const spent = pace.remaining != null && pace.remaining <= 0;
  return (
    <DrawerSection
      title="账期节奏"
      aside={
        <span>
          第 <span className="mono">{Math.ceil(pace.elapsedDays)}</span> / <span className="mono">{Math.round(pace.totalDays)}</span> 天
        </span>
      }
    >
      {pace.budget != null && pace.remaining != null ? <PaceBar pace={pace} budget={pace.budget} remaining={pace.remaining} /> : null}
      <div className="cdr-stats">
        <Stat k="日均" v={moneyShort(pace.perDay)} sub={`近 ${daysText(pace.elapsedDays)}`} />
        <Stat
          k="预计账期末"
          v={moneyShort(pace.projected)}
          tone={over ? "warn" : undefined}
          sub={pace.budget == null ? "照当前日均" : over ? `超额度 ${moneyShort(pace.projected - pace.budget)}` : "在额度内"}
        />
        <Stat
          k="剩余额度"
          v={pace.remaining == null ? "—" : spent ? "已用完" : moneyShort(pace.remaining)}
          text={spent}
          tone={spent ? "bad" : undefined}
          sub={
            pace.remaining == null
              ? "没有额度信息"
              : spent
                ? "超出的部分走按需"
                : pace.runwayDays == null
                  ? "还没开始花"
                  : pace.runwayDays >= pace.totalDays - pace.elapsedDays
                    ? "够用到重置"
                    : `照日均还能撑 ${daysText(pace.runwayDays)}`
          }
        />
        <Stat k="按需" v={u.onDemandEnabled ? od.value : "未开启"} text={!u.onDemandEnabled} sub={u.onDemandEnabled ? od.sub : "额度用完即停"} />
      </div>
    </DrawerSection>
  );
}

/**
 * 节奏条：花费进度按额度填色，一道细刻度标着账期走到哪了。填色越过刻度 = 花得比时间快。
 * 结论那句是中性字，快了、慢了、用完了前面点一颗点。
 */
function PaceBar({ pace, budget, remaining }: { pace: SpendPace; budget: number; remaining: number }) {
  const spentPct = budget > 0 ? Math.min(100, ((budget - remaining) / budget) * 100) : 0;
  const timePct = Math.min(100, (pace.elapsedDays / pace.totalDays) * 100);
  const ahead = pace.aheadPct ?? 0;
  const verdict: { tone: "ok" | "warn" | "bad" | null; text: string } =
    remaining <= 0
      ? { tone: "bad", text: "额度已用完" }
      : ahead > 8
        ? { tone: "warn", text: `比时间快 ${Math.round(ahead)} 个点` }
        : ahead < -8
          ? { tone: "ok", text: `比时间慢 ${Math.round(-ahead)} 个点` }
          : { tone: null, text: "节奏正常" };
  return (
    <div className="pace">
      <span className="pace-track" title={`额度已用 ${pctText(spentPct)} · 账期已过 ${pctText(timePct)}`}>
        <i className="pace-fill" style={{ width: `${meterWidth(spentPct)}%`, background: meterColor(spentPct) }} />
        <i className="pace-tick" style={{ left: `${timePct}%` }} />
      </span>
      <span className="pace-legend">
        <span>
          额度已用 <b className="mono">{pctText(spentPct)}</b>
        </span>
        <span className="pace-time">
          <i />
          账期已过 <b className="mono">{pctText(timePct)}</b>
        </span>
        <span className="pace-verdict cdr-verdict">
          {verdict.tone ? <Dot tone={verdict.tone} /> : null}
          {verdict.text}
        </span>
      </span>
    </div>
  );
}

/** 按模型的排行：序号 / 模型 / 条 / 花费 / Tokens 入出。等宽数字右对齐，一列扫下来小数点对齐。 */
function ModelRanking({ rows }: { rows: ModelUsage[] }) {
  const top = rows[0]?.cents || 0;
  return (
    <div className="bill-rows">
      <div className="bill-row cdr-thead" aria-hidden>
        <span />
        <span>模型</span>
        <span />
        <span>花费</span>
        <span>Tokens 入 / 出</span>
      </div>
      {rows.map((m, i) => (
        <div
          key={m.model}
          className="bill-row cdr-trow"
          title={`${m.model} · 输入 ${compactNumber(m.input)} · 输出 ${compactNumber(m.output)}${m.cacheRead ? ` · 缓存读 ${compactNumber(m.cacheRead)}` : ""}`}
        >
          <span className="bill-i mono">{i + 1}</span>
          <span className="bill-model">
            <span className="mono truncate">{m.model}</span>
            {m.tier === 2 ? <span className="cdr-tier">Auto</span> : m.tier === 1 ? <span className="cdr-tier">API</span> : null}
          </span>
          <span className="bill-bar">
            <i className={m.tier === 2 ? "is-auto" : m.tier === 1 ? "is-api" : "is-other"} style={{ width: `${top > 0 ? Math.max(2, (m.cents / top) * 100) : 0}%` }} />
          </span>
          <span className="bill-cents mono">{money(m.cents)}</span>
          <span className="bill-tok mono">
            {compactNumber(m.input)} / {compactNumber(m.output)}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── 调用明细 ─────────────────────────────────────────────────────────────── */

/** 「19:17:02」配「11/05」：和抽屉里别处的日期同一个写法。 */
function callTime(ts: number): { time: string; date: string } {
  if (!ts) return { time: "—", date: "" };
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return { time: `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`, date: shortDate(ts) };
}

/**
 * 一次调用算哪一类。Cursor 给的 `kind` 是一串内部枚举（`USAGE_EVENT_KIND_…`、`usage-based`），
 * 不原样摆：翻成几句人话，原文留在悬停提示里。
 */
function eventKind(ev: UsageEventItem): { label: string; charged: boolean } {
  if (ev.chargedCents > 0) return { label: "按需", charged: true };
  const k = (ev.kind ?? "").toLowerCase();
  if (/errored|aborted|not[_-]?charged/.test(k)) return { label: "不计费", charged: false };
  if (/api[_-]?key/.test(k)) return { label: "自带 Key", charged: false };
  if (/usage[_-]?based|on[_-]?demand/.test(k)) return { label: "按需", charged: false };
  return { label: "额度内", charged: false };
}

function CallRow({ ev }: { ev: UsageEventItem }) {
  const t = callTime(ev.timestamp);
  const kind = eventKind(ev);
  const totalTok = ev.inputTokens + ev.outputTokens;
  return (
    <div className="call-row cdr-trow">
      <div className="call-time" title={ev.timestamp ? new Date(ev.timestamp).toLocaleString("zh-CN") : undefined}>
        <span className="call-time-val mono">{t.time}</span>
        <span className="call-time-date mono">{t.date}</span>
      </div>
      <div className="call-model-wrap">
        <span className="call-model-name mono truncate" title={ev.model}>
          {ev.model || "—"}
        </span>
        {ev.isHeadless ? <span className="call-headless-tag">后台</span> : null}
      </div>
      <div>
        <span className={kind.charged ? "cdr-call-kind" : "cdr-call-kind is-quiet"} title={ev.kind || undefined}>
          {kind.charged ? <Dot tone="warn" /> : null}
          {kind.label}
        </span>
      </div>
      <div
        className="call-tokens-cell"
        title={`输入 ${compactNumber(ev.inputTokens)} · 输出 ${compactNumber(ev.outputTokens)}${ev.cacheReadTokens ? ` · 缓存读 ${compactNumber(ev.cacheReadTokens)}` : ""}${ev.cacheWriteTokens ? ` · 缓存写 ${compactNumber(ev.cacheWriteTokens)}` : ""}`}
      >
        <span className="call-tokens-total mono">{compactNumber(totalTok)}</span>
        <span className="call-tokens-detail mono">
          入 {compactNumber(ev.inputTokens)} / 出 {compactNumber(ev.outputTokens)}
          {ev.cacheReadTokens ? ` · 读 ${compactNumber(ev.cacheReadTokens)}` : ""}
        </span>
      </div>
      <div className="call-cost-cell">
        {ev.chargedCents > 0 ? (
          <span className="call-cost-charged mono">{money(ev.chargedCents)}</span>
        ) : ev.totalCents > 0 ? (
          // 额度内的那一笔也有个折算价：弱字摆出来，说清楚不另扣钱。
          <span className="call-cost-included mono" title={`额度内，折算 ${money(ev.totalCents)}，不另扣钱`}>
            {money(ev.totalCents)}
          </span>
        ) : (
          <span className="call-cost-free">免费</span>
        )}
      </div>
    </div>
  );
}

/**
 * 调用明细（官方 GetFilteredUsageEvents）。打开、翻页、刷新都是在读这一段的数据：读失败了就地留一条
 * 带原因的状态条和「重试」，不弹 toast —— 这是这一段自己的加载状态，不是谁按出来的动作结果。
 */
function UsageEventsSection({ account, range }: { account: Account; range: BillRange }) {
  const [report, setReport] = useState<UsageEventsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [page, setPage] = useState(1);
  const can = canUseDashboard(account) || account.hasApiKey;
  const u = account.usage;

  const { startMs, endMs } = useMemo(() => {
    const now = Date.now();
    if (range === "today") return { startMs: startOfLocalDay(now), endMs: now };
    if (range === "week") return { startMs: startOfLocalDay(now) - 6 * 86_400_000, endMs: now };
    return { startMs: u?.cycleStart, endMs: u?.cycleEnd };
  }, [range, u?.cycleStart, u?.cycleEnd]);

  const loadEvents = useCallback(
    async (targetPage = 1) => {
      if (!can) return;
      setLoading(true);
      setError(null);
      try {
        const res = await accounts.listUsageEvents(account.id, { page: targetPage, pageSize: 25, startMs, endMs });
        setReport(res);
        setPage(targetPage);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    },
    [account.id, can, startMs, endMs],
  );

  useEffect(() => {
    void loadEvents(1);
  }, [loadEvents]);

  const totalPages = report ? Math.max(1, Math.ceil(report.totalCount / report.pageSize)) : 1;
  const aside = (
    <>
      {report ? (
        <span>
          共 <span className="mono">{report.totalCount}</span> 次 · {RANGE_LABEL[range]}
        </span>
      ) : (
        RANGE_LABEL[range]
      )}
      <button
        type="button"
        className="btn btn-sm btn-icon btn-quiet"
        disabled={loading || !can}
        data-tip={loading ? "正在拉取…" : "刷新调用明细"}
        aria-label="刷新调用明细"
        onClick={() => void loadEvents(page)}
      >
        <Icon name="refresh" size={13} className={loading ? "is-spinning" : undefined} />
      </button>
    </>
  );

  return (
    <DrawerSection title="调用明细" aside={aside}>
      {!can ? (
        <p className="cgp-none">要一把有效的 session token 或 crsr_ API Key，才能看官方的逐次调用记录。</p>
      ) : error ? (
        <>
          <ErrorNote error={error} />
          <div className="cdr-acts">
            <button type="button" className="btn btn-sm" onClick={() => void loadEvents(page)}>
              重试
            </button>
          </div>
        </>
      ) : loading && (!report || report.events.length === 0) ? (
        <p className="cdr-wait">
          <Spinner />
          正在拉取官方调用记录…
        </p>
      ) : !report || report.events.length === 0 ? (
        <p className="cgp-none">{range === "today" ? "今天还没有调用记录。" : range === "week" ? "近 7 天没有调用记录。" : "这个账期还没有调用记录。"}</p>
      ) : (
        <div className="call-table cdr-calls">
          <div className="call-head">
            <span>时间</span>
            <span>模型</span>
            <span>类型</span>
            <span>Tokens</span>
            <span>费用</span>
          </div>
          <div className="call-rows">
            {report.events.map((ev, i) => (
              <CallRow key={`${ev.timestamp}-${i}`} ev={ev} />
            ))}
          </div>
          {totalPages > 1 ? (
            <div className="call-pagination">
              <span className="call-page-stat faint">
                第 <span className="mono">{report.page}</span> / <span className="mono">{totalPages}</span> 页
              </span>
              <div className="call-page-btns">
                <button type="button" className="btn btn-sm btn-quiet" disabled={page <= 1 || loading} onClick={() => void loadEvents(page - 1)}>
                  ‹ 上一页
                </button>
                <button type="button" className="btn btn-sm btn-quiet" disabled={page >= totalPages || loading} onClick={() => void loadEvents(page + 1)}>
                  下一页 ›
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </DrawerSection>
  );
}
