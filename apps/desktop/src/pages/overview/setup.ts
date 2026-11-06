/**
 * 首次使用的四步：每一步完成没有，全从现有的数推出来（网关状态、Cursor 账号数、通道、客户端路由），
 * 不另记一份「做过没」—— 用户在别的页做完了，回到概览自然打上勾；做了又撤掉，勾也跟着没。
 */
import type { GatewayStatus } from "../../ipc/types";

export type SetupStepId = "gateway" | "source" | "channel" | "client";

export const SETUP_ORDER: SetupStepId[] = ["gateway", "source", "channel", "client"];

export interface SetupFacts {
  /** 还没读到时是 null：四步都按没完成算，读到了再打勾。 */
  gateway: GatewayStatus | null;
  /** 没归档的 Cursor 账号数。 */
  cursorAccounts: number;
}

export function setupProgress({ gateway, cursorAccounts }: SetupFacts): Record<SetupStepId, boolean> {
  const channels = gateway?.channels ?? [];
  return {
    gateway: Boolean(gateway?.running),
    // Cursor 的号不进通道，单独数；别的平台的号要挑进通道才算「接上了号源」。
    source: cursorAccounts > 0 || channels.some((c) => (c.members?.length ?? 0) > 0),
    // Cursor 号池有能出凭证的号，也算一条能接请求的通道。
    channel: channels.some((c) => c.ready) || (gateway?.lane?.candidates?.length ?? 0) > 0,
    client: Object.values(gateway?.routes ?? {}).some((r) => Boolean(r?.model?.trim())),
  };
}

/** 第一处没完成的：标成「下一步」。四步都完成了是 null。 */
export function nextSetupStep(done: Record<SetupStepId, boolean>): SetupStepId | null {
  return SETUP_ORDER.find((id) => !done[id]) ?? null;
}
