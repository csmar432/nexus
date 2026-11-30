/**
 * Google Antigravity 的纯函数与用量模型转换。
 *
 * Antigravity 账号配额架构：
 * 1. Ultra 档位：统一双桶架构（Gemini + Claude & GPT），其中 Gemini 桶涵盖常规 Gemini 2.5 / 3
 *    以及 Argon、Carbon 等次世代前沿旗舰模型；
 * 2. Pro 等其他档位：
 *    - 部分账号拥有独立的「Gemini 4 Argon」配额桶，呈现为三桶（Gemini + Claude & GPT + Gemini 4 Argon）；
 *    - 部分账号未开放或停用 Argon（上游返回 `-disabled` 占位符），呈现为常规双桶（Gemini + Claude & GPT）。
 */
import type { AntigravityUsage } from "../../ipc/types";
import { googleTier, tierClass } from "../../ui/tier";

export interface QuotaLimitItem {
  name: string;
  percentRemaining: number;
  resetsInText: string | null;
  tone: "ok" | "warn" | "bad";
}

export interface AntigravityCategoryQuota {
  category: "argon" | "gemini" | "claude_gpt";
  title: string;
  tag?: string;
  hasFrontier?: boolean;
  items: QuotaLimitItem[];
}

/** 是否为 Ultra 最高档账号。 */
export function isUltraTier(tier?: string | null): boolean {
  if (!tier) return false;
  const lower = tier.toLowerCase();
  return lower === "ultra" || lower.includes("ultra") || lower.includes("helium");
}

