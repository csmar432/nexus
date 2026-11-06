import { describe, expect, it } from "vitest";
import {
  cleanPairingInput,
  concurrencyChoices,
  countdownText,
  formatPairingCode,
  normalizePairingCode,
  pairingProgress,
  secondsLeft,
} from "./pairing";

describe("pairing code", () => {
  const secret = "CFGHJKMNPQRTVWXY";

  it("accepts every way a person might type or paste the code", () => {
    for (const typed of [
      "NX-CFGH-JKMN-PQRT-VWXY",
      "nx-cfgh-jkmn-pqrt-vwxy",
      "  NX CFGH JKMN PQRT VWXY ",
      "CFGHJKMNPQRTVWXY",
      "nxcfghjkmnpqrtvwxy",
    ]) {
      expect(normalizePairingCode(typed), typed).toBe(secret);
    }
  });

  it("keeps a code that itself starts with NX, and strips only an explicit prefix", () => {
    expect(normalizePairingCode("NXCFGHJKMNPQRTVW")).toBe("NXCFGHJKMNPQRTVW");
    expect(normalizePairingCode("NX-NXCF-GHJK-MNPQ-RTVW")).toBe("NXCFGHJKMNPQRTVW");
  });

  it("refuses the old short codes, wrong lengths and look-alike characters", () => {
    for (const bad of ["", "NX-8839", "NX-ABCD-EFGH", "NX-CFGH-JKMN-PQRT-VWX", "NX-CFGH-JKMN-PQRT-VWXYZ", "NX-0000-1111-OOOO-IIII", "NX-CFGH-JKMN-PQRT-VWX!"]) {
      expect(normalizePairingCode(bad), bad).toBeNull();
    }
  });

  it("formats the secret the way the lender sees it", () => {
    expect(formatPairingCode(secret)).toBe("NX-CFGH-JKMN-PQRT-VWXY");
    expect(normalizePairingCode(formatPairingCode(secret))).toBe(secret);
  });

  it("cleans live input and counts only real characters", () => {
    expect(cleanPairingInput("nx-cfgh jkmn!")).toBe("NX-CFGHJKMN");
    expect(pairingProgress("")).toBe(0);
    expect(pairingProgress("NX-CFGH-JK")).toBe(6);
    expect(pairingProgress("NX-CFGH-JKMN-PQRT-VWXY")).toBe(16);
    expect(pairingProgress("NX-CFGH-JKMN-PQRT-VWXYZZZ")).toBe(16);
  });

  it("counts down to zero and never below", () => {
    expect(secondsLeft(1_000_600, 1_000_000)).toBe(600);
    expect(secondsLeft(1_000_600, 1_000_600)).toBe(0);
    expect(secondsLeft(1_000_600, 1_000_900)).toBe(0);
    expect(countdownText(598)).toBe("09:58");
    expect(countdownText(0)).toBe("00:00");
  });
});

describe("lending concurrency", () => {
  it("offers the usual steps", () => {
    expect(concurrencyChoices(2)).toEqual([1, 2, 4, 8]);
    expect(concurrencyChoices(null)).toEqual([1, 2, 4, 8]);
  });

  it("keeps a current value that is not one of the steps, so it shows as selected", () => {
    expect(concurrencyChoices(3)).toEqual([1, 2, 3, 4, 8]);
    expect(concurrencyChoices(16)).toEqual([1, 2, 4, 8, 16]);
    // 不是正整数的值不当选项。
    expect(concurrencyChoices(0)).toEqual([1, 2, 4, 8]);
    expect(concurrencyChoices(2.5)).toEqual([1, 2, 4, 8]);
  });
});
