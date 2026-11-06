/**
 * 权限清单：我们要动哪几样东西、各自现在能不能动。
 *
 * 两处用它：设置页的「权限」页签，和首次启动的「准备工作」弹窗。同一份组件，免得两处对
 * 「哪些项、什么状态、怎么申请」各说各话。
 *
 * 每一行：图标 / 名字 / 给谁用 / 一行淡字的细节 / 状态 / 动作。状态只有四种词：已允许、被拒、未申请、不适用。
 * 被拒的给「重新申请」+「打开系统设置」，未申请的给「申请」，已允许的什么都不给 —— 一列里绝大多数该是已允许，
 * 每行都挂个键等于没挂。「重新申请」不叫「重新检测」：标题栏那枚刷新键才是重新检测，两处同名，人分不清
 * 自己点的是哪个。
 *
 * 细节（被拒时是「去系统设置哪里允许」，已允许时是落在哪个文件）作为副行直接摆出来，不藏在悬停里：
 * 被拒的人最需要的就是那句下一步。
 */
import { useCallback, useEffect, useState } from "react";
import { errorText, perms as permsApi } from "../../ipc/api";
import type { PermItem, PermReport, PermStatus } from "../../ipc/types";
import { Banner, Health, Icon, Spinner } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import "./settings.css";

const STATUS_LABEL: Record<PermStatus, string> = {
  ok: "已允许",
  denied: "被拒",
  unknown: "未申请",
  not_applicable: "不适用",
};

/** 每一项权限对应一个隐喻：钥匙 = 登录态，笔 = 写配置，立方体 = 程序本体，电源 = 退出重启。 */
const ICONS: Record<string, string> = {
  cursor_data: "key",
  client_configs: "pencil",
  cursor_app: "box",
  cursor_automation: "power",
};

/** 行的状态类。颜色只落在行尾的状态点上；这里留着语义，「不适用」那一行整体压暗。 */
const ROW_TONE: Record<PermStatus, string> = {
  ok: "",
  denied: " is-bad",
  unknown: " is-warn",
  not_applicable: " is-off",
};

/** 细节是一条路径（已允许时给的就是落在哪个文件）就用等宽字。 */
const PATH_LIKE = /^(~|\/|[A-Za-z]:\\)/;

