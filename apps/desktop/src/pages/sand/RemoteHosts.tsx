/**
 * Sand 页的第二张卡：远程主机（remote SSH）。同一份补丁，对象在远端。
 *
 * 出网方式是主轴（见 `ROUTES`）：经本机代理 / 远程自己出网。前者要一条回到本机的隧道
 * （ssh 会话里的多路复用中继，不是 `ssh -R`）。ssh 认证不归我们管。
 * 一台主机一张卡：三盏灯（补丁 / 隧道 / 本机那头）加一句结论；「验一遍」从远程实地打一次，报出断在哪一跳。
 *
 * 早先还有一条「经本机网关」（端点改道 + 隧道接回网关透传口），随透传口一起拆掉了。远程盘上若还
 * 留着那时写的改道，卡片上会点名报出来并给「重新安装」——那个端点已经没人接了。
 */
import { useCallback, useEffect, useState } from "react";
import { onSandRemoteProgress, sandRemote } from "../../ipc/api";
import type {
  MarkerCounts,
  ProbeReport,
  RemoteHost,
  RemoteHostView,
  RemoteOutcome,
  RemoteOverview,
  RemoteRoute,
  RemoteStatus,
  SandProgress,
  TunnelStatus,
} from "../../ipc/types";
import { Banner, Empty, ErrorNote, Icon, Modal, Opt, Spinner } from "../../ui/primitives";
import { confirm } from "../../ui/confirm";
import { toast } from "../../ui/toast";
import { PATCH_OP_VERB, PatchProgressModal, patchRunTitle, type PatchOp, type PatchRun } from "../SandPage";

/** 新主机默认的远程端口；与 Rust `DEFAULT_REMOTE_PORT` 一致。 */
export const DEFAULT_REMOTE_PORT = 41777;

/** 两条出网路线。 */
export const ROUTES: Array<{ id: RemoteRoute; label: string; desc: string; icon: string }> = [
  {
    id: "proxy",
    label: "经本机代理",
    desc: "经隧道走本机的代理出网。远程照旧打官方端点，用远程当前登录的号。",
    icon: "globe",
  },
  {
    id: "direct",
    label: "远程自己出网",
    desc: "远程本来就能出网时用。不改端点、不起隧道。",
    icon: "external",
  },
];

export const ROUTE_LABEL: Record<RemoteRoute, string> = {
  proxy: "经本机代理",
  direct: "远程自己出网",
};

/**
 * Server profile 的期望值——与 Rust `RuleId::expected_for(LayoutProfile::Server)` 对齐。
 * 远程只有 7 个目标文件（少了 Electron/UI 侧那 4 个），所以 client-type 是 2 而不是 23，
 * 有三类干脆是 0（它们的锚点全在 workbench 里）。这些数字是拿原版远程 bundle 量出来的。
 */
export const SERVER_MARKER_NEED: Partial<Record<keyof MarkerCounts, number>> = {
  clientType: 2,
  managedSubagentSession: 1,
  managedLocalRoute: 1,
  localRuntimeLoad: 1,
  inferenceStream: 1,
  agentHostIdentity: 1,
  agentHostMoveExec: 1,
  managedTaskTool: 1,
  managedActionRoute: 1,
  subagentResumeMode: 1,
  subagentInteractionBubble: 1,
  contextWindow: 1,
};

/** 远程一共要匹配多少处、已匹配多少处。 */
export function serverTally(markers: MarkerCounts) {
  let need = 0;
  let have = 0;
  for (const [key, n] of Object.entries(SERVER_MARKER_NEED) as Array<[keyof MarkerCounts, number]>) {
    need += n;
    have += Math.min(markers[key], n);
  }
  return { need, have };
}

/** Rust `Result<RemoteStatus, String>` 的 JSON 形状。 */
export function unwrapStatus(
  r: RemoteHostView["status"],
): { ok: RemoteStatus; err?: undefined } | { ok?: undefined; err: string } {
  return "Ok" in r ? { ok: r.Ok } : { err: r.Err };
}

