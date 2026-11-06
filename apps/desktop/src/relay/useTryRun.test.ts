import { describe, expect, it } from "vitest";
import { durationParts, runStats, type Run } from "./useTryRun";

const base: Run = { id: "r1", model: "cursor/auto", prompt: "hi", startedAt: 1_000, text: "", thinking: "" };

describe("runStats", () => {
  it("has nothing to say while the run is still going", () => {
    expect(runStats(null)).toBeNull();
    expect(runStats({ ...base, firstTextAt: 1_400 })).toBeNull();
  });

  it("times 首字 to the first answer character, not the first thinking frame", () => {
    // 思考 0.5 秒时就开始流了，正文 0.88 秒才到：首字是 880。
    const run: Run = { ...base, thinking: "想一想", text: "我是…", firstTextAt: 1_880, endedAt: 2_800 };
    expect(runStats(run)).toEqual({ totalMs: 1_800, ttftMs: 880 });
  });

  it("leaves 首字 empty when no answer text ever arrived", () => {
    expect(runStats({ ...base, failed: "网关没开。", endedAt: 1_012 })).toEqual({ totalMs: 12, ttftMs: null });
  });
});

describe("durationParts", () => {
  it("writes ms under a second and seconds with one decimal from there", () => {
    expect(durationParts(510)).toEqual({ value: "510", unit: "ms" });
    expect(durationParts(1_800)).toEqual({ value: "1.8", unit: "s" });
    expect(durationParts(999.6)).toEqual({ value: "1.0", unit: "s" });
    expect(durationParts(72_400)).toEqual({ value: "72.4", unit: "s" });
  });
});
