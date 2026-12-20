// Tickets of one project folder: Matt Pocock's local format (.scratch/<feature>/issues/NN-slug.md)
// and, when the folder has a github.com remote, GitHub Issues.
//
//   node store.mjs list    --dir <folder>
//   node store.mjs add     --dir <folder> --title <text> [--body <text>]
//   node store.mjs sync    --dir <folder>                 upload queued ("Upload: pending") tickets
//   node store.mjs publish --dir <folder> --file <path>   upload one local ticket
//
//   node store.mjs status  --dir <folder> --status <status> (--file <path> | --issue <number>)
//
// Each prints one JSON object. Panels and agents use the same commands.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REMOTE = /^(?:https?:\/\/(?:[^/@\s]+@)?github\.com\/|ssh:\/\/(?:git@)?github\.com(?::22)?\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;
const YOU = ["needs-info", "ready-for-human", "needs-triage"];
// Matt Pocock's triage roles, plus claimed/resolved from the local tracker.
const ROLES = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human"];
const STATUSES = [...ROLES, "claimed", "resolved", "wontfix"];
const LABEL = "needs-triage";
const DONE_SHOWN = 10;
const LOCK_STALE_MS = 120000;
const HOME_DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "tickets");

const system = {
  exec: (cmd, args, cwd) =>
    new Promise((done) => {
      execFile(cmd, args, { cwd, timeout: 20000, maxBuffer: 8 << 20, windowsHide: true }, (error, stdout, stderr) =>
        done({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr: stderr || error?.message || "" }));
    }),
};

// ---- the folder ----

const exists = (path) => stat(path).then(() => true, () => false);

// The repo's top folder; else the nearest folder below home that already has .scratch; else dir.
async function project(dir, deps) {
  const top = await deps.exec("git", ["rev-parse", "--show-toplevel"], dir);
  if (top.code === 0) {
    const root = resolve(top.stdout.trim());
    const names = (await deps.exec("git", ["remote"], root)).stdout.split(/\r?\n/).filter(Boolean);
    for (const name of ["origin", "upstream", ...names]) {
      if (!names.includes(name)) continue;
      const url = await deps.exec("git", ["remote", "get-url", "--", name], root);
      const repo = url.code === 0 && REMOTE.exec(url.stdout.trim())?.[1];
      if (repo) return { root, repo };
    }
    return { root, repo: null };
  }
  for (let at = resolve(dir); at !== homedir() && at !== dirname(at); at = dirname(at))
    if (await exists(join(at, ".scratch"))) return { root: at, repo: null };
  return { root: resolve(dir), repo: null };
}

// ---- local tickets ----

const field = (text, name) =>
  new RegExp(`^\\**${name}:\\**[ \\t]*(.*)$`, "im").exec(text)?.[1].trim() ?? "";

