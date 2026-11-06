/**
 * Grok Build 账号卡。订阅号看周期额度；API Key 号没有套餐用量，就不编一条，只说是哪把 Key。
 * 卡片骨架（打码、点的颜色、正在用、掉登录提示、末行）在 `DeviceCard`，这里只给用量那一块。
 */
import { VendorLogo } from "../../relay/VendorLogo";
import { DeviceCard, deviceIsApiKey, pct100, windowLabel, type DeviceCardBase } from "./DeviceListParts";

export function GrokAccountCard({ prefix, ...base }: DeviceCardBase & { prefix: string }) {
  const a = base.account;
  const isApiKey = deviceIsApiKey(a);
  const quota = a.usage ?? null;
  const title = a.label || a.email || `${prefix}…${a.accountRef.slice(-6)}`;
  const plan = isApiKey ? "API Key" : a.subscriptionTier || quota?.subscriptionTier || a.planType || "SuperGrok";
  const pct = !isApiKey && quota?.creditUsagePercent != null ? pct100(quota.creditUsagePercent) : null;
  const resetAt = quota?.periodEnd ? Date.parse(quota.periodEnd) : null;
  const label = `Grok ${windowLabel(quota?.periodType)}`;

  const lower = plan.toLowerCase();
  const planClass = isApiKey
    ? "plan pill-key"
    : lower.includes("super") || lower.includes("premium+")
      ? "plan plan-ultra"
      : lower.includes("premium") || lower.includes("pro")
        ? "plan plan-pro"
        : "plan plan-free";

  const kv = isApiKey ? (
    <>
      <div>
        <span>Key</span>
        <b className="mono">••••{a.keyHint || a.accountRef.slice(-6)}</b>
      </div>
      <div>
        <span>计费</span>
        <b>按 Tokens 扣余额</b>
      </div>
      <div>
        <span>能力</span>
        <b>{a.mediaEligible ? "对话 + 生图" : "对话"}</b>
      </div>
    </>
  ) : undefined;

  return (
    <DeviceCard
      {...base}
      title={title}
      logo={<VendorLogo vendor="xai" size={14} />}
      plan={plan}
      planClass={planClass}
      tag={!isApiKey && a.mediaEligible ? <span className="pill pill-quiet">生图</span> : undefined}
      rows={pct != null ? [{ key: "credit", label, hint: `${label}已用 ${pct}%`, percent: pct, resetAt }] : undefined}
      kv={kv}
      worst={pct}
      metered={!isApiKey}
      checkedAt={quota?.checkedAt}
      problem={isApiKey ? "这把 Key 用不了了" : undefined}
      onRefresh={isApiKey ? undefined : base.onRefresh}
    />
  );
}
