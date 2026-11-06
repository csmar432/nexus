/**
 * Cursor 账号抽屉里反复用到的几样小件：状态行、键值行、状态点、「按两下」的上膛。
 *
 * 分区本身用 `ChatGptProviderParts` 的 `DrawerSection`（小标题 + 发丝线），和 ChatGPT / 供应商
 * 抽屉同一副样子；这里只补 Cursor 抽屉独有的行。样式在 `acct-cursor.css` 的「账号抽屉」一节。
 */
import { useEffect, useState, type ReactNode } from "react";
import { CopyButton } from "../../ui/primitives";
import { HOT_SWITCH_ARM_MS } from "../../ui/switcher";

export type RowState = "live" | "in" | "warn" | "bad" | "none";

/** 一颗 6px 的状态点。颜色只在点上，旁边的字一律中性。 */
export function Dot({ tone }: { tone: "ok" | "warn" | "bad" }) {
  return <i className={`cdr-dot is-${tone}`} aria-hidden />;
}

/**
 * 「是什么 · 现在怎样 · 一枚键」：所在池、Bot 通道、CRSR 凭证都是这一行。
 * `state` 决定值前面那颗点：`live` 绿（正在用）、`warn` 琥珀；`in` 只把字提亮一档，`none` 压暗。
 */
export function StatusRow({
  label,
  value,
  state = "in",
  title,
  action,
}: {
  label: ReactNode;
  value: ReactNode;
  state?: RowState;
  title?: string;
  action?: ReactNode;
}) {
  const dot = state === "live" ? "ok" : state === "warn" ? "warn" : state === "bad" ? "bad" : null;
  return (
    <div className="cdr-row">
      <span className="cdr-row-k">{label}</span>
      <span className={`cdr-row-v is-${state}`} title={title}>
        {dot ? <Dot tone={dot} /> : null}
        <span className="truncate">{value}</span>
      </span>
      {action ? <span className="cdr-row-act">{action}</span> : null}
    </div>
  );
}

/**
 * 键值行（凭证、订阅、积分、节奏）：标签在左，值靠右。
 * 金额、日期、id、Tokens 传 `mono`；`copy` 给了就在值后面放一枚复制键，复制的是它 ——
 * 打码开着时显示的和复制的不是同一串。
 */
export function KvRow({
  label,
  value,
  sub,
  mono,
  copy,
  tone,
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  /** 值后面的一句弱字（「已算上当前折扣」）。 */
  sub?: ReactNode;
  mono?: boolean;
  copy?: string;
  tone?: "warn" | "bad" | "faint";
  hint?: string;
}) {
  return (
    <div className="kv-row" title={hint}>
      <span className="kv-k">{label}</span>
      <span className="kv-v">
        {sub ? <span className="cdr-kv-sub truncate">{sub}</span> : null}
        <span className={`truncate${mono ? " mono" : ""}${tone ? ` cdr-v-${tone}` : ""}`}>{value}</span>
        {copy ? <CopyButton value={copy} icon label={typeof label === "string" ? `复制${label}` : "复制"} /> : null}
      </span>
    </div>
  );
}

/**
 * 「按两下」的上膛：第一下只把键变成「确认…？」，`ms` 内再点才执行，不点就自己复原。
 * 热切上号用它（规范 §4）：不弹框，但也不能一碰就把 IDE 里正在用的号换掉。
 */
export function useArmed(ms = HOT_SWITCH_ARM_MS): [boolean, (on: boolean) => void] {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), ms);
    return () => window.clearTimeout(timer);
  }, [armed, ms]);
  return [armed, setArmed];
}
