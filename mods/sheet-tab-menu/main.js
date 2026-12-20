// Right-click menu of a tab on the my-tabs bar. props().target: { id, space, bar: [{ id, space }] }.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, focused } from "herdr";
import { move } from "./merge.js";

const findTab = (id) => {
  for (const space of spaces()) {
    const tab = space.tabs.find((t) => t.id === id);
    if (tab) return { tab, space };
  }
  return null;
};

// Merging moves `source`'s terminals beside the panes of the shown tab. It is offered only when
// that cannot lose anything: same machine, terminals only, and the source space keeps a tab.
function mergeChoice(target) {
  const shown = focused()?.tab;
  let source = target.id;
  if (source === shown) {
    const at = target.bar.findIndex((t) => t.id === source);
    source = (target.bar[at + 1] ?? target.bar[at - 1])?.id;
  }
  const from = findTab(source), into = findTab(shown);
  if (!from || !into || source === shown) return null;
  if (from.space.machine !== into.space.machine || from.space.tabs.length < 2) return null;
  const inside = panes().filter((p) => p.tab === source);
  if (!inside.length || inside.some((p) => !p.terminal)) return null;
  const name = from.tab.named ? from.tab.name : inside[0].program?.name ?? "Terminal";
  return { terminals: inside.map((p) => p.terminal), name, space: from.space.name };
}

function items(target) {
  const merge = mergeChoice(target);
  return [
    { label: "Rename", icon: "workspace-chrome/square-pen", act: () => run("tab.rename", { id: target.id }) },
    { label: "New tab", icon: "workspace-chrome/plus", act: () => run("tab.new", { space: target.space }) },
    ...(merge ? [
      { label: `Merge right · ${merge.name} · ${merge.space}`, icon: "my-tabs/merge-right", place: "right", terminals: merge?.terminals, line: true },
      { label: `Merge down · ${merge.name} · ${merge.space}`, icon: "my-tabs/merge-down", place: "down", terminals: merge?.terminals },
    ] : []),
    { label: "Close tab", icon: "workspace-chrome/x", act: () => run("tab.close", { id: target.id }), line: true },
  ];
}

export default class TabMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(item, cx) {
    if (!item || this.busy) return;
    // A merge takes a few steps: the menu stays open (its timers die with it) until they are done.
    if (item.place) {
      const { overlay } = props();
      this.busy = true;
      cx.notify();
      return move(cx, item.terminals, item.place, () => closeOverlay(overlay));
    }
    closeOverlay(props().overlay);
    item.act();
  }

  render() {
    const t = theme();
    if (this.busy) return div().w_full().p(12).bg(t.popover).text_size(12.8).text_color(t.muted).child("Merging\u2026");
    const list = props()?.target ? items(props().target) : [];
    return v_flex().id("sheet-tab-menu").track_focus(this.handle).w_full().p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(list[this.at], cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map((item, i) => v_flex()
        .when(Boolean(item.line), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`tm-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(item, cx))
          .child(svg(`mods/${item.icon}.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(item.label)))));
  }
}
