// Context menu for the my-files panel, opened by right-clicking a row.
// props: { mode: "menu" | "rename" | "delete", path, dir, root, on, local, overlay }
//   path  the row's path relative to root, with "/" separators
//   local true when root is on this Windows desktop (Reveal, Rename and Delete need that)
// Rename and Delete open as small dialogs from this same mod.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, props, closeOverlay, openOverlay, exec, run, focused, agents } from "herdr";

const native = (p) => p.replace(/\//g, "\\");
// PowerShell reads curly single quotes as quotes too, so each is doubled like '.
const ps = (s) => s.replace(/['‘’‚‛]/g, "$&$&");
const BAD_NAME = /[\\/:*?"<>|]/;
const base = (path) => path.split("/").pop();

function absolute(p) {
  return p.local
    ? native(p.root).replace(/\\+$/, "") + "\\" + native(p.path)
    : p.root.replace(/\/+$/, "") + "/" + p.path;
}

// Runs a PowerShell script that reports failure on stderr with exit code 1.
async function powershell(script) {
  const wrapped = "try { " + script + " } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }";
  const r = await exec("powershell", ["-NoProfile", "-Command", wrapped]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed").trim().split("\n")[0]);
}

export default class FilesMenu extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.mode = p.mode ?? "menu";
    this.error = null;
    this.busy = false;
    this.handle = cx.focus_handle();
    if (this.mode === "rename") {
      const name = base(p.path ?? "");
      this.name = name;
      this.input = InputState.new({ value: name });
      const dot = p.dir ? -1 : name.lastIndexOf(".");
      this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : name.length });
      this.input.on("change", (_e, cx) => { this.name = this.input.value(); this.error = null; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.rename(cx));
      this.inputFocused = true;
      this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
      this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
    } else {
      this.handle.focus();
    }
  }

  close() { closeOverlay(props().overlay); }

  fail(e, cx) { this.busy = false; this.error = String(e?.message ?? e).replace(/^Error: /, ""); cx.notify(); }

  // Menu actions -------------------------------------------------------------

  reveal(cx) {
    const p = props(), overlay = p.overlay;
    const target = ps(absolute(p));
    // Explorer needs /select,"<path>" with only the path quoted; a whole-argument-quoted
    // "/select,<path>" silently opens Documents. [char]34 builds the quotes without escaping.
    cx.spawn(async (cx) => {
      try {
        await powershell("Start-Process explorer.exe -ArgumentList ('/select,' + [char]34 + '" + target + "' + [char]34)");
        closeOverlay(overlay);
      } catch (e) { this.fail(e, cx); }
    });
  }

  copy(text, cx) {
    cx.write_to_clipboard(text);
    this.close();
  }

  // Types "@path " into the agent's input: no app command inserts text without Enter, so the
  // text goes through the clipboard and terminal.paste into the agent's pane.
  addToChat(cx) {
    const p = props(), overlay = p.overlay;
    const list = agents(), f = focused();
    const target = list.find((a) => a.focused)
      ?? list.find((a) => a.address === f?.terminal)
      ?? list.find((a) => a.tab === f?.tab)
      ?? list[0];
    if (!target) { this.error = "No agent is running to receive the file"; cx.notify(); return; }
    cx.write_to_clipboard(`@${p.path}${p.dir ? "/" : ""} `);
    run("pane.focus", { terminal: target.address });
    cx.spawn(async (cx) => {
      await cx.sleep(150);
      run("terminal.paste");
      closeOverlay(overlay);
    });
  }

  dialog(mode, height) {
    const p = props();
    closeOverlay(p.overlay);
    openOverlay({ mod: "my-files-menu", kind: "dialog", width: 440, height, props: { ...p, mode, overlay: undefined } });
  }

  // Dialog actions -----------------------------------------------------------

  rename(cx) {
    if (this.busy) return;
    const p = props(), name = (this.name ?? "").trim();
    if (!name || name === base(p.path)) { this.close(); return; }
    if (name === "." || name === ".." || BAD_NAME.test(name)) { this.error = 'A name can\'t contain \\ / : * ? " < > |'; cx.notify(); return; }
    this.busy = true; this.error = null; cx.notify();
    const overlay = p.overlay;
    cx.spawn(async (cx) => {
      try {
        await powershell("Rename-Item -LiteralPath '" + ps(absolute(p)) + "' -NewName '" + ps(name) + "' -ErrorAction Stop");
        closeOverlay(overlay);
      } catch (e) { this.fail(e, cx); }
    });
  }

  remove(cx) {
    if (this.busy) return;
    const p = props(), overlay = p.overlay;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        await powershell("Add-Type -AssemblyName Microsoft.VisualBasic; $p = '" + ps(absolute(p)) + "'; "
          + "if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } "
          + "else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }");
        closeOverlay(overlay);
      } catch (e) { this.fail(e, cx); }
    });
  }

  // Views --------------------------------------------------------------------

  row(id, label, onClick, { enabled = true, danger = false, hint = "" } = {}) {
    const t = theme();
    return h_flex().id(id).h(30).px(10).rounded(7).items_center().flex_none()
      .text_color(!enabled ? t.dim : danger ? t.ansi1 : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.selected)))
      .on_click((_e, cx) => { if (enabled) onClick(cx); })
      .child(div().flex_1().child(label))
      .child(div().text_size(11).text_color(t.dim).child(hint));
  }

  button(id, text, primary, action) {
    const t = theme();
    return h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  }

  // Menu items in order; null is a separator. `keys` are the accelerators (pressed alone, no
  // modifiers) and `hint` is the one shown on the row.
  menuItems(p) {
    const local = Boolean(p.local), has = Boolean(p.path);
    return [
      { id: "reveal", label: "Reveal in File Explorer", hint: "R", keys: ["r"], enabled: local && has, run: (cx) => this.reveal(cx) },
      { id: "chat", label: p.dir ? "Add Folder to Chat" : "Add File to Chat", hint: "A", keys: ["a"], enabled: has, run: (cx) => this.addToChat(cx) },
      null,
      { id: "copy-path", label: "Copy Path", hint: "C", keys: ["c"], enabled: has, run: (cx) => this.copy(absolute(p), cx) },
      { id: "copy-rel", label: "Copy Relative Path", hint: "L", keys: ["l"], enabled: has, run: (cx) => this.copy(local ? native(p.path) : p.path, cx) },
      null,
      { id: "rename", label: "Rename…", hint: "F2", keys: ["f2", "n"], enabled: local && has, run: () => this.dialog("rename", 190) },
      { id: "delete", label: "Delete", hint: "Del", keys: ["delete", "d"], enabled: local && has, danger: true, run: () => this.dialog("delete", 190) },
    ];
  }

  onMenuKey(e, cx) {
    if (e.key === "escape") { this.close(); cx.stop_propagation(); return; }
    const m = e.modifiers;
    if (m.control || m.alt || m.platform || m.shift) return;
    const item = this.menuItems(props() ?? {}).find((i) => i && i.keys.includes(e.key.toLowerCase()));
    if (!item) return;
    cx.stop_propagation();
    if (item.enabled) item.run(cx);
  }

  renderMenu(t, p) {
    return v_flex().id("files-menu").track_focus(this.handle).size_full().min_h(0).bg(t.popover).p(5).text_size(12.8)
      .on_key_down((e, cx) => this.onMenuKey(e, cx))
      .children(this.menuItems(p).map((i, n) => i
        ? this.row(i.id, i.label, i.run, { enabled: i.enabled, danger: i.danger, hint: i.hint })
        : div().id("sep" + n).h(1).mx(4).my(4).bg(t.border)))
      .when(Boolean(this.error), (el) => el.child(div().px(10).pt(4).text_size(11).text_color(t.ansi1).child(this.error)));
  }

  renderRename(t, p) {
    return v_flex().id("files-rename").track_focus(this.handle).w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(p.dir ? "Rename folder" : "Rename file"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child("Name"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().pt(6).h(22).text_size(11.5).text_color(this.error ? t.ansi1 : t.dim).truncate().child(this.error ?? ""))
      .child(h_flex().pt(8).gap(8).justify_end()
        .child(this.button("rn-cancel", "Cancel", false, () => this.close()))
        .child(this.button("rn-save", this.busy ? "Renaming…" : "Rename", true, (_e, cx) => this.rename(cx))));
  }

  renderDelete(t, p) {
    return v_flex().id("files-delete").track_focus(this.handle).w_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.remove(cx);
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(p.dir ? "Delete folder?" : "Delete file?"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(13).font_medium().truncate().child(base(p.path)))
      .child(div().text_size(12).text_color(this.error ? t.ansi1 : t.muted)
        .child(this.error ?? (p.dir ? "The folder and everything in it go to the Recycle Bin." : "It goes to the Recycle Bin.")))
      .child(h_flex().gap(8).justify_end()
        .child(this.button("del-cancel", "Cancel", false, () => this.close()))
        .child(this.button("del-confirm", this.busy ? "Deleting…" : "Delete", true, (_e, cx) => this.remove(cx))));
  }

  render() {
    const t = theme(), p = props() ?? {};
    if (this.mode === "rename") return this.renderRename(t, p);
    if (this.mode === "delete") return this.renderDelete(t, p);
    return this.renderMenu(t, p);
  }
}