export function parseAntigravityCategories(
  usage: AntigravityUsage | null | undefined,
): AntigravityCategoryQuota[] {
  const isUltra = isUltraTier(usage?.tier) || isUltraTier(usage?.tierName);
  const buckets = usage?.modelBuckets ?? [];

  const groups = usage?.quotaGroups ?? [];
  if (groups.length > 0) {
    const out: AntigravityCategoryQuota[] = [];
    for (const group of groups) {
      const name = group.displayName.toLowerCase();
      let category: AntigravityCategoryQuota["category"];
      let title: string;
      let tag: string | undefined;

      if (name.includes("argon")) {
        // Ultra 账号统一为双桶，Argon 算入 Gemini 桶中，不重复出孤立桶；
        // Pro 等其他档位若上游下发了单独的 Argon 分组，则作为单独的第三桶。
        if (isUltra) {
          continue;
        }
        category = "argon";
        title = "Gemini 4 Argon";
      } else if (name.includes("gemini")) {
        category = "gemini";
        title = "Gemini";
        // 只有 Ultra 账号的 Gemini 桶集成了 Argon / Carbon
        if (isUltra) {
          tag = "含 Argon / Carbon";
        }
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
      if (items.length > 0) {
        out.push({
          category,
          title,
          tag,
          hasFrontier: isUltra && category === "gemini" ? true : category === "argon",
          items,
        });
      }
    }
    return out;
  }

  // 1. 对于 Ultra 账号：统一双桶架构（Gemini + Claude & GPT）
  //    所有 Gemini、Argon、Carbon 模型统一合并入 Gemini 桶
  if (isUltra) {
    const geminiBuckets = buckets.filter((b) => {
      const id = b.modelId.toLowerCase();
      return (id.startsWith("gemini-") || id.startsWith("carbon") || id.startsWith("argon")) && !id.includes("disabled");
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
        tag: "含 Argon / Carbon",
        hasFrontier: true,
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
    return out;
  }

  // 2. 非 Ultra 档位（如 Pro）：
  //    - 有些 Pro 包含 Argon 单独一个桶（在 modelBuckets 中有有效的非 disabled 的 Argon 模型）；
  //    - 有些 Pro 是双桶（无 Argon 或 disabled）。
  const argonBuckets = buckets.filter((b) => isArgonModel(b.modelId));
  const argonActive = argonBuckets.length > 0
    ? argonBuckets.reduce((prev, curr) => (curr.remainingFraction < prev.remainingFraction ? curr : prev))
    : null;

  // Gemini Models: 匹配所有以 gemini- 开头但不含 argon/carbon 的模型桶
  const geminiBuckets = buckets.filter((b) => {
    const id = b.modelId.toLowerCase();
    return id.startsWith("gemini-") && !id.includes("argon") && !id.includes("carbon");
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

  // Claude & GPT models: 匹配 claude- 或 gpt- 开头的模型桶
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
      hasFrontier: true,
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

/**
 * 这个模型 id 是不是前沿旗舰模型（Argon / Carbon / Neon / Hydrogen / Claude 5.5 等）。
 * 过滤掉上游返回的 `-disabled` 占位符。
 */
export function isFrontierModel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  if (id.includes("disabled")) return false;
  return (
    id.includes("argon") ||
    id.includes("carbon") ||
    id.includes("neon") ||
    id.includes("hydrogen") ||
    id.includes("claude-opus-5-5") ||
    id.includes("claude-sonnet-5-5")
  );
}

/**
 * 这个模型 id 是不是一份**真的** Argon 配额。
 *
 * 上游对没有权限的号也会在目录里摆一条 Argon，名字写成 `gemini-4-argon-disabled`：名字里有 `argon`，
 * 但它不是额度，是一句「这个号没有」。卡片和抽屉原来头上那枚「Argon 4」小标就是这么来的 —— 10 个号
 * 张张都挂着，其中 4 个其实没有权限。小标已经撤掉（有权限的号，卡上本来就有一整组「Gemini 4 Argon」
 * 的额度条，比一枚「有权限」说得多）；这个判断只留给分组用。
 */
export function isArgonModel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  return id.includes("argon") && !id.includes("disabled");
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
 * 卡片和抽屉共用的用量行。按 Gemini、Claude & GPT 分组（Ultra 拥有 Argon / Carbon 等前沿模型），百分比是已用，不是剩余。
 *
 * 窗口的说法和 ChatGPT 一样是「5 小时 / 7 天」（不写 Weekly / 5h），组内也是短窗口在前：
 * 先回答「眼下还能不能用」，再说这一周。
 */
export function antigravityQuotaRows(usage: AntigravityUsage | null | undefined) {
  const isUltra = isUltraTier(usage?.tier) || isUltraTier(usage?.tierName);
  return parseAntigravityCategories(usage).flatMap((group, gIdx) => {
    // 只有 Ultra 档位的 Gemini 桶才标注「含 Argon / Carbon」，
    // 因为 Pro 档位若有 Argon 则单独列为第三桶，若无 Argon 则为纯双桶。
    const isGeminiFrontier = isUltra && group.category === "gemini";
    const groupTag = isGeminiFrontier ? "含 Argon / Carbon" : group.tag;
    return [...group.items]
      .sort((x, y) => Number(x.name === "Weekly") - Number(y.name === "Weekly"))
      .map((item) => {
        const windowLabel = item.name === "Weekly" ? "7 天" : "5 小时";
        const hintPrefix = isGeminiFrontier ? `${group.title}（含 Argon / Carbon）` : group.title;
        return {
          key: `${group.category}-${gIdx}-${item.name}`,
          group: group.title,
          groupTag,
          label: windowLabel,
          hint: item.resetsInText ? `${hintPrefix} · ${windowLabel} · ${item.resetsInText}` : `${hintPrefix} · ${windowLabel}`,
          percent: Math.max(0, Math.min(100, Math.round(100 - item.percentRemaining))),
          resetText: item.resetsInText,
        };
      });
  });
}

/** 档位徽章的样式类，档位见 `ui/tier`。读不到档位时是中性的（标签写「Google AI 订阅」）。 */
export function planClassName(tier?: string | null): string {
  return tierClass(googleTier(tier));
}
