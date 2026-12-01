//! 账号级代理节点池与「账号 → 出口节点」分配持久化。
//!
//! 存放在 `settings` 表（`gateway.proxy_nodes` 与 `gateway.account_proxy_bindings`），
//! 随整库备份一起迁移，无需引入破坏性的表结构变更。
//!
//! - 每个节点代表一个 HTTP / HTTPS / SOCKS5 / SOCKS5H 出口代理；
//! - 账号可以手动绑定到某个启用中的节点，也可以按平台一键均衡分配；
//! - 未绑定（或绑定节点被停用/删除）的账号自动回退到网关全局代理（或直连）。

use crate::{settings, Db};
use nexus_core::{now_iso, AppError, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const KEY_NODES: &str = "gateway.proxy_nodes";
const KEY_BINDINGS: &str = "gateway.account_proxy_bindings";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNode {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNodeInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProxyBinding {
    pub platform: String,
    pub account_id: String,
    pub node_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AutoAssignMode {
    /// 只给尚未绑定（或原绑定节点已失效）的账号分配节点，保留已绑定的账号。
    #[default]
    UnboundOnly,
    /// 将该平台全部账号重新均衡分配到当前启用中的节点池。
    RebalanceAll,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoAssignOutcome {
    pub platform: String,
    pub assigned: usize,
    pub total_accounts: usize,
    pub enabled_nodes: usize,
    pub bindings: Vec<AccountProxyBinding>,
}

fn normalize_platform(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

pub fn list_nodes(db: &Db) -> Vec<ProxyNode> {
    settings::get_or::<Vec<ProxyNode>>(db, KEY_NODES, Vec::new())
}

fn save_nodes(db: &Db, nodes: &[ProxyNode]) -> Result<()> {
    settings::set(db, KEY_NODES, &nodes)
}

pub fn list_bindings(db: &Db) -> Vec<AccountProxyBinding> {
    settings::get_or::<Vec<AccountProxyBinding>>(db, KEY_BINDINGS, Vec::new())
}

fn save_bindings(db: &Db, bindings: &[AccountProxyBinding]) -> Result<()> {
    settings::set(db, KEY_BINDINGS, &bindings)
}

/// 新建或更新一个代理节点。`url` 应由调用方先完成格式校验与规整。
pub fn upsert_node(db: &Db, input: ProxyNodeInput) -> Result<ProxyNode> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::invalid("节点名称不能为空。"));
    }
    let url = input.url.trim().to_string();
    if url.is_empty() {
        return Err(AppError::invalid("代理地址不能为空。"));
    }
    let region = input
        .region
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let note = input
        .note
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut nodes = list_nodes(db);
    let target_id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(id) = target_id {
        if let Some(existing) = nodes.iter_mut().find(|n| n.id == id) {
            existing.name = name;
            existing.url = url;
            existing.region = region;
            existing.enabled = input.enabled;
            existing.note = note;
            let updated = existing.clone();
            save_nodes(db, &nodes)?;
            return Ok(updated);
        }
        let created = ProxyNode {
            id,
            name,
            url,
            region,
            enabled: input.enabled,
            note,
            created_at: now_iso(),
        };
        nodes.push(created.clone());
        save_nodes(db, &nodes)?;
        return Ok(created);
    }

    let created = ProxyNode {
        id: format!("node_{}", uuid::Uuid::new_v4().simple()),
        name,
        url,
        region,
        enabled: input.enabled,
        note,
        created_at: now_iso(),
    };
    nodes.push(created.clone());
    save_nodes(db, &nodes)?;
    Ok(created)
}

/// 删除代理节点，同时清理指向它的账号绑定。
pub fn delete_node(db: &Db, node_id: &str) -> Result<bool> {
    let id = node_id.trim();
    if id.is_empty() {
        return Ok(false);
    }
    let mut nodes = list_nodes(db);
    let before = nodes.len();
    nodes.retain(|n| n.id != id);
    if nodes.len() == before {
        return Ok(false);
    }
    save_nodes(db, &nodes)?;

    let mut bindings = list_bindings(db);
    let b_before = bindings.len();
    bindings.retain(|b| b.node_id != id);
    if bindings.len() != b_before {
        save_bindings(db, &bindings)?;
    }
    Ok(true)
}

/// 绑定或解绑单个账号的代理节点。`node_id` 为 `None` 或空串表示解绑（回退全局代理）。
pub fn bind_account(
    db: &Db,
    platform: &str,
    account_id: &str,
    node_id: Option<&str>,
) -> Result<Vec<AccountProxyBinding>> {
    let plat = normalize_platform(platform);
    let acct = account_id.trim().to_string();
    if plat.is_empty() || acct.is_empty() {
        return Err(AppError::invalid("平台与账号 ID 不能为空。"));
    }

    let target = node_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some(nid) = target {
        let nodes = list_nodes(db);
        if !nodes.iter().any(|n| n.id == nid) {
            return Err(AppError::invalid(format!("代理节点不存在：{nid}")));
        }
    }

    let mut bindings = list_bindings(db);
    bindings.retain(|b| !(b.platform == plat && b.account_id == acct));
    if let Some(nid) = target {
        bindings.push(AccountProxyBinding {
            platform: plat,
            account_id: acct,
            node_id: nid.to_string(),
        });
    }
    save_bindings(db, &bindings)?;
    Ok(bindings)
}

/// 按最小负载优先将一批账号均衡分配到当前启用中的代理节点。
pub fn auto_assign_accounts(
    db: &Db,
    platform: &str,
    account_ids: &[String],
    mode: AutoAssignMode,
) -> Result<AutoAssignOutcome> {
    let plat = normalize_platform(platform);
    if plat.is_empty() {
        return Err(AppError::invalid("平台标识不能为空。"));
    }
    let enabled_nodes: Vec<ProxyNode> = list_nodes(db).into_iter().filter(|n| n.enabled).collect();
    if enabled_nodes.is_empty() {
        return Err(AppError::invalid(
            "没有已启用的代理节点，请先在节点池中添加并启用至少一个节点。",
        ));
    }
    let enabled_ids: BTreeSet<&str> = enabled_nodes.iter().map(|n| n.id.as_str()).collect();

    // 去重并保序
    let mut unique_accounts: Vec<String> = Vec::new();
    let mut seen = BTreeSet::new();
    for id in account_ids {
        let trimmed = id.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique_accounts.push(trimmed.to_string());
        }
    }

    let mut bindings = list_bindings(db);
    if mode == AutoAssignMode::RebalanceAll {
        let target_set: BTreeSet<&str> = unique_accounts.iter().map(String::as_str).collect();
        bindings.retain(|b| !(b.platform == plat && target_set.contains(b.account_id.as_str())));
    } else {
        // 清理指向已删除/已停用节点的旧绑定，让这些账号被重新分配。
        bindings.retain(|b| !(b.platform == plat && !enabled_ids.contains(b.node_id.as_str())));
    }

    // 统计各启用节点的当前负载（含其它平台已绑定的账号，保证全局均衡）
    let mut loads: BTreeMap<String, usize> = enabled_nodes
        .iter()
        .map(|n| (n.id.clone(), 0usize))
        .collect();
    for b in &bindings {
        if let Some(count) = loads.get_mut(&b.node_id) {
            *count += 1;
        }
    }

    let mut assigned = 0usize;
    for acct in &unique_accounts {
        let already_bound = bindings
            .iter()
            .any(|b| b.platform == plat && b.account_id == *acct);
        if already_bound {
            continue;
        }
        // 挑负载最小的启用节点（负载相同时按节点列表顺序稳定选择）
        let best_node_id = enabled_nodes
            .iter()
            .min_by_key(|n| loads.get(&n.id).copied().unwrap_or(0))
            .map(|n| n.id.clone())
            .expect("enabled_nodes is non-empty");
        *loads.entry(best_node_id.clone()).or_insert(0) += 1;
        bindings.push(AccountProxyBinding {
            platform: plat.clone(),
            account_id: acct.clone(),
            node_id: best_node_id,
        });
        assigned += 1;
    }

    save_bindings(db, &bindings)?;
    Ok(AutoAssignOutcome {
        platform: plat,
        assigned,
        total_accounts: unique_accounts.len(),
        enabled_nodes: enabled_nodes.len(),
        bindings,
    })
}

/// 生成网关运行时查找表：同时索引 `"{platform}:{account_id}"` 与 `"{account_id}"` → `proxy_url`。
/// 只包含处于启用状态的节点。
pub fn resolved_proxy_map(db: &Db) -> BTreeMap<String, String> {
    let nodes: BTreeMap<String, String> = list_nodes(db)
        .into_iter()
        .filter(|n| n.enabled)
        .map(|n| (n.id, n.url))
        .collect();
    let mut out = BTreeMap::new();
    for b in list_bindings(db) {
        if let Some(url) = nodes.get(&b.node_id) {
            out.insert(format!("{}:{}", b.platform, b.account_id), url.clone());
            out.entry(b.account_id).or_insert_with(|| url.clone());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_bind_delete_and_resolve_round_trip() {
        let db = Db::open_in_memory().unwrap();
        let n1 = upsert_node(
            &db,
            ProxyNodeInput {
                id: None,
                name: "JP-01".into(),
                url: "http://127.0.0.1:7890".into(),
                region: Some("JP".into()),
                enabled: true,
                note: None,
            },
        )
        .unwrap();
        let n2 = upsert_node(
            &db,
            ProxyNodeInput {
                id: None,
                name: "US-01".into(),
                url: "socks5://127.0.0.1:7891".into(),
                region: Some("US".into()),
                enabled: true,
                note: None,
            },
        )
        .unwrap();

        let bindings = bind_account(&db, "chatgpt", "acc-1", Some(&n1.id)).unwrap();
        assert_eq!(bindings.len(), 1);
        let map = resolved_proxy_map(&db);
        assert_eq!(
            map.get("chatgpt:acc-1").map(String::as_str),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            map.get("acc-1").map(String::as_str),
            Some("http://127.0.0.1:7890")
        );

        // 删除节点应级联清理绑定
        assert!(delete_node(&db, &n1.id).unwrap());
        assert!(list_bindings(&db).is_empty());
        assert!(resolved_proxy_map(&db).is_empty());
        assert_eq!(list_nodes(&db), vec![n2]);
    }

    #[test]
    fn auto_assign_balances_across_enabled_nodes_only() {
        let db = Db::open_in_memory().unwrap();
        let n1 = upsert_node(
            &db,
            ProxyNodeInput {
                id: None,
                name: "Node A".into(),
                url: "http://127.0.0.1:8001".into(),
                region: None,
                enabled: true,
                note: None,
            },
        )
        .unwrap();
        let n2 = upsert_node(
            &db,
            ProxyNodeInput {
                id: None,
                name: "Node B".into(),
                url: "http://127.0.0.1:8002".into(),
                region: None,
                enabled: true,
                note: None,
            },
        )
        .unwrap();
        let _disabled = upsert_node(
            &db,
            ProxyNodeInput {
                id: None,
                name: "Node Off".into(),
                url: "http://127.0.0.1:8003".into(),
                region: None,
                enabled: false,
                note: None,
            },
        )
        .unwrap();

        let ids = vec!["a1".into(), "a2".into(), "a3".into(), "a4".into()];
        let out =
            auto_assign_accounts(&db, "antigravity", &ids, AutoAssignMode::UnboundOnly).unwrap();
        assert_eq!(out.assigned, 4);
        assert_eq!(out.enabled_nodes, 2);
        let c1 = out.bindings.iter().filter(|b| b.node_id == n1.id).count();
        let c2 = out.bindings.iter().filter(|b| b.node_id == n2.id).count();
        assert_eq!(c1, 2);
        assert_eq!(c2, 2);

        // UnboundOnly 再次调用不重复变动
        let out2 =
            auto_assign_accounts(&db, "antigravity", &ids, AutoAssignMode::UnboundOnly).unwrap();
        assert_eq!(out2.assigned, 0);

        // RebalanceAll 重新分配全部 4 个
        let out3 =
            auto_assign_accounts(&db, "antigravity", &ids, AutoAssignMode::RebalanceAll).unwrap();
        assert_eq!(out3.assigned, 4);
    }
}
