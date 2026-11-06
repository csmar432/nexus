/**
 * 体验：本机直接用起来的工作台与生成过的作品。
 *
 * 顶上一条页签：对话 / 绘图 / 视频 | 作品库（地址里的 id 不变：chat / image / video / assets）。
 * 选中那一格是一枚浮起来的钛白键帽，其余只有字，不垫灰槽。整条也是窗口的拖拽带。
 */
import { Fragment, useEffect, useState } from "react";
import { useRelay } from "../relay/useRelay";
import { go, type PlaygroundView, type Route } from "../shell/nav";
import { T } from "../ui/terms";
import { AssetsView } from "./playground/AssetsView";
import { hasHandoff } from "./playground/handoff";
import { PgIcon } from "./playground/PgIcon";
import { rememberSelected, Workbench } from "./playground/Workbench";
import "./playground/playground.css";

const VIEW_KEY = "playground.view";

/** 前三个是「做东西」，作品库是「看做过的」，中间一道发丝线隔开。用词见 ui/terms。 */
const TABS: { id: PlaygroundView; label: string; icon: string }[] = [
  { id: "chat", label: T.chat, icon: "chat" },
  { id: "image", label: T.image, icon: "image" },
  { id: "video", label: T.video, icon: "video" },
  { id: "assets", label: T.works, icon: "gallery" },
];

function isView(v: unknown): v is PlaygroundView {
  return v === "chat" || v === "image" || v === "video" || v === "assets";
}

/** 地址没说去哪个子项时：模型页刚交过来一段试用就去对话，否则回到上次停留的地方。 */
function readView(): PlaygroundView {
  if (hasHandoff()) return "chat";
  const v = localStorage.getItem(VIEW_KEY);
  return isView(v) ? v : "chat";
}

export function PlaygroundPage({ route, onGo }: { route: Route; onGo: (r: Route) => void }) {
  const relay = useRelay({ catalogs: true });

  const [view, setView] = useState<PlaygroundView>(() => (isView(route.view) ? route.view : readView()));

  useEffect(() => {
    if (isView(route.view)) {
      setView(route.view);
      localStorage.setItem(VIEW_KEY, route.view);
    }
  }, [route.view]);

  function switchView(nextView: PlaygroundView) {
    setView(nextView);
    localStorage.setItem(VIEW_KEY, nextView);
    onGo(go("playground", { view: nextView }));
  }

  const hint = route.view === view && route.model ? { model: route.model } : undefined;

  return (
    <div className="playground-shell-wrap">
      <header className="playground-subnav-bar" data-tauri-drag-region>
        <div className="ti-tabs" data-tauri-drag-region="none" role="tablist" aria-label={T.playground}>
          {TABS.map((t) => (
            <Fragment key={t.id}>
              {t.id === "assets" ? <span className="ti-tabs-sep" aria-hidden /> : null}
              <button
                type="button"
                role="tab"
                aria-selected={view === t.id}
                tabIndex={view === t.id ? 0 : -1}
                className={`ti-tab${view === t.id ? " is-active" : ""}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => switchView(t.id)}
              >
                <PgIcon name={t.icon} size={15} />
                <span>{t.label}</span>
              </button>
            </Fragment>
          ))}
        </div>
      </header>

      <div className="playground-content-area">
        {view === "assets" ? (
          <AssetsView
            onOpenThread={(threadId, kind) => {
              const v = kind === "video" ? "video" : "image";
              rememberSelected(v, threadId);
              switchView(v);
            }}
            onGoImages={() => switchView("image")}
          />
        ) : (
          <Workbench key={view} kind={view} relay={relay} hint={hint} onGo={onGo} />
        )}
      </div>
    </div>
  );
}
