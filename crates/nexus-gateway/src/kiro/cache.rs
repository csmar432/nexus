//! Kiro 提示词缓存的预测。
//!
//! Kiro 不报缓存：流里没有 `tokenUsage`，只有 `contextUsageEvent`（上下文占比）和
//! `meteringEvent`（这次花了多少 credits）。可缓存是真的在发生——相同的前缀第二次起便宜约一半、
//! 延迟也低一截——只是看不见。账本和客户端（Claude Code 靠 `cache_read_input_tokens` 显示命中）
//! 需要一个数，这里按实测出来的规则预测：
//!
//! - 缓存键是「工具声明 + 按顺序的消息」这条前缀；工具变了，整条都不命中（改名全部工具后，
//!   同样的历史照样按冷请求计费）。
//! - 按消息整条匹配：一条消息里改一个字，这条和它后面的全部不命中；只改当前这条，前面照常命中。
//!   只共用开头也算：新会话和别的会话共用同一份系统提示词 + 工具时，开头那一段照常便宜
//!   （2026-11-01 haiku 上量过：只有第一条消息相同的新会话，价格是冷请求的 0.68）。
//! - 上一次请求的「当前消息」下一次进了 history 也能命中（大的工具结果只在第一次按全价）。
//! - 命中一次就续期，空闲约 5 分钟失效（4 分钟还命中，7 分钟没了；每 4 分钟碰一次可以一直活着）。
//! - Claude 只认内容，conversationId 换了照样命中；gpt 系列还要求 conversationId 一样，见 [`scope_of`]。
//!   没量过的模型不预测。
//!
//! 这是**预测**，不是上游报的数：用一个进程里的小表记住最近发过什么，下一次请求和它比。
//! 表按（账号, 模型）分开，因为缓存是上游按账号 / 模型维护的；进程重启后表是空的，
//! 第一个请求会被当成冷请求（真实的上游缓存可能还热着，所以重启后短时间内是低估）。
use serde_json::Value;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// 一次命中续期这么久；超过就当缓存没了。
pub(super) const TTL: Duration = Duration::from_secs(5 * 60);
/// 每个（账号, 模型）最多记这么多条不同的前缀（并行会话、子 agent 各有各的）。
const ENTRIES_PER_SCOPE: usize = 16;
/// 最多同时记这么多个（账号, 模型）。
const MAX_SCOPES: usize = 64;

/// 一次请求发给 Kiro 的内容，按缓存键的顺序摊开。
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Chain {
    /// 工具声明的指纹。它在整条前缀的最前面。
    tools: u64,
    /// 每条消息的指纹（history 在前，当前这条在最后）。
    messages: Vec<u64>,
    /// 工具声明占的字符数，以及每条消息各占的字符数，用来把 token 按比例摊给前缀。
    tools_weight: usize,
    weights: Vec<usize>,
}

fn fingerprint(v: &Value) -> (u64, usize) {
    let text = v.to_string();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    (h.finish(), text.chars().count())
}

impl Chain {
    /// 从 [`build_body`](super::build_body) 的产物取。工具只挂在当前消息上、history 里没有，
    /// 上一次的当前消息（带工具）下一次进 history（不带）要算同一条，所以哈希前先把工具摘掉。
    pub(super) fn of(body: &Value) -> Chain {
        let state = &body["conversationState"];
        let mut messages = Vec::new();
        let mut weights = Vec::new();
        let mut tools = Value::Null;

        let mut take = |m: &Value, is_current: bool, tools: &mut Value| {
            let mut m = m.clone();
            if let Some(ctx) = m
                .pointer_mut("/userInputMessage/userInputMessageContext")
                .and_then(Value::as_object_mut)
            {
                if let Some(t) = ctx.remove("tools") {
                    if is_current {
                        *tools = t;
                    }
                }
            }
            let (fp, w) = fingerprint(&m);
            messages.push(fp);
            weights.push(w);
        };
        if let Some(history) = state["history"].as_array() {
            for m in history {
                take(m, false, &mut tools);
            }
        }
        take(&state["currentMessage"], true, &mut tools);
        let (tools_fp, tools_weight) = if tools.is_null() {
            (0, 0)
        } else {
            fingerprint(&tools)
        };
        Chain {
            tools: tools_fp,
            messages,
            tools_weight,
            weights,
        }
    }

