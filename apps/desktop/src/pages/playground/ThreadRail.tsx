/**
 * 左栏：这一类的会话列表（新的在上）。
 *
 * 种类不在这里切——对话 / 绘图 / 视频是顶上页签的事，这一栏只管一种。
 * 头上只有一行：搜索 + 新建。列表按天分段（今天 / 昨天 / 7 天内 / 30 天内 / 某月），段头吸顶。
 * 段头已经说了是哪一天，行里就只留标题：时间、末条消息、报错原因都不摊在列表上，一列字扫下去
 * 才干净；具体的时间放进悬停提示。
 * 绘图 / 视频会话左边多一枚小封面 —— 一排「画只猫」「画只狗」光靠文字认不出来。
 * 还在生成的那一条，行尾一颗呼吸的点。删除藏在 hover 里，点了立刻藏起来、角上给「撤销」
 * （工作台负责 5 秒后才真删，见 pending.ts）。
 *
 * **收起**（`collapsed`）：窗口不到 1400、预览栏又开着时，这一栏整列收起、不占宽度 ——
 * 不再留 48px 的图标轨，那一条省不出多少，却把预览栏挤到没法看。叫它回来的是对话顶栏最左边
 * 那枚「显示会话」（`RailToggle`，工作台来摆）：点了，同一副列表以浮层盖在对话左侧，不挤布局。
 * Esc、点外面、焦点移出去、选中一个会话、新建之后收起；打开时焦点进搜索框，用键盘收起时焦点
 * 还给「显示会话」。收着的时候列表不卸载、只是藏起来：搜索词留着。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { imageSrc, type Kind, type ThreadSummary } from "../../ipc/playground";
import { Icon, useEscapeLayer } from "../../ui/primitives";
import { PgIcon } from "./PgIcon";
import { useAnyRunning, useRun } from "./runs";
import { kindNoun, threadTitle } from "./target";

const DAY_MS = 86_400_000;

/** 会话栏的 id：「显示会话」用 aria-controls 指着它。 */
const railId = (kind: Kind) => `pg-rail-${kind}`;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function startOfToday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 这条会话落在哪一段。列表已经是新的在上，相邻的同段并成一组即可。 */
function sectionOf(ms: number, today: number, now: number): { key: string; label: string } {
  if (!Number.isFinite(ms) || ms >= today) return { key: "today", label: "今天" };
  if (ms >= today - DAY_MS) return { key: "yesterday", label: "昨天" };
  if (ms >= today - 6 * DAY_MS) return { key: "week", label: "7 天内" };
  if (ms >= today - 29 * DAY_MS) return { key: "month", label: "30 天内" };
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  return { key: `${y}-${m}`, label: y === new Date(now).getFullYear() ? `${m} 月` : `${y} 年 ${m} 月` };
}

/** 悬停提示里的时间：今天 / 昨天 / 星期几带钟点，再早写日期（跨年带年份）。 */
function whenOf(ms: number, today: number, now: number): string {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (ms >= today) return `今天 ${hm}`;
  if (ms >= today - DAY_MS) return `昨天 ${hm}`;
  if (ms >= today - 6 * DAY_MS) return `${WEEKDAYS[d.getDay()] ?? ""} ${hm}`;
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return d.getFullYear() === new Date(now).getFullYear() ? `${md} ${hm}` : `${d.getFullYear()} 年 ${md}`;
}

/**
 * 「显示会话」：会话栏收起时由工作台摆在对话顶栏最左边，开关那层浮层。
 * 浮层从它下面开始，开着时它还看得见、再点一下就收。
 */
export function RailToggle({ kind, open, onToggle, ref }: { kind: Kind; open: boolean; onToggle: () => void; ref?: Ref<HTMLButtonElement> }) {
  const anyLive = useAnyRunning(kind);
  const label = open ? "收起会话" : "显示会话";
  return (
    <button
      ref={ref}
      type="button"
      className={`ti-key is-sm is-icon is-quiet pg-rail-toggle${open ? " is-on" : ""}`}
      aria-label={label}
      aria-expanded={open}
      aria-controls={railId(kind)}
      data-tip={label}
      onClick={onToggle}
    >
      <PgIcon name="sidebar" size={15} />
      {/* 列表收着时，有一路还在生成也得看得见；开着时行尾那颗点就够了。 */}
      {anyLive && !open ? <span className="pg-rail-toggle-live" aria-hidden /> : null}
    </button>
  );
}

