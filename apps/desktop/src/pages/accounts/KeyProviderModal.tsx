/**
 * 添加 / 编辑一家 API Key 供应商。
 *
 * 一把 API Key、一个兼容地址、一张模型清单 —— 和别的平台加一个号是同一件事。模型清单是这家能跑的
 * 上游 id：先「获取模型列表」从它那里拉，勾要用的；拉不到就手填。客户端怎么叫它们在「接入」
 * 里按客户端配。Key 在点保存时才交给 Rust，列表里之后只有尾号；编辑时 Key 留空表示不换。
 * 新建时底部有「同时放入通道」：新加的供应商默认不进任何通道，勾着它加完就能用。
 * 出错一律 toast：弹窗留着，填的东西不丢，改了再点一次。
 */
import { useMemo, useState, type ReactNode } from "react";
import { keyProviders } from "../../ipc/api";
import type { ApiFormat, AuthField, GatewayStatus, KeyProvider } from "../../ipc/types";
import { Icon, Modal, Spinner } from "../../ui/primitives";
import { Select } from "../../ui/Select";
import { toast } from "../../ui/toast";
import { ChannelPickRow, initialChannelPick, type ChannelPick } from "./ChannelChips";
import { loadAutoPlace, saveAutoPlace } from "./channelPlacement";
import { FORMAT_ORDER, PRESETS, baseUrlHint, cleanModels, formatPath, splitModels, type Preset } from "./keyModel";
import "./acct-chatgpt-provider.css";

interface Draft {
  name: string;
  website: string;
  baseUrl: string;
  apiKey: string;
  format: ApiFormat;
  auth: AuthField;
  models: string[];
}

function fromProvider(p: KeyProvider | null): Draft {
  if (!p) {
    return { name: "", website: "", baseUrl: "", apiKey: "", format: "openai_chat", auth: "auth_token", models: [] };
  }
  return {
    name: p.name,
    website: p.website ?? "",
    baseUrl: p.baseUrl,
    apiKey: "",
    format: p.apiFormat,
    auth: p.authField,
    models: [...p.models],
  };
}

/** 下拉里写全名；卡片和筛子上用 `formatLabel` 的短名。 */
const FORMAT_NAME: Record<ApiFormat, string> = {
  anthropic: "Anthropic Messages",
  openai_chat: "OpenAI Chat",
  openai_responses: "OpenAI Responses",
  workbuddy: "WorkBuddy 原生",
  codearts: "华为云 CodeArts",
  doubao: "豆包网页端原生",
};

const FORMAT_OPTIONS = FORMAT_ORDER.map((f) => ({
  value: f,
  label: FORMAT_NAME[f],
  meta: <span className="cgp-opt-meta">{formatPath(f)}</span>,
}));

const AUTH_OPTIONS: Array<{ value: AuthField; label: string; meta: ReactNode }> = [
  { value: "auth_token", label: "Authorization: Bearer", meta: "中转常用" },
  { value: "api_key", label: "x-api-key", meta: "Anthropic 官方" },
];

