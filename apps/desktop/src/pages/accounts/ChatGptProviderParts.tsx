/**
 * ChatGPT 页和供应商页共用的几样小件：加载时的骨架卡、抽屉里的分区与「通道」一节、抽屉页脚。
 *
 * 两个平台的号形状不同（一个是订阅号，一个是一家 API Key 供应商），但在网关眼里是同一件事：
 * 进了哪几条通道、开没开、正不正被用着。这几处写成一份，两边的说法和手感才一样。
 *
 * 抽屉里的「通道」没有直接用 `GatewayLane`：它那一块除了通道还有一行「开关 · 暂停」，
 * 而这两个抽屉把暂停 / 启用放在页脚（规范 §8.3）—— 同一个开关摆两处，会让人以为是两件事。
 */
import { useState, type ReactNode } from "react";
import { channelsOfPlatform } from "../../gateway/channels";
import { gateway } from "../../ipc/api";
import type { ChannelSnapshot, GatewayStatus } from "../../ipc/types";
import { confirm } from "../../ui/confirm";
import { timeAgo } from "../../ui/format";
import { Icon, Spinner } from "../../ui/primitives";
import { toast } from "../../ui/toast";
import { DeleteAccount } from "./AccountDrawer";
import { channelsOfAccount, isCurrentIn, NEW_CHANNEL, placeAndToast } from "./channelPlacement";
import "./acct-chatgpt-provider.css";

/** 列表还没回来时的骨架：几张和真卡同高的灰块，排在同一个网格里，加载完不跳。 */
export function SkeletonCards({ count = 3, height }: { count?: number; height: number }) {
  return (
    <div className="accts" aria-busy="true" aria-label="正在读取">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton cgp-skel" style={{ height }} />
      ))}
    </div>
  );
}

/**
 * 一批异步活儿，最多 `limit` 个同时跑。刷一屏号的用量、挨家测连通都用它：一个一个来太慢，
 * 一下子全发又会同时打上游好几十个请求。
 */
export async function eachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

/** 「3 分钟前」；十秒以内说「刚刚」—— 刚刷完用量就写「0 秒前更新」读着像出了错（规范 §3）。 */
export function agoText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isFinite(t) && now - t < 10_000) return "刚刚";
  return timeAgo(iso, now);
}