export function ThreadRail({
  kind,
  threads,
  selectedId,
  collapsed = false,
  peek = false,
  anchor,
  onPeekClose,
  onSelect,
  onNew,
  onDelete,
}: {
  kind: Kind;
  /** null = 还没拉回来。 */
  threads: ThreadSummary[] | null;
  selectedId: string | null;
  /** 整列收起（窄窗口里预览栏开着时）：不占宽度，只在 `peek` 时以浮层出现。 */
  collapsed?: boolean;
  /** 收起时，列表此刻是不是以浮层盖在对话左侧。开关是工作台顶栏上的 `RailToggle`。 */
  peek?: boolean;
  /** 「显示会话」那枚键：点它不算「点外面」（它自己会开关）；浮层收起后焦点还给它。 */
  anchor?: RefObject<HTMLElement | null>;
  /** 浮层该收了：Esc、点外面、焦点移出去、选中一个会话、新建。 */
  onPeekClose?: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const box = useRef<HTMLElement | null>(null);
  const search = useRef<HTMLInputElement | null>(null);
  const noun = kindNoun(kind);
  const overlay = collapsed && peek;
  // 文档级监听只挂一次（随浮层开关），回调总拿最新的那个。
  const closeRef = useRef(onPeekClose);
  closeRef.current = onPeekClose;

  /** 这次收起要不要把焦点还回去（在收起之后的那一帧里看，见下面）。 */
  const restoreFocus = useRef(false);

  /**
   * 收起浮层。`restore`：用键盘收的（Esc、回车选中 / 新建）要把焦点还回去；鼠标点外面、
   * Tab 出去时焦点该去用户要去的地方，不抢。
   */
  function closePeek(restore: boolean) {
    if (!overlay) return;
    restoreFocus.current = restore;
    closeRef.current?.();
  }

  // 收起之后、画出来之前还焦点：这时才知道还该不该还、还给谁。焦点要是落在藏起来的列表里
  // （或者已经丢了），交给「显示会话」；选中的是别的会话时预览跟着收了、会话栏回到原位，
  // 那枚键也没了 —— 焦点就留在刚选中的那一行上，不用动。
  useLayoutEffect(() => {
    if (overlay || !restoreFocus.current) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    const lost = !active || active === document.body || (collapsed && Boolean(box.current?.contains(active)));
    if (lost) anchor?.current?.focus({ preventScroll: true });
  }, [overlay, collapsed, anchor]);

  // 浮层开着时 Esc 先收它，预览栏留在原地。
  useEscapeLayer(overlay, () => closePeek(true));

  // 点浮层外面、或焦点移到外面（Tab 出去、点进预览的 iframe）就收 —— 不然它盖着的
  // 那半截对话里，焦点落在看不见的东西上。「显示会话」本身不算外面。
  // mousedown 用捕获阶段：Tauri 的拖拽脚本会在冒泡前截掉落在拖拽区上的 mousedown。
  useEffect(() => {
    if (!overlay) return;
    const outside = (t: EventTarget | null) => {
      const n = t as Node | null;
      return !n || !(box.current?.contains(n) || anchor?.current?.contains(n));
    };
    const leave = (t: EventTarget | null) => {
      if (!outside(t)) return;
      restoreFocus.current = false;
      closeRef.current?.();
    };
    const onDown = (e: MouseEvent) => leave(e.target);
    const onFocus = (e: FocusEvent) => leave(e.target);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("focusin", onFocus);
    };
  }, [overlay, anchor]);

  // 叫出来了就让人直接打字搜。
  useEffect(() => {
    if (overlay) search.current?.focus({ preventScroll: true });
  }, [overlay]);

  // 末条消息不显示了，但照样能搜：记得「问过一句 Rust」比记得标题容易。
  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return (threads ?? []).filter((t) => !kw || threadTitle(t.title, t.kind).toLowerCase().includes(kw) || (t.preview ?? "").toLowerCase().includes(kw) || t.model.toLowerCase().includes(kw));
  }, [threads, q]);
  const sections = useMemo(() => {
    const now = Date.now();
    const today = startOfToday(now);
    const out: { key: string; label: string; items: { t: ThreadSummary; when: string }[] }[] = [];
    for (const t of shown) {
      const ms = Date.parse(t.updatedAt);
      const s = sectionOf(ms, today, now);
      let last = out[out.length - 1];
      if (!last || last.key !== s.key) {
        last = { ...s, items: [] };
        out.push(last);
      }
      last.items.push({ t, when: whenOf(ms, today, now) });
    }
    return out;
  }, [shown]);

  const body = (
    <RailBody
      noun={noun}
      q={q}
      setQ={setQ}
      search={search}
      inOverlay={overlay}
      onNew={(viaKeyboard) => {
        closePeek(viaKeyboard);
        onNew();
      }}
    >
      {threads == null ? (
        <>
          <div className="skeleton pg-row-skeleton" />
          <div className="skeleton pg-row-skeleton" />
          <div className="skeleton pg-row-skeleton" />
        </>
      ) : shown.length === 0 ? (
        <p className="pg-rail-empty">{q ? "无匹配结果" : `暂无${noun}`}</p>
      ) : (
        sections.map((s) => (
          <div key={s.key} className="pg-rail-sect" role="group" aria-label={s.label}>
            <div className="pg-rail-sect-head" aria-hidden>
              {s.label}
            </div>
            {s.items.map(({ t, when }) => (
              <Row
                key={t.id}
                t={t}
                when={when}
                on={t.id === selectedId}
                onSelect={(viaKeyboard) => {
                  closePeek(viaKeyboard);
                  onSelect(t.id);
                }}
                onDelete={() => onDelete(t.id)}
              />
            ))}
          </div>
        ))
      )}
    </RailBody>
  );

  // 展开、收起、浮层是同一个元素换个摆法（见 playground.css）：收起时它还在，只是 display: none，
  // 搜索词留着，叫出来不用重画一遍。
  return (
    <aside
      ref={box}
      id={railId(kind)}
      className={`pg-rail${collapsed ? " is-collapsed" : ""}${overlay ? " is-peek" : ""}`}
      role={overlay ? "dialog" : undefined}
      aria-label={overlay ? `${noun}列表` : undefined}
    >
      {body}
    </aside>
  );
}

