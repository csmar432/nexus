/**
 * 新建 / 编辑一条通道：选平台 → 起名字和前缀 → 挑号。
 *
 * 通道是用户建的：同一个平台可以建好几条（工作 / 个人），每条只用挑进来的那几个号。
 * 前缀建好之后不能改——客户端配置里写的就是它；名字和号随时能换。删掉的通道前缀留作墓碑，
 * 客户端里还写着它的请求会被明确拒绝，不会悄悄落到别的通道上去。
 */
import { useEffect, useMemo, useState } from "react";
import {
  accountState,
  defaultPicks,
  normalizeSlug,
  PLATFORM_ROUTE_PREFIXES,
  slugProblem,
  suggestLabel,
  suggestSlug,
} from "../../gateway/channelForm";
import type { LocalChannel } from "../../gateway/channels";
import { gateway as gatewayApi } from "../../ipc/api";
import type { GatewayStatus, PlatformAccountView } from "../../ipc/types";
import { ChannelLogo } from "../../relay/ChannelPicker";
import { ACCOUNT_PLATFORMS, go, type AccountPlatform, type Route } from "../../shell/nav";
import { confirm } from "../../ui/confirm";
import { Icon, Modal } from "../../ui/primitives";

/** 能建通道的平台：账号页的页签去掉 Cursor（它的对话中转已经停用，号池另说）。 */
export const CHANNEL_PLATFORMS = ACCOUNT_PLATFORMS.filter((p) => p.id !== "cursor");

export function platformLabel(id: string): string {
  if (id === "gemini-web") return "Gemini Web";
  return ACCOUNT_PLATFORMS.find((p) => p.id === id)?.label ?? id;
}

export type EditorTarget = { mode: "create"; platform?: string | null } | { mode: "edit"; channel: LocalChannel };

