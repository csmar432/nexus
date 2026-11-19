/**
 * 中转 API 的状态，一次拉齐：本地网关（开没开、几个号）与它的模型目录。
 * 模型广场、接入、概览三页都从这里取，各自决定要哪几样 —— 三页各拉各的，
 * 同一份数据就会在三处长成三个样子。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { gateway as gatewayApi } from "../ipc/api";
import { models, type LocalModel } from "../ipc/models";
import type { GatewayStatus } from "../ipc/types";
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
  /** 拉模型目录（模型广场、接入要；概览不要）。 */
  catalogs?: boolean;
  /** 网关开着时每隔这么久刷一次状态（接力 / 冷却会随请求变）。0 = 不刷。 */
  pollMs?: number;
}

let cachedGateway: GatewayStatus | null = null;
let cachedLocal: LocalModel[] | null = null;

export function useRelay(opts: UseRelayOptions = {}): RelayState {
  const { catalogs = false, pollMs = 0 } = opts;
  const [gateway, setGateway] = useState<GatewayStatus | null>(() => cachedGateway);
  const [local, setLocal] = useState<LocalModel[] | null>(() => cachedLocal);
  const [loading, setLoading] = useState(() => !cachedGateway);

  const reloadLocal = useCallback(async () => {
    const [g, l] = await Promise.allSettled([gatewayApi.status(), catalogs ? models.local() : Promise.resolve(null)]);
    if (g.status === "fulfilled" && g.value) {
      cachedGateway = g.value;
      setGateway(g.value);
    }
    if (catalogs && l.status === "fulfilled" && l.value) {
      cachedLocal = l.value;
      setLocal(l.value);
    }
  }, [catalogs]);

  const reload = useCallback(async () => {
    await reloadLocal();
    setLoading(false);
  }, [reloadLocal]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 别处开关了网关（侧栏底座、试一下、接入页），这里立刻重读，不等下一轮轮询。
  useEffect(() => onGatewayChanged(() => void reloadLocal()), [reloadLocal]);

  useEffect(() => {
    if (!pollMs || !gateway?.running) return;
    const t = window.setInterval(() => void reloadLocal(), pollMs);
    return () => window.clearInterval(t);
  }, [pollMs, gateway?.running, reloadLocal]);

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
