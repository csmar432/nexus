/**
 * CRSR 页 —— 给本机 Cursor 打独立鉴权补丁。
 *
 * 装补丁是一次性的机制；用哪个号在账号抽屉里点「用作 CRSR 通道」，不必重装。
 * 装 / 卸 / 还原都会退出 Cursor，所以动手前先确认；进度框和结束提示与 Sand 那一档共用一套。
 */
import { useCallback, useEffect, useState } from "react";
import { crsr, onCrsrProgress } from "../ipc/api";
import type { CrsrBackup, CrsrOutcome, CrsrProgress, CrsrStatus } from "../ipc/types";
import { go, type Route } from "../shell/nav";
import { Banner, Empty, ErrorNote, Icon, Modal, Spinner, Switch } from "../ui/primitives";
import { confirm } from "../ui/confirm";
import { toast } from "../ui/toast";
import { timeAgo, timeUntil } from "../ui/format";
import {
  isGrokBuildRewrittenAgentsVersion,
  localPatchWarning,
  PATCH_OP_VERB,
  PatchProgressModal,
  patchRunTitle,
  patchToastTitle,
  type PatchOp,
  type PatchRun,
} from "./SandPage";

export const STEP_LABEL: Record<CrsrProgress["step"], string> = {
  preflight: "预检版本与锚点",
  backup: "备份改动前的文件",
  quit_cursor: "退出 Cursor",
  write: "写入补丁",
  verify: "校验完整性",
  launch: "启动 Cursor",
  done: "完成",
};

/** 成功后留在进度框里的那句结论。`needsAccount`：补丁装好了、还没选号。 */
export function crsrOutcomeText(o: CrsrOutcome, needsAccount: boolean): string {
  if (!o.wrote) {
    return `已经是目标状态，Cursor 没有被改动。${o.cursorRelaunched ? "已重启 Cursor。" : ""}`;
  }
  const next =
    o.operation === "install" && needsAccount
      ? "到账号里点「用作 CRSR 通道」，下一发就走那个号，不必重装。"
      : o.cursorRelaunched
        ? "已重启 Cursor，让它重新加载补丁。"
        : "下次启动 Cursor 才会用上这份补丁。";
  return `写了 ${o.filesWritten} 个文件。${next}`;
}

/**
 * `embedded`：作为「计费补丁」页的一档渲染时，标题降一级——页头由外层给。
 */
