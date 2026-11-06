/**
 * Google Antigravity 的纯函数与用量模型转换。
 *
 * Antigravity 在客户端按模型族分配各自独立的配额：
 * 1. Gemini：Gemini 2.5 / 3 系列共用一份；
 * 2. Claude & GPT：Claude Sonnet / Opus 与 GPT 模型共用一份；
 * 3. Gemini 4 Argon：部分旗舰 / 内测账号单独有一份 Argon 4 的用量桶。
 */
import type { AntigravityUsage } from "../../ipc/types";

export interface QuotaLimitItem {
  name: string;
  percentRemaining: number;
  resetsInText: string | null;
  tone: "ok" | "warn" | "bad";
}

export interface AntigravityCategoryQuota {
  category: "argon" | "gemini" | "claude_gpt";
  title: string;
  items: QuotaLimitItem[];
}

export function parseAntigravityCategories(
  usage: AntigravityUsage | null | undefined,
): AntigravityCategoryQuota[] {
  const groups = usage?.quotaGroups ?? [];
  if (groups.length > 0) {
    return groups.flatMap((group) => {
      const name = group.displayName.toLowerCase();
      let category: AntigravityCategoryQuota["category"];
      let title: string;
      if (name.includes("argon")) {
        category = "argon";
        title = "Gemini 4 Argon";
      } else if (name.includes("gemini")) {
        category = "gemini";
        title = "Gemini";
      } else {
        category = "claude_gpt";
        title = "Claude & GPT";
      }

      const items = group.buckets.flatMap((bucket) => {
        const window = bucket.window.toLowerCase();
        const weekly = window.includes("week") || window.includes("7d");
        const fiveHour = window.includes("5h") || window.includes("5-h") || window === "5";
        if (!weekly && !fiveHour) return [];
        const percentRemaining = Math.max(0, Math.min(100, Math.round(bucket.remainingFraction * 100)));
        return [
          {
            name: weekly ? "Weekly" : "5h",
            percentRemaining,
            resetsInText: formatTimeUntilShort(bucket.resetTime),
            tone: toneOf(percentRemaining),
          },
        ];
      });
      if (items.length === 0) return [];
      return [{ category, title, items }];
    });
  }

  const buckets = usage?.modelBuckets ?? [];

  // 1. Argon 4 Models: 匹配以 gemini-4-argon 开头的模型桶
  const argonBuckets = buckets.filter((b) => b.modelId.toLowerCase().includes("argon"));
  const argonActive = argonBuckets.length > 0
    ? argonBuckets.reduce((prev, curr) => (curr.remainingFraction < prev.remainingFraction ? curr : prev))
    : null;

  // 2. Gemini Models: 匹配所有以 gemini- 开头但不含 argon 的模型桶
  const geminiBuckets = buckets.filter((b) => {
    const id = b.modelId.toLowerCase();
    return id.startsWith("gemini-") && !id.includes("argon");
  });
  const geminiActive = geminiBuckets.length > 0
    ? geminiBuckets.reduce((prev, curr) => (curr.remainingFraction < prev.remainingFraction ? curr : prev))
    : null;

  const gemini5hPct = geminiActive
    ? Math.round(geminiActive.remainingFraction * 100)
    : (usage?.percentRemaining != null ? Math.round(usage.percentRemaining) : 100);

  const gemini5hReset = geminiActive?.resetTime
    ? formatTimeUntilShort(geminiActive.resetTime)
    : formatTimeUntilShort(usage?.resetsAt);

  // 3. Claude & GPT models: 匹配 claude- 或 gpt- 开头的模型桶
  const claudeGptBuckets = buckets.filter((b) => {
    const id = b.modelId.toLowerCase();
    return id.startsWith("claude-") || id.startsWith("gpt-");
  });

  const claudeGptActive = claudeGptBuckets.length > 0
    ? claudeGptBuckets.reduce((prev, curr) => (curr.remainingFraction < prev.remainingFraction ? curr : prev))
    : null;

  const claudeGpt5hPct = claudeGptActive
    ? Math.round(claudeGptActive.remainingFraction * 100)
    : 100;

  const claudeGpt5hReset = claudeGptActive?.resetTime
    ? formatTimeUntilShort(claudeGptActive.resetTime)
    : null;

  const out: AntigravityCategoryQuota[] = [];
  if (geminiActive || usage?.percentRemaining != null) {
    out.push({
      category: "gemini",
      title: "Gemini",
      items: [
        {
          name: "5h",
          percentRemaining: Math.max(0, Math.min(100, gemini5hPct)),
          resetsInText: gemini5hReset,
          tone: toneOf(gemini5hPct),
        },
      ],
    });
  }
  if (claudeGptActive) {
    out.push({
      category: "claude_gpt",
      title: "Claude & GPT",
      items: [
        {
          name: "5h",
          percentRemaining: Math.max(0, Math.min(100, claudeGpt5hPct)),
          resetsInText: claudeGpt5hReset,
          tone: toneOf(claudeGpt5hPct),
        },
      ],
    });
  }
  if (argonActive) {
    const argonPct = Math.round(argonActive.remainingFraction * 100);
    out.push({
      category: "argon",
      title: "Gemini 4 Argon",
      items: [
        {
          name: "5h",
          percentRemaining: Math.max(0, Math.min(100, argonPct)),
          resetsInText: formatTimeUntilShort(argonActive.resetTime),
          tone: toneOf(argonPct),
        },
      ],
    });
  }
  return out;
}

