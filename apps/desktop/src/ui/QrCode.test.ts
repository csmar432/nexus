import { describe, expect, it } from "vitest";
import { computeFormatBits, generateQrMatrix } from "./QrCode";

const cell = (mat: boolean[][], r: number, c: number): boolean => mat[r]?.[c] ?? false;

describe("QrCode ISO/IEC 18004 compliance", () => {
  it("computes exact Annex C BCH format strings", () => {
    // EC Level M (00), Mask 0 (000) -> 0x5412
    expect(computeFormatBits(0b00, 0)).toBe(0x5412);
    // EC Level L (01), Mask 0 (000) -> 0x77c4
    expect(computeFormatBits(0b01, 0)).toBe(0x77c4);
  });

  it("places mandatory 5x5 alignment pattern on Version 2+ URLs", () => {
    const mat = generateQrMatrix("http://192.168.1.20:8695/v1");
    // 27 bytes -> Version 2-L (25x25), alignment center at (18, 18)
    expect(mat.length).toBe(25);
    const center = 18;
    expect(cell(mat, center, center)).toBe(true);
    // Inner 3x3 ring around center must be light (false)
    const ringOffsets: ReadonlyArray<readonly [number, number]> = [
      [-1, -1],
      [-1, 0],
      [-1, 1],
      [0, -1],
      [0, 1],
      [1, -1],
      [1, 0],
      [1, 1],
    ];
    for (const [dr, dc] of ringOffsets) {
      expect(cell(mat, center + dr, center + dc)).toBe(false);
    }
    // Outer 5x5 border must be dark (true)
    for (let d = -2; d <= 2; d++) {
      expect(cell(mat, center - 2, center + d)).toBe(true);
      expect(cell(mat, center + 2, center + d)).toBe(true);
      expect(cell(mat, center + d, center - 2)).toBe(true);
      expect(cell(mat, center + d, center + 2)).toBe(true);
    }
  });

  it("places horizontal and vertical format strips in identical MSB->LSB order across V1–V6", () => {
    for (const url of [
      "https://nexus.roviix.com/admin?tab=connect",
      "https://gateway.example.internal:8787/v1/connect?token=nx_live_demo_0123456789abcdef0123456789abcdef0123456789abcdef&m=1",
    ]) {
      const mat = generateQrMatrix(url);
      const size = mat.length;
      const hCols = [
        0,
        1,
        2,
        3,
        4,
        5,
        7,
        size - 8,
        size - 7,
        size - 6,
        size - 5,
        size - 4,
        size - 3,
        size - 2,
        size - 1,
      ];
      const vRows = [
        size - 1,
        size - 2,
        size - 3,
        size - 4,
        size - 5,
        size - 6,
        size - 7,
        8,
        7,
        5,
        4,
        3,
        2,
        1,
        0,
      ];
      for (let i = 0; i < 15; i++) {
        expect(cell(mat, 8, hCols[i] ?? 0)).toBe(cell(mat, vRows[i] ?? 0, 8));
      }
      // Dark module at (size - 8, 8)
      expect(cell(mat, size - 8, 8)).toBe(true);
    }
  });
});
