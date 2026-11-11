/**
 * Antigravity 账号卡。用量按模型族分组（Gemini / Claude & GPT / Gemini 4 Argon），每组 5 小时、7 天各一行；
 * 没查到的窗口不补一条 100%。卡片骨架（打码、点的颜色、正在用、掉登录提示、末行）在 `DeviceCard`。
 *
 * 切号到本机 Antigravity 客户端、启停、备注、删除都在抽屉里；卡上只说「客户端在用」，只留刷新和授权。
 */
import { VendorLogo } from "../../relay/VendorLogo";
import { DeviceCard, type DeviceCardBase } from "./DeviceListParts";
import { antigravityQuotaRows, formatTierLabel, planClassName } from "./antigravity";

export function AntigravityAccountCard({
  prefix,
  isClientActive,
  // 网关页的号池还按老样子传这几样；这些动作都挪进了抽屉，卡上不再用。
  disabled: _disabled,
  switchingClient: _switchingClient,
  onToggle: _onToggle,
  onUse: _onUse,
  onSwitchClient: _onSwitchClient,
  onRemove: _onRemove,
  onNote: _onNote,
  ...base
}: DeviceCardBase & {
  prefix: string;
  /** 本机 Antigravity 客户端此刻登着的就是这个号。 */
  isClientActive?: boolean;
  disabled?: boolean;
  switchingClient?: boolean;
  onToggle?: (on: boolean) => void;
  onUse?: () => void;
  onSwitchClient?: () => void;
  onRemove?: () => void;
  onNote?: (note: string | null) => void;
}) {
  const a = base.account;
  const title =
    a.label || a.email || (prefix && !a.accountRef.includes("@") ? `${prefix}…${a.accountRef.slice(-6)}` : a.accountRef);
  const usage = a.antigravityUsage;
  const rawPlan = usage?.tierName || a.tier || a.planType;
  const rows = antigravityQuotaRows(usage);
  const worst = rows.length ? Math.max(...rows.map((r) => r.percent ?? 0)) : null;
  // 自己的 GCP 项目才值得写出来；默认那个 aicode-consumer 人人都一样。
  const customProject = a.projectId && !a.projectId.includes("aicode-consumer") ? a.projectId : null;

  // 头上只留这一枚：切号前要知道动的是不是 IDE 正在用的那个号。
  // 原来还有一枚「Argon 4」，撤了 —— 它靠名字里有没有 `argon` 判断，而没权限的号上游给的是
  // `gemini-4-argon-disabled`，于是张张卡都挂着。真有权限的号，下面本来就有一整组
  // 「Gemini 4 Argon」的额度条，那里说的是还剩多少，比一枚「有权限」有用。
  const tag = isClientActive ? (
    <span className="pill pill-quiet" title="本机 Antigravity 客户端此刻登着这个号">
      客户端在用
    </span>
  ) : undefined;

  return (
    <DeviceCard
      {...base}
      title={title}
      logo={<VendorLogo vendor="google" size={14} />}
      plan={rawPlan ? formatTierLabel(rawPlan) : null}
      planClass={planClassName(rawPlan)}
      tag={tag}
      rows={rows}
      worst={worst}
      meta={customProject ? <span className="mono">{customProject}</span> : undefined}
      checkedAt={usage?.checkedAt}
    />
  );
}
