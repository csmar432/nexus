/**
 * 键盘按键徽标：`<Kbd keys={["mod", "K"]} />` 在 macOS 上画 ⌘ K，在 Windows / Linux 上画 Ctrl K。
 * 标题里不再写「(⌘K)」这种半角括号。
 */
import { PLATFORM } from "./platform";

const MAC = PLATFORM === "macos";

const NAMES: Record<string, string> = MAC
  ? { mod: "⌘", shift: "⇧", alt: "⌥", enter: "↵", esc: "Esc" }
  : { mod: "Ctrl", shift: "Shift", alt: "Alt", enter: "Enter", esc: "Esc" };

export function keyName(k: string): string {
  return NAMES[k.toLowerCase()] ?? k;
}

/** 一句话里写快捷键：`shortcutText(["mod", "enter"])` → 「⌘ ↵」/「Ctrl Enter」。 */
export function shortcutText(keys: string[]): string {
  return keys.map(keyName).join(" ");
}

export function Kbd({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={`kbd-group${className ? ` ${className}` : ""}`} aria-label={shortcutText(keys)}>
      {keys.map((k) => (
        <kbd key={k} className="kbd">
          {keyName(k)}
        </kbd>
      ))}
    </span>
  );
}