    fn total_weight(&self) -> usize {
        self.tools_weight + self.weights.iter().sum::<usize>()
    }
}

#[derive(Debug)]
struct Entry {
    tools: u64,
    messages: Vec<u64>,
    last_used: Instant,
}

#[derive(Debug, Default)]
pub(super) struct Memory {
    scopes: HashMap<String, Vec<Entry>>,
}

fn common_prefix(a: &[u64], b: &[u64]) -> usize {
    a.iter().zip(b).take_while(|(x, y)| x == y).count()
}

impl Memory {
    /// 这次请求预计有多大比例的输入命中缓存（0.0~1.0，按字符数摊）。**不改表。**
    pub(super) fn predict(&self, now: Instant, scope: &str, chain: &Chain) -> f32 {
        let Some(entries) = self.scopes.get(scope) else {
            return 0.0;
        };
        let matched = entries
            .iter()
            .filter(|e| e.tools == chain.tools && now.saturating_duration_since(e.last_used) <= TTL)
            .map(|e| common_prefix(&e.messages, &chain.messages))
            .max()
            .unwrap_or(0);
        // 至少第一条消息要对上才算命中：命中的单位是消息。
        if matched == 0 {
            return 0.0;
        }
        let total = chain.total_weight().max(1);
        let cached = chain.tools_weight + chain.weights.iter().take(matched).sum::<usize>();
        (cached as f32 / total as f32).clamp(0.0, 1.0)
    }

    /// 请求成功之后记下它发过什么，下一次请求拿来比。命中的那条前缀顺便续期。
    pub(super) fn remember(&mut self, now: Instant, scope: &str, chain: &Chain) {
        if !self.scopes.contains_key(scope) && self.scopes.len() >= MAX_SCOPES {
            // 挤掉最久没用的那个（账号 / 模型的组合有限，正常到不了这里）。
            if let Some(oldest) = self
                .scopes
                .iter()
                .min_by_key(|(_, es)| es.iter().map(|e| e.last_used).max())
                .map(|(k, _)| k.clone())
            {
                self.scopes.remove(&oldest);
            }
        }
        let entries = self.scopes.entry(scope.to_string()).or_default();
        entries.retain(|e| now.saturating_duration_since(e.last_used) <= TTL);

        // 已有的前缀是这次的前缀（对话长了一轮）：原地接长。
        if let Some(e) = entries.iter_mut().find(|e| {
            e.tools == chain.tools
                && e.messages.len() <= chain.messages.len()
                && common_prefix(&e.messages, &chain.messages) == e.messages.len()
        }) {
            e.messages = chain.messages.clone();
            e.last_used = now;
            return;
        }
        // 这次是已有前缀的前缀（比如同一个请求又发了一遍）：只续期，不缩短。
        if let Some(e) = entries.iter_mut().find(|e| {
            e.tools == chain.tools
                && chain.messages.len() <= e.messages.len()
                && common_prefix(&e.messages, &chain.messages) == chain.messages.len()
        }) {
            e.last_used = now;
            return;
        }
        if entries.len() >= ENTRIES_PER_SCOPE {
            if let Some(i) = entries
                .iter()
                .enumerate()
                .min_by_key(|(_, e)| e.last_used)
                .map(|(i, _)| i)
            {
                entries.swap_remove(i);
            }
        }
        entries.push(Entry {
            tools: chain.tools,
            messages: chain.messages.clone(),
            last_used: now,
        });
    }
}

/// 进程里唯一的一份。`KiroUpstream` 会被不同的通道表各装一份（网关、Mesh 钩子……），
/// 缓存却是上游按账号维护的，所以预测用的记忆也得按账号在进程里共用。
static MEMORY: LazyLock<Mutex<Memory>> = LazyLock::new(|| Mutex::new(Memory::default()));

