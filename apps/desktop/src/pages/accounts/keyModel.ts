/**
 * 供应商表单用到的纯函数与预设。
 *
 * 供应商就是网关通道里的一个「号」：一把 API Key、一个兼容地址、一张模型清单。客户端怎么叫这些模型
 * （Claude Code 的四档、Codex 的一个模型）在「接入」里按客户端配，不存在供应商身上。
 */
import type { ApiFormat, AuthField, GatewayCandidateState, KeyProvider, ProviderPing } from "../../ipc/types";

export type { ApiFormat, AuthField };

export function formatLabel(format: ApiFormat): string {
  switch (format) {
    case "anthropic":
      return "Anthropic";
    case "openai_chat":
      return "OpenAI Chat";
    case "openai_responses":
      return "Responses";
    case "workbuddy":
      return "WorkBuddy";
    case "codearts":
      return "CodeArts";
    case "doubao":
      return "豆包";
  }
}

/** 筛子和下拉里的顺序。 */
export const FORMAT_ORDER: ApiFormat[] = [
  "anthropic",
  "openai_chat",
  "openai_responses",
  "workbuddy",
  "codearts",
  "doubao",
];

/** 下拉里每种格式右边那一小段：网关打的是它哪个路径。 */
export function formatPath(format: ApiFormat): string {
  switch (format) {
    case "anthropic":
      return "/v1/messages";
    case "openai_chat":
      return "/chat/completions";
    case "openai_responses":
      return "/responses";
    case "workbuddy":
      return "/v2/chat/completions";
    case "codearts":
      return "/api/v2/chat/completions";
    case "doubao":
      return "/chat/completion";
  }
}

/** Key 放在哪个请求头里。OpenAI 兼容的两种只认 Bearer，`authField` 只对 Anthropic 有意义。 */
export function authHeaderLabel(format: ApiFormat, auth: AuthField): string {
  if (format === "codearts") return "SDK-HMAC-SHA256 / x-auth-token";
  if (format === "doubao") return "Cookie";
  return format === "anthropic" && auth === "api_key" ? "x-api-key" : "Authorization: Bearer";
}

/** 卡上只放主机名：完整地址在抽屉里。解析不了就原样给。 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** 一次直连测试的结果。只在这次打开应用期间记着，不落盘。 */
export type ProviderPingResult = { ok: true; r: ProviderPing; at: number } | { ok: false; error: string; at: number };

export type ProviderHealth = { tone: "ok" | "warn" | "bad"; text: string } | null;

/** 接力队里这家的处境。「待命」是常态，不标。 */
export function providerHealth(state: GatewayCandidateState | null | undefined): ProviderHealth {
  if (!state) return null;
  switch (state.kind) {
    case "current":
      return { tone: "ok", text: "正在用" };
    case "ready":
      return null;
    case "cooled":
      return { tone: "warn", text: `${state.models.join("、")} 冷却中` };
    case "exhausted":
      return { tone: "bad", text: `${state.reason} · ${Math.max(1, Math.ceil(state.retryInSecs / 60))} 分钟后重试` };
    case "quota_line":
      return { tone: "bad", text: "额度到线" };
  }
}

/**
 * 工具栏状态胶囊的三档，互斥。暂停的排最前（用户自己关的）；「需要处理」是开着却出不了流量的：
 * 直连测试没通，或者网关正因为报错把它晾着。冷却只是某几个模型歇一会儿，不算。
 */
export type ProviderBucket = "ok" | "attention" | "paused";

export function providerBucket(
  p: Pick<KeyProvider, "enabled">,
  state: GatewayCandidateState | null | undefined,
  ping: ProviderPingResult | undefined,
): ProviderBucket {
  if (!p.enabled) return "paused";
  if (ping && !ping.ok) return "attention";
  if (state?.kind === "exhausted" || state?.kind === "quota_line") return "attention";
  return "ok";
}

/** 搜索框：名称、地址、模型 id，不分大小写。 */
export function providerMatches(p: Pick<KeyProvider, "name" | "baseUrl" | "models">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return p.name.toLowerCase().includes(q) || p.baseUrl.toLowerCase().includes(q) || p.models.some((m) => m.toLowerCase().includes(q));
}

