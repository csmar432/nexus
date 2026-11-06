/**
 * 把一个账号写进 Cursor 登录态。
 *
 * 一次切号怎么走看两件事：Cursor 在不在跑、开没开「切号时重置机器码」（`switchKind`）。
 * - 热切（在跑、不重置）：不退出 Cursor，十秒内换号。不弹框，但键要按两下（第一下变「确认热切？」）；
 * - 重置机器码：会退出并重启 Cursor —— 按危险操作问一句，正文一句话说后果；
 * - Cursor 没在跑：写好登录态后启动它 —— 问一句普通的（和切号页一致）。
 *
 * **只问一次。** 抽屉打开时读一次判据（`readSwitchPlan`），键上按两下或确认框问过之后，
 * 调 `switchAccountIntoCursor(account, { confirmed: true })`，这里不再问第二遍。
 * 没问过的入口（Grok Bot 页「同时切 Cursor」）不传 `confirmed`，由这里按判据问。
 *
 * **切号会把这个号带进切号池**（切号器操作的是「档」：登录态快照 + 一套固定机器码，
 * 没有档就没法切）。这件事不藏着：按钮文案在号不在池里时写成「加入切号池并切号」
 * （见 `AccountDrawer`），进了池以后随时可在抽屉的「所在池」一行或切号页移出；
 * 删除账号时也会连带把它从切号池移出（`accounts_remove`）。
 */
import { accounts, app, switcher } from "../ipc/api";
import type { Account, SwitchOutcome } from "../ipc/types";
import { confirm } from "../ui/confirm";
import { SWITCH_ACTION_LABEL, switchConsequence, switchKind, type SwitchKind } from "../ui/switcher";

/** 这一次切号会怎么走。 */
export interface SwitchPlan {
  kind: SwitchKind;
  cursorRunning: boolean;
  /** Cursor 状态库写不了时的那句原因；能切时为 null。 */
  blockedReason: string | null;
}

export async function readSwitchPlan(): Promise<SwitchPlan> {
  const [overview, status] = await Promise.all([switcher.overview(), app.status()]);
  return {
    kind: switchKind(overview.cursorRunning, status.switchMachineIds),
    cursorRunning: overview.cursorRunning,
    blockedReason: overview.check.writable ? null : overview.check.blockedReason || "Cursor 状态库写不了，暂时不能切号",
  };
}

/**
 * 按判据问一句。热切直接放行：它的确认在键上（按两下），弹框会把「十秒换号」拖成一次对话。
 * `who` 是给人看的那个名字（打码开着时就是打过码的邮箱）。
 */
export function confirmSwitch(who: string, plan: SwitchPlan): Promise<boolean> {
  if (plan.kind === "hot") return Promise.resolve(true);
  return confirm(switchConsequence(plan.kind, plan.cursorRunning), {
    title: `切换到 ${who}？`,
    okLabel: SWITCH_ACTION_LABEL[plan.kind],
    // 重置机器码会退出 Cursor、动它的身份：焦点默认落在「取消」上。
    danger: plan.kind === "reset",
  });
}

/** 自己读一次判据再问。给没有提前读过判据的入口用。 */
export async function confirmColdSwitchIfNeeded(who: string): Promise<boolean> {
  return confirmSwitch(who, await readSwitchPlan());
}

/**
 * 加入切号池（已在池里则刷新登录态）再切过去。
 * 返回切号结果；没传 `confirmed`、用户在确认框里取消了，返回 null。失败照常抛出。
 */
export async function switchAccountIntoCursor(
  account: Account,
  opts: { confirmed?: boolean; who?: string } = {},
): Promise<SwitchOutcome | null> {
  if (!opts.confirmed && !(await confirmColdSwitchIfNeeded(opts.who ?? account.email))) return null;
  const profile = await accounts.addToSwitchBook(account.id);
  return switcher.switchTo(profile.id);
}
