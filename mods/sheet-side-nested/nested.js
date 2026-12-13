// Agents under the space they run in: the most recently active few, foldable per space.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, run, setAgentOrder, layoutOptions } from "herdr";
import { clean, labelsFor, appIcon, mark, agentMenu } from "./agents.js";
import { focusAgent } from "./carry.js";

const DEFAULT_LIMIT = 3;
const STORE = "spaces.agentsFolded.v2";

// The `limit` most recently changed, plus any that must not disappear: needs you, focused, pinned.
// Rows keep tab/pane order: focusing bumps `seq`, and must not move a row.
export function pick(list, limit) {
  const recent = new Set([...list].sort((a, b) => b.seq - a.seq).slice(0, limit));
  return list.filter(a => recent.has(a) || a.status === "blocked" || a.focused || a.pinned);
}

export class NestedAgents {
  constructor(persist) {
    this.persist = persist;
    this.bySpace = new Map();
    this.titles = new Map();
    try { this.folded = new Set(JSON.parse(localStorage.getItem(STORE) ?? "[]")); }
    catch { this.folded = new Set(); }
  }

  // Once per render, before any row.
  refresh() {
    const list = agents();
    this.titles = labelsFor(list);
    this.bySpace = new Map();
    for (const a of list) {
      if (!this.bySpace.has(a.space)) this.bySpace.set(a.space, []);
      this.bySpace.get(a.space).push(a);
    }
    const limit = Number(layoutOptions().recent_agents) || DEFAULT_LIMIT;
    for (const [space, members] of this.bySpace) this.bySpace.set(space, pick(members, limit));
    // Keyboard agent navigation follows what is on screen.
    setAgentOrder(spaces().flatMap(s => this.bySpace.get(s.id) ?? []).map(a => a.address));
  }

  // The chevron on a space's row; folded, it still says when an agent there needs you.
  toggle(t, space) {
    const members = this.bySpace.get(space);
    if (!members) return div().flex_none();
    const folded = this.folded.has(space);
    return h_flex().id(`space-agents-fold-${space}`).h(18).px(3).gap(3).flex_none().items_center().rounded(4)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(folded ? "Show agents" : "Hide agents")
      // The row selects and drags on press and release; neither may see this click.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        folded ? this.folded.delete(space) : this.folded.add(space);
        if (this.persist) localStorage.setItem(STORE, JSON.stringify([...this.folded]));
        cx.notify();
      })
      .when(folded && members.some(a => a.status === "blocked"), el => el.child(mark(t, "blocked")))
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11));
  }

  // One child per space, so the list's scroll-to-active index stays right.
  block(t, space, spaceRow) {
    const members = this.folded.has(space) ? [] : this.bySpace.get(space) ?? [];
    return v_flex().flex_none().child(spaceRow)
      .children(members.map((a, i) => this.agentRow(t, a, i === members.length - 1)));
  }

  agentRow(t, a, last) {
    const { label, detail } = this.titles.get(a.address);
    // The session's own name (the terminal title) first; the tab's name only when it says nothing.
    const live = clean(a.title);
    const telling = live && live.toLowerCase() !== a.program?.name?.toLowerCase() && !/^([~/]|[A-Za-z]:\\)|\.exe$/i.test(live);
    const title = telling ? live : detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label);
    const pic = appIcon(a.program, 14, t);
    return h_flex().id(`space-agent-${a.address}`).h(26).pl(16).pr(8).gap(7).rounded(7).flex_none().items_center()
      .when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(title)
      .on_mouse_down("right", agentMenu(a.address))
      .on_click(() => focusAgent({ pane: a.pane }))
      // Tree line: down to this row, and on to the next one unless it is the last.
      .child(div().relative().self_stretch().w(9).flex_none()
        .child(div().absolute().left(0).top(0).w(9).h(13).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input))
        .when(!last, el => el.child(div().absolute().left(0).top(7).bottom(0).w(1.5).bg(t.input))))
      .when(Boolean(pic), el => el.child(pic))
      .child(div().flex_1().min_w(0).truncate().text_color(a.focused ? t.foreground : t.muted).child(title))
      .child(mark(t, a.status));
  }
}