/**
 * 「远程盘上 / Cursor 设置里已经指着我们、隧道却不通」是所有故障形态里最没有提示的一种，
 * 所以单独判一次。
 *
 * 那份「永久状态」是**写进 Cursor 设置的 `HTTP_PROXY`**，隧道却只活在本应用进程里。两者一旦
 * 不同步，远程每次请求都打在一个没人监听的端口上（`ECONNREFUSED` → 重试），而用户在 Cursor 那边
 * 只看得到一直转圈——桌面端这边「已打补丁」还是绿的。返回 `null` = 这条链路没问题。
 */
export function tunnelBlocker(
  /** 远程那一侧指着我们的证据：端点地址，或代理地址。null = 没指着我们，隧道断了也无妨。 */
  pinned: string | null,
  tunnel: TunnelStatus,
): { title: string; canStart: boolean } | null {
  if (!pinned) return null;
  const tail = `远程的请求会打在没人监听的 ${pinned} 上（ECONNREFUSED），Cursor 那边表现为一直转圈。`;
  if (tunnel.phase === "connected") return null;
  if (tunnel.phase === "stopped") return { title: `隧道没开——${tail}`, canStart: true };
  return {
    title: `隧道还没连上（${tunnel.phase === "connecting" ? "连接中" : `重连中，第 ${tunnel.reconnects} 次`}）——${tail}`,
    canStart: false,
  };
}

/** 这台主机的「远程那侧已经指着我们」是什么：代理模式看 Cursor 设置里的代理地址。 */
export function pinnedTarget(view: RemoteHostView): string | null {
  return view.host.route === "proxy" ? view.proxyConfigured : null;
}

/**
 * 早期版本「经本机网关」写进远程 bundle 的端点改道。那条路已经没有了，端点指着一个永远没人
 * 听的口——远程每次推理都是 ECONNREFUSED。重新安装（任何出网方式）会把它剥掉。null = 干净。
 */
export function legacyEndpoint(status: RemoteStatus | undefined): string | null {
  const onDisk = status?.inferenceEndpoint ?? null;
  if (!onDisk) return null;
  return `远程盘上还有旧版「经本机网关」的改道 ${onDisk}——那个端点已经没人接，远程 Agent 会一直连不上。重新安装一次会把它剥掉。`;
}

/** 探针结果翻成一句结论 + 下一步。分阶段说断在哪一跳，含糊成一句「失败」等于没验。 */
export function probeVerdict(r: ProbeReport): { tone: "ok" | "bad"; title: string; hint: string } {
  if (r.ok) {
    return {
      tone: "ok",
      title: `链路通了：远程 → 隧道 → 本机代理 → 外网（HTTP ${r.status}）。`,
      hint: "这里验的是链路，不是鉴权。",
    };
  }
  const detail = r.detail ? `（${r.detail}）` : "";
  switch (r.stage) {
    case "tunnel":
      return {
        tone: "bad",
        title: `断在第一跳：远程连不上 127.0.0.1:${r.remotePort}${detail}`,
        hint: "看隧道是不是「已连接」、本机代理开着没、端口对不对。",
      };
    case "proxy":
      return {
        tone: "bad",
        title: `隧道通了，但本机那个端口不像 HTTP 代理${detail}`,
        hint: "确认这个端口是代理的 HTTP / 混合口，不是 SOCKS 专用口。",
      };
    case "tls":
      return {
        tone: "bad",
        title: `代理接受了 CONNECT，但 TLS 握手失败${detail}`,
        hint: "多半是代理在做 TLS 中间人，或它连不上外网。换一条出口试试。",
      };
    default:
      return {
        tone: "bad",
        title: `拿不到 HTTP 应答${detail}`,
        hint: "前几跳都通了，最后一跳没回话。",
      };
  }
}

