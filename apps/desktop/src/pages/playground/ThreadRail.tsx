/**
 * 左栏：这一类的会话列表（新的在上），头上一个「新建」和一个搜索框。
 *
 * 种类不在这里切——对话 / 图片是侧栏里游乐场下面的两个子项，这一栏只管一种。
 * 列表按天分段（今天 / 昨天 / 7 天内 / 30 天内 / 某月），段头吸顶；段里的时间只用一种写法：
 * 今天和昨天是钟点，这一周是星期，再早是日期。以前「2 分钟前」「18 天前」「2026/9/16」
 * 混在一列等宽字里，一眼扫下去全是噪音。
 * 行两行：标题和时间一行，第二行是最后一条消息的开头；只有一条网关报错的会话，第二行写成
 * 一行淡红的错因，不把「[网关错误] ERROR_…」原样摊出来。
 * 图片会话左边多一枚封面缩略图 —— 一排「画只猫」「画只狗」光靠文字认不出来。
 * 删除藏在 hover 里、两步确认：列表不该常驻一排红叉。
 */
import { useMemo, useState } from "react";
import { imageSrc, type Kind, type ThreadSummary } from "../../ipc/playground";
import { Icon, Spinner } from "../../ui/primitives";
import { PgIcon } from "./PgIcon";
import { useRun } from "./runs";
import { plainPreview, threadTitle } from "./target";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** 网关在流里报错时追加进正文的那一段的开头（见 nexus-gateway 的 `Serializer::error`）。 */
const GATEWAY_ERROR = "[网关错误]";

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

