/**
 * 账号页平台页签上的数：每个平台有几个号。
 *
 * 九个平台各问一次各自的列表（都是读本机库，不出网）。拉回来的数记在模块里：
 * 切页签、离开再回来都先画上次的数，不闪成空白再跳出来。
 *
 * 号的增删发生在各平台自己的页面里，所以这里不去猜什么时候该重拉 —— 平台页加号、删号、
 * 归档之后调一次 `accountsChanged()`，页签上的数就跟着变。
 */
import { useEffect, useState } from "react";
import { accounts, antigravity, chatgpt, claude, grok, keyProviders, kiro, qoder, zcode } from "../../ipc/api";
import type { AccountPlatform } from "../../shell/nav";

export type PlatformCounts = Partial<Record<AccountPlatform, number>>;

const EVENT = "nexus:accounts-changed";
let cached: PlatformCounts = {};

/** 每个平台怎么数。Cursor 只数没归档的：归档的号收起来了，页签上的数说的是「眼前有几个」。 */
const COUNTERS: Array<[AccountPlatform, () => Promise<number>]> = [
  ["cursor", async () => (await accounts.list()).filter((a) => !a.archivedAt).length],
  ["chatgpt", async () => (await chatgpt.list()).length],
  ["grok", async () => (await grok.list()).length],
  ["kiro", async () => (await kiro.list()).length],
  ["zcode", async () => (await zcode.list()).length],
  ["qoder", async () => (await qoder.list()).length],
  ["claude", async () => (await claude.list()).length],
  ["antigravity", async () => (await antigravity.list()).length],
  ["provider", async () => (await keyProviders.list()).length],
];

async function countAll(): Promise<PlatformCounts> {
  const results = await Promise.allSettled(COUNTERS.map(([, count]) => count()));
  const next: PlatformCounts = { ...cached };
  COUNTERS.forEach(([id], i) => {
    const r = results[i]!;
    // 某个平台读失败就留着上一次的数（或不显示），不把它写成 0：「0 个号」是一句话，不是「不知道」。
    if (r.status === "fulfilled") next[id] = r.value;
  });
  return next;
}

/** 告诉页签：号变了（加了、删了、归档了），重新数一遍。 */
export function accountsChanged(): void {
  window.dispatchEvent(new Event(EVENT));
}

export function usePlatformCounts(): PlatformCounts {
  const [counts, setCounts] = useState<PlatformCounts>(cached);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void countAll().then((next) => {
        cached = next;
        if (alive) setCounts(next);
      });
    load();
    window.addEventListener(EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(EVENT, load);
    };
  }, []);
  return counts;
}