/** 地址框下面那句提示：各格式填什么形状的地址。 */
export function baseUrlHint(format: ApiFormat): string {
  if (format === "anthropic") {
    return "根地址，后面会接 /v1/messages。填成 …/v1 也行，会自动去掉。";
  }
  if (format === "workbuddy") {
    return "WorkBuddy 根地址（国际版 https://www.workbuddy.ai，国内版 https://copilot.tencent.com）；凭证填 accessToken 或 token::userId。";
  }
  if (format === "codearts") {
    return "华为云 CodeArts 地址（默认 https://snap-access.cn-north-4.myhuaweicloud.com）；凭证填 ak:sk[:security_token[:auth_token]] 或 JSON。";
  }
  if (format === "doubao") {
    return "豆包网页端根地址（默认 https://www.doubao.com）；凭证填浏览器登录态 Cookie。";
  }
  return "OpenAI SDK 里的 base URL，一般以 /v1 结尾（智谱是 /api/paas/v4）。没写版本段时会补 /v1。";
}

/** 模型清单去空白、去 `[1m]`、去重（大小写不敏感），保留顺序。与 Rust `clean_models` 同一条规则。 */
export function cleanModels(models: string[]): string[] {
  const out: string[] = [];
  for (const raw of models) {
    const id = raw.trim().replace(/\[1m\]$/i, "").trim();
    if (!id || /\s/.test(id)) continue;
    if (out.some((m) => m.toLowerCase() === id.toLowerCase())) continue;
    out.push(id);
  }
  return out;
}

/** 一次粘进来好几个模型（逗号、空格、换行分隔）。 */
export function splitModels(text: string): string[] {
  return cleanModels(text.split(/[\s,，;；]+/));
}

/** 接入页「用它」时预选的模型：清单第一个。 */
export function primaryModel(p: Pick<KeyProvider, "models">): string {
  return p.models[0] ?? "";
}

export interface Preset {
  id: string;
  label: string;
  website: string;
  baseUrl: string;
  format: ApiFormat;
  auth: AuthField;
}

/** 常见的几家。模型清单不预填：各家改名快，点「获取模型列表」从它那里拉最准。 */
export const PRESETS: Preset[] = [
  { id: "custom", label: "自定义", website: "", baseUrl: "", format: "openai_chat", auth: "auth_token" },
  { id: "deepseek", label: "DeepSeek", website: "https://api-docs.deepseek.com", baseUrl: "https://api.deepseek.com/anthropic", format: "anthropic", auth: "auth_token" },
  { id: "kimi", label: "Kimi", website: "https://platform.moonshot.cn", baseUrl: "https://api.moonshot.cn/anthropic", format: "anthropic", auth: "auth_token" },
  { id: "zhipu", label: "智谱 GLM", website: "https://open.bigmodel.cn", baseUrl: "https://open.bigmodel.cn/api/anthropic", format: "anthropic", auth: "auth_token" },
  { id: "openrouter", label: "OpenRouter", website: "https://openrouter.ai", baseUrl: "https://openrouter.ai/api/v1", format: "openai_chat", auth: "auth_token" },
  { id: "siliconflow", label: "硅基流动", website: "https://siliconflow.cn", baseUrl: "https://api.siliconflow.cn/v1", format: "openai_chat", auth: "auth_token" },
  { id: "dashscope", label: "通义千问", website: "https://dashscope.aliyun.com", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", format: "openai_chat", auth: "auth_token" },
  { id: "anthropic", label: "Anthropic", website: "https://docs.anthropic.com", baseUrl: "https://api.anthropic.com", format: "anthropic", auth: "api_key" },
  { id: "openai", label: "OpenAI", website: "https://platform.openai.com", baseUrl: "https://api.openai.com/v1", format: "openai_responses", auth: "auth_token" },
  { id: "workbuddy-intl", label: "WorkBuddy (国际版)", website: "https://www.workbuddy.ai", baseUrl: "https://www.workbuddy.ai", format: "workbuddy", auth: "auth_token" },
  { id: "workbuddy-cn", label: "WorkBuddy (国内版)", website: "https://www.workbuddy.cn", baseUrl: "https://copilot.tencent.com", format: "workbuddy", auth: "auth_token" },
  { id: "codearts", label: "华为云 CodeArts", website: "https://codearts.huaweicloud.com", baseUrl: "https://snap-access.cn-north-4.myhuaweicloud.com", format: "codearts", auth: "auth_token" },
  { id: "doubao", label: "豆包 (Doubao)", website: "https://www.doubao.com", baseUrl: "https://www.doubao.com", format: "doubao", auth: "auth_token" },
];
