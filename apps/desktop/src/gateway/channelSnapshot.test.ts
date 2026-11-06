/**
 * 钉住界面对 `GatewayStatus` 形状的依赖：通道从 `status.channels` 来，不再有按平台写死的字段。
 * （原来挂在已删掉的网关页 `GatewayPage.test.ts` 下，测的一直是这里的 `channelSummary`。）
 */
import { describe, expect, it } from "vitest";
import { channelSummary } from "./channels";
import type { GatewayStatus } from "../ipc/types";

const base: GatewayStatus = {
  running: null,
  settings: { port: 8787, autostart: false, forceModel: null, defaultChannel: "cursor" },
  restartNeeded: false,
  apiKeySet: true,
  channels: [
    {
      id: "chatgpt",
      platform: "chatgpt",
      label: "ChatGPT",
      vendor: "openai",
      members: [],
      ready: false,
      mediaReady: false,
      lane: { current: null, candidates: [], missing: [], available: [] },
      chatModels: ["gpt-5.6-sol"],
      imageModels: ["gpt-image-2"],
      videoModels: [],
      prefixes: ["chatgpt/"],
    },
  ],
  mediaJobs: [],
  routes: {},
  lane: { current: null, candidates: [], missing: [], available: [] },
};

describe("GatewayStatus.channels", () => {
  it("summarises the ChatGPT channel from the snapshot", () => {
    const s = channelSummary(base.channels[0]!);
    expect(s.tone).toBe("default");
    expect(s.text).toContain("chatgpt/");
  });
});
