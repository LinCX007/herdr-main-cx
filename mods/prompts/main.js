// Prompts: each group (markdown header) in a markdown file is one prompt. Right-click a prompt to
// insert it (list numbers removed, not submitted) into the focused terminal; + adds to a group.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { theme, readTextFile, writeTextFile, pickFiles, focused, run, notify, checking, window, settings, appHome } from "herdr";
import { parse, addPrompt, plain } from "./parse.js";

// The prompt file differs per computer, so its path lives in a file git does not track.
const PATH_FILE = () => `${appHome()}/prompts.local.txt`;
const PATH_KEY = "prompts.path"; // where older versions kept it
const NO_PATH = "Choose a prompt file with Browse\u2026";
const FOLD_KEY = "prompts.closed";
const FILTER_KEY = "prompts.filter";
const NEW_GROUP = "\u0000new";

// Text cut to about two wrapped lines (estimated from the panel width) with "…".
function clamp2(text, cpl) {
  const cap = Math.max(10, cpl), out = [];
  let left = 2;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const need = Math.max(1, Math.ceil(lines[i].length / cap));
    if (need <= left) { out.push(lines[i]); left -= need; if (left === 0 && i < lines.length - 1) { out[out.length - 1] += "\u2026"; return out.join("\n"); } continue; }
    out.push(lines[i].slice(0, Math.max(0, left * cap - 1)).trimEnd() + "\u2026");
    return out.join("\n");
  }
  return out.join("\n");
}

