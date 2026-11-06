import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../ipc/types";

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  status: vi.fn(),
  switchTo: vi.fn(),
  addToSwitchBook: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("../ipc/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ipc/api")>()),
  switcher: { overview: mocks.overview, switchTo: mocks.switchTo },
  app: { status: mocks.status },
  accounts: { addToSwitchBook: mocks.addToSwitchBook },
}));
vi.mock("../ui/confirm", () => ({ confirm: mocks.confirm }));

import { confirmSwitch, readSwitchPlan, switchAccountIntoCursor, type SwitchPlan } from "./switchInto";

const ACCOUNT = { id: "a1", email: "someone@example.com" } as Account;

function cursor(running: boolean, resetMachine: boolean, blockedReason: string | null = null) {
  mocks.overview.mockResolvedValue({ cursorRunning: running, check: { writable: blockedReason == null, blockedReason } });
  mocks.status.mockResolvedValue({ switchMachineIds: resetMachine });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.addToSwitchBook.mockResolvedValue({ id: "p1" });
  mocks.switchTo.mockResolvedValue({ email: ACCOUNT.email, machineSwitched: false, cursorRelaunched: false, hot: true });
});

describe("readSwitchPlan", () => {
  it("reads hot / reset / launch from the same rule as the switcher page", async () => {
    cursor(true, false);
    expect(await readSwitchPlan()).toEqual({ kind: "hot", cursorRunning: true, blockedReason: null });
    cursor(true, true);
    expect((await readSwitchPlan()).kind).toBe("reset");
    cursor(false, false);
    expect((await readSwitchPlan()).kind).toBe("launch");
  });

  it("carries the reason when Cursor's state db is not writable", async () => {
    cursor(true, false, "Cursor 版本太新");
    expect((await readSwitchPlan()).blockedReason).toBe("Cursor 版本太新");
  });
});

describe("confirmSwitch", () => {
  const plan = (kind: SwitchPlan["kind"], cursorRunning = true): SwitchPlan => ({ kind, cursorRunning, blockedReason: null });

  it("lets a hot switch through without a dialog — its confirmation is the second click", async () => {
    expect(await confirmSwitch("so****ne@example.com", plan("hot"))).toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("asks once for the cold kinds, as a danger only when the machine id gets reset", async () => {
    mocks.confirm.mockResolvedValue(false);
    expect(await confirmSwitch("so****ne@example.com", plan("reset"))).toBe(false);
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ title: "切换到 so****ne@example.com？", danger: true }));
    await confirmSwitch("so****ne@example.com", plan("launch", false));
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ danger: false }));
  });
});

describe("switchAccountIntoCursor", () => {
  it("never asks again once the caller has confirmed", async () => {
    cursor(true, true);
    const outcome = await switchAccountIntoCursor(ACCOUNT, { confirmed: true });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(mocks.addToSwitchBook).toHaveBeenCalledWith("a1");
    expect(mocks.switchTo).toHaveBeenCalledWith("p1");
    expect(outcome?.email).toBe(ACCOUNT.email);
  });

  it("asks by itself for callers that have not, and touches nothing when cancelled", async () => {
    cursor(false, false);
    mocks.confirm.mockResolvedValue(false);
    expect(await switchAccountIntoCursor(ACCOUNT)).toBeNull();
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.addToSwitchBook).not.toHaveBeenCalled();
    expect(mocks.switchTo).not.toHaveBeenCalled();
  });
});
