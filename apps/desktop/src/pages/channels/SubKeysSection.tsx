import { useEffect, useState } from "react";
import { crsr, errorText, gateway as gatewayApi } from "../../ipc/api";
import type { SubKeyCreated, SubKeyInput, SubKeyPatch, SubKeyStatement, SubKeyView } from "../../ipc/types";
import { confirm } from "../../ui/confirm";
import { Icon, Modal } from "../../ui/primitives";
import { toast } from "../../ui/toast";

export function SubKeysSection({ publicUrl }: { publicUrl?: string | null }) {
  const [subKeys, setSubKeys] = useState<SubKeyView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createdResult, setCreatedResult] = useState<SubKeyCreated | null>(null);
  const [editingKey, setEditingKey] = useState<SubKeyView | null>(null);
  const [statementKeyId, setStatementKeyId] = useState<string | null>(null);
  const [cursorJwtTarget, setCursorJwtTarget] = useState<SubKeyView | null>(null);

  async function load() {
    setLoading(true);
    try {
      const list = await gatewayApi.subKeysList();
      setSubKeys(list);
    } catch (e) {
      toast.error("读取子密钥失败", { detail: e });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleDelete(key: SubKeyView) {
    const ok = await confirm(`确定删除分发子密钥「${key.label}」（${key.keyHint}）吗？删除后接在此 Key 上的所有客户端与远端 IDE 将立即无法访问。`, {
      title: "删除子密钥？",
      okLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await gatewayApi.subKeyDelete(key.id);
      toast.ok(`已删除子密钥「${key.label}」`);
      void load();
    } catch (e) {
      toast.error("删除子密钥失败", { detail: e });
    }
  }

  async function handleReveal(key: SubKeyView) {
    try {
      const fullKey = await gatewayApi.subKeyReveal(key.id);
      await navigator.clipboard.writeText(fullKey);
      toast.ok("子密钥已复制到剪贴板", { detail: fullKey });
    } catch (e) {
      toast.error("获取子密钥明文失败", { detail: e });
    }
  }

  const keys = subKeys ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="key" size={16} />
            分发子密钥与跑付对账（Sub-Keys & Run-Pay）
          </div>
          <div style={{ fontSize: 12.5, color: "var(--fg-muted, #8b949e)", marginTop: 4 }}>
            为朋友、远程开发机或团队成员分发独立 Key；支持设置专属倍率、用量限额，以及一键生成微信结清对账单。
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size={13} />
            刷新
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={13} />
            新建子密钥
          </button>
        </div>
      </div>

      {keys.length === 0 && !loading ? (
        <div
          style={{
            padding: "36px 20px",
            textAlign: "center",
            background: "var(--bg-surface, #161b22)",
            borderRadius: 10,
            border: "1px dashed var(--border, rgba(255,255,255,0.1))",
            color: "var(--fg-muted, #8b949e)",
          }}
        >
          暂无分发子密钥。点击上方「新建子密钥」为朋友或远端 Cursor IDE 分配访问密钥。
        </div>
      ) : (
        <div
          style={{
            background: "var(--bg-surface, #161b22)",
            borderRadius: 10,
            border: "1px solid var(--border, rgba(255,255,255,0.08))",
            overflowX: "auto",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, textAlign: "left" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border, rgba(255,255,255,0.08))", color: "var(--fg-muted, #8b949e)" }}>
                <th style={{ padding: "10px 14px", fontWeight: 500 }}>备注标签</th>
                <th style={{ padding: "10px 14px", fontWeight: 500 }}>Key 掩码</th>
                <th style={{ padding: "10px 14px", fontWeight: 500 }}>倍率</th>
                <th style={{ padding: "10px 14px", fontWeight: 500 }}>已用额度 / 限额</th>
                <th style={{ padding: "10px 14px", fontWeight: 500 }}>状态</th>
                <th style={{ padding: "10px 14px", fontWeight: 500, textAlign: "right" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => {
                const usedUsd = (k.usedMicros / 1_000_000).toFixed(4);
                const limitUsd = k.quotaMicros ? `$${(k.quotaMicros / 1_000_000).toFixed(2)}` : "不限额";
                const mult = `${(k.multiplierBps / 10000).toFixed(2)}×`;
                return (
                  <tr key={k.id} style={{ borderBottom: "1px solid var(--border, rgba(255,255,255,0.05))" }}>
                    <td style={{ padding: "10px 14px", fontWeight: 500 }}>
                      <div>{k.label}</div>
                      <div style={{ fontSize: 11, color: "var(--fg-muted)", fontFamily: "monospace" }}>{k.id}</div>
                    </td>
                    <td style={{ padding: "10px 14px", fontFamily: "monospace" }}>{k.keyHint}</td>
                    <td style={{ padding: "10px 14px" }}>
                      <span style={{ padding: "2px 6px", borderRadius: 4, background: "rgba(255,255,255,0.06)", fontSize: 12 }}>{mult}</span>
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      <span style={{ color: k.usedMicros > 0 ? "var(--fg, #e6edf3)" : "var(--fg-muted)" }}>${usedUsd}</span>
                      <span style={{ color: "var(--fg-muted)", fontSize: 12 }}> / {limitUsd}</span>
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          fontSize: 12,
                          color: k.enabled ? "var(--ok, #3fb950)" : "var(--fg-muted)",
                        }}
                      >
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: "50%",
                            background: k.enabled ? "var(--ok, #3fb950)" : "var(--fg-muted)",
                          }}
                        />
                        {k.enabled ? "正常" : "暂停"}
                      </span>
                    </td>
                    <td style={{ padding: "10px 14px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <button type="button" className="btn btn-sm btn-quiet" onClick={() => void handleReveal(k)} title="复制完整 Key">
                          复制 Key
                        </button>
                        <button type="button" className="btn btn-sm btn-quiet" onClick={() => setCursorJwtTarget(k)} title="生成 Cursor 直连 JWT">
                          Cursor 接入
                        </button>
                        <button type="button" className="btn btn-sm btn-quiet" onClick={() => setStatementKeyId(k.id)} title="查看对账单与结清">
                          对账单
                        </button>
                        <button type="button" className="btn btn-sm btn-quiet" onClick={() => setEditingKey(k)} title="编辑">
                          编辑
                        </button>
                        <button type="button" className="btn btn-sm btn-quiet" style={{ color: "var(--danger, #ff6b6b)" }} onClick={() => void handleDelete(k)} title="删除">
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {createOpen ? (
        <CreateSubKeyModal
          onClose={() => setCreateOpen(false)}
          onCreated={(res) => {
            setCreateOpen(false);
            setCreatedResult(res);
            void load();
          }}
        />
      ) : null}

      {createdResult ? (
        <KeyRevealModal result={createdResult} onClose={() => setCreatedResult(null)} />
      ) : null}

      {editingKey ? (
        <EditSubKeyModal
          subKey={editingKey}
          onClose={() => setEditingKey(null)}
          onSaved={() => {
            setEditingKey(null);
            void load();
          }}
        />
      ) : null}

      {statementKeyId ? (
        <SubKeyStatementModal
          subKeyId={statementKeyId}
          onClose={() => setStatementKeyId(null)}
          onSettled={() => {
            void load();
          }}
        />
      ) : null}

      {cursorJwtTarget ? (
        <CursorRemoteConnectModal
          subKey={cursorJwtTarget}
          publicUrl={publicUrl}
          onClose={() => setCursorJwtTarget(null)}
        />
      ) : null}
    </div>
  );
}

function CreateSubKeyModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (res: SubKeyCreated) => void;
}) {
  const [label, setLabel] = useState("");
  const [multiplier, setMultiplier] = useState(1.0);
  const [quota, setQuota] = useState("");
  const [rpm, setRpm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const input: SubKeyInput = {
        label: label.trim(),
        multiplierBps: Math.round((multiplier || 1.0) * 10000),
        quotaMicros: quota ? Math.round(parseFloat(quota) * 1_000_000) : null,
        rpmLimit: rpm ? parseInt(rpm, 10) : null,
      };
      const res = await gatewayApi.subKeyCreate(input);
      onCreated(res);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="新建分发子密钥" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label>
          <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>使用者备注 / 标签 *</div>
          <input
            className="input"
            autoFocus
            required
            placeholder="如：张三、朋友A、远程开发机"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>计费倍率 (Multiplier)</div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                className="input mono"
                type="number"
                step="0.05"
                min="0.1"
                max="100"
                value={multiplier}
                onChange={(e) => setMultiplier(parseFloat(e.target.value) || 1.0)}
              />
              <span style={{ color: "var(--fg-muted)" }}>×</span>
            </div>
          </label>

          <label>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>消费限额 (USD, 可选)</div>
            <input
              className="input mono"
              type="number"
              step="1"
              min="0"
              placeholder="留空不限额"
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
            />
          </label>
        </div>

        <label>
          <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>RPM 速率限制 (每分钟请求数, 可选)</div>
          <input
            className="input mono"
            type="number"
            step="5"
            min="1"
            placeholder="留空不限速"
            value={rpm}
            onChange={(e) => setRpm(e.target.value)}
          />
        </label>

        {error ? <div style={{ fontSize: 12, color: "var(--danger, #ff6b6b)" }}>{error}</div> : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !label.trim()}>
            {busy ? "创建中…" : "立即创建"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function KeyRevealModal({
  result,
  onClose,
}: {
  result: SubKeyCreated;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(result.key);
    setCopied(true);
    toast.ok("Key 已复制到剪贴板");
  }

  return (
    <Modal title="子密钥创建成功" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--fg-muted, #8b949e)" }}>
          已为「<strong>{result.subKey.label}</strong>」生成独立分发 Key。<strong>明文 Key 仅展示这一次</strong>，关闭后将无法再次查看完整明文。
        </p>

        <div
          style={{
            padding: "12px 14px",
            borderRadius: 8,
            background: "rgba(0,0,0,0.3)",
            border: "1px solid var(--border, rgba(255,255,255,0.1))",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <code style={{ fontSize: 13.5, color: "var(--accent, #58a6ff)", wordBreak: "break-all" }}>
            {result.key}
          </code>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void copy()}>
            {copied ? "已复制" : "复制"}
          </button>
        </div>

        <div style={{ fontSize: 12, color: "var(--fg-muted, #8b949e)", lineHeight: 1.55 }}>
          使用者可在各种标准 OpenAI / Anthropic 客户端里填入该 Key 作为 <code>Authorization: Bearer</code>，或在 Web 管理后台直接用此 Key 登录进入纯净游乐场与自查对账单。
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            我已妥善保存，关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}

function EditSubKeyModal({
  subKey,
  onClose,
  onSaved,
}: {
  subKey: SubKeyView;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState(subKey.label);
  const [enabled, setEnabled] = useState(subKey.enabled);
  const [multiplier, setMultiplier] = useState(subKey.multiplierBps / 10000);
  const [quota, setQuota] = useState(subKey.quotaMicros ? String(subKey.quotaMicros / 1_000_000) : "");
  const [rpm, setRpm] = useState(subKey.rpmLimit ? String(subKey.rpmLimit) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const patch: SubKeyPatch = {
        label: label.trim(),
        enabled,
        multiplierBps: Math.round((multiplier || 1.0) * 10000),
        quotaMicros: quota ? Math.round(parseFloat(quota) * 1_000_000) : -1,
        rpmLimit: rpm ? parseInt(rpm, 10) : 0,
      };
      await gatewayApi.subKeyUpdate(subKey.id, patch);
      toast.ok("子密钥配置已更新");
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`编辑子密钥 · ${subKey.label}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label>
          <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>使用者备注 / 标签 *</div>
          <input className="input" required value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span style={{ fontSize: 13 }}>启用该子密钥（取消勾选将立刻拒绝此 Key 的全部请求）</span>
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>计费倍率 (Multiplier)</div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                className="input mono"
                type="number"
                step="0.05"
                min="0.1"
                max="100"
                value={multiplier}
                onChange={(e) => setMultiplier(parseFloat(e.target.value) || 1.0)}
              />
              <span style={{ color: "var(--fg-muted)" }}>×</span>
            </div>
          </label>

          <label>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>消费限额 (USD)</div>
            <input
              className="input mono"
              type="number"
              step="1"
              min="0"
              placeholder="留空不限额"
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
            />
          </label>
        </div>

        <label>
          <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>RPM 速率限制</div>
          <input
            className="input mono"
            type="number"
            step="5"
            min="1"
            placeholder="留空不限速"
            value={rpm}
            onChange={(e) => setRpm(e.target.value)}
          />
        </label>

        {error ? <div style={{ fontSize: 12, color: "var(--danger, #ff6b6b)" }}>{error}</div> : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !label.trim()}>
            {busy ? "保存中…" : "保存修改"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function SubKeyStatementModal({
  subKeyId,
  onClose,
  onSettled,
}: {
  subKeyId: string;
  onClose: () => void;
  onSettled: () => void;
}) {
  const [statement, setStatement] = useState<SubKeyStatement | null>(null);
  const [cnyRate, setCnyRate] = useState<number>(7.2);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  async function load(rate: number) {
    setLoading(true);
    try {
      const res = await gatewayApi.subKeyStatement(subKeyId, rate);
      setStatement(res);
    } catch (err) {
      toast.error("读取对账单失败", { detail: err });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(cnyRate);
  }, [subKeyId]);

  async function copyWeChat() {
    if (!statement?.receiptText) return;
    await navigator.clipboard.writeText(statement.receiptText);
    toast.ok("微信结账单文案已复制到剪贴板");
  }

  async function handleSettleReset() {
    const ok = await confirm(
      `确定结清「${statement?.label || subKeyId}」的当前账期吗？\n\n结清后，该子密钥已累计的 $${statement?.payableUsd.toFixed(4)} 将归零，并立即开始记录全新的计费账期。`,
      {
        title: "结清并重置账期？",
        okLabel: "结清归零",
        danger: true,
      },
    );
    if (!ok) return;
    setBusy(true);
    try {
      await gatewayApi.subKeySettleReset(subKeyId);
      toast.ok("账期已结清归零！");
      onSettled();
      void load(cnyRate);
    } catch (err) {
      toast.error("结清失败", { detail: err });
    } finally {
      setBusy(false);
    }
  }

  const s = statement;

  return (
    <Modal title={s ? `跑付对账单 · ${s.label}` : "正在生成账单…"} onClose={onClose}>
      {loading || !s ? (
        <div style={{ padding: "40px 0", textAlign: "center", color: "var(--fg-muted)" }}>
          正在聚合账单明细…
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, 1fr)",
              gap: 12,
              padding: "14px 16px",
              background: "rgba(0,0,0,0.25)",
              borderRadius: 8,
              border: "1px solid var(--border, rgba(255,255,255,0.08))",
            }}
          >
            <div>
              <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>应结总额 (USD / CNY)</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: "var(--accent, #58a6ff)", marginTop: 2 }}>
                ${s.payableUsd.toFixed(4)}
                <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-muted)", marginLeft: 6 }}>
                  (¥{s.payableCny.toFixed(2)})
                </span>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>总请求次数 (成功 / 全部)</div>
              <div style={{ fontSize: 16, fontWeight: 600, marginTop: 4 }}>
                {s.okCalls} / {s.calls}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>换算汇率 (USD→CNY)</div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                <input
                  type="number"
                  step="0.05"
                  className="input mono"
                  style={{ width: 70, height: 26, fontSize: 12 }}
                  value={cnyRate}
                  onChange={(e) => {
                    const r = parseFloat(e.target.value) || 7.2;
                    setCnyRate(r);
                    void load(r);
                  }}
                />
              </div>
            </div>
          </div>

          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>模型消费明细</div>
            {s.byModel.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--fg-muted)" }}>当前周期暂无请求产生。</div>
            ) : (
              <div
                style={{
                  maxHeight: 180,
                  overflowY: "auto",
                  border: "1px solid var(--border, rgba(255,255,255,0.08))",
                  borderRadius: 6,
                }}
              >
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, textAlign: "left" }}>
                  <thead>
                    <tr style={{ background: "rgba(255,255,255,0.04)", borderBottom: "1px solid var(--border)" }}>
                      <th style={{ padding: "6px 10px" }}>模型</th>
                      <th style={{ padding: "6px 10px" }}>请求数</th>
                      <th style={{ padding: "6px 10px" }}>输入 / 输出 Token</th>
                      <th style={{ padding: "6px 10px", textAlign: "right" }}>计费额 (USD)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.byModel.map((m) => (
                      <tr key={m.model} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                        <td style={{ padding: "6px 10px", fontFamily: "monospace" }}>{m.model}</td>
                        <td style={{ padding: "6px 10px" }}>{m.calls} 次</td>
                        <td style={{ padding: "6px 10px", color: "var(--fg-muted)" }}>
                          {m.inputTokens} / {m.outputTokens}
                        </td>
                        <td style={{ padding: "6px 10px", textAlign: "right", fontFamily: "monospace" }}>
                          ${(m.billedMicros / 1_000_000).toFixed(4)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {s.receiptText ? (
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 500 }}>微信对账单预渲染文本</span>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => void copyWeChat()}>
                  复制微信文案
                </button>
              </div>
              <textarea
                readOnly
                className="input mono"
                style={{ width: "100%", height: 110, fontSize: 12, resize: "none" }}
                value={s.receiptText}
              />
            </div>
          ) : null}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || s.payableUsd === 0}
              onClick={() => void handleSettleReset()}
            >
              结清归零并开启新账期
            </button>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function CursorRemoteConnectModal({
  subKey,
  publicUrl,
  onClose,
}: {
  subKey: SubKeyView;
  publicUrl?: string | null;
  onClose: () => void;
}) {
  const [jwt, setJwt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [method, setMethod] = useState<"cli" | "script" | "raw">("cli");

  useEffect(() => {
    let alive = true;
    gatewayApi
      .mintCursorJwt(subKey.id)
      .then((token) => {
        if (alive) setJwt(token);
      })
      .catch((err) => {
        toast.error("生成 Cursor JWT 失败", { detail: err });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [subKey.id]);

  const endpoint = publicUrl?.trim() || "http://<服务器公网IP>:8787";
  const cliCmd = `nexusd cursor connect --url "${endpoint}" --jwt "${jwt || "<JWT>"}" --shim`;
  const rawCmd = `cursor --test-backend-url "${endpoint}"`;
  const pythonCmd = `python3 -c "import sqlite3, os, sys, subprocess; h=os.path.expanduser('~'); p=os.path.join(h, 'Library/Application Support/Cursor/User/globalStorage/state.vscdb') if sys.platform=='darwin' else os.path.join(h, '.config/Cursor/User/globalStorage/state.vscdb'); os.makedirs(os.path.dirname(p), exist_ok=True); c=sqlite3.connect(p); c.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value TEXT)'); c.execute('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (\\'cursorAuth/accessToken\\', ?)', ('${jwt || ""}',)); c.execute('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (\\'cursorAuth/refreshToken\\', ?)', ('${jwt || ""}',)); c.execute('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (\\'cursorAuth/stripeMembershipType\\', \\'pro\\')'); c.execute('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (\\'cursorAuth/stripeSubscriptionStatus\\', \\'active\\')'); c.commit(); c.close(); subprocess.run(['cursor', '--test-backend-url', '${endpoint}'])"`;

  async function launchDirectly() {
    if (!jwt) return;
    setLaunching(true);
    try {
      await crsr.directLaunchRemote(endpoint, jwt);
      toast.ok("已通过云端直连模式启动本机 Cursor");
      onClose();
    } catch (e) {
      toast.error("启动失败", { detail: e });
    } finally {
      setLaunching(false);
    }
  }

  const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  return (
    <Modal title={`Cursor 云端直连池接入 · ${subKey.label}`} onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "var(--fg-muted, #8b949e)" }}>
          本功能允许远端或本机的 Cursor IDE 直接接入当前服务端 Nexus 网关号池。无需修改 Cursor 核心二进制，原生 Connect-RPC 流式极速体验。
        </p>

        <div style={{ display: "flex", gap: 8, borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${method === "cli" ? "btn-primary" : "btn-quiet"}`}
            onClick={() => setMethod("cli")}
          >
            Nexus CLI (推荐)
          </button>
          <button
            type="button"
            className={`btn btn-sm ${method === "script" ? "btn-primary" : "btn-quiet"}`}
            onClick={() => setMethod("script")}
          >
            免装脚本 (Python 一键)
          </button>
          <button
            type="button"
            className={`btn btn-sm ${method === "raw" ? "btn-primary" : "btn-quiet"}`}
            onClick={() => setMethod("raw")}
          >
            基础启动参数
          </button>
        </div>

        {method === "cli" ? (
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>
              使用 Nexus CLI（自动配置凭证与守护垫片）：
            </div>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 6,
                background: "rgba(0,0,0,0.3)",
                border: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <code style={{ fontSize: 12, fontFamily: "monospace", color: "var(--fg)", wordBreak: "break-all" }}>
                {cliCmd}
              </code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard.writeText(cliCmd);
                  toast.ok("CLI 命令已复制");
                }}
              >
                复制
              </button>
            </div>
          </div>
        ) : method === "script" ? (
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>
              macOS / Linux 终端一键连接（免安装 Nexus，直接注入 SQLite 并启动）：
            </div>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 6,
                background: "rgba(0,0,0,0.3)",
                border: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <code
                style={{
                  fontSize: 11,
                  fontFamily: "monospace",
                  color: "var(--fg)",
                  maxHeight: 70,
                  overflowY: "auto",
                  wordBreak: "break-all",
                }}
              >
                {pythonCmd}
              </code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard.writeText(pythonCmd);
                  toast.ok("脚本已复制");
                }}
              >
                复制
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>零补丁启动命令：</div>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 6,
                background: "rgba(0,0,0,0.3)",
                border: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <code style={{ fontSize: 12.5, fontFamily: "monospace", color: "var(--fg)" }}>{rawCmd}</code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard.writeText(rawCmd);
                  toast.ok("命令已复制");
                }}
              >
                复制
              </button>
            </div>
          </div>
        )}

        <div>
          <div style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 4 }}>签发的专属 Nexus Cursor JWT：</div>
          {loading ? (
            <div style={{ fontSize: 12, color: "var(--fg-muted)" }}>正在生成三段式 HS256 凭证…</div>
          ) : (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 6,
                background: "rgba(0,0,0,0.3)",
                border: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <code style={{ fontSize: 11, fontFamily: "monospace", wordBreak: "break-all", color: "var(--accent)" }}>
                {jwt}
              </code>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  if (jwt) {
                    void navigator.clipboard.writeText(jwt);
                    toast.ok("JWT 已复制");
                  }
                }}
              >
                复制
              </button>
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
          {isTauri ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!jwt || launching}
              onClick={() => void launchDirectly()}
            >
              {launching ? "正在启动…" : "本机一键直连启动 Cursor"}
            </button>
          ) : (
            <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>
              当前处于 Web 管理台，可在目标机器终端执行上方复制命令接入。
            </span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}
