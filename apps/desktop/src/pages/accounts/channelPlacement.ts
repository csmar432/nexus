/**
 * 「这个号在哪几条通道里」与「把它放进一条通道」——账号卡末行的通道小标、添加弹窗里的
 * 「同时放入通道」用的是同一套判断，写在一处。
 *
 * 通道是用户建的：同一个平台可以有好几条，也可以一条都没有。把号放进去有三种情况：
 * - 这个平台一条通道都没有：新建一条（前缀、名字留空，网关按平台名起一个没人用的）；
 * - 有通道：放进用户挑的那条；
 * - 已经在里面：什么都不做。
 *
 * 一个号在哪几条通道里，后端只认「整份换掉」（`gateway_account_channels`），所以这里先从
 * 快照里算出它现在在哪几条，再加上新的那条。
 */
import { gateway } from "../../ipc/api";
import type { ChannelSnapshot, GatewayStatus } from "../../ipc/types";
import { channelsOfPlatform } from "../../gateway/channels";
import { go, routeHash } from "../../shell/nav";
import { toast } from "../../ui/toast";

/** 「自动新建一条」在下拉里的值。通道 id 是用户起的前缀，不会带下划线开头。 */
export const NEW_CHANNEL = "__new__";

/** 这个号此刻在这个平台的哪几条通道里（按用户排的顺序）。 */
export function channelsOfAccount(status: GatewayStatus | null | undefined, platform: string, accountId: string): ChannelSnapshot[] {
  return channelsOfPlatform(status, platform).filter((c) => c.members.some((m) => m.id === accountId));
}

/**
 * 这个号在这条通道里正被网关用着吗。通道快照里认的是显示名（`lane.candidates[].label`），
 * 成员表里才有 id —— 先用 id 找到它在这条通道里的显示名，再去接力队里对。
 */
export function isCurrentIn(ch: ChannelSnapshot, accountId: string): boolean {
  const label = ch.members.find((m) => m.id === accountId)?.label.toLowerCase();
  if (!label) return false;
  return ch.lane.candidates.some((c) => c.label.toLowerCase() === label && c.state.kind === "current");
}

/** 下拉里默认选哪条：有通道就是第一条（用户排在最前的那条），没有就是「自动新建」。 */
export function defaultPlacement(status: GatewayStatus | null | undefined, platform: string): string {
  return channelsOfPlatform(status, platform)[0]?.id ?? NEW_CHANNEL;
}

export interface PlacementOption {
  value: string;
  label: string;
  /** 右边的弱字：通道前缀和里面有几个号。 */
  meta?: string;
}

/** 「同时放入通道」的候选：这个平台的每条通道，最后一项永远是「自动新建」。 */
export function placementOptions(
  status: GatewayStatus | null | undefined,
  platform: string,
  platformLabel: string,
  unit = "个号",
): PlacementOption[] {
  const list = channelsOfPlatform(status, platform).map((c) => ({
    value: c.id,
    label: c.label,
    meta: `${c.id}/ · ${c.members.length} ${unit}`,
  }));
  return [...list, { value: NEW_CHANNEL, label: list.length ? `+ 新建一条 ${platformLabel} 通道` : `+ 自动新建 ${platformLabel} 通道` }];
}

/** 放完之后的结果：撤销时要知道这次是「加进了已有的那条」还是「新建了一条」。 */
export interface Placement {
  status: GatewayStatus;
  /** 放进的那条通道。 */
  channelId: string;
  channelLabel: string;
  /** 这条通道是这次新建的（撤销 = 删掉它）。 */
  created: boolean;
  /** 这几个号原本就已经在里面了，这次没动它们。 */
  already: string[];
}

/**
 * 把一批号放进一条通道。`target` 是通道 id，或 `NEW_CHANNEL`。
 *
 * 新建时一次带上全部号；放进已有通道时逐个号「整份换掉」它的通道集合 —— 后端没有
 * 「往一条通道里追加」的命令，改通道成员（`updateChannel`）又会覆盖别人刚加进去的号。
 */
