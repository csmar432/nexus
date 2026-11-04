/**
 * Google 反重力 (Antigravity) 账号详情抽屉。
 *
 * 现代化、克制、精致质感（完全对标 Cursor 账号抽屉）：
 * - 账号身份、Google 品牌、套餐档位与健康状态；
 * - 本地反重力客户端一键切号与热重载；
 * - 本地网关一键加入 / 移出；
 * - 官方标准配额（Gemini / Claude & GPT / Gemini 4 Argon 前沿限额）长条比例仪表与倒计时；
 * - 凭证信息（GCP 项目 ID、自动续期状态）；
 * - 页脚删除账号（安全两步确认）。
 */
import { useEffect, useState } from "react";
import type { DeviceAccount, GatewayCandidate } from "../../ipc/types";
import { QuotaRows } from "../../ui/AccountLine";
import { CopyButton, Drawer, Health, Icon, Spinner } from "../../ui/primitives";
import { timeAgo } from "../../ui/format";
import { VendorLogo } from "../../relay/VendorLogo";
import { DeleteAccount, NoteLine } from "./AccountDrawer";
import { GatewayLane } from "./GatewayCard";
import { antigravity } from "../../ipc/api";
import {
  antigravityQuotaRows,
  formatTierLabel,
  hasArgon4Access,
  planClassName,
} from "./antigravity";

