/**
 * 体验（多模态工作台与生成资产）。
 *
 * 顶上一条页签：聊天 / 绘图 / 视频 | 资产。选中那一格是一枚浮起来的钛白键帽，其余只有字，
 * 不垫灰槽。整条也是窗口的拖拽带。
 */
import { Fragment, useEffect, useState } from "react";
import { useRelay } from "../relay/useRelay";
import { go, type PlaygroundView, type Route } from "../shell/nav";
import { AssetsView } from "./playground/AssetsView";
import { PgIcon } from "./playground/PgIcon";
import { rememberSelected, Workbench } from "./playground/Workbench";
import "./playground/playground.css";

const VIEW_KEY = "playground.view";

/** 前三个是「做东西」，资产是「看做过的」，中间一道发丝线隔开。 */
const TABS: { id: PlaygroundView; label: string; icon: string }[] = [
  { id: "chat", label: "聊天", icon: "chat" },
  { id: "image", label: "绘图", icon: "image" },
  { id: "video", label: "视频", icon: "video" },
  { id: "assets", label: "资产", icon: "gallery" },
];

function isView(v: unknown): v is PlaygroundView {
  return v === "chat" || v === "image" || v === "video" || v === "assets";
}

function readView(): PlaygroundView {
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
        <div className="ti-tabs" data-tauri-drag-region="none" role="tablist" aria-label="体验">
          {TABS.map((t) => (
            <Fragment key={t.id}>
              {t.id === "assets" ? <span className="ti-tabs-sep" aria-hidden /> : null}
              <button
                type="button"
                role="tab"
                aria-selected={view === t.id}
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