/// 缓存归在谁名下。`None` 表示这个模型没有量过缓存，不预测（账本里写 0 比写一个猜的数诚实）。
///
/// - Claude：只认内容。同一个号、同一个模型，换一个 conversationId 照样命中（实测）。
/// - gpt：上游按 conversationId 路由缓存。同样的内容换一个会话号，一个 token 都命不中；
///   会话号不变才有约 90% 的折扣（2026-11-01 用 meteringEvent 的 credits 量过）。
///   网关给同一个会话每一轮算同一个会话号（见 `inbound::parse::conversation_key`），所以这里把它算进键里。
pub(super) fn scope_of(account: &str, model: &str, conversation: &str) -> Option<String> {
    let account = account.trim().to_ascii_lowercase();
    if model.starts_with("claude-") {
        Some(format!("{account}|{model}"))
    } else if model.starts_with("gpt-") {
        Some(format!("{account}|{model}|{conversation}"))
    } else {
        None
    }
}

pub(super) fn predict(scope: &str, chain: &Chain) -> f32 {
    MEMORY
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .predict(Instant::now(), scope, chain)
}

pub(super) fn remember(scope: &str, chain: &Chain) {
    MEMORY
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .remember(Instant::now(), scope, chain);
}

/// 给 `examples/kiro_prefix_diff` 用：按顺序喂请求体，看每个请求的预测命中比例。不碰进程里的那份记忆。
#[doc(hidden)]
pub struct Replay {
    memory: Memory,
    now: Instant,
}

#[doc(hidden)]
impl Replay {
    pub fn new() -> Self {
        Self {
            memory: Memory::default(),
            now: Instant::now(),
        }
    }
    /// `gap_secs`：和上一个请求隔了多久。返回这个请求预测的命中比例。
    pub fn next(&mut self, body: &Value, gap_secs: u64) -> f32 {
        self.now += Duration::from_secs(gap_secs);
        let chain = Chain::of(body);
        let hit = self.memory.predict(self.now, "replay", &chain);
        self.memory.remember(self.now, "replay", &chain);
        hit
    }
}

impl Default for Replay {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(text: &str) -> Value {
        json!({ "userInputMessage": { "content": text, "modelId": "m", "origin": "AI_EDITOR",
                 "userInputMessageContext": { "envState": { "operatingSystem": "macos" } } } })
    }
    fn assistant(text: &str) -> Value {
        json!({ "assistantResponseMessage": { "content": text } })
    }
    /// 工具只挂在当前消息上，和网关真实构造的一致。
    fn body(history: Vec<Value>, current: &str, tools: &[&str]) -> Value {
        let mut cur = user(current);
        if !tools.is_empty() {
            cur["userInputMessage"]["userInputMessageContext"]["tools"] = Value::Array(
                tools
                    .iter()
                    .map(|n| json!({ "toolSpecification": { "name": n, "description": "做一件事" } }))
                    .collect(),
            );
        }
        json!({ "conversationState": { "history": history, "currentMessage": cur } })
    }
    fn t(secs: u64) -> Instant {
        // 以同一个起点算：Instant 只能比较，不能凭空造，所以用一个固定基准加偏移。
        static BASE: LazyLock<Instant> = LazyLock::new(Instant::now);
        *BASE + Duration::from_secs(secs)
    }
    const ROUND: &str = "第一个问题";

    fn session(turns: usize) -> (Vec<Value>, &'static str) {
        let mut h = vec![user(&"系统提示 ".repeat(200)), assistant("好的")];
        for i in 0..turns {
            h.push(user(&format!("问题 {i}")));
            h.push(assistant(&format!("回答 {i}")));
        }
        (h, ROUND)
    }

    #[test]
    fn the_first_request_of_a_session_is_cold() {
        let m = Memory::default();
        let (h, c) = session(0);
        assert_eq!(
            m.predict(t(0), "a|m", &Chain::of(&body(h, c, &["Read"]))),
            0.0
        );
    }

