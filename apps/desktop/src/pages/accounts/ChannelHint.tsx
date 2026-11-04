/**
 * 账号页顶上的一句话：这个平台有几个号还没进任何通道。
 *
 * 通道是用户建的，新加的号默认不进任何通道——网关不会悄悄拿它出流量（有的号还要切进 IDE 用）。
 * 这一句让人知道「加了号还差一步」，点一下就去通道页把它们放进来。全进了、或一个号都没有时不出声。
 */
import { channelsOfPlatform } from "../../gateway/channels";
import type { GatewayStatus } from "../../ipc/types";
import { go, routeHash } from "../../shell/nav";
import { Icon } from "../../ui/primitives";

export function ChannelHint({
  platform,
  label,
  status,
  accountIds,
}: {
  platform: string;
  /** 平台名（「Claude」「供应商」）。 */
  label: string;
  status: GatewayStatus | null;
  accountIds: string[];
}) {
  if (!status || accountIds.length === 0) return null;
  const channels = channelsOfPlatform(status, platform);
  const inAny = new Set(channels.flatMap((c) => c.members.map((m) => m.id)));
  const loose = accountIds.filter((id) => !inAny.has(id));
  if (loose.length === 0) return null;
  const noun = platform === "provider" ? "家供应商" : "个号";
  const open = () => {
    const r =
      channels.length === 0
        ? go("channels", { sub: "new", channel: platform })
        : channels.length === 1
          ? go("channels", { sub: "edit", channel: channels[0]!.id })
          : go("channels", { channel: platform });
    window.location.hash = routeHash(r);
  };
  return (
    <div className="chn-hint" role="status">
      <Icon name="channels" size={14} />
      <span className="chn-hint-text">
        {channels.length === 0
          ? `还没有 ${label} 通道：这些${platform === "provider" ? "供应商" : "号"}网关一个都不会用。建一条通道，把要用的放进去。`
          : `${loose.length} ${noun}还没进任何通道，网关不会用${loose.length > 1 ? "它们" : "它"}。`}
      </span>
      <button type="button" className="btn btn-sm btn-soft" onClick={open}>
        {channels.length === 0 ? "新建通道" : "放进通道"}
      </button>
    </div>
  );
}