/** 行尾的时间：今天、昨天写钟点，这一周写星期，再早写日期（跨年带年份）。 */
function rowTime(ms: number, today: number, now: number): string {
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  if (ms >= today - DAY_MS) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  if (ms >= today - 6 * DAY_MS) return WEEKDAYS[d.getDay()] ?? "";
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}/${md}`;
}

/** 第二行：正文开头；只剩网关报错时给出错因，让行自己说「这次没成」。 */
function previewOf(preview: string | null | undefined): { text: string; error: string | null } {
  const p = preview ?? "";
  const at = p.indexOf(GATEWAY_ERROR);
  if (at < 0) return { text: p ? plainPreview(p) : "", error: null };
  const error = p.slice(at + GATEWAY_ERROR.length).trim();
  return { text: plainPreview(p.slice(0, at)), error: error || "请求失败" };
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
  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return (threads ?? []).filter((t) => !kw || threadTitle(t.title, t.kind).toLowerCase().includes(kw) || (t.preview ?? "").toLowerCase().includes(kw) || t.model.toLowerCase().includes(kw));
  }, [threads, q]);
  const sections = useMemo(() => {
    const now = Date.now();
    const today = startOfToday(now);
    const out: { key: string; label: string; items: { t: ThreadSummary; time: string }[] }[] = [];
    for (const t of shown) {
      const ms = Date.parse(t.updatedAt);
      const s = sectionOf(ms, today, now);
      let last = out[out.length - 1];
      if (!last || last.key !== s.key) {
        last = { ...s, items: [] };
        out.push(last);
      }
      last.items.push({ t, time: rowTime(ms, today, now) });
    }
    return out;
  }, [shown]);

  return (
    <aside className="pg-rail">
      {/* 标题行带上「新建」那枚键，搜索紧挨着列表 —— 它是列表的筛子，该贴着被筛的东西。 */}
      <div className="pg-rail-head">
        <div className="pg-rail-cap">
          <span className="eyebrow" style={{ margin: 0 }}>
            {kind === "chat" ? "对话" : kind === "video" ? "视频" : "生图"}
          </span>
          {threads?.length ? <span className="pg-rail-n num">{threads.length}</span> : null}
          <span className="grow" />
          <button
            type="button"
            className={`pg-new${selectedId == null ? " is-on" : ""}`}
            onClick={onNew}
            title={kind === "chat" ? "新对话" : kind === "video" ? "新视频" : "新生图"}
            aria-label={kind === "chat" ? "新对话" : kind === "video" ? "新视频" : "新生图"}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        <label className="pg-search">
          <Icon name="search" size={13} className="pg-search-ico" />
          <input
            value={q}
            placeholder={kind === "chat" ? "搜索对话" : kind === "video" ? "搜索视频" : "搜索生图"}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
          />
          {q ? (
            <button type="button" className="pg-search-x" aria-label="清空" onClick={() => setQ("")}>
              <Icon name="close" size={11} />
            </button>
          ) : null}
        </label>
      </div>

      <div className="pg-rail-list" role="listbox" aria-label={kind === "chat" ? "对话列表" : kind === "video" ? "视频列表" : "生图列表"}>
        {threads == null ? (
          <>
            <div className="skeleton pg-row-skeleton" />
            <div className="skeleton pg-row-skeleton" />
            <div className="skeleton pg-row-skeleton" />
          </>
        ) : shown.length === 0 ? (
          <p className="pg-rail-empty">
            {q
              ? "没有匹配的会话"
              : kind === "chat"
                ? "还没有对话，右边说一句就开始了。"
                : kind === "video"
                  ? "还没有生成过视频，右边输入提示词生成。"
                  : "还没有出过图，右边描述一下画面。"}
          </p>
        ) : (
          sections.map((s) => (
            <div key={s.key} className="pg-rail-sect" role="group" aria-label={s.label}>
              <div className="pg-rail-sect-head" aria-hidden>
                {s.label}
              </div>
              {s.items.map(({ t, time }) => (
                <Row key={t.id} t={t} time={time} on={t.id === selectedId} onSelect={() => onSelect(t.id)} onDelete={() => onDelete(t.id)} />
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
  time,
  on,
  onSelect,
  onDelete,
}: {
  t: ThreadSummary;
  time: string;
  on: boolean;
  onSelect: () => void;
  onDelete: () => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = useRun(t.id);
  const title = threadTitle(t.title, t.kind);
  const live = Boolean(run && !run.done);
  const preview = t.kind === "chat" ? previewOf(t.preview) : null;
  const failed = !live && Boolean(preview && !preview.text && preview.error);
  const sub = live
    ? t.kind === "chat"
      ? "生成中…"
      : t.kind === "video"
        ? "生成视频中…"
        : "出图中…"
    : preview
      ? preview.text || preview.error || `${t.messageCount} 条消息`
      : t.model;

  return (
    <div className={`pg-row${on ? " is-on" : ""}`} role="option" aria-selected={on}>
      <button type="button" className="pg-row-main" onClick={onSelect} title={title} aria-label={title}>
        {t.kind === "image" ? (
          <span className="pg-row-cover">{t.coverImageId ? <img src={imageSrc(t.coverImageId)} alt="" loading="lazy" decoding="async" /> : <PgIcon name="image" size={14} />}</span>
        ) : t.kind === "video" ? (
          <span className="pg-row-cover">{t.coverImageId ? <video src={imageSrc(t.coverImageId)} muted playsInline preload="metadata" /> : <PgIcon name="play" size={14} />}</span>
        ) : null}
        <span className="pg-row-text">
          <span className="pg-row-line">
            <span className="pg-row-title truncate">{title}</span>
            <span className="pg-row-time">{time}</span>
          </span>
          <span className={`pg-row-sub truncate${live ? " is-live" : failed ? " is-err" : ""}`}>{sub}</span>
        </span>
      </button>
      {armed ? (
        <span className="pg-row-confirm">
          <button type="button" className="btn btn-sm btn-quiet" disabled={busy} onClick={() => setArmed(false)}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger is-armed"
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
        <button type="button" className="ibtn pg-row-del" aria-label="删除这个会话" onClick={() => setArmed(true)}>
          <Icon name="trash" size={13} />
        </button>
      )}
    </div>
  );
}
