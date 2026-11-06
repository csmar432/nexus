/**
 * Sand 页两张手写表的护栏。类型系统只能保证 `MARKER_ROWS` 的 key 合法、`STEP_LABEL` 的键齐全，
 * 保证不了「不漏、不重、期望值与 Rust `RuleId::expected()` 一致」。这里把后者钉死
 * （docs/SAND.md §8：marker 与期望计数各处必须一致）。
 */
import { describe, expect, it } from "vitest";
import {
  cursorDownloadLabel,
  GROKBOT_MODE_CHOICES,
  GROKBOT_MODE_LABEL,
  localPatchWarning,
  MARKER_ROWS,
  PATCH_OP_VERB,
  patchRunTitle,
  patchToastTitle,
  sandOutcomeText,
  STEP_LABEL,
  type PatchOp,
} from "./SandPage";
import type { CursorDownload, CursorRelease, MarkerCounts, SandOutcome, SandStatus, SandStep } from "../ipc/types";

/** 显式列全 19 个字段：`MarkerCounts` 增删字段时这里编译不过，测试就跟着更新。 */
const SAMPLE_COUNTS: MarkerCounts = {
  clientType: 0,
  eligibility: 0,
  managedLocalRoute: 0,
  localRuntimeLoad: 0,
  inferenceStream: 0,
  agentHostEnablement: 0,
  agentHostIdentity: 0,
  agentHostMoveExec: 0,
  managedSubagentRoute: 0,
  managedSubagentSession: 0,
  managedTaskTool: 0,
  managedActionRoute: 0,
  subagentResumeMode: 0,
  subagentCompletionWake: 0,
  subagentInteractionBubble: 0,
  subagentModelVariants: 0,
  contextWindow: 0,
  inferenceEndpoint: 0,
  grokbotStreamAuth: 0,
};
const FIELDS = Object.keys(SAMPLE_COUNTS) as Array<keyof MarkerCounts>;

/**
 * 与 Rust `RuleId::expected()` 逐项对应：client-type 23（isGlass 16 + 对象头 3 + header.set 4），
 * agent host enable / completion wake / subagent model variants 每文件一处共 2，eligibility、
 * inference endpoint（旧版遗留的改道，应为 0，另有横幅报）以及 3.19.x 官方已做的
 * subagent route 不校验，其余都是 1。
 */
const EXPECTED_NEED: Record<keyof MarkerCounts, number | null> = {
  clientType: 23,
  eligibility: null,
  managedLocalRoute: 1,
  localRuntimeLoad: 1,
  inferenceStream: 1,
  agentHostEnablement: 2,
  agentHostIdentity: 1,
  agentHostMoveExec: 1,
  managedSubagentRoute: null,
  managedSubagentSession: 1,
  managedTaskTool: 1,
  managedActionRoute: 1,
  subagentResumeMode: 1,
  subagentCompletionWake: 2,
  subagentInteractionBubble: 1,
  subagentModelVariants: 2,
  contextWindow: 1,
  inferenceEndpoint: null,
  grokbotStreamAuth: null,
};

/** 同样的招：`SandStep` 增删值时这里编译不过。 */
const ALL_STEPS: Record<SandStep, true> = {
  preflight: true,
  backup: true,
  quit_cursor: true,
  write: true,
  verify: true,
  launch: true,
  done: true,
};
const STEPS = Object.keys(ALL_STEPS) as SandStep[];

describe("MARKER_ROWS", () => {
  it("covers every MarkerCounts field exactly once", () => {
    expect(FIELDS).toHaveLength(19);
    const keys = MARKER_ROWS.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([...FIELDS].sort());
  });

  it("expects the same counts as Rust RuleId::expected()", () => {
    const need = Object.fromEntries(MARKER_ROWS.map((r) => [r.key, r.need]));
    expect(need).toEqual(EXPECTED_NEED);
  });

  it("explains every anchor in words", () => {
    // 只摆 `managedSubagentRoute` 这种标识，等于什么都没告诉「装之前想看看会改什么」的人。
    for (const row of MARKER_ROWS) {
      expect(row.desc.trim(), `MARKER_ROWS.${row.key}.desc`).not.toBe("");
      expect(row.desc, `MARKER_ROWS.${row.key}.desc`).not.toBe(row.label);
    }
  });
});

describe("STEP_LABEL", () => {
  it("has a non-empty label for all 7 SandStep values", () => {
    expect(STEPS).toHaveLength(7);
    expect(Object.keys(STEP_LABEL).sort()).toEqual([...STEPS].sort());
    for (const step of STEPS) {
      expect(STEP_LABEL[step].trim(), `STEP_LABEL.${step}`).not.toBe("");
    }
  });
});

