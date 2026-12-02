/**
 * 中转 API 的状态，一次拉齐：本地网关（开没开、几个号）与它的模型目录。
 * 模型广场、接入、概览三页都从这里取，各自决定要哪几样 —— 三页各拉各的，
 * 同一份数据就会在三处长成三个样子。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gateway as gatewayApi } from "../ipc/api";
import { models, type LocalModel } from "../ipc/models";
import type { GatewayStatus } from "../ipc/types";
import { pollWhileVisible } from "../ui/pollWhileVisible";
import { onGatewayChanged } from "./gatewayBus";

export interface RelayState {
  gateway: GatewayStatus | null;
  local: LocalModel[] | null;
  /** 首轮还没回来。 */
  loading: boolean;
  reload: () => Promise<void>;
  /** 本地网关此刻能不能接请求：开着且至少一个候选号。 */
  localReady: boolean;
}

export interface UseRelayOptions {
  /** 拉模型目录（模型广场、接入和概览要）。 */
  catalogs?: boolean;
  /** 窗口可见时更新。停机也要发现其他客户端开启了网关；0 表示只随操作和切回窗口刷新。 */
  pollMs?: number;
}

let cachedGateway: GatewayStatus | null = null;
let cachedLocal: LocalModel[] | null = null;

export function useRelay(opts: UseRelayOptions = {}): RelayState {
  const { catalogs = false, pollMs = 0 } = opts;
  const [gateway, setGateway] = useState<GatewayStatus | null>(() => cachedGateway);
  const [local, setLocal] = useState<LocalModel[] | null>(() => cachedLocal);
  const [loading, setLoading] = useState(() => !cachedGateway);

  const latest = useRef(0);
  const refresh = useCallback(async (confirmed?: GatewayStatus) => {
    const version = ++latest.current;
    function updateStatus(status: GatewayStatus) {
      if (version !== latest.current) return;
      cachedGateway = status;
      setGateway(status);
    }

    // 开关命令本身返回完整状态，可以立刻同步所有开关。
    if (confirmed) updateStatus(confirmed);
    const statusRead = confirmed ? undefined : gatewayApi.status().then(updateStatus);
    const catalogRead = catalogs ? models.local().then((entries) => {
      if (version !== latest.current) return;
      cachedLocal = entries;
      setLocal(entries);
    }) : undefined;
    await Promise.allSettled([statusRead, catalogRead]);
    if (version === latest.current) setLoading(false);
  }, [catalogs]);
  const reload = useCallback(() => refresh(), [refresh]);

  useEffect(() => {
    const stop = pollWhileVisible(reload, pollMs);
    const unsubscribe = onGatewayChanged((status) => {
      if (!document.hidden) void refresh(status);
    });
    return () => {
      latest.current++;
      stop();
      unsubscribe();
    };
  }, [refresh, reload, pollMs]);

  return useMemo<RelayState>(
    () => {
      const hasReadyChannel = Boolean(
        gateway?.lane?.candidates?.length ||
          gateway?.channels?.some((c) => c.ready) ||
          (local && local.length > 0),
      );
      return {
        gateway,
        local,
        loading,
        reload,
        localReady: Boolean(gateway?.running && hasReadyChannel),
      };
    },
    [gateway, local, loading, reload],
  );
}
