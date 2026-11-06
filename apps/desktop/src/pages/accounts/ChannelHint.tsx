/**
 * 账号页工具栏下的一条状态：这个平台有几个号还没进任何通道。
 *
 * 通道是用户建的，新加的号不会被网关悄悄拿去出流量（有的号还要切进 IDE 用）。这一条让人知道
 * 「加了号还差一步」，并且**就地补上**：只有一条通道就一键全放进去，一条都没有就新建一条带上它们；
 * 好几条通道时要挑，才去通道页。单个的号也可以在卡片末行的「+ 放进通道」里放。
 * 全进了、或一个号都没有时不出声。
 */
import { useState } from "react";
import { channelsOfPlatform } from "../../gateway/channels";
import type { GatewayStatus } from "../../ipc/types";
import { go, routeHash } from "../../shell/nav";
import { Banner, Spinner } from "../../ui/primitives";
import { NEW_CHANNEL, placeAndToast } from "./channelPlacement";
import "./accounts.css";

export function ChannelHint({
  platform,
  label,
  status,
  accountIds,
  onChanged,
}: {
  platform: string;
  /** 平台名（「Claude」「供应商」）。 */
  label: string;
  status: GatewayStatus | null;
  accountIds: string[];
  /** 就地放好之后，页面重读一次网关状态（卡片上的通道小标跟着变）。不给就只能跳去通道页。 */
  onChanged?: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (!status || accountIds.length === 0) return null;
  const channels = channelsOfPlatform(status, platform);
  const inAny = new Set(channels.flatMap((c) => c.members.map((m) => m.id)));
  const loose = accountIds.filter((id) => !inAny.has(id));
  if (loose.length === 0) return null;
  const provider = platform === "provider";
  const unit = provider ? "家" : "个号";
  const them = provider ? "这些供应商" : loose.length > 1 ? "它们" : "它";

  const openChannels = () => {
    const r =
      channels.length === 0
        ? go("channels", { sub: "new", channel: platform })
        : channels.length === 1
          ? go("channels", { sub: "edit", channel: channels[0]!.id })
          : go("channels", { channel: platform });
    window.location.hash = routeHash(r);
  };

  async function placeAll(target: string) {
    setBusy(true);
    try {
      await placeAndToast({ status, platform, accountIds: loose, target, unit, onChanged });
    } finally {
      setBusy(false);
    }
  }

  const inPlace = Boolean(onChanged) && channels.length <= 1;
  const action = inPlace ? (
    <button
      type="button"
      className="btn btn-sm"
      disabled={busy}
      onClick={() => void placeAll(channels[0]?.id ?? NEW_CHANNEL)}
    >
      {busy ? <Spinner /> : null}
      {channels.length === 0 ? "新建通道并放进去" : `全部放进「${channels[0]!.label}」`}
    </button>
  ) : (
    <button type="button" className="btn btn-sm" onClick={openChannels}>
      {channels.length === 0 ? "新建通道" : "去通道页挑"}
    </button>
  );

  return (
    <div className="chn-hint-row">
      <Banner
        title={channels.length === 0 ? `还没有 ${label} 通道` : `${loose.length} ${unit}还没进任何通道`}
        hint={
          channels.length === 0
            ? `${provider ? "这些供应商" : `这 ${loose.length} 个号`}网关一个都不会用。`
            : `网关不会用${them}。也可以在卡片上逐个「放进通道」。`
        }
        action={action}
      />
    </div>
  );
}
