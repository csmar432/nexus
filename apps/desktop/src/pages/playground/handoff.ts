/**
 * 模型页「试一下」→ 体验页「对话」的交接。
 *
 * 模型页把刚才那次试用写进 sessionStorage（`nexus.playground.handoff`，JSON：`{ model, prompt, reply? }`）
 * 再跳过来；对话工作台挂上来时取走它，分两种接法：
 * - **带着回复**（这句话在这个模型上已经试通了）：把这一轮原样接成一个对话会话
 *   （`playground.seedThread`：一条提问 + 一条回复）并直接打开，输入框留空等用户接着问。
 *   那一轮已经花过一次钱，不该为了让它进上下文再跑一遍。
 * - **只有提示词**：新草稿预选这个模型、提示词填进输入框 —— **不替用户发**，发不发、改不改是用户的事。
 *   接成会话失败也退回这一种：交接里的东西总得有个去处，不能因为建会话没成就丢了。
 *
 * 取完立刻删：这是一次性的交接，刷新或下次进来不该再接一遍。
 *
 * 走 sessionStorage 而不是地址：提示词可能很长、带换行，塞进 hash 既难看又会留在历史里。
 */
export const HANDOFF_KEY = "nexus.playground.handoff";

export interface Handoff {
  model: string;
  prompt: string;
  /** 模型页那边已经拿到的回复（只在「这一句、这个模型」试通时才带）。有它就把这一轮接成会话。 */
  reply?: string;
}

/** 带着回复、能接成一个会话的那种交接。 */
export type SeedableHandoff = Handoff & { reply: string };

/** 形状不对（不是对象、两样都没有）一律当没有：交接失败不该把页面弄坏。 */
export function parseHandoff(raw: string | null): Handoff | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const model = typeof o.model === "string" ? o.model.trim() : "";
  const prompt = typeof o.prompt === "string" ? o.prompt : "";
  if (!model && !prompt.trim()) return null;
  const reply = typeof o.reply === "string" && o.reply.trim() ? o.reply : undefined;
  return reply ? { model, prompt, reply } : { model, prompt };
}

/**
 * 这一份能不能接成会话：模型、提示词、回复三样都得有（Rust 那边缺一样也会拒）。
 * 缺了就按「只有提示词」接，不去撞一个注定失败的请求。
 */
export function canSeed(h: Handoff | null): h is SeedableHandoff {
  return Boolean(h && h.reply && h.model && h.prompt.trim());
}

/** 有没有一份等着取（体验页据此直接落到「对话」）。 */
export function hasHandoff(): boolean {
  try {
    return sessionStorage.getItem(HANDOFF_KEY) != null;
  } catch {
    return false;
  }
}

/** 取走并删掉。 */
export function takeHandoff(): Handoff | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(HANDOFF_KEY);
    if (raw != null) sessionStorage.removeItem(HANDOFF_KEY);
  } catch {
    return null;
  }
  return parseHandoff(raw);
}
