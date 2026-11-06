/**
 * 工作台三根柱子怎么分宽度：会话栏、对话、artifact 预览。纯函数，好测。
 *
 * 预览一打开，眼睛就在它上面：网页要按接近桌面的宽度排、代码一行别折成三行，所以预览栏
 * 默认 clamp(380px, 38vw, 680px)，至少 380。对话让到至少 320 —— 一句话还读得顺，
 * 输入框的发送键也不掉到第二排。
 *
 * 窗口不到 1400、预览又开着时，会话栏整列收起（0 宽，不留图标轨）：对话顶栏最左边一枚
 * 「显示会话」，点了列表以浮层盖在对话左侧，不挤布局。以前收成 48px 的图标轨，省下的宽度
 * 救不了预览栏 —— 940 的最小窗里它只剩 256，拖柄也藏了，代码和网页都没法看。
 *
 * 空间不够时先压对话，压到 320 为止；再不够，预览栏才低于 380。
 * 940 的最小窗：724（去掉应用侧栏）− 320 = 404，预览栏默认 380、最多拖到 404。
 * 拖柄在任何宽度下都在；上下限挤成一个数时，拖不动就是拖不动。
 */
export const MAIN_MIN = 320;
export const ART_MIN = 380;
export const ART_MAX = 680;
/** 展开的会话栏宽度（与 playground.css 的 `.pg.has-art` 一致）。 */
export const RAIL_FULL = 256;
/** 窗口比这窄、预览又开着时，会话栏整列收起。 */
export const COMPACT_BELOW = 1400;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** 预览开着时，会话栏收不收：只看窗口宽度。收起就是 0 宽（与 `.pg.is-compact` 一致）。 */
export function railCollapsed(viewport: number): boolean {
  return viewport < COMPACT_BELOW;
}

/** 没拖过时的默认宽度：clamp(380px, 38vw, 680px)。 */
export function defaultArtWidth(viewport: number): number {
  return clamp(Math.round(viewport * 0.38), ART_MIN, ART_MAX);
}

/**
 * 拖动的上下限。`available` 是对话 + 预览共用的宽度（工作台去掉会话栏）。
 * 上限给对话留够 320；窗口窄到上限低于 380 时，下限跟着降到上限 —— 对话不再让。
 */
export function artRange(available: number): { min: number; max: number } {
  const max = Math.min(ART_MAX, Math.max(0, Math.floor(available - MAIN_MIN)));
  return { min: Math.min(ART_MIN, max), max };
}

/**
 * 预览栏此刻该多宽。`pref` 是用户拖出来的（null = 没拖过，用默认）；记下的宽度也先夹回
 * [380, 680]（旧版本记过更窄的）。`available` 还没量到（0）时先按想要的画，量到之后再收。
 */
export function artWidth(pref: number | null, viewport: number, available: number): number {
  const want = clamp(pref ?? defaultArtWidth(viewport), ART_MIN, ART_MAX);
  if (available <= 0) return want;
  return Math.min(want, artRange(available).max);
}

/**
 * 预览开着时三根柱子各多宽，以及预览栏能拖的范围。工作台只调这一个。
 * `pgWidth` 是工作台的宽度（窗口 − 应用侧栏），还没量到时是 0：那会儿 main 记 0、范围给满。
 */
export function artLayout(
  pgWidth: number,
  viewport: number,
  pref: number | null,
): { rail: number; main: number; art: number; range: { min: number; max: number } } {
  const rail = railCollapsed(viewport) ? 0 : RAIL_FULL;
  const available = pgWidth > 0 ? Math.max(0, pgWidth - rail) : 0;
  const art = artWidth(pref, viewport, available);
  if (available <= 0) return { rail, main: 0, art, range: { min: ART_MIN, max: ART_MAX } };
  return { rail, main: available - art, art, range: artRange(available) };
}
