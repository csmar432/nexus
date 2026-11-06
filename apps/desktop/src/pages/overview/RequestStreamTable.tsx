/**
 * 概览底部的「最近请求」：网关经手的最近几笔，一行一笔，点开在右侧抽屉里看全部字段。
 *
 * 表头不垫灰底，只有一行淡字和一道发丝线；状态是一颗点 + 状态码（成功的码压到最淡，出错的才是红字）；
 * 通道名、失败原因是跟在模型名后面的一行淡字，不套小方框，也不露账本里的英文代号。
 * 状态色、状态码、失败原因的短词都用 `ui/requests` 那一份，和侧栏的实时请求流说法一样；
 * 账号列照全局的打码开关显示。
 */
import { useEffect, useMemo, useState } from "react";
import type { UsageRecent } from "../../ipc/types";
import { formatModelName } from "../../ui/models";
import { timeAgo } from "../../ui/format";
import { useEmailMask, shownEmail } from "../../ui/privacy";
import { requestCode, requestReason, requestRouted, requestTone } from "../../ui/requests";
import { T } from "../../ui/terms";
import { compactNumber, fmtMs } from "../../ui/traffic";
import { Drawer, Icon } from "../../ui/primitives";

/** 刷新后列表里是新对象：按时刻 + 模型 + 账号认出抽屉里开着的是哪一行。 */
function sameRequest(a: UsageRecent, b: UsageRecent): boolean {
  return a === b || (a.at === b.at && a.model === b.model && a.account === b.account && a.status === b.status);
}