async function localTickets(root) {
  const scratch = join(root, ".scratch");
  const found = [];
  const features = await readdir(scratch, { withFileTypes: true }).catch(() => []);
  for (const feature of features.filter((f) => f.isDirectory())) {
    const folder = join(scratch, feature.name, "issues");
    for (const name of (await readdir(folder).catch(() => [])).filter((n) => n.endsWith(".md")).sort()) {
      const text = await readFile(join(folder, name), "utf8");
      const number = Number(/^(\d+)/.exec(name)?.[1] ?? NaN);
      found.push({
        file: `.scratch/${feature.name}/issues/${name}`,
        path: join(folder, name),
        text,
        feature: feature.name,
        number,
        title: (/^#\s+(.*)$/m.exec(text)?.[1] ?? name.replace(/\.md$/, "")).replace(/^\d+\s*:\s*/, "").trim(),
        status: field(text, "Status").toLowerCase(),
        blockedBy: (field(text, "Blocked by").match(/\d+/g) ?? []).map(Number),
        pending: field(text, "Upload") === "pending",
      });
    }
  }
  return found;
}

// to-spec's document, one per feature folder.
async function localSpecs(root) {
  const scratch = join(root, ".scratch");
  const features = await readdir(scratch, { withFileTypes: true }).catch(() => []);
  const found = [];
  for (const { name } of features.filter((f) => f.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(scratch, name, "spec.md");
    const text = await readFile(path, "utf8").catch(() => null);
    if (text === null) continue;
    found.push({
      title: /^#\s+(.*)$/m.exec(text)?.[1].trim() ?? name,
      status: field(text, "Status").toLowerCase(),
      file: `.scratch/${name}/spec.md`,
      path,
    });
  }
  return found;
}

const finished = (status) => status === "resolved" || status === "wontfix" || status === "done";

function localItem(ticket, all, github) {
  const blocked = ticket.blockedBy.some((n) =>
    all.some((o) => o.feature === ticket.feature && o.number === n && !finished(o.status)));
  const group = finished(ticket.status) ? "done"
    : ticket.status === "claimed" ? "working"
    : YOU.includes(ticket.status) ? "you"
    : blocked ? "blocked"
    : ticket.status ? "ready" : "you";
  return {
    id: Number.isNaN(ticket.number) ? "" : String(ticket.number).padStart(2, "0"),
    title: ticket.title,
    group,
    status: ticket.status,
    body: ticket.text,
    feature: ticket.feature,
    file: ticket.file,
    path: ticket.path,
    pending: github && ticket.pending,
    uploadable: github && !ticket.pending,
  };
}

const slug = (title) =>
  title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "ticket";

async function writeTicket(root, { title, body, github }) {
  const folder = join(root, ".scratch", "inbox", "issues");
  await mkdir(folder, { recursive: true });
  const taken = [
    ...(await readdir(folder)),
    ...(await readdir(join(root, ".scratch", "inbox", "uploaded")).catch(() => [])),
  ].map((n) => Number(/^(\d+)/.exec(n)?.[1] ?? 0));
  for (let number = Math.max(0, ...taken) + 1; ; number++) {
    const nn = String(number).padStart(2, "0");
    const path = join(folder, `${nn}-${slug(title)}.md`);
    const lines = [`# ${nn}: ${title}`, "", `**Status:** ${LABEL}`, "", "**Blocked by:** None"];
    if (github) lines.push("", "Upload: pending", `Id: ${randomUUID()}`);
    if (body) lines.push("", body);
    try {
      await writeFile(path, `${lines.join("\n")}\n`, { flag: "wx" });
      return path;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
}

// ---- GitHub ----

async function gh(deps, root, args) {
  const result = await deps.exec("gh", args, root);
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || "gh failed").trim().split("\n")[0]);
  return result.stdout;
}

const ISSUE_FIELDS = "number,title,body,state,labels,assignees,url,closedAt,stateReason,blockedBy,subIssues";

// A spec is what the tickets hang under, not work to pick up: it has sub-issues, or to-spec's headings.
const isSpec = (issue) =>
  issue.subIssues?.totalCount > 0 ||
  (/^##\s+Problem Statement\s*$/im.test(issue.body ?? "") && /^##\s+User Stories\s*$/im.test(issue.body ?? ""));

async function githubIssues(deps, root, repo) {
  const issues = async (state, limit) =>
    JSON.parse(await gh(deps, root, ["issue", "list", "--repo", repo, "--state", state, "--limit", String(limit), "--json", ISSUE_FIELDS]));
  const [openOnes, closed, prs] = await Promise.all([
    issues("open", 200),
    issues("closed", 50),
    gh(deps, root, ["pr", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,closingIssuesReferences"]).then(JSON.parse),
  ]);
  const open = new Set(openOnes.map((i) => i.number));
  const reviewed = new Set(prs.flatMap((pr) => (pr.closingIssuesReferences ?? []).map((i) => i.number)));
  const item = (issue) => {
    const labels = (issue.labels ?? []).map((l) => l.name);
    const body = issue.body ?? "";
    const section = /^#+\s*Blocked by\s*$([\s\S]*?)(?=^#|(?![\s\S]))/im.exec(body)?.[1] ?? field(body, "Blocked by");
    // GitHub's own dependencies, then the body line used where those aren't available.
    const blocked = (issue.blockedBy?.nodes ?? []).some((n) => n.state === "OPEN")
      || (section.match(/#\d+/g) ?? []).some((n) => open.has(Number(n.slice(1))));
    const group = !open.has(issue.number) ? "done"
      : reviewed.has(issue.number) ? "review"
      : isSpec(issue) ? "spec"
      : issue.assignees?.length ? "working"
      : labels.some((l) => YOU.includes(l)) ? "you"
      : blocked ? "blocked"
      : labels.includes("ready-for-agent") ? "ready" : "you";
    return {
      id: `#${issue.number}`,
      title: issue.title,
      group,
      status: !open.has(issue.number) ? (issue.stateReason === "NOT_PLANNED" ? "wontfix" : "resolved")
        : issue.assignees?.length ? "claimed"
        : labels.find((l) => STATUSES.includes(l)) ?? "",
      number: issue.number,
      body,
      url: issue.url ?? `https://github.com/${repo}/issues/${issue.number}`,
      pending: false,
      uploadable: false,
    };
  };
  const recent = closed.sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt))).slice(0, DONE_SHOWN);
  return [...openOnes, ...recent].map(item);
}

// One uploader at a time per project, or two panels would create the same issue twice.
async function locked(data, root, work) {
  await mkdir(data, { recursive: true });
  const lock = join(data, `${key(root)}.lock`);
  const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
  if (age > LOCK_STALE_MS) await rm(lock, { force: true });
  let handle;
  try {
    handle = await open(lock, "wx");
  } catch (e) {
    if (e.code === "EEXIST") return { uploaded: [], busy: true };
    throw e;
  }
  try {
    return await work();
  } finally {
    await handle.close();
    await rm(lock, { force: true });
  }
}

async function upload(deps, root, repo, ticket) {
  const id = field(ticket.text, "Id") || randomUUID();
  const marker = `<!-- herdr-ticket:${id} -->`;
  // An earlier try may have created it and failed before moving the file.
  const recent = JSON.parse(await gh(deps, root, ["issue", "list", "--repo", repo, "--state", "all", "--limit", "100", "--json", "number,body,url"]));
  let url = recent.find((i) => i.body?.includes(marker))?.url;
  const known = recent.some((i) => i.body?.includes(marker));
  if (!known) {
    const written = ticket.text
      .split(/\r?\n/)
      .filter((line) => !/^(#\s|\**Status:|\**Blocked by:\**\s*None|Upload:|Id:)/i.test(line))
      .join("\n").trim();
    const args = ["issue", "create", "--repo", repo, "--title", ticket.title, "--body", `${written}\n\n${marker}`.trim()];
    const status = ticket.status || LABEL;
    try {
      url = (await gh(deps, root, [...args, "--label", status])).trim().split("\n").pop();
    } catch (e) {
      if (!/label/i.test(e.message)) throw e;
      url = (await gh(deps, root, args)).trim().split("\n").pop();
    }
  }
  const folder = join(root, ".scratch", ticket.feature, "uploaded");
  await mkdir(folder, { recursive: true });
  const name = ticket.file.split("/").pop();
  await writeFile(join(folder, name), `${ticket.text.replace(/^Upload:.*$/m, "Upload: done")}\nIssue: ${url ?? ""}\n`);
  await rm(ticket.path);
  return url;
}

// ---- commands ----

const key = (root) => createHash("sha1").update(root.toLowerCase()).digest("hex").slice(0, 16);

export async function list({ dir, data = HOME_DATA }, deps = system) {
  const { root, repo } = await project(dir, deps);
  const tickets = await localTickets(root);
  const local = tickets.map((t) => localItem(t, tickets, Boolean(repo)));
  const specs = await localSpecs(root);
  if (!repo) return { mode: "local", root, repo, online: true, items: local, specs };
  const cache = join(data, `${key(root)}.json`);
  try {
    const items = await githubIssues(deps, root, repo);
    await mkdir(data, { recursive: true });
    await writeFile(cache, JSON.stringify({ repo, items }));
    return { mode: "github", root, repo, online: true, items: [...local, ...items], specs };
  } catch (e) {
    const saved = await readFile(cache, "utf8").then(JSON.parse, () => null);
    const items = saved?.repo === repo ? saved.items : [];
    return { mode: "github", root, repo, online: false, error: e.message, items: [...local, ...items], specs };
  }
}

export async function sync({ dir, data = HOME_DATA, only }, deps = system) {
  const { root, repo } = await project(dir, deps);
  if (!repo) return { uploaded: [] };
  return locked(data, root, async () => {
    const uploaded = [];
    const tickets = (await localTickets(root)).filter((t) => (only ? t.file === only : t.pending));
    for (const ticket of tickets) {
      try {
        uploaded.push(await upload(deps, root, repo, ticket));
      } catch (e) {
        return { uploaded, error: e.message };
      }
    }
    return { uploaded };
  });
}

export async function publish({ dir, data = HOME_DATA, file }, deps = system) {
  const { root } = await project(dir, deps);
  const only = scratchPath(root, file).slice(root.length + 1).split(sep).join("/");
  return sync({ dir, data, only }, deps);
}

// The path of a ticket the caller named, refused unless it stays under .scratch.
function scratchPath(root, file) {
  const path = resolve(root, file ?? "");
  if (!path.startsWith(join(root, ".scratch") + sep)) throw new Error("Only a ticket under .scratch can be changed.");
  return path;
}

function withStatus(text, status) {
  const line = /^(\**Status:\**)[ \t]*[^\r\n]*/im;
  if (line.test(text)) return text.replace(line, `$1 ${status}`);
  return /^#\s.*$/m.test(text)
    ? text.replace(/^#\s.*$/m, (title) => `${title}\n\n**Status:** ${status}`)
    : `**Status:** ${status}\n\n${text}`;
}

async function issueStatus(deps, root, repo, number, status) {
  const target = [String(number), "--repo", repo];
  const now = JSON.parse(await gh(deps, root, ["issue", "view", ...target, "--json", "state,labels,assignees"]));
  if (status === "resolved" || status === "wontfix") {
    const reason = status === "wontfix" ? "not planned" : "completed";
    await gh(deps, root, ["issue", "close", ...target, "--reason", reason]);
    return;
  }
  if (now.state === "CLOSED") await gh(deps, root, ["issue", "reopen", ...target]);
  const edit = [];
  for (const { name } of now.labels ?? []) if (ROLES.includes(name) && name !== status) edit.push("--remove-label", name);
  if (status === "claimed") edit.push("--add-assignee", "@me");
  else {
    // The label may not exist in this repo yet; creating an existing one fails, which is fine.
    await gh(deps, root, ["label", "create", status, "--repo", repo]).catch(() => {});
    edit.push("--add-label", status);
    if (now.assignees?.length) edit.push("--remove-assignee", "@me");
  }
  await gh(deps, root, ["issue", "edit", ...target, ...edit]);
}

export async function setStatus({ dir, file, issue, status }, deps = system) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status. Use one of: ${STATUSES.join(", ")}.`);
  const { root, repo } = await project(dir, deps);
  if (issue) {
    if (!repo || !/^\d+$/.test(String(issue))) throw new Error("Not a GitHub issue of this folder.");
    await issueStatus(deps, root, repo, issue, status);
  } else {
    const path = scratchPath(root, file);
    await writeFile(path, withStatus(await readFile(path, "utf8"), status));
  }
  return { status };
}

export async function add({ dir, data = HOME_DATA, title, body }, deps = system) {
  const clean = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("A ticket needs a title.");
  const { root, repo } = await project(dir, deps);
  const path = await writeTicket(root, { title: clean, body: body?.trim(), github: Boolean(repo) });
  const result = repo ? await sync({ dir, data }, deps) : { uploaded: [] };
  return { path, ...result };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) options[rest[i].replace(/^--/, "")] = rest[i + 1];
  const commands = { list, add, sync, publish, status: setStatus };
  try {
    if (!commands[command] || !options.dir) throw new Error("usage: store.mjs list|add|sync|publish|status --dir <folder>");
    process.stdout.write(JSON.stringify(await commands[command](options)));
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }));
    process.exitCode = 1;
  }
}