export function AntigravityDrawer({
  account: a,
  lane,
  isClientActive,
  onSwitchedClient,
  onClose,
  onRefresh,
  onRelogin,
  onRemove,
  onToggle,
  onUse: _onUse,
  onNote,
}: {
  account: DeviceAccount;
  lane: GatewayCandidate | null;
  isClientActive?: boolean;
  onSwitchedClient?: () => void;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onRelogin: () => void;
  onRemove: () => Promise<void>;
  onToggle: (on: boolean) => Promise<void>;
  onUse: () => Promise<void>;
  onNote: (note: string | null) => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const [localClientActive, setLocalClientActive] = useState<boolean | null>(isClientActive ?? null);

  useEffect(() => {
    let alive = true;
    void antigravity
      .activeClient()
      .then((active) => {
        if (!alive) return;
        const matched = Boolean(
          active?.accountId === a.id ||
            (active?.email && a.email && active.email.toLowerCase() === a.email.toLowerCase()) ||
            (active?.email && a.label && active.email.toLowerCase() === a.label.toLowerCase()),
        );
        setLocalClientActive(matched);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [a.id, a.email, a.label]);

  const activeInClient = localClientActive ?? isClientActive;

  const handleSwitchClient = async () => {
    if (switching) return;
    setSwitching(true);
    setSwitchNotice(null);
    try {
      const outcome = await antigravity.switchToClient(a.id);
      setLocalClientActive(true);
      setSwitchNotice(outcome.message);
      onSwitchedClient?.();
    } catch (err: any) {
      setSwitchNotice(`切号失败：${err?.message || err}`);
    } finally {
      setSwitching(false);
    }
  };

  const isCurrent = lane?.state.kind === "current";
  const needsLogin = a.status !== "active";
  const usage = a.antigravityUsage;
  const plan = formatTierLabel(usage?.tierName || a.tier || a.planType);
  const planCls = planClassName(usage?.tierName || a.tier || a.planType);
  const title = a.label || a.email || a.accountRef;

  const forbidden = usage?.lastStatus === "forbidden";
  const rows = antigravityQuotaRows(usage);
  const hasArgon = hasArgon4Access(usage);
  const modelNames = (usage?.modelBuckets ?? [])
    .map((bucket) => bucket.displayName || bucket.modelId)
    .filter((name) => name.trim().length > 0);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const head = (
    <div className="dr-id">
      <div className="dr-title">
        <VendorLogo vendor="google" size={18} />
        <span className="dr-email selectable truncate" title={title}>
          {title}
        </span>
        <CopyButton value={title} icon label="复制账号" />
      </div>

      <div className="dr-badges">
        {plan ? <span className={planCls}>{plan}</span> : null}
        {hasArgon ? (
          <span className="pill pill-argon" title="支持 Gemini 4 Argon 前沿旗舰模型">
            ✦ Argon 4
          </span>
        ) : null}
        {activeInClient ? (
          <span
            className="pill tiny"
            title="本机反重力客户端当前正在登录此账号"
            style={{
              background: "rgba(16, 185, 129, 0.12)",
              color: "var(--ok)",
              border: "1px solid rgba(16, 185, 129, 0.25)",
              fontWeight: 600,
            }}
          >
            ● 反重力当前登录
          </span>
        ) : null}
        <span className="dr-meta">
          {needsLogin ? (
            <Health tone="warn">需重新授权</Health>
          ) : forbidden ? (
            <Health tone="bad">账号被拒绝</Health>
          ) : !a.enabled ? (
            <Health tone="warn">已暂停调度</Health>
          ) : (
            <Health tone="ok">健康可用</Health>
          )}
          <span>{usage?.checkedAt ? `用量 ${timeAgo(usage.checkedAt)}更新` : "未同步用量"}</span>
        </span>
      </div>

      <NoteLine key={a.id} note={a.note ?? ""} onSave={onNote} />

      <div className="dr-actions">
        <button
          type="button"
          className="btn btn-sm btn-icon btn-soft"
          onClick={handleRefresh}
          disabled={refreshing || needsLogin}
          title="刷新最新配额"
          aria-label="刷新"
        >
          <Icon name="refresh" size={13} className={refreshing ? "is-spinning" : undefined} />
        </button>

        {needsLogin ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={onRelogin}>
            重新授权
          </button>
        ) : null}

        {!needsLogin ? (
          activeInClient ? (
            <button
              type="button"
              className="btn btn-sm btn-soft dr-cta"
              disabled
              title="反重力客户端当前登录的就是这个账号"
            >
              <Icon name="check" size={13} style={{ color: "var(--ok)" }} />
              <span>反重力当前登录</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-primary dr-cta"
              disabled={switching}
              onClick={handleSwitchClient}
              title="把此账号写入本机反重力客户端并热重载核心进程"
            >
              {switching ? <Spinner /> : <Icon name="switcher" size={13} />}
              <span>{switching ? "正在切号…" : "切号到反重力客户端"}</span>
            </button>
          )
        ) : null}
      </div>

      {switchNotice ? (
        <div
          className={`dr-notice ${switchNotice.includes("失败") ? "is-bad" : "is-ok"}`}
          style={{
            marginTop: 10,
            padding: "8px 12px",
            borderRadius: 6,
            fontSize: 12,
            background: switchNotice.includes("失败")
              ? "rgba(239, 68, 68, 0.1)"
              : "rgba(16, 185, 129, 0.1)",
            color: switchNotice.includes("失败") ? "var(--bad)" : "var(--ok)",
            border: `1px solid ${
              switchNotice.includes("失败")
                ? "rgba(239, 68, 68, 0.25)"
                : "rgba(16, 185, 129, 0.25)"
            }`,
          }}
        >
          {switchNotice}
        </div>
      ) : null}
    </div>
  );

  const foot = (
    <footer className="dr-foot">
      <DeleteAccount
        onConfirm={async () => {
          await onRemove();
          onClose();
        }}
        warning="将从本地清除该 Google 账号的所有凭证与配额缓存。"
      />
      <span className="faint tiny">
        {a.createdAt ? `${timeAgo(a.createdAt)}添加` : "本地账号"}
      </span>
    </footer>
  );

  return (
    <Drawer label={`账号详情 ${title}`} onClose={onClose} head={head} footer={foot}>
      <div className="dr-body">
        {/* 本地网关：对齐 Cursor 抽屉的 usedin-row 结构 */}
        <GatewayLane platform="antigravity" accountId={a.id} enabled={a.enabled} current={isCurrent} onToggle={(on) => void onToggle(on)} />

        <div className="dr-panel">
          <div className="strong small">使用配额</div>
          {rows.length > 0 ? (
            <>
              <QuotaRows rows={rows} />
              {usage?.resetsAt ? (
                <div className="dr-row" style={{ marginTop: 4 }}>
                  <span className="k">周期重置</span>
                  <span className="v strong">
                    {day(usage.resetsAt)} · {leftLabel(usage.resetsAt)}
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <p className="faint tiny" style={{ margin: 0 }}>
              {needsLogin ? "重新授权后方可获取套餐与额度信息。" : "尚未同步用量，可点击上方刷新按钮手动查询。"}
            </p>
          )}
        </div>

        {modelNames.length > 0 || hasArgon ? (
          <div className="dr-panel">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <div className="strong small">可用模型</div>
              {hasArgon ? (
                <span className="pill pill-argon tiny">✦ 旗舰 Argon 4 已就绪</span>
              ) : null}
            </div>
            <p className="faint tiny" style={{ margin: 0 }}>
              {modelNames.length > 0
                ? modelNames.join(" · ")
                : "Gemini 4 Argon · Gemini 3.8 Flash · Claude 3.7 Sonnet"}
            </p>
          </div>
        ) : null}

        <div className="dr-panel">
          <div className="strong small">凭证与会话</div>
          <div className="dr-row">
            <span className="k">GCP 项目</span>
            <span className="v row" style={{ gap: 6, alignItems: "center" }}>
              <code className="tiny mono">{usage?.projectId || a.projectId || "未记录"}</code>
              {usage?.projectId || a.projectId ? (
                <CopyButton value={(usage?.projectId || a.projectId)!} label="复制项目" icon />
              ) : null}
            </span>
          </div>
          <div className="dr-row">
            <span className="k">授权续期</span>
            <span className="v">{a.hasRefresh ? "Google 会话 (支持自动续期)" : "单次授权令牌"}</span>
          </div>
          <div className="dr-row">
            <span className="k">访问令牌</span>
            <span className="v">
              {a.accessExpiresAt && !needsLogin
                ? `有效期剩余 ${tokenLeft(a.accessExpiresAt)}`
                : a.hasToken
                  ? "凭证就绪"
                  : "—"}
            </span>
          </div>
          <div className="dr-row">
            <span className="k">账号标识</span>
            <span className="v row" style={{ gap: 6, alignItems: "center" }}>
              <code className="tiny mono">{a.accountRef.slice(-12)}</code>
              <CopyButton value={a.accountRef} label="复制标识" icon />
            </span>
          </div>
        </div>
      </div>
    </Drawer>
  );
}

function day(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${dd}`;
}

function leftLabel(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const days = Math.ceil((t - now) / 86_400_000);
  if (days <= 0) return "今天重置";
  if (days === 1) return "剩 1 天";
  return `剩 ${days} 天`;
}

function tokenLeft(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const sec = Math.round((t - now) / 1000);
  if (sec <= 0) return "即将续期";
  if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))} 分钟`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时`;
  return `${Math.floor(sec / 86400)} 天`;
}
