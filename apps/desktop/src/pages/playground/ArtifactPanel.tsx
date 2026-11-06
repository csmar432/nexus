/**
 * 右侧的 artifact 预览区：对话里的卡片点开之后，效果与原始代码都在这里看。
 *
 * 它不是弹层，是对话旁边并排的一根柱子 —— 对话留在原地，点另一张卡片这里就换一块；
 * 读完代码关掉，眼睛还落在刚才那条消息上。头部两行：第一行回答「这是哪一块」
 * （图标 + 标题 + 第几块 / 共几块），第二行是视角开关（预览 / 代码）与复制。
 *
 * 宽度由工作台算好给进来（见 layout.ts：默认 clamp(380px, 38vw, 680px)，至少 380；
 * 对话至少留 320，不够分时先压对话）。左边缘的拖柄任何宽度下都在 —— 940 的最小窗里也能拖。
 * 拖的途中直接改这根柱子的宽度、不过 React，松手才交给工作台记下来：每挪一个像素都把整条
 * 消息流重渲染一遍，长会话里拖起来是卡的。双击拖柄恢复默认宽度。
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { shortcutText } from "../../ui/kbd";
import { CopyButton, Icon, Spinner, useEscapeToClose } from "../../ui/primitives";
import { artifactKindLabel, CodeBody, usePreviewUrl } from "./Markdown";
import { PgIcon } from "./PgIcon";
import { ART_MIN } from "./layout";
import { fmtBytes } from "./target";
import type { Artifact } from "./artifacts";

/** 方向键一下挪多少。 */
const KEY_STEP = 24;

