//! 请求账本：方言口每处理完一次请求记一行，概览页的「本地用量」全从这里算。
//!
//! 只记**数字与名字**——账号、模型、状态、token 数、耗时。没有对话内容，没有凭证；这张表
//! 和活动日志一样可以随便看、随便备份。写入是尽力而为：记不进去只 warn，不影响回给客户端
//! 的响应。
//!
//! 早先透传口上的「IDE Agent 面板拦截」也往这张表写过行（`dialect = 'ide-agent'`）。那条路径
//! 已经拆掉；它的口径（Cursor 每一轮的模型调用，几十万 token 一行）和方言口的请求不是一回事，
//! 所以启动时 [`Ledger::prune`] 把残留的那些行一并清掉，汇总里不再出现。

use crate::normalized::Usage;
use nexus_core::Result;
use nexus_store::Db;
use rusqlite::params;
use serde::Serialize;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use time::OffsetDateTime;

/// 账本里只保留这么多天。再往前的数字没人回头看，而这张表是随请求线性长的。
pub const KEEP_DAYS: i64 = 90;

/// 已拆掉的 IDE Agent 面板拦截曾借 `dialect` 列当来源标签写下的值。只在 [`Ledger::prune`] 里
/// 认它，用来清掉老库里的残留行。
const LEGACY_IDE_AGENT: &str = "ide-agent";

const DAY_MS: i64 = 86_400_000;

pub struct Ledger {
    db: Arc<Db>,
}

/// 账本里 `dialect` 一栏记「这是别的设备借这台机器的号跑的请求」。
pub const DIALECT_MESH: &str = "mesh";