    #[test]
    fn a_growing_conversation_hits_everything_it_sent_before() {
        let mut m = Memory::default();
        let (h0, c0) = session(0);
        let first = Chain::of(&body(h0, c0, &["Read", "Edit"]));
        m.remember(t(0), "a|m", &first);

        // 下一轮：上一轮的当前消息和它的回答进了 history，再加新的一问。
        let (mut h1, _) = session(0);
        h1.push(user(c0));
        h1.push(assistant("回答"));
        let second = Chain::of(&body(h1, "第二个问题", &["Read", "Edit"]));
        let hit = m.predict(t(30), "a|m", &second);
        // 命中 = 工具 + 系统提示 + 确认 + 上一轮的当前消息（前 3 条）；
        // 没命中的是上一轮的回答和新的一问（后 2 条）。按字符摊，精确算出来。
        let cached = second.tools_weight + second.weights[..3].iter().sum::<usize>();
        let expected = cached as f32 / second.total_weight() as f32;
        assert!((hit - expected).abs() < 1e-6, "{hit} vs {expected}");
        assert!(
            hit > 0.8 && hit < 1.0,
            "绝大部分命中，但新的一问不可能命中：{hit}"
        );
    }

    #[test]
    fn the_previous_current_message_is_reusable_once_it_is_history() {
        // 大的工具结果只有当「当前消息」那一次是全价，进了 history 之后就命中。
        let mut m = Memory::default();
        let big = "工具输出 ".repeat(5000);
        let h = vec![user("系统"), assistant("好")];
        m.remember(t(0), "a|m", &Chain::of(&body(h.clone(), &big, &["Read"])));
        let mut h2 = h;
        h2.push(user(&big));
        h2.push(assistant("看完了"));
        let hit = m.predict(t(10), "a|m", &Chain::of(&body(h2, "下一步", &["Read"])));
        assert!(hit > 0.95, "大块内容应该算命中：{hit}");
    }

    #[test]
    fn changing_the_tools_loses_the_whole_cache() {
        let mut m = Memory::default();
        let (h, c) = session(1);
        m.remember(t(0), "a|m", &Chain::of(&body(h.clone(), c, &["Read"])));
        assert_eq!(
            m.predict(
                t(5),
                "a|m",
                &Chain::of(&body(h.clone(), c, &["Read", "Bash"]))
            ),
            0.0
        );
        assert!(m.predict(t(5), "a|m", &Chain::of(&body(h, c, &["Read"]))) > 0.9);
    }

    #[test]
    fn a_changed_head_message_loses_everything_behind_it() {
        let mut m = Memory::default();
        let (h, c) = session(3);
        m.remember(t(0), "a|m", &Chain::of(&body(h.clone(), c, &[])));
        let mut changed = h;
        changed[0] = user(&format!("{}（时间 12:00:01）", "系统提示 ".repeat(200)));
        assert_eq!(
            m.predict(t(5), "a|m", &Chain::of(&body(changed, c, &[]))),
            0.0
        );
    }

    #[test]
    fn a_change_in_the_middle_keeps_only_what_comes_before_it() {
        let mut m = Memory::default();
        let (h, c) = session(4);
        m.remember(t(0), "a|m", &Chain::of(&body(h.clone(), c, &[])));
        let mut changed = h.clone();
        changed[4] = user("问题 1（被改过）"); // history[4] 是第 2 轮的提问
        let hit = m.predict(t(5), "a|m", &Chain::of(&body(changed, c, &[])));
        let all = m.predict(t(5), "a|m", &Chain::of(&body(h, c, &[])));
        assert!(
            hit > 0.0 && hit < all,
            "前面的照常命中、改动之后的不命中：{hit} vs {all}"
        );
    }

