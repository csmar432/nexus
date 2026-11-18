/**
 * `@tauri-apps/api/event` 的浏览器 SSE 实现：
 * 订阅管理端口的 `GET /api/events`，把服务端推送的事件（流式对话、批量刷用量、OAuth 进度）
 * 分发给前端监听器。
 */
export type UnlistenFn = () => void;

type Handler = (e: { payload: unknown }) => void;
const handlers = new Map<string, Set<Handler>>();

let source: EventSource | null = null;

export function startEventStream(): void {
  if (source || typeof EventSource === "undefined") return;
  const es = new EventSource("./api/events", { withCredentials: true });
  es.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as { event?: string; payload?: unknown };
      if (!parsed.event) return;
      for (const h of handlers.get(parsed.event) ?? []) {
        h({ payload: parsed.payload });
      }
    } catch {
      // 忽略格式异常帧
    }
  };
  source = es;
}

export function stopEventStream(): void {
  if (source) {
    source.close();
    source = null;
  }
}

export async function listen<T>(event: string, handler: (e: { payload: T }) => void): Promise<UnlistenFn> {
  startEventStream();
  const set = handlers.get(event) ?? new Set<Handler>();
  set.add(handler as Handler);
  handlers.set(event, set);
  return () => {
    set.delete(handler as Handler);
  };
}
