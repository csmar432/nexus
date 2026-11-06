/**
 * 唯一的下拉 / 组合框。替掉原生 `<select>`（macOS 上弹系统菜单，字体、暗色都不跟应用走）
 * 和各页自己写的几套下拉。
 *
 * - 键盘：在按钮上 ↓ / Enter / 空格打开；列表里 ↑↓ 移动、Home / End 到头尾、Enter 选中、
 *   Esc 只关下拉（进 Esc 栈，不会连抽屉一起关）、Tab 关掉并继续往下走；没有搜索框时按字母跳到
 *   第一个以它开头的选项。
 * - `searchable`：列表顶上一个搜索框；`allowCustom`：搜不到时给一行「使用『xxx』」，
 *   用于模型 id 这类允许手输的地方。
 * - 浮层挂到 body 上、按按钮的位置定位，不会被抽屉 / 弹窗的 overflow 裁掉；下方放不下就往上翻。
 * - 点外面关闭用捕获阶段：Tauri 的拖拽区会在冒泡前吞掉 mousedown。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, useEscapeLayer } from "./primitives";

export interface SelectOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** 搜索与字母跳转用的纯文本；`label` 是字符串时可省略。 */
  text?: string;
  /** 右侧一枚弱信息：所属通道、个数。 */
  meta?: ReactNode;
  /** 分组标题；相邻同组的选项排在一个标题下。 */
  group?: string;
  disabled?: boolean;
  hint?: string;
}

export interface SelectProps<T extends string> {
  value: T | null | undefined;
  options: SelectOption<T>[];
  onChange: (next: T) => void;
  /** 给读屏器的名字；没选任何项时也是按钮上的兜底文案。 */
  label: string;
  placeholder?: ReactNode;
  icon?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** 允许输入列表之外的值（模型 id）。 */
  allowCustom?: boolean;
  customHint?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  /** 按钮上显示什么；默认是当前选项的 label。 */
  renderValue?: (opt: SelectOption<T> | null, value: T | null | undefined) => ReactNode;
  /** 等宽字显示值（模型 id、前缀）。 */
  mono?: boolean;
  className?: string;
  /** 浮层最小宽度；默认等于按钮宽。 */
  popWidth?: number;
  align?: "start" | "end";
  emptyText?: ReactNode;
}

