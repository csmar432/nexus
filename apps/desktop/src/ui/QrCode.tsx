// @ts-nocheck
/**
 * 零依赖纯前端 QR Code SVG 渲染器。
 * 支持标准 Byte 编码模式（版本 1-4），专为局域网 / 移动端 URL 与 Token 扫码接入设计。
 */

// GF(256) 伽罗华域对数/指数表
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    EXP[i + 255] = x;
    LOG[x] = i;
    x = (x << 1) ^ (x >= 128 ? 0x11d : 0);
  }
})();

function gfMul(x: number, y: number): number {
  return x === 0 || y === 0 ? 0 : EXP[LOG[x] + LOG[y]];
}

function polyMul(p1: Uint8Array, p2: Uint8Array): Uint8Array {
  const r = new Uint8Array(p1.length + p2.length - 1);
  for (let i = 0; i < p1.length; i++) {
    for (let j = 0; j < p2.length; j++) {
      r[i + j] ^= gfMul(p1[i], p2[j]);
    }
  }
  return r;
}

function rsGenPoly(n: number): Uint8Array {
  let g = new Uint8Array([1]);
  for (let i = 0; i < n; i++) {
    g = polyMul(g, new Uint8Array([1, EXP[i]]));
  }
  return g;
}

function rsCompute(data: Uint8Array, eccLen: number): Uint8Array {
  const gen = rsGenPoly(eccLen);
  const rem = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < eccLen - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    rem[eccLen - 1] = gfMul(gen[eccLen], factor);
  }
  return rem;
}

// 版本配置 (M 纠错级: Version 1-4)
const VERSIONS = [
  { version: 1, size: 21, dataCap: 14, totalCodewords: 26, eccLen: 10 },
  { version: 2, size: 25, dataCap: 26, totalCodewords: 44, eccLen: 16 },
  { version: 3, size: 29, dataCap: 42, totalCodewords: 70, eccLen: 26 },
  { version: 4, size: 33, dataCap: 62, totalCodewords: 100, eccLen: 36 },
];

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const cfg = VERSIONS.find((v) => bytes.length + 3 <= v.dataCap) ?? VERSIONS[VERSIONS.length - 1];
  const size = cfg.size;

  // 1. 数据位流编码 (Byte 模式: 0100 + 8-bit length + data)
  const bitstream: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bitstream.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // 8-bit length
  for (const b of bytes) {
    pushBits(b, 8);
  }
  pushBits(0, Math.min(4, cfg.dataCap * 8 - bitstream.length)); // 终止符
  while (bitstream.length % 8 !== 0) bitstream.push(0);

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bitstream.length < cfg.dataCap * 8) {
    pushBits(padBytes[padIdx++ % 2], 8);
  }

  const dataCodewords = new Uint8Array(cfg.dataCap);
  for (let i = 0; i < cfg.dataCap; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bitstream[i * 8 + j];
    }
    dataCodewords[i] = b;
  }

  // 2. Reed-Solomon 纠错码
  const eccCodewords = rsCompute(dataCodewords, cfg.eccLen);

  const finalCodewords = new Uint8Array(cfg.totalCodewords);
  finalCodewords.set(dataCodewords, 0);
  finalCodewords.set(eccCodewords, dataCodewords.length);

  // 3. 构建矩阵
  const mat: (boolean | null)[][] = Array.from({ length: size }, () => Array(size).fill(null));

  // 位置探测图案 (Finder patterns)
  const placeFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        mat[r0 + r][c0 + c] = isBorder || isCenter;
      }
    }
    // 分隔符 (Separators)
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr >= 0 && rr < size && cc >= 0 && cc < size && mat[rr][cc] === null) {
          mat[rr][cc] = false;
        }
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // 时序图案 (Timing patterns)
  for (let i = 8; i < size - 8; i++) {
    if (mat[6][i] === null) mat[6][i] = i % 2 === 0;
    if (mat[i][6] === null) mat[i][6] = i % 2 === 0;
  }

  // 暗模块
  mat[size - 8][8] = true;

  // 保留格式信息区域
  for (let i = 0; i < 9; i++) {
    if (mat[8][i] === null) mat[8][i] = false;
    if (mat[i][8] === null) mat[i][8] = false;
  }
  for (let i = size - 8; i < size; i++) {
    if (mat[8][i] === null) mat[8][i] = false;
    if (mat[i][8] === null) mat[i][8] = false;
  }

  // 4. 填充数据码字 (从右至左，蛇形排列)
  const allBits: boolean[] = [];
  for (const cw of finalCodewords) {
    for (let j = 7; j >= 0; j--) {
      allBits.push(((cw >> j) & 1) === 1);
    }
  }

  let bitIdx = 0;
  let upward = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c--; // 避开垂直时序图案
    const rows = upward
      ? Array.from({ length: size }, (_, i) => size - 1 - i)
      : Array.from({ length: size }, (_, i) => i);

    for (const r of rows) {
      for (const col of [c, c - 1]) {
        if (mat[r][col] === null) {
          const bit = bitIdx < allBits.length ? allBits[bitIdx++] : false;
          // 掩模 0: (r + col) % 2 === 0
          const mask = (r + col) % 2 === 0;
          mat[r][col] = bit !== mask;
        }
      }
    }
    upward = !upward;
  }

  // 5. 写入格式信息 (掩模 0, 纠错 M: 0b10000 -> 0x5412)
  const formatBits = 0x5412; // 预计算带纠错与掩模的 15-bit 序列
  for (let i = 0; i < 15; i++) {
    const bit = ((formatBits >> i) & 1) === 1;
    // 水平
    const colH = i <= 7 ? (i <= 5 ? i : i + 1) : size - 15 + i;
    mat[8][colH] = bit;
    // 垂直
    const rowV = i <= 6 ? size - 1 - i : 14 - i + (14 - i <= 6 ? 0 : 1);
    mat[rowV][8] = bit;
  }

  return mat.map((row) => row.map((cell) => cell ?? false));
}

export function QrCodeSvg({
  text,
  size = 180,
  className,
}: {
  text: string;
  size?: number;
  className?: string;
}) {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const padding = 2;
  const total = n + padding * 2;

  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        d += `M${c + padding},${r + padding}h1v1h-1z `;
      }
    }
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${total} ${total}`}
      width={size}
      height={size}
      className={className}
      style={{
        borderRadius: 8,
        background: "#ffffff",
        padding: 8,
        boxShadow: "0 4px 16px rgba(0,0,0,0.25)",
      }}
    >
      <path d={d} fill="#0d1117" />
    </svg>
  );
}
