/**
 * 删会话 / 删一条回复 / 删一批图：先藏起来，5 秒后才真删。
 *
 * 点下删除，界面上立刻少了这一项，角上一条「已删除 · 撤销」；5 秒内点撤销就当什么都没发生。
 * 到点才去调删除接口 —— 库里的行和盘上的图是一起删的、删了就回不来，所以「撤销」只能靠
 * 「还没真删」来实现，不能删完再补。
 *
 * 状态挂在模块上而不是组件上：用户删完马上切到别的子页，提示还挂在角上，「撤销」照样得管用；
 * 到点也照样要删 —— 不能因为工作台卸了就悄悄不删了。
 *
 * 单张图在看大图里的「删除这张图」不走这里：那一处保留行内确认（见 Lightbox）。
 */
import { useSyncExternalStore } from "react";
import { toast } from "../../ui/toast";

/** 撤销窗口。和提示停留的时间一样长：提示还在，就还撤得回来。 */
export const UNDO_MS = 5000;

interface Entry {
  /** 归哪个会话。往这个会话里发新的一句之前，先把它名下待删的落下去。 */
  threadId: string;
  run: () => Promise<void>;
  onUndo?: () => void;
  timer: ReturnType<typeof setTimeout>;
  toastId: number;
}

const waiting = new Map<string, Entry>();
/** 已经删掉（或正在删）的。数据刷新之前它们还在手里的列表里，继续藏着，别闪回来。 */
const gone = new Set<string>();
const subs = new Set<() => void>();
const doneSubs = new Set<(id: string, threadId: string) => void>();
let version = 0;

function bump() {
  version += 1;
  for (const fn of [...subs]) fn();
}

function subscribe(fn: () => void) {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

/**
 * 藏起来，5 秒后真删。同一项连点两下只算一次。
 * `title` 是提示上那一句（「已删除对话」），`detail` 是第二行（通常是标题）。
 */
export function deleteLater(
  id: string,
  opts: { threadId: string; title: string; detail?: string; run: () => Promise<void>; onUndo?: () => void },
): void {
  if (waiting.has(id) || gone.has(id)) return;
  const toastId = toast.ok(opts.title, {
    detail: opts.detail,
    action: { label: "撤销", onClick: () => undoDelete(id) },
    duration: UNDO_MS,
  });
  const timer = setTimeout(() => void commit(id), UNDO_MS);
  waiting.set(id, { threadId: opts.threadId, run: opts.run, onUndo: opts.onUndo, timer, toastId });
  bump();
}

/** 撤销：取消这次删除，东西回到原处。已经删下去的撤不回来，返回 false。 */
export function undoDelete(id: string): boolean {
  const e = waiting.get(id);
  if (!e) return false;
  clearTimeout(e.timer);
  waiting.delete(id);
  toast.dismiss(e.toastId);
  bump();
  e.onUndo?.();
  return true;
}

async function commit(id: string): Promise<void> {
  const e = waiting.get(id);
  if (!e) return;
  clearTimeout(e.timer);
  waiting.delete(id);
  // 提示和删除同时收：指着提示不放时它不会自己走，可这时候已经撤不回了，不能还挂着「撤销」。
  toast.dismiss(e.toastId);
  gone.add(id);
  bump();
  try {
    await e.run();
    for (const fn of [...doneSubs]) fn(id, e.threadId);
  } catch (err) {
    // 没删掉：放回来，并说清楚为什么。
    gone.delete(id);
    bump();
    toast.error("删除失败", { detail: err });
  }
}

/**
 * 立刻把待删的落下去（不等 5 秒）。给了会话 id 只落这个会话名下的。
 * 往会话里发新的一句、重新生成之前调：不然上游拿到的历史里还有那条用户已经删掉的回复。
 */
export async function flushDeletes(threadId?: string): Promise<void> {
  const ids = [...waiting].filter(([, e]) => threadId == null || e.threadId === threadId).map(([id]) => id);
  await Promise.all(ids.map(commit));
}

/** 这一项此刻该不该藏着（待删或已删）。 */
export function isHidden(id: string): boolean {
  return waiting.has(id) || gone.has(id);
}

/** 真删下去之后通知一声（工作台据此重新拉列表 / 会话）。 */
export function onDeleted(fn: (id: string, threadId: string) => void): () => void {
  doneSubs.add(fn);
  return () => {
    doneSubs.delete(fn);
  };
}

/** 订阅藏起来的那一份。`version` 变了就该重算过滤结果。 */
export function useDeletes(): { version: number; isHidden: (id: string) => boolean } {
  const v = useSyncExternalStore(subscribe, () => version);
  return { version: v, isHidden };
}

// 窗口要关了还有没落下去的：尽力删掉（用户点的是「删除」，撤销窗口只是给他反悔的机会）。
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushDeletes());
}
