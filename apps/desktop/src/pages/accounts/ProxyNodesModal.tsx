/**
 * 账号级代理节点池与分配弹窗。
 *
 * - 节点池：管理 HTTP / HTTPS / SOCKS5 代理节点、测试连通性、查看各节点绑定的账号数量；
 * - 账号分配：按平台为单个账号绑定专属出口节点（或回退全局代理），并支持一键均衡分配。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  accounts as cursorApi,
  antigravity,
  chatgpt,
  claude,
  errorText,
  gateway,
  geminiWeb,
  grok,
  kiro,
  qoder,
  zcode,
} from "../../ipc/api";
import type {
  AccountProxyBinding,
  AutoAssignMode,
  ProxyNode,
} from "../../ipc/types";
import { ACCOUNT_PLATFORMS, type AccountPlatform } from "../../shell/nav";
import { Banner, Icon, Modal, Spinner } from "../../ui/primitives";
import { Segmented } from "../../ui/Segmented";
import { toast } from "../../ui/toast";

type Tab = "nodes" | "assign";

interface SimpleAccount {
  id: string;
  label: string;
}

const ASSIGNABLE_PLATFORMS = ACCOUNT_PLATFORMS.filter((p) => p.id !== "provider");

async function fetchAccountsForPlatform(platform: AccountPlatform): Promise<SimpleAccount[]> {
  switch (platform) {
    case "cursor": {
      const list = await cursorApi.list();
      return list.map((a) => ({ id: a.id, label: a.email || a.id }));
    }
    case "chatgpt": {
      const list = await chatgpt.list();
      return list.map((a) => ({ id: a.id, label: a.email || a.accountRef || a.id }));
    }
    case "antigravity": {
      const list = await antigravity.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "claude": {
      const list = await claude.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "kiro": {
      const list = await kiro.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "grok": {
      const list = await grok.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "qoder": {
      const list = await qoder.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "zcode": {
      const list = await zcode.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    case "gemini-web": {
      const list = await geminiWeb.list();
      return list.map((a) => ({ id: a.id, label: a.label || a.email || a.accountRef || a.id }));
    }
    default:
      return [];
  }
}

export function ProxyNodesModal({
  currentPlatform,
  onClose,
}: {
  currentPlatform: AccountPlatform;
  onClose: () => void;
}) {
  const initialPlatform: AccountPlatform =
    currentPlatform === "provider" ? "chatgpt" : currentPlatform;
  const [tab, setTab] = useState<Tab>("nodes");
  const [nodes, setNodes] = useState<ProxyNode[]>([]);
  const [bindings, setBindings] = useState<AccountProxyBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  // 新增节点表单
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [region, setRegion] = useState("");
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  // 账号分配态
  const [platform, setPlatform] = useState<AccountPlatform>(initialPlatform);
  const [platformAccounts, setPlatformAccounts] = useState<SimpleAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [assigning, setAssigning] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [n, b] = await Promise.all([
        gateway.proxyNodesList(),
        gateway.accountProxyBindingsList(),
      ]);
      setNodes(n);
      setBindings(b);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (tab !== "assign") return;
    let active = true;
    setLoadingAccounts(true);
    void fetchAccountsForPlatform(platform)
      .then((list) => {
        if (active) setPlatformAccounts(list);
      })
      .catch((e) => {
        if (active) toast.error("读取账号列表失败", { detail: e });
      })
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });
    return () => {
      active = false;
    };
  }, [tab, platform]);

  const countByNode = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bindings) {
      map.set(b.nodeId, (map.get(b.nodeId) ?? 0) + 1);
    }
    return map;
  }, [bindings]);

  const bindingFor = useCallback(
    (acctId: string) =>
      bindings.find((b) => b.platform === platform && b.accountId === acctId)?.nodeId ?? "",
    [bindings, platform],
  );

  async function addNode() {
    if (!name.trim() || !url.trim()) return;
    setSaving(true);
    setErr(null);
    try {
      await gateway.proxyNodeUpsert({
        name: name.trim(),
        url: url.trim(),
        region: region.trim() || null,
        enabled: true,
      });
      setName("");
      setUrl("");
      setRegion("");
      await reload();
      toast.ok("已添加代理节点");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  async function toggleNode(node: ProxyNode) {
    try {
      await gateway.proxyNodeUpsert({
        id: node.id,
        name: node.name,
        url: node.url,
        region: node.region ?? null,
        enabled: !node.enabled,
        note: node.note ?? null,
      });
      await reload();
    } catch (e) {
      toast.error("更新节点失败", { detail: e });
    }
  }

  async function removeNode(node: ProxyNode) {
    try {
      await gateway.proxyNodeDelete(node.id);
      await reload();
      toast.ok(`已删除节点「${node.name}」`);
    } catch (e) {
      toast.error("删除节点失败", { detail: e });
    }
  }

  async function testNode(node: ProxyNode) {
    setTestingId(node.id);
    try {
      const res = await gateway.testProxy(node.url);
      toast.ok(`${node.name} 连通：${res.latencyMs}ms`);
    } catch (e) {
      toast.error(`${node.name} 连通测试失败`, { detail: e });
    } finally {
      setTestingId(null);
    }
  }

  async function bindOne(accountId: string, nodeId: string) {
    try {
      const updated = await gateway.accountProxyBind(
        platform,
        accountId,
        nodeId ? nodeId : null,
      );
      setBindings(updated);
      toast.ok(nodeId ? "已更新账号节点" : "已恢复跟随全局代理");
    } catch (e) {
      toast.error("更新账号节点失败", { detail: e });
    }
  }

  async function autoAssign(mode: AutoAssignMode) {
    setAssigning(true);
    try {
      const out = await gateway.accountProxyAutoAssign(platform, mode);
      setBindings(out.bindings);
      toast.ok(
        out.assigned > 0
          ? `已为 ${out.assigned} 个账号均衡分配代理节点（共 ${out.enabledNodes} 个可用节点）`
          : "当前平台账号均已分配节点",
      );
    } catch (e) {
      toast.error("自动分配失败", { detail: e });
    } finally {
      setAssigning(false);
    }
  }

  const enabledNodes = nodes.filter((n) => n.enabled);

  return (
    <Modal
      title="代理节点分配"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", width: "100%" }}>
          <button type="button" className="btn btn-soft" onClick={onClose}>
            完成
          </button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Segmented<Tab>
          value={tab}
          label="节点池或账号分配"
          items={[
            { value: "nodes", label: `节点池 (${nodes.length})` },
            { value: "assign", label: "账号节点分配" },
          ]}
          onChange={setTab}
        />

        {err ? <Banner tone="bad" title={err} /> : null}

        {loading ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 0" }}>
            <Spinner />
            <span>正在加载代理节点配置…</span>
          </div>
        ) : tab === "nodes" ? (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr 0.7fr auto", gap: 8 }}>
              <input
                className="input"
                placeholder="节点名（如 JP-01）"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                className="input mono"
                placeholder="http://127.0.0.1:7890 或 socks5://..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <input
                className="input"
                placeholder="地区（可选）"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving || !name.trim() || !url.trim()}
                onClick={() => void addNode()}
              >
                {saving ? <Spinner /> : "添加"}
              </button>
            </div>

            {nodes.length === 0 ? (
              <Banner
                tone="info"
                title="暂无代理节点"
                hint="添加多个 HTTP / SOCKS5 节点后，可在「账号节点分配」页为每个账号绑定独立出口，或一键均衡分配。"
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 320, overflowY: "auto" }}>
                {nodes.map((node) => (
                  <div
                    key={node.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 500 }}>
                        <span>{node.name}</span>
                        {node.region ? <span className="badge">{node.region}</span> : null}
                        <span className="badge">
                          已分配 {countByNode.get(node.id) ?? 0} 个号
                        </span>
                        {!node.enabled ? <span className="badge">已停用</span> : null}
                      </div>
                      <div className="mono" style={{ fontSize: 12, opacity: 0.72, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {node.url}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        disabled={testingId === node.id}
                        onClick={() => void testNode(node)}
                      >
                        {testingId === node.id ? <Spinner /> : "测试"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        onClick={() => void toggleNode(node)}
                      >
                        {node.enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        onClick={() => void removeNode(node)}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <select
                className="input"
                style={{ width: 180 }}
                value={platform}
                onChange={(e) => setPlatform(e.target.value as AccountPlatform)}
              >
                {ASSIGNABLE_PLATFORMS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  disabled={assigning || enabledNodes.length === 0 || platformAccounts.length === 0}
                  onClick={() => void autoAssign("unbound_only")}
                >
                  分配未绑定账号
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={assigning || enabledNodes.length === 0 || platformAccounts.length === 0}
                  onClick={() => void autoAssign("rebalance_all")}
                >
                  {assigning ? <Spinner /> : "全部重新均衡分配"}
                </button>
              </div>
            </div>

            {enabledNodes.length === 0 ? (
              <Banner tone="warn" title="没有启用中的代理节点，请先在「节点池」添加并启用节点。" />
            ) : null}

            {loadingAccounts ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 0" }}>
                <Spinner />
                <span>正在加载账号…</span>
              </div>
            ) : platformAccounts.length === 0 ? (
              <Banner tone="info" title="当前平台暂无账号" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 320, overflowY: "auto" }}>
                {platformAccounts.map((acct) => (
                  <div
                    key={acct.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "6px 10px",
                      borderRadius: 8,
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <span className="truncate" style={{ flex: 1, fontSize: 13 }}>
                      {acct.label}
                    </span>
                    <select
                      className="input"
                      style={{ width: 220 }}
                      value={bindingFor(acct.id)}
                      onChange={(e) => void bindOne(acct.id, e.target.value)}
                    >
                      <option value="">跟随全局代理 / 直连</option>
                      {nodes.map((n) => (
                        <option key={n.id} value={n.id} disabled={!n.enabled}>
                          {n.name}
                          {n.region ? ` (${n.region})` : ""}
                          {!n.enabled ? " [已停用]" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
