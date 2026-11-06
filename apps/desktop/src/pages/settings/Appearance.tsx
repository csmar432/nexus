/**
 * 外观：跟随系统 / 浅色 / 深色。
 *
 * 上一版是三张 84px 的窗口小样，理由是「主题是看的，不是读的」。理由没错，但它把设置页
 * 那条行撑到了近 80px —— 这一页的版式只有一种（左图标 / 中名字 / 右控件），一行独高就是破绽。
 * 现在用站内通用的分段控件（`Segmented`：属性切换带一道浅槽，和页面级导航的透明页签分开），
 * 每格前面留一枚 12px 的色片：「看」这件事交给色片，行高和别的设置行一样。点下去立刻生效，没有「保存」。
 */
import { Segmented } from "../../ui/Segmented";
import { THEME_OPTIONS, useTheme, type ThemePref } from "../../ui/theme";

export function Appearance() {
  const { pref, setPref } = useTheme();
  return (
    <Segmented<ThemePref>
      label="外观"
      value={pref}
      onChange={setPref}
      items={THEME_OPTIONS.map((o) => ({
        value: o.id,
        title: o.hint,
        label: (
          <>
            <i className={`look-chip is-${o.id}`} aria-hidden />
            {o.label}
          </>
        ),
      }))}
    />
  );
}
