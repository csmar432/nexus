/**
 * 一张模型卡：叫什么、从哪来、多少钱、试一下。
 *
 * 名字在前、来源在后：以前一行写「同行好友（张工的ubuntu工作站)/gpt…」，最该认的模型名被前缀挤成了省略号。
 * 价格是每百万 tokens 的美元价（出图按张），四格不垫底色，单位跟在数字后面一个小小的 /M ——
 * 以前每格都写「/ 1M」，窄一点的卡里全被截成「$1.25 / …」。
 * 只有一个档位时不摆档位芯片：一屏卡片每张都写着 standard 是噪音。
 */
import { useEffect, useRef, useState } from "react";
import type { Modality } from "../ipc/models";
import { formatPrice, resolveModelPrice } from "../gateway/pricing";
import { ShellIcon } from "../shell/ShellIcon";
import type { ModelCardGroup } from "../ui/models";
import { Icon } from "../ui/primitives";
import { VendorLogo } from "./VendorLogo";

const MODALITY_LABEL: Record<Modality, string> = { chat: "对话", image: "图片", video: "视频" };

export function ModelCard({
  g,
  onTry,
}: {
  g: ModelCardGroup;
  onTry: (id: string) => void;
}) {
  const [copied, setCopied] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(id: string) {
    await navigator.clipboard.writeText(id).catch(() => {});
    setCopied(id);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(""), 1500);
  }

  const chat = g.modality === "chat";
  const primary = g.variants[0]?.id ?? g.title;
  const pricing = resolveModelPrice(primary);

  // 「通道/模型」拆成两行：模型名是主角，通道前缀退到下面一行。
  // Mesh 设备的前缀是小写过的设备名，下面那行改写它本来的名字。
  const slash = g.title.indexOf("/");
  const source = g.vendor === "nexus-mesh" && g.vendorLabel ? g.vendorLabel : slash > 0 ? g.title.slice(0, slash) : g.vendorLabel;
  const name = slash > 0 ? g.title.slice(slash + 1) : g.title;
  const primaryCopied = copied === primary;

  return (
    <article className="mdl-card">
      <header className="mdl-card-head">
        <span className="mdl-logo" aria-hidden>
          <VendorLogo vendor={g.vendor} size={16} />
        </span>
        <div className="mdl-names">
          <span className="mdl-name mono truncate" title={primary}>
            {name}
          </span>
          <span className="mdl-src truncate">
            {source}
            {chat ? null : <span className="mdl-kind">{MODALITY_LABEL[g.modality]}</span>}
          </span>
        </div>
        <button
          type="button"
          className={`mdl-copy${primaryCopied ? " is-on" : ""}`}
          onClick={() => void copy(primary)}
          aria-label={primaryCopied ? "已复制" : "复制模型 id"}
          data-tip={primaryCopied ? "已复制" : primary}
        >
          <Icon name={primaryCopied ? "check" : "copy"} size={13} />
        </button>
      </header>

      <dl className={`mdl-price${pricing.mode === "image" ? " is-image" : ""}`} title={pricing.mode === "image" ? "美元 / 张" : "美元 / 百万 tokens"}>
        {pricing.mode === "image" ? (
          <Price label="单价" usd={pricing.usdPerImage?.default ?? 0.04} unit="/张" />
        ) : (
          <>
            <Price label="输入" usd={pricing.inputUsdPerMtok} />
            <Price label="输出" usd={pricing.outputUsdPerMtok} />
            <Price label="缓存读" usd={pricing.cacheReadUsdPerMtok} />
            <Price label="缓存写" usd={pricing.cacheWriteUsdPerMtok} />
          </>
        )}
      </dl>

      <footer className="mdl-card-foot">
        {chat && g.variants.length > 1 ? (
          <div className="mdl-variants">
            {g.variants.slice(0, 3).map((v) => (
              <button
                key={v.id}
                type="button"
                className={`mdl-variant mono${copied === v.id ? " is-on" : ""}`}
                onClick={() => void copy(v.id)}
                title={`复制 ${v.id}`}
              >
                {copied === v.id ? "已复制" : v.variant}
              </button>
            ))}
          </div>
        ) : null}
        <button type="button" className="ti-key is-sm mdl-card-try" onClick={() => onTry(primary)}>
          <ShellIcon name="flask" size={12} />
          试一下
        </button>
      </footer>
    </article>
  );
}

function Price({ label, usd, unit = "/M" }: { label: string; usd: number | undefined; unit?: string }) {
  return (
    <div className="mdl-price-cell">
      <dt>{label}</dt>
      <dd>
        {usd !== undefined ? (
          <>
            ${formatPrice(usd)}
            <small>{unit}</small>
          </>
        ) : (
          "—"
        )}
      </dd>
    </div>
  );
}
