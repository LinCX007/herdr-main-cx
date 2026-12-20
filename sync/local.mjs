// Values that belong to one computer must not travel through git.
//   clean <path>            git clean filter: stdin -> stdout with those values taken from HEAD.
//   restore <saved> <path>  after a pull, puts this computer's values back into <path>.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const LAYOUT_LOCAL = {
  sidebar: ["size", "hidden"],
  "sheet-left-margin": ["hidden"],
  spaces: ["size"],
  agents: ["size"],
  panel: ["size", "hidden"],
  "panel-body": ["active"],
};

const find = (n, id) => n?.id === id ? n : (n?.children ?? []).reduce((hit, c) => hit ?? find(c, id), null);

function copy(from, to, key) {
  if (!from || !to) return;
  if (key in from) to[key] = from[key];
  else delete to[key];
}

// Copies the per-computer values of `from` into `to`.
export function carry(path, from, to) {
  if (path.endsWith("settings.json")) return copy(from, to, "zoom");
  for (const [id, keys] of Object.entries(LAYOUT_LOCAL))
    for (const key of keys) copy(find(from, id), find(to, id), key);
  // my-tabs writes the active space's color here.
  copy(find(from, "main")?.content?.pane?.focus, find(to, "main")?.content?.pane?.focus, "color");
}

const json = (value) => JSON.stringify(value, null, 2) + "\n";

export function clean(path, text, head) {
  let now, base;
  try { now = JSON.parse(text); base = JSON.parse(head); } catch { return text; }
  carry(path, base, now);
  // Nothing shared changed: HEAD's exact bytes, so formatting churn is not a change either.
  return isDeepStrictEqual(now, base) ? head : json(now);
}

const [mode, a, b] = process.argv.slice(2);
if (mode === "clean") {
  const text = readFileSync(0, "utf8");
  let head = null;
  try { head = execFileSync("git", ["show", `HEAD:${a}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch {}
  process.stdout.write(head === null ? text : clean(a, text, head));
} else if (mode === "restore") {
  try {
    const saved = JSON.parse(readFileSync(a, "utf8"));
    const now = JSON.parse(readFileSync(b, "utf8"));
    const before = structuredClone(now);
    carry(b, saved, now);
    if (!isDeepStrictEqual(now, before)) writeFileSync(b, json(now));
  } catch (e) {
    console.error(`Kept ${b} as pulled: ${e.message}`);
  }
}
