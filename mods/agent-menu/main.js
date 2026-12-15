// Right-click menu for an agent row in Better Sidebar. Opened as a popup with
// props { terminal } (the agent's or sub-agent's address). One item, "Close":
// click or Enter runs it, Esc or a click elsewhere dismisses it.
// Only an Idle agent can be closed: if it (or a sub-agent) is in any other state, a
// warning toast says so and nothing is closed. Otherwise the menu opens itself again as a
// confirm dialog (props.confirm): nothing happens until Close is pressed; Cancel, Esc or a
// click outside leave the agent alone. The last agent of a space also gets a terminal
// opened in the space first, inside that same single confirmation.
// A row with a pane closes the pane, a sub-agent without one is killed.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, notify, theme, agents, terminals, panes, spaces } from "herdr";

// An error counts as blocked, as in the sidebar.
const urgent = (s) => (s === "error" ? "blocked" : s);

// What the menu needs, read live when it is used: the pane (agent rows have one),
// what to call it, and whether it or a sub-agent is working or blocked.
function describe(address) {
  const all = terminals();
  const listed = new Map(agents().map((a) => [a.address, a]));
  const self = all.find((k) => k.address === address);
  const agent = listed.get(address);
  const statusOf = (k) => urgent(listed.get(k.address)?.status ?? k.status);

  // The agent and all its live sub-agents, depth first.
  const family = [];
  const seen = new Set();
  const walk = (addr) => {
    if (seen.has(addr)) return;
    seen.add(addr);
    for (const k of all) {
      if (k.parent === addr && k.state === "live") {
        family.push(k);
        walk(k.address);
      }
    }
  };
  if (self) family.push(self);
  walk(address);

  // The first family member that is not Idle (null when everything is idle).
  const notIdle = family.map(statusOf).find((s) => s !== "idle") ?? null;
  // The only agent (with a pane) left in its space?
  const lastInSpace = !!agent?.pane && agents().filter((x) => x.space === agent.space && x.pane).length <= 1;
  const sp = spaces().find((x) => x.id === agent?.space);
  const tabIds = new Set((sp?.tabs ?? []).map((x) => x.id));
  const hasTerminal = panes().some((q) => tabIds.has(q.tab) && q.terminal && !q.status);
  return {
    hasTerminal,
    space: agent?.space ?? null,
    spaceName: agent?.space_name ?? null,
    lastInSpace,
    pane: agent?.pane ?? null,
    // An unnamed tab is just its number ("2"); say which agent it is instead, as the sidebar does.
    name: (() => {
      const tab = agent?.tab_name;
      const who = self?.program?.name || self?.name || self?.template || address;
      const label = tab && !/^\d+$/.test(tab) ? tab : who;
      const sp = agent?.space_name;
      return sp && !label.includes(sp) ? `${label} (${sp})` : label;
    })(),
    notIdle,
    subs: family.length - (self ? 1 : 0),
  };
}

export default class AgentMenu extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // Step 1 (popup): check the agent is Idle, then ask. Nothing is closed here.
  askClose() {
    const p = props();
    const { name, notIdle, subs, lastInSpace } = describe(p?.terminal);
    closeOverlay(p?.overlay);
    if (notIdle) {
      const more = subs > 0 ? " or one of its sub-agents" : "";
      notify({
        title: "Can't close agent",
        body: `${name}${more} is not Idle (${notIdle}). Only an Idle agent can be closed.`,
        level: "warning",
      });
      return;
    }
    openOverlay({
      mod: "agent-menu",
      kind: "dialog",
      width: 420,
      height: lastInSpace ? 190 : 170,
      props: { terminal: p?.terminal, confirm: true },
    });
  }

  cancel() {
    closeOverlay(props()?.overlay);
  }

  // Step 2 (dialog): only here is anything closed. State is re-read, as it may have changed.
  yes() {
    const p = props();
    const { pane, notIdle, space, lastInSpace, hasTerminal } = describe(p?.terminal);
    closeOverlay(p?.overlay);
    if (notIdle) {
      notify({ title: "Can't close agent", body: `The agent is no longer Idle (${notIdle}).`, level: "warning" });
      return;
    }
    if (lastInSpace && space && !hasTerminal) run("tab.new", { space });
    if (pane) run("pane.close", { pane });
    else run("terminal.kill", { terminal: p?.terminal });
  }

  renderConfirm() {
    const t = theme();
    const { name, lastInSpace, spaceName, hasTerminal } = describe(props()?.terminal);
    const detail = lastInSpace
      ? `${name} is the last agent in ${spaceName ?? "this space"}. It will be closed${hasTerminal ? "" : " and a terminal opened in the space"}.`
      : `${name} will be closed.`;
    const button = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    return v_flex()
      .id("agent-close-confirm")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") this.cancel();
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Close agent?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).overflow_y_scrollbar().text_color(t.muted).child(detail))
      .child(
        h_flex().justify_end().gap(8).text_size(12)
          .child(button("no", "Cancel", t.raised, t.foreground, () => this.cancel()))
          .child(button("yes", "Close", t.solid, t.solid_foreground, () => this.yes())),
      );
  }

  item(id, icon, label, onClick, selected) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(24)
      .px(6)
      .gap(7)
      .rounded(4)
      .items_center()
      .text_color(t.foreground)
      .bg(t.popover)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .child(svg(icon).size(11).flex_none().text_color(t.muted))
      .child(div().flex_1().truncate().child(label));
  }

  render(_cx) {
    if (props()?.confirm) return this.renderConfirm();
    const t = theme();
    return v_flex()
      .id("agent-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(3)
      .bg(t.popover)
      .text_size(12)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.askClose();
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
      })
      .gap(2)
      .child(this.item("close-agent", "mods/workspace-chrome/x.svg", "Close", () => this.askClose(), true))
    ;
  }
}
