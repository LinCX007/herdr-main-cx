import test from "node:test";
import assert from "node:assert/strict";
import { carry, clean } from "./local.mjs";

const layout = (size, color, title = "A") => ({ id: "root", title, children: [
  { id: "panel", size: { px: size } },
  { id: "main", content: { pane: { focus: { color } } } },
] });

test("local-only changes clean to HEAD's bytes", () => {
  const head = JSON.stringify(layout(400, "accent"));
  assert.equal(clean("layouts/main-cx.json", JSON.stringify(layout(563, "#123456"), null, 4), head), head);
  assert.equal(clean("settings.json", '{"zoom":1.2,"a":1}', '{"zoom":1,"a":1}'), '{"zoom":1,"a":1}');
});

test("shared changes survive, local values do not", () => {
  const out = JSON.parse(clean("layouts/main-cx.json", JSON.stringify(layout(563, "#123456", "B")), JSON.stringify(layout(400, "accent"))));
  assert.deepEqual(out, layout(400, "accent", "B"));
});

test("restore puts this computer's values into the pulled file", () => {
  const pulled = layout(400, "accent", "B");
  carry("layouts/main-cx.json", layout(563, "#123456"), pulled);
  assert.deepEqual(pulled, layout(563, "#123456", "B"));
});
