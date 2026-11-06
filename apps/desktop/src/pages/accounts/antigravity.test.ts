import { describe, expect, it } from "vitest";
import type { AntigravityUsage } from "../../ipc/types";
import {
  antigravityQuotaRows,
  formatTierLabel,
  formatTimeUntilShort,
  hasArgon4Access,
  parseAntigravityCategories,
} from "./antigravity";

describe("antigravity usage & argon parsing", () => {
  it("parses standard Gemini and Claude & GPT quota groups", () => {
    const usage: AntigravityUsage = {
      quotaGroups: [
        {
          displayName: "Gemini",
          buckets: [
            { window: "Weekly", remainingFraction: 1.0, percentRemaining: 100 },
            { window: "5h", remainingFraction: 0.9, percentRemaining: 90 },
          ],
        },
        {
          displayName: "Others",
          buckets: [
            { window: "Weekly", remainingFraction: 0.96, percentRemaining: 96 },
            { window: "5h", remainingFraction: 1.0, percentRemaining: 100 },
          ],
        },
      ],
    };

    const categories = parseAntigravityCategories(usage);
    expect(categories).toHaveLength(2);
    expect(categories[0]!.category).toBe("gemini");
    expect(categories[0]!.title).toBe("Gemini");
    expect(categories[1]!.category).toBe("claude_gpt");
    expect(categories[1]!.title).toBe("Claude & GPT");
    expect(hasArgon4Access(usage)).toBe(false);
  });

  it("labels quota rows like ChatGPT does: 5 小时 before 7 天, percent used", () => {
    const usage: AntigravityUsage = {
      quotaGroups: [
        {
          displayName: "Gemini",
          buckets: [
            { window: "Weekly", remainingFraction: 0.65, percentRemaining: 65 },
            { window: "5h", remainingFraction: 0.85, percentRemaining: 85 },
          ],
        },
      ],
    };

    const rows = antigravityQuotaRows(usage);
    expect(rows.map((r) => r.label)).toEqual(["5 小时", "7 天"]);
    expect(rows.map((r) => r.percent)).toEqual([15, 35]);
    expect(rows.every((r) => r.group === "Gemini")).toBe(true);
  });

  it("accurately isolates Gemini 4 Argon without duplicating Gemini", () => {
    const usage: AntigravityUsage = {
      quotaGroups: [
        {
          displayName: "Gemini",
          buckets: [
            { window: "Weekly", remainingFraction: 1.0, percentRemaining: 100 },
            { window: "5h", remainingFraction: 1.0, percentRemaining: 100 },
          ],
        },
        {
          displayName: "Others",
          buckets: [
            { window: "Weekly", remainingFraction: 1.0, percentRemaining: 100 },
            { window: "5h", remainingFraction: 1.0, percentRemaining: 100 },
          ],
        },
        {
          displayName: "Gemini 4 Argon",
          buckets: [
            { window: "Weekly", remainingFraction: 1.0, percentRemaining: 100 },
          ],
        },
      ],
    };

    const categories = parseAntigravityCategories(usage);
    expect(categories).toHaveLength(3);
    expect(categories[0]!.category).toBe("gemini");
    expect(categories[0]!.title).toBe("Gemini");

    expect(categories[1]!.category).toBe("claude_gpt");
    expect(categories[1]!.title).toBe("Claude & GPT");

    expect(categories[2]!.category).toBe("argon");
    expect(categories[2]!.title).toBe("Gemini 4 Argon");
    expect(hasArgon4Access(usage)).toBe(true);

    const rows = antigravityQuotaRows(usage);
    // Keys should all be unique
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("detects Argon 4 access from modelBuckets fallback", () => {
    const usage: AntigravityUsage = {
      modelBuckets: [
        {
          modelId: "gemini-4-argon",
          displayName: "Gemini 4 Argon",
          remainingFraction: 0.8,
          percentRemaining: 80,
          percentUsed: 20,
        },
      ],
    };
    expect(hasArgon4Access(usage)).toBe(true);
  });

  it("formats countdown with '已就绪' when reset time has passed", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(formatTimeUntilShort(past)).toBe("已就绪");

    const futureHour = new Date(Date.now() + 4 * 3600_000).toISOString();
    expect(formatTimeUntilShort(futureHour)).toBe("4 小时后重置");

    const futureDay = new Date(Date.now() + 3 * 86400_000).toISOString();
    expect(formatTimeUntilShort(futureDay)).toBe("3 天后重置");

    expect(formatTimeUntilShort(null)).toBeNull();
  });

  it("formats tier labels cleanly", () => {
    expect(formatTierLabel("TIER_PRO")).toBe("Google AI Pro");
    expect(formatTierLabel("ultra")).toBe("Google AI Ultra");
    expect(formatTierLabel("free")).toBe("免费体验版");
  });
});
