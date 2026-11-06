import { describe, expect, it } from "vitest";
import { ART_MAX, ART_MIN, artLayout, artRange, artWidth, COMPACT_BELOW, defaultArtWidth, MAIN_MIN, RAIL_FULL, railCollapsed } from "./layout";

/** 应用侧栏 216px：工作台的宽度 = 窗口 − 216。 */
const SIDEBAR = 216;

/** 某个窗口宽度下预览打开时的三根柱子。`pref` = 用户拖出来的宽度（null = 没拖过）。 */
function at(viewport: number, pref: number | null = null) {
  return artLayout(viewport - SIDEBAR, viewport, pref);
}

describe("预览栏默认宽度 clamp(380px, 38vw, 680px)", () => {
  it("按窗口的 38% 走，两头封顶", () => {
    expect(defaultArtWidth(940)).toBe(ART_MIN);
    expect(defaultArtWidth(1240)).toBe(471);
    expect(defaultArtWidth(1400)).toBe(532);
    expect(defaultArtWidth(1600)).toBe(608);
    expect(defaultArtWidth(2400)).toBe(ART_MAX);
  });
});

describe("会话栏：窗口不到 1400 整列收起", () => {
  it("1400 是分界", () => {
    expect(COMPACT_BELOW).toBe(1400);
    for (const vw of [940, 1240, 1399]) expect(railCollapsed(vw)).toBe(true);
    for (const vw of [1400, 1600, 2560]) expect(railCollapsed(vw)).toBe(false);
  });

  it("收起就是 0 宽，不留图标轨；展开是整列 256", () => {
    expect(at(940).rail).toBe(0);
    expect(at(1399).rail).toBe(0);
    expect(at(1400).rail).toBe(RAIL_FULL);
  });
});

describe("没拖过：各档窗口三根柱子多宽", () => {
  it("940 最小窗：预览 380，对话 344", () => {
    expect(at(940)).toMatchObject({ rail: 0, main: 344, art: 380 });
  });

  it("1240 默认窗：预览 471，对话 553", () => {
    expect(at(1240)).toMatchObject({ rail: 0, main: 553, art: 471 });
  });

  it("1400 起会话栏回来：预览 532，对话 396", () => {
    expect(at(1400)).toMatchObject({ rail: RAIL_FULL, main: 396, art: 532 });
  });

  it("1600：预览 608，对话 520", () => {
    expect(at(1600)).toMatchObject({ rail: RAIL_FULL, main: 520, art: 608 });
  });

  it("三根柱子正好铺满工作台", () => {
    for (const vw of [940, 1240, 1399, 1400, 1600, 2560]) {
      const c = at(vw);
      expect(c.rail + c.main + c.art).toBe(vw - SIDEBAR);
    }
  });
});

describe("拖过：记下的宽度照用，先压对话到 320", () => {
  it("940：拖到最宽只到 404，对话正好 320", () => {
    expect(at(940, ART_MAX)).toMatchObject({ main: MAIN_MIN, art: 404 });
    expect(at(940, 390)).toMatchObject({ main: 334, art: 390 });
  });

  it("1240：拖到 680 也放得下，对话 344", () => {
    expect(at(1240, ART_MAX)).toMatchObject({ main: 344, art: ART_MAX });
    expect(at(1240, 400)).toMatchObject({ main: 624, art: 400 });
  });

  it("1400：会话栏占回 256，拖到 680 只给 608", () => {
    expect(at(1400, ART_MAX)).toMatchObject({ main: MAIN_MIN, art: 608 });
    expect(at(1400, 400)).toMatchObject({ main: 528, art: 400 });
  });

  it("1600：拖到 680 照给，对话 448", () => {
    expect(at(1600, ART_MAX)).toMatchObject({ main: 448, art: ART_MAX });
    expect(at(1600, 400)).toMatchObject({ main: 728, art: 400 });
  });

  it("旧版本记下的窄宽度夹回 380", () => {
    expect(at(1240, 300).art).toBe(ART_MIN);
    expect(at(940, 256).art).toBe(ART_MIN);
  });

  it("拖得再宽也不挤占对话；对话没压到 320 之前预览不低于 380", () => {
    for (const vw of [940, 1024, 1240, 1399, 1400, 1600, 1920, 2560]) {
      for (const pref of [null, ART_MIN, 500, ART_MAX]) {
        const c = at(vw, pref);
        expect(c.main).toBeGreaterThanOrEqual(MAIN_MIN);
        expect(c.art >= ART_MIN || c.main === MAIN_MIN).toBe(true);
      }
    }
  });

  it("还没量到宽度时先按想要的画", () => {
    expect(artWidth(500, 1240, 0)).toBe(500);
    expect(artWidth(9999, 1240, 0)).toBe(ART_MAX);
    expect(artLayout(0, 1240, null)).toMatchObject({ main: 0, art: 471, range: { min: ART_MIN, max: ART_MAX } });
  });
});

describe("拖动的上下限", () => {
  it("宽窗里是 [380, 680]", () => {
    expect(artRange(2000)).toEqual({ min: ART_MIN, max: ART_MAX });
    expect(at(1240).range).toEqual({ min: ART_MIN, max: ART_MAX });
    expect(at(1600).range).toEqual({ min: ART_MIN, max: ART_MAX });
  });

  it("窄窗里上限压到给对话留够 320 为止", () => {
    expect(at(940).range).toEqual({ min: ART_MIN, max: 404 });
    expect(at(1400).range).toEqual({ min: ART_MIN, max: 608 });
  });

  it("再窄，下限跟着降到上限：预览栏这时才低于 380，对话不再让", () => {
    expect(artRange(650)).toEqual({ min: 330, max: 330 });
    expect(artWidth(null, 940, 650)).toBe(330);
    expect(artRange(300)).toEqual({ min: 0, max: 0 });
  });
});