export async function placeAccounts(
  status: GatewayStatus | null | undefined,
  platform: string,
  accountIds: string[],
  target: string,
): Promise<Placement> {
  const ids = [...new Set(accountIds)];
  if (target === NEW_CHANNEL) {
    const before = new Set((status?.channels ?? []).map((c) => c.id));
    const next = await gateway.createChannel({ platform, members: ids });
    const made = channelsOfPlatform(next, platform).find((c) => !before.has(c.id)) ?? channelsOfPlatform(next, platform).at(-1);
    return { status: next, channelId: made?.id ?? "", channelLabel: made?.label ?? "", created: true, already: [] };
  }
  const ch = channelsOfPlatform(status, platform).find((c) => c.id === target);
  const already: string[] = [];
  let next = status ?? null;
  for (const id of ids) {
    const mine = channelsOfAccount(next, platform, id).map((c) => c.id);
    if (mine.includes(target)) {
      already.push(id);
      continue;
    }
    next = await gateway.setAccountChannels(platform, id, [...mine, target]);
  }
  if (!next) next = await gateway.status();
  return { status: next, channelId: target, channelLabel: ch?.label ?? target, created: false, already };
}

/**
 * 撤销一次「放进已有通道」：只把这次加进去的号拿出来，原本就在里面的不动。
 *
 * 新建的通道**不**拿这个撤销 —— 删通道会把前缀留成墓碑（写着它的请求会被明确拒绝），
 * 刚自动起的往往就是平台名本身（`kiro/`）。新建之后给「查看通道」，让人到通道页自己处置。
 */
export async function undoPlacement(platform: string, accountIds: string[], placed: Placement): Promise<GatewayStatus> {
  let next: GatewayStatus | null = null;
  for (const id of accountIds) {
    if (placed.already.includes(id)) continue;
    const mine = channelsOfAccount(next ?? placed.status, platform, id).map((c) => c.id);
    next = await gateway.setAccountChannels(platform, id, mine.filter((c) => c !== placed.channelId));
  }
  return next ?? gateway.status();
}

/* ── 「同时放入通道」这个勾记在本地 ─────────────────────────────────────── */

const AUTO_PLACE_KEY = "nexus.accounts.autoPlace";

/** 默认勾上：加号的人十有八九就是要让网关用它；不想要的取消一次，下次就记住了。 */
export function loadAutoPlace(): boolean {
  try {
    return localStorage.getItem(AUTO_PLACE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveAutoPlace(on: boolean): void {
  try {
    localStorage.setItem(AUTO_PLACE_KEY, on ? "1" : "0");
  } catch {
    /* 存不下就下次再问，不影响这一次。 */
  }
}

/* ── 放进去 + 告诉用户 ─────────────────────────────────────────────────── */

/**
 * 放进通道并报结果，卡片上的「+ 放进通道」和添加弹窗里的「同时放入通道」都走这里，
 * 两处说的话一样：
 * - 放进已有通道：「已放进「Kiro」」+ 撤销（5 秒）；
 * - 新建了通道：「已新建「Kiro」通道」+ 查看通道（新建的不给撤销，见 `undoPlacement`）；
 * - 本来就在：一句说明，不算失败；
 * - 失败：红点 + 原因，返回 null。号已经加好了，失败只是这一步没成，调用方不用回滚。
 */
export async function placeAndToast({
  status,
  platform,
  accountIds,
  target,
  unit = "个号",
  onChanged,
}: {
  status: GatewayStatus | null | undefined;
  platform: string;
  accountIds: string[];
  target: string;
  /** 量词：供应商是「家」。 */
  unit?: string;
  /** 放完 / 撤销之后，页面重读一次网关状态。 */
  onChanged?: () => void | Promise<void>;
}): Promise<Placement | null> {
  if (accountIds.length === 0) return null;
  let placed: Placement;
  try {
    placed = await placeAccounts(status, platform, accountIds, target);
  } catch (err) {
    toast.error("没能放进通道", { detail: err });
    return null;
  }
  await onChanged?.();
  const n = accountIds.length - placed.already.length;
  const name = placed.channelLabel || placed.channelId;
  if (placed.created) {
    toast.ok(`已新建「${name}」通道，放进 ${accountIds.length} ${unit}`, {
      action: {
        label: "查看通道",
        onClick: () => {
          window.location.hash = routeHash(go("channels", { sub: "edit", channel: placed.channelId }));
        },
      },
    });
  } else if (n === 0) {
    toast.info(`已经在「${name}」里了`);
  } else {
    toast.ok(accountIds.length > 1 ? `已把 ${n} ${unit}放进「${name}」` : `已放进「${name}」`, {
      duration: 5000,
      action: {
        label: "撤销",
        onClick: () =>
          void (async () => {
            try {
              await undoPlacement(platform, accountIds, placed);
              await onChanged?.();
              toast.info(`已从「${name}」拿出来`);
            } catch (err) {
              toast.error("撤销没成功", { detail: err });
            }
          })(),
      },
    });
  }
  return placed;
}
