import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accounts, gateway } from "../ipc/api";
import type { UsageSummary } from "../ipc/types";
import { OverviewPage } from "./OverviewPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../relay/useRelay", () => ({
  useRelay: () => ({ gateway: { running: { addr: "localhost" }, settings: {} }, local: [] }),
}));
vi.mock("../ipc/api", async (original) => ({
  ...(await original<typeof import("../ipc/api")>()),
  meshGetStatus: async () => ({ peers: [] }),
}));

function summary(calls: number): UsageSummary {
  const totals = { calls, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, ttftP50Ms: null, durationP50Ms: null };
  return {
    today: totals, window: totals, days: [], hours: [], byModel: [], byAccount: [], byChannel: [], since: "2026-01-01",
    recent: [{ id: calls, at: "2026-01-01T12:00:00Z", model: "model-" + calls, routed: null, account: "test", ok: true,
      status: 200, kind: null, inputTokens: 0, outputTokens: 0, durationMs: 100, ttftMs: null, channel: "cursor" }],
  };
}

let host: HTMLElement;
let root: Root;
const pending: { days: number; resolve: (result: UsageSummary) => void; reject: (error: Error) => void }[] = [];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(accounts, "list").mockResolvedValue([]);
  vi.spyOn(gateway, "usage").mockImplementation((days = 7) => new Promise((resolve, reject) => pending.push({ days, resolve, reject })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OverviewPage onGo={() => {}} cursorMissing={false} />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  pending.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function nextRead(days: number) {
  const read = pending.shift();
  expect(read?.days).toBe(days);
  return read!;
}

async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it("首轮数据刷新父页面后，空闲三秒不重复查账", async () => {
  await act(async () => nextRead(7).resolve(summary(17)));
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(host.textContent).toContain("17 次请求");
  expect(gateway.usage).toHaveBeenCalledTimes(1);
});

it.each(["success", "failure"])("旧日期迟到的 %s 不会覆盖已切换的用量或最近请求", async (outcome) => {
  await act(async () => nextRead(7).resolve(summary(17)));
  await click("30 天");
  const old = nextRead(30);
  await click("今天");
  await act(async () => nextRead(1).resolve(summary(11)));
  await act(async () => {
    if (outcome === "success") old.resolve(summary(30));
    else old.reject(new Error("offline"));
  });
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("今天");
  expect(host.textContent).toContain("11 次请求");
  expect(host.querySelector("button.ovw-tr")?.textContent?.toLowerCase()).toMatch(/model[ -]11/);
  expect(host.textContent).not.toContain("重试");
});

it("轮询失败保留之前的数字，点击重试后显示新数据", async () => {
  await act(async () => nextRead(7).resolve(summary(17)));
  await act(async () => { vi.advanceTimersByTime(15_000); });
  await act(async () => nextRead(7).reject(new Error("offline")));
  expect(host.textContent).toContain("17 次请求");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("刷新失败");
  await click("重试");
  await act(async () => nextRead(7).resolve(summary(18)));
  expect(host.textContent).toContain("18 次请求");
  expect(host.textContent).not.toContain("刷新失败");
});
