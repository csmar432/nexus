import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSnapshot, GatewayStatus } from "../../ipc/types";

const api = vi.hoisted(() => ({
  createChannel: vi.fn(),
  setAccountChannels: vi.fn(),
  deleteChannel: vi.fn(),
  status: vi.fn(),
}));

vi.mock("../../ipc/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ipc/api")>()),
  gateway: api,
}));

import {
  channelsOfAccount,
  defaultPlacement,
  isCurrentIn,
  NEW_CHANNEL,
  placeAccounts,
  placementOptions,
  undoPlacement,
} from "./channelPlacement";

const EMPTY_LANE = { current: null, candidates: [], missing: [], available: [] };

function channel(id: string, platform: string, members: string[], current?: string): ChannelSnapshot {
  return {
    id,
    platform,
    label: id === "kiro" ? "Kiro" : id,
    vendor: "aws",
    members: members.map((m) => ({ id: m, label: `${m}@x.com` })),
    ready: members.length > 0,
    mediaReady: false,
    lane: {
      ...EMPTY_LANE,
      candidates: members.map((m) => ({
        label: `${m}@x.com`,
        source: "stored",
        pinned: false,
        storedId: m,
        percentUsed: null,
        state: { kind: m === current ? "current" : "ready" },
      })),
    },
    chatModels: [],
    imageModels: [],
    videoModels: [],
    prefixes: [`${id}/`],
  } as ChannelSnapshot;
}

function status(channels: ChannelSnapshot[]): GatewayStatus {
  return {
    running: null,
    settings: { port: 8787, autostart: false, forceModel: null, defaultChannel: "cursor" },
    restartNeeded: false,
    apiKeySet: true,
    channels,
    mediaJobs: [],
    routes: {},
    lane: EMPTY_LANE,
  } as GatewayStatus;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("channelsOfAccount / isCurrentIn", () => {
  const st = status([channel("kiro", "kiro", ["a", "b"], "a"), channel("kiro-work", "kiro", ["b"]), channel("claude", "claude", ["a"])]);

  it("only counts channels of the same platform", () => {
    expect(channelsOfAccount(st, "kiro", "a").map((c) => c.id)).toEqual(["kiro"]);
    expect(channelsOfAccount(st, "kiro", "b").map((c) => c.id)).toEqual(["kiro", "kiro-work"]);
    expect(channelsOfAccount(st, "kiro", "z")).toEqual([]);
    expect(channelsOfAccount(null, "kiro", "a")).toEqual([]);
  });

  it("knows which channel is serving the account right now", () => {
    const [kiro, work] = channelsOfAccount(st, "kiro", "b");
    expect(isCurrentIn(kiro!, "a")).toBe(true);
    expect(isCurrentIn(kiro!, "b")).toBe(false);
    expect(isCurrentIn(work!, "b")).toBe(false);
  });
});

describe("defaultPlacement / placementOptions", () => {
  it("defaults to the first channel, or auto-create when there is none", () => {
    expect(defaultPlacement(status([channel("kiro", "kiro", [])]), "kiro")).toBe("kiro");
    expect(defaultPlacement(status([]), "kiro")).toBe(NEW_CHANNEL);
  });

  it("always offers auto-create as the last option", () => {
    const none = placementOptions(status([]), "kiro", "Kiro");
    expect(none).toEqual([{ value: NEW_CHANNEL, label: "+ 自动新建 Kiro 通道" }]);
    const some = placementOptions(status([channel("kiro", "kiro", ["a"])]), "kiro", "Kiro");
    expect(some.map((o) => o.value)).toEqual(["kiro", NEW_CHANNEL]);
    expect(some[0]!.meta).toBe("kiro/ · 1 个号");
    expect(some[1]!.label).toBe("+ 新建一条 Kiro 通道");
  });
});

describe("placeAccounts", () => {
  it("creates one channel carrying all accounts when asked for a new one", async () => {
    const before = status([channel("kiro", "kiro", ["a"])]);
    const after = status([channel("kiro", "kiro", ["a"]), channel("kiro-2", "kiro", ["b", "c"])]);
    api.createChannel.mockResolvedValue(after);
    const placed = await placeAccounts(before, "kiro", ["b", "c", "b"], NEW_CHANNEL);
    expect(api.createChannel).toHaveBeenCalledWith({ platform: "kiro", members: ["b", "c"] });
    expect(placed).toMatchObject({ channelId: "kiro-2", created: true, already: [] });
  });

  it("adds the target to each account's existing channel set and skips the ones already in", async () => {
    const st = status([channel("kiro", "kiro", ["a"]), channel("kiro-work", "kiro", ["b"])]);
    const next = status([channel("kiro", "kiro", ["a", "b"]), channel("kiro-work", "kiro", ["b"])]);
    api.setAccountChannels.mockResolvedValue(next);
    const placed = await placeAccounts(st, "kiro", ["a", "b"], "kiro");
    // a 已经在 kiro 里，不动；b 原本在 kiro-work，整份换成 [kiro-work, kiro]。
    expect(api.setAccountChannels).toHaveBeenCalledTimes(1);
    expect(api.setAccountChannels).toHaveBeenCalledWith("kiro", "b", ["kiro-work", "kiro"]);
    expect(placed).toMatchObject({ channelId: "kiro", channelLabel: "Kiro", created: false, already: ["a"] });
  });

  it("undo takes out only the accounts this placement added", async () => {
    const after = status([channel("kiro", "kiro", ["a", "b"]), channel("kiro-work", "kiro", ["b"])]);
    api.setAccountChannels.mockResolvedValue(status([channel("kiro", "kiro", ["a"]), channel("kiro-work", "kiro", ["b"])]));
    await undoPlacement("kiro", ["a", "b"], { status: after, channelId: "kiro", channelLabel: "Kiro", created: false, already: ["a"] });
    expect(api.setAccountChannels).toHaveBeenCalledTimes(1);
    expect(api.setAccountChannels).toHaveBeenCalledWith("kiro", "b", ["kiro-work"]);
    expect(api.deleteChannel).not.toHaveBeenCalled();
  });
});
