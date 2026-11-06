/**
 * 账号页每个平台共用的那一行工具栏。
 *
 *   [全部 7] [● 可用 5] [● 掉登录 1] | [已归档 2]      [🔍 搜索…] [筛选与排序 2] [☑] [⟳] [⋯] [+ 添加账号]
 *
 * 左边是状态胶囊：每一枚既是计数也是筛子。右边从轻到重：常驻的搜索、筛选与排序（浮层）、
 * 多选、刷新用量、更多（⋯），最后是这一页唯一的主键「添加账号」。平台缺哪样就不传哪样，
 * 但**位置不变** —— 在九个平台之间切换时，手不用重新找键。
 *
 * 不常用、或者会改动接力状态的动作（重置接力状态、导出、批量查找）都收进「更多」，
 * 不再各自占一枚图标键：同一个刷新图标在 Cursor 是刷新用量、在设备类平台是重置接力状态，
 * 这种「长得一样、干的事不一样」正是要消掉的。
 */
import { Fragment, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { Icon } from "../../ui/primitives";
import { MenuList, Popover, type MenuItem } from "./Popover";
import "./accounts.css";

export type { MenuItem } from "./Popover";

export interface StatusPillItem<T extends string> {
  value: T;
  label: string;
  count: number;
  /** 状态点的档，画成 `status-dot is-${dot}`（`long_lived` 绿、`logged_out` 琥珀、`dead` 红 …）。「全部」不带点。 */
  dot?: string;
  icon?: string;
  /** 在它前面画一道竖线：「已归档」和可用性那几档不是同一个维度。 */
  sep?: boolean;
  title?: string;
}

/** 状态胶囊。是筛子不是导航，所以是 radiogroup；← → 在组内走（全局的 `installGroupArrows`）。 */
export function StatusPills<T extends string>({
  value,
  items,
  onChange,
  label = "按状态筛选",
}: {
  value: T;
  items: StatusPillItem<T>[];
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <div className="status-pills" role="radiogroup" aria-label={label}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <Fragment key={it.value}>
            {it.sep ? <i className="status-pill-sep" aria-hidden /> : null}
            <button
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={`status-pill${on ? " is-active" : ""}`}
              title={it.title}
              onClick={() => onChange(it.value)}
            >
              {it.dot ? <i className={`status-dot is-${it.dot}`} /> : null}
              {it.icon ? <Icon name={it.icon} size={12} /> : null}
              <span>{it.label}</span>
              <span className="pill-n">{it.count}</span>
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}

/** 「筛选与排序」面板里的一行：左边一个词，右边一个控件（多半是 `Select`）。 */
export function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="acct-filter-row">
      <span className="acct-filter-k">{label}</span>
      <div className="acct-filter-v">{children}</div>
    </div>
  );
}

export interface ToolbarSearch {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  onPaste?: (e: ClipboardEvent<HTMLInputElement>) => void;
  /** 换掉输入框本身（Cursor 的「批量查找中」那枚标签）。 */
  replace?: ReactNode;
}

export interface ToolbarFilter {
  /** 生效中的筛子个数（排序不算）。大于 0 时键上带一个数。 */
  active: number;
  children: ReactNode;
  /** 「清除筛选」。不给就不显示。 */
  onClear?: () => void;
  /**
   * 面板底部右侧的附加动作（Cursor 的「存为视图」）。要先收起面板再做事（比如开一个弹窗：面板层级
   * 比弹窗遮罩高，不收会一直浮在上面）就写成函数，拿到 `close`。
   */
  footer?: ReactNode | ((close: () => void) => ReactNode);
  /** 键上的字。默认「筛选与排序」；只有筛子、没有排序的平台写「筛选」。 */
  label?: string;
}

