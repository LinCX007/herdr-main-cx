// A lazy file browser for the focused pane's folder, with bounded read-only previews.
// Right-clicking a row opens a context menu (the my-files-menu mod): Reveal in File Explorer,
// Add File to Chat, Copy Path, Copy Relative Path, Rename, Delete.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle } from "gpui-base";
import { fileIcon, folderIcon } from "./icons.js";
import { spaces, panes, focused, hc, exec, readTextFile, watchFolder, theme, settings, window, props, openOverlay, checking, run, setShared } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; mtime=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeSeconds(); dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; m=$(stat -c %Y "$p" 2>/dev/null || stat -f %m "$p" 2>/dev/null); printf "%s\\0%s\\0%s\\0" "$kind" "$name" "$m"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 2 < fields.length; i += 3) out.push({ name: fields[i + 1], dir: fields[i] === "d", mtime: Number(fields[i + 2]) || 0 });
  return out;
}


// ---- Filter (ported from better-files): every file under the folder, matched by name or path.
const MAX_MATCHES = 200, MAX_INDEXED = 40000, INDEX_BYTES = 4000000, REINDEX_MS = 30000;
const SKIPPED = [".git", "node_modules", ".venv", "__pycache__", "target", "dist", ".next"];
const INDEX_PS = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
$root=$args[0]; $maxDepth=[int]$args[1]; $maxBytes=[int]$args[2]
$skip=@('.git','node_modules','.venv','__pycache__','target','dist','.next')
$stack=New-Object 'System.Collections.Generic.Stack[object]'
$stack.Push(@($root,'',0)); $size=0
while ($stack.Count -gt 0) {
  $item=$stack.Pop(); $dir=$item[0]; $prefix=$item[1]; $level=[int]$item[2]
  try { $children=@(Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop) }
  catch { if ($level -eq 0) { throw }; continue }
  foreach ($entry in $children) {
    $rel=if ($prefix) { $prefix+'/'+$entry.Name } else { $entry.Name }
    if ($entry.PSIsContainer) {
      if ($level+1 -lt $maxDepth -and $entry.Name -notin $skip -and -not ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $stack.Push(@($entry.FullName,$rel,($level+1))) }
    } else {
      $length=[Text.Encoding]::UTF8.GetByteCount($rel)+1
      if ($size+$length -gt $maxBytes) { [Console]::Out.Write('!'); exit 0 }
      [Console]::Out.Write($rel+[char]0); $size += $length
    }
  }
}`;
const psQuote = s => "'" + String(s).replace(/['‘’‚‛]/g, "$&$&") + "'";

async function everyFile(root, on) {
  const git = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, on }).catch(() => null);
  if (git?.code === 0 && git.stdout) {
    const gone = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=off", "ls-files", "-z", "--deleted"], { cwd: root, on }).catch(() => null);
    if (gone?.code !== 0 || !gone.stdout) return git.stdout;
    const deleted = new Set(gone.stdout.split("\0"));
    return git.stdout.split("\0").filter(p => !deleted.has(p)).join("\0");
  }
  const windowsIndex = async () => exec("powershell.exe", ["-NoProfile", "-NoLogo", "-Command", `& { ${INDEX_PS} } ${[root, 12, INDEX_BYTES].map(psQuote).join(" ")}`], { cwd: root, on });
  let found;
  if (!on && window()?.platform === "windows" && !settings()?.wsl) found = await windowsIndex();
  else {
    const prune = SKIPPED.map(n => `-name '${n}'`).join(" -o ");
    const script = `find . -mindepth 1 -maxdepth "$1" \\( ${prune} \\) -prune -o ! -type d -print0 | head -c "$2"`;
    try { found = await exec("sh", ["-c", script, "index", "12", String(INDEX_BYTES)], { cwd: root, on }); }
    catch (e) {
      if (!on || !String(e).includes("cannot start sh: program not found")) throw e;
      found = await windowsIndex();
    }
  }
  if (found.code !== 0) throw new Error(found.stderr || "Cannot list this folder.");
  return found.stdout;
}

function indexOf(stdout) {
  const text = String(stdout ?? ""), pieces = text.split("\0"), whole = text.endsWith("\0") || !text;
  if (!whole) pieces.pop();
  const files = new Set();
  let capped = !whole;
  for (const piece of pieces) {
    const path = piece.replace(/^\.\//, "");
    if (!path || path === ".") continue;
    if (files.size >= MAX_INDEXED) { capped = true; break; }
    files.add(path);
  }
  return { files: [...files], capped };
}

// Name (or path, for a query with "/") contains the query; prefix matches first, then shorter paths.
function findMatches(index, query) {
  const wanted = String(query ?? "").trim().toLowerCase();
  if (!wanted || !index) return { hits: [], more: false };
  const byPath = wanted.includes("/"), hits = [];
  for (const path of index.files) {
    const at = (byPath ? path : path.slice(path.lastIndexOf("/") + 1)).toLowerCase().indexOf(wanted);
    if (at !== -1) hits.push({ path, early: at === 0 });
  }
  hits.sort((a, b) => Number(b.early) - Number(a.early) || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  return { hits: hits.slice(0, MAX_MATCHES).map(h => h.path), more: hits.length > MAX_MATCHES };
}

const pad = n => String(n).padStart(2, "0");
function stamp(sec) {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.filter = InputState.new({ placeholder: "Filter files" });
    this.matchScroll = ScrollHandle.new();
    this.filter.on("change", (_e, cx) => { this.cursor = 0; this.ensureIndex(cx); cx.notify(); });
    this.filter.on("submit", (_e, cx) => {
      const first = this.matches().hits[this.cursor ?? 0];
      if (first) this.openMatch(first, cx);
    });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    cx.timer.every(1000, () => this.syncGitTerminal());
  }

  // Keep the layout's "git" terminal in the folder being shown (local folders only).
  syncGitTerminal() {
    if (checking()) return;
    // Take the folder from the shown space, not location(): with the git terminal itself
    // focused, location() returns that terminal's own (stale) cwd and the sync never moves.
    const space = spaces().find(s => s.active);
    if (!space || space.machine) return;
    const f = focused(), tab = space.tabs.find(t => t.active);
    const pane = (f?.pane && panes().find(p => p.pane === f.pane && p.cwd))
      || panes().find(p => p.tab === tab?.id && p.terminal && p.cwd);
    const cwd = pane?.cwd || space.folder;
    if (!cwd) return;
    const key = `${space.id}|${cwd}`;
    if (key === this.gitKey) return;
    this.gitKey = key;
    hc(["send", "git", `Clear-Host; Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`]).catch(() => { this.gitKey = null; });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.index = null; this.matched = null; this.show(null); this.error = null; this.limited = false; this.selected = null;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  // Reveal, Rename and Delete act on this desktop's file system: not on remote machines or WSL paths.
  openMenu(path, dir) {
    if (!this.root) return;
    const local = !this.on && window()?.platform === "windows" && !settings()?.wsl;
    openOverlay({ mod: "my-files-menu", kind: "popup", width: 236, height: 224,
      props: { mode: "menu", path, dir, root: this.root, on: this.on, local } });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Shows a file in the tab's editor: a pane of the `file-editor` mod, split in beside the focused
  // pane when the tab has none yet (the same request file-explorer makes).
  openInEditor(path) {
    const tab = focused()?.tab;
    if (!this.root || !tab) return;
    const selected = focused()?.pane, here = panes().filter(p => p.tab === tab);
    const existing = here.find(p => p.mod === "file-editor"), beside = here.find(p => p.pane === selected) ?? here[0];
    if (!beside) return;
    setShared("file-editor.open", { path: under(this.root, path), on: this.on ?? null, temporary: true, tab, at: Date.now() });
    if (existing) run("pane.focus", { pane: existing.pane });
    else run("pane.split", { pane: beside.pane, direction: "right", mod: "file-editor", props: { tab } });
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, soft_wrap: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  filterText() { return this.filter?.value().trim() ?? ""; }

  clearFilter(cx) { this.filter.set_value(""); cx.notify(); }

  matches() {
    const text = this.filterText(), index = this.index?.key === this.context?.key ? this.index : null;
    if (this.matched?.index !== index || this.matched?.text !== text) this.matched = { index, text, ...findMatches(index, text) };
    return this.matched;
  }

  ensureIndex(cx) {
    const context = this.context, root = this.root, on = this.on;
    if (!root || !this.filterText() || this.indexing === context) return;
    const index = this.index?.key === context.key ? this.index : null;
    if (index && Date.now() - index.at < REINDEX_MS) return;
    this.indexing = context;
    cx.spawn(async cx => {
      try {
        const listing = await everyFile(root, on);
        if (this.current(context)) { this.index = { key: context.key, at: Date.now(), ...indexOf(listing) }; this.indexError = null; }
      } catch (e) { if (this.current(context)) this.indexError = e.message ?? String(e); }
      finally { if (this.indexing === context) this.indexing = null; cx.notify(); }
    });
  }

  // A match opens its file in the preview and reveals its folders in the tree behind the filter.
  openMatch(path, cx) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (!this.folders.has(folder)) this.toggle(folder, cx);
    }
    this.selected = path;
    this.clearFilter(cx);
    this.openInEditor(path);
  }

  filterRow(t) {
    const text = this.filterText();
    return h_flex().id("files-filter").flex_none().px(10).py(6).gap(6).items_center().border_b(1).border_color(t.border)
      .on_key_down((event, cx) => {
        if (!text) return;
        if (event.keystroke === "escape") this.clearFilter(cx);
        else if (event.keystroke === "down" || event.keystroke === "up") {
          const n = this.matches().hits.length;
          if (n) {
            this.cursor = Math.max(0, Math.min(n - 1, (this.cursor ?? 0) + (event.keystroke === "down" ? 1 : -1)));
            this.matchScroll.scroll_to_item(this.cursor);
          }
          cx.notify();
        } else return;
        cx.stop_propagation();
      })
      .child(Input.new(this.filter).id("files-filter-input").flex_1().min_w(0).h(26).px(10).rounded(8).border_1().border_color(t.border).bg(t.input).text_size(12).text_color(t.foreground))
      .when(Boolean(text), el => el.child(div().id("files-filter-clear").flex_none().w(20).h(20).rounded(5).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover)).text_center()
        .on_click((_e, cx) => this.clearFilter(cx)).child("×")));
  }

  matchRows(t) {
    const note = (text) => div().p(8).text_size(12).text_color(t.dim).child(text);
    if (this.indexError) return [note(this.indexError)];
    const { hits, more, index } = this.matches();
    if (!index) return [note("Searching…")];
    if (!hits.length) return [note("No matches.")];
    const cursor = Math.min(this.cursor ?? 0, hits.length - 1);
    const dark = settings().dark !== false;
    const rows = hits.map((path, i) => {
      const cut = path.lastIndexOf("/"), name = path.slice(cut + 1), parent = cut > 0 ? path.slice(0, cut) : "";
      return h_flex().id(`match-${path}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover)).when(i === cursor, el => el.bg(t.selected))
        .on_click((_e, cx) => this.openMatch(path, cx))
        .on_mouse_down("right", (_e, cx) => { this.selected = path; this.openMenu(path, false); cx.notify(); })
        .child(image(fileIcon(name, cut > 0 ? path.slice(path.lastIndexOf("/", cut - 1) + 1, cut) : this.root?.split("/").pop(), dark)).size(16).flex_none())
        .child(div().flex_none().max_w(200).truncate().child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parent));
    });
    if (more) rows.push(note(`Showing the first ${MAX_MATCHES} matches.`));
    if (index.capped) rows.push(note("This folder is large, so only part of it was searched."));
    return rows;
  }

  rows(prefix, depth, out, t) {
    const dark = settings().dark !== false;
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      const selected = this.selected === path;
      const parent = prefix ? prefix.split("/").pop() : this.root?.split("/").pop();
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .when(selected, el => el.bg(t.selected))
        .on_click((_e, cx) => { this.selected = path; entry.dir ? this.toggle(path, cx) : this.openInEditor(path); cx.notify(); })
        .on_mouse_down("right", (_e, cx) => { this.selected = path; this.openMenu(path, entry.dir); cx.notify(); })
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(entry.dir ? folderIcon(entry.name, parent, open, dark) : fileIcon(entry.name, parent, dark)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(stamp(entry.mtime)))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!this.file, el => el.child(this.filterRow(t)))
      .when(!this.file && Boolean(this.filterText()), el => el.child(v_flex().id("files-matches").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.matchScroll).p(6).children(this.matchRows(t))))
      .when(!this.file && !this.filterText(), el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
