/**
 * ZCode 账号卡。没有可查询的 Credits 计数，就不画一条假进度：身子只说是哪把 Key、什么形式、走哪个上游。
 * 卡片骨架（打码、点的颜色、正在用、掉登录提示、末行）在 `DeviceCard`。
 */
import { VendorLogo } from "../../relay/VendorLogo";
import { DeviceCard, type DeviceCardBase } from "./DeviceListParts";

export function ZcodeAccountCard({ prefix, ...base }: DeviceCardBase & { prefix: string }) {
  const a = base.account;
  const title = a.label || a.email || `${prefix}…${a.accountRef.slice(-6)}`;
  const isStartPlan = a.plan === "start-plan" || (!a.hasApiKey && a.hasJwt);
  const team = a.family?.includes("team") ?? false;
  const plan = isStartPlan ? "体验套餐" : team ? "团队版" : a.family?.includes("individual") ? "个人版" : "编码套餐";
  const planClass = isStartPlan ? "plan plan-free" : team ? "plan plan-team" : "plan plan-pro";
  // ZCode 的 keyHint 是 key 的**前**几位，所以省略号在后面。
  const keyText = a.keyHint ? `${a.keyHint}…` : `…${a.accountRef.slice(-6)}`;

  const kv = (
    <>
      <div>
        <span>Key</span>
        <b className="mono">{keyText}</b>
      </div>
      <div>
        <span>形式</span>
        <b>{a.hasApiKey ? "永久 API Key" : "客户端令牌"}</b>
      </div>
      <div>
        <span>上游</span>
        <b>{a.provider === "bigmodel" ? "智谱开放平台" : "Z.ai"}</b>
      </div>
    </>
  );

  return (
    <DeviceCard
      {...base}
      title={title}
      logo={<VendorLogo vendor="zhipu" size={14} />}
      plan={plan}
      planClass={planClass}
      kv={kv}
      metered={false}
      checkedAt={a.lastCheckedAt}
      checkedVerb="检查"
      problem={a.status === "dead" ? undefined : "官方客户端里的登录失效了"}
      reloginLabel="导入"
    />
  );
}
