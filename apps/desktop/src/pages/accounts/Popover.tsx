/**
 * 账号页的两种小浮层：工具栏的「筛选与排序」面板、「更多」菜单，以及卡片上「放进哪条通道」的选单。
 *
 * 和 `ui/Select` 一个做法：挂在 body 上、按锚点的位置算，下面放不下就翻到上面 —— 卡片、
 * 抽屉都会裁掉溢出的内容，浮层挂在它们里面就会被切一半。进 Esc 栈（只关最上面一层），
 * 点外面关；面板里的 Select 把自己的列表也挂在 body 上，点那里不算「点外面」。
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon, useEscapeLayer } from "../../ui/primitives";
import "./accounts.css";

export function Popover({
  anchor,
  open,
  onClose,
  children,
  width = 300,
  align = "end",
  role = "dialog",
  label,
  className,
}: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  /** 和锚点哪一边对齐。工具栏在页面右侧，默认右对齐。 */
  align?: "start" | "end";
  role?: "dialog" | "menu";
  label: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean; maxH: number } | null>(null);

  // Esc 关掉之后焦点回到打开它的那枚键上，键盘用户不会被扔回页面开头。
  useEscapeLayer(open, () => {
    onClose();
    anchor.current?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(width, window.innerWidth - 16);
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 240 && above > below;
      const maxH = Math.max(160, Math.min(520, up ? above : below));
      const left = align === "end" ? Math.max(8, r.right - w) : Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      setPos({ left, top: up ? r.top - 6 : r.bottom + 6, up, maxH });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, width, align]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t) return;
      if (anchor.current?.contains(t) || box.current?.contains(t)) return;
      // 面板里的下拉把列表挂在 body 上；确认框也是。点它们不算离开这个面板。
      if (t.closest(".sel-pop, .scrim")) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [open, anchor, onClose]);

  if (!open || !pos) return null;
  return createPortal(
    <div
      ref={box}
      role={role}
      aria-label={label}
      className={`acct-pop${pos.up ? " is-up" : ""}${className ? ` ${className}` : ""}`}
      style={{
        left: pos.left,
        width: Math.min(width, window.innerWidth - 16),
        maxHeight: pos.maxH,
        top: pos.up ? undefined : pos.top,
        bottom: pos.up ? window.innerHeight - pos.top : undefined,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  /** 第二行弱字：这一项会做什么、为什么现在点不了。 */
  hint?: string;
  icon?: string;
  onSelect: () => void;
  disabled?: boolean;
  /** 红字：会删东西、会断东西的那几项。 */
  danger?: boolean;
  /** 在它上面画一道分隔线。 */
  sep?: boolean;
}

/**
 * 一列菜单项。打开时焦点落在第一项上，↑ ↓ Home End 在项之间走，回车 / 空格就是按钮本身，
 * Tab 关掉菜单（焦点回到页面的顺序里，不困在菜单里）。
 */
export function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const list = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => {
      e.preventDefault();
      buttons[(i + buttons.length) % buttons.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(buttons.length - 1);
    else if (e.key === "Tab") onClose();
  }

  return (
    <div ref={list} className="acct-menu" onKeyDown={onKeyDown}>
      {items.map((it, i) => (
        <Fragment key={`${it.label}-${i}`}>
          {it.sep && i > 0 ? <div className="acct-menu-sep" role="separator" /> : null}
          <button
            type="button"
            role="menuitem"
            className={`acct-menu-item${it.danger ? " is-danger" : ""}`}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
          >
            <span className="acct-menu-ico">{it.icon ? <Icon name={it.icon} size={14} /> : null}</span>
            <span className="acct-menu-text">
              <span className="truncate">{it.label}</span>
              {it.hint ? <span className="acct-menu-hint">{it.hint}</span> : null}
            </span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
