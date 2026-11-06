/**
 * Cursor 专属的两页：IDE 切号（`#switcher`）与计费补丁（`#panel`）。这一块准备下线，侧栏和 ⌘K
 * 都不摆它；两页各自在页头最上面放这一组页签互通，切过去就是改地址，返回键照常工作。
 */
import { Tabs } from "../ui/Segmented";
import { T } from "../ui/terms";
import { go, type Route } from "./nav";

export type CursorHubTab = "switch" | "patch";

export function CursorHubTabs({ active, onGo }: { active: CursorHubTab; onGo: (r: Route) => void }) {
  return (
    <Tabs<CursorHubTab>
      className="hub-tabs"
      label={T.cursorHub}
      value={active}
      items={[
        { value: "switch", label: "IDE 切号", icon: "switcher" },
        { value: "patch", label: "计费补丁", icon: "sand" },
      ]}
      onChange={(v) => onGo(v === "switch" ? go("switcher") : go("panel"))}
    />
  );
}
