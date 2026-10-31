import { describe, expect, it } from "vitest";
import { cleanPairingInput, formatPairingCode, normalizePairingCode, pairingProgress } from "./pairing";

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
});
