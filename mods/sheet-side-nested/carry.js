import { panes, spaces, shared, setShared, run } from "herdr";

// The tab bar (my-tabs) shows the shown space's tabs plus shared "carried_tabs".
// Focusing an agent in another space switches space: keep this space's agent tabs
// and the clicked one on the bar first.
export function focusAgent(target) {
  const ps = panes();
  const hasAgent = id => ps.some(p => p.tab === id && p.program?.agent);
  const clicked = ps.find(p => (target.pane ? p.pane === target.pane : p.terminal === target.terminal));
  const live = new Set(spaces().flatMap(s => s.tabs ?? []).map(tab => tab.id));
  const prev = shared("carried_tabs") ?? [];
  const keep = new Set(prev);
  for (const tab of spaces().find(s => s.active)?.tabs ?? []) if (hasAgent(tab.id)) keep.add(tab.id);
  if (clicked?.tab) keep.add(clicked.tab);
  const next = [...keep].filter(id => live.has(id));
  if (next.length !== prev.length || next.some((id, i) => id !== prev[i])) setShared("carried_tabs", next);
  run("pane.focus", target);
}
