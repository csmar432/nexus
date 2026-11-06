/**
 * 全局轻提示（Toast）。所有「做完了 / 正在做 / 没做成」的一句话反馈都从这里出，
 * 不再每页各写一条横幅或自己的底部小条。
 *
 * ```ts
 * toast.ok("已保存");                                   // 2.5 秒后自己消失
 * toast.error("保存失败", { detail: errorText(e), action: { label: "重试", onClick: retry } }); // 留 6 秒，可手动关
 * const id = toast.busy("正在导出…"); … toast.update(id, { tone: "ok", title: "已导出" });
 * await toast.promise(api.save(), { busy: "正在保存…", ok: "已保存", error: "保存失败" });
 * toast.ok("已删除会话", { action: { label: "撤销", onClick: undo } }); // 带撤销的乐观更新
 * ```
 *
 * 规则：失败一律红点、不配对勾；进行中是转圈、不自动消失；成功一句话、不带感叹号。
 * `<ToastHost />` 在 App 根部挂一次；没挂（单测）时这些调用什么都不做。
 */
import { useEffect, useState, type ReactNode } from "react";
import { errorText } from "../ipc/api";
import { Icon, Spinner } from "./primitives";

export type ToastTone = "ok" | "bad" | "busy" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  detail?: ReactNode;
  action?: ToastAction;
  /** 毫秒；`null` = 不自动消失。默认：成功 2500、信息 3500、失败 6000、进行中不消失。 */
  duration?: number | null;
  /**
   * 提示收起时调（到点自己消失、点了 ×），点了动作键（比如「撤销」）时不调。
   * 带撤销的删除用它：真正的删除放在这里做，用户指在提示上时提示不消失、删除也不会提前发生。
   */
  onDismiss?: () => void;
}

interface ToastItem extends ToastOptions {
  id: number;
  tone: ToastTone;
  title: ReactNode;
}

type Patch = Partial<Omit<ToastItem, "id">>;

const DEFAULT_MS: Record<ToastTone, number | null> = { ok: 2500, info: 3500, bad: 6000, busy: null };
const MAX = 4;

let seq = 0;
let sink: { push: (t: ToastItem) => void; patch: (id: number, p: Patch) => void; drop: (id: number) => void } | null = null;

function show(tone: ToastTone, title: ReactNode, opts: ToastOptions = {}): number {
  const id = ++seq;
  sink?.push({ id, tone, title, ...opts, duration: opts.duration === undefined ? DEFAULT_MS[tone] : opts.duration });
  return id;
}

export const toast = {
  ok: (title: ReactNode, opts?: ToastOptions) => show("ok", title, opts),
  info: (title: ReactNode, opts?: ToastOptions) => show("info", title, opts),
  busy: (title: ReactNode, opts?: ToastOptions) => show("busy", title, opts),
  /** `detail` 可以直接给一个异常对象，会被转成一句人话。 */
  error: (title: ReactNode, opts: Omit<ToastOptions, "detail"> & { detail?: ReactNode | unknown } = {}) =>
    show("bad", title, { ...opts, detail: toDetail(opts.detail) }),
  update(id: number, p: Patch) {
    const next: Patch = { ...p };
    if (p.tone && p.duration === undefined) next.duration = DEFAULT_MS[p.tone];
    sink?.patch(id, next);
  },
  dismiss(id: number) {
    sink?.drop(id);
  },
  /** 进行中 → 成功 / 失败，一条提示走完全程。失败时把异常原样抛回给调用方。 */
  async promise<T>(work: Promise<T>, msg: { busy: ReactNode; ok: ReactNode | ((v: T) => ReactNode); error: ReactNode }): Promise<T> {
    const id = show("busy", msg.busy);
    try {
      const v = await work;
      toast.update(id, { tone: "ok", title: typeof msg.ok === "function" ? (msg.ok as (v: T) => ReactNode)(v) : msg.ok, detail: undefined });
      return v;
    } catch (e) {
      toast.update(id, { tone: "bad", title: msg.error, detail: toDetail(e) });
      throw e;
    }
  },
};

function toDetail(d: unknown): ReactNode | undefined {
  if (d == null || d === "") return undefined;
  if (typeof d === "string" || typeof d === "number") return String(d);
  if (typeof d === "object" && d !== null && ("message" in d || "code" in d)) return errorText(d);
  return d as ReactNode;
}

export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    sink = {
      push: (t) => setItems((list) => [...list, t].slice(-MAX)),
      patch: (id, p) => setItems((list) => list.map((t) => (t.id === id ? { ...t, ...p } : t))),
      drop: (id) => setItems((list) => list.filter((t) => t.id !== id)),
    };
    return () => {
      sink = null;
    };
  }, []);

  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {items.map((t) => (
        <ToastCard key={t.id} t={t} onDone={() => setItems((list) => list.filter((x) => x.id !== t.id))} />
      ))}
    </div>
  );
}

function ToastCard({ t, onDone }: { t: ToastItem; onDone: () => void }) {
  const [hover, setHover] = useState(false);
  const dismiss = () => {
    t.onDismiss?.();
    onDone();
  };

  // 指在上面时不走表：用户正要点「撤销」时它不该消失。
  useEffect(() => {
    if (t.duration == null || hover) return;
    const timer = window.setTimeout(() => {
      t.onDismiss?.();
      onDone();
    }, t.duration);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.duration, t.tone, t.title, hover, onDone]);

  return (
    <div
      className={`toast is-${t.tone}`}
      role={t.tone === "bad" ? "alert" : "status"}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <span className="toast-mark" aria-hidden>
        {t.tone === "busy" ? <Spinner /> : <i />}
      </span>
      <div className="toast-copy">
        <div className="toast-title">{t.title}</div>
        {t.detail ? <div className="toast-detail selectable">{t.detail}</div> : null}
      </div>
      {t.action ? (
        <button
          type="button"
          className="ti-key is-sm is-quiet toast-act"
          onClick={() => {
            t.action?.onClick();
            onDone();
          }}
        >
          {t.action.label}
        </button>
      ) : null}
      {t.tone === "bad" || t.duration == null || t.onDismiss ? (
        <button type="button" className="toast-x" aria-label="关闭提示" onClick={dismiss}>
          <Icon name="close" size={11} />
        </button>
      ) : null}
    </div>
  );
}
