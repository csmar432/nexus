import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { PLATFORM } from "./ui/platform";
import { initTheme } from "./ui/theme";
import "./styles.css";
import "./framework.css";
import "./components.css";

// 全局异常兜底：避免任何首屏 Promise、模块执行或网络异常导致静默白屏
function renderFatalScreen(title: string, error: unknown) {
  const root = document.getElementById("root");
  if (!root) return;
  if (root.children.length > 0 && !root.querySelector(".fatal-error-card")) {
    return;
  }
  root.innerHTML = `
    <div class="fatal-error-card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;background:var(--color-paper,#090a0c);color:var(--color-ink,#f0f3f5);font-family:var(--font-sans,-apple-system,BlinkMacSystemFont,sans-serif);padding:32px;text-align:center;">
      <div style="max-width:500px;width:100%;background:var(--color-surface,#111316);border:1px solid var(--pop-line,rgba(255,255,255,0.11));border-radius:14px;padding:26px 24px;box-shadow:var(--lift-3,0 24px 64px rgba(0,0,0,0.45));">
        <h2 style="margin:0 0 6px 0;font-size:16px;font-weight:600;color:var(--color-ink,#f0f3f5);letter-spacing:-0.015em;">${title}</h2>
        <p style="margin:0 0 16px 0;font-size:12.5px;color:var(--color-muted,#8c979e);line-height:1.55;">应用界面初始化遇到异常，可以刷新重试或清空本地界面缓存。</p>
        <pre style="margin:0 0 18px 0;padding:12px;background:var(--code-bg,#0c1114);border:1px solid var(--color-line,rgba(255,255,255,0.07));border-radius:8px;color:var(--bad,#ef4444);font-family:var(--font-mono,monospace);font-size:11.5px;text-align:left;white-space:pre-wrap;word-break:break-all;max-height:160px;overflow-y:auto;">${String(error instanceof Error ? error.stack || error.message : error)}</pre>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button id="btn-reset" class="ti-key">清空缓存并刷新</button>
          <button id="btn-reload" class="ti-key is-ink">重试刷新</button>
        </div>
      </div>
    </div>
  `;
  document.getElementById("btn-reload")?.addEventListener("click", () => {
    window.location.reload();
  });
  document.getElementById("btn-reset")?.addEventListener("click", () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}
    window.location.href = window.location.origin + window.location.pathname;
  });
}

window.addEventListener("error", (event) => {
  console.error("Window Error:", event.error || event.message);
  const root = document.getElementById("root");
  if (!root || root.children.length === 0) {
    renderFatalScreen("界面加载失败", event.error || event.message);
  }
});
window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled Rejection:", event.reason);
  const root = document.getElementById("root");
  if (!root || root.children.length === 0) {
    renderFatalScreen("异步初始化异常", event.reason);
  }
});

// 外壳样式按系统分叉（红绿灯留白、顶部拖拽区）。挂在 <html> 上而不是用 JS 改样式：
// CSS 自己就能分支，首帧即生效，不会先画错再纠正。
document.documentElement.dataset.platform = PLATFORM;

// 动态全屏检测：全屏时移除 macOS 预留的红绿灯空白与拖拽区域，消除顶部大额头
const syncFullscreen = () => {
  const isFs = Boolean(
    document.fullscreenElement ||
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(display-mode: fullscreen)").matches) ||
      (typeof window !== "undefined" &&
        window.innerHeight > 0 &&
        window.innerHeight === window.screen.height)
  );
  if (isFs) {
    document.documentElement.dataset.fullscreen = "true";
  } else {
    delete document.documentElement.dataset.fullscreen;
  }
};

window.addEventListener("resize", syncFullscreen);
document.addEventListener("fullscreenchange", syncFullscreen);
syncFullscreen();

// 在 Tauri 容器中订阅窗口真实全屏事件
void (async () => {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const updateTauriFs = async () => {
      const fs = await win.isFullscreen();
      if (fs) {
        document.documentElement.dataset.fullscreen = "true";
      } else {
        delete document.documentElement.dataset.fullscreen;
      }
    };
    await updateTauriFs();
    await win.onResized(() => {
      void updateTauriFs();
    });
  } catch {
    // 纯网页环境忽略
  }
})();

// 主题同理：渲染之前就把 data-theme 写上，首帧就是用户选的那套颜色。
try {
  initTheme();
} catch (e) {
  console.error("initTheme error:", e);
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("RootErrorBoundary caught:", error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="empty" style={{ minHeight: "100vh", justifyContent: "center" }}>
          <div className="card" style={{ maxWidth: 500, width: "100%", textAlign: "left" }}>
            <h2 style={{ marginBottom: 6 }}>界面渲染遇到错误</h2>
            <p className="muted small" style={{ margin: "0 0 12px" }}>
              可以点击刷新恢复当前会话，本地数据不受影响。
            </p>
            <pre className="codeblock-pre mono text-bad" style={{ maxHeight: 180, overflow: "auto", padding: 10, borderRadius: 8, background: "var(--code-bg)" }}>
              {String(this.state.error?.stack || this.state.error?.message)}
            </pre>
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 14 }}>
              <button type="button" className="ti-key is-ink" onClick={() => window.location.reload()}>
                重试刷新
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root，index.html 被改坏了");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