export default class Prompts extends View {
  init(_props, cx) {
    this.path = localStorage.getItem(PATH_KEY) || "";
    try { this.closed = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || "[]")); } catch { this.closed = new Set(); }
    this.raw = null; this.data = { groups: [] }; this.error = null; this.msg = null;
    this.adding = false; this.target = null;
    this.filter = localStorage.getItem(FILTER_KEY) || null; this.menu = false;
    this.width = 460; this.hoverKey = null;
    this.groupInput = InputState.new({ placeholder: "New group name" });
    this.groupInput.on("change", (_e, cx) => cx.notify());
    this.promptInput = TextareaState.new({ placeholder: "Prompt text", rows: 6 });
    this.promptInput.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    cx.spawn(async (cx) => {
      const saved = (await readTextFile(PATH_FILE()).catch(() => null))?.trim();
      if (saved) this.path = saved;
      this.reload(cx);
    });
    cx.timer.every(4000, (cx) => { if (window()?.visible !== false) this.reload(cx); });
  }

  reload(cx) {
    if (!this.path) { this.error = NO_PATH; cx.notify(); return; }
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
        this.path = r[0];
        try { await writeTextFile(PATH_FILE(), r[0], await readTextFile(PATH_FILE())); }
        catch (e) { notify({ title: "Could not remember the prompt file", body: String(e?.message ?? e), level: "error" }); }
        this.raw = null; this.reload(cx);
      }
      cx.notify();
    });
  }

  setFilter(title, cx) {
    this.filter = title; this.menu = false;
    if (title) localStorage.setItem(FILTER_KEY, title); else localStorage.removeItem(FILTER_KEY);
    cx.notify();
  }

  openAdd(title, cx) {
    this.adding = true;
    this.target = title ?? this.target ?? this.data.groups[0]?.title ?? NEW_GROUP;
    if (title) this.closed.delete(title);
    cx.notify();
    cx.timer.after(150, () => this.promptInput.focus());
  }

  // Pastes into the focused terminal (bracketed paste: not submitted), then restores the clipboard.
  insert(text, cx) {
    if (!focused()?.terminal) { this.say("No focused terminal", cx); return; }
    const prev = cx.read_from_clipboard();
    cx.write_to_clipboard(plain(text));
    cx.spawn(async (cx) => {
      try { await run("terminal.paste", {}); this.say("Inserted", cx); }
      catch (e) { this.say("Insert failed", cx); }
      cx.timer.after(400, (cx) => { if (prev !== undefined) cx.write_to_clipboard(prev); });
    });
  }

  save(cx) {
    const prompt = this.promptInput.value().trim();
    const title = (this.target === NEW_GROUP ? this.groupInput.value() : this.target ?? "").trim();
    if (!title) { this.say("Group name is empty", cx); return; }
    if (!prompt) { this.say("Prompt is empty", cx); return; }
    if (!this.path) { this.say(NO_PATH, cx); return; }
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
    const filter = groups.some((g) => g.title === this.filter) ? this.filter : null;
    const shown = filter ? groups.filter((g) => g.title === filter) : groups;
    const opt = (key, label) => div().id(`f-${key ?? "all"}`).flex_none().h(16).px(10).flex().items_center().text_size(12).cursor_pointer()
      .text_color(filter === key ? t.foreground : t.muted).bg(filter === key ? t.selected : t.popover)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.setFilter(key, cx)).truncate().child(label);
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

    const cpl = Math.floor(((this.width / (settings().zoom || 1)) - 52) / 7.2);
    const row = (g, it, i) => {
      const key = `${g.title}-${i}`, hot = this.hoverKey === key;
      return v_flex().id(`p-${key}`).mx(10).mb(6).p(8).rounded(6)
        .border_1().border_color(t.border).bg(t.surface)
        .hover((s) => s.bg(t.hover))
        .on_hover((h, cx) => { if (h) this.hoverKey = key; else if (this.hoverKey === key) this.hoverKey = null; cx.notify(); })
        .on_mouse_down("right", (_e, cx) => this.insert(it.text, cx))
        .child(div().text_size(12.5).text_color(t.foreground).whitespace_normal().child(hot ? it.text : clamp2(it.text, cpl)));
    };

    const section = (g) => {
      const open = filter || !this.closed.has(g.title);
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

    return v_flex().id("prompts").on_size_change((s, cx) => { if (Math.abs(s.width - this.width) > 1) { this.width = s.width; cx.notify(); } }).size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(40).px(10).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().text_size(14).font_semibold().child("Prompts"))
        .when(this.msg, (el) => el.child(div().text_size(11.5).text_color(t.accent).child(this.msg)))
        .child(h_flex().id("filter").h(26).w(130).px(8).gap(4).items_center().rounded(6).border_1().border_color(t.input).bg(t.raised)
          .text_size(12).cursor_pointer().hover((s) => s.opacity(0.85))
          .on_click((_e, cx) => { this.menu = !this.menu; cx.notify(); })
          .child(div().flex_1().truncate().child(filter ?? "All categories"))
          .child(div().text_size(10).text_color(t.dim).child(this.menu ? "\u25B2" : "\u25BC")))
        .when(this.adding, (el) => el
          .child(btn("add-close", "Cancel", false, (cx) => { this.adding = false; cx.notify(); }))
          .child(btn("add-confirm", "Save", true, (cx) => this.save(cx))))
        .when(!this.adding, (el) => el.child(btn("add-open", "+ Add", true, (cx) => this.openAdd(null, cx)))))
      .child(h_flex().px(10).py(6).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().truncate().text_size(11).text_color(this.error ? t.blocked : t.dim).child(this.error ?? this.path))
        .child(btn("browse", "Browse\u2026", false, (cx) => this.browse(cx))))
      .when(this.menu, (el) => el.child(v_flex().id("filter-menu").max_h(260).overflow_y_scrollbar().py(6).gap(4).border_b_1().border_color(t.border).bg(t.popover)
        .child(opt(null, "All categories")).children(groups.map((g) => opt(g.title, g.title)))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().id("prompts-scroll").pb(10)
        .when(this.adding, (el) => el.child(form))
        .children(shown.map(section))
        .when(!groups.length && !this.error, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child("No headers found. Add a prompt to create a group."))));
  }
}
