/**
 * Kiro 账号卡。用量是一份套餐点数：还剩多少点、本期用了多少、账期什么时候重置。
 * 卡片骨架（打码、点的颜色、正在用、掉登录提示、末行）在 `DeviceCard`，这里只给点数那一块。
 */
import { VendorLogo } from "../../relay/VendorLogo";
import { meterColor, meterWidth, resetInShort, usageTone } from "../../ui/usage";
import { DeviceCard, pct100, type DeviceCardBase } from "./DeviceListParts";

export function KiroAccountCard({
  prefix,
  isClientActive,
  ...base
}: DeviceCardBase & {
  prefix: string;
  /** 本机 Kiro IDE 此刻登着的就是这个号。 */
  isClientActive?: boolean;
}) {
  const a = base.account;
  const usage = a.kiroUsage ?? null;
  const title = labelOf(a, prefix);
  const plan = usage?.subscriptionTitle || a.planType || "Free";
  const pct = usage ? pct100(usage.percent) : null;
  const resetAt = usage?.resetAt ? Date.parse(usage.resetAt) : null;

  const lower = plan.toLowerCase();
  const planClass = lower.includes("power")
    ? "plan plan-ultra"
    : lower.includes("pro+") || lower.includes("pro plus") || lower.includes("proplus")
      ? "plan plan-proplus"
      : lower.includes("pro")
        ? "plan plan-pro"
        : lower.includes("team") || lower.includes("enterprise")
          ? "plan plan-team"
          : "plan plan-free";

  const remaining = usage && usage.limit != null ? Math.max(0, usage.limit - usage.used) : null;
  // 数字过了阈值才染色，和别的用量行同一套（`usageTone`）：健康的号不点亮成绿。
  const tone = pct == null ? null : usageTone(pct);
  const pctTone = tone && tone !== "ok" ? ` is-${tone}` : "";
  const customQuota =
    usage && pct != null ? (
      <div className="acct-credits-wrap">
        <div className="acct-credits-head">
          <div className="acct-credit-val">
            <b>{qty(remaining ?? usage.used)}</b>
            <span>{remaining != null ? "点可用" : "点已用"}</span>
            {usage.limit != null ? <span className="acct-credit-total">/ {qty(usage.limit)}</span> : null}
          </div>
          <span className={`acct-credit-pct${pctTone}`}>已用 {pct}%</span>
        </div>
        <div className="qc-track">
          <i style={{ width: `${meterWidth(pct)}%`, background: meterColor(pct) }} />
        </div>
        <div className="acct-credits-sub">
          <span>
            本期已用 <b>{qty(usage.used)}</b> 点
            {usage.trialLimit ? (
              <span className="faint">
                <i className="qf-sep">·</i>含试用 {qty(usage.trialUsed)} / {qty(usage.trialLimit)}
              </span>
            ) : null}
          </span>
          <span>{usage.overageEnabled ? "超额扣费已开启" : "无超额扣费"}</span>
        </div>
      </div>
    ) : undefined;

  return (
    <DeviceCard
      {...base}
      title={title}
      logo={<VendorLogo vendor="kiro" size={14} />}
      plan={plan}
      planClass={planClass}
      tag={
        isClientActive ? (
          <span className="pill pill-quiet" title="本机 Kiro IDE 此刻登着这个号">
            客户端在用
          </span>
        ) : undefined
      }
      customQuota={customQuota}
      worst={pct}
      meta={
        resetAt ? (
          <span className="qf-i">
            <span className="qf-k">账期</span>
            <span className="qf-in">{resetInShort(resetAt)}</span>
          </span>
        ) : undefined
      }
      checkedAt={usage?.checkedAt}
    />
  );
}

function labelOf(a: { email: string | null; accountRef: string; label?: string }, prefix: string): string {
  const given = a.label?.trim();
  if (given) return given;
  const email = a.email?.trim();
  return email ? email : `${prefix}…${a.accountRef.slice(-6)}`;
}

function qty(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const rounded = Math.abs(n - Math.round(n)) < 0.05 ? Math.round(n) : Math.round(n * 10) / 10;
  return rounded.toLocaleString("zh-CN");
}