export function CrsrPage({ onGo, embedded = false }: { onGo: (r: Route) => void; embedded?: boolean }) {
  const [status, setStatus] = useState<CrsrStatus | null>(null);
  const [backups, setBackups] = useState<CrsrBackup[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<CrsrProgress[]>([]);
  const [task, setTask] = useState<PatchRun | null>(null);
  const [showBackups, setShowBackups] = useState(false);
  const [relaunch, setRelaunch] = useState(true);

  const reload = useCallback(async () => {
    setError(null);
    const results = await Promise.allSettled([
      crsr.status().then(setStatus),
      crsr.backups().then(setBackups),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        setError(result.reason);
        break;
      }
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const off = onCrsrProgress((p) => setProgress((prev) => [...prev, p]));
    return () => {
      void off.then((f) => f());
    };
  }, []);

  /** 跑一次装 / 卸 / 还原。进度框开着直到用户关；结论留在框里，结束时再补一条 toast。 */
  async function run(op: PatchOp, action: () => Promise<CrsrOutcome>) {
    setBusy(true);
    setError(null);
    setProgress([]);
    setTask({ op, phase: "running" });
    try {
      const o = await action();
      setStatus(o.status);
      const pending = o.status.complete && !o.status.credential;
      setTask({ op, phase: "ok", summary: crsrOutcomeText(o, pending) });
      toast.ok(patchToastTitle("CRSR 补丁", op, o.wrote));
      crsr.backups().then(setBackups, setError);
    } catch (e) {
      setTask({ op, phase: "failed", error: e });
      toast.error(`CRSR 补丁${PATCH_OP_VERB[op]}失败`, { detail: e });
    } finally {
      setBusy(false);
    }
  }

  /** 会退出 Cursor 的动作先确认一次（危险操作：焦点默认落在「取消」）。 */
  async function guarded(op: PatchOp, action: () => Promise<CrsrOutcome>) {
    const ok = await confirm(localPatchWarning(relaunch), {
      title: `${PATCH_OP_VERB[op]} CRSR 补丁？`,
      okLabel: PATCH_OP_VERB[op],
      danger: true,
    });
    if (ok) await run(op, action);
  }

  async function restoreBackup(b: CrsrBackup) {
    const ok = await confirm(`把「${b.operation}」之前的原始文件写回。${localPatchWarning(relaunch)}`, {
      title: "还原原始文件？",
      okLabel: relaunch ? "还原并重启" : "还原",
      danger: true,
    });
    if (!ok) return;
    setShowBackups(false);
    await run("restore", () => crsr.restoreBackup(b.id, relaunch));
  }

  async function removeBackup(b: CrsrBackup) {
    const ok = await confirm("删掉后就不能再用它还原。", {
      title: "删除这份备份？",
      okLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await crsr.removeBackup(b.id);
      toast.ok("已删除备份");
    } catch (e) {
      toast.error("删除备份失败", { detail: e });
    }
    crsr.backups().then(setBackups, setError);
  }

  const canInstall = !!status && status.versionSupported && !status.sandConflict && !busy;
  const canUninstall = !!status && status.installed && !busy;
  const needsAccount = !!status?.complete && !status.credential;

  return (
    <div>
      <div className={embedded ? "section-head" : "page-head"} style={embedded ? { marginTop: 0 } : undefined}>
        {embedded ? <h2>CRSR 通道</h2> : <h1>CRSR 通道</h1>}
        <div className="row" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
          {backups.length > 0 ? (
            <button type="button" className="btn btn-sm" onClick={() => setShowBackups(true)}>
              <Icon name="archive" size={13} />
              备份 {backups.length}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm btn-icon btn-soft"
            onClick={() => void reload()}
            disabled={busy}
            aria-label="刷新"
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>
      </div>

      <ErrorNote error={error} onRetry={() => void reload()} />

      {!status ? (
        <div className="skeleton" style={{ height: 96 }} />
      ) : (
        <>
          <StatusCard status={status} />

          {!status.versionSupported ? (
            <div style={{ marginTop: 12 }}>
              <Banner
                tone="warn"
                title={`当前 ${isGrokBuildRewrittenAgentsVersion(status.cursorVersion) ? "Grok Build" : "Cursor"} ${status.cursorVersion ?? "未知"}，补丁只适配 ${status.supportedVersion}。`}
                hint={
                  isGrokBuildRewrittenAgentsVersion(status.cursorVersion)
                    ? "3.32 起官方重写了独立 Agents Window，补丁锚点需重新核验，当前应用不会被改动；如需零补丁走本机网关，可直接使用网关的直连接管（--test-backend-url）。"
                    : "等待适配即可，Cursor 不会被改动。版本与 Sand 通道绑在同一份 Cursor 发行上。"
                }
              />
            </div>
          ) : null}

          {status.sandConflict ? (
            <div style={{ marginTop: 12 }}>
              <Banner
                tone="bad"
                title={status.sandConflict}
                hint="两条补丁改的是同一段 applyAuthorization，不能同时装。"
                action={
                  <button type="button" className="btn btn-sm" onClick={() => onGo(go("panel", { mode: "sand" }))}>
                    去 Sand 那一档
                  </button>
                }
              />
            </div>
          ) : null}

          {needsAccount ? (
            <div style={{ marginTop: 12 }}>
              <Banner
                tone="warn"
                title="补丁已装，还没选号。"
                hint="到账号抽屉凭证页，对一份有 crsr_ API Key 的号点「用作 CRSR 通道」。不必重装。"
              />
            </div>
          ) : null}

          <CurrentAccount status={status} onGoAccounts={() => onGo(go("accounts"))} />

          <div className="cx-acts">
            <label className="cx-inline-set">
              <Switch checked={relaunch} disabled={busy} onChange={setRelaunch} label="写完重启 Cursor" />
              写完重启 Cursor
            </label>
            {canUninstall ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void guarded("uninstall", () => crsr.uninstall(relaunch))}
              >
                卸载
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canInstall}
              title={
                !status.versionSupported
                  ? "版本未适配"
                  : status.sandConflict
                    ? "先卸载 Sand"
                    : status.complete
                      ? "已是目标状态，点一下会重启 Cursor"
                      : "会退出 Cursor，改动前自动备份"
              }
              onClick={() =>
                void guarded(status.complete ? "reinstall" : "install", () => crsr.install(relaunch))
              }
            >
              {busy ? <Spinner /> : <Icon name="crsr" size={14} />}
              {status.complete ? "重新安装" : "安装"}
            </button>
          </div>
        </>
      )}

      {task ? (
        <PatchProgressModal
          title={patchRunTitle(task.op, task.phase)}
          subtitle="会退出 Cursor；未保存的工作请先保存。"
          steps={progress}
          phase={task.phase}
          error={task.error}
          summary={task.summary}
          onClose={() => {
            setTask(null);
            setProgress([]);
          }}
        />
      ) : null}

      {showBackups ? (
        <Modal title="CRSR 备份" subtitle="改动前的原始文件，可整份写回。" onClose={() => setShowBackups(false)}>
          {backups.length === 0 ? (
            <Empty title="还没有备份" />
          ) : (
            <div className="cx-bk">
              {backups
                .slice()
                .reverse()
                .map((b) => (
                  <div key={b.id} className="cx-bk-row">
                    <div className="cx-bk-main">
                      <div className="cx-bk-title mono">{b.id}</div>
                      <div className="cx-bk-meta">
                        {b.operation} · Cursor {b.cursorVersion} · {b.files} 个文件 · {timeAgo(b.createdAt)} · {b.state}
                      </div>
                    </div>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void restoreBackup(b)}>
                      还原
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet btn-danger"
                      disabled={busy}
                      onClick={() => void removeBackup(b)}
                    >
                      删除
                    </button>
                  </div>
                ))}
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}

function StatusCard({ status }: { status: CrsrStatus }) {
  const state = !status.versionSupported
    ? "未适配"
    : status.complete
      ? "已安装"
      : status.installed
        ? "不完整"
        : "未安装";
  const dot = status.complete ? "is-ok" : status.installed ? "is-warn" : "is-off";
  const pct = status.expectedHits ? Math.min(100, (status.hits / status.expectedHits) * 100) : 0;
  return (
    <div className={`sandcard${status.complete ? " is-live" : ""}`}>
      <div className="sandcard-head">
        <span className={`sand-dot ${dot}`} />
        <strong className="sandcard-state">{state}</strong>
        <span className="grow" />
        {/* 已打上补丁的锚点 / 应打的锚点。和 Sand 那一档同一种写法：「n / m 处匹配」。 */}
        <span className="sandcard-n">
          <b>{status.hits}</b>
          <span className="faint"> / {status.expectedHits}</span> 处匹配
        </span>
      </div>
      <div className="sand-bar">
        <i className="is-have" style={{ width: `${pct}%` }} />
      </div>
      <div className="sandcard-meta">
        <span className="mono">Cursor {status.cursorVersion ?? "未知"}</span>
        <span>{status.versionSupported ? "已适配" : `补丁适配 ${status.supportedVersion}`}</span>
        {status.patchedFiles.length > 0 ? <span>已改 {status.patchedFiles.length} 个文件</span> : null}
        {status.anchors > 0 && !status.complete ? <span>找到 {status.anchors} 个锚点</span> : null}
      </div>
      <p className="cx-blurb">只换 Bearer，不改 client-type、不改路由。额度走普通 ide / cli 桶，不是 Bot。</p>
    </div>
  );
}

function CurrentAccount({ status, onGoAccounts }: { status: CrsrStatus; onGoAccounts: () => void }) {
  const cred = status.credential;
  return (
    <div className="cx-kv-row" style={{ marginTop: 8 }}>
      <span className="cx-kv-k">当前号</span>
      <span className={`cx-kv-v${cred ? "" : " is-off"}`}>
        {cred ? (
          <>
            <span className="mono">{cred.accountEmail ?? "未知"}</span>
            {cred.expired ? " · 下一发自动续" : ` · ${timeUntil(cred.expiresAtMs)}续`}
          </>
        ) : (
          "还没选号，到账号里选用"
        )}
      </span>
      <button type="button" className="btn btn-sm btn-quiet" onClick={onGoAccounts}>
        去账号
      </button>
    </div>
  );
}
