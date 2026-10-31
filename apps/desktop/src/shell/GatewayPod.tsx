import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, gateway as gatewayApi } from "../ipc/api";
import type { GatewayStatus, UsageSummary } from "../ipc/types";
import { confirm } from "../ui/confirm";
import { compactNumber } from "../ui/traffic";
import { Icon, Modal, Opt, Spinner, Switch } from "../ui/primitives";
import { go, type Route } from "./nav";

export function GatewayPod({
  onGo,
}: {
  onGo: (r: Route) => void;
  onOpenActivity?: () => void;
}) {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await gatewayApi.status();
      setStatus(s);
      if (s.running) {
        const u = await gatewayApi.usage(1);
        setUsage(u);
      }
    } catch {}
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, [load]);

  const running = Boolean(status?.running);
  const port = status?.running ? status.running.addr.split(":").pop() : status?.settings.port ?? 8787;
  const todayTokens = usage?.today ? (usage.today.inputTokens + usage.today.outputTokens + usage.today.cacheReadTokens) : 0;

  async function handleToggle(next: boolean) {
    setBusy(true);
    try {
      if (next) {
        await gatewayApi.start();
      } else {
        await gatewayApi.stop();
      }
      await load();
    } catch {} finally {
      setBusy(false);
    }
  }

  return (
    <div className="gateway-pod-wrap">
      <div className={`gateway-stream-pod${running ? " is-running" : " is-stopped"}`}>
        {/* 上半层：网关状态，点击直达概览 */}
        <div
          className="gsp-top-tier"
          onClick={() => onGo(go("overview"))}
          role="button"
          tabIndex={0}
          title="点击直达系统概览与网关面板"
        >
          <div className="gsp-top-left">
            <div className="gsp-title-row">
              <span className={`pod-dot${running ? " is-live" : ""}`} />
              <span className="gsp-name">本地网关</span>
            </div>
            <div className="gsp-sub-row mono">
              {running ? `127.0.0.1:${port}` : `已停用 · :${port}`}
            </div>
          </div>
          <div
            className="gateway-pod-switch"
            onClick={(e) => e.stopPropagation()}
          >
            <Switch
              checked={running}
              disabled={busy}
              onChange={handleToggle}
              label={running ? "关闭本地网关" : "启动本地网关"}
            />
          </div>
        </div>

        {/* 1px 微分割线 */}
        <div className="gsp-divider" />

        {/* 下半层：实时请求流入口，直接直达概览 */}
        <div
          className="gsp-bottom-tier"
          onClick={() => onGo(go("overview"))}
          role="button"
          tabIndex={0}
          title="点击前往概览与最近请求记录"
        >
          <div className="gsp-bottom-left">
            <span className="gsp-stream-icon">⚡</span>
            <span className="gsp-stream-label">实时请求流</span>
            {running ? <span className="gsp-stream-pulse" /> : null}
          </div>
          <div className="gsp-bottom-right">
            <span className="gsp-metric-pill">
              今日 <span className="mono">{todayTokens > 0 ? compactNumber(todayTokens) : "0"}</span> tok
            </span>
            <span className="gsp-arrow">›</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function GatewayInspectorModal({
  status,
  onClose,
  onReload,
}: {
  status: GatewayStatus | null;
  usage?: UsageSummary | null;
  onClose: () => void;
  onReload: () => Promise<void>;
  onGo?: (r: Route) => void;
}) {
  const savedPort = status?.settings.port ?? 8787;
  const savedAutostart = status?.settings.autostart ?? false;
  const [portInput, setPortInput] = useState<string>(String(savedPort));
  const [autostart, setAutostart] = useState<boolean>(savedAutostart);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const running = Boolean(status?.running);
  const addr = status?.running ? status.running.addr : `127.0.0.1:${savedPort}`;
  const port = Number.parseInt(portInput.trim(), 10);
  const portValid = Number.isInteger(port) && port >= 1024 && port <= 65535;
  const portChanged = portValid && port !== savedPort;
  const dirty = portChanged || autostart !== savedAutostart;
  // 端口要重新绑定才算数：开着的网关改了端口，保存时顺手重启，用户不用再去找重启键。
  const restartOnSave = running && portChanged;

  async function revealKey(): Promise<string | null> {
    try {
      const k = key ?? (await gatewayApi.revealKey());
      setKey(k);
      return k;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  }

  async function copyKey() {
    const k = await revealKey();
    if (!k) return;
    await navigator.clipboard.writeText(k);
    setCopied(true);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1100);
  }

  async function rotateKey() {
    const ok = await confirm("已经配了旧口令的客户端会立刻 401，要重新填。", {
      title: "换一把口令？",
      okLabel: "换口令",
      danger: true,
    });
    if (!ok) return;
    try {
      setKey(await gatewayApi.rotateKey());
      await onReload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function save() {
    if (!portValid) {
      setError("端口要在 1024 到 65535 之间");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await gatewayApi.updateSettings({ port, autostart });
      if (restartOnSave) {
        await gatewayApi.stop();
        await gatewayApi.start();
      }
      await onReload();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      onClose={onClose}
      compact
      className="gw-modal"
      title="本地网关"
      subtitle={
        <span className="gw-modal-state">
          <span className={`pod-dot${running ? " is-live" : ""}`} />
          {running ? "运行中" : "已关闭"}
          <span className="mono">{addr}</span>
        </span>
      }
      footer={
        <>
          {error ? <span className="gw-modal-err">{error}</span> : null}
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? <Spinner /> : null}
            {restartOnSave ? "保存并重启" : "保存"}
          </button>
        </>
      }
    >
      <div className="opts is-flush">
        <Opt
          icon="globe"
          title="端口"
          desc={!portValid ? "1024 – 65535" : restartOnSave ? "保存后网关会重启一次" : "只监听本机 127.0.0.1"}
          tone={!portValid ? "bad" : undefined}
        >
          <input
            className="input num opt-num gw-modal-port"
            inputMode="numeric"
            aria-label="端口"
            aria-invalid={!portValid}
            value={portInput}
            onChange={(e) => {
              setPortInput(e.target.value.replace(/[^\d]/g, "").slice(0, 5));
              setError(null);
            }}
          />
        </Opt>
        <Opt icon="power" title="随应用启动" desc="打开 Nexus 时自动开启网关" tone={autostart ? "on" : undefined}>
          <Switch checked={autostart} label="随应用启动" onChange={setAutostart} />
        </Opt>
        <Opt
          icon="key"
          title="访问口令"
          desc={status?.apiKeySet ? "客户端的 API Key 填它" : "首次开启网关时生成"}
          body={key ? <code className="gw-modal-key mono selectable">{key}</code> : undefined}
        >
          <span className="opt-acts">
            <button
              type="button"
              className="btn btn-sm btn-icon btn-quiet"
              disabled={!status?.apiKeySet}
              onClick={() => (key ? setKey(null) : void revealKey())}
              data-tip={key ? "隐藏" : "显示"}
              aria-label={key ? "隐藏口令" : "显示口令"}
            >
              <Icon name={key ? "eyeOff" : "eye"} size={13} />
            </button>
            <button
              type="button"
              className={`btn btn-sm btn-icon btn-quiet${copied ? " is-done" : ""}`}
              disabled={!status?.apiKeySet}
              onClick={() => void copyKey()}
              data-tip={copied ? "已复制" : "复制"}
              aria-label="复制口令"
            >
              <Icon name={copied ? "check" : "copy"} size={13} />
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={!status?.apiKeySet}
              onClick={() => void rotateKey()}
            >
              更换
            </button>
          </span>
        </Opt>
      </div>
    </Modal>
  );
}