const textOf = (o: SelectOption<string>) => o.text ?? (typeof o.label === "string" ? o.label : String(o.value));

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  placeholder,
  icon,
  searchable,
  searchPlaceholder = "搜索",
  allowCustom,
  customHint = "目录外，直接用",
  size = "md",
  disabled,
  renderValue,
  mono,
  className,
  popWidth,
  align = "start",
  emptyText = "没有匹配的选项",
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean; maxH: number } | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const current = options.find((o) => o.value === value) ?? null;

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!q) return options;
    return options.filter((o) => textOf(o).toLowerCase().includes(q) || String(o.value).toLowerCase().includes(q));
  }, [options, q]);
  const custom = allowCustom && query.trim() && !options.some((o) => o.value === query.trim()) ? (query.trim() as T) : null;
  /** 列表里能选的那几行，按显示顺序；自定义那一行排第一。 */
  const rows: Array<{ value: T; custom?: boolean }> = useMemo(
    () => [...(custom ? [{ value: custom, custom: true }] : []), ...shown.filter((o) => !o.disabled).map((o) => ({ value: o.value }))],
    [custom, shown],
  );

  function close(refocus = true) {
    setOpen(false);
    setQuery("");
    if (refocus) btn.current?.focus({ preventScroll: true });
  }

  useEscapeLayer(open, () => close());

  function openList() {
    if (disabled) return;
    setOpen(true);
    const i = rows.findIndex((r) => r.value === value);
    setActive(i >= 0 ? i : 0);
  }

  function pick(v: T) {
    onChange(v);
    close();
  }

  // 定位：挂在 body 上，按按钮的位置算；下面放不下就翻到上面。
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.max(popWidth ?? 0, r.width, 180);
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 220 && above > below;
      const maxH = Math.min(340, Math.max(160, up ? above : below));
      const left = align === "end" ? Math.max(8, r.right - width) : Math.min(r.left, window.innerWidth - width - 8);
      setPos({ left, top: up ? r.top - 6 : r.bottom + 6, width, up, maxH });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, popWidth, align]);

  // 点外面关。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btn.current?.contains(t) || pop.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 没有搜索框时焦点落在列表上，键盘才有地方去。
  useEffect(() => {
    if (open && !searchable) list.current?.focus({ preventScroll: true });
  }, [open, searchable]);

  // 当前项滚进视野。
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  useEffect(() => {
    if (active >= rows.length) setActive(Math.max(0, rows.length - 1));
  }, [rows.length, active]);

  function onListKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(rows.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = rows[active];
      if (r) pick(r.value);
    } else if (e.key === "Tab") {
      close(false);
    } else if (!searchable && e.key.length === 1 && /\S/.test(e.key)) {
      const ch = e.key.toLowerCase();
      const i = rows.findIndex((r) => {
        const o = options.find((x) => x.value === r.value);
        return o ? textOf(o).toLowerCase().startsWith(ch) : false;
      });
      if (i >= 0) setActive(i);
    }
  }

  let rowIndex = custom ? 1 : 0;
  let lastGroup: string | undefined;

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`sel-btn${size === "sm" ? " is-sm" : ""}${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        title={current?.hint ?? (typeof current?.label === "string" ? current.label : undefined)}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            openList();
          }
        }}
      >
        {icon ? <Icon name={icon} size={13} /> : null}
        <span className={`sel-v truncate${mono ? " mono" : ""}${current || (allowCustom && value) ? "" : " is-placeholder"}`}>
          {renderValue ? renderValue(current, value) : current ? current.label : allowCustom && value ? value : (placeholder ?? label)}
        </span>
        <Icon name="chevron" size={11} className="sel-chev" />
      </button>
      {open && pos
        ? createPortal(
            <div
              ref={pop}
              className={`sel-pop${pos.up ? " is-up" : ""}`}
              style={{ left: pos.left, top: pos.up ? undefined : pos.top, bottom: pos.up ? window.innerHeight - pos.top : undefined, width: pos.width, maxHeight: pos.maxH }}
            >
              {searchable ? (
                <label className="ti-search sel-search">
                  <Icon name="search" size={13} />
                  <input
                    autoFocus
                    value={query}
                    spellCheck={false}
                    placeholder={searchPlaceholder}
                    aria-controls={`${id}-list`}
                    aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActive(0);
                    }}
                    onKeyDown={onListKey}
                  />
                </label>
              ) : null}
              <div
                ref={list}
                id={`${id}-list`}
                className="sel-list"
                role="listbox"
                aria-label={label}
                tabIndex={searchable ? -1 : 0}
                aria-activedescendant={!searchable && rows[active] ? `${id}-${active}` : undefined}
                onKeyDown={searchable ? undefined : onListKey}
              >
                {custom ? (
                  <button
                    type="button"
                    id={`${id}-0`}
                    data-row={0}
                    role="option"
                    aria-selected={false}
                    className={`sel-opt${active === 0 ? " is-active" : ""}`}
                    onMouseEnter={() => setActive(0)}
                    onClick={() => pick(custom)}
                  >
                    <span className="mono truncate">{custom}</span>
                    <span className="sel-meta">{customHint}</span>
                  </button>
                ) : null}
                {shown.map((o) => {
                  const header = o.group && o.group !== lastGroup ? o.group : null;
                  lastGroup = o.group;
                  const idx = o.disabled ? -1 : rowIndex++;
                  const on = o.value === value;
                  return (
                    <div key={o.value} className="sel-row">
                      {header ? <div className="sel-group">{header}</div> : null}
                      <button
                        type="button"
                        id={idx >= 0 ? `${id}-${idx}` : undefined}
                        data-row={idx >= 0 ? idx : undefined}
                        role="option"
                        aria-selected={on}
                        aria-disabled={o.disabled || undefined}
                        disabled={o.disabled}
                        title={o.hint}
                        className={`sel-opt${on ? " is-on" : ""}${idx === active ? " is-active" : ""}`}
                        onMouseEnter={() => idx >= 0 && setActive(idx)}
                        onClick={() => pick(o.value)}
                      >
                        <span className={`truncate${mono ? " mono" : ""}`}>{o.label}</span>
                        {o.meta != null ? <span className="sel-meta">{o.meta}</span> : null}
                        {on ? <Icon name="check" size={12} className="sel-check" /> : null}
                      </button>
                    </div>
                  );
                })}
                {rows.length === 0 ? <div className="sel-empty">{emptyText}</div> : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
