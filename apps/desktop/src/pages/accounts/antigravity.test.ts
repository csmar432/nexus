import { describe, expect, it } from "vitest";
import type { AntigravityUsage } from "../../ipc/types";
import {
  antigravityQuotaRows,
  formatTierLabel,
  formatTimeUntilShort,
  isArgonModel,
  isFrontierModel,
  isUltraTier,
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

  it("identifies ultra tiers and frontier models (Argon, Carbon)", () => {
    expect(isUltraTier("ultra")).toBe(true);
    expect(isUltraTier("Google AI Ultra")).toBe(true);
    expect(isUltraTier("helium")).toBe(true);
    expect(isUltraTier("pro")).toBe(false);
    expect(isUltraTier(null)).toBe(false);

    expect(isFrontierModel("gemini-4-argon")).toBe(true);
    expect(isFrontierModel("gemini-4-argon-thinking")).toBe(true);
    expect(isFrontierModel("gemini-4-carbon")).toBe(true);
    expect(isFrontierModel("gemini-4-carbon-thinking")).toBe(true);
    expect(isFrontierModel("gemini-4-argon-disabled")).toBe(false);
    expect(isFrontierModel("gemini-4-carbon-disabled")).toBe(false);
    expect(isFrontierModel("gemini-3.8-flash-high")).toBe(false);
  });

  it("handles Ultra accounts with strictly two quota buckets (Gemini & Claude/GPT), where Gemini covers Argon and Carbon", () => {
    const ultraUsage: AntigravityUsage = {
      tier: "Google AI Ultra",
      tierName: "Google AI Ultra",
      modelBuckets: [
        {
          modelId: "gemini-4-carbon",
          displayName: "Gemini 4 Carbon",
          remainingFraction: 0.85,
          percentRemaining: 85,
          percentUsed: 15,
        },
        {
          modelId: "gemini-4-argon",
          displayName: "Gemini 4 Argon",
          remainingFraction: 0.85,
          percentRemaining: 85,
          percentUsed: 15,
        },
        {
          modelId: "gemini-3.8-flash-high",
          displayName: "Gemini 3.8 Flash",
          remainingFraction: 0.85,
          percentRemaining: 85,
          percentUsed: 15,
        },
        {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude 3.7 Sonnet",
          remainingFraction: 0.7,
          percentRemaining: 70,
          percentUsed: 30,
        },
      ],
    };

    const categories = parseAntigravityCategories(ultraUsage);
    expect(categories).toHaveLength(2);
    expect(categories[0]!.category).toBe("gemini");
    expect(categories[0]!.title).toBe("Gemini");
    expect(categories[0]!.tag).toBe("含 Argon / Carbon");
    expect(categories[0]!.hasFrontier).toBe(true);

    expect(categories[1]!.category).toBe("claude_gpt");
    expect(categories[1]!.title).toBe("Claude & GPT");

    const rows = antigravityQuotaRows(ultraUsage);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.group).toBe("Gemini");
    expect(rows[0]!.groupTag).toBe("含 Argon / Carbon");
    expect(rows[0]!.hint).toContain("含 Argon / Carbon");
    expect(rows[1]!.group).toBe("Claude & GPT");
  });

  it("handles Pro accounts correctly: some are 2 buckets, some have Argon in an independent 3rd bucket", () => {
    // Pro 情况 A: 包含 Argon 独立单桶（3 个桶）
    const proWithArgon: AntigravityUsage = {
      tier: "Google AI Pro",
      tierName: "Google AI Pro",
      modelBuckets: [
        {
          modelId: "gemini-3.8-flash-high",
          displayName: "Gemini 3.8 Flash",
          remainingFraction: 0.9,
          percentRemaining: 90,
          percentUsed: 10,
        },
        {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude 3.7 Sonnet",
          remainingFraction: 0.8,
          percentRemaining: 80,
          percentUsed: 20,
        },
        {
          modelId: "gemini-4-argon-high",
          displayName: "Gemini 4 Argon",
          remainingFraction: 0.5,
          percentRemaining: 50,
          percentUsed: 50,
        },
      ],
    };

    const categoriesA = parseAntigravityCategories(proWithArgon);
    expect(categoriesA).toHaveLength(3);
    expect(categoriesA[0]!.title).toBe("Gemini");
    // Pro 的常规 Gemini 桶不挂「含 Argon / Carbon」标
    expect(categoriesA[0]!.tag).toBeUndefined();
    expect(categoriesA[1]!.title).toBe("Claude & GPT");
    // 第三个桶是独立的 Argon 桶
    expect(categoriesA[2]!.title).toBe("Gemini 4 Argon");
    expect(categoriesA[2]!.category).toBe("argon");

    const rowsA = antigravityQuotaRows(proWithArgon);
    expect(rowsA).toHaveLength(3);
    expect(rowsA.map((r) => r.group)).toEqual(["Gemini", "Claude & GPT", "Gemini 4 Argon"]);
    expect(rowsA[0]!.groupTag).toBeUndefined();

    // Pro 情况 B: 不含 Argon（或为 disabled 占位符），呈现为标准双桶（2 个桶）
    const proWithoutArgon: AntigravityUsage = {
      tier: "Google AI Pro",
      tierName: "Google AI Pro",
      modelBuckets: [
        {
          modelId: "gemini-3.8-flash-high",
          displayName: "Gemini 3.8 Flash",
          remainingFraction: 0.9,
          percentRemaining: 90,
          percentUsed: 10,
        },
        {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude 3.7 Sonnet",
          remainingFraction: 0.8,
          percentRemaining: 80,
          percentUsed: 20,
        },
        {
          modelId: "gemini-4-argon-disabled",
          displayName: "Gemini 4 Argon",
          remainingFraction: 1.0,
          percentRemaining: 100,
          percentUsed: 0,
        },
      ],
    };

    const categoriesB = parseAntigravityCategories(proWithoutArgon);
    expect(categoriesB).toHaveLength(2);
    expect(categoriesB[0]!.title).toBe("Gemini");
    expect(categoriesB[0]!.tag).toBeUndefined();
    expect(categoriesB[1]!.title).toBe("Claude & GPT");

    const rowsB = antigravityQuotaRows(proWithoutArgon);
    expect(rowsB).toHaveLength(2);
    expect(rowsB.map((r) => r.group)).toEqual(["Gemini", "Claude & GPT"]);
  });
});
