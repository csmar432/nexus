/**
 * 网关请求记录的展示规则：状态色、状态码、失败原因的短词。概览的「最近请求」、
 * 请求详情、侧栏的实时请求流都用这一份，同一笔请求在三处说法一样。
 */
import type { UsageRecent } from "../ipc/types";

export type RequestTone = "ok" | "warn" | "bad";

/** 账本里失败那一行的 `kind`（网关 `UpstreamKind::as_str`）→ 一个短词。没见过的原样给。 */
export const REQUEST_REASON: Record<string, string> = {
  auth: "登录失效",
  forbidden: "没有权限",
  quota: "额度用尽",
  rate_limit: "被限流",
  provider: "上游繁忙",
  bad_request: "请求有误",
  model_unsupported: "不支持该模型",
  canceled: "已取消",
  timeout: "超时",
  upstream: "上游出错",
};

export function requestTone(r: UsageRecent): RequestTone {
  return r.ok ? "ok" : r.status === 429 ? "warn" : "bad";
}

export function requestCode(r: UsageRecent): string {
  return r.status ? String(r.status) : r.ok ? "200" : "ERR";
}

export function requestReason(r: UsageRecent): string | null {
  if (r.ok || !r.kind) return null;
  return REQUEST_REASON[r.kind] ?? r.kind;
}

/** 路由出来的真实模型名；和通道名相同（只路由到了通道）时不算。 */
export function requestRouted(r: UsageRecent): string | undefined {
  return r.routed && r.routed.toLowerCase() !== r.channel?.toLowerCase() ? r.routed : undefined;
}
