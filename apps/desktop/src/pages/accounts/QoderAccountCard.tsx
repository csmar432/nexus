/**
 * Qoder 账号卡。套餐额度、加购、组织席位各一行；头上一枚小标说是国际版还是国内版。
 * 卡片骨架（打码、点的颜色、正在用、掉登录提示、末行）在 `DeviceCard`，这里只给用量那一块。
 */
import { VendorLogo } from "../../relay/VendorLogo";
import { DeviceCard, deviceUsable, pct100, type DeviceCardBase } from "./DeviceListParts";
import { bucketLabel, qoderPlan, qoderRegion, qoderTitle, usedPercent } from "./qoder";

export function QoderAccountCard(base: DeviceCardBase) {
  const a = base.account;
  const usage = a.qoderUsage ?? null;
  const plan = usage ? qoderPlan(a) : "Qoder";
  const pct = usedPercent(usage);
  const rawResetAt = usage?.resetAt ? Date.parse(usage.resetAt) : null;
  // 上游偶尔给一个几年后的「重置日」（组织席位）：那不是额度周期，不上卡。
  const resetAt =
    rawResetAt && Number.isFinite(rawResetAt) && rawResetAt > Date.now() && rawResetAt - Date.now() < 90 * 86_400_000
      ? rawResetAt
      : null;

  const lower = plan.toLowerCase();
  const planClass = lower.includes("pro")
    ? "plan plan-pro"
    : lower.includes("team") || lower.includes("enterprise") || plan.includes("团队")
      ? "plan plan-team"
      : "plan plan-free";

  const rows =
    usage?.buckets
      .filter((b) => b.percent != null)
      .slice(0, 3)
      .map((b, idx) => {
        const p = pct100(b.percent!);
        return {
          key: b.id,
          label: bucketLabel(b),
          hint: `${bucketLabel(b)}已用 ${p}%`,
          percent: p,
          resetAt: idx === 0 ? resetAt : null,
        };
      }) ?? [];

  const usable = deviceUsable(a);
  const empty = !usable
    ? { title: "查不到用量", hint: "更新 PAT 后才查得到" }
    : usage?.unlimited
      ? { title: "组织共享席位", hint: "额度由组织统一分配，这里不计数" }
      : undefined;

  return (
    <DeviceCard
      {...base}
      title={qoderTitle(a)}
      logo={<VendorLogo vendor="qoder" size={14} />}
      plan={plan}
      planClass={planClass}
      tag={<span className="pill pill-quiet">{qoderRegion(a.backend)}</span>}
      rows={rows}
      empty={empty}
      worst={pct}
      checkedAt={usage?.checkedAt}
      problem={a.status === "active" && !a.hasToken ? "本机的 PAT 不在了" : undefined}
      reloginLabel="更新"
    />
  );
}
