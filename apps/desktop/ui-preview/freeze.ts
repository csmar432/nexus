/**
 * 截图对比用：`?now=<毫秒>` 把时钟钉在那一刻，`Math.random` 换成定种子的序列。
 *
 * 预览里的假数据处处按「现在」往回推（「20 分钟前更新」「11/8 22:31 重置」），随机数又给延迟、
 * 分片占用这些值抖一抖 —— 两次截图之间隔了几分钟，几十处字就都变了，样式重构前后逐像素比对时，
 * 真正的差别埋在这些噪声里。钉住之后同一张图截两次是一样的。
 *
 * 钟照样往前走（从 `now` 起按真实流逝累加），轮询、倒计时、动画不会卡死；截一张图只等一两秒，
 * 「N 分钟前」这类字不会跳。不带 `?now=` 时什么都不做。
 *
 * 必须是 main.tsx 的第一个 import：ES 模块按 import 顺序求值，假数据模块在加载时就读了时钟。
 */
const raw = new URLSearchParams(location.search).get("now");
const t0 = raw ? Number(raw) : Number.NaN;

if (Number.isFinite(t0)) {
  const RealDate = Date;
  const p0 = performance.now();
  const now = () => Math.round(t0 + (performance.now() - p0));

  class FrozenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(now());
      else super(...(args as [string | number | Date]));
    }
    static now() {
      return now();
    }
  }
  (globalThis as { Date: DateConstructor }).Date = FrozenDate as unknown as DateConstructor;

  // mulberry32：一个够用的定种子序列。种子就用钉住的时刻，同一个 `now` 每次都是同一串数。
  let s = t0 >>> 0 || 1;
  Math.random = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export {};
