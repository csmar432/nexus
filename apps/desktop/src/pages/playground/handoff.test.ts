import { afterEach, describe, expect, it } from "vitest";
import { canSeed, HANDOFF_KEY, hasHandoff, parseHandoff, takeHandoff } from "./handoff";

afterEach(() => sessionStorage.clear());

describe("parseHandoff", () => {
  it("认 { model, prompt, reply? }", () => {
    expect(parseHandoff(JSON.stringify({ model: " cursor/auto ", prompt: "你好" }))).toEqual({ model: "cursor/auto", prompt: "你好" });
    expect(parseHandoff(JSON.stringify({ model: "m", prompt: "p", reply: "答" }))).toEqual({ model: "m", prompt: "p", reply: "答" });
  });

  it("空白的 reply 当没有；模型和提示词都没有就不算交接", () => {
    expect(parseHandoff(JSON.stringify({ model: "m", prompt: "p", reply: "  " }))).toEqual({ model: "m", prompt: "p" });
    expect(parseHandoff(JSON.stringify({ model: "", prompt: "  " }))).toBeNull();
  });

  it("形状不对一律当没有", () => {
    expect(parseHandoff(null)).toBeNull();
    expect(parseHandoff("{坏的")).toBeNull();
    expect(parseHandoff("[1,2]")).toBeNull();
    expect(parseHandoff('"字符串"')).toBeNull();
    expect(parseHandoff(JSON.stringify({ model: 3, prompt: ["x"] }))).toBeNull();
  });
});

describe("canSeed", () => {
  it("带着回复才把这一轮接成会话", () => {
    expect(canSeed(parseHandoff(JSON.stringify({ model: "cursor/auto", prompt: "你好", reply: "你好呀" })))).toBe(true);
  });

  it("只有提示词、回复是空白的：按老样子填进输入框", () => {
    expect(canSeed(parseHandoff(JSON.stringify({ model: "m", prompt: "p" })))).toBe(false);
    expect(canSeed(parseHandoff(JSON.stringify({ model: "m", prompt: "p", reply: " \n " })))).toBe(false);
  });

  it("缺模型或缺提示词的也不接：Rust 那边一样会拒，不去撞", () => {
    expect(canSeed(parseHandoff(JSON.stringify({ model: "", prompt: "p", reply: "答" })))).toBe(false);
    expect(canSeed({ model: "m", prompt: "  ", reply: "答" })).toBe(false);
    expect(canSeed(null)).toBe(false);
  });
});

describe("takeHandoff", () => {
  it("取一次就删掉", () => {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ model: "m", prompt: "p" }));
    expect(hasHandoff()).toBe(true);
    expect(takeHandoff()).toEqual({ model: "m", prompt: "p" });
    expect(hasHandoff()).toBe(false);
    expect(takeHandoff()).toBeNull();
  });

  it("坏数据也会被清掉，不会每次进来都撞一遍", () => {
    sessionStorage.setItem(HANDOFF_KEY, "{坏的");
    expect(takeHandoff()).toBeNull();
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull();
  });
});
