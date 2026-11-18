import "./flag";
import React, { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { App } from "../src/App";
import { Mark } from "../src/ui/Mark";
import { initTheme } from "../src/ui/theme";
import { startEventStream, stopEventStream } from "./web-event";
import "../src/styles.css";
import "../src/framework.css";
import "../src/components.css";

// 浏览器标签页没有 macOS 窗口红绿灯，固定按无红绿灯紧凑顶栏渲染。
document.documentElement.dataset.platform = "linux";

try {
  initTheme();
} catch (e) {
  console.error("initTheme error:", e);
}

type AuthState = "checking" | "unauthenticated" | "authenticated";

function AdminRoot() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const [version, setVersion] = useState<string>("");
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch("./api/auth/session", { credentials: "same-origin" });
      if (!res.ok) {
        setAuth("unauthenticated");
        return;
      }
      const data = (await res.json()) as { authenticated?: boolean; version?: string };
      if (data.version) setVersion(data.version);
      if (data.authenticated) {
        startEventStream();
        setAuth("authenticated");
      } else {
        stopEventStream();
        setAuth("unauthenticated");
      }
    } catch {
      setError("无法连接 Nexus 管理服务，请检查服务是否正在运行。");
      setAuth("unauthenticated");
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    const onUnauth = () => {
      stopEventStream();
      setAuth("unauthenticated");
    };
    const onLogout = () => {
      stopEventStream();
      void fetch("./api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Nexus-Admin": "1" },
      }).finally(() => {
        setToken("");
        setAuth("unauthenticated");
      });
    };
    window.addEventListener("nexus:admin-unauthorized", onUnauth);
    window.addEventListener("nexus:admin-logout", onLogout);
    return () => {
      window.removeEventListener("nexus:admin-unauthorized", onUnauth);
      window.removeEventListener("nexus:admin-logout", onLogout);
    };
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("./api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Nexus-Admin": "1",
        },
        body: JSON.stringify({ token: trimmed }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !body.ok) {
        setError(body.message || "管理口令不正确，请重试。");
        return;
      }
      setToken("");
      startEventStream();
      setAuth("authenticated");
    } catch {
      setError("网络请求失败，请检查管理端口连接。");
    } finally {
      setSubmitting(false);
    }
  }

  if (auth === "checking") {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "100vh",
          background: "var(--bg-canvas, #0d0f12)",
          color: "var(--fg-muted, #8b949e)",
          fontSize: 13,
        }}
      >
        正在连接 Nexus 管理控制台…
      </div>
    );
  }

  if (auth === "unauthenticated") {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "100vh",
          padding: 24,
          background: "var(--bg-canvas, #0d0f12)",
          color: "var(--fg, #e6edf3)",
        }}
      >
        <form
          onSubmit={(e) => void onSubmit(e)}
          style={{
            width: "100%",
            maxWidth: 400,
            padding: "28px 26px",
            borderRadius: 14,
            background: "var(--bg-surface, #161b22)",
            border: "1px solid var(--border, rgba(255,255,255,0.09))",
            boxShadow: "0 16px 40px rgba(0, 0, 0, 0.28)",
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Mark size={28} />
            <div>
              <div style={{ fontSize: 16, fontWeight: 600, lineHeight: 1.25 }}>Nexus 管理控制台</div>
              <div style={{ fontSize: 12, color: "var(--fg-muted, #8b949e)", marginTop: 2 }}>
                服务端守护模式{version ? ` · v${version}` : ""}
              </div>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: "var(--fg-muted, #8b949e)" }}>
            请输入服务端管理口令（Admin Token）。忘记口令可在服务器上运行{" "}
            <code className="mono">nexusd admin-token</code> 查看或重置。
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <input
              className="input mono"
              type="password"
              autoFocus
              autoComplete="current-password"
              placeholder="nxa-..."
              value={token}
              disabled={submitting}
              onChange={(e) => {
                setToken(e.target.value);
                setError(null);
              }}
              style={{ width: "100%", height: 36 }}
            />
            {error ? (
              <div style={{ fontSize: 12, color: "var(--danger, #ff6b6b)" }}>{error}</div>
            ) : null}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || !token.trim()}
            style={{ width: "100%", height: 36, justifyContent: "center" }}
          >
            {submitting ? "验证中…" : "进入控制台"}
          </button>
        </form>
      </div>
    );
  }

  return <App />;
}

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <AdminRoot />
  </React.StrictMode>,
);
