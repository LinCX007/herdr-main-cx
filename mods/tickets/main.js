// Tickets: the focused folder's work items, in the Issues tab. All reading and writing is
// store.mjs (run with Node), which agents can call too; this file only draws its answer.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, panes, agents, focused, layout, theme, exec, appHome, run, shared, setShared, props, openOverlay, closeOverlay, notify, checking, window } from "herdr";
import { Viewer } from "./viewer.js";
import { GithubIssues, sortMenu, copyPopup } from "./github.js";

const GROUPS = [
  ["review", "🔍", "In review"], ["working", "🔨", "In progress"], ["you", "🙋", "Needs you"],
  ["blocked", "⛔", "Blocked"], ["ready", "📥", "Ready"], ["spec", "📐", "Specs"], ["done", "✅", "Done"],
];
const STATUSES = [
  ["needs-triage", "Needs triage"], ["needs-info", "Needs info"], ["ready-for-agent", "Ready for agent"],
  ["ready-for-human", "Ready for human"], ["claimed", "In progress"], ["resolved", "Done"], ["wontfix", "Won't fix"],
];
// Spec groups, by the status in spec.md; anything else falls under "No status".
const SPEC_ICONS = { "needs-triage": "🔍", "needs-info": "❓", "ready-for-agent": "🤖", "ready-for-human": "🙋", claimed: "🔨", resolved: "✅", wontfix: "🚫" };
const SPEC_GROUPS = [...STATUSES.map(([status, label]) => [status, SPEC_ICONS[status], status === "resolved" ? "Resolved" : label]), ["", "❔", "No status"]];
const VIEWS = ["specs", "tickets", "issues"];
const EVERY = { local: 5000, github: 60000 };
const MENU = { width: 190, height: 262 };
// Set by the menu (another copy of this mod) so the panel reads again at once.
const CHANGED = "tickets.changed";

function activeSpace() {
  const space = spaces().find((s) => s.active);
  if (!space) return null;
  const tab = space.tabs?.find((t) => t.active)?.id;
  const here = panes().filter((p) => p.tab === tab && p.cwd);
  const pane = here.find((p) => p.focused) ?? here[0];
  return { folder: pane?.cwd ?? space.folder, machine: space.machine };
}

function shown(node) {
  if (!node || node.hidden) return false;
  if (node.content?.mod === "tickets") return true;
  const children = node.children ?? [];
  if (node.type !== "stack") return children.some(shown);
  return shown(children.find((c) => c.id === node.active) ?? children[0]);
}

async function store(command, folder, args = []) {
  const result = await exec("node", [`${appHome()}/mods/tickets/store.mjs`, command, "--dir", folder, ...args], { timeout: 90000 });
  let answer;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    throw new Error(result.stderr.trim() || "store.mjs gave no answer.");
  }
  if (answer.error && !answer.items) throw new Error(answer.error);
  return answer;
}

const icon = (name, size = 14) => svg(`mods/tickets/icons/${name}.svg`).size(size).flex_none();

