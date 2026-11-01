#!/usr/bin/env node
// 网关在持续并发流式负载下的响应：同时开 N 路小请求不停地发，另起一个循环每 100 ms 探一次
// /healthz 和 /v1/models，看网关自己有没有被拖慢。
//
// 这是 7086529 修的那类问题（状态轮询把异步工作线程占满，/healthz 都得不到调度）的复查办法：
// 修复前 /healthz 最慢 6 s；修复后在 18 路并发下实测 p99 12 ms、最慢 64 ms。
//
//   node scripts/e2e/load.mjs                        # 18 路、120 秒、haiku
//   node scripts/e2e/load.mjs --conc 8 --secs 60
//   node scripts/e2e/load.mjs --model kiro/kiro-claude-sonnet-4.5
//
// 注意：
// - 会真的花号池的额度（每路都是几十个 token 的小请求，120 秒大约 900 个请求）。
// - 跑的时候别同时编译 / 跑测试：把整机的 CPU 或磁盘占满，/healthz 也会慢上几秒，那是机器的问题，
//   不是网关的（实测：10 核全部跑满时 p99 1.5 s，空闲机器上 12 ms）。
// - 并发开大了上游会限流（实测单个号持续每秒 8 个左右就会 429）。触发后网关让这个号冷却 60 秒，
//   两个 POWER 号都冷却时，对这个模型的请求立刻被拒。这些单独记作「被限流」，不算成功也不算失败。
import { ENV, key } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const CONC = Number(opt("--conc", 18));
const SECS = Number(opt("--secs", 120));
const MODEL = opt("--model", "kiro/kiro-claude-haiku-4.5");
const BASE = ENV.base;
const stopAt = Date.now() + SECS * 1000;

let sent = 0;
let ok = 0;
let limited = 0;
const failed = new Map();
const latencies = [];

/**
 * 一个响应算什么。网关对流式请求在「一个字都没出就失败」时，能用真实 HTTP 状态说的（429 等）就直接回状态；
 * 说不了的（比如所有号都在冷却）回 200 + 一段 SSE，里面是一个 `error` 事件，后面照常跟 message_stop。
 * 所以光看 200 和 message_stop 会把「立刻被拒」数成成功——必须看流里有没有 error 事件。
 */
function classify(status, text) {
  const inStreamError = /^event: error$/m.test(text) || text.includes("[网关错误]");
  if (status === 429 || /"type":"(rate_limit_error|overloaded_error)"/.test(text)) return { kind: "limited" };
  if (status === 200 && !inStreamError && text.includes("message_stop")) return { kind: "ok" };
  return { kind: "failed", why: `${status}${inStreamError ? " 流内错误" : ""} ${text.replace(/\s+/g, " ").slice(0, 80)}` };
}

async function worker(id) {
  while (Date.now() < stopAt) {
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key(), "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 200,
          stream: true,
          messages: [{ role: "user", content: `用两句话解释一个计算机概念（编号 ${id}-${sent}）` }],
        }),
      });
      sent++;
      const text = await res.text();
      const c = classify(res.status, text);
      if (c.kind === "ok") ok++;
      else if (c.kind === "limited") {
        limited++;
        // 真实客户端被限流会退避；不退避的话，号冷却的那 60 秒里这个循环会以每秒几千次的速度空转。
        await new Promise((r) => setTimeout(r, 500));
      } else {
        failed.set(c.why, (failed.get(c.why) ?? 0) + 1);
        await new Promise((r) => setTimeout(r, 500));
      }
    } catch (e) {
      const k = String(e).slice(0, 80);
      failed.set(k, (failed.get(k) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 500));
    }
    latencies.push(performance.now() - t0);
  }
}

const probes = [];
async function prober() {
  while (Date.now() < stopAt + 2000) {
    for (const path of ["/healthz", "/v1/models"]) {
      const t0 = performance.now();
      try {
        const r = await fetch(BASE + path, { headers: path === "/healthz" ? {} : { "x-api-key": key() } });
        await r.arrayBuffer();
        probes.push({ path, ms: performance.now() - t0, status: r.status });
      } catch {
        probes.push({ path, ms: performance.now() - t0, status: -1 });
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

console.log(`网关 ${BASE}，${CONC} 路并发，${SECS} 秒，模型 ${MODEL}`);
await Promise.all([prober(), ...Array.from({ length: CONC }, (_, i) => worker(i))]);

const q = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
let healthy = true;
for (const path of ["/healthz", "/v1/models"]) {
  const rows = probes.filter((p) => p.path === path);
  const ms = rows.map((p) => p.ms);
  const bad = rows.filter((p) => p.status !== 200).length;
  console.log(
    `${path.padEnd(10)} n=${ms.length} p50=${q(ms, 0.5).toFixed(1)}ms p99=${q(ms, 0.99).toFixed(1)}ms max=${Math.max(...ms).toFixed(0)}ms  >500ms: ${ms.filter((x) => x > 500).length}  >1000ms: ${ms.filter((x) => x > 1000).length}  非 200: ${bad}`,
  );
  if (path === "/healthz" && (Math.max(...ms) > 1000 || bad > 0)) healthy = false;
}
console.log(
  `请求 发出 ${sent} · 成功 ${ok} · 被限流 ${limited} · 其它失败 ${[...failed.values()].reduce((a, b) => a + b, 0)}  耗时 p50=${q(latencies, 0.5).toFixed(0)}ms p90=${q(latencies, 0.9).toFixed(0)}ms 最长 ${Math.max(...latencies).toFixed(0)}ms`,
);
if (limited > 0) console.log("  （被限流 = 上游 Kiro 对号的限流；触发后网关让这个号冷却 60 秒，期间立即回错误。不算网关的问题，别把并发开太大）");
for (const [k, n] of failed) console.log(`  失败 ×${n}：${k}`);
if (!healthy) console.log("\n✗ /healthz 在负载下出现超过 1 s 的响应或非 200：网关自己被拖慢了（先确认没有同时在编译 / 跑测试）");
process.exit(healthy && failed.size === 0 ? 0 : 1);
