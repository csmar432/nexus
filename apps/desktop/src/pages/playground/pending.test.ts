import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteLater, flushDeletes, isHidden, onDeleted, UNDO_MS, undoDelete } from "./pending";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("先藏、后删", () => {
  it("点下去立刻藏起来，5 秒后才调删除接口", async () => {
    const run = vi.fn(() => Promise.resolve());
    deleteLater("t1", { threadId: "t1", title: "已删除对话", run });
    expect(isHidden("t1")).toBe(true);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    // 删完了也继续藏着：手里的列表刷新之前它还在。
    expect(isHidden("t1")).toBe(true);
  });

  it("撤销就不删，东西回来，回调也跑", async () => {
    const run = vi.fn(() => Promise.resolve());
    const onUndo = vi.fn();
    deleteLater("m1", { threadId: "t2", title: "已删除这条回复", run, onUndo });
    expect(undoDelete("m1")).toBe(true);
    expect(isHidden("m1")).toBe(false);
    expect(onUndo).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(run).not.toHaveBeenCalled();
    // 删下去之后再撤销没有用。
    expect(undoDelete("m1")).toBe(false);
  });

  it("删失败了放回来", async () => {
    const run = vi.fn(() => Promise.reject(new Error("还在生成")));
    deleteLater("t3", { threadId: "t3", title: "已删除对话", run });
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(isHidden("t3")).toBe(false);
  });

  it("同一项连点两下只删一次", async () => {
    const run = vi.fn(() => Promise.resolve());
    deleteLater("m2", { threadId: "t4", title: "已删除这一批图", run });
    deleteLater("m2", { threadId: "t4", title: "已删除这一批图", run });
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("发新的一句之前，只把这个会话名下的立刻落下去", async () => {
    const a = vi.fn(() => Promise.resolve());
    const b = vi.fn(() => Promise.resolve());
    const done = vi.fn();
    const off = onDeleted(done);
    deleteLater("m3", { threadId: "t5", title: "已删除这条回复", run: a });
    deleteLater("m4", { threadId: "t6", title: "已删除这条回复", run: b });
    await flushDeletes("t5");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith("m3", "t5");
    off();
    undoDelete("m4");
  });
});
