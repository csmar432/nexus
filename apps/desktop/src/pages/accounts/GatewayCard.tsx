/**
 * 网关账号卡。和 ChatGPT 同一副骨架：身份、档位、用量行、重置、一枚刷新。
 * 启停、备注、删除都在抽屉里，卡片上不再各排一套按钮。
 */
import { useState, type ReactNode } from "react";
import { channelsOfPlatform } from "../../gateway/channels";
import { gateway as gatewayApi } from "../../ipc/api";
import { useRelay } from "../../relay/useRelay";
import { ACCOUNT_PLATFORMS, go, routeHash } from "../../shell/nav";
import { AccountLine, FootResets, QuotaRows, type RailTone } from "../../ui/AccountLine";
import { Icon } from "../../ui/primitives";
import "./membership.css";

export type GatewayQuotaRow = {
  key: string;
  label: string;
  hint: string;
  percent: number | null;
  note?: string;
  resetText?: string | null;
  resetAt?: number | null;
  group?: string;
  groupTag?: string;
};

export type GatewayEmptyState = {
  title: string;
  hint?: string;
  tone?: "default" | "warn" | "bad";
};

export function GatewayCard({
  logo,
  title,
  plan,
  planClass,
  badges,
  tone = "none",
  current: _current,
  currentLabel,
  dimmed,
  highlighted,
  rows,
  cols,
  customQuota,
  kv,
  blank,
  emptyState,
  resets,
  spend,
  stamp,
  problem,
  problemDetail,
  needsLogin,
  refreshing,
  refreshLabel = "刷新用量",
  reloginLabel = "授权",
  compact,
  channelPill,
  recentActivity,
  extraActions,
  chips,
  onOpen,
  onRefresh,
  onRelogin,
}: {
  logo?: ReactNode;
  title: string;
  plan?: string | null;
  planClass?: string | null;
  badges?: ReactNode;
  tone?: RailTone;
  current?: boolean;
  /** 「正在用」那枚胶囊上的字。不给就是 `AccountLine` 的默认「当前登录」（Cursor 的说法）。 */
  currentLabel?: string;
  dimmed?: boolean;
  highlighted?: boolean;
  rows?: GatewayQuotaRow[];
  cols?: boolean;
  customQuota?: ReactNode;
  kv?: ReactNode;
  blank?: string;
  emptyState?: GatewayEmptyState;
  resets?: Array<{ label?: string | null; at?: number | null }>;
  spend?: ReactNode;
  stamp?: ReactNode;
  problem?: string | null;
  /** 掉登录提示那句话背后的原话（上游报错全文），悬停可见；卡上只说一句人话。 */
  problemDetail?: string | null;
  needsLogin?: boolean;
  refreshing?: boolean;
  refreshLabel?: string;
  reloginLabel?: string;
  compact?: boolean;
  channelPill?: ReactNode;
  recentActivity?: ReactNode;
  extraActions?: ReactNode;
  /** 末行左边的通道小标（`ChannelChips`）。见 `AccountLine` 的 `chips`。 */
  chips?: ReactNode;
  onOpen?: () => void;
  onRefresh?: () => void;
  onRelogin?: () => void;
}) {
  const showRefresh = Boolean(onRefresh) && !needsLogin;

  // 调用方没说是哪一档：中性的徽章，不冒充免费档。
  const planCls = planClass ?? (plan ? "plan" : undefined);
  const headerBadges = (
    <>
      {logo ? <span className="acct-brand-logo">{logo}</span> : null}
      {plan ? <span className={planCls}>{plan}</span> : null}
      {badges}
    </>
  );

  const renderQuota = () => {
    if (customQuota) {
      return customQuota;
    }
    if (kv) {
      return <div className="acct-kv">{kv}</div>;
    }
    if (rows && rows.length > 0) {
      return <QuotaRows rows={rows} cols={cols} />;
    }
    if (emptyState) {
      const toneCls = emptyState.tone && emptyState.tone !== "default" ? ` is-${emptyState.tone}` : "";
      return (
        <div className={`acct-empty-state${toneCls}`}>
          <span className="acct-empty-title">{emptyState.title}</span>
          {emptyState.hint ? <span className="acct-empty-hint">{emptyState.hint}</span> : null}
        </div>
      );
    }
    if (blank) {
      const toneCls = needsLogin ? " is-logged-out" : "";
      return (
        <div className={`acct-empty-state${toneCls}`}>
          <span className="acct-empty-title">{blank}</span>
        </div>
      );
    }
    return null;
  };

  // 掉登录：一句话 + 一枚轻键。卡头那颗点已经亮了色，这里不再配图标、不垫底色；
  // 字的颜色跟着那颗点走（失效是红，还能救回来的是琥珀）。
  const alertBanner = needsLogin && onRelogin ? (
    <div className={`acct-alert ${tone === "bad" ? "danger" : "warn"}`}>
      <span className="truncate" title={problemDetail ?? undefined}>
        {problem || "登录态已失效，需要重新授权"}
      </span>
      <button
        type="button"
        className="ti-key is-sm"
        style={{ marginLeft: "auto" }}
        onClick={(e) => {
          e.stopPropagation();
          onRelogin();
        }}
      >
        {reloginLabel || "重新授权"}
      </button>
    </div>
  ) : null;

  return (
    <AccountLine
      tone={tone}
      current={_current ?? false}
      currentLabel={currentLabel}
      dimmed={dimmed}
      highlighted={highlighted}
      compact={compact ?? (!rows?.length && !customQuota)}
      alert={alertBanner}
      channelPill={channelPill}
      recentActivity={recentActivity}
      chips={chips}
      onOpen={onOpen}
      openLabel={onOpen ? `查看 ${title} 的详情` : undefined}
      title={title}
      badges={headerBadges}
      note={problem && !needsLogin ? <span className="acct-problem">{problem}</span> : undefined}
      quota={renderQuota()}
      resets={resets && resets.some((r) => r.at != null) ? <FootResets items={resets} /> : null}
      spend={spend}
      stamp={stamp}
      // 掉登录时「重新授权」只在提示条里出现一次，页脚不再摆第二个。
      actions={
        showRefresh || extraActions ? (
          <div className="acct-actions" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            {extraActions}
            {showRefresh ? (
              <button
                type="button"
                className="ibtn"
                disabled={refreshing}
                onClick={onRefresh}
                aria-label={refreshLabel}
                data-tip={refreshLabel}
              >
                <Icon name="refresh" size={13} className={refreshing ? "is-spinning" : undefined} />
              </button>
            ) : null}
          </div>
        ) : undefined
      }
    />
  );
}

