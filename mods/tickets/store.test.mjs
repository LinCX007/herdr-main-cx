import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { list, add, sync, publish, setStatus } from "./store.mjs";

const REMOTE = "https://github.com/acme/demo.git";

// A fake git + gh. `remote: null` is a folder with no GitHub remote.
function world({ remote = null, offline = false, issues = [], prs = [], noLabel = false } = {}) {
  const w = { offline, issues: [...issues], created: [] };
  w.exec = async (cmd, args, cwd) => {
    const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
    const fail = (stderr) => ({ code: 1, stdout: "", stderr });
    if (cmd === "git") {
      if (args[0] === "rev-parse") return remote ? ok(`${cwd}\n`) : fail("not a git repository");
      if (args[0] === "remote" && args.length === 1) return remote ? ok("origin\n") : fail("");
      return remote ? ok(`${remote}\n`) : fail("");
    }
    if (w.offline) return fail("error connecting to api.github.com");
    const flag = (name) => args[args.indexOf(name) + 1];
    if (args[0] === "pr") return ok(JSON.stringify(prs));
    if (args[1] === "list") {
      const state = flag("--state");
      return ok(JSON.stringify(w.issues.filter((i) => state === "all" || i.state.toLowerCase() === state)));
    }
    if (noLabel && args.includes("--label")) return fail("could not add label: 'needs-triage' not found");
    const number = w.issues.length + 1;
    w.issues.push({ number, title: flag("--title"), body: flag("--body"), state: "OPEN", labels: [], assignees: [] });
    w.created.push(number);
    return ok(`https://github.com/acme/demo/issues/${number}\n`);
  };
  return w;
}

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), "tickets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, data: join(dir, "_data") };
}

async function ticket(dir, feature, name, text) {
  const folder = join(dir, ".scratch", feature, "issues");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), text);
}

const groupOf = (result, title) => result.items.find((i) => i.title === title)?.group;

test("local mode reads Matt's ticket files and groups them", async (t) => {
  const { dir, data } = await project(t);
  await ticket(dir, "auth", "01-a.md", "# 01: Done one\n\n**Status:** resolved\n");
  await ticket(dir, "auth", "02-b.md", "# 02: Working\n\nStatus: claimed\n");
  await ticket(dir, "auth", "03-c.md", "# 03: Blocked\n\n**Blocked by:** 02\n\n**Status:** ready-for-agent\n");
  await ticket(dir, "auth", "04-d.md", "# 04: Free\n\n**Blocked by:** 01\n\n**Status:** ready-for-agent\n");
  await ticket(dir, "auth", "05-e.md", "# 05: Mine\n\n**Status:** needs-info\n");
  const out = await list({ dir, data }, world());
  assert.equal(out.mode, "local");
  assert.equal(groupOf(out, "Done one"), "done");
  assert.equal(groupOf(out, "Working"), "working");
  assert.equal(groupOf(out, "Blocked"), "blocked");
  assert.equal(groupOf(out, "Free"), "ready");
  assert.equal(groupOf(out, "Mine"), "you");
});

test("local add numbers files and keeps Chinese titles", async (t) => {
  const { dir, data } = await project(t);
  const w = world();
  await add({ dir, data, title: "修复 登录: bug?" }, w);
  await add({ dir, data, title: "Second" }, w);
  const files = await readdir(join(dir, ".scratch", "inbox", "issues"));
  assert.deepEqual(files.sort(), ["01-修复-登录-bug.md", "02-second.md"]);
  const out = await list({ dir, data }, w);
  assert.equal(groupOf(out, "修复 登录: bug?"), "you");
  assert.ok(out.items.every((i) => !i.pending && !i.uploadable));
});

test("an empty title is refused", async (t) => {
  const { dir, data } = await project(t);
  await assert.rejects(add({ dir, data, title: "   " }, world()), /title/i);
});

test("github grouping: PR, assignee, labels, blockers", async (t) => {
  const { dir, data } = await project(t);
  const issue = (number, title, more = {}) => ({ number, title, body: "", state: "OPEN", labels: [], assignees: [], ...more });
  const w = world({
    remote: REMOTE,
    issues: [
      issue(1, "review"),
      issue(2, "working", { assignees: [{ login: "me" }] }),
      issue(3, "you", { labels: [{ name: "ready-for-human" }] }),
      issue(4, "blocked", { body: "## Blocked by\n\n- #2\n" }),
      issue(5, "ready", { body: "**Blocked by:** #6", labels: [{ name: "ready-for-agent" }] }),
      issue(6, "closed", { state: "CLOSED" }),
    ],
    prs: [{ number: 9, closingIssuesReferences: [{ number: 1 }] }],
  });
  const out = await list({ dir, data }, w);
  assert.equal(out.mode, "github");
  assert.equal(out.repo, "acme/demo");
  for (const [title, group] of [["review", "review"], ["working", "working"], ["you", "you"], ["blocked", "blocked"], ["ready", "ready"], ["closed", "done"]])
    assert.equal(groupOf(out, title), group, title);
});