export function RequestStreamTable({ requests, channelLabel }: { requests: UsageRecent[]; channelLabel: (id: string) => string }) {
  const [statusFilter, setStatusFilter] = useState<"all" | "ok" | "err">("all");
  const [search, setSearch] = useState("");
  const [inspecting, setInspecting] = useState<UsageRecent | null>(null);
  const [masked] = useEmailMask();

  const okCount = useMemo(() => requests.filter((r) => r.ok).length, [requests]);
  const errCount = requests.length - okCount;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter === "ok" && !r.ok) return false;
      if (statusFilter === "err" && r.ok) return false;
      if (q) {
        // 原名和行里显示的名字都能搜：「opus 5」「Grok Build」也要搜得到。
        const shown = `${formatModelName(requestRouted(r) ?? r.model)} ${r.channel ? channelLabel(r.channel) : ""}`;
        const hay = `${r.routed ?? ""} ${r.model} ${r.channel ?? ""} ${r.account ?? ""} ${shown}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [requests, statusFilter, search, channelLabel]);

  // 抽屉是伴随检视，遮罩不挡列表（见 overview.css）：点列表里另一行直接换内容，
  // 点抽屉和行以外的地方才收起。共享的 Drawer 只在遮罩上听点击，这里补上「点外面」。
  const open = inspecting != null;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t || t.closest(".drawer, button.ovw-tr, .toasts, [role=dialog]")) return;
      setInspecting(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  // 一笔都没有时，筛选和搜索都无从谈起：头上只留标题。
  const hasAny = requests.length > 0;

  return (
    <section className="ovw-card ovw-log" aria-label="最近请求">
      <header className="ovw-card-head">
        <h2 className="ovw-card-title">最近请求</h2>
        <span className="grow" />
        {hasAny ? (
          <>
            <div className="ti-tabs is-sm" role="tablist" aria-label="按结果筛选">
              {(
                [
                  ["all", "全部", requests.length],
                  ["ok", "成功", okCount],
                  ["err", T.failed, errCount],
                ] as const
              ).map(([id, label, n]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className={`ti-tab${statusFilter === id ? " is-active" : ""}`}
                  aria-selected={statusFilter === id}
                  onClick={() => setStatusFilter(id)}
                >
                  {label}
                  <span className="ti-tab-n">{n}</span>
                </button>
              ))}
            </div>
            <label className="ti-search ovw-log-search">
              <Icon name="search" size={13} />
              <input
                value={search}
                placeholder="搜索模型、通道或账号"
                spellCheck={false}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  // 有字时 Esc 只清空搜索，不连带收起开着的请求详情。
                  if (e.key === "Escape" && search) {
                    e.preventDefault();
                    setSearch("");
                  }
                }}
              />
              {search ? (
                <button type="button" className="ti-search-x" aria-label="清空" onClick={() => setSearch("")}>
                  <Icon name="close" size={10} />
                </button>
              ) : null}
            </label>
          </>
        ) : null}
      </header>

      {filtered.length === 0 ? (
        <p className="ovw-log-none">{hasAny ? "没有匹配的请求" : "还没有请求"}</p>
      ) : (
        <div className="ovw-table">
          <div className="ovw-tr is-head" aria-hidden>
            <span>时间</span>
            <span>状态</span>
            <span>模型</span>
            <span>账号</span>
            <span className="is-num">Tokens</span>
            <span className="is-num">耗时</span>
            <span aria-hidden />
          </div>

          {filtered.map((r, idx) => {
            const tone = requestTone(r);
            const routed = requestRouted(r);
            const meta = [r.channel ? channelLabel(r.channel) : "", requestReason(r) ?? ""].filter(Boolean).join(" · ");
            const tokens = r.inputTokens + r.outputTokens;
            const account = shownEmail(r.account, masked);
            const on = inspecting != null && sameRequest(inspecting, r);
            return (
              <button
                key={`${r.at}-${idx}`}
                type="button"
                className={`ovw-tr${on ? " is-on" : ""}`}
                aria-current={on ? "true" : undefined}
                onClick={() => setInspecting(r)}
              >
                <span className="ovw-td-time" title={new Date(r.at).toLocaleString()}>
                  {timeAgo(r.at)}
                </span>
                <span className={`ovw-status is-${tone}`}>
                  <i aria-hidden />
                  <span className="mono">{requestCode(r)}</span>
                </span>
                <span className="ovw-td-model">
                  <span className="ovw-model truncate" title={routed && routed !== r.model ? `${r.model} → ${routed}` : r.model}>
                    {formatModelName(routed ?? r.model)}
                  </span>
                  {meta ? (
                    <span className="ovw-meta" title={meta}>
                      {meta}
                    </span>
                  ) : null}
                </span>
                {/* title 也用打码后的：指上去不能把藏起来的邮箱露出来。 */}
                <span className="ovw-td-acc mono truncate" title={account || undefined}>
                  {account || "—"}
                </span>
                {/* 没出 token（失败、或上游没报用量）就是一道「—」，不摆「0 / 入 0 · 出 0」。 */}
                <span className="ovw-td-num">
                  {tokens > 0 ? (
                    <>
                      <span className="mono">{compactNumber(tokens)}</span>
                      <span className="ovw-sub num">
                        入 {compactNumber(r.inputTokens)} · 出 {compactNumber(r.outputTokens)}
                      </span>
                    </>
                  ) : (
                    <span className="ovw-none">—</span>
                  )}
                </span>
                <span className="ovw-td-num">
                  <span className="mono">{fmtMs(r.durationMs)}</span>
                  {r.ttftMs != null ? <span className="ovw-sub num">首字 {fmtMs(r.ttftMs)}</span> : null}
                </span>
                <Icon name="chevron" size={12} className="ovw-tr-go" />
              </button>
            );
          })}
        </div>
      )}

      {inspecting ? <RequestDetail r={inspecting} channelLabel={channelLabel} masked={masked} onClose={() => setInspecting(null)} /> : null}
    </section>
  );
}

type Field = { k: string; v: string; mono?: boolean };

/**
 * 一笔请求的全部字段，右侧抽屉里两列名目 / 值；没有的写「—」。
 * 字段每笔都摆全、位置不变：开着抽屉一行行点过去比对时，眼睛不用重新找。
 * 失败原因写在头上那行状态里（「402 额度用尽」），不再单列一格「类型」——账本里这个字段只有失败才有。
 */
function RequestDetail({ r, channelLabel, masked, onClose }: { r: UsageRecent; channelLabel: (id: string) => string; masked: boolean; onClose: () => void }) {
  const tone = requestTone(r);
  const routed = requestRouted(r);
  const counted = r.inputTokens + r.outputTokens > 0;
  const model = formatModelName(routed ?? r.model);

  const route: Field[] = [
    { k: "请求模型", v: r.model || "—", mono: true },
    { k: "实际路由", v: routed ?? "—", mono: true },
    { k: "通道", v: r.channel ? channelLabel(r.channel) : "—" },
    { k: "账号", v: shownEmail(r.account, masked) || "—", mono: true },
  ];
  const spent: Field[] = [
    { k: "输入 Tokens", v: counted ? r.inputTokens.toLocaleString() : "—", mono: true },
    { k: "输出 Tokens", v: counted ? r.outputTokens.toLocaleString() : "—", mono: true },
    { k: "首字", v: fmtMs(r.ttftMs), mono: true },
    { k: "总耗时", v: fmtMs(r.durationMs), mono: true },
    { k: "时间", v: new Date(r.at).toLocaleString(), mono: true },
  ];

  const head = (
    <div className="ovw-rq">
      <h2 className="ovw-rq-title truncate" title={routed ?? r.model}>
        {model}
      </h2>
      <p className="ovw-rq-status">
        <span className={`ovw-status is-${tone}`}>
          <i aria-hidden />
          <span className="mono">{requestCode(r)}</span>
        </span>
        <span className="ovw-rq-verdict">{r.ok ? "成功" : (requestReason(r) ?? T.failed)}</span>
        <span className="ovw-rq-sep" aria-hidden>
          ·
        </span>
        <span className="ovw-rq-ago" title={new Date(r.at).toLocaleString()}>
          {timeAgo(r.at)}
        </span>
      </p>
    </div>
  );

  return (
    <Drawer label={`请求详情 ${model}`} onClose={onClose} head={head} modeless className="ovw-rq-drawer">
      <FieldGrid fields={route} />
      <FieldGrid fields={spent} />
    </Drawer>
  );
}

function FieldGrid({ fields }: { fields: Field[] }) {
  return (
    <dl className="ovw-rq-grid">
      {fields.map((f) => (
        <div key={f.k}>
          <dt>{f.k}</dt>
          {/* 值都能选中复制：模型 id、邮箱、时间常要贴去别处查。 */}
          <dd className={`selectable${f.mono ? " mono" : ""}${f.v === "—" ? " is-none" : ""}`}>{f.v}</dd>
        </div>
      ))}
    </dl>
  );
}
