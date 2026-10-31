/**
 * 左栏：这一类的会话列表（新的在上）。
 *
 * 种类不在这里切——聊天 / 绘图 / 视频是顶上页签的事，这一栏只管一种。
 * 头上只有一行：搜索 + 新建。列表按天分段（今天 / 昨天 / 7 天内 / 30 天内 / 某月），段头吸顶。
 * 段头已经说了是哪一天，行里就只留标题：时间、末条消息、报错原因都不摊在列表上，一列字扫下去
 * 才干净；具体的时间放进悬停提示。
 * 图片 / 视频会话左边多一枚小封面 —— 一排「画只猫」「画只狗」光靠文字认不出来。
 * 还在生成的那一条，行尾一颗呼吸的点。删除藏在 hover 里、两步确认。
 */
import { useMemo, useState } from "react";
import { imageSrc, type Kind, type ThreadSummary } from "../../ipc/playground";
import { Icon, Spinner } from "../../ui/primitives";
import { PgIcon } from "./PgIcon";
import { useRun } from "./runs";
import { threadTitle } from "./target";

const DAY_MS = 86_400_000;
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

/** 这一类东西叫什么：搜索、新建、空态的说法都从它来。 */
function nounOf(kind: Kind): string {
  return kind === "chat" ? "对话" : kind === "video" ? "视频" : "图片";
}

export function ThreadRail({
  kind,
  threads,
  selectedId,
  onSelect,
  onNew,
  onDelete,
}: {
  kind: Kind;
  /** null = 还没拉回来。 */
  threads: ThreadSummary[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const noun = nounOf(kind);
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

  return (
    <aside className="pg-rail">
      {/* 一行：搜索是列表的筛子，新建是这一栏唯一的动作，两者同高并排。 */}
      <div className="pg-rail-head">
        <label className="ti-search">
          <Icon name="search" size={13} />
          <input
            value={q}
            placeholder="搜索"
            aria-label={`搜索${noun}`}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQ("");
            }}
          />
          {q ? (
            <button type="button" className="ti-search-x" aria-label="清空" onClick={() => setQ("")}>
              <Icon name="close" size={10} />
            </button>
          ) : null}
        </label>
        <button type="button" className="ti-key is-icon" onClick={onNew} aria-label={`新${noun}`} data-tip={`新${noun}`}>
          <Icon name="plus" size={15} />
        </button>
      </div>

      <div className="pg-rail-list" role="listbox" aria-label={`${noun}列表`}>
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
                <Row key={t.id} t={t} when={when} on={t.id === selectedId} onSelect={() => onSelect(t.id)} onDelete={() => onDelete(t.id)} />
              ))}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

function Row({
  t,
  when,
  on,
  onSelect,
  onDelete,
}: {
  t: ThreadSummary;
  when: string;
  on: boolean;
  onSelect: () => void;
  onDelete: () => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = useRun(t.id);
  const title = threadTitle(t.title, t.kind);
  const live = Boolean(run && !run.done);

  return (
    <div className={`pg-row${on ? " is-on" : ""}${armed ? " is-armed" : ""}`} role="option" aria-selected={on}>
      <button
        type="button"
        className={`pg-row-main${t.kind !== "chat" ? " has-cover" : ""}`}
        onClick={onSelect}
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
      {armed ? (
        <span className="pg-row-confirm">
          <button type="button" className="btn btn-xs btn-quiet" disabled={busy} onClick={() => setArmed(false)}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-xs btn-danger is-armed"
            disabled={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                try {
                  await onDelete();
                } finally {
                  setBusy(false);
                  setArmed(false);
                }
              })()
            }
          >
            {busy ? <Spinner /> : "删除"}
          </button>
        </span>
      ) : (
        <button type="button" className="ibtn pg-row-del" aria-label="删除" onClick={() => setArmed(true)}>
          <Icon name="trash" size={13} />
        </button>
      )}
    </div>
  );
}
