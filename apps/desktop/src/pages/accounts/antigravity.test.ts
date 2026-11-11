import { describe, expect, it } from "vitest";
import type { AntigravityUsage } from "../../ipc/types";
import {
  antigravityQuotaRows,
  formatTierLabel,
  formatTimeUntilShort,
  isArgonModel,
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

    const rows = antigravityQuotaRows(usage);
    // Keys should all be unique
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("detects real Argon 4 models and ignores -disabled placeholders in modelBuckets", () => {
    expect(isArgonModel("gemini-4-argon-high")).toBe(true);
    expect(isArgonModel("gemini-4-argon-disabled")).toBe(false);

    const withRealArgon: AntigravityUsage = {
      modelBuckets: [
        {
          modelId: "gemini-4-argon-high",
          displayName: "Gemini 4 Argon",
          remainingFraction: 0.8,
          percentRemaining: 80,
          percentUsed: 20,
        },
      ],
    };
    expect(parseAntigravityCategories(withRealArgon).some((c) => c.category === "argon")).toBe(true);

    const withDisabledArgon: AntigravityUsage = {
      modelBuckets: [
        {
          modelId: "gemini-4-argon-disabled",
          displayName: "Gemini 4 Argon",
          remainingFraction: 1.0,
          percentRemaining: 100,
          percentUsed: 0,
        },
      ],
    };
    expect(parseAntigravityCategories(withDisabledArgon).some((c) => c.category === "argon")).toBe(false);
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