/** 远程装 / 卸成功后留在进度框里的结论。`wrote` 决定能不能说「远程没有被改动」。 */
export function remoteOutcomeText(o: RemoteOutcome): string {
  const verb = o.operation === "install" ? "安装" : "卸载";
  if (!o.wrote) return `无需${verb}，已经是目标状态，远程没有被改动。`;
  return (
    `改动了 ${o.filesWritten} 个文件。` +
    (o.serverRestarted ? "远程 cursor-server 已重启。" : "没能重启远程 server，可能本来就没在跑。") +
    "回到 Cursor 对这台远程执行 Reload Window 即生效。" +
    (o.operation === "install" ? "原始文件已在远程备份。" : "")
  );
}

/** 远程动手前那句确认正文：会重启那边的 cursor-server。 */
export function remoteWarning(op: "install" | "uninstall"): string {
  return op === "install"
    ? "会重启远程的 cursor-server，改动前自动备份。那边未保存的工作请先保存。"
    : "会重启远程的 cursor-server，按备份写回原版文件。那边未保存的工作请先保存。";
}

/** 隧道那一格怎么写。`farEndUp` = 本机那头（代理）有人听。 */
export function tunnelLabel(
  tunnel: TunnelStatus,
  farEndUp: boolean,
): { tone: "ok" | "warn" | "bad" | "default"; text: string } {
  switch (tunnel.phase) {
    case "connected":
      return farEndUp
        ? { tone: "ok", text: tunnel.streams > 0 ? `隧道已连接 · ${tunnel.streams} 条连接` : "隧道已连接" }
        : { tone: "warn", text: "隧道已连接，本机那头没人接" };
    case "connecting":
      return { tone: "warn", text: "隧道连接中" };
    case "reconnecting":
      return { tone: "bad", text: `隧道重连中（第 ${tunnel.reconnects} 次）` };
    default:
      return { tone: "default", text: "隧道未开" };
  }
}

