/**
 * 「这个号会被网关用到吗」在卡片和添加弹窗里的两种样子。
 *
 * - `ChannelChips`：卡片末行左边。进了哪几条通道就是哪几枚中性小标（网关此刻正用着它的那一枚
 *   多一颗绿点）；一条都没进时是一枚虚线的「+ 放进通道」—— 加了号还差这一步，直接在卡上补上，
 *   不用跑去通道页。
 * - `ChannelPickRow`：添加弹窗底部「同时放入通道：[Kiro ▾]」。默认勾上，选项是这个平台已有的
 *   通道，最后一项是「自动新建」。
 *
 * 两处放号走的是同一个 `placeAndToast`，说的话也一样。
 */
import { useRef, useState } from "react";
import type { GatewayStatus } from "../../ipc/types";
import { channelsOfPlatform } from "../../gateway/channels";
import { Icon, Spinner } from "../../ui/primitives";
import { Select } from "../../ui/Select";
import { channelsOfAccount, isCurrentIn, NEW_CHANNEL, placeAndToast, placementOptions } from "./channelPlacement";
import { MenuList, Popover } from "./Popover";
import "./accounts.css";

export function ChannelChips({
  status,
  platform,
  platformLabel,
  accountId,
  addable = true,
  unit = "个号",
  onChanged,
}: {
  /** 页面已经拉着的网关状态。每张卡各拉一份太贵，所以由页面传进来。 */
  status: GatewayStatus | null;
  platform: string;
  /** 平台名（「Kiro」）：自动新建通道时说给用户听。 */
  platformLabel: string;
  accountId: string;
  /** 这个号此刻能不能出流量。停用、掉登录、失效的号不给「放进通道」：放进去也接不了请求。 */
  addable?: boolean;
  unit?: string;
  onChanged?: () => void | Promise<void>;
}) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const mine = channelsOfAccount(status, platform, accountId);
  const all = channelsOfPlatform(status, platform);

  async function place(target: string) {
    setBusy(true);
    try {
      await placeAndToast({ status, platform, accountIds: [accountId], target, unit, onChanged });
    } finally {
      setBusy(false);
    }
  }

  if (mine.length > 0) {
    return (
      <span className="acct-chips" aria-label="所在通道">
        {mine.map((c) => {
          const live = isCurrentIn(c, accountId);
          return (
            <span key={c.id} className="use-chip" title={live ? `网关正在「${c.label}」里用它（${c.id}/）` : `在「${c.label}」通道里（${c.id}/）`}>
              {live ? <i className="use-chip-dot" aria-hidden /> : <Icon name="channels" size={10} />}
              <span className="truncate">{c.label}</span>
            </span>
          );
        })}
      </span>
    );
  }

  if (!addable) return null;

  const tip =
    all.length === 0
      ? `还没有 ${platformLabel} 通道：新建一条并放进去`
      : all.length === 1
        ? `放进「${all[0]!.label}」通道，网关才会用它`
        : "选一条通道放进去，网关才会用它";

  return (
    <span className="acct-chips">
      <button
        ref={anchor}
        type="button"
        className="use-chip is-add"
        disabled={busy}
        title={tip}
        aria-haspopup={all.length > 1 ? "menu" : undefined}
        aria-expanded={all.length > 1 ? picking : undefined}
        onClick={() => {
          if (all.length > 1) setPicking((v) => !v);
          else void place(all[0]?.id ?? NEW_CHANNEL);
        }}
      >
        {busy ? <Spinner /> : <Icon name="plus" size={10} />}
        放进通道
      </button>
      {all.length > 1 ? (
        <Popover anchor={anchor} open={picking} onClose={() => setPicking(false)} label="放进哪条通道" role="menu" align="start" width={240}>
          <MenuList
            onClose={() => setPicking(false)}
            items={all.map((c) => ({
              label: c.label,
              hint: `${c.id}/ · ${c.members.length} ${unit}`,
              icon: "channels",
              onSelect: () => void place(c.id),
            }))}
          />
        </Popover>
      ) : null}
    </span>
  );
}

/** 添加弹窗里那一行的取值：勾没勾、放进哪条（通道 id 或 `NEW_CHANNEL`）。 */
export interface ChannelPick {
  on: boolean;
  target: string;
}

/**
 * 「同时放入通道」那一行。勾选框 + 一个通道下拉，下拉的最后一项是「自动新建」。
 *
 * 由弹窗持有取值（`useState<ChannelPick>`，初值用 `initialChannelPick`），号加好之后由弹窗
 * （或页面）拿着新号的 id 调 `placeAndToast`。勾选状态记在本地（`saveAutoPlace`）。
 */
export function ChannelPickRow({
  status,
  platform,
  platformLabel,
  value,
  onChange,
  unit = "个号",
  disabled,
}: {
  status: GatewayStatus | null;
  platform: string;
  platformLabel: string;
  value: ChannelPick;
  onChange: (next: ChannelPick) => void;
  unit?: string;
  disabled?: boolean;
}) {
  const options = placementOptions(status, platform, platformLabel, unit);
  const target = options.some((o) => o.value === value.target) ? value.target : (options[0]?.value ?? NEW_CHANNEL);
  return (
    <div className={`chn-pick${value.on ? "" : " is-off"}`}>
      <label className="chn-pick-check">
        <input
          type="checkbox"
          className="tick"
          checked={value.on}
          disabled={disabled}
          onChange={(e) => onChange({ on: e.target.checked, target })}
        />
        <span>同时放入通道</span>
      </label>
      <Select
        value={target}
        options={options.map((o) => ({ value: o.value, label: o.label, meta: o.meta }))}
        onChange={(v) => onChange({ on: true, target: v })}
        label="放进哪条通道"
        size="sm"
        disabled={disabled || !value.on}
        popWidth={260}
      />
      <span className="chn-pick-hint">
        {value.on
          ? target === NEW_CHANNEL
            ? `加好后新建一条 ${platformLabel} 通道，网关就能用它`
            : "加好后网关就能用它"
          : "只进账号库，网关先不用它"}
      </span>
    </div>
  );
}

/** 弹窗打开时的初值：勾选照上次的习惯，通道默认这个平台排在最前的那条（没有就自动新建）。 */
export function initialChannelPick(status: GatewayStatus | null, platform: string, on: boolean): ChannelPick {
  return { on, target: channelsOfPlatform(status, platform)[0]?.id ?? NEW_CHANNEL };
}
