/**
 * 网关开关的唯一入口 + 一个「网关变了」的广播。
 *
 * 以前侧栏底座、概览、接入、试一下各自调 `gateway.start()`，谁开的谁知道，别的地方要等下次
 * 轮询（而网关停着时概览根本不轮询）才看得到 —— 在底座上开了网关，概览还写着「已停止」。
 * 现在都走 `setGatewayRunning`：开 / 关完广播一声，所有 `useRelay` 和底座立即重读。
 * 失败不吞：抛给调用方，调用方用 toast 说出来。
 */
import { gateway as gatewayApi } from "../ipc/api";
import type { GatewayStatus } from "../ipc/types";

type Listener = (status?: GatewayStatus) => void;
const listeners = new Set<Listener>();

export function onGatewayChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 网关状态、口令、端口、路由有变时调一下（开关、保存设置、换口令之后）。 */
export function gatewayChanged(status?: GatewayStatus) {
  for (const fn of [...listeners]) fn(status);
}

export async function setGatewayRunning(next: boolean): Promise<GatewayStatus> {
  let status: GatewayStatus | undefined;
  try {
    status = await (next ? gatewayApi.start() : gatewayApi.stop());
    return status;
  } finally {
    gatewayChanged(status);
  }
}