/// 出借出去的一次请求怎么收的尾。
pub enum LentOutcome<'a> {
    Served(&'a crate::normalized::Completion),
    Failed(&'a crate::error::UpstreamError),
}

/// 一次请求的结果。字段都是借用：记账在响应发完之后，不值得为它再 clone 一遍。
pub struct RequestRecord<'a> {
    /// 走的哪条通道（`cursor` / `chatgpt` / `grok` / `kiro`）。
    pub channel: &'a str,
    pub account: &'a str,
    pub model: &'a str,
    pub routed: Option<&'a str>,
    pub dialect: &'a str,
    pub ok: bool,
    pub status: u16,
    /// 失败时的分类（`UpstreamKind::as_str`）。
    pub kind: Option<&'a str>,
    pub usage: Usage,
    pub usage_measured: bool,
    pub ttft_ms: Option<u64>,
    pub duration_ms: u64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Ledger {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }

    /// 某条通道按账号合计，不截断。账号卡要每个号自己的数字，概览那份 `by_account` 只留前 8。
    pub fn channel_account_totals(&self, channel: &str, days: u32) -> Result<Vec<NamedUsage>> {
        let days = days.clamp(1, KEEP_DAYS as u32) as i64;
        let since_ms = now_ms() - days * DAY_MS;
        let channel = channel.trim();
        self.db.with(|c| {
            let mut stmt = c.prepare(
                "SELECT account, COUNT(*), SUM(ok = 0), SUM(input_tokens + output_tokens)
                 FROM gateway_requests
                 WHERE at_ms >= ?1 AND channel = ?2
                 GROUP BY account ORDER BY COUNT(*) DESC",
            )?;
            let rows = stmt.query_map(params![since_ms, channel], |r| {
                Ok(NamedUsage {
                    name: r.get(0)?,
                    calls: r.get(1)?,
                    errors: r.get(2)?,
                    tokens: r.get(3)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// 记一行。失败只 warn：账本是给人看的，不该反过来影响请求。
    pub fn record(&self, r: RequestRecord<'_>) {
        self.record_at(now_ms(), r);
    }

    /// 记一次**出借**给别的设备的请求（Mesh 对端借这台机器的号跑的）。
    ///
    /// 这些请求花的是这台机器自己的号的额度，却从不经过网关的 HTTP 入口，以前账本里一行都没有：
    /// 出借方在「概览」里看不到别人用掉了多少，号的额度莫名其妙往下掉。`dialect` 记成 `mesh`，
    /// 和自己的请求区分得开；渠道 / 账号 / 模型照实记，所以按通道、按账号的合计里都算得上。
    pub fn record_lent(
        &self,
        channel: &str,
        account: &str,
        model: &str,
        outcome: LentOutcome<'_>,
        duration_ms: u64,
    ) {
        let bare = model.strip_prefix(&format!("{channel}/")).unwrap_or(model);
        let model = format!("{channel}/{bare}");
        let (ok, status, kind, usage, measured, routed, ttft_ms) = match outcome {
            LentOutcome::Served(c) => (
                true,
                200,
                None,
                c.usage,
                c.usage_measured,
                c.routed_model.as_deref(),
                c.ttft_ms,
            ),
            LentOutcome::Failed(e) => (
                false,
                e.status,
                Some(e.kind.as_str()),
                Usage::default(),
                false,
                None,
                None,
            ),
        };
        self.record(RequestRecord {
            channel,
            account,
            model: &model,
            routed,
            dialect: DIALECT_MESH,
            ok,
            status,
            kind,
            usage,
            usage_measured: measured,
            ttft_ms,
            duration_ms,
        });
    }

    /// `input_tokens` 这一列记的**一律是没命中缓存的那部分**（Anthropic 口径），缓存读写各占自己的列。
    /// 概览按「输入 + 缓存读 + 输出」加总、按 `缓存读 / (缓存读 + 输入)` 算命中率，都建立在这个口径上。
    /// 通道报上来的口径不一样：Kiro、zcode 本来就是这个口径；Cursor、Antigravity、ChatGPT 的 `input_tokens`
    /// 含缓存读写（OpenAI 口径，见 [`InputBasis`](crate::normalized::InputBasis)），照原样写进来的话，
    /// 缓存被算两遍：antigravity 实测 44 个请求的命中率显示 41%（真实 70%），今日 token 总数也多出一份缓存。
    /// 所以写之前统一换算；换算不了的（口径没声明）原样写。
    fn record_at(&self, at_ms: i64, r: RequestRecord<'_>) {
        let uncached_input = r.usage.uncached_input();
        let result = self.db.with(|c| {
            c.execute(
                "INSERT INTO gateway_requests
                   (at_ms, account, model, routed, dialect, ok, status, kind,
                    input_tokens, output_tokens, cache_read, cache_write, measured, ttft_ms, duration_ms, channel)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    at_ms,
                    r.account.trim().to_lowercase(),
                    r.model,
                    r.routed,
                    r.dialect,
                    r.ok as i64,
                    i64::from(r.status),
                    r.kind,
                    i64::from(uncached_input),
                    i64::from(r.usage.output_tokens),
                    i64::from(r.usage.cache_read_tokens),
                    i64::from(r.usage.cache_write_tokens),
                    r.usage_measured as i64,
                    r.ttft_ms.map(|v| v as i64),
                    r.duration_ms as i64,
                    r.channel,
                ],
            )
        });
        if let Err(err) = result {
            tracing::warn!(%err, "网关请求账本写入失败");
        }
    }

    /// 裁掉 `KEEP_DAYS` 之前的行，顺手清掉已拆掉的 IDE 拦截留下的行。启动时跑一次。
    pub fn prune(&self) -> Result<usize> {
        let cutoff = now_ms() - KEEP_DAYS * DAY_MS;
        self.db.with(|c| {
            let expired = c.execute("DELETE FROM gateway_requests WHERE at_ms < ?1", [cutoff])?;
            let legacy = c.execute(
                "DELETE FROM gateway_requests WHERE dialect = ?1",
                [LEGACY_IDE_AGENT],
            )?;
            Ok(expired + legacy)
        })
    }

    /// 最近 `days` 天（含今天）的账。
    ///
    /// `tz_offset_min` 是前端给的本地时区偏移（`-new Date().getTimezoneOffset()`，东八区是
    /// 480）：「今天」按用户墙上的钟算，不按 UTC——否则晚上八点之后的请求会被记到「明天」。
    pub fn summary(&self, days: u32, tz_offset_min: i32) -> Result<UsageSummary> {
        self.summary_at(now_ms(), days, tz_offset_min)
    }

    fn summary_at(&self, now_ms: i64, days: u32, tz_offset_min: i32) -> Result<UsageSummary> {
        let days = days.clamp(1, KEEP_DAYS as u32) as i64;
        let tz_ms = i64::from(tz_offset_min) * 60_000;
        let today_idx = (now_ms + tz_ms).div_euclid(DAY_MS);
        let first_idx = today_idx - (days - 1);
        let since_ms = first_idx * DAY_MS - tz_ms;
        let today_since_ms = today_idx * DAY_MS - tz_ms;

        self.db.with(|c| {
            // 逐天。SQLite 里按 (at_ms + tz) / 86400000 整除分桶，空的天在下面补零。
            let mut by_day: Vec<DayUsage> = (0..days)
                .map(|i| DayUsage {
                    day: day_label(first_idx + i),
                    calls: 0,
                    errors: 0,
                    input_tokens: 0,
                    output_tokens: 0,
                })
                .collect();
            {
                let mut stmt = c.prepare(
                    "SELECT (at_ms + ?1) / 86400000 AS d,
                            COUNT(*), SUM(ok = 0), SUM(input_tokens), SUM(output_tokens)
                     FROM gateway_requests WHERE at_ms >= ?2
                     GROUP BY d",
                )?;
                let rows = stmt.query_map(params![tz_ms, since_ms], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })?;
                for row in rows {
                    let (d, calls, errors, input, output) = row?;
                    let i = d - first_idx;
                    if (0..days).contains(&i) {
                        let slot = &mut by_day[i as usize];
                        slot.calls = calls;
                        slot.errors = errors;
                        slot.input_tokens = input;
                        slot.output_tokens = output;
                    }
                }
            }

            // 今天逐小时。给概览的「今天」视图用：一天只有一根柱子什么走势也看不出，
            // 拆成小时才回答得了「上午还是下午在跑」。分桶同样按用户的钟。
            let mut by_hour: Vec<HourUsage> = (0..24)
                .map(|h| HourUsage {
                    hour: h,
                    calls: 0,
                    errors: 0,
                    input_tokens: 0,
                    output_tokens: 0,
                })
                .collect();
            {
                let mut stmt = c.prepare(
                    "SELECT ((at_ms + ?1) % 86400000) / 3600000 AS h,
                            COUNT(*), SUM(ok = 0), SUM(input_tokens), SUM(output_tokens)
                     FROM gateway_requests WHERE at_ms >= ?2
                     GROUP BY h",
                )?;
                let rows = stmt.query_map(params![tz_ms, today_since_ms], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })?;
                for row in rows {
                    let (h, calls, errors, input, output) = row?;
                    if let Some(slot) = usize::try_from(h).ok().and_then(|i| by_hour.get_mut(i)) {
                        slot.calls = calls;
                        slot.errors = errors;
                        slot.input_tokens = input;
                        slot.output_tokens = output;
                    }
                }
            }

            let today = totals(c, today_since_ms)?;
            let window = totals(c, since_ms)?;

            let by_model = {
                let mut stmt = c.prepare(
                    "SELECT model, COUNT(*), SUM(ok = 0), SUM(input_tokens + output_tokens)
                     FROM gateway_requests WHERE at_ms >= ?1
                     GROUP BY model ORDER BY COUNT(*) DESC LIMIT 8",
                )?;
                let rows = stmt.query_map([since_ms], |r| {
                    Ok(NamedUsage {
                        name: r.get(0)?,
                        calls: r.get(1)?,
                        errors: r.get(2)?,
                        tokens: r.get(3)?,
                    })
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            let by_account = {
                let mut stmt = c.prepare(
                    "SELECT account, COUNT(*), SUM(ok = 0), SUM(input_tokens + output_tokens)
                     FROM gateway_requests WHERE at_ms >= ?1
                     GROUP BY account ORDER BY COUNT(*) DESC LIMIT 8",
                )?;
                let rows = stmt.query_map([since_ms], |r| {
                    Ok(NamedUsage {
                        name: r.get(0)?,
                        calls: r.get(1)?,
                        errors: r.get(2)?,
                        tokens: r.get(3)?,
                    })
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            let by_channel = {
                let mut stmt = c.prepare(
                    "SELECT channel, COUNT(*), SUM(ok = 0), SUM(input_tokens + output_tokens)
                     FROM gateway_requests WHERE at_ms >= ?1
                     GROUP BY channel ORDER BY COUNT(*) DESC",
                )?;
                let rows = stmt.query_map([since_ms], |r| {
                    Ok(NamedUsage {
                        name: r.get(0)?,
                        calls: r.get(1)?,
                        errors: r.get(2)?,
                        tokens: r.get(3)?,
                    })
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            let recent = {
                let mut stmt = c.prepare(
                    "SELECT at_ms, account, model, routed, ok, status, kind,
                            input_tokens, output_tokens, ttft_ms, duration_ms, channel, dialect
                     FROM gateway_requests WHERE 1 = 1 ORDER BY id DESC LIMIT 8",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(RecentRequest {
                        at: nexus_core::clock::iso_from_millis(r.get::<_, i64>(0)?)
                            .unwrap_or_default(),
                        account: r.get(1)?,
                        model: r.get(2)?,
                        routed: r.get(3)?,
                        ok: r.get::<_, i64>(4)? != 0,
                        status: r.get::<_, i64>(5)? as u16,
                        kind: r.get(6)?,
                        input_tokens: r.get(7)?,
                        output_tokens: r.get(8)?,
                        ttft_ms: r.get(9)?,
                        duration_ms: r.get(10)?,
                        channel: r.get(11)?,
                        dialect: r.get(12)?,
                    })
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            let first_at: Option<i64> = c
                .query_row(
                    "SELECT MIN(at_ms) FROM gateway_requests WHERE 1 = 1",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(None);

            Ok(UsageSummary {
                days: by_day,
                hours: by_hour,
                today,
                window,
                by_model,
                by_account,
                by_channel,
                recent,
                since: first_at.and_then(nexus_core::clock::iso_from_millis),
            })
        })
    }
}

/// 一段时间的合计。首字 / 总耗时取**中位数**而不是平均：一次卡了 40 秒的请求会把平均值
/// 拖到没人信，中位数说的才是「平时什么感觉」。
fn totals(c: &rusqlite::Connection, since_ms: i64) -> rusqlite::Result<Totals> {
    let (calls, errors, input, output, cache_read): (i64, i64, i64, i64, i64) = c.query_row(
        "SELECT COUNT(*), COALESCE(SUM(ok = 0), 0), COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(output_tokens), 0), COALESCE(SUM(cache_read), 0)
             FROM gateway_requests WHERE at_ms >= ?1",
        [since_ms],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let median = |col: &str| -> rusqlite::Result<Option<i64>> {
        // 只看成功的：失败的请求 ttft 多半是空的，耗时也说不明什么。
        let n: i64 = c.query_row(
            &format!(
                "SELECT COUNT(*) FROM gateway_requests WHERE at_ms >= ?1 AND ok = 1 AND {col} IS NOT NULL"
            ),
            [since_ms],
            |r| r.get(0),
        )?;
        if n == 0 {
            return Ok(None);
        }
        c.query_row(
            &format!(
                "SELECT {col} FROM gateway_requests WHERE at_ms >= ?1 AND ok = 1 AND {col} IS NOT NULL
                 ORDER BY {col} LIMIT 1 OFFSET ?2"
            ),
            params![since_ms, n / 2],
            |r| r.get::<_, Option<i64>>(0),
        )
    };
    Ok(Totals {
        calls,
        errors,
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cache_read,
        ttft_p50_ms: median("ttft_ms")?,
        duration_p50_ms: median("duration_ms")?,
    })
}

/// 第 `idx` 个「本地日」的日期串（`2026-09-03`）。
///
/// `idx` 是 `(at_ms + tz) / 86400000`：分桶时已经把时区折进去了，所以这里的日期就是
/// 「自 1970-01-01 起第 idx 天」，不必再带偏移。
fn day_label(idx: i64) -> String {
    OffsetDateTime::from_unix_timestamp(idx * 86_400)
        .map(|t| {
            let d = t.date();
            format!("{:04}-{:02}-{:02}", d.year(), u8::from(d.month()), d.day())
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayUsage {
    /// `2026-09-03`，按用户的本地时区。
    pub day: String,
    pub calls: i64,
    pub errors: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
}

/// 今天的某一个小时。`hour` 是用户本地时区的 0–23。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HourUsage {
    pub hour: u8,
    pub calls: i64,
    pub errors: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub calls: i64,
    pub errors: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub ttft_p50_ms: Option<i64>,
    pub duration_p50_ms: Option<i64>,
}

/// 按模型 / 按账号的一行。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NamedUsage {
    pub name: String,
    pub calls: i64,
    pub errors: i64,
    pub tokens: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentRequest {
    pub at: String,
    pub account: String,
    pub model: String,
    pub routed: Option<String>,
    pub ok: bool,
    pub status: u16,
    pub kind: Option<String>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub ttft_ms: Option<i64>,
    pub duration_ms: i64,
    pub channel: String,
    /// 请求用的协议（`openai` / `anthropic` / `responses`）；别的设备借这台机器的号跑的是 `mesh`。
    pub dialect: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    /// 从旧到新，恰好 `days` 条；没请求的天也在，数字为零。
    pub days: Vec<DayUsage>,
    /// 今天的 24 个小时，按用户本地时区，0 点在前；还没到的小时也在，数字为零。
    pub hours: Vec<HourUsage>,
    pub today: Totals,
    pub window: Totals,
    pub by_model: Vec<NamedUsage>,
    pub by_account: Vec<NamedUsage>,
    /// 按通道（cursor / chatgpt / grok / kiro）。
    pub by_channel: Vec<NamedUsage>,
    pub recent: Vec<RecentRequest>,
    /// 账本里最早一条的时刻；一条都没有是 `None`。
    pub since: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ledger() -> Ledger {
        Ledger::new(Arc::new(Db::open_in_memory().unwrap()))
    }

    fn ok_record<'a>(
        account: &'a str,
        model: &'a str,
        input: u32,
        output: u32,
    ) -> RequestRecord<'a> {
        RequestRecord {
            channel: "cursor",
            account,
            model,
            routed: Some("routed"),
            dialect: "openai",
            ok: true,
            status: 200,
            kind: None,
            usage: Usage {
                input_tokens: input,
                output_tokens: output,
                ..Default::default()
            },
            usage_measured: true,
            ttft_ms: Some(900),
            duration_ms: 4000,
        }
    }

    fn err_record<'a>(account: &'a str, model: &'a str) -> RequestRecord<'a> {
        RequestRecord {
            channel: "cursor",
            account,
            model,
            routed: None,
            dialect: "anthropic",
            ok: false,
            status: 402,
            kind: Some("quota"),
            usage: Usage::default(),
            usage_measured: false,
            ttft_ms: None,
            duration_ms: 120,
        }
    }

    // 2026-09-03T12:00:00Z
    const NOW: i64 = 1_788_436_800_000;
    const UTC8: i32 = 480;

    /// Cursor 的 `extended_usage`（OpenAI 口径）：input 含缓存读写。账本得换成没命中的那部分，
    /// 否则概览的命中率 = 读 / (读 + 输入) 把缓存算了两遍。
    #[test]
    fn the_input_column_is_always_the_uncached_part() {
        use crate::normalized::InputBasis;
        let l = ledger();
        let mut cursor = ok_record("a@x.com", "claude-sonnet-5", 0, 100);
        cursor.usage = Usage {
            input_tokens: 67_385,
            output_tokens: 100,
            cache_read_tokens: 67_194,
            cache_write_tokens: 189,
            input_basis: InputBasis::IncludesCache,
            ..Default::default()
        };
        l.record_at(NOW - 1_000, cursor);
        // Kiro / zcode：本来就只算没命中的，原样记。
        let mut kiro = ok_record("b@x.com", "claude-haiku-4.5", 0, 50);
        kiro.usage = Usage {
            input_tokens: 800,
            output_tokens: 50,
            cache_read_tokens: 9_000,
            input_basis: InputBasis::ExcludesCache,
            ..Default::default()
        };
        l.record_at(NOW - 500, kiro);
        // 没声明口径：原样记，不猜。
        let mut plain = ok_record("c@x.com", "m", 0, 5);
        plain.usage = Usage {
            input_tokens: 300,
            output_tokens: 5,
            cache_read_tokens: 40,
            ..Default::default()
        };
        l.record_at(NOW - 100, plain);

        let s = l.summary_at(NOW, 1, UTC8).unwrap();
        assert_eq!(s.today.input_tokens, 2 + 800 + 300);
        assert_eq!(s.today.cache_read_tokens, 67_194 + 9_000 + 40);
        // 概览的命中率：读 / (读 + 输入)。Cursor 那一行现在是 99.997%，不是 50%。
        let hit = s.today.cache_read_tokens as f64
            / (s.today.cache_read_tokens + s.today.input_tokens) as f64;
        assert!(hit > 0.98, "{hit}");
    }

    #[test]
    fn days_are_bucketed_in_the_users_timezone() {
        let l = ledger();
        // 东八区 2026-09-03 03:00 = UTC 2026-09-02 19:00：按 UTC 是「昨天」，按用户是「今天」。
        l.record_at(
            NOW - 17 * 3_600_000,
            ok_record("A@x.com", "claude-sonnet-5", 10, 5),
        );
        l.record_at(NOW - 2 * 3_600_000, err_record("a@x.com", "gpt-5.6-sol"));

        let s = l.summary_at(NOW, 7, UTC8).unwrap();
        assert_eq!(s.days.len(), 7);
        assert_eq!(s.days.last().unwrap().day, "2026-09-03");
        assert_eq!(s.days[0].day, "2026-08-28");
        assert_eq!(s.days.last().unwrap().calls, 2, "两条都算今天");
        assert_eq!(s.today.calls, 2);
        assert_eq!(s.today.errors, 1);
        assert_eq!(s.today.input_tokens, 10);

        // 同一份数据按 UTC 看，早的那条落在昨天。
        let utc = l.summary_at(NOW, 7, 0).unwrap();
        assert_eq!(utc.today.calls, 1);
        assert_eq!(utc.days[5].calls, 1);
        assert_eq!(utc.days[5].day, "2026-09-02");
    }

    #[test]
    fn hours_cover_today_in_the_users_timezone() {
        let l = ledger();
        // NOW 是 UTC 12:00 = 东八区 20:00。
        l.record_at(NOW, ok_record("a@x.com", "m", 10, 5)); // 20 点
        l.record_at(NOW - 30 * 60_000, err_record("a@x.com", "m")); // 19 点半
        l.record_at(NOW - 17 * 3_600_000, ok_record("a@x.com", "m", 1, 1)); // 东八区 03:00
        l.record_at(NOW - 25 * 3_600_000, ok_record("a@x.com", "m", 1, 1)); // 昨天，不算

        let s = l.summary_at(NOW, 7, UTC8).unwrap();
        assert_eq!(s.hours.len(), 24);
        assert!(
            s.hours
                .iter()
                .enumerate()
                .all(|(i, h)| usize::from(h.hour) == i),
            "0 点在前，逐小时"
        );
        assert_eq!(s.hours[20].calls, 1);
        assert_eq!(s.hours[20].input_tokens, 10);
        assert_eq!(s.hours[19].calls, 1);
        assert_eq!(s.hours[19].errors, 1);
        assert_eq!(s.hours[3].calls, 1);
        assert_eq!(
            s.hours.iter().map(|h| h.calls).sum::<i64>(),
            3,
            "昨天那条不在今天的小时里"
        );

        // 同一份数据按 UTC 看：20 点那条落在 12 点，03:00 那条是 UTC 前一天 19:00，不算今天。
        let utc = l.summary_at(NOW, 7, 0).unwrap();
        assert_eq!(utc.hours[12].calls, 1);
        assert_eq!(utc.hours[11].errors, 1);
        assert_eq!(utc.hours.iter().map(|h| h.calls).sum::<i64>(), 2);
    }

    #[test]
    fn totals_group_by_model_and_lowercased_account() {
        let l = ledger();
        for _ in 0..3 {
            l.record_at(NOW - 1000, ok_record("A@x.com", "claude-sonnet-5", 100, 50));
        }
        l.record_at(NOW - 1000, ok_record("b@x.com", "gpt-5.6-sol", 10, 10));
        l.record_at(NOW - 1000, err_record("b@x.com", "gpt-5.6-sol"));

        let s = l.summary_at(NOW, 7, 0).unwrap();
        assert_eq!(s.window.calls, 5);
        assert_eq!(s.window.errors, 1);
        assert_eq!(s.window.input_tokens, 310);
        assert_eq!(s.window.output_tokens, 160);
        assert_eq!(s.by_model[0].name, "claude-sonnet-5");
        assert_eq!(s.by_model[0].calls, 3);
        assert_eq!(s.by_model[0].tokens, 450);
        assert_eq!(s.by_model[1].errors, 1);
        assert_eq!(s.by_account[0].name, "a@x.com", "邮箱统一小写");
        assert_eq!(s.by_account.len(), 2);
        assert_eq!(s.recent.len(), 5);
        assert!(!s.recent[0].ok, "最新的在前");
        assert!(s.since.is_some());
    }

    #[test]
    fn medians_only_count_successful_requests() {
        let l = ledger();
        let mut fast = ok_record("a@x.com", "m", 1, 1);
        fast.ttft_ms = Some(300);
        fast.duration_ms = 1000;
        let mut slow = ok_record("a@x.com", "m", 1, 1);
        slow.ttft_ms = Some(40_000);
        slow.duration_ms = 90_000;
        l.record_at(NOW - 10, fast);
        l.record_at(NOW - 9, ok_record("a@x.com", "m", 1, 1)); // 900 / 4000
        l.record_at(NOW - 8, slow);
        l.record_at(NOW - 7, err_record("a@x.com", "m"));

        let s = l.summary_at(NOW, 1, 0).unwrap();
        assert_eq!(s.window.ttft_p50_ms, Some(900));
        assert_eq!(s.window.duration_p50_ms, Some(4000));

        let empty = ledger().summary_at(NOW, 1, 0).unwrap();
        assert_eq!(empty.window.ttft_p50_ms, None);
        assert_eq!(empty.window.calls, 0);
        assert!(empty.since.is_none());
        assert_eq!(empty.days.len(), 1);
    }

    #[test]
    fn window_excludes_older_rows_and_prune_drops_them() {
        let l = ledger();
        l.record_at(NOW - 10 * DAY_MS, ok_record("a@x.com", "m", 1, 1));
        l.record_at(
            NOW - (KEEP_DAYS + 1) * DAY_MS,
            ok_record("a@x.com", "m", 1, 1),
        );
        l.record_at(NOW, ok_record("a@x.com", "m", 1, 1));

        let s = l.summary_at(NOW, 7, 0).unwrap();
        assert_eq!(s.window.calls, 1, "十天前的不在七天窗口里");
        assert_eq!(s.recent.len(), 3, "最近几条不受窗口限制");

        // prune 用的是真实的现在；这条 91 天前（相对 NOW）的行相对真实现在也早就过期。
        let removed = l.prune().unwrap();
        assert!(removed >= 1);
    }

    /// 老库里 IDE 拦截留下的行在 prune 时清掉——那条路径已经不存在，它的口径也和方言口混不到一起。
    #[test]
    fn legacy_ide_agent_rows_are_pruned() {
        let l = ledger();
        l.record(ok_record("a@x.com", "gpt-5.6-sol", 10, 5));
        l.record(RequestRecord {
            dialect: LEGACY_IDE_AGENT,
            ..ok_record("a@x.com", "claude-opus-5", 400_000, 800)
        });
        assert_eq!(l.summary(7, 0).unwrap().window.calls, 2, "清之前两行都算");
        assert_eq!(l.prune().unwrap(), 1);
        let s = l.summary(7, 0).unwrap();
        assert_eq!(s.window.calls, 1);
        assert_eq!(s.by_model[0].name, "gpt-5.6-sol");
    }

    #[test]
    fn day_label_is_the_civil_date_of_that_day_index() {
        let idx = NOW.div_euclid(DAY_MS);
        assert_eq!(day_label(idx), "2026-09-03");
        assert_eq!(day_label(idx - 3), "2026-08-31");
        assert_eq!(day_label(0), "1970-01-01");
    }

    #[test]
    fn channel_totals_keep_every_account_and_ignore_other_channels() {
        let l = ledger();
        let now = now_ms();
        l.record_at(
            now - 1000,
            RequestRecord {
                channel: "chatgpt",
                ..ok_record("plus@example.com", "gpt-5.4", 100, 20)
            },
        );
        l.record_at(
            now - 1000,
            ok_record("cursor@example.com", "gpt-5.6-sol", 9, 1),
        );
        let totals = l.channel_account_totals("chatgpt", 90).unwrap();
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].name, "plus@example.com");
        assert_eq!(totals[0].tokens, 120);
        assert!(l.channel_account_totals("grok", 90).unwrap().is_empty());
    }

    fn served(text: &str) -> crate::normalized::Completion {
        crate::normalized::Completion {
            text: text.into(),
            thinking: String::new(),
            tool_calls: vec![],
            finish_reason: crate::normalized::FinishReason::Stop,
            usage: Usage {
                input_tokens: 1200,
                output_tokens: 34,
                ..Default::default()
            },
            usage_measured: true,
            routed_model: Some("claude-haiku-4.5".into()),
            ttft_ms: Some(800),
            turn_ms: 2100,
            raw_response: None,
            thinking_signature: None,
            redacted_thinking: None,
        }
    }

    /// 别的设备借这台机器的号跑的请求，要和自己的请求一样出现在「概览」读的合计里，
    /// 而且认得出是借出去的：以前这类请求一行都不记，号的额度莫名其妙往下掉。
    #[test]
    fn requests_lent_to_other_devices_show_up_in_the_totals_and_are_marked() {
        let l = ledger();
        l.record(ok_record("me@x.com", "kiro/own", 100, 10));
        let done = served("好");
        l.record_lent(
            "kiro",
            "Pool@X.com",
            "kiro-claude-haiku-4.5",
            LentOutcome::Served(&done),
            2100,
        );
        // 对端带了通道前缀的写法也归一成同一个名字。
        l.record_lent(
            "kiro",
            "pool@x.com",
            "kiro/kiro-claude-haiku-4.5",
            LentOutcome::Served(&done),
            1900,
        );
        let boom =
            crate::error::UpstreamError::new(crate::error::UpstreamKind::Quota, 402, "额度用完");
        l.record_lent(
            "kiro",
            "pool@x.com",
            "kiro-claude-haiku-4.5",
            LentOutcome::Failed(&boom),
            300,
        );

        let s = l.summary(1, 0).unwrap();
        let pool = s
            .by_account
            .iter()
            .find(|a| a.name == "pool@x.com")
            .expect("借出的请求算在号头上");
        assert_eq!(pool.calls, 3);
        assert_eq!(pool.errors, 1);
        assert_eq!(pool.tokens, 2 * (1200 + 34));
        // 自己的那条记在 cursor 通道（夹具里写的），借出的 3 条记在它们真正用的 kiro 通道。
        assert_eq!(
            s.by_channel
                .iter()
                .find(|c| c.name == "kiro")
                .unwrap()
                .calls,
            3
        );
        assert_eq!(
            s.by_channel
                .iter()
                .find(|c| c.name == "cursor")
                .unwrap()
                .calls,
            1
        );

        let lent: Vec<_> = s
            .recent
            .iter()
            .filter(|r| r.dialect == DIALECT_MESH)
            .collect();
        assert_eq!(lent.len(), 3, "借出的请求认得出来");
        assert!(
            lent.iter().all(|r| r.model == "kiro/kiro-claude-haiku-4.5"),
            "{:?}",
            lent.iter().map(|r| &r.model).collect::<Vec<_>>()
        );
        let failed = lent.iter().find(|r| !r.ok).unwrap();
        assert_eq!(
            (failed.status, failed.kind.as_deref()),
            (402, Some("quota"))
        );
    }
}