test("offline add queues, shows the cache, and sync uploads exactly once", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE, issues: [{ number: 1, title: "old", body: "", state: "OPEN", labels: [], assignees: [] }] });
  await list({ dir, data }, w); // fills the cache
  w.offline = true;
  await add({ dir, data, title: "offline idea" }, w);
  let out = await list({ dir, data }, w);
  assert.equal(out.online, false);
  assert.ok(out.items.some((i) => i.title === "old"));
  assert.ok(out.items.find((i) => i.title === "offline idea").pending);

  w.offline = false;
  await Promise.all([sync({ dir, data }, w), sync({ dir, data }, w)]);
  await sync({ dir, data }, w);
  assert.equal(w.created.length, 1);
  out = await list({ dir, data }, w);
  assert.equal(out.items.filter((i) => i.title === "offline idea").length, 1);
  assert.equal((await readdir(join(dir, ".scratch", "inbox", "uploaded"))).length, 1);
});

test("a created issue with a leftover pending file is not created again", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE });
  w.offline = true;
  await add({ dir, data, title: "once" }, w);
  const folder = join(dir, ".scratch", "inbox", "issues");
  const text = await readFile(join(folder, (await readdir(folder))[0]), "utf8");
  const id = /^Id: (\S+)/m.exec(text)[1];
  w.offline = false;
  w.issues.push({ number: 1, title: "once", body: `<!-- herdr-ticket:${id} -->`, state: "OPEN", labels: [], assignees: [] });
  await sync({ dir, data }, w);
  assert.equal(w.created.length, 0);
  assert.equal((await readdir(folder)).length, 0);
});

test("a repo without the triage label still gets the issue", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE, noLabel: true });
  await add({ dir, data, title: "x" }, w);
  assert.equal(w.created.length, 1);
});

test("older local files upload only when published", async (t) => {
  const { dir, data } = await project(t);
  await ticket(dir, "auth", "01-a.md", "# 01: Private note\n\n**Status:** needs-triage\n");
  const w = world({ remote: REMOTE });
  await sync({ dir, data }, w);
  assert.equal(w.created.length, 0);
  const item = (await list({ dir, data }, w)).items[0];
  assert.ok(item.uploadable);
  await publish({ dir, data, file: item.file }, w);
  assert.equal(w.created.length, 1);
});

test("publish refuses a path outside .scratch", async (t) => {
  const { dir, data } = await project(t);
  await writeFile(join(dir, "secret.md"), "# secret\n");
  await assert.rejects(publish({ dir, data, file: ".scratch/../secret.md" }, world({ remote: REMOTE })), /scratch/);
});

test("status rewrites only the Status line of a local ticket", async (t) => {
  const { dir, data } = await project(t);
  await ticket(dir, "auth", "01-a.md", "# 01: A\n\n**Status:** needs-triage\n\nStatus of the art: keep\n");
  await ticket(dir, "auth", "02-b.md", "# 02: No status\n\nbody\n");
  await setStatus({ dir, data, file: ".scratch/auth/issues/01-a.md", status: "resolved" }, world());
  await setStatus({ dir, data, file: ".scratch/auth/issues/02-b.md", status: "claimed" }, world());
  const folder = join(dir, ".scratch", "auth", "issues");
  assert.equal(await readFile(join(folder, "01-a.md"), "utf8"), "# 01: A\n\n**Status:** resolved\n\nStatus of the art: keep\n");
  const out = await list({ dir, data }, world());
  assert.equal(groupOf(out, "A"), "done");
  assert.equal(groupOf(out, "No status"), "working");
});

test("status refuses unknown values and paths outside .scratch", async (t) => {
  const { dir, data } = await project(t);
  await ticket(dir, "auth", "01-a.md", "# 01: A\n");
  await assert.rejects(setStatus({ dir, data, file: ".scratch/auth/issues/01-a.md", status: "nope" }, world()), /status/i);
  await assert.rejects(setStatus({ dir, data, file: ".scratch/../x.md", status: "resolved" }, world()), /scratch/);
});