export function AccountsToolbar<T extends string>({
  status,
  search,
  filter,
  select,
  refresh,
  more,
  add,
  children,
}: {
  status?: { value: T; items: StatusPillItem<T>[]; onChange: (v: T) => void; label?: string };
  search?: ToolbarSearch;
  filter?: ToolbarFilter;
  /** 多选开关。开着时键是按下去的样子。 */
  select?: { on: boolean; onToggle: () => void; disabled?: boolean };
  /** 刷新用量。`label` 写清这一下刷的是哪几个（「刷新当前 6 个账号的用量」）。 */
  refresh?: { busy: boolean; onClick: () => void; label?: string; disabled?: boolean };
  /** 「更多」菜单。空数组 = 不显示这枚键。 */
  more?: MenuItem[];
  /** 这一页唯一的主键。 */
  add?: { label?: string; onClick: () => void; disabled?: boolean };
  /** 工具栏下方紧贴着的一行（批量查找结果、多选操作条）。 */
  children?: ReactNode;
}) {
  const filterKey = useRef<HTMLButtonElement | null>(null);
  const moreKey = useRef<HTMLButtonElement | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  return (
    <div className="acct-bar-wrap">
      <div className="acct-bar" role="toolbar" aria-label="账号工具栏">
        {status ? <StatusPills value={status.value} items={status.items} onChange={status.onChange} label={status.label} /> : null}
        <div className="acct-bar-tools">
          {search ? (
            search.replace ?? (
              <label className="ti-search acct-bar-search">
                <Icon name="search" size={14} />
                <input
                  value={search.value}
                  onChange={(e) => search.onChange(e.target.value)}
                  onPaste={search.onPaste}
                  onKeyDown={(e) => {
                    // Esc 先清空搜索；已经空了才交给外层（关抽屉之类）。
                    if (e.key === "Escape" && search.value) {
                      e.preventDefault();
                      search.onChange("");
                    }
                  }}
                  placeholder={search.placeholder ?? "搜索"}
                  spellCheck={false}
                  aria-label={search.placeholder ?? "搜索账号"}
                />
                {search.value ? (
                  <button type="button" className="ti-search-x" onClick={() => search.onChange("")} aria-label="清空搜索">
                    <Icon name="close" size={12} />
                  </button>
                ) : null}
              </label>
            )
          ) : null}

          {filter ? (
            <>
              <button
                ref={filterKey}
                type="button"
                className={`ti-key acct-bar-filter${filter.active > 0 ? " is-filtered" : ""}`}
                aria-haspopup="dialog"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((v) => !v)}
              >
                <Icon name="filter" size={14} />
                <span>{filter.label ?? "筛选与排序"}</span>
                {filter.active > 0 ? <span className="acct-bar-n">{filter.active}</span> : null}
              </button>
              <Popover anchor={filterKey} open={filterOpen} onClose={() => setFilterOpen(false)} label={filter.label ?? "筛选与排序"} width={320}>
                <div className="acct-filter">{filter.children}</div>
                {filter.onClear || filter.footer ? (
                  <div className="acct-filter-foot">
                    {filter.onClear ? (
                      <button type="button" className="ti-key is-sm is-quiet" disabled={filter.active === 0} onClick={filter.onClear}>
                        清除筛选
                      </button>
                    ) : null}
                    <span className="grow" />
                    {typeof filter.footer === "function" ? filter.footer(() => setFilterOpen(false)) : filter.footer}
                  </div>
                ) : null}
              </Popover>
            </>
          ) : null}

          {select ? (
            <button
              type="button"
              className="ti-key is-icon"
              aria-pressed={select.on}
              disabled={select.disabled}
              data-tip={select.on ? "退出选择" : "选择多个"}
              aria-label="选择多个账号"
              onClick={select.onToggle}
            >
              <Icon name="check" size={15} />
            </button>
          ) : null}

          {refresh ? (
            <button
              type="button"
              className="ti-key is-icon"
              disabled={refresh.disabled || refresh.busy}
              data-tip={refresh.busy ? "刷新中…" : (refresh.label ?? "刷新用量")}
              aria-label={refresh.label ?? "刷新用量"}
              onClick={refresh.onClick}
            >
              <Icon name="refresh" size={15} className={refresh.busy ? "is-spinning" : undefined} />
            </button>
          ) : null}

          {more && more.length > 0 ? (
            <>
              <button
                ref={moreKey}
                type="button"
                className="ti-key is-icon"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                aria-label="更多操作"
                data-tip={moreOpen ? undefined : "更多"}
                onClick={() => setMoreOpen((v) => !v)}
              >
                <Icon name="more" size={15} />
              </button>
              <Popover anchor={moreKey} open={moreOpen} onClose={() => setMoreOpen(false)} label="更多操作" role="menu" width={248}>
                <MenuList items={more} onClose={() => setMoreOpen(false)} />
              </Popover>
            </>
          ) : null}

          {add ? (
            <button type="button" className="ti-key is-ink acct-bar-add" disabled={add.disabled} onClick={add.onClick}>
              <Icon name="plus" size={14} />
              {add.label ?? "添加账号"}
            </button>
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );
}
