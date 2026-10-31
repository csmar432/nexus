/**
 * 「试一下」抽屉：选一个模型、说一句话，经网关流式回字。
 *
 * 它验证的是客户端会走的那条路——地址、钥匙、模型映射、接力——所以要求网关正在运行；
 * 没开就在顶上说一句、给一枚「开启」键，发送键也会顺手先把网关开起来。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { go, type Route } from "../../shell/nav";
import { ShellIcon } from "../../shell/ShellIcon";
import { TryResult } from "../../relay/TryResult";
import { useTryRun } from "../../relay/useTryRun";
import { Banner, Drawer, Icon } from "../../ui/primitives";
import { gateway as gatewayApi } from "../../ipc/api";

const DEFAULT_PROMPT = "用一句话介绍你自己，并说出你是哪个模型。";

/** 「通道/模型」拆开：通道退成一枚淡字，模型名是主角。 */
function splitId(id: string): { channel: string; name: string } {
  const parts = id.split("/");
  return parts.length > 1 ? { channel: parts[0] ?? "", name: parts.slice(1).join("/") } : { channel: "", name: id };
}

function ModelDropdown({
  value,
  options,
  disabled,
  onChange,
}: {
  value: string;
  options: string[];
  disabled?: boolean;
  onChange: (val: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setTimeout(() => searchInputRef.current?.focus(), 50);
    }
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const allOpts = useMemo(() => {
    if (!options.includes(value)) return [value, ...options];
    return options;
  }, [options, value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allOpts;
    return allOpts.filter((id) => id.toLowerCase().includes(q));
  }, [allOpts, query]);

  const cur = splitId(value);

  return (
    <div className="mdl-pick" ref={containerRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={`mdl-pick-btn${open ? " is-open" : ""}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="mdl-pick-name mono truncate">{cur.name}</span>
        {cur.channel ? <span className="mdl-pick-ch">{cur.channel}</span> : null}
        <Icon name="chevron" size={12} className="mdl-pick-chev" />
      </button>

      {open && (
        <div className="mdl-pick-pop" role="listbox">
          <label className="ti-search mdl-pick-search">
            <Icon name="search" size={13} />
            <input ref={searchInputRef} type="text" placeholder="搜索模型" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
            {query ? (
              <button type="button" className="ti-search-x" aria-label="清空" onClick={() => setQuery("")}>
                <Icon name="close" size={10} />
              </button>
            ) : null}
          </label>

          <div className="mdl-pick-list">
            {filtered.length === 0 ? (
              <div className="mdl-pick-none">没有匹配的模型</div>
            ) : (
              filtered.map((id) => {
                const o = splitId(id);
                const on = id === value;
                return (
                  <button
                    key={id}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={`mdl-pick-opt${on ? " is-on" : ""}`}
                    onClick={() => {
                      onChange(id);
                      setOpen(false);
                    }}
                  >
                    <span className="mono truncate">{o.name}</span>
                    {o.channel ? <span className="mdl-pick-ch">{o.channel}</span> : null}
                    {on ? <Icon name="check" size={13} className="mdl-pick-check" /> : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export interface TryLane {
  /** 现在能不能试。 */
  ready: boolean;
  /** 不能试时说为什么、去哪修。 */
  blocker?: { text: string; hint: string; fix: () => void; fixLabel: string };
  /** 网关认的模型 id。 */
  modelIds: string[];
  /** 脚注：地址 / 当前号 / 通道。 */
  foot: string;
}

export function TryDrawer({
  lane,
  initialModel,
  onClose,
  onGo,
}: {
  lane: TryLane;
  initialModel: string;
  onClose: () => void;
  onGo: (r: Route) => void;
}) {
  const [model, setModel] = useState(initialModel);
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [startingGateway, setStartingGateway] = useState(false);
  const { run, busy, start, stats } = useTryRun();

  async function handleStartGateway() {
    setStartingGateway(true);
    try {
      await gatewayApi.start();
      lane.ready = true;
    } catch {} finally {
      setStartingGateway(false);
    }
  }

  const canStart = (lane.ready || startingGateway) && !busy && prompt.trim() !== "" && model.trim() !== "";

  const head = (
    <div className="mdl-try-head">
      <span className="mdl-logo" aria-hidden>
        <ShellIcon name="flask" size={15} />
      </span>
      <h2 className="mdl-try-title">试一下</h2>
    </div>
  );

  const footer = (
    <>
      <button type="button" className="ti-key is-quiet" onClick={() => onGo(go("playground", { view: "chat", model }))}>
        在体验页继续
        <Icon name="chevron" size={11} />
      </button>
      <button
        type="button"
        className="ti-key is-ink"
        disabled={!canStart}
        onClick={async () => {
          if (!lane.ready) {
            await handleStartGateway();
          }
          void start(model, prompt);
        }}
      >
        {busy ? "发送中…" : !lane.ready ? "开启网关并发送" : "发送"}
      </button>
    </>
  );

  return (
    <Drawer label="试一下" onClose={onClose} head={head} footer={footer}>
      <div className="mdl-try">
        {!lane.ready ? (
          <Banner
            tone="warn"
            title="本地网关未开启"
            action={
              <button type="button" className="ti-key is-sm" disabled={startingGateway} onClick={handleStartGateway}>
                {startingGateway ? "启动中…" : "开启"}
              </button>
            }
          />
        ) : null}

        <div className="mdl-try-field">
          <span className="mdl-try-k">模型</span>
          <ModelDropdown value={model} options={lane.modelIds} disabled={busy} onChange={setModel} />
        </div>

        <div className="mdl-try-field">
          <span className="mdl-try-k">
            提示词
            {prompt !== DEFAULT_PROMPT ? (
              <button type="button" className="mdl-try-reset" onClick={() => setPrompt(DEFAULT_PROMPT)}>
                恢复默认
              </button>
            ) : null}
          </span>
          <div className="mdl-try-box">
            <textarea
              className="mdl-try-input"
              rows={3}
              value={prompt}
              disabled={busy}
              placeholder="输入一句话"
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canStart) {
                  if (!lane.ready) void handleStartGateway();
                  void start(model, prompt);
                }
              }}
            />
            <span className="mdl-try-kbd">
              <kbd>⌘</kbd>
              <kbd>↵</kbd>
              发送
            </span>
          </div>
        </div>

        {run ? <TryResult run={run} stats={stats} busy={busy} /> : null}
      </div>
    </Drawer>
  );
}
