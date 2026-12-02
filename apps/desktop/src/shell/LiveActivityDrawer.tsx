import { useEffect, useMemo, useState } from "react";
import { localChannels } from "../gateway/channels";
import { gateway as gatewayApi } from "../ipc/api";
import type { UsageRecent } from "../ipc/types";
import { useRelay } from "../relay/useRelay";
import { pollWhileVisible } from "../ui/pollWhileVisible";
import { formatModelName } from "../ui/models";
import { Drawer } from "../ui/primitives";
import { shownEmail, useEmailMask } from "../ui/privacy";
import { requestCode, requestReason, requestRouted, requestTone } from "../ui/requests";
import { Segmented } from "../ui/Segmented";
import { compactNumber, fmtMs } from "../ui/traffic";

const LIMIT = 100;
const clockTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const calendarDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

type Filter = "all" | "ok" | "err";

/**
 * 实时请求流：从侧栏底座「实时请求流」呼出的右侧抽屉，在任何页面都能盯着请求。
 * 每 3 秒刷新最近入账的请求；点一行就地展开全部字段，不再叠一个弹窗。
 */
export function LiveActivityDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <ActivityDrawer onClose={onClose} />;
}

function ActivityDrawer({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<UsageRecent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const relay = useRelay({ pollMs: 8000 });
  const [masked] = useEmailMask();
  const running = Boolean(relay.gateway?.running);
  const labels = useMemo(() => new Map(localChannels(relay.gateway).map((c) => [String(c.id), c.label])), [relay.gateway]);

  useEffect(() => {
    return pollWhileVisible(async (current) => {
      try {
        const rows = await gatewayApi.recentUsage(LIMIT);
        if (!current()) return;
        setItems((prev) => {
          const unchanged = prev?.length === rows.length && rows.every((row, i) => row.id === prev[i]?.id);
          return unchanged ? prev : rows;
        });
        setFailed(false);
      } catch {
        if (current()) setFailed(true);
      }
    }, 3000);
  }, [retry]);

  const today = new Date().toDateString();
  const list = items ?? [];
  const okCount = list.filter((r) => r.ok).length;
  const shown = list.filter((r) => filter === "all" || (filter === "ok" ? r.ok : !r.ok));

  const head = (
    <div>
      <h2 className="act-title">
        <span className={`gpod-dot${running ? " is-live" : ""}`} aria-hidden />
        实时请求流
      </h2>
      <p className="act-sub">最近入账的 {LIMIT} 条请求 · 每 3 秒刷新</p>
    </div>
  );

  return (
    <Drawer label="实时请求流" onClose={onClose} head={head}>
      <div className="act-bar">
        <Segmented<Filter>
          size="sm"
          label="按结果筛选"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "全部", count: list.length },
            { value: "ok", label: "成功", count: okCount },
            { value: "err", label: "失败", count: list.length - okCount },
          ]}
        />
      </div>

      {failed ? (
        <div role="status" className="act-sub">
          {items === null ? "暂时读不到请求记录。" : "刷新失败，仍显示上次读取的记录。"}稍后自动重试。
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => { setFailed(false); setRetry((n) => n + 1); }}>
            立即重试
          </button>
        </div>
      ) : null}
      {items === null ? (
        failed ? null : <div className="skeleton" style={{ height: 120 }} aria-label="正在读取请求记录" />
      ) : shown.length === 0 ? (
        <div className="act-empty">
          <b>{list.length ? "没有这类请求" : "还没有请求记录"}</b>
          {list.length ? null : "客户端或「体验」页经本地网关发出请求后，会在这里出现。"}
        </div>
      ) : (
        <div className="act-list">
          {shown.map((r) => {
            const at = new Date(r.at);
            const valid = Number.isFinite(at.getTime());
            const stamp = valid ? fullDate.format(at) : "—";
            const timeFormat = at.toDateString() === today ? clockTime : calendarDate;
            const isOpen = openKey === r.id;
            const tone = requestTone(r);
            const routed = requestRouted(r);
            const reason = requestReason(r);
            const channel = r.channel ? (labels.get(r.channel) ?? r.channel) : null;
            const tokens = r.inputTokens + r.outputTokens;
            const meta = [channel, reason, shownEmail(r.account, masked)].filter(Boolean).join(" · ");
            return (
              <div key={r.id} className={`act-item${isOpen ? " is-open" : ""}`}>
                <button type="button" className="act-row" aria-expanded={isOpen} onClick={() => setOpenKey(isOpen ? null : r.id)}>
                  <span className="act-time" title={stamp}>
                    {valid ? timeFormat.format(at) : "—"}
                  </span>
                  <span className={`act-status is-${tone}`}>
                    <i aria-hidden />
                    {requestCode(r)}
                  </span>
                  <span className="act-model">
                    <b>{formatModelName(routed ?? r.model)}</b>
                    <span>{meta || "—"}</span>
                  </span>
                  <span className="act-num">
                    {tokens > 0 ? `${compactNumber(tokens)}` : "—"}
                    <span>{fmtMs(r.durationMs)}</span>
                  </span>
                </button>
                {isOpen ? (
                  <dl className="act-detail">
                    <dt>完成时间</dt>
                    <dd>{stamp}</dd>
                    <dt>结果</dt>
                    <dd>{r.ok ? "成功" : (reason ?? "失败")}</dd>
                    <dt>请求模型</dt>
                    <dd className="mono selectable">{r.model}</dd>
                    {routed && routed !== r.model ? (
                      <>
                        <dt>实际路由</dt>
                        <dd className="mono selectable">{routed}</dd>
                      </>
                    ) : null}
                    <dt>通道</dt>
                    <dd>{channel ?? "—"}</dd>
                    <dt>账号</dt>
                    <dd className="selectable">{shownEmail(r.account, masked) || "—"}</dd>
                    {tokens > 0 ? (
                      <>
                        <dt>Tokens</dt>
                        <dd className="mono">
                          输入 {r.inputTokens.toLocaleString()} · 输出 {r.outputTokens.toLocaleString()}
                        </dd>
                      </>
                    ) : null}
                    <dt>耗时</dt>
                    <dd className="mono">
                      {fmtMs(r.durationMs)}
                      {r.ttftMs != null ? ` · 首字 ${fmtMs(r.ttftMs)}` : ""}
                    </dd>
                  </dl>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}
