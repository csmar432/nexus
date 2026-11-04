import { describe, expect, it } from "vitest";
import type { PlatformAccountView } from "../ipc/types";
import { accountState, defaultPicks, normalizeSlug, slugProblem, suggestLabel, suggestSlug } from "./channelForm";

const acct = (id: string, over: Partial<PlatformAccountView> = {}): PlatformAccountView => ({
  id,
  label: `${id}@x.com`,
  enabled: true,
  usable: true,
  channels: [],
  ...over,
});

describe("channel prefixes", () => {
  it("follows the same rules as the gateway", () => {
    expect(slugProblem("claude-work", "claude", [])).toBeNull();
    expect(slugProblem("claude", "claude", []), "自己平台的名字能用").toBeNull();
    expect(slugProblem("codex", "chatgpt", []), "自己平台的别名也能用").toBeNull();
    expect(slugProblem("kiro", "claude", [], () => "Kiro")).toContain("Kiro 的前缀");
    expect(slugProblem("xai", "claude", [])).toContain("前缀");
    expect(slugProblem("cursor", "claude", [])).toContain("保留");
    expect(slugProblem("a/b", "claude", [])).toContain("小写字母");
    expect(slugProblem("中文", "claude", [])).toContain("小写字母");
    expect(slugProblem("-x", "claude", [])).toContain("连字符");
    expect(slugProblem("", "claude", [])).toContain("不能为空");
    expect(slugProblem("a".repeat(33), "claude", [])).toContain("32");
    expect(slugProblem("Claude", "claude", ["claude"])).toContain("已经有");
  });

  it("normalizes what people type", () => {
    expect(normalizeSlug(" Claude Work/ ")).toBe("claude-work");
  });

  it("suggests the platform name first, then numbered ones", () => {
    expect(suggestSlug("claude", [])).toBe("claude");
    expect(suggestSlug("claude", ["claude", "claude-2"])).toBe("claude-3");
    expect(suggestLabel("Claude", 0)).toBe("Claude");
    expect(suggestLabel("Claude", 1)).toBe("Claude 2");
  });
});

describe("picking accounts", () => {
  it("pre-selects usable accounts that are in no channel yet", () => {
    const list = [acct("a"), acct("b", { channels: ["claude"] }), acct("c", { enabled: false }), acct("d", { usable: false })];
    expect(defaultPicks(list)).toEqual(["a"]);
  });

  it("describes each account in one word", () => {
    expect(accountState(acct("a")).text).toBe("可用");
    expect(accountState(acct("a", { enabled: false })).text).toBe("已暂停");
    expect(accountState(acct("a", { usable: false })).tone).toBe("warn");
  });
});
