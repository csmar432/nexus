/**
 * 首次启动的「准备工作」：把会弹系统窗的权限一次问完，而不是等到装补丁到一半、切号切到一半。
 *
 * 「关掉」分两种，不能混：
 * - 点遮罩、按 Esc、点右上角 ×：只是这一次先不看。不落库，下次启动还会问 —— 手滑碰到遮罩
 *   不该等于「以后都别问了」。
 * - 「以后再说」「开始使用」：明确的选择，标记走完（`perms.preflight_done`），以后不再主动弹；
 *   想再申请去设置页的「权限」。
 *
 * 弹窗先说清我们要动什么、为什么，用户按下「一次申请」之后系统窗才会跟着出来：人知道自己在批什么。
 * 没有任何一项需要申请（Windows / Linux，或 macOS 上都已允许过）就不弹，直接标记完成。
 *
 * 同一时刻只有一枚主键：平常是页脚的「一次申请」；有被拒的项时让给那一行的「打开系统设置」
 * （见 `leadDenied`），页脚的「再申请一次」退成普通键。
 */
import { useEffect, useMemo, useState } from "react";
import { perms as permsApi } from "../../ipc/api";
import { Modal } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import { leadDenied, PermissionList, pendingItems, usePermissions } from "./Permissions";

export function PreflightModal() {
  const { report, busy, error, request, openSettings } = usePermissions();
  /** 这一次不看了（不落库）。 */
  const [closed, setClosed] = useState(false);
  const [asked, setAsked] = useState(false);

  const pending = useMemo(() => pendingItems(report), [report]);
  const lead = leadDenied(report);
  const needed = report != null && !report.preflightDone && !closed;

  // 没什么可问的就静默标记完成，不打扰人。标不上也无妨：下次启动再静默标一次，用户看不到任何区别。
  useEffect(() => {
    if (report && !report.preflightDone && pending.length === 0 && !asked) {
      permsApi.markPreflight().catch(() => {});
      setClosed(true);
    }
  }, [report, pending.length, asked]);

  if (!needed || (pending.length === 0 && !asked)) return null;

  /** 明确的选择：落库，以后不再主动弹。 */
  async function finish() {
    setClosed(true);
    try {
      await permsApi.markPreflight();
    } catch (err) {
      toast.error("没能记下这次选择，下次启动还会再问", { detail: err });
    }
  }

  const allSettled = pending.length === 0;

  return (
    <Modal
      title="准备工作"
      subtitle="会弹系统窗的几项权限，现在一次问完，免得在切号、装补丁的半路上被打断。"
      onClose={() => setClosed(true)}
      footer={
        allSettled ? (
          // 还挂着一项被拒（申请不了、只能去系统设置开）时，主键仍是那一行的「打开系统设置」。
          <button type="button" className={lead ? "btn" : "btn btn-primary"} onClick={() => void finish()}>
            开始使用
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-quiet" onClick={() => void finish()}>
              以后再说
            </button>
            <button
              type="button"
              className={lead ? "btn" : "btn btn-primary"}
              disabled={busy != null}
              onClick={() => {
                setAsked(true);
                void request();
              }}
            >
              {busy ? "申请中…" : asked ? "再申请一次" : "一次申请"}
            </button>
          </>
        )
      }
    >
      <PermissionList
        report={report}
        busy={busy}
        error={error}
        flush
        lead={lead}
        onRequest={(id) => void request(id)}
        onOpenSettings={(id) => void openSettings(id)}
      />
      <p className="perm-note">以后随时可以在「设置 → 权限」里再申请。</p>
    </Modal>
  );
}
