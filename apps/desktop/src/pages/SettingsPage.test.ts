import { describe, expect, it } from "vitest";
import type { ActivityEntry } from "../ipc/types";
import { clampKeep, filterLog, isAlert, KEEP_MAX, KEEP_MIN, relTime, scopeLabel } from "./SettingsPage";

describe("登录态备份保留份数", () => {
  it("范围内原样收下，小数四舍五入", () => {
    expect(clampKeep("20")).toEqual({ value: 20, clamped: false });
    expect(clampKeep(" 7 ")).toEqual({ value: 7, clamped: false });
    expect(clampKeep("3.6")).toEqual({ value: 4, clamped: false });
  });

  it("超出 1–200 夹回边界，并标上 clamped 好提示用户", () => {
    expect(clampKeep("0")).toEqual({ value: KEEP_MIN, clamped: true });
    expect(clampKeep("-5")).toEqual({ value: KEEP_MIN, clamped: true });
    expect(clampKeep("500")).toEqual({ value: KEEP_MAX, clamped: true });
    expect(clampKeep(String(KEEP_MAX))).toEqual({ value: KEEP_MAX, clamped: false });
  });

  it("空的、不是数的当没改", () => {
    expect(clampKeep("")).toBeNull();
    expect(clampKeep("   ")).toBeNull();
    expect(clampKeep("abc")).toBeNull();
  });
});

describe("活动日志", () => {
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  const log: ActivityEntry[] = [
    { id: 1, at, level: "info", scope: "gateway", message: "网关已开：http://127.0.0.1:8787" },
    { id: 2, at, level: "warn", scope: "accounts", email: "junko.hale@outlook.com", message: "刷新用量失败：需要重新登录" },
    { id: 3, at, level: "error", scope: "switcher", email: "arvid.pfeffer@outlook.com", message: "切换失败" },
    { id: 4, at, level: "info", scope: "mesh", message: "已连上远程主机" },
  ];

  it("范围换成中文，没登记的原样给", () => {
    expect(scopeLabel("gateway")).toBe("网关");
    expect(scopeLabel("switcher")).toBe("切号");
    expect(scopeLabel("accounts")).toBe("账号");
    expect(scopeLabel("mesh")).toBe("mesh");
  });

  it("「警告」一档连出错的一起算", () => {
    expect(log.filter(isAlert).map((e) => e.id)).toEqual([2, 3]);
    expect(filterLog(log, "warn", "").map((e) => e.id)).toEqual([2, 3]);
    expect(filterLog(log, "all", "").map((e) => e.id)).toEqual([1, 2, 3, 4]);
  });

  it("搜索内容、范围的中文名与原名、账号", () => {
    expect(filterLog(log, "all", "网关").map((e) => e.id)).toEqual([1]);
    expect(filterLog(log, "all", "切号").map((e) => e.id)).toEqual([3]);
    expect(filterLog(log, "all", "SWITCHER").map((e) => e.id)).toEqual([3]);
    expect(filterLog(log, "all", "junko").map((e) => e.id)).toEqual([2]);
    expect(filterLog(log, "warn", "网关")).toEqual([]);
  });

  it("邮箱打码时只搜打码后的样子，搜不出藏起来的部分", () => {
    expect(filterLog(log, "all", "junko.hale", true)).toEqual([]);
    expect(filterLog(log, "all", "outlook.com", true).map((e) => e.id)).toEqual([2, 3]);
  });

  it("一分钟内写「刚刚」，不写「0 秒前」", () => {
    const now = Date.parse("2026-11-03T12:00:00Z");
    expect(relTime("2026-11-03T12:00:00Z", now)).toBe("刚刚");
    expect(relTime("2026-11-03T11:59:30Z", now)).toBe("刚刚");
    expect(relTime("2026-11-03T11:55:00Z", now)).toBe("5 分钟前");
  });
});