export function RemoteHosts() {
  const [overview, setOverview] = useState<RemoteOverview | null>(null);
  /** 读不到列表这种区块级错误；操作的结果走 toast 和进度框。 */
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [busyHost, setBusyHost] = useState<string | null>(null);
  const [progress, setProgress] = useState<SandProgress[]>([]);
  const [task, setTask] = useState<(PatchRun & { host: string }) | null>(null);
  const [adding, setAdding] = useState(false);
  /** 每台主机最近一次探针结果。探一次要几秒，所以留在界面上直到下一次。 */
  const [probes, setProbes] = useState<Record<string, ProbeReport>>({});
  const [probing, setProbing] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      setOverview(await sandRemote.overview());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const off = onSandRemoteProgress((p) => setProgress((prev) => [...prev, p]));
    return () => {
      void off.then((f) => f());
    };
  }, []);

  // 隧道状态在后台自己变（重连、连接数），列表开着时每 3 秒扫一遍。overview 会走 ssh，太重；
  // 这里只刷隧道那一小块。
  useEffect(() => {
    if (!overview || overview.hosts.length === 0) return;
    const id = window.setInterval(async () => {
      const hosts = overview.hosts.map((h) => h.host.host);
      const tunnels = await Promise.all(hosts.map((h) => sandRemote.tunnelStatus(h)));
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              hosts: prev.hosts.map((h, i) => ({ ...h, tunnel: tunnels[i] ?? h.tunnel })),
            }
          : prev,
      );
    }, 3000);
    return () => window.clearInterval(id);
  }, [overview?.hosts.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 跑一次远程装 / 卸。进度框开着直到用户关；结论留在框里，结束时再补一条 toast。 */
  async function run(host: string, op: PatchOp, action: () => Promise<RemoteOutcome>) {
    setBusyHost(host);
    setProgress([]);
    setTask({ host, op, phase: "running" });
    try {
      const o = await action();
      setTask({ host, op, phase: "ok", summary: remoteOutcomeText(o) });
      toast.ok(o.wrote ? `${host}：${PATCH_OP_VERB[op]}完成` : `${host}：已是目标状态，没有改动`);
      await reload();
    } catch (e) {
      setTask({ host, op, phase: "failed", error: e });
      toast.error(`${host}：${PATCH_OP_VERB[op]}失败`, { detail: e });
    } finally {
      setBusyHost(null);
    }
  }

  /** 会重启远程 cursor-server 的动作先确认一次（危险操作：焦点默认落在「取消」）。 */
  async function guarded(view: RemoteHostView, op: "install" | "reinstall" | "uninstall") {
    const name = view.host.label || view.host.host;
    const ok = await confirm(remoteWarning(op === "uninstall" ? "uninstall" : "install"), {
      title: op === "uninstall" ? `卸载 ${name} 上的补丁？` : `${PATCH_OP_VERB[op]}到 ${name}？`,
      okLabel: PATCH_OP_VERB[op],
      danger: true,
    });
    if (!ok) return;
    const host = view.host.host;
    await run(host, op, () =>
      op === "uninstall" ? sandRemote.uninstall(host) : sandRemote.install(host, view.host.route),
    );
  }

  async function toggleTunnel(host: string, on: boolean) {
    try {
      const t = on ? await sandRemote.tunnelStart(host) : await sandRemote.tunnelStop(host);
      setOverview((prev) =>
        prev
          ? { ...prev, hosts: prev.hosts.map((h) => (h.host.host === host ? { ...h, tunnel: t } : h)) }
          : prev,
      );
      toast.ok(on ? "隧道已开启" : "隧道已关闭");
    } catch (e) {
      toast.error(on ? "开启隧道失败" : "关闭隧道失败", { detail: e });
    }
  }

  async function remove(view: RemoteHostView) {
    const name = view.host.label || view.host.host;
    const ok = await confirm(
      "会关闭这台主机的隧道，并撤掉写进远程 Cursor 设置里的代理；远程上已装的补丁不会卸载。",
      { title: `移除 ${name}？`, okLabel: "移除主机", danger: true },
    );
    if (!ok) return;
    try {
      await sandRemote.removeHost(view.host.host);
      toast.ok(`已移除 ${name}`);
      await reload();
    } catch (e) {
      toast.error(`移除 ${name} 失败`, { detail: e });
    }
  }

  /** 从远程实地验一次。失败也是结果，留在卡片上给人读。 */
  async function probe(host: string) {
    setProbing(host);
    try {
      const r = await sandRemote.probe(host);
      setProbes((prev) => ({ ...prev, [host]: r }));
    } catch (e) {
      toast.error("没能验证这条链路", { detail: e });
    } finally {
      setProbing(null);
    }
  }

  /**
   * 改一台主机的设置。改出网方式会连带动 Cursor 的代理设置（Rust 侧做），可能因为
   * 「代理没开」「有个全局代理」而失败——那时候列表保持原样，错误照实报。
   */
  async function saveHost(host: RemoteHost) {
    try {
      await sandRemote.updateHost(host);
      await reload();
      toast.ok("已保存");
      return true;
    } catch (e) {
      toast.error("没能保存这台主机的设置", { detail: e });
      return false;
    }
  }

  return (
    <div style={{ marginTop: 28 }}>
      <div className="section-head">
        <h2>远程主机</h2>
        <div className="row">
          <button type="button" className="btn btn-sm btn-icon btn-soft" onClick={() => void reload()} disabled={loading} aria-label="刷新">
            {loading ? <Spinner /> : <Icon name="refresh" size={13} />}
          </button>
          {/* 这一页的主键留给本机的「安装」；这里是次级动作。 */}
          <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>
            <Icon name="plus" size={13} />
            添加主机
          </button>
        </div>
      </div>

      <ErrorNote error={error} onRetry={() => void reload()} />

      {!overview ? (
        <div className="skeleton" style={{ height: 72 }} />
      ) : overview.hosts.length === 0 ? (
        <Empty title="还没有远程主机">填 ssh 认的名字：config 里的别名，或 user@host。</Empty>
      ) : (
        <div className="cx-hosts">
          {overview.hosts.map((view) => (
            <HostCard
              key={view.host.host}
              view={view}
              overview={overview}
              busy={busyHost === view.host.host}
              anyBusy={busyHost !== null}
              probe={probes[view.host.host]}
              probing={probing === view.host.host}
              onProbe={() => void probe(view.host.host)}
              onInstall={(again) => void guarded(view, again ? "reinstall" : "install")}
              onUninstall={() => void guarded(view, "uninstall")}
              onTunnel={(on) => void toggleTunnel(view.host.host, on)}
              onRemove={() => void remove(view)}
              onSave={saveHost}
            />
          ))}
        </div>
      )}

      {task ? (
        <PatchProgressModal
          title={`${task.host}：${patchRunTitle(task.op, task.phase)}`}
          subtitle="会重启远程的 cursor-server；那边未保存的工作请先保存。"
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

      {adding ? (
        <AddHostModal
          onClose={() => setAdding(false)}
          onAdded={async () => {
            setAdding(false);
            await reload();
          }}
        />
      ) : null}
    </div>
  );
}

function HostCard({
  view,
  overview,
  busy,
  anyBusy,
  probe,
  probing,
  onProbe,
  onInstall,
  onUninstall,
  onTunnel,
  onRemove,
  onSave,
}: {
  view: RemoteHostView;
  overview: RemoteOverview;
  busy: boolean;
  anyBusy: boolean;
  probe?: ProbeReport;
  probing: boolean;
  onProbe: () => void;
  /** `again`：已经打过补丁，这次是重新安装。 */
  onInstall: (again: boolean) => void;
  onUninstall: () => void;
  onTunnel: (on: boolean) => void;
  onRemove: () => void;
  onSave: (host: RemoteHost) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const st = unwrapStatus(view.status);
  const label = view.host.label || view.host.host;
  const s = st.ok;
  const tally = s ? serverTally(s.markers) : null;
  const route = view.host.route;

  // 三盏灯：补丁、隧道、本机那头（代理在听）。都亮才算通。
  const patched = !!s?.complete;
  const needsTunnel = route !== "direct";
  const farEndUp = route === "proxy" ? view.localListening : true;
  const tunnelOn = view.tunnel.phase === "connected";
  const live = patched && (!needsTunnel || (tunnelOn && farEndUp)) && !legacyEndpoint(s);
  // 远程那侧已经指着我们、承接的那一头却不在——这一条要摊开说，光把状态点变黄没人看得懂。
  const blocker = needsTunnel ? tunnelBlocker(pinnedTarget(view), view.tunnel) : null;
  const drift = legacyEndpoint(s);
  const tunnelChip = tunnelLabel(view.tunnel, farEndUp);

  // 一台主机一行：状态点 + 名字 + 一串中性小字。颜色只给行首那颗点和隧道那颗点，
  // 原来每一格都是一枚彩色标签，一行四种颜色。
  return (
    <div className="cx-host">
      <div className="cx-host-head">
        <span className={`sand-dot ${live ? "is-ok" : patched ? "is-warn" : "is-off"}`} />
        <strong className="cx-host-name">{label}</strong>
        {view.host.label ? <span className="mono faint tiny">{view.host.host}</span> : null}
        <span className="grow" />
        <span className="cx-facts">
          {st.err ? (
            <span className="cx-fact is-bad">
              <i aria-hidden />
              连不上
            </span>
          ) : s ? (
            <>
              <span className={`cx-fact${s.selected && s.commitMatchesLocal ? "" : " is-warn"}`}>
                {s.selected && s.commitMatchesLocal ? null : <i aria-hidden />}
                {s.selected ? (s.commitMatchesLocal ? "与本机同版本" : `server ${s.selected.version}`) : "没找到 server"}
              </span>
              <span>{patched ? "已打补丁" : tally && tally.have > 0 ? "补丁不完整" : "原版"}</span>
              {needsTunnel ? (
                <span className={`cx-fact is-${blocker ? "bad" : tunnelChip.tone}`}>
                  <i aria-hidden />
                  {tunnelChip.text}
                </span>
              ) : null}
            </>
          ) : null}
        </span>
        <button type="button" className="btn btn-sm btn-quiet" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "收起" : "详情"}
        </button>
      </div>

      {st.err ? (
        <div style={{ marginTop: 10 }}>
          <Banner tone="bad" title="ssh 连不上这台主机。" hint={st.err} />
        </div>
      ) : null}

      {blocker ? (
        <div style={{ marginTop: 10 }}>
          <Banner
            tone="bad"
            title={blocker.title}
            hint={view.tunnel.lastError ?? "只有这条隧道能把远程的推理接回本机。"}
            action={
              blocker.canStart ? (
                <button type="button" className="btn btn-sm btn-primary" disabled={anyBusy} onClick={() => onTunnel(true)}>
                  开启隧道
                </button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {drift ? (
        <div style={{ marginTop: 10 }}>
          <Banner
            tone="bad"
            title={drift}
            action={
              <button type="button" className="btn btn-sm" disabled={anyBusy || !s?.versionSupported} onClick={() => onInstall(true)}>
                重新安装
              </button>
            }
          />
        </div>
      ) : null}

      {probe ? (
        <div style={{ marginTop: 10 }}>
          <ProbeBanner report={probe} />
        </div>
      ) : null}

      {s ? (
        <div className="sandcard-meta" style={{ marginTop: 10 }}>
          {tally ? (
            <span>
              <b>{tally.have}</b>
              <span className="faint"> / {tally.need}</span> 处匹配
            </span>
          ) : null}
          <span>
            出网：<span className="faint">{ROUTE_LABEL[route]}</span>
          </span>
          {route === "proxy" ? (
            <span>
              远程的 HTTP_PROXY：
              {view.proxyConfigured ? <span className="mono">{view.proxyConfigured}</span> : <span className="faint">未配置</span>}
            </span>
          ) : null}
        </div>
      ) : null}

      {open ? (
        <div style={{ marginTop: 12 }}>
          {s && !s.versionSupported && s.selected ? (
            <div style={{ marginBottom: 8 }}>
              <Banner
                tone="warn"
                title={`远程 server 是 ${s.selected.version}，补丁只适配本机那个版本。`}
                hint="在 Cursor 里重连一次这台远程，让它把与本机同版本的 server 装上。"
              />
            </div>
          ) : null}

          <div className="opts is-flush">
            {/* 远程可能留着好几份 server；只动与本机同 commit 的那一份。 */}
            {s?.selected ? (
              <Opt
                icon="box"
                title="server"
                desc={
                  <>
                    <span className="mono">{s.selected.commit.slice(0, 12)}</span>
                    {s.servers.length > 1 ? ` · 共 ${s.servers.length} 份，只改这份` : null}
                    {s.patchedFiles.length > 0 ? ` · 已改 ${s.patchedFiles.length} 个文件` : null}
                  </>
                }
              >
                <span className="faint tiny mono">{s.selected.version}</span>
              </Opt>
            ) : null}
            {needsTunnel ? (
              <Opt
                icon="switcher"
                title="隧道"
                desc={
                  view.localPort ? (
                    <span className="mono">
                      远程 127.0.0.1:{view.host.remotePort} → 本机 127.0.0.1:{view.localPort}
                    </span>
                  ) : (
                    <span className="faint">本机那头还没有可用的端口</span>
                  )
                }
                hint={view.tunnel.lastError && view.tunnel.phase !== "connected" ? view.tunnel.lastError : "断了自动重连，应用退出时一并关闭。"}
                tone={view.tunnel.phase === "stopped" ? undefined : view.tunnel.phase === "connected" ? "on" : "warn"}
              >
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    disabled={anyBusy || probing}
                    title="从远程实地打一次，看断在哪一跳"
                    onClick={onProbe}
                  >
                    {probing ? <Spinner /> : <Icon name="shield" size={13} />}
                    {probing ? "验证中…" : "验一遍"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={anyBusy || !view.localPort}
                    onClick={() => onTunnel(view.tunnel.phase === "stopped")}
                  >
                    {view.tunnel.phase === "stopped" ? "开启隧道" : "关闭隧道"}
                  </button>
                </div>
              </Opt>
            ) : null}
          </div>

          <RoutePicker host={view.host} overview={overview} disabled={anyBusy} onSave={onSave} />

          <div className="row" style={{ marginTop: 12, justifyContent: "space-between" }}>
            <button type="button" className="btn btn-sm btn-quiet btn-danger" disabled={anyBusy} onClick={onRemove}>
              移除主机
            </button>
            <div className="row">
              {s && tally && tally.have > 0 ? (
                <button type="button" className="btn btn-sm btn-danger" disabled={anyBusy} onClick={onUninstall}>
                  卸载，恢复原版
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-sm"
                disabled={anyBusy || !s || !s.selected || !s.versionSupported}
                title="会重启远程的 cursor-server，改动前自动备份"
                onClick={() => onInstall(patched)}
              >
                {busy ? <Spinner /> : <Icon name="sand" size={14} />}
                {patched ? "重新安装（应用当前选项）" : "安装到远程"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 出网方式：三选一 + 端口。改完立刻落盘（Rust 侧连带写 / 摘 Cursor 的代理设置），失败时选项回到原样。 */
function RoutePicker({
  host,
  overview,
  disabled,
  onSave,
}: {
  host: RemoteHost;
  overview: RemoteOverview;
  disabled: boolean;
  onSave: (host: RemoteHost) => Promise<boolean>;
}) {
  const [saving, setSaving] = useState(false);
  const [remotePort, setRemotePort] = useState(String(host.remotePort));
  const [proxyPort, setProxyPort] = useState(host.proxyPort ? String(host.proxyPort) : "");

  async function pick(route: RemoteRoute) {
    if (route === host.route) return;
    setSaving(true);
    await onSave({ ...host, route });
    setSaving(false);
  }

  async function savePorts() {
    const remote = Number(remotePort.trim());
    const local = proxyPort.trim() ? Number(proxyPort.trim()) : null;
    if (!Number.isInteger(remote) || remote < 1024 || remote > 65535) return;
    if (local !== null && (!Number.isInteger(local) || local < 1 || local > 65535)) return;
    if (remote === host.remotePort && local === host.proxyPort) return;
    setSaving(true);
    const ok = await onSave({ ...host, remotePort: remote, proxyPort: local });
    if (!ok) {
      setRemotePort(String(host.remotePort));
      setProxyPort(host.proxyPort ? String(host.proxyPort) : "");
    }
    setSaving(false);
  }

  const effectiveLocal = host.proxyPort ?? overview.detectedProxyPort;

  return (
    <div style={{ marginTop: 12 }}>
      <div className="sect-cap" style={{ marginBottom: 8 }}>
        <span>出网方式</span>
        <span className="sect-aside">远程的推理从哪儿出去</span>
      </div>
      <div className="opts is-flush">
        {ROUTES.map((r) => (
          <Opt key={r.id} icon={r.icon} title={r.label} desc={r.desc} tone={host.route === r.id ? "on" : undefined}>
            {/* 正在用的那条只是个状态，不再给一枚墨色主键。 */}
            <button
              type="button"
              className={host.route === r.id ? "btn btn-sm btn-quiet" : "btn btn-sm"}
              aria-pressed={host.route === r.id}
              disabled={disabled || saving || host.route === r.id}
              onClick={() => void pick(r.id)}
            >
              {saving && host.route !== r.id ? <Spinner /> : host.route === r.id ? "使用中" : "改用这条"}
            </button>
          </Opt>
        ))}
      </div>

      {host.route !== "direct" ? (
        <div style={{ marginTop: 10 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <label className="field" style={{ flex: "1 1 150px" }}>
              <span>远程端口</span>
              <input
                className="input mono"
                inputMode="numeric"
                value={remotePort}
                disabled={disabled || saving}
                onChange={(e) => setRemotePort(e.target.value.replace(/\D/g, ""))}
                onBlur={() => void savePorts()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void savePorts();
                }}
              />
            </label>
            {host.route === "proxy" ? (
              <label className="field" style={{ flex: "1 1 150px" }}>
                <span>本机代理端口</span>
                <input
                  className="input mono"
                  inputMode="numeric"
                  placeholder={overview.detectedProxyPort ? `${overview.detectedProxyPort}（自动探测）` : "7890"}
                  value={proxyPort}
                  disabled={disabled || saving}
                  onChange={(e) => setProxyPort(e.target.value.replace(/\D/g, ""))}
                  onBlur={() => void savePorts()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void savePorts();
                  }}
                />
              </label>
            ) : null}
          </div>
          <p className="sect-none" style={{ marginTop: 6 }}>
            {effectiveLocal
              ? `远程经 127.0.0.1:${host.remotePort} 出网，本机这头接到 127.0.0.1:${effectiveLocal}${host.proxyPort ? "" : "（自动探测）"}。改端口后重开隧道生效。`
              : "没探测到本机的代理端口：先把代理开起来，或在这里手填。"}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** 探针结果：一句结论 + 下一步。失败时把断点写在脸上。 */
function ProbeBanner({ report }: { report: ProbeReport }) {
  const v = probeVerdict(report);
  return <Banner tone={v.tone} title={v.title} hint={v.hint} />;
}

function AddHostModal({ onClose, onAdded }: { onClose: () => void; onAdded: () => Promise<void> }) {
  const [host, setHost] = useState("");
  const [label, setLabel] = useState("");
  const [route, setRoute] = useState<RemoteRoute>("proxy");
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [probe, setProbe] = useState<RemoteStatus | null>(null);

  async function submit() {
    setProbing(true);
    setError(null);
    setProbe(null);
    try {
      const st = await sandRemote.addHost({
        host: host.trim(),
        label: label.trim(),
        route,
        remotePort: DEFAULT_REMOTE_PORT,
        proxyPort: null,
      });
      setProbe(st);
      await onAdded();
    } catch (e) {
      setError(e);
    } finally {
      setProbing(false);
    }
  }

  return (
    <Modal title="添加远程主机" onClose={onClose} closable={!probing} compact>
      <div className="form">
        <label className="field">
          <span>主机</span>
          <input
            className="input mono"
            placeholder="devbox-01 或 me@10.0.0.8"
            value={host}
            disabled={probing}
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && host.trim()) void submit();
            }}
            autoFocus
          />
        </label>
        <label className="field">
          <span>显示名（可选）</span>
          <input className="input" placeholder="公司工作站" value={label} disabled={probing} onChange={(e) => setLabel(e.target.value)} />
        </label>
        {/* 出网方式在添加时就问：它决定要不要起隧道、要不要写 Cursor 的代理设置。 */}
        <div className="opts is-flush">
          {ROUTES.map((r) => (
            <Opt key={r.id} icon={r.icon} title={r.label} desc={r.desc} tone={route === r.id ? "on" : undefined}>
              <button
                type="button"
                className={route === r.id ? "btn btn-sm btn-quiet" : "btn btn-sm"}
                aria-pressed={route === r.id}
                disabled={probing || route === r.id}
                onClick={() => setRoute(r.id)}
              >
                {route === r.id ? "已选" : "选它"}
              </button>
            </Opt>
          ))}
        </div>
      </div>

      <ErrorNote error={error} />
      {probe && probe.selected ? (
        <div style={{ marginTop: 10 }}>
          <Banner tone="ok" title={`已连上，找到 server ${probe.selected.version}（${probe.servers.length} 份）。`} />
        </div>
      ) : null}

      <div className="row" style={{ marginTop: 14, justifyContent: "flex-end" }}>
        <button type="button" className="btn" disabled={probing} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn btn-primary" disabled={probing || !host.trim()} onClick={() => void submit()}>
          {probing ? <Spinner /> : null}
          {probing ? "正在连接…" : "添加"}
        </button>
      </div>
    </Modal>
  );
}