/** 抽屉里的一个分区：小标题领头，和上一个分区之间一道发丝线。不套卡。 */
export function DrawerSection({
  title,
  aside,
  children,
}: {
  title: ReactNode;
  /** 标题右边一句弱字或一枚小键（「21 分钟前更新」「检查订阅」）。 */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="cgp-sect">
      <div className="cgp-cap">
        <span>{title}</span>
        {aside != null ? <span className="cgp-cap-aside">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * 抽屉里的「通道」：这个平台的每条通道一枚小键，进了的带勾，网关此刻正在那条里用它的多一颗绿点。
 * 点一下就放进 / 拿出来（后端只认「整份换掉」，所以从快照算出它现在在哪几条再改）。
 * 一条通道都还没有时，给「新建通道并放进去」—— 和卡上的「+ 放进通道」、工具栏下那条提示同一个做法。
 */
export function DrawerChannels({
  status,
  platform,
  platformLabel,
  accountId,
  enabled,
  addable,
  unit = "个号",
  onChanged,
}: {
  status: GatewayStatus | null;
  platform: string;
  /** 平台名（「ChatGPT」「供应商」）：没有通道时说给用户听。 */
  platformLabel: string;
  accountId: string;
  /** 暂停的号留在通道里，只是不接请求：这一节要把这件事说出来。 */
  enabled: boolean;
  /** 此刻能不能出流量。暂停、掉登录的号不给「新建通道并放进去」：放进去也接不了请求。 */
  addable: boolean;
  /** 量词：供应商是「家」。 */
  unit?: string;
  /** 改完之后重读网关状态（抽屉自己的、页面卡片上的）。 */
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const provider = unit === "家";
  const self = provider ? "这家" : "这个号";
  const channels = channelsOfPlatform(status, platform);
  const mine = channelsOfAccount(status, platform, accountId).map((c) => c.id);
  const live = channels.filter((c) => mine.includes(c.id) && isCurrentIn(c, accountId));

  async function toggle(c: ChannelSnapshot) {
    const on = mine.includes(c.id);
    // 正被用着时拿出来：下一个请求就换号，进行中的对话丢上游缓存 —— 和暂停正在用的号一样先问一句。
    if (on && isCurrentIn(c, accountId)) {
      const ok = await confirm(
        `网关正在「${c.label}」里用${self}。拿出来以后下一个请求会换${provider ? "一家" : "号"}，进行中的对话会丢上游缓存。`,
        { title: `从「${c.label}」拿出来？`, okLabel: "拿出来", danger: true },
      );
      if (!ok) return;
    }
    setBusy(c.id);
    try {
      await gateway.setAccountChannels(platform, accountId, on ? mine.filter((id) => id !== c.id) : [...mine, c.id]);
      await onChanged();
      toast.ok(on ? `已从「${c.label}」拿出来` : `已放进「${c.label}」`);
    } catch (err) {
      toast.error(on ? `没能从「${c.label}」拿出来` : `没能放进「${c.label}」`, { detail: err });
    } finally {
      setBusy(null);
    }
  }

  async function createAndPlace() {
    setBusy(NEW_CHANNEL);
    try {
      await placeAndToast({ status, platform, accountIds: [accountId], target: NEW_CHANNEL, unit, onChanged });
    } finally {
      setBusy(null);
    }
  }

  const aside = !enabled
    ? "已暂停：在哪条通道里都不接请求"
    : live.length > 0
      ? `网关正在「${live[0]!.label}」里用${provider ? "这家" : "它"}`
      : mine.length > 0
        ? `在 ${mine.length} 条通道里`
        : channels.length > 0
          ? `还没进任何通道，网关不会用${self}`
          : null;

  return (
    <DrawerSection title="通道" aside={aside}>
      {status === null ? (
        <p className="cgp-none">还读不到网关状态。</p>
      ) : channels.length === 0 ? (
        <div className="cgp-line">
          <span className="cgp-none">
            还没有 {platformLabel} 通道，网关不会用到{self}。
          </span>
          {addable ? (
            <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void createAndPlace()}>
              {busy ? <Spinner /> : <Icon name="plus" size={12} />}
              新建通道并放进去
            </button>
          ) : null}
        </div>
      ) : (
        <div className="cgp-chans" role="group" aria-label={`${self}在哪几条通道里`}>
          {channels.map((c) => {
            const on = mine.includes(c.id);
            const isLive = on && isCurrentIn(c, accountId);
            return (
              <button
                key={c.id}
                type="button"
                className={`cgp-chan${on ? " is-on" : ""}`}
                aria-pressed={on}
                disabled={busy !== null}
                title={on ? `从「${c.label}」拿出来（前缀 ${c.id}/）` : `放进「${c.label}」（前缀 ${c.id}/）`}
                onClick={() => void toggle(c)}
              >
                {busy === c.id ? <Spinner /> : <Icon name={on ? "check" : "plus"} size={11} />}
                <span className="truncate">{c.label}</span>
                {isLive ? <i className="use-chip-dot" aria-label="网关正在用" /> : null}
              </button>
            );
          })}
        </div>
      )}
    </DrawerSection>
  );
}

/**
 * 抽屉页脚：左边「什么时候加的」，右边暂停 / 启用和两步删除。
 * 删除上了膛时那句后果要整行的宽度，暂停键和左边的脚注先收起来（`DeleteAccount` 的 `onArmedChange`）。
 */
export function DrawerFoot({
  meta,
  enabled,
  onToggle,
  deleteWarning,
  deleteLabel,
  onDelete,
}: {
  meta: ReactNode;
  enabled: boolean;
  onToggle: (next: boolean) => Promise<void>;
  deleteWarning: string;
  /** 删除键上的字；不给是「删除账号」。供应商写「删除供应商」。 */
  deleteLabel?: string;
  /** 失败时抛出去：`DeleteAccount` 会停在「再试一次」。 */
  onDelete: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  /** 删除亮出后果时，那句话要整行宽：脚注和暂停键先收起来。 */
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      {confirming ? null : <span className="dr-foot-meta">{meta}</span>}
      <span className="cgp-foot-acts">
        {confirming ? null : (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            title={enabled ? "暂停后它留在通道里，只是不接请求" : "启用后它回到接力里"}
            onClick={() =>
              void (async () => {
                setBusy(true);
                try {
                  await onToggle(!enabled);
                } finally {
                  setBusy(false);
                }
              })()
            }
          >
            {busy ? <Spinner /> : <Icon name="power" size={13} />}
            {enabled ? "暂停" : "启用"}
          </button>
        )}
        <DeleteAccount warning={deleteWarning} label={deleteLabel} onConfirm={onDelete} onArmedChange={setConfirming} />
      </span>
    </>
  );
}