function toneOf(pct: number): "ok" | "warn" | "bad" {
  if (pct <= 10) return "bad";
  if (pct <= 30) return "warn";
  return "ok";
}

export function formatTimeUntilShort(resetTimeIso?: string | null): string | null {
  if (!resetTimeIso) return null;
  const ts = Date.parse(resetTimeIso);
  if (!Number.isFinite(ts)) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return "已就绪";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} 分钟后重置`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} 小时后重置`;
  return `${Math.floor(hours / 24)} 天后重置`;
}

/** 账号是否具备 Gemini 4 Argon 前沿模型权限。 */
export function hasArgon4Access(usage: AntigravityUsage | null | undefined): boolean {
  if (!usage) return false;
  if (usage.quotaGroups?.some((g) => g.displayName.toLowerCase().includes("argon"))) {
    return true;
  }
  if (usage.modelBuckets?.some((b) => b.modelId.toLowerCase().includes("argon"))) {
    return true;
  }
  return false;
}

export function formatTierLabel(tier?: string | null): string {
  if (!tier) return "Google AI 订阅";
  const lower = tier.toLowerCase();
  if (lower === "ultra" || lower.includes("ultra") || lower.includes("helium")) return "Google AI Ultra";
  if (lower === "pro" || lower.includes("pro") || lower.includes("premium") || lower.includes("advanced")) {
    return "Google AI Pro";
  }
  if (lower === "free" || lower.includes("free") || lower.includes("starter")) return "免费体验版";
  return tier;
}

/**
 * 卡片和抽屉共用的用量行。按 Gemini、Claude & GPT、Gemini 4 Argon 分组，百分比是已用，不是剩余。
 *
 * 窗口的说法和 ChatGPT 一样是「5 小时 / 7 天」（不写 Weekly / 5h），组内也是短窗口在前：
 * 先回答「眼下还能不能用」，再说这一周。
 */
export function antigravityQuotaRows(usage: AntigravityUsage | null | undefined) {
  return parseAntigravityCategories(usage).flatMap((group, gIdx) =>
    [...group.items].sort((x, y) => Number(x.name === "Weekly") - Number(y.name === "Weekly")).map((item) => {
      const windowLabel = item.name === "Weekly" ? "7 天" : "5 小时";
      return {
        key: `${group.category}-${gIdx}-${item.name}`,
        group: group.title,
        label: windowLabel,
        hint: item.resetsInText ? `${group.title} · ${windowLabel} · ${item.resetsInText}` : `${group.title} · ${windowLabel}`,
        percent: Math.max(0, Math.min(100, Math.round(100 - item.percentRemaining))),
        resetText: item.resetsInText,
      };
    }),
  );
}

export function planClassName(tier?: string | null): string {
  if (!tier) return "plan plan-pro";
  const lower = tier.toLowerCase();
  if (lower.includes("ultra")) return "plan plan-team";
  if (lower.includes("free")) return "plan plan-free";
  return "plan plan-pro";
}