export default class Tickets extends View {
  init(_props, cx) {
    // The same mod draws its overlays: the right-click menu, and the issue dialog and the
    // sort and copy popups of the GitHub Issues view.
    const { issue, overlay, sortMenu: sorting, copyMenu: copying } = props() ?? {};
    if (issue) { this.viewer = new Viewer(issue, overlay, cx); return; }
    if (sorting) { this.sorting = overlay; return; }
    if (copying) { this.copying = { ...copying, overlay }; return; }
    this.menu = props()?.menu;
    if (this.menu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.closed = new Set(["done"]);
    this.token = 0;
    // Specs: each feature's spec.md. Tickets: local files and status groups. Issues: the repo's GitHub issues browser.
    const saved = localStorage.getItem("view");
    this.view = VIEWS.includes(saved) ? saved : "tickets";
    this.gh = new GithubIssues(cx, () => this.view === "issues" && window()?.visible !== false && shown(layout()));
    this.input = InputState.new({ placeholder: "New ticket, press Enter to add" });
    this.input.on("submit", (_e, cx) => this.add(cx));
    if (checking()) return;
    cx.timer.every(1000, (cx) => this.poll(cx));
    this.poll(cx);
  }

  setView(view, cx) {
    if (view === this.view) return;
    this.view = view;
    localStorage.setItem("view", view);
    if (view === "issues") this.gh.activate(cx);
    else this.refresh(cx);
    cx.notify();
  }

  poll(cx) {
    if (window()?.visible === false || !shown(layout())) return;
    if (this.view === "issues") return;
    const space = activeSpace();
    if (!space) return;
    const moved = space.folder !== this.folder || space.machine !== this.machine;
    const due = Date.now() - (this.readAt ?? 0) > (EVERY[this.data?.mode] ?? EVERY.local);
    const changed = shared(CHANGED) !== this.changed;
    this.changed = shared(CHANGED);
    if (moved) {
      Object.assign(this, { folder: space.folder, machine: space.machine, data: null, error: null, confirming: null });
      this.refresh(cx);
    } else if ((due && !this.loading) || changed) this.refresh(cx);
  }

  refresh(cx) {
    const { folder, machine } = this;
    const token = ++this.token;
    this.readAt = Date.now();
    if (!folder || machine) {
      this.loading = false;
      cx.notify();
      return;
    }
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        let data = await store("list", folder);
        // Back online with tickets still queued: send them, then read again.
        if (data.mode === "github" && data.online && data.items.some((i) => i.pending)) {
          const sent = await store("sync", folder);
          data = await store("list", folder);
          if (sent.error) data.error = sent.error;
        }
        if (token !== this.token) return;
        this.data = data;
        this.error = data.error ?? null;
      } catch (e) {
        if (token !== this.token) return;
        this.error = e.message;
      }
      this.loading = false;
      cx.notify();
    });
  }

  write(cx, command, args, done) {
    const folder = this.folder;
    if (this.writing || !folder || this.machine) return;
    this.writing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let error = null;
      try {
        const answer = await store(command, folder, args);
        error = answer.error ?? null;
        done?.();
      } catch (e) {
        error = e.message;
      }
      this.writing = false;
      this.refresh(cx);
      if (error) this.failed = error;
      cx.notify();
    });
  }

  add(cx) {
    const title = this.input.value().trim();
    if (!title) return;
    this.failed = null;
    this.write(cx, "add", ["--title", title], () => this.input.set_value(""));
  }

  open(item, cx) {
    if (item.url) return cx.open_url(item.url);
    const at = focused();
    const here = panes().filter((p) => p.tab === at?.tab);
    const editor = here.find((p) => p.mod === "file-editor");
    const beside = here.find((p) => p.pane === at?.pane) ?? here[0];
    if (!editor && !beside) return;
    setShared("file-editor.open", { tab: at.tab, path: item.path, on: null, at: Date.now() });
    if (editor) run("pane.focus", { pane: editor.pane });
    else run("pane.split", { pane: beside.pane, direction: "right", mod: "file-editor", props: { tab: at.tab } });
  }

  openMenu(item, at) {
    openOverlay({ mod: "tickets", kind: "popup", at, ...MENU, props: { menu: { item, folder: this.folder } } });
  }

  // "/implement " and the ticket go into the agent's input, not submitted. Two pastes, so the
  // command stays readable when the agent folds a long paste; no app command types text.
  addToChat(cx) {
    const { overlay, menu: { item } } = props();
    const here = agents();
    const at = focused();
    const space = spaces().find((s) => s.active)?.id;
    const target = here.find((a) => a.address === at?.terminal)
      ?? here.find((a) => a.tab === at?.tab)
      ?? here.find((a) => a.space === space);
    if (!target || target.status === "blocked") {
      closeOverlay(overlay);
      notify({ title: "Can't add to chat", body: target ? "The agent is waiting for an answer." : "No agent is running in this space.", level: "warning" });
      return;
    }
    const content = item.url
      ? `${item.id}: ${item.title}\n\n${item.body ?? ""}\n\n${item.url}`
      : `${item.body ?? item.title}\n\nTicket file: ${item.file}`;
    run("pane.focus", { terminal: target.address });
    cx.spawn(async (cx) => {
      await cx.sleep(150);
      cx.write_to_clipboard("/implement ");
      run("terminal.paste");
      await cx.sleep(250);
      cx.write_to_clipboard(content.trim());
      run("terminal.paste");
      await cx.sleep(100);
      closeOverlay(overlay);
    });
  }

  setStatus(status, cx) {
    const { overlay, menu: { item, folder } } = props();
    if (this.busy) return;
    if (status === item.status) return closeOverlay(overlay);
    this.busy = true;
    cx.notify();
    const which = item.url ? ["--issue", String(item.number)] : ["--file", item.file];
    cx.spawn(async (cx) => {
      try {
        await store("status", folder, [...which, "--status", status]);
        setShared(CHANGED, Date.now());
      } catch (e) {
        notify({ title: "Status not changed", body: e.message, level: "error" });
      }
      closeOverlay(overlay);
    });
  }

  menuRow(id, label, onClick, mark = "") {
    const t = theme();
    return h_flex()
      .id(id)
      .flex_none()
      .h(26)
      .px(8)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.selected))
      .on_click(onClick)
      .child(div().flex_none().w(12).child(mark))
      .child(div().flex_1().truncate().child(label));
  }

  renderMenu() {
    const t = theme();
    const { item } = this.menu;
    return v_flex()
      .id("tickets-menu")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        closeOverlay(props().overlay);
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(12.5)
      .child(this.menuRow("menu-chat", "Add to Chat", (_e, cx) => this.addToChat(cx)))
      .child(div().flex_none().h(1).mx(4).my(4).bg(t.border))
      .child(div().flex_none().px(8).py(3).text_size(11).text_color(t.dim).child(this.busy ? "Changing status…" : "Change Status to:"))
      .children(STATUSES.map(([status, label]) =>
        this.menuRow(`menu-${status}`, label, (_e, cx) => this.setStatus(status, cx), item.status === status ? "✓" : "")));
  }

  row(item) {
    const t = theme();
    const key = item.url ?? item.file;
    const confirming = this.confirming === key;
    return h_flex()
      .id(`ticket-${key}`)
      .flex_none()
      .h(28)
      .pl(26)
      .pr(8)
      .gap(6)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.open(item, cx))
      .on_mouse_down("right", (e, cx) => {
        cx.stop_propagation();
        this.openMenu(item, e.position);
      })
      .child(div().flex_none().text_color(t.muted).child(item.id))
      .child(div().flex_1().min_w(0).truncate().child(item.title))
      .when(item.pending, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi3).child("Pending")))
      .when(item.uploadable && item.group !== "done", (el) =>
        el.child(div()
          .id(`upload-${key}`)
          .flex_none()
          .px(6)
          .rounded(4)
          .border_1()
          .border_color(t.border)
          .text_size(11)
          .text_color(confirming ? t.ansi1 : t.muted)
          .tooltip("Create an issue on GitHub")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (!confirming) this.confirming = key;
            else {
              this.confirming = null;
              this.failed = null;
              this.write(cx, "publish", ["--file", item.file]);
            }
            cx.notify();
          })
          .child(confirming ? "Confirm" : "Upload")));
  }

  group(list, [id, emoji, label]) {
    const items = this.data.items.filter((i) => i.group === id);
    if (!items.length) return;
    const t = theme();
    const closed = this.closed.has(id);
    list.child(h_flex()
      .id(`group-${id}`)
      .flex_none()
      .h(34)
      .px(8)
      .gap(6)
      .items_center()
      .text_size(14)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => {
        if (closed) this.closed.delete(id);
        else this.closed.add(id);
        cx.notify();
      })
      .child(icon(closed ? "chevron-right" : "chevron-down", 12))
      .child(div().flex_none().child(emoji))
      .child(div().font_semibold().child(label))
      .child(div().child(String(items.length))));
    if (!closed) list.children(items.map((item) => this.row(item)));
  }

  specList(list) {
    const t = theme();
    const known = SPEC_GROUPS.map(([status]) => status);
    for (const [status, emoji, label] of SPEC_GROUPS) {
      const specs = this.data.specs.filter((s) => (known.includes(s.status) ? s.status : "") === status);
      if (!specs.length) continue;
      const id = `spec-${status || "none"}`;
      const closed = this.closed.has(id);
      list.child(h_flex()
        .id(`group-${id}`)
        .flex_none()
        .h(34)
        .px(8)
        .gap(6)
        .items_center()
        .text_size(14)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          if (closed) this.closed.delete(id);
          else this.closed.add(id);
          cx.notify();
        })
        .child(icon(closed ? "chevron-right" : "chevron-down", 12))
        .child(div().flex_none().child(emoji))
        .child(div().font_semibold().child(label))
        .child(div().child(String(specs.length))));
      if (closed) continue;
      list.children(specs.map((spec) => h_flex()
        .id(`spec-${spec.file}`)
        .flex_none()
        .h(28)
        .pl(26)
        .pr(8)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(spec.file)
        .on_click((_e, cx) => this.open(spec, cx))
        .child(div().flex_1().min_w(0).truncate().child(spec.title))));
    }
    if (!this.data.specs.length) list.child(this.message("No specs yet."));
  }

  message(text, error = false) {
    const t = theme();
    return div().flex_none().p(8).text_size(12).whitespace_normal().text_color(error ? t.ansi1 : t.dim).child(text);
  }

  segment(id, label, on, t, onClick) {
    return div().id(id).h(24).px(9).flex().items_center().rounded(6).text_size(12).cursor_pointer()
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).when(on, (e) => e.font_semibold())
      .hover((s) => s.bg(on ? t.selected : t.hover)).on_click(onClick).child(label);
  }

  render(cx) {
    if (this.viewer) return this.viewer.render(cx);
    const t0 = theme();
    if (this.sorting) return sortMenu(t0, this.sorting);
    if (this.copying) return copyPopup(t0, this.copying);
    if (this.menu) return this.renderMenu();
    const t = t0;
    const issues = this.view === "issues";
    const specs = this.view === "specs";
    const name = this.data?.repo ?? (this.data?.root ?? this.folder ?? "").split(/[\\/]/).pop();
    const root = v_flex()
      .id("tickets-root")
      .size_full()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .child(h_flex()
        .h(42)
        .flex_none()
        .px(14)
        .gap(8)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().child((issues ? this.gh.repo : name) || "Inbox"))
        .child(h_flex().flex_none().p(2).gap(2).rounded(8).border_1().border_color(t.border)
          .child(this.segment("view-specs", "Specs", specs, t, (_e, cx) => this.setView("specs", cx)))
          .child(this.segment("view-tickets", "Tickets", !issues && !specs, t, (_e, cx) => this.setView("tickets", cx)))
          .child(this.segment("view-issues", "GitHub", issues, t, (_e, cx) => this.setView("issues", cx))))
        .child(div()
          .id("tickets-refresh")
          .flex_none()
          .cursor_pointer()
          .text_color(t.dim)
          .accessibility_label("Refresh")
          .tooltip("Refresh")
          .on_click((_e, cx) => {
            if (issues) { this.gh.refresh(cx); cx.notify(); return; }
            this.failed = null;
            this.refresh(cx);
          })
          .child((issues ? this.gh.syncing : this.loading || this.writing) ? icon("refresh", 15).spin(900) : icon("refresh", 15))));
    if (issues) return root.child(this.gh.render(cx));
    if (this.machine) return root.child(this.message("Folders on remote machines are not supported yet."));
    if (!specs) root.child(h_flex()
      .flex_none()
      .p(8)
      .child(Input.new(this.input)
        .id("tickets-new")
        .flex_1()
        .min_w(0)
        .h(32)
        .px(10)
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.input)
        .text_size(12)
        .text_color(t.foreground)));
    if (this.failed) root.child(this.message(this.failed, true));
    if (this.data?.online === false) root.child(this.message(`Offline, showing cached data: ${this.error}`, true));
    else if (this.error) root.child(this.message(this.error, true));
    const list = v_flex().id("tickets-list").flex_1().min_h(0).overflow_y_scrollbar().p(6);
    if (this.data && specs) this.specList(list);
    else if (this.data) {
      for (const group of GROUPS) this.group(list, group);
      if (!this.data.items.length) list.child(this.message("No tickets yet."));
    }
    return root.child(list);
  }
}
