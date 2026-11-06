/**
 * 两种「几选一」：
 *
 * - `Tabs`：页面级导航（设置的页签、账号的平台、体验的子项）。透明胶囊，选中的那一枚浮起来，
 *   role=tablist，← / → 切换。
 * - `Segmented`：局部筛选 / 属性切换（全部 / 成功 / 失败、1 / 2 / 4 / 8 路、同主模型 / 分别配置）。
 *   带一道浅槽，role=radiogroup，← / → 切换。
 *
 * 两者都是「roving tabindex」：Tab 只停在选中的那一枚上，方向键在组内走。
 */
import { useRef, type ReactNode } from "react";
import { Icon } from "./primitives";

export interface ChoiceItem<T extends string> {
  value: T;
  label: ReactNode;
  /** 右边一枚弱计数。 */
  count?: number | string | null;
  icon?: string;
  disabled?: boolean;
  title?: string;
}

function useArrows<T extends string>(items: ChoiceItem<T>[], value: T, onChange: (v: T) => void) {
  const box = useRef<HTMLDivElement | null>(null);
  function onKeyDown(e: React.KeyboardEvent) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const live = items.filter((i) => !i.disabled);
    if (!live.length) return;
    e.preventDefault();
    const at = Math.max(0, live.findIndex((i) => i.value === value));
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? live.length - 1 : e.key === "ArrowLeft" ? (at - 1 + live.length) % live.length : (at + 1) % live.length;
    const target = live[next]!;
    onChange(target.value);
    window.requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(target.value)}"]`)?.focus());
  }
  return { box, onKeyDown };
}

export function Tabs<T extends string>({
  value,
  items,
  onChange,
  label,
  size = "md",
  className,
}: {
  value: T;
  items: ChoiceItem<T>[];
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const { box, onKeyDown } = useArrows(items, value, onChange);
  return (
    <div ref={box} className={`ti-tabs${size === "sm" ? " is-sm" : ""}${className ? ` ${className}` : ""}`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button
            key={it.value}
            type="button"
            role="tab"
            data-value={it.value}
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            disabled={it.disabled}
            title={it.title}
            className={`ti-tab${on ? " is-active" : ""}`}
            onClick={() => onChange(it.value)}
          >
            {it.icon ? <Icon name={it.icon} size={13} /> : null}
            <span className="truncate">{it.label}</span>
            {it.count != null ? <span className="ti-tab-n">{it.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  items,
  onChange,
  label,
  size = "md",
  className,
}: {
  value: T;
  items: ChoiceItem<T>[];
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const { box, onKeyDown } = useArrows(items, value, onChange);
  return (
    <div ref={box} className={`seg${size === "sm" ? " is-sm" : ""}${className ? ` ${className}` : ""}`} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button
            key={it.value}
            type="button"
            role="radio"
            data-value={it.value}
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={it.disabled}
            title={it.title}
            className={`seg-btn${on ? " is-on" : ""}`}
            onClick={() => onChange(it.value)}
          >
            {it.icon ? <Icon name={it.icon} size={13} /> : null}
            <span>{it.label}</span>
            {it.count != null ? <span className="seg-n">{it.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
