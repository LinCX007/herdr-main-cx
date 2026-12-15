// Claude Code SessionStart hook: remember which session runs in this Herdr terminal.
// Must print nothing (SessionStart stdout is fed to the model) and never fail the session.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { recordFrom, upsert } from "./lib.mjs";

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const rec = recordFrom(input, process.env);
  if (rec) {
    const home = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
    const file = join(home, "data", "agent-resume", "claude-sessions.json");
    let map = {};
    try { map = JSON.parse(readFileSync(file, "utf8")); } catch {}
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(upsert(map, rec), null, 2));
    renameSync(tmp, file);
  }
} catch {}
process.exit(0);
