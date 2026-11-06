/**
 * Esc 只关最上面一层：开着预览栏时，收下拉、收会话浮层、清搜索都不该顺手把预览栏关掉。
 */
import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadSummary } from "../../ipc/playground";
import { useEscapeToClose } from "../../ui/primitives";
import { PillMenu } from "./PillMenu";
import { RailToggle, ThreadRail } from "./ThreadRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(node: ReactNode): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(node));
  return host;
}

/** 底下那一层：artifact 预览栏（常开着，挂上来就进 Esc 栈）。 */
function Panel({ onClose }: { onClose: () => void }) {
  useEscapeToClose(onClose);
  return <aside>预览</aside>;
}

function esc(target: EventTarget = document.activeElement ?? document.body) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

function click(el: Element | null) {
  if (!el) throw new Error("找不到要点的元素");
  act(() => (el as HTMLElement).click());
}

/** 像用户打字那样改输入框（React 认 input 事件）。 */
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function mousedown(el: EventTarget) {
  act(() => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
}

const thread: ThreadSummary = { id: "t1", kind: "chat", title: "用 Rust 写一个 LRU cache", model: "claude-sonnet-5", createdAt: "", updatedAt: new Date().toISOString(), messageCount: 2, preview: null, coverImageId: null };

/** 工作台里那一套：收起的会话栏 + 对话顶栏上的「显示会话」，开关状态在外面。 */
function CollapsedRail({ onSelect = () => {} }: { onSelect?: (id: string) => void }) {
  const [peek, setPeek] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <RailToggle ref={anchor} kind="chat" open={peek} onToggle={() => setPeek((v) => !v)} />
      <ThreadRail kind="chat" threads={[thread]} selectedId={null} collapsed peek={peek} anchor={anchor} onPeekClose={() => setPeek(false)} onSelect={onSelect} onNew={() => {}} onDelete={() => {}} />
    </>
  );
}

describe("Esc 层级", () => {
  it("下拉开着：Esc 只收下拉，再按一下才轮到预览栏", () => {
    const closePanel = vi.fn();
    const el = render(
      <>
        <Panel onClose={closePanel} />
        <PillMenu<string> label="张数" value="1" options={[{ id: "1", label: "1 张" }, { id: "2", label: "2 张" }]} onChange={() => {}} />
      </>,
    );
    click(el.querySelector(".pg-pill-btn"));
    expect(el.querySelector("[role=listbox]")).not.toBeNull();
    esc();
    expect(el.querySelector("[role=listbox]")).toBeNull();
    expect(closePanel).not.toHaveBeenCalled();
    esc(document.body);
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it("收起的会话栏叫出来的浮层：Esc 先清搜索、再收浮层（焦点回「显示会话」），最后才关预览栏", () => {
    const closePanel = vi.fn();
    const el = render(
      <>
        <Panel onClose={closePanel} />
        <CollapsedRail />
      </>,
    );
    const rail = el.querySelector<HTMLElement>(".pg-rail")!;
    // 收着时列表还挂着（搜索词留着），只是藏起来。
    expect(rail.classList.contains("is-collapsed")).toBe(true);
    expect(rail.classList.contains("is-peek")).toBe(false);
    click(el.querySelector('[aria-label="显示会话"]'));
    expect(rail.classList.contains("is-peek")).toBe(true);
    expect(rail.getAttribute("role")).toBe("dialog");
    const input = rail.querySelector<HTMLInputElement>(".pg-rail-head input")!;
    expect(document.activeElement).toBe(input);
    type(input, "rust");
    esc(input);
    expect(input.value).toBe("");
    expect(rail.classList.contains("is-peek")).toBe(true);
    esc(input);
    expect(rail.classList.contains("is-peek")).toBe(false);
    expect(document.activeElement).toBe(el.querySelector('[aria-label="显示会话"]'));
    expect(closePanel).not.toHaveBeenCalled();
    esc(document.body);
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it("浮层：点「显示会话」本身是开关，点外面、焦点移出去、选中一个会话都会收起", () => {
    const onSelect = vi.fn();
    const el = render(
      <>
        <button type="button">外面</button>
        <CollapsedRail onSelect={onSelect} />
      </>,
    );
    const rail = el.querySelector<HTMLElement>(".pg-rail")!;
    const toggle = el.querySelector<HTMLButtonElement>(".pg-rail-toggle")!;
    const peeking = () => rail.classList.contains("is-peek");

    click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    mousedown(toggle);
    expect(peeking()).toBe(true);
    click(toggle);
    expect(peeking()).toBe(false);

    click(toggle);
    mousedown(document.body);
    expect(peeking()).toBe(false);

    click(toggle);
    act(() => el.querySelector<HTMLButtonElement>("button")!.focus());
    expect(peeking()).toBe(false);

    click(toggle);
    click(rail.querySelector(".pg-row-main"));
    expect(onSelect).toHaveBeenCalledWith("t1");
    expect(peeking()).toBe(false);
  });

  it("展开的会话栏里，空搜索框上的 Esc 只让出焦点，不关预览栏", () => {
    const closePanel = vi.fn();
    const el = render(
      <>
        <Panel onClose={closePanel} />
        <ThreadRail kind="chat" threads={[thread]} selectedId={null} onSelect={() => {}} onNew={() => {}} onDelete={() => {}} />
      </>,
    );
    const input = el.querySelector<HTMLInputElement>(".pg-rail-head input")!;
    act(() => input.focus());
    esc(input);
    expect(closePanel).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(input);
  });
});

describe("会话栏", () => {
  it("删除点一下就交出去（先藏、后删由工作台管），不再有行内两步确认", () => {
    const onDelete = vi.fn();
    const el = render(<ThreadRail kind="chat" threads={[thread]} selectedId={null} onSelect={() => {}} onNew={() => {}} onDelete={onDelete} />);
    click(el.querySelector('[aria-label="删除"]'));
    expect(onDelete).toHaveBeenCalledWith("t1");
    expect([...el.querySelectorAll("button")].some((b) => b.textContent === "取消")).toBe(false);
  });

  it("新建与空态的说法跟着种类走：新绘图 / 暂无绘图", () => {
    const el = render(<ThreadRail kind="image" threads={[]} selectedId={null} onSelect={() => {}} onNew={() => {}} onDelete={() => {}} />);
    expect(el.querySelector('[aria-label="新绘图"]')).not.toBeNull();
    expect(el.querySelector(".pg-rail-empty")?.textContent).toBe("暂无绘图");
  });
});
