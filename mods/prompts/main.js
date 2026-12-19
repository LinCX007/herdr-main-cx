// Prompts: the groups (markdown headers) and prompts in a markdown file. Click a prompt to copy it,
// Send to type it into the focused terminal, + to add one (to a group or a new group).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { theme, readTextFile, writeTextFile, pickFiles, focused, hc, notify, checking, window } from "herdr";
import { parse, addPrompt } from "./parse.js";

const DEFAULT_PATH = "D:\\Obsidian-Vault\\AI Agents & Skills\\Agent-Prompt.md";
const PATH_KEY = "prompts.path";
const FOLD_KEY = "prompts.closed";
const NEW_GROUP = "\u0000new";

export default class Prompts extends View {
  init(_props, cx) {
    this.path = localStorage.getItem(PATH_KEY) || DEFAULT_PATH;
    try { this.closed = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || "[]")); } catch { this.closed = new Set(); }
    this.raw = null; this.data = { groups: [] }; this.error = null; this.msg = null;
    this.adding = false; this.target = null;
    this.groupInput = InputState.new({ placeholder: "New group name" });
    this.groupInput.on("change", (_e, cx) => cx.notify());
    this.promptInput = TextareaState.new({ placeholder: "Prompt text", rows: 6 });
    this.promptInput.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    this.reload(cx);
    cx.timer.every(4000, (cx) => { if (window()?.visible !== false) this.reload(cx); });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(this.path);
        if (text == null) { this.error = `File not found: ${this.path}`; this.raw = null; this.data = { groups: [] }; }
        else if (text !== this.raw) { this.raw = text; this.data = parse(text); this.error = null; }
        else if (this.error) this.error = null;
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  say(text, cx) {
    this.msg = text; cx.notify();
    cx.timer.after(2200, (cx) => { if (this.msg === text) { this.msg = null; cx.notify(); } });
  }

  toggle(title, cx) {
    if (this.closed.has(title)) this.closed.delete(title); else this.closed.add(title);
    localStorage.setItem(FOLD_KEY, JSON.stringify([...this.closed]));
    cx.notify();
  }

  browse(cx) {
    cx.spawn(async (cx) => {
      const r = await pickFiles({ prompt: "Select the prompt markdown file" });
      if (r?.[0]) {
        this.path = r[0]; localStorage.setItem(PATH_KEY, r[0]);
        this.raw = null; this.reload(cx);
      }
      cx.notify();
    });
  }

  openAdd(title, cx) {
    this.adding = true;
    this.target = title ?? this.target ?? this.data.groups[0]?.title ?? NEW_GROUP;
    if (title) this.closed.delete(title);
    cx.notify();
    cx.timer.after(150, () => this.promptInput.focus());
  }

  send(text, cx) {
    const t = focused()?.terminal;
    if (!t) { this.say("No focused terminal", cx); return; }
    cx.spawn(async (cx) => {
      try { await hc(["send", t, text]); this.say("Sent", cx); } catch (e) { this.say("Send failed", cx); }
    });
  }

  save(cx) {
    const prompt = this.promptInput.value().trim();
    const title = (this.target === NEW_GROUP ? this.groupInput.value() : this.target ?? "").trim();
    if (!title) { this.say("Group name is empty", cx); return; }
    if (!prompt) { this.say("Prompt is empty", cx); return; }
    cx.spawn(async (cx) => {
      try {
        const current = await readTextFile(this.path);
        if (current == null && !(await this.confirmNew())) return;
        const base = current ?? "";
        const next = addPrompt(base, title, prompt);
        await writeTextFile(this.path, next, current);
        this.raw = next; this.data = parse(next); this.error = null;
        this.promptInput.set_value(""); this.groupInput.set_value("");
        this.adding = false; this.target = title;
        this.say("Saved", cx);
      } catch (e) {
        notify({ title: "Could not save prompt", body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  async confirmNew() { return true; } // a missing file is created on first save

  render(cx) {
    const t = theme();
    const btn = (id, label, primary, fn) => h_flex().id(id).h(26).px(10).items_center().rounded(6)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12).cursor_pointer()
      .hover((s) => s.opacity(0.85)).on_click((_e, cx) => fn(cx)).child(label);
    const groups = this.data.groups;
    const chip = (key, label) => {
      const on = this.target === key;
      return div().id(`chip-${key}`).px(8).h(22).flex().items_center().rounded(11).text_size(11.5).cursor_pointer()
        .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised)
        .text_color(on ? t.foreground : t.muted)
        .on_click((_e, cx) => { this.target = key; cx.notify(); if (key === NEW_GROUP) this.groupInput.focus(); else this.promptInput.focus(); })
        .child(label);
    };

    const form = v_flex().gap(8).p(10).m(10).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(div().text_size(11).text_color(t.dim).child("GROUP"))
      .child(h_flex().gap(6).flex_wrap().children([...groups.map((g) => chip(g.title, g.title)), chip(NEW_GROUP, "+ New group")]))
      .when(this.target === NEW_GROUP, (el) => el.child(Input.new(this.groupInput).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("PROMPT"))
      .child(Textarea.new(this.promptInput).px(8).py(6).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(h_flex().gap(8).justify_end()
        .child(btn("add-cancel", "Cancel", false, (cx) => { this.adding = false; cx.notify(); }))
        .child(btn("add-save", "Save", true, (cx) => this.save(cx))));

    const row = (g, it, i) => v_flex().id(`p-${g.title}-${i}`).mx(10).mb(6).p(8).rounded(6)
      .border_1().border_color(t.border).bg(t.surface).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.write_to_clipboard(it.text); this.say("Copied", cx); })
      .child(div().text_size(12.5).text_color(t.foreground).whitespace_normal().child(it.text))
      .child(h_flex().pt(6).gap(6).justify_end()
        .child(btn(`cp-${g.title}-${i}`, "Copy", false, (cx) => { cx.write_to_clipboard(it.text); this.say("Copied", cx); }))
        .child(btn(`sd-${g.title}-${i}`, "Send \u21B5", false, (cx) => this.send(it.text, cx))));

    const section = (g) => {
      const open = !this.closed.has(g.title);
      return v_flex().child(
        h_flex().id(`g-${g.title}`).h(30).px(10).gap(6).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggle(g.title, cx))
          .child(div().w(12).text_size(10).text_color(t.dim).child(open ? "\u25BC" : "\u25B6"))
          .child(div().flex_1().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(g.title))
          .child(div().text_size(11).text_color(t.dim).child(String(g.items.length)))
          .child(div().id(`ga-${g.title}`).w(22).h(22).flex().items_center().justify_center().rounded(5).text_size(14).text_color(t.muted)
            .hover((s) => s.bg(t.raised)).on_click((e, cx) => { cx.stop_propagation(); this.openAdd(g.title, cx); }).child("+")))
        .when(open, (el) => el.child(v_flex().pb(4).children(g.items.length
          ? g.items.map((it, i) => row(g, it, i))
          : [div().px(28).pb(6).text_size(11.5).text_color(t.dim).child("No prompts")])));
    };

    return v_flex().id("prompts").size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(40).px(10).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().text_size(14).font_semibold().child("Prompts"))
        .when(this.msg, (el) => el.child(div().text_size(11.5).text_color(t.accent).child(this.msg)))
        .child(btn("add-open", "+ Add", true, (cx) => this.openAdd(null, cx))))
      .child(h_flex().px(10).py(6).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().truncate().text_size(11).text_color(this.error ? t.blocked : t.dim).child(this.error ?? this.path))
        .child(btn("browse", "Browse\u2026", false, (cx) => this.browse(cx))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().id("prompts-scroll").pb(10)
        .when(this.adding, (el) => el.child(form))
        .children(groups.map(section))
        .when(!groups.length && !this.error, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child("No headers found. Add a prompt to create a group."))));
  }
}
