/**
 * 「试一下」抽屉：选一个模型、说一句话，经网关流式回字。
 *
 * 它验证的是客户端会走的那条路——地址、口令、模型映射、接力——所以要求网关正在运行；
 * 没开就在顶上说一句、给一枚「立即开启网关」，发送键也会先把网关开起来再发。
 * 网关开没开以页面的 useRelay 为准（`lane.ready`），这里不自己记一份：以前点了「开启」只改了
 * 传进来的对象，页面一重渲染（Mesh 每 5 秒轮询一次）横幅就又冒了出来。
 */
import { useMemo, useState } from "react";
import { go, type Route } from "../../shell/nav";
import { ShellIcon } from "../../shell/ShellIcon";
import { TryResult } from "../../relay/TryResult";
import { useTryRun } from "../../relay/useTryRun";
import { Kbd } from "../../ui/kbd";
import { Banner, Drawer, Icon, Spinner } from "../../ui/primitives";
import { Select, type SelectOption } from "../../ui/Select";
import { toast } from "../../ui/toast";

const DEFAULT_PROMPT = "用一句话介绍你自己，并说出你是哪个模型。";

/** 体验页从这一格接手：模型、提示词，以及这一句已经试通了的回复。 */
const HANDOFF_KEY = "nexus.playground.handoff";

/** 「通道/模型」拆开：通道退成一枚淡字，模型名是主角。 */
function splitId(id: string): { channel: string; name: string } {
  const slash = id.indexOf("/");
  return slash > 0 ? { channel: id.slice(0, slash), name: id.slice(slash + 1) } : { channel: "", name: id };
}

/**
 * 下拉里的模型：同一来源排在一起；不止一个来源时按来源分组。组名用来源的显示名（`groupLabel`）——
 * 前缀是给网关认的，Mesh 设备的前缀是小写过的设备名，直接当组名就成了「家中台式机 (mac studio)」。
 */
function modelOptions(ids: string[], current: string, groupLabel?: (prefix: string) => string | undefined): SelectOption[] {
  const all = !current || ids.includes(current) ? ids : [current, ...ids];
  const order = [...new Set(all.map((id) => splitId(id).channel))];
  const grouped = order.length > 1;
  return [...all]
    .sort((a, b) => order.indexOf(splitId(a).channel) - order.indexOf(splitId(b).channel))
    .map((id) => {
      const { channel, name } = splitId(id);
      return {
        value: id,
        label: <span className="mono">{name}</span>,
        text: id,
        hint: id,
        group: grouped ? (channel ? (groupLabel?.(channel) ?? channel) : "其他") : undefined,
      };
    });
}

export interface TryLane {
  /** 网关此刻在不在跑。取自页面的 useRelay：别处开关了网关，这里跟着变。 */
  ready: boolean;
  /** 就地开启网关。成功后 `ready` 随页面状态翻成 true；失败抛出。 */
  start: () => Promise<void>;
  /** 能试的对话模型 id。 */
  modelIds: string[];
  /** 模型 id 前缀 → 来源的显示名（通道名、Mesh 设备原名）。下拉分组时当组名；认不出就用前缀。 */
  groupLabel?: (prefix: string) => string | undefined;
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
  const [starting, setStarting] = useState(false);
  const { run, busy, start, stats } = useTryRun();
  const { groupLabel } = lane;
  const options = useMemo(() => modelOptions(lane.modelIds, model, groupLabel), [lane.modelIds, model, groupLabel]);

  /** 开网关：转圈到页面状态也落定为止（横幅和发送键同一帧翻过来），失败用 toast 说原因。 */
  async function openGateway(): Promise<boolean> {
    setStarting(true);
    try {
      await lane.start();
      return true;
    } catch (e) {
      toast.error("开启网关失败", { detail: e });
      return false;
    } finally {
      setStarting(false);
    }
  }

  const canSend = !busy && !starting && prompt.trim() !== "" && model.trim() !== "";

  async function send() {
    if (!canSend) return;
    if (!lane.ready && !(await openGateway())) return;
    void start(model, prompt);
  }

  function continueInPlayground() {
    // 回复只在「这一句、这个模型」已经试通时才带：改过提示词或换了模型，旧回复就对不上了。
    const reply =
      run && run.endedAt && !run.error && !run.failed && run.model === model && run.prompt === prompt && run.text ? run.text : undefined;
    try {
      sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ model, prompt, reply }));
    } catch (e) {
      toast.error("提示词没能带到体验页", { detail: e });
    }
    onGo(go("playground", { view: "chat", model }));
  }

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
      <button type="button" className="ti-key is-quiet" title="回完的这一轮会接成一个对话，接着问不用重跑" onClick={continueInPlayground}>
        在体验页继续
        <Icon name="chevron" size={11} />
      </button>
      <button type="button" className="ti-key is-ink" disabled={!canSend} onClick={() => void send()}>
        {starting ? "正在开启网关…" : busy ? "发送中…" : lane.ready ? "发送" : "开启网关并发送"}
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
              <button type="button" className="ti-key is-sm" disabled={starting} onClick={() => void openGateway()}>
                {starting ? (
                  <>
                    <Spinner />
                    正在开启…
                  </>
                ) : (
                  "立即开启网关"
                )}
              </button>
            }
          />
        ) : null}

        <div className="mdl-try-field">
          <span className="mdl-try-k">模型</span>
          <Select
            value={model}
            options={options}
            onChange={setModel}
            label="模型"
            searchable
            searchPlaceholder="搜索模型"
            emptyText="没有匹配的模型"
            disabled={busy}
            className="is-block mdl-try-model"
            renderValue={(_, v) => {
              const cur = splitId(v ?? "");
              return (
                <>
                  <span className="mono mdl-try-model-name">{cur.name}</span>
                  {cur.channel ? <span className="mdl-try-model-ch">{cur.channel}</span> : null}
                </>
              );
            }}
          />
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
              aria-label="提示词"
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                // 输入法还在选字时的回车 / Esc 是给输入法的。
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  // 抽屉的 Esc 是关。在输入框里按 Esc 多半只是想离开输入框：先让出焦点，再按一次才关，
                  // 免得写好的提示词跟着抽屉一起没了。
                  e.preventDefault();
                  e.currentTarget.blur();
                  return;
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <span className="mdl-try-kbd" aria-hidden>
              <Kbd keys={["mod", "enter"]} />
              发送
            </span>
          </div>
        </div>

        {run ? <TryResult run={run} stats={stats} busy={busy} /> : null}
      </div>
    </Drawer>
  );
}
