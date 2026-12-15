import test from "node:test";
import assert from "node:assert/strict";
import { recordFrom, upsert, resumeCommand, candidates, MAX_AGE_MS } from "./lib.mjs";

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";

test("recordFrom needs a Herdr terminal and a valid session id", () => {
  assert.equal(recordFrom({ session_id: ID1 }, {}), null);
  assert.equal(recordFrom({ session_id: "x; rm -rf" }, { HC_TERMINAL_ID: "t1" }), null);
  assert.equal(recordFrom({ session_id: ID1 }, { HC_TERMINAL_ID: "t1; x" }), null);
  const r = recordFrom({ session_id: ID1, cwd: "C:\\a", source: "resume" }, { HC_TERMINAL_ID: "t1" }, 5);
  assert.deepEqual([r.terminal, r.session_id, r.cwd, r.updated], ["t1", ID1, "C:\\a", 5]);
});

test("two agents in one folder keep separate sessions per terminal", () => {
  let m = upsert({}, recordFrom({ session_id: ID1, cwd: "C:\\a" }, { HC_TERMINAL_ID: "t1" }, 1), 1);
  m = upsert(m, recordFrom({ session_id: ID2, cwd: "C:\\a" }, { HC_TERMINAL_ID: "t2" }, 2), 2);
  assert.equal(m.t1.session_id, ID1);
  assert.equal(m.t2.session_id, ID2);
});

test("a newer session in the same terminal replaces the older one; stale records go", () => {
  let m = upsert({}, recordFrom({ session_id: ID1 }, { HC_TERMINAL_ID: "t1" }, 1), 1);
  m = upsert(m, recordFrom({ session_id: ID2 }, { HC_TERMINAL_ID: "t1" }, 2), 2);
  assert.equal(m.t1.session_id, ID2);
  const old = upsert(m, recordFrom({ session_id: ID1 }, { HC_TERMINAL_ID: "t9" }, MAX_AGE_MS + 10), MAX_AGE_MS + 10);
  assert.deepEqual(Object.keys(old), ["t9"]);
});

test("resumeCommand changes folder only when the pane is elsewhere", () => {
  const rec = { session_id: ID1, cwd: "C:\\Work\\It's" };
  assert.equal(resumeCommand(rec, "c:/work/it's"), `claude --resume ${ID1}`);
  assert.equal(resumeCommand(rec, "C:\\Other"), `Set-Location -LiteralPath 'C:\\Work\\It''s'; claude --resume ${ID1}`);
  assert.throws(() => resumeCommand({ session_id: "bad" }, ""));
});

test("candidates are live plain shells with a record", () => {
  const map = { t1: { session_id: ID1, cwd: "C:\\a" }, t2: { session_id: ID2, cwd: "C:\\a" }, t3: { session_id: ID1, cwd: "C:\\a" } };
  const terms = [
    { address: "t1", state: "live", cwd: "C:\\a", program: { key: "shell" } },
    { address: "t2", state: "live", cwd: "C:\\a", program: { key: "claude" } },
    { address: "t3", state: "dead", cwd: "C:\\a", program: { key: "shell" } },
    { address: "t4", state: "live", cwd: "C:\\a", program: { key: "shell" } },
  ];
  assert.deepEqual(candidates(terms, map).map((c) => c.terminal), ["t1"]);
});