export function usePermissions() {
  const [report, setReport] = useState<PermReport | null>(null);
  const [busy, setBusy] = useState<string | "all" | null>(null);
  /** 只记「一次都没检测成」：清单出不来时就地说原因。之后的失败走 toast，清单留着上一次的结果。 */
  const [error, setError] = useState<string | null>(null);

  /** 检测一遍。`loud` = 用户亲手点的「重新检测」，结果要有一句反馈；进页时那一次静默。 */
  const check = useCallback(async (loud = false) => {
    try {
      const next = await permsApi.check();
      setReport(next);
      setError(null);
      if (loud) {
        const left = pendingItems(next).length;
        toast.ok(left ? `已重新检测 · 还有 ${left} 项待处理` : "已重新检测 · 没有待处理的权限");
      }
    } catch (e) {
      if (loud) toast.error("重新检测失败", { detail: e });
      else setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  /** 申请。`id` 缺省 = 全部会弹窗的项一起问 —— 首次启动就该一次问完。 */
  const request = useCallback(async (id?: string) => {
    setBusy(id ?? "all");
    try {
      setReport(await permsApi.request(id));
    } catch (e) {
      toast.error("申请权限失败", { detail: e });
    } finally {
      setBusy(null);
    }
  }, []);

  const openSettings = useCallback(async (id: string) => {
    try {
      await permsApi.openSettings(id);
    } catch (e) {
      toast.error("打不开系统设置", { detail: e });
    }
  }, []);

  return { report, busy, error, check, request, openSettings };
}

/** 有没有哪一项还没搞定（未申请或被拒），只算能申请的。 */
export function pendingItems(report: PermReport | null): PermItem[] {
  return (report?.items ?? []).filter((i) => (i.status === "unknown" || i.status === "denied") && i.canRequest);
}

/**
 * 被拒、且能跳去系统设置的第一项。它那一行的「打开系统设置」就是这一屏唯一的主键：系统不会为
 * 被拒的权限再弹第二次窗，「重新申请」多半只是再确认一遍被拒，真正的下一步是去系统设置里打开。
 * 只挑第一项 —— 同一时刻只亮一枚主键，这一项处理完，下一项自然接上。
 */
export function leadDenied(report: PermReport | null): string | null {
  return report?.items.find((i) => i.status === "denied" && i.settingsUrl)?.id ?? null;
}

export function PermissionList({
  report,
  busy,
  error,
  flush,
  lead,
  onRequest,
  onOpenSettings,
}: {
  report: PermReport | null;
  busy: string | null;
  error: string | null;
  /** 已经在弹窗里：不再套一张卡，只留行间的发丝线。 */
  flush?: boolean;
  /** 哪一行的「打开系统设置」是主键（见 `leadDenied`）。其余行的动作一律是普通键。 */
  lead?: string | null;
  onRequest: (id?: string) => void;
  onOpenSettings: (id: string) => void;
}) {
  if (!report) {
    return (
      <div className="perm-list">
        {error ? <Banner tone="bad" title="检测权限失败" hint={error} /> : <div className="skeleton" style={{ height: 168, borderRadius: 12 }} />}
      </div>
    );
  }
  return (
    <div className="perm-list">
      <div className={flush ? "opts is-flush" : "opts"}>
        {report.items.map((it) => {
          const pending = it.status === "unknown" || it.status === "denied";
          const denied = it.status === "denied";
          const working = busy === it.id || busy === "all";
          const pathy = it.detail != null && PATH_LIKE.test(it.detail);
          return (
            <div key={it.id} className={`opt${ROW_TONE[it.status]}`}>
              <span className="opt-ico">
                <Icon name={ICONS[it.id] ?? "shield"} size={15} />
              </span>
              <div className="opt-copy">
                <div className="opt-title">
                  <span className="truncate">{it.title}</span>
                  {!it.required && pending ? <span className="tag">可选</span> : null}
                </div>
                <div className="opt-desc truncate">{it.usedBy}</div>
                {it.detail ? (
                  <div
                    className={`perm-detail selectable${denied ? " is-wrap" : " truncate"}${pathy ? " mono" : ""}`}
                    // 截断的那几种（多是一条长路径）悬停看全文；被拒的那句已经整句摆着了。
                    title={denied ? undefined : it.detail}
                  >
                    {it.detail}
                  </div>
                ) : null}
              </div>
              <div className="opt-ctl">
                {it.status === "ok" ? <Health tone="ok">{STATUS_LABEL.ok}</Health> : null}
                {it.status === "denied" ? <Health tone="bad">{STATUS_LABEL.denied}</Health> : null}
                {it.status === "unknown" ? <Health tone="warn">{STATUS_LABEL.unknown}</Health> : null}
                {it.status === "not_applicable" ? <span className="faint tiny">{STATUS_LABEL.not_applicable}</span> : null}
                {/* 被拒那一行：「重新申请」退成轻键，「打开系统设置」才是下一步。一行最多一枚主键，
                    而且整屏只给 `lead` 那一行 —— 标题栏 / 弹窗页脚的「一次申请」这时也会让位。 */}
                {pending && it.canRequest ? (
                  <button
                    type="button"
                    className={denied ? "btn btn-sm btn-quiet" : "btn btn-sm"}
                    disabled={busy != null}
                    onClick={() => onRequest(it.id)}
                  >
                    {working ? <Spinner /> : denied ? "重新申请" : "申请"}
                  </button>
                ) : null}
                {denied && it.settingsUrl ? (
                  <button
                    type="button"
                    className={it.id === lead ? "btn btn-sm btn-primary" : "btn btn-sm"}
                    onClick={() => onOpenSettings(it.id)}
                  >
                    <Icon name="external" size={13} />
                    打开系统设置
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