/** 搜索 + 新建一行，下面是列表。展开的栏和收起时叫出来的浮层是同一副。 */
function RailBody({
  noun,
  q,
  setQ,
  search,
  inOverlay,
  onNew,
  children,
}: {
  noun: string;
  q: string;
  setQ: (q: string) => void;
  search: RefObject<HTMLInputElement | null>;
  inOverlay: boolean;
  /** `viaKeyboard`：回车 / 空格按下去的（click 的 detail 为 0），浮层收起时要把焦点还回去。 */
  onNew: (viaKeyboard: boolean) => void;
  children: ReactNode;
}) {
  return (
    <>
      {/* 一行：搜索是列表的筛子，新建是这一栏唯一的动作，两者同高并排。 */}
      <div className="pg-rail-head">
        <label className="ti-search">
          <Icon name="search" size={13} />
          <input
            ref={search}
            value={q}
            placeholder="搜索"
            aria-label={`搜索${noun}`}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              // 这一下 Esc 是搜索框自己的：有字先清字；没字就让出焦点。都 preventDefault，
              // 外面的浮层栈就不会顺手把预览栏关掉。只有收起时叫出来的浮层里、框已经空了的时候，
              // 才放它出去收起浮层。
              if (q) {
                e.preventDefault();
                setQ("");
              } else if (!inOverlay) {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
          {q ? (
            <button type="button" className="ti-search-x" aria-label="清空" onClick={() => setQ("")}>
              <Icon name="close" size={10} />
            </button>
          ) : null}
        </label>
        <button type="button" className="ti-key is-icon" onClick={(e) => onNew(e.detail === 0)} aria-label={`新${noun}`} data-tip={`新${noun}`}>
          <Icon name="plus" size={15} />
        </button>
      </div>

      <div className="pg-rail-list" role="listbox" aria-label={`${noun}列表`}>
        {children}
      </div>
    </>
  );
}

function Row({ t, when, on, onSelect, onDelete }: { t: ThreadSummary; when: string; on: boolean; onSelect: (viaKeyboard: boolean) => void; onDelete: () => void }) {
  const run = useRun(t.id);
  const title = threadTitle(t.title, t.kind);
  const live = Boolean(run && !run.done);

  return (
    <div className={`pg-row${on ? " is-on" : ""}`} role="option" aria-selected={on}>
      <button
        type="button"
        className={`pg-row-main${t.kind !== "chat" ? " has-cover" : ""}`}
        onClick={(e) => onSelect(e.detail === 0)}
        title={when ? `${title}\n${when}` : title}
        aria-label={live ? `${title}（生成中）` : title}
      >
        {t.kind !== "chat" ? (
          <span className="pg-row-cover">
            {t.coverImageId ? (
              t.kind === "video" ? (
                <video src={imageSrc(t.coverImageId)} muted playsInline preload="metadata" />
              ) : (
                <img src={imageSrc(t.coverImageId)} alt="" loading="lazy" decoding="async" />
              )
            ) : (
              <PgIcon name={t.kind === "video" ? "video" : "image"} size={13} />
            )}
          </span>
        ) : null}
        <span className="pg-row-title truncate">{title}</span>
        {live ? <span className="pg-row-live" aria-hidden /> : null}
      </button>
      {/* 还在生成的会话删不了（Rust 那边会拒绝）：不摆删除键，行尾那颗呼吸点就是原因。 */}
      {live ? null : (
        <button type="button" className="ibtn pg-row-del" aria-label="删除" onClick={onDelete}>
          <Icon name="trash" size={13} />
        </button>
      )}
    </div>
  );
}