/**
 * 写进补丁的端点必须和网关真正监听的地址一致，否则 Agent 面板一发推理就连不上：
 * 在跑用绑定到的真实地址（端口被占会自动挪），没在跑按设置里的端口算。
 */
/**
 * Grok Bot 鉴权没有「关」这一档：`sand` 头配 Cursor 会话 JWT 上游一律 401，早先靠网关透传口换
 * token 才成立，那条口子拆掉之后「关」等于装一个必定 401 的面板。Rust 侧 `sand_install` 也拒绝它。
 */
describe("GROKBOT_MODE_CHOICES", () => {
  it("never offers the retired off mode", () => {
    expect(GROKBOT_MODE_CHOICES).toEqual(["box_relay", "direct"]);
    for (const k of GROKBOT_MODE_CHOICES) expect(GROKBOT_MODE_LABEL[k].length).toBeGreaterThan(0);
  });
});

describe("cursorDownloadLabel", () => {
  const universalDownload: CursorDownload = {
    architecture: "universal",
    url: "https://downloads.cursor.com/cursor.dmg",
  };

  it("keeps the single macOS universal download compact", () => {
    const release: CursorRelease = {
      version: "3.18.25",
      platform: "macos",
      downloads: [universalDownload],
    };
    expect(cursorDownloadLabel(release, universalDownload)).toBe(
      "下载 Cursor 3.18.25",
    );
  });

  it("distinguishes x64 and ARM64 when a platform has two packages", () => {
    const x64Download: CursorDownload = {
      architecture: "x64",
      url: "https://downloads.cursor.com/cursor-x64.exe",
    };
    const arm64Download: CursorDownload = {
      architecture: "arm64",
      url: "https://downloads.cursor.com/cursor-arm64.exe",
    };
    const release: CursorRelease = {
      version: "3.18.25",
      platform: "windows",
      downloads: [x64Download, arm64Download],
    };

    expect(cursorDownloadLabel(release, x64Download)).toBe(
      "下载 Cursor 3.18.25 · x64",
    );
    expect(cursorDownloadLabel(release, arm64Download)).toBe(
      "下载 Cursor 3.18.25 · ARM64",
    );
  });
});

/**
 * 进度框标题、确认框、toast 都从这几张表取词。护住两件事：结束后的标题跟着结果走
 * （成功不能写成「已中止」），以及动手前那句确认说清会退出 Cursor、有备份。
 */
describe("patch run copy", () => {
  const OPS = Object.keys(PATCH_OP_VERB) as PatchOp[];

  it("titles every op by phase, and success never reads as aborted", () => {
    for (const op of OPS) {
      const verb = PATCH_OP_VERB[op];
      expect(patchRunTitle(op, "running")).toBe(`正在${verb}…`);
      expect(patchRunTitle(op, "ok")).toBe(`${verb}完成`);
      expect(patchRunTitle(op, "failed")).toBe(`${verb}失败`);
      expect(patchRunTitle(op, "ok")).not.toContain("中止");
    }
  });

  it("warns that Cursor quits and a backup is taken, and says whether it comes back", () => {
    expect(localPatchWarning(true)).toBe("会退出并重启 Cursor，改动前自动备份。");
    expect(localPatchWarning(false)).toContain("不自动重启");
    expect(localPatchWarning(false)).toContain("自动备份");
  });

  it("toasts a no-op run differently from a real write", () => {
    expect(patchToastTitle("Sand 补丁", "install", true)).toBe("Sand 补丁安装完成");
    expect(patchToastTitle("Sand 补丁", "install", false)).toContain("没有改动");
    expect(patchToastTitle("Sand 补丁", "restore", true)).toContain("备份");
  });
});

describe("sandOutcomeText", () => {
  const outcome = (over: Partial<SandOutcome> = {}): SandOutcome => ({
    operation: "install",
    wrote: true,
    filesWritten: 3,
    backupId: "b1",
    cursorRelaunched: true,
    status: {} as SandStatus,
    ...over,
  });

  it("counts the files and says whether Cursor came back", () => {
    expect(sandOutcomeText(outcome())).toContain("3 个文件");
    expect(sandOutcomeText(outcome())).toContain("已重新启动");
    expect(sandOutcomeText(outcome({ cursorRelaunched: false }))).toContain("手动打开");
  });

  it("tells the user to fully quit Cursor when a no-op install did not relaunch it", () => {
    // 文件没变、Cursor 也没重启：它内存里还是旧补丁，这句话不能省。
    expect(sandOutcomeText(outcome({ wrote: false, cursorRelaunched: false }))).toContain("完全退出 Cursor");
    expect(sandOutcomeText(outcome({ wrote: false, operation: "uninstall" }))).toContain("没有被改动");
  });
});
