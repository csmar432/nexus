/**
 * Antigravity 账号卡。和 ChatGPT 同一副骨架：Gemini / Claude 各一行已用比例。
 * 没有查到的窗口不补一条 100%。
 */
import type { DeviceAccount, GatewayCandidate } from "../../ipc/types";
import { timeAgo } from "../../ui/format";
import { VendorLogo } from "../../relay/VendorLogo";
import { Icon, Spinner } from "../../ui/primitives";
import { GatewayCard } from "./GatewayCard";
import {
  antigravityQuotaRows,
  formatTierLabel,
  hasArgon4Access,
  planClassName,
} from "./antigravity";

export function AntigravityAccountCard({
  account: a,
  prefix,
  lane,
  isClientActive,
  switchingClient,
  refreshing,
  onSwitchClient,
  onRelogin,
  onRefresh,
  onOpen,
}: {
  account: DeviceAccount;
  prefix: string;
  lane: GatewayCandidate | null;
  disabled: boolean;
  isClientActive?: boolean;
  switchingClient?: boolean;
  refreshing?: boolean;
  onToggle: (on: boolean) => void;
  onUse?: () => void;
  onSwitchClient?: () => void;
  onRelogin: () => void;
  onRemove: () => void;
  onRefresh?: () => void;
  onNote?: (note: string | null) => void;
  onOpen?: () => void;
}) {
  const needsLogin = a.status !== "active";
  const title = a.label || a.email || (prefix && !a.accountRef.includes("@") ? `${prefix}…${a.accountRef.slice(-6)}` : a.accountRef);
  const usage = a.antigravityUsage;
  const forbidden = usage?.lastStatus === "forbidden";
  const rawPlan = usage?.tierName || a.tier || a.planType;
  const plan = rawPlan ? formatTierLabel(rawPlan) : null;
  const planClass = planClassName(rawPlan);
  const rows = antigravityQuotaRows(usage);
  const hasArgon = hasArgon4Access(usage);

  const emptyState = needsLogin
    ? { title: "需重新授权", tone: "warn" as const }
    : forbidden
      ? { title: "账号被拒绝", hint: "上游不再接受这个号", tone: "bad" as const }
      : { title: "尚未同步用量" };

  const isCustomProject = Boolean(
    a.projectId && !a.projectId.includes("aicode-consumer")
  );
  const footSpend = (
    <span className="qf-meta">
      {isCustomProject ? <span className="mono">{a.projectId}</span> : null}
      {isCustomProject && a.createdAt ? <i className="qf-sep">·</i> : null}
      {a.createdAt ? <span className="qf-stamp">{timeAgo(a.createdAt)}添加</span> : null}
    </span>
  );

  const headerBadges = hasArgon ? (
    <span className="pill pill-argon" title="账号支持 Gemini 4 Argon 前沿旗舰模型">
      ✦ Argon 4
    </span>
  ) : null;

  const channelPill = isClientActive ? (
    <span
      className="pill pill-client-active tiny"
      title="本机反重力客户端当前正在登录此账号"
    >
      <i className="status-dot is-long_lived" style={{ width: 6, height: 6 }} />
      反重力当前登录
    </span>
  ) : undefined;

  const extraActions = onSwitchClient && !needsLogin ? (
    <button
      type="button"
      className={`ibtn ibtn-switch-client${isClientActive ? " is-active" : ""}`}
      disabled={switchingClient}
      onClick={(e) => {
        e.stopPropagation();
        onSwitchClient();
      }}
      title={
        isClientActive
          ? "反重力客户端当前正在登录此账号"
          : "一键切号登录到反重力客户端"
      }
      aria-label="切号到反重力客户端"
    >
      {switchingClient ? (
        <Spinner />
      ) : (
        <Icon
          name={isClientActive ? "check" : "switcher"}
          size={13}
          style={isClientActive ? { color: "var(--ok)" } : undefined}
        />
      )}
    </button>
  ) : null;

  return (
    <GatewayCard
      logo={<VendorLogo vendor="google" size={14} />}
      title={title}
      plan={plan}
      planClass={planClass}
      badges={headerBadges}
      channelPill={channelPill}
      current={lane?.state.kind === "current"}
      dimmed={needsLogin || forbidden || a.status === "dead" || !a.enabled}
      tone={needsLogin || forbidden || a.status === "dead" ? "bad" : !a.enabled ? "none" : rows.some((r) => (r.percent ?? 0) >= 90) ? "bad" : rows.some((r) => (r.percent ?? 0) >= 70) ? "warn" : rows.length ? "ok" : "none"}
      rows={rows}
      emptyState={rows.length === 0 ? emptyState : undefined}
      spend={footSpend}
      stamp={usage?.checkedAt ? `${timeAgo(usage.checkedAt)}更新` : null}
      problem={needsLogin ? a.lastError : forbidden ? "上游拒绝了这个账号" : null}
      needsLogin={needsLogin}
      refreshing={refreshing}
      extraActions={extraActions}
      onOpen={onOpen}
      onRefresh={onRefresh}
      onRelogin={onRelogin}
    />
  );
}