test("status on a GitHub issue closes, reopens and swaps labels", async (t) => {
  const { dir, data } = await project(t);
  const calls = [];
  const w = world({ remote: REMOTE });
  const exec = w.exec;
  w.exec = async (cmd, args, cwd) => {
    if (cmd !== "gh") return exec(cmd, args, cwd);
    calls.push(args.join(" "));
    const view = { state: "CLOSED", labels: [{ name: "needs-triage" }, { name: "bug" }], assignees: [{ login: "me" }] };
    return { code: 0, stdout: args[1] === "view" ? JSON.stringify(view) : "", stderr: "" };
  };
  await setStatus({ dir, data, issue: "7", status: "wontfix" }, w);
  assert.ok(calls.some((c) => c.startsWith("issue close 7") && c.includes("not planned")));
  calls.length = 0;
  await setStatus({ dir, data, issue: "7", status: "ready-for-agent" }, w);
  assert.ok(calls.some((c) => c.startsWith("issue reopen 7")));
  const edit = calls.find((c) => c.startsWith("issue edit 7"));
  assert.match(edit, /--add-label ready-for-agent/);
  assert.match(edit, /--remove-label needs-triage/);
  assert.match(edit, /--remove-assignee @me/);
  assert.doesNotMatch(edit, /bug/);
});

const ghIssue = (number, title, more = {}) => ({ number, title, body: "", state: "OPEN", labels: [], assignees: [], ...more });
const agent = [{ name: "ready-for-agent" }];
const links = (...nodes) => ({ nodes, totalCount: nodes.length });

test("an issue nobody triaged needs you, it is not ready", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE, issues: [ghIssue(1, "raw"), ghIssue(2, "category only", { labels: [{ name: "bug" }] })] });
  const out = await list({ dir, data }, w);
  assert.equal(groupOf(out, "raw"), "you");
  assert.equal(groupOf(out, "category only"), "you");
});

test("a local ticket without a Status line needs you", async (t) => {
  const { dir, data } = await project(t);
  await ticket(dir, "auth", "01-a.md", "# 01: No status\n");
  assert.equal(groupOf(await list({ dir, data }, world()), "No status"), "you");
});

test("github native dependencies block a ticket while the blocker is open", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE, issues: [
    ghIssue(1, "held", { labels: agent, blockedBy: links({ number: 9, state: "OPEN" }) }),
    ghIssue(2, "freed", { labels: agent, blockedBy: links({ number: 8, state: "CLOSED" }) }),
  ] });
  const out = await list({ dir, data }, w);
  assert.equal(groupOf(out, "held"), "blocked");
  assert.equal(groupOf(out, "freed"), "ready");
});

test("specs and parent issues are listed apart from tickets", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE, issues: [
    ghIssue(1, "has sub-issues", { labels: agent, subIssues: links({ number: 2, state: "OPEN" }) }),
    ghIssue(3, "spec text", { labels: agent, body: "## Problem Statement\n\nx\n\n## User Stories\n\n1. y\n" }),
    ghIssue(4, "plain ticket", { labels: agent, body: "## What to build\n\nz\n", subIssues: links() }),
    ghIssue(5, "shipped spec", { state: "CLOSED", subIssues: links({ number: 6, state: "CLOSED" }) }),
  ] });
  const out = await list({ dir, data }, w);
  assert.equal(groupOf(out, "has sub-issues"), "spec");
  assert.equal(groupOf(out, "spec text"), "spec");
  assert.equal(groupOf(out, "plain ticket"), "ready");
  assert.equal(groupOf(out, "shipped spec"), "done");
});

test("github is asked for dependencies and sub-issues", async (t) => {
  const { dir, data } = await project(t);
  const w = world({ remote: REMOTE });
  const exec = w.exec;
  const asked = [];
  w.exec = (cmd, args, cwd) => {
    if (args[0] === "issue" && args[1] === "list") asked.push(args[args.indexOf("--json") + 1].split(","));
    return exec(cmd, args, cwd);
  };
  await list({ dir, data }, w);
  assert.ok(asked.length);
  for (const fields of asked) assert.ok(fields.includes("blockedBy") && fields.includes("subIssues"));
});

test("list reads each feature's spec.md with its title and status", async (t) => {
  const { dir, data } = await project(t);
  const specs = { calc: "# Larger UI\n\n**Status:** resolved\n", bare: "no heading\n" };
  for (const [feature, text] of Object.entries(specs)) {
    await mkdir(join(dir, ".scratch", feature), { recursive: true });
    await writeFile(join(dir, ".scratch", feature, "spec.md"), text);
  }
  await ticket(dir, "nospec", "01-a.md", "# 01: A\n");
  const out = await list({ dir, data }, world());
  assert.deepEqual(out.specs.map((s) => [s.title, s.status, s.file]), [
    ["bare", "", ".scratch/bare/spec.md"],
    ["Larger UI", "resolved", ".scratch/calc/spec.md"],
  ]);
  assert.equal(out.specs[1].path, join(dir, ".scratch", "calc", "spec.md"));
});
