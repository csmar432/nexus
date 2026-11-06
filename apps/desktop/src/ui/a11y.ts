/**
 * 全局的方向键：任何 `[role=tablist]` / `[role=radiogroup]` 里，← / → / Home / End 在组内的
 * 按钮之间走并选中。各页早先手写的页签、状态胶囊、分段控件不用逐个改就有了键盘支持；
 * 新写的用 `ui/Segmented` 的 `Tabs` / `Segmented`（它们自己处理，这里不重复）。
 */
const KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

export function installGroupArrows(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!KEYS.has(e.key) || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.tagName !== "BUTTON") return;
    const group = target.parentElement?.closest<HTMLElement>('[role="tablist"], [role="radiogroup"]');
    if (!group || group.contains(target) === false) return;
    const buttons = [...group.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => !b.disabled && b.closest('[role="tablist"], [role="radiogroup"]') === group && b.offsetParent !== null,
    );
    const at = buttons.indexOf(target as HTMLButtonElement);
    if (at < 0 || buttons.length < 2) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : e.key === "ArrowLeft" ? (at - 1 + buttons.length) % buttons.length : (at + 1) % buttons.length;
    const b = buttons[next]!;
    b.focus();
    b.click();
  };
  document.addEventListener("keydown", onKey);
  return () => document.removeEventListener("keydown", onKey);
}
