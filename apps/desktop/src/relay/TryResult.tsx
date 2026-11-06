/**
 * 一次试用的回字面板：状态与实际路由、思考（可折叠）、正文，跑完后底下一行指标。
 *
 * 指标把名目写全：「首字 880 ms · 总计 1.8 s · 输入 38 · 输出 72 tok」。以前那句「38 → 72 tokens」
 * 看不出哪边是输入，毫秒和秒也是随手混写。首字只算正文：思考是模型在想，不是通道慢。
 */
import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { Banner } from "../ui/primitives";
import type { TryUsage } from "../ipc/models";
import { durationParts, type Run, type RunStats } from "./useTryRun";

/** 上游报回来的名字常常不带通道前缀（`gpt-5.4` 对 `chatgpt/gpt-5.4`）——那不叫「路由到了别处」。 */
function sameModel(asked: string, routed: string): boolean {
  const bare = (s: string) => s.slice(s.lastIndexOf("/") + 1).toLowerCase();
  return asked.toLowerCase() === routed.toLowerCase() || bare(asked) === bare(routed);
}

export function TryResult({ run, stats, busy }: { run: Run; stats: RunStats | null; busy: boolean }) {
  const outRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  }, [run.text, run.thinking, stats]);

  const ok = Boolean(run.endedAt && !run.error && !run.failed);
  const bad = Boolean(run.endedAt && !ok);

  return (
    <div className={`tryout${ok ? " is-ok" : bad ? " is-bad" : ""}`} ref={outRef}>
      <div className="tryout-head">
        <span className={`tryout-dot${busy ? " is-busy" : ok ? " is-ok" : bad ? " is-bad" : ""}`} />
        <span className="tryout-title">{busy ? "正在生成…" : ok ? "完成" : bad ? "失败" : ""}</span>
        <span className="mono tryout-model">{run.model}</span>
        {run.routed && !sameModel(run.model, run.routed) ? (
          <span className="muted tryout-routed">
            → 实际 <span className="mono">{run.routed}</span>
          </span>
        ) : null}
      </div>

      {run.failed ? <Banner tone="bad" title="请求没有发出去" hint={run.failed} /> : null}
      {run.error ? <Banner tone="bad" title="上游出错" hint={run.error} /> : null}

      {run.thinking ? (
        <details className="tryout-thinking" open={!run.text}>
          <summary>思考 · {run.thinking.length} 字</summary>
          <pre>{run.thinking}</pre>
        </details>
      ) : null}

      {run.text ? (
        <pre className="tryout-text">{run.text}</pre>
      ) : busy && !run.thinking ? (
        <div className="muted" style={{ fontSize: 12.5 }}>
          等首字…
        </div>
      ) : null}

      {stats ? <Metrics stats={stats} usage={run.usage ?? null} /> : null}
    </div>
  );
}

function Duration({ label, ms }: { label: string; ms: number }) {
  const d = durationParts(ms);
  return (
    <span>
      {label} <span className="mono tryout-n">{d.value}</span> {d.unit}
    </span>
  );
}

function Metrics({ stats, usage }: { stats: RunStats; usage: TryUsage | null }) {
  const parts: Array<{ key: string; node: ReactNode }> = [];
  if (stats.ttftMs != null) parts.push({ key: "ttft", node: <Duration label="首字" ms={stats.ttftMs} /> });
  parts.push({ key: "total", node: <Duration label="总计" ms={stats.totalMs} /> });
  if (usage) {
    parts.push({
      key: "in",
      node: (
        <span>
          输入 <span className="mono tryout-n">{usage.promptTokens.toLocaleString("en-US")}</span>
        </span>
      ),
    });
    parts.push({
      key: "out",
      node: (
        <span>
          输出 <span className="mono tryout-n">{usage.completionTokens.toLocaleString("en-US")}</span> tok
        </span>
      ),
    });
  }
  return (
    <div className="tryout-foot">
      {parts.map((p, i) => (
        <Fragment key={p.key}>
          {i > 0 ? <span className="tryout-sep">·</span> : null}
          {p.node}
        </Fragment>
      ))}
    </div>
  );
}