    #[test]
    fn the_cache_expires_after_five_idle_minutes_and_every_hit_renews_it() {
        let (h, c) = session(2);
        let chain = Chain::of(&body(h, c, &[]));

        let mut idle = Memory::default();
        idle.remember(t(0), "a|m", &chain);
        assert!(idle.predict(t(240), "a|m", &chain) > 0.9, "4 分钟还命中");
        assert_eq!(idle.predict(t(420), "a|m", &chain), 0.0, "7 分钟没了");

        // 每 4 分钟用一次，一直活着（实测：+4、+8、+12、+16 分钟全部命中）。
        let mut busy = Memory::default();
        busy.remember(t(0), "a|m", &chain);
        for k in 1..=5 {
            let now = t(240 * k);
            assert!(busy.predict(now, "a|m", &chain) > 0.9, "第 {k} 次");
            busy.remember(now, "a|m", &chain);
        }
    }

    #[test]
    fn accounts_and_models_do_not_share_a_cache() {
        let mut m = Memory::default();
        let (h, c) = session(2);
        let chain = Chain::of(&body(h, c, &[]));
        m.remember(t(0), "a|haiku", &chain);
        assert_eq!(m.predict(t(5), "b|haiku", &chain), 0.0);
        assert_eq!(m.predict(t(5), "a|opus", &chain), 0.0);
    }

    #[test]
    fn parallel_sessions_each_keep_their_own_prefix() {
        let mut m = Memory::default();
        let a = Chain::of(&body(
            vec![user("会话 A 的系统提示"), assistant("好")],
            "A 的问题",
            &[],
        ));
        let b = Chain::of(&body(
            vec![user("会话 B 的系统提示"), assistant("好")],
            "B 的问题",
            &[],
        ));
        m.remember(t(0), "x|m", &a);
        m.remember(t(1), "x|m", &b);
        let a2 = Chain::of(&body(
            vec![
                user("会话 A 的系统提示"),
                assistant("好"),
                user("A 的问题"),
                assistant("答"),
            ],
            "A 的下一问",
            &[],
        ));
        let b2 = Chain::of(&body(
            vec![
                user("会话 B 的系统提示"),
                assistant("好"),
                user("B 的问题"),
                assistant("答"),
            ],
            "B 的下一问",
            &[],
        ));
        assert!(m.predict(t(2), "x|m", &a2) > 0.5);
        assert!(m.predict(t(2), "x|m", &b2) > 0.5);
    }

    #[test]
    fn claude_ignores_the_conversation_id_gpt_does_not_and_unmeasured_models_get_no_scope() {
        let claude = |account: &str, conv: &str| scope_of(account, "claude-sonnet-4.5", conv);
        assert!(claude("a@x.com", "c1").is_some());
        assert_eq!(claude("A@x.com", "c1"), claude(" a@x.com ", "c2"));
        assert_ne!(claude("a@x.com", "c1"), claude("b@x.com", "c1"));

        let gpt = |conv: &str| scope_of("a@x.com", "gpt-5.6-luna", conv);
        assert!(gpt("c1").is_some());
        assert_eq!(gpt("c1"), gpt("c1"));
        assert_ne!(gpt("c1"), gpt("c2"));

        // 上游明说不支持提示词缓存的，和没量过的（kimi-k3、auto），都不预测。
        for model in [
            "deepseek-3.2",
            "glm-5",
            "minimax-m2.5",
            "qwen3-coder-next",
            "kimi-k3",
            "auto",
        ] {
            assert_eq!(scope_of("a@x.com", model, "c1"), None, "{model}");
        }
    }

    #[test]
    fn the_table_stays_bounded() {
        let mut m = Memory::default();
        for i in 0..(MAX_SCOPES * 2) {
            m.remember(
                t(i as u64),
                &format!("acct{i}|m"),
                &Chain::of(&body(vec![user("x")], "y", &[])),
            );
        }
        assert!(m.scopes.len() <= MAX_SCOPES);
        for i in 0..(ENTRIES_PER_SCOPE * 3) {
            m.remember(
                t(1000 + i as u64),
                "one|m",
                &Chain::of(&body(vec![user(&format!("会话 {i}"))], "y", &[])),
            );
        }
        assert!(m.scopes["one|m"].len() <= ENTRIES_PER_SCOPE);
    }
}