/**
 * 抽屉里的「这个号在网关里的样子」。各平台以前各写一份，边距和文案都不一样。
 *
 * 给了 `platform` + `accountId`（订阅平台、供应商）：两行——号自己的开关（暂停 / 启用），和它在这个
 * 平台的哪几条通道里。通道是用户建的：一个号可以同时在几条通道里，也可以一条都不在（新加的号默认
 * 不进任何通道）；暂停的号在哪条通道里都不接请求，但不会被移出通道。
 *
 * 没给（Cursor 号池这类老用法）：一行开关，照旧。
 */
export function GatewayLane({
  enabled,
  current: _current,
  onToggle,
  k = "本地网关",
  idle,
  active,
  join,
  leave,
  platform,
  accountId,
}: {
  enabled: boolean;
  current: boolean;
  onToggle: (on: boolean) => void;
  k?: string;
  idle?: string;
  active?: string;
  join?: string;
  leave?: string;
  /** 这个号所在的平台（`claude` / `provider` …）。给了就按通道说话。 */
  platform?: string;
  /** 平台账号表里的主键（供应商是供应商 id）。 */
  accountId?: string;
}) {
  if (platform && accountId) {
    return <ChannelMembership platform={platform} accountId={accountId} enabled={enabled} current={_current} onToggle={onToggle} />;
  }
  return (
    <div className="usedin">
      <div className={`usedin-row${enabled ? " is-in" : ""}`}>
        <span className="usedin-ico">
          <Icon name="gateway" size={13} />
        </span>
        <span className="usedin-k">{k}</span>
        <span className="usedin-v">{enabled ? (active ?? "已加入号池") : (idle ?? "未加入")}</span>
        <button
          type="button"
          className={`btn btn-sm${enabled ? " btn-quiet" : " btn-primary"}`}
          onClick={() => onToggle(!enabled)}
        >
          {enabled ? (leave ?? "移出") : (join ?? "加入号池")}
        </button>
      </div>
    </div>
  );
}

function ChannelMembership({
  platform,
  accountId,
  enabled,
  current,
  onToggle,
}: {
  platform: string;
  accountId: string;
  enabled: boolean;
  current: boolean;
  onToggle: (on: boolean) => void;
}) {
  const relay = useRelay();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const channels = channelsOfPlatform(relay.gateway, platform);
  const mine = channels.filter((c) => c.members.some((m) => m.id === accountId)).map((c) => c.id);
  const label = ACCOUNT_PLATFORMS.find((p) => p.id === platform)?.label ?? platform;
  const provider = platform === "provider";

  async function setChannels(next: string[]) {
    setBusy(true);
    setError(null);
    try {
      await gatewayApi.setAccountChannels(platform, accountId, next);
      await relay.reload();
    } catch (e) {
      setError(e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="usedin">
      <div className={`usedin-row${enabled ? " is-in" : ""}`}>
        <span className="usedin-ico">
          <Icon name="power" size={13} />
        </span>
        <span className="usedin-k">开关</span>
        <span className="usedin-v">
          {enabled ? (current ? "启用中 · 网关正在用它" : "启用中") : "已暂停：在哪条通道里都不接请求"}
        </span>
        <button type="button" className={`btn btn-sm${enabled ? " btn-quiet" : " btn-primary"}`} onClick={() => onToggle(!enabled)}>
          {enabled ? "暂停" : "启用"}
        </button>
      </div>
      <div className={`usedin-row${channels.length > 0 ? " is-wrap" : ""}${mine.length > 0 ? " is-in" : ""}`}>
        <span className="usedin-ico">
          <Icon name="channels" size={13} />
        </span>
        <span className="usedin-k">通道</span>
        {relay.gateway === null ? (
          <span className="usedin-v">…</span>
        ) : channels.length === 0 ? (
          <>
            <span className="usedin-v">还没有 {label} 通道，网关不会用到这个{provider ? "供应商" : "号"}</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                window.location.hash = routeHash(go("channels", { sub: "new", channel: platform }));
              }}
            >
              新建通道
            </button>
          </>
        ) : (
          <span className="usedin-chips" aria-label="它在哪几条通道里">
            {channels.map((c) => {
              const on = mine.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`usedin-chip${on ? " is-on" : ""}`}
                  disabled={busy}
                  aria-pressed={on}
                  title={on ? `从「${c.label}」（${c.id}/）移出` : `放进「${c.label}」（${c.id}/）`}
                  onClick={() => void setChannels(on ? mine.filter((x) => x !== c.id) : [...mine, c.id])}
                >
                  <Icon name={on ? "check" : "plus"} size={11} />
                  {c.label}
                </button>
              );
            })}
          </span>
        )}
      </div>
      {error ? <p className="usedin-err">{error}</p> : null}
    </div>
  );
}
