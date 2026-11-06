import { useEffect, useMemo, useState } from "react";
import { localChannels } from "../gateway/channels";
import { gateway as gatewayApi } from "../ipc/api";
import type { UsageRecent } from "../ipc/types";
import { useRelay } from "../relay/useRelay";
import { formatModelName } from "../ui/models";
import { Drawer } from "../ui/primitives";
import { shownEmail, useEmailMask } from "../ui/privacy";
import { requestCode, requestReason, requestRouted, requestTone } from "../ui/requests";
import { Segmented } from "../ui/Segmented";
import { compactNumber, fmtMs } from "../ui/traffic";

type Filter = "all" | "ok" | "err";

/**
 * 实时请求流：从侧栏底座「实时请求流」呼出的右侧抽屉，在任何页面都能盯着请求。
 * 每 3 秒刷新一次今天的最近请求；点一行就地展开全部字段，不再叠一个弹窗。
 */
export function LiveActivityDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <ActivityDrawer onClose={onClose} />;
}

function ActivityDrawer({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<UsageRecent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const relay = useRelay({ pollMs: 8000 });
  const [masked] = useEmailMask();
  const running = Boolean(relay.gateway?.running);
  const labels = useMemo(() => new Map(localChannels(relay.gateway).map((c) => [String(c.id), c.label])), [relay.gateway]);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const u = await gatewayApi.usage(1);
        if (!alive) return;
        setItems(u.recent ?? []);
        setFailed(false);
      } catch {
        if (alive) setFailed(true);
      }
    };
    void pull();
    const t = window.setInterval(() => void pull(), 3000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  const list = items ?? [];
  const okCount = list.filter((r) => r.ok).length;
  const shown = list.filter((r) => filter === "all" || (filter === "ok" ? r.ok : !r.ok));

  const head = (
    <div>
      <h2 className="act-title">
        <span className={`gpod-dot${running ? " is-live" : ""}`} aria-hidden />
        实时请求流
      </h2>
      <p className="act-sub">{running ? "今天经本地网关的请求，每 3 秒刷新" : "网关已停止，下面是今天的记录"}</p>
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

      {items === null ? (
        <div className="skeleton" style={{ height: 120 }} />
      ) : shown.length === 0 ? (
        <div className="act-empty">
          <b>{list.length ? "没有这类请求" : "今天还没有请求"}</b>
          {list.length ? null : "客户端或「体验」页经本地网关发出请求后，会在这里出现。"}
        </div>
      ) : (
        <div className="act-list">
          {shown.map((r, i) => {
            const key = `${r.at}-${i}`;
            const isOpen = openKey === key;
            const tone = requestTone(r);
            const routed = requestRouted(r);
            const reason = requestReason(r);
            const channel = r.channel ? (labels.get(r.channel) ?? r.channel) : null;
            const tokens = r.inputTokens + r.outputTokens;
            const meta = [channel, reason, shownEmail(r.account, masked)].filter(Boolean).join(" · ");
            return (
              <div key={key} className={`act-item${isOpen ? " is-open" : ""}`}>
                <button type="button" className="act-row" aria-expanded={isOpen} onClick={() => setOpenKey(isOpen ? null : key)}>
                  <span className="act-time" title={new Date(r.at).toLocaleString()}>
                    {new Date(r.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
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
      {failed ? <p className="act-sub">读不到请求记录，稍后会自动重试。</p> : null}
    </Drawer>
  );
}
