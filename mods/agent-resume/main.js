// After a reboot every terminal is a plain shell again. This lists the shells that had a Claude Code
// session (recorded by record-session.mjs) and types `claude --resume <id>` into the ones you pick.
// Nothing is sent until you click: a resumed session costs tokens only once you write to it.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { terminals, spaces, hc, appHome, readTextFile, theme, closeOverlay, props, notify } from "herdr";
import { candidates } from "./lib.mjs";

const FILE = "/data/agent-resume/claude-sessions.json";
const base = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";

export default class AgentResume extends View {
  init(_props, cx) {
    this.map = null;
    this.done = {};
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(appHome().replace(/[\\/]+$/, "") + FILE);
        this.map = text ? JSON.parse(text) : {};
      } catch { this.map = {}; }
      cx.notify();
    });
  }

  async send(item, cx) {
    this.done[item.terminal] = "sending";
    cx.notify();
    try {
      const r = await hc(["send", item.terminal, item.command]);
      this.done[item.terminal] = r.code === 0 ? "sent" : "failed";
    } catch { this.done[item.terminal] = "failed"; }
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const items = this.map ? candidates(terminals(), this.map) : [];
    const spaceOf = (address) => {
      const term = terminals().find((x) => x.address === address);
      const id = term?.labels?.["herdr.space"];
      return spaces().find((s) => s.id === id)?.name ?? "";
    };
    const button = (id, label, onClick, strong) =>
      div().id(id).px(10).py(4).rounded(6).text_size(12)
        .bg(strong ? t.solid : t.raised).text_color(strong ? t.solid_foreground : t.foreground)
        .hover((s) => s.bg(strong ? t.solid : t.hover)).on_click((_e, cx) => onClick(cx)).child(label);

    const pending = items.filter((i) => !this.done[i.terminal]);
    return v_flex().id("root").w_full().p(14).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(14).font_semibold().child("Resume Claude sessions"))
        .child(pending.length > 1 ? button("all", `Resume all (${pending.length})`, async (cx) => { for (const i of pending) await this.send(i, cx); }, true) : div()))
      .child(this.map === null ? div().text_size(12).text_color(t.muted).child("Loading…")
        : items.length === 0 ? div().text_size(12).text_color(t.muted).child("No shell here has a recorded Claude session.")
        : v_flex().gap(6).children(items.map((i) => {
          const state = this.done[i.terminal];
          return h_flex().id(`row-${i.terminal}`).items_center().gap(10).p(8).rounded(6).bg(t.surface)
            .child(v_flex().flex_1().gap(2)
              .child(div().text_size(13).truncate().child([...new Set([spaceOf(i.terminal) || i.terminal, base(i.rec.cwd)])].join(" · ")))
              .child(div().text_size(11).text_color(t.dim).truncate().child(`${i.terminal} · session ${i.rec.session_id.slice(0, 8)} · ${new Date(i.rec.updated).toLocaleString()}`)))
            .child(state ? div().text_size(12).text_color(state === "failed" ? t.blocked : t.muted).child(state)
              : button(`go-${i.terminal}`, "Resume", (cx) => this.send(i, cx)));
        })))
      .child(div().text_size(11).text_color(t.dim).child("Sends `claude --resume <id>` to the shell. Tokens are used only once you message the agent."));
  }
}
