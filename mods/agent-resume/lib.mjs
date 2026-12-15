// Pure logic for agent-resume: which Claude Code session ran in which Herdr terminal, and the
// command that brings it back. No host imports, so node can test it and the hook can reuse it.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL = /^[A-Za-z0-9_-]+$/;
export const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

// A Claude Code SessionStart payload plus the env of the terminal it runs in -> one record,
// or null when this is not a Herdr terminal or the payload is unusable.
export function recordFrom(input, env, now = Date.now()) {
  const terminal = env?.HC_TERMINAL_ID;
  const id = input?.session_id;
  if (typeof terminal !== "string" || !TERMINAL.test(terminal)) return null;
  if (typeof id !== "string" || !UUID.test(id)) return null;
  return {
    terminal,
    session_id: id,
    cwd: typeof input.cwd === "string" ? input.cwd : "",
    transcript_path: typeof input.transcript_path === "string" ? input.transcript_path : "",
    source: typeof input.source === "string" ? input.source : "",
    updated: now,
  };
}

// The newest session of a terminal wins; records older than MAX_AGE_MS go.
export function upsert(map, rec, now = Date.now()) {
  const next = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    if (v && typeof v.updated === "number" && now - v.updated <= MAX_AGE_MS) next[k] = v;
  }
  next[rec.terminal] = rec;
  return next;
}

const norm = (p) => String(p ?? "").replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

// What to type into the restarted shell. The pane's shell restarts in its last folder, but
// `claude --resume` finds sessions by folder, so go to the session's folder first if they differ.
export function resumeCommand(rec, paneCwd) {
  if (!UUID.test(rec.session_id)) throw new Error("bad session id");
  const resume = `claude --resume ${rec.session_id}`;
  if (rec.cwd && norm(rec.cwd) !== norm(paneCwd)) return `Set-Location -LiteralPath ${psQuote(rec.cwd)}; ${resume}`;
  return resume;
}

// Terminals that are plain shells again (not an agent now) and have a recorded session.
export function candidates(terminals, map) {
  const out = [];
  for (const t of terminals ?? []) {
    const rec = map?.[t.address];
    if (!rec || t.state !== "live") continue;
    const isShell = t.program ? t.program.key === "shell" : !/claude/i.test(String(t.agent ?? ""));
    if (!isShell) continue;
    out.push({ terminal: t.address, rec, paneCwd: t.cwd ?? "", command: resumeCommand(rec, t.cwd) });
  }
  return out;
}