export function KeyProviderModal({
  initial,
  status = null,
  onClose,
  onSaved,
}: {
  initial: KeyProvider | null;
  /** 页面拉着的网关状态：「同时放入通道」列这个平台已有的通道。 */
  status?: GatewayStatus | null;
  onClose: () => void;
  /** `pick` 是「同时放入通道」的取值；编辑时没有这一行，给 null。 */
  onSaved: (provider: KeyProvider, pick: ChannelPick | null) => void;
}) {
  const editing = initial != null;
  const [draft, setDraft] = useState<Draft>(() => fromProvider(initial));
  const [preset, setPreset] = useState("custom");
  const [catalog, setCatalog] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [typed, setTyped] = useState("");
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [pick, setPick] = useState<ChannelPick>(() => initialChannelPick(status, "provider", loadAutoPlace()));

  function patch(partial: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...partial }));
  }

  function applyPreset(p: Preset) {
    setPreset(p.id);
    setCatalog(null);
    if (p.id === "custom") return;
    setDraft((d) => {
      const namedByPreset = PRESETS.some((x) => x.id !== "custom" && x.label === d.name.trim());
      return {
        ...d,
        name: !d.name.trim() || namedByPreset ? p.label : d.name,
        website: p.website,
        baseUrl: p.baseUrl,
        format: p.format,
        auth: p.auth,
      };
    });
  }

  const has = (id: string) => draft.models.some((m) => m.toLowerCase() === id.toLowerCase());
  const toggle = (id: string) => patch({ models: has(id) ? draft.models.filter((m) => m.toLowerCase() !== id.toLowerCase()) : [...draft.models, id] });
  const addTyped = () => {
    const more = splitModels(typed);
    if (!more.length) return;
    patch({ models: cleanModels([...draft.models, ...more]) });
    setTyped("");
  };

  const shown = useMemo(() => {
    const kw = filter.trim().toLowerCase();
    return (catalog ?? []).filter((id) => !kw || id.toLowerCase().includes(kw));
  }, [catalog, filter]);

  const keyMissing = !editing && !draft.apiKey.trim();
  const blocked = !draft.name.trim() || !draft.baseUrl.trim() || keyMissing || draft.models.length === 0;

  async function fetchModels() {
    setFetching(true);
    try {
      const ids = await keyProviders.models({
        baseUrl: draft.baseUrl,
        apiFormat: draft.format,
        authField: draft.auth,
        apiKey: draft.apiKey.trim() || null,
        providerId: initial?.id ?? null,
      });
      setCatalog(ids);
      setFilter("");
      if (ids.length === 0) toast.info("它没报出任何模型", { detail: "手动加几个模型 id 也行。" });
    } catch (err) {
      toast.error("没拉到模型列表", { detail: err });
    } finally {
      setFetching(false);
    }
  }

  async function save() {
    setSaving(true);
    try {
      const saved = await keyProviders.save({
        id: initial?.id ?? null,
        name: draft.name,
        website: draft.website.trim() || null,
        baseUrl: draft.baseUrl,
        apiFormat: draft.format,
        authField: draft.auth,
        models: draft.models,
        apiKey: draft.apiKey.trim() || null,
      });
      onSaved(saved, editing ? null : pick);
    } catch (err) {
      toast.error(editing ? "没能保存" : "没能添加", { detail: err });
      setSaving(false);
    }
  }

  return (
    <Modal
      wide
      className="prov-modal"
      title={editing ? `编辑 ${initial.name}` : "添加供应商"}
      subtitle="一把 API Key、一个地址、一张模型清单。Key 只存在本机。"
      onClose={onClose}
      footer={
        <>
          <span className="faint tiny grow">{blocked ? (draft.models.length === 0 ? "至少要有一个模型" : keyMissing ? "还差 API Key" : "还差名称或地址") : `${draft.models.length} 个模型`}</span>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={saving || blocked} onClick={() => void save()}>
            {saving ? <Spinner /> : null}
            {editing ? "保存" : "添加"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {!editing ? (
          <div className="connect-chans-bar" role="group" aria-label="常用供应商">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`chan-chip${preset === p.id ? " is-active" : ""}`}
                aria-pressed={preset === p.id}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="fsect">
          <div className="pform-grid">
            <Field label="名称" id="prov-name">
              <input id="prov-name" className="input" value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="例如 DeepSeek" autoFocus={!editing} />
            </Field>
            <Field label="接口格式">
              <Select<ApiFormat>
                value={draft.format}
                options={FORMAT_OPTIONS}
                onChange={(format) => patch({ format })}
                label="接口格式"
              />
            </Field>
          </div>
          <Field label="请求地址" id="prov-url">
            <input id="prov-url" className="input mono" value={draft.baseUrl} onChange={(e) => patch({ baseUrl: e.target.value })} placeholder={draft.format === "anthropic" ? "https://api.example.com/anthropic" : "https://api.example.com/v1"} spellCheck={false} />
            <p className="subtitle" style={{ margin: 0, maxWidth: "none" }}>
              {baseUrlHint(draft.format)}
            </p>
          </Field>
          <div className="pform-grid">
            <Field label="API Key" id="prov-key">
              <div className="input-wrap">
                <input
                  id="prov-key"
                  className="input mono"
                  type={showKey ? "text" : "password"}
                  value={draft.apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => patch({ apiKey: e.target.value })}
                  placeholder={editing ? (initial.keyTail ? `留空不换，现在是 ••••${initial.keyTail}` : "留空不换") : "sk-…"}
                />
                <button type="button" className="input-eye" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? "隐藏 Key" : "显示 Key"} tabIndex={-1}>
                  <Icon name={showKey ? "eyeOff" : "eye"} size={14} />
                </button>
              </div>
            </Field>
            {draft.format === "anthropic" ? (
              <Field label="Key 放在">
                <Select<AuthField> value={draft.auth} options={AUTH_OPTIONS} onChange={(auth) => patch({ auth })} label="Key 放在哪个请求头" />
              </Field>
            ) : (
              <Field label="网站" id="prov-site">
                <input id="prov-site" className="input" value={draft.website} onChange={(e) => patch({ website: e.target.value })} placeholder="可不填，给自己看" spellCheck={false} />
              </Field>
            )}
          </div>
        </div>

        <div className="fsect">
          <div className="fsect-cap">
            <span>模型</span>
            <button type="button" className="btn btn-sm btn-quiet" disabled={fetching || !draft.baseUrl.trim() || (!draft.apiKey.trim() && !initial)} onClick={() => void fetchModels()}>
              {fetching ? <Spinner /> : <Icon name="refresh" size={12} />}
              获取模型列表
            </button>
          </div>
          <p className="subtitle" style={{ margin: 0 }}>
            网关里写成 <code className="mono">provider/模型</code>。同一个模型有几家都声明时，按通道里的顺序接力。
          </p>

          {draft.models.length ? (
            <div className="pchips">
              {draft.models.map((m) => (
                <span key={m} className="pchip mono">
                  {m}
                  <button type="button" aria-label={`去掉 ${m}`} onClick={() => toggle(m)}>
                    <Icon name="close" size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="row" style={{ gap: 6 }}>
            <input
              className="input mono"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTyped();
                }
              }}
              placeholder="手动加模型 id，回车添加，一次可贴几个"
              spellCheck={false}
            />
            <button type="button" className="btn btn-sm" disabled={!typed.trim()} onClick={addTyped}>
              添加
            </button>
          </div>

          {catalog ? (
            <div className="pcat">
              <div className="row-between" style={{ gap: 8 }}>
                <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`在 ${catalog.length} 个里筛选`} />
                <span className="row" style={{ gap: 4, flex: "none" }}>
                  <button type="button" className="btn btn-sm btn-quiet" onClick={() => patch({ models: cleanModels([...draft.models, ...shown]) })}>
                    全选{filter ? "筛出的" : ""}
                  </button>
                  <button type="button" className="btn btn-sm btn-quiet" onClick={() => patch({ models: draft.models.filter((m) => !shown.some((s) => s.toLowerCase() === m.toLowerCase())) })}>
                    全不选
                  </button>
                </span>
              </div>
              <div className="pcat-list">
                {shown.slice(0, 300).map((id) => (
                  <label key={id} className={`pcat-row${has(id) ? " is-on" : ""}`}>
                    <input type="checkbox" className="tick" checked={has(id)} onChange={() => toggle(id)} />
                    <span className="mono truncate">{id}</span>
                  </label>
                ))}
                {!shown.length ? <span className="faint tiny">没有对得上的。</span> : null}
              </div>
            </div>
          ) : null}
        </div>

        {editing ? null : (
          <ChannelPickRow
            status={status}
            platform="provider"
            platformLabel="供应商"
            unit="家"
            value={pick}
            disabled={saving}
            onChange={(next) => {
              setPick(next);
              saveAutoPlace(next.on);
            }}
          />
        )}
      </div>
    </Modal>
  );
}

/** 一个表单字段。下拉（`Select`）是一枚按钮、自己带 aria-label，不给 `id` 就不挂 `htmlFor`。 */
function Field({ id, label, children }: { id?: string; label: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}