export function ChannelEditor({
  target,
  channels,
  clientsOf,
  isDefault,
  isLent,
  onClose,
  onDone,
  onGo,
}: {
  target: EditorTarget;
  /** 本机的全部通道：算前缀有没有重名、这个平台已经有几条。 */
  channels: LocalChannel[];
  /** 哪些客户端此刻接在这条通道上：删之前要说。 */
  clientsOf: (id: string) => string[];
  isDefault: (id: string) => boolean;
  isLent: (id: string) => boolean;
  onClose: () => void;
  onDone: (status: GatewayStatus, notice: string) => void;
  onGo: (r: Route) => void;
}) {
  const editing = target.mode === "edit" ? target.channel : null;
  const userChannels = useMemo(() => channels.filter((c) => c.kind !== "mesh" && c.id !== "cursor"), [channels]);
  const [platform, setPlatform] = useState<string | null>(editing?.platform ?? (target.mode === "create" ? target.platform ?? null : null));
  const taken = useMemo(() => userChannels.filter((c) => c.id !== editing?.id).map((c) => c.id), [userChannels, editing]);
  const samePlatform = useMemo(() => userChannels.filter((c) => c.platform === platform && c.id !== editing?.id), [userChannels, platform, editing]);

  const [label, setLabel] = useState(editing?.label ?? "");
  const [slug, setSlug] = useState(editing?.id ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [accounts, setAccounts] = useState<PlatformAccountView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(editing?.members.map((m) => m.id) ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 选好平台：拉这个平台的号，新建时顺手起好名字和前缀、勾上默认的号。
  useEffect(() => {
    if (!platform) return;
    let alive = true;
    setAccounts(null);
    setLoadError(null);
    if (!editing) {
      setLabel(suggestLabel(platformLabel(platform), samePlatform.length));
      // 这个平台已经有通道时，平台名本身是那条通道的别名（`claude/…` 落在它上面）：默认前缀不去抢它。
      setSlug(suggestSlug(platform, samePlatform.length > 0 ? [...taken, platform] : taken));
      setSlugTouched(false);
    }
    gatewayApi
      .channelAccounts(platform)
      .then((list) => {
        if (!alive) return;
        setAccounts(list);
        if (!editing) setPicked(new Set(defaultPicks(list)));
      })
      .catch((e: unknown) => {
        if (alive) setLoadError(errorText(e));
      });
    return () => {
      alive = false;
    };
    // 只在换平台时重来：名字和前缀之后归用户。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform]);

  const slugError = editing ? null : platform ? slugProblem(slug, platform, taken, platformLabel) : null;
  /** 成员里有、但账号已经删掉了的：照样列出来，用户能看见、能取消勾选。 */
  const orphans = useMemo(
    () => (editing?.members ?? []).filter((m) => !(accounts ?? []).some((a) => a.id === m.id)),
    [editing, accounts],
  );
  const firstOfPlatform = editing ? userChannels.find((c) => c.platform === platform)?.id === editing.id : samePlatform.length === 0;
  /**
   * 新前缀正好是平台的别名、而这个别名此刻落在另一条通道上（只有一条 Claude 通道叫 `claude-work`，
   * `claude/…` 就落在它上面）：建好之后 `claude/…` 改落到新的这条。客户端里这么写的会换一池号，得说出来。
   */
  const takesAliasFrom = !editing
    ? (samePlatform.find((c) => c.prefixes.some((p) => p.toLowerCase() === `${normalizeSlug(slug)}/`)) ?? null)
    : null;
  /** 排在最前的那条还认平台自己的前缀：编辑时照快照报的列，新建时照平台的列（去掉和自己同名的）。 */
  const extraPrefixes = editing
    ? editing.prefixes.slice(1).map((p) => p.replace(/\/$/, ""))
    : firstOfPlatform
      ? (PLATFORM_ROUTE_PREFIXES[platform ?? ""] ?? []).filter((p) => p !== normalizeSlug(slug))
      : [];

  function toggle(id: string, on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function save() {
    if (!platform) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        const status = await gatewayApi.updateChannel(editing.id, { label: label.trim() || editing.id, members: [...picked] });
        onDone(status, `已保存「${label.trim() || editing.id}」`);
      } else {
        const id = normalizeSlug(slug);
        const status = await gatewayApi.createChannel({ platform, id, label: label.trim() || null, members: [...picked] });
        onDone(status, `已新建通道「${label.trim() || id}」`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!editing) return;
    const clients = clientsOf(editing.id);
    const lines = [
      `客户端里写着 ${editing.id}/… 的请求会被明确拒绝。`,
      clients.length ? `${clients.join("、")} 正接在这条通道上，删除后要到「接入」页给它们换一条。` : null,
      isDefault(editing.id) ? "它是默认通道：没写前缀的请求会被拒绝，直到你另设一条默认通道。" : null,
      isLent(editing.id) ? "它正借给 Mesh 设备，删除后一并停借。" : null,
      "账号本身不受影响，还在账号页里。",
    ].filter(Boolean);
    const ok = await confirm(
      <ul className="chn-confirm-list">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>,
      { title: `删除通道「${editing.label}」？`, okLabel: "删除", danger: true },
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const status = await gatewayApi.deleteChannel(editing.id);
      onDone(status, `已删除通道「${editing.label}」`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  const accountsPage = () => {
    onClose();
    onGo(go("accounts", { platform: platform as AccountPlatform }));
  };

  // ── 第一步：选平台 ──
  if (!platform) {
    return (
      <Modal className="chn-modal is-wide" onClose={onClose} title="新建通道" footer={<button type="button" className="ti-key" onClick={onClose}>取消</button>}>
        <div className="chn-dialog">
          <p className="chn-dialog-lead">选一个平台，再挑几个号放进来，它就是一条通道。同一个平台可以建好几条，各用各的号。</p>
          <div className="chn-vendors">
            {CHANNEL_PLATFORMS.map((p) => {
              const n = userChannels.filter((c) => c.platform === p.id).length;
              return (
                <button key={p.id} type="button" className="chn-vendor" onClick={() => setPlatform(p.id)}>
                  <span className="chn-logo is-sm" aria-hidden>
                    <ChannelLogo id={p.id} size={16} />
                  </span>
                  <span className="chn-names">
                    <span className="chn-vendor-name truncate">{p.label}</span>
                    <span className="chn-prefix truncate">{n > 0 ? `已有 ${n} 条` : "还没有通道"}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </Modal>
    );
  }

  // ── 第二步：名字、前缀、号 ──
  const list = accounts ?? [];
  const pickedCount = [...picked].length;
  const canSave = !busy && accounts !== null && !slugError && (editing ? true : Boolean(normalizeSlug(slug)));
  const title = editing ? `编辑通道 · ${editing.label}` : `新建 ${platformLabel(platform)} 通道`;

  return (
    <Modal
      className="chn-modal is-wide"
      onClose={onClose}
      title={title}
      footer={
        <>
          {editing ? (
            <button type="button" className="ti-key is-quiet is-danger" disabled={busy} onClick={() => void remove()}>
              <Icon name="trash" size={13} />
              删除通道
            </button>
          ) : null}
          <span className="grow" />
          <button type="button" className="ti-key" onClick={onClose}>
            取消
          </button>
          <button type="button" className="ti-key is-ink" disabled={!canSave} onClick={() => void save()}>
            {busy ? "正在保存…" : editing ? "保存" : "创建通道"}
          </button>
        </>
      }
    >
      <div className="chn-dialog">
        <div className="chn-editor-platform">
          <span className="chn-logo is-sm" aria-hidden>
            <ChannelLogo id={platform} size={16} />
          </span>
          <span className="chn-editor-platform-name">{platformLabel(platform)}</span>
          {!editing ? (
            <button type="button" className="ti-key is-sm is-quiet" onClick={() => setPlatform(null)}>
              换一个平台
            </button>
          ) : null}
        </div>

        <label className="chn-field">
          <span className="chn-field-head">
            <span className="chn-field-k">名称</span>
            <span className="chn-field-hint">只给自己看，随时能改</span>
          </span>
          <input className="chn-input" value={label} maxLength={40} placeholder={platformLabel(platform)} onChange={(e) => setLabel(e.target.value)} />
        </label>

        <label className="chn-field">
          <span className="chn-field-head">
            <span className="chn-field-k">前缀</span>
            <span className={`chn-field-hint${slugError && slugTouched ? " is-bad" : ""}`}>
              {editing ? "建好之后不能改：客户端配置里写的就是它" : slugError && slugTouched ? slugError : "小写字母、数字、连字符"}
            </span>
          </span>
          <div className="chn-slug">
            <input
              className={`chn-input mono${slugError && slugTouched ? " is-bad" : ""}`}
              value={slug}
              readOnly={Boolean(editing)}
              maxLength={40}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => {
                setSlug(e.target.value);
                setSlugTouched(true);
              }}
              onBlur={() => setSlugTouched(true)}
            />
            <span className="chn-slug-tail mono">/模型名</span>
          </div>
          <span className="chn-field-note">
            客户端里写 <span className="mono">{normalizeSlug(slug) || "…"}/模型名</span> 就走这条通道
            {extraPrefixes.length > 0 ? (
              <>
                ；它是这个平台排在最前的一条，
                {extraPrefixes.map((p, i) => (
                  <span key={p}>
                    {i > 0 ? "、" : null}
                    <span className="mono">{p}/…</span>
                  </span>
                ))}
                {" "}这样的写法也落到它
              </>
            ) : null}
            。
          </span>
          {takesAliasFrom ? (
            <span className="chn-field-note is-warn">
              现在写 <span className="mono">{normalizeSlug(slug)}/…</span> 的请求落在「{takesAliasFrom.label}」上，建好之后改落到这条，用的是这条通道里的号。
            </span>
          ) : null}
        </label>

        <div className="chn-field">
          <span className="chn-field-head">
            <span className="chn-field-k">
              {platform === "provider" ? "供应商" : "账号"}
              {list.length > 0 ? (
                <span className="chn-field-count">
                  已选 {pickedCount} / {list.length + orphans.length}
                </span>
              ) : null}
            </span>
            {list.length > 1 ? (
              <span className="chn-picks-all">
                <button type="button" className="linkish" onClick={() => setPicked(new Set(list.filter((a) => a.usable).map((a) => a.id)))}>
                  选全部能用的
                </button>
                <button type="button" className="linkish" onClick={() => setPicked(new Set())}>
                  全不选
                </button>
              </span>
            ) : null}
          </span>
          {loadError ? <p className="chn-dialog-err">{loadError}</p> : null}
          {accounts === null && !loadError ? <div className="skeleton" style={{ height: 76 }} /> : null}
          {accounts !== null && list.length === 0 && orphans.length === 0 ? (
            <div className="chn-picks-empty">
              <span>还没有 {platformLabel(platform)} {platform === "provider" ? "供应商" : "账号"}。可以先建通道，之后再往里加号。</span>
              <button type="button" className="ti-key is-sm" onClick={accountsPage}>
                <Icon name="plus" size={12} />
                去添加{platform === "provider" ? "供应商" : "账号"}
              </button>
            </div>
          ) : null}
          {list.length + orphans.length > 0 ? (
            <ul className="chn-picks" aria-label="挑进这条通道的号">
              {list.map((a) => {
                const st = accountState(a);
                const elsewhere = a.channels.filter((c) => c !== editing?.id);
                return (
                  <li key={a.id}>
                    <label className={`chn-pick${picked.has(a.id) ? " is-on" : ""}`}>
                      <input type="checkbox" checked={picked.has(a.id)} onChange={(e) => toggle(a.id, e.target.checked)} />
                      <span className="chn-pick-name truncate" title={a.label}>
                        {a.label}
                      </span>
                      {elsewhere.length > 0 ? (
                        <span className="chn-pick-also truncate" title={`也在 ${elsewhere.join("、")}`}>
                          也在 {elsewhere.join("、")}
                        </span>
                      ) : null}
                      <span className={`chn-pick-state is-${st.tone}`}>{st.text}</span>
                    </label>
                  </li>
                );
              })}
              {orphans.map((m) => (
                <li key={m.id}>
                  <label className={`chn-pick${picked.has(m.id) ? " is-on" : ""}`}>
                    <input type="checkbox" checked={picked.has(m.id)} onChange={(e) => toggle(m.id, e.target.checked)} />
                    <span className="chn-pick-name truncate" title={m.label}>
                      {m.label}
                    </span>
                    <span className="chn-pick-state is-bad">已删除</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
          {list.length > 0 ? (
            <span className="chn-field-note">
              暂停的号留在通道里但不接请求；到账号页把它打开就回来了。新加的号不会自动进任何通道。
              <button type="button" className="linkish" onClick={accountsPage}>
                管理 {platformLabel(platform)} {platform === "provider" ? "供应商" : "账号"}
              </button>
            </span>
          ) : null}
          {pickedCount === 0 && list.length > 0 ? (
            <span className="chn-field-note is-warn">一个号都不选，这条通道就接不了请求。</span>
          ) : null}
        </div>

        {error ? <p className="chn-dialog-err">{error}</p> : null}
      </div>
    </Modal>
  );
}

function errorText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return String(e);
}