export function ArtifactPanel({
  artifact,
  index,
  total,
  width,
  range,
  onJump,
  onClose,
  onResize,
  onResetWidth,
}: {
  artifact: Artifact;
  /** 在整条会话的 artifact 里排第几（0 起）。 */
  index: number;
  total: number;
  /** 这一刻该画多宽（px）。 */
  width: number;
  /** 拖动的上下限：对话要留够 320，窗口窄时上限会压低（940 的最小窗里是 [380, 404]）。 */
  range: { min: number; max: number };
  onJump: (delta: -1 | 1) => void;
  onClose: () => void;
  /** 拖完 / 用方向键调完的宽度，交给工作台记下来。 */
  onResize: (width: number) => void;
  /** 双击拖柄：回到默认宽度。 */
  onResetWidth: () => void;
}) {
  useEscapeToClose(onClose);

  const self = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [tab, setTab] = useState<"preview" | "code">(artifact.open ? "code" : "preview");
  /** 用户亲手切过 tab 之后，流式收尾那一刻不再替他切 —— 他正在看的就是他要的。 */
  const touched = useRef(false);
  const refKey = `${artifact.ref.messageId}:${artifact.ref.codeIndex}`;

  // 换了一块：回到默认视角（写完的看效果，没写完的看代码）。
  // 只在「换了一块」这个时刻重置；open 的后续翻转交给下面那个 effect。
  useEffect(() => {
    touched.current = false;
    setTab(artifact.open ? "code" : "preview");
  }, [refKey]);

  // 流式写完的那一刻正是「能看了」的时刻：没碰过 tab 的话，从代码切到预览。
  useEffect(() => {
    if (!artifact.open && !touched.current) setTab("preview");
  }, [artifact.open]);

  const url = usePreviewUrl(artifact.kind, artifact.body, tab === "preview" && !artifact.open);

  // 看代码 + 还在生成：跟着写往下滚，像看日志一样。
  const codeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = codeRef.current;
    if (el && artifact.open) el.scrollTop = el.scrollHeight;
  }, [artifact.body, artifact.open, tab]);

  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    const el = self.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    const { min, max } = range;
    let next = startW;
    // 拖的途中：光标钉成 col-resize（指针可能滑出拖柄、滑进侧栏），预览的 iframe 不吃指针
    // （不然指针一进 iframe，事件就送进了另一个文档，拖到一半卡住）。
    const root = el.closest(".pg");
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = "col-resize";
    root?.classList.add("is-art-resizing");
    handle.setPointerCapture(e.pointerId);
    setDragging(true);
    const onMove = (ev: PointerEvent) => {
      // 拖柄在左边缘：往左是变宽。
      next = Math.round(Math.min(max, Math.max(min, startW + (startX - ev.clientX))));
      el.style.width = `${next}px`;
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = prevCursor;
      root?.classList.remove("is-art-resizing");
      setDragging(false);
      if (Math.round(next) !== Math.round(startW)) onResize(next);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }

  function onGripKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowLeft" ? KEY_STEP : e.key === "ArrowRight" ? -KEY_STEP : 0;
    if (step) {
      e.preventDefault();
      onResize(Math.min(range.max, Math.max(range.min, width + step)));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      onResize(e.key === "Home" ? range.max : range.min);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onResetWidth();
    }
  }

  return (
    <aside
      ref={self}
      className={`pg-art${width < ART_MIN ? " is-narrow" : ""}${dragging ? " is-dragging" : ""}`}
      style={{ width }}
      aria-label={`预览 ${artifact.title}`}
    >
      {/* 拖柄一直在：上下限挤成一个数（窗口窄到对话只剩 320）时拖不动，但这条边还是那条边。 */}
      <div
        className="pg-art-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="预览栏宽度"
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        title="拖动调整宽度 · 双击恢复"
        onPointerDown={startDrag}
        onDoubleClick={onResetWidth}
        onKeyDown={onGripKey}
      >
        <i aria-hidden />
      </div>
      <header className="pg-art-head">
        <div className="pg-art-top">
          <span className={`pg-art-ico is-${artifact.kind}`} aria-hidden>
            <PgIcon name={artifact.kind === "svg" ? "image" : "window"} size={15} />
          </span>
          <div className="pg-art-names">
            <div className="pg-art-title truncate" title={artifact.title}>
              {artifact.title}
            </div>
            <div className="pg-art-meta num">
              {/* 标题就是类别名（没挖到 <title>）时不再重复它。 */}
              <span className="truncate">
                {[
                  artifact.title !== artifactKindLabel(artifact.kind) ? artifactKindLabel(artifact.kind) : "",
                  `${artifact.lines} 行`,
                  fmtBytes(artifact.bytes),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {artifact.open ? (
                <>
                  {" · "}
                  <em className="pg-art-live">生成中</em>
                </>
              ) : null}
            </div>
          </div>
          {total > 1 ? (
            <span className="pg-art-nav">
              <button
                type="button"
                className="pg-act"
                disabled={index <= 0}
                onClick={() => onJump(-1)}
                aria-label="上一个 artifact"
                data-tip="上一个"
              >
                <PgIcon name="prev" size={13} />
              </button>
              <span className="pg-art-n num">
                {index + 1} / {total}
              </span>
              <button
                type="button"
                className="pg-act"
                disabled={index >= total - 1}
                onClick={() => onJump(1)}
                aria-label="下一个 artifact"
                data-tip="下一个"
              >
                <PgIcon name="next" size={13} />
              </button>
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-icon btn-quiet tip-end"
            onClick={onClose}
            aria-label="关闭预览区"
            data-tip={`关闭 · ${shortcutText(["esc"])}`}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="pg-art-bar">
          <div className="pg-art-tabs" role="tablist" aria-label="预览或代码">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "preview"}
              className="pg-art-tab"
              title="在隔离沙箱里渲染：脚本跑得起来，但够不着这个应用"
              onClick={() => {
                touched.current = true;
                setTab("preview");
              }}
            >
              预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "code"}
              className="pg-art-tab"
              onClick={() => {
                touched.current = true;
                setTab("code");
              }}
            >
              代码
            </button>
          </div>
          <span className="grow" />
          <CopyButton icon value={artifact.body} label="复制代码" />
        </div>
      </header>

      <div className="pg-art-body">
        {tab === "preview" ? (
          artifact.open ? (
            <div className="pg-art-waiting">
              <Spinner />
              <p>生成完成后可预览</p>
            </div>
          ) : url ? (
            <iframe
              title={`预览 ${artifact.title}`}
              src={url}
              // 与内嵌预览同一条纪律：给脚本，不给 same-origin。
              sandbox="allow-scripts"
              className="pg-art-frame"
            />
          ) : null
        ) : (
          <div className="pg-art-code" ref={codeRef}>
            <CodeBody lang={artifact.lang} body={artifact.body} />
            {artifact.open ? <span className="pg-caret pg-art-caret">▍</span> : null}
          </div>
        )}
      </div>
    </aside>
  );
}
