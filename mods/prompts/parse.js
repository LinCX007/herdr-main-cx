// Markdown <-> prompt groups. Pure functions (no host calls) so Node can test them.
// A header (#..######) starts a group. Each "- " / "1." item is one prompt (indented lines
// continue it); a plain paragraph with no bullet is also one prompt.

const HEADER = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^(?:[-*+]|\d+[.)])\s+(.*)$/;

export function parse(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const groups = [];
  let g = null, item = null, fence = false, plain = false;
  const end = (i) => { if (g) g.end = i; };
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = !fence && !/^\s*(```|~~~)/.test(line) ? HEADER.exec(line) : null;
    if (h) {
      end(i);
      g = { title: h[2], level: h[1].length, start: i, end: lines.length, items: [] };
      groups.push(g); item = null; plain = false;
      return;
    }
    if (!g) return;
    if (line.trim() === "" && !fence) { plain = false; if (item) item.lines.push(""); return; }
    const b = fence ? null : BULLET.exec(line);
    if (b) { item = { lines: [b[1]] }; g.items.push(item); plain = false; return; }
    if (item && (fence || plain || /^\s/.test(line))) { item.lines.push(line.replace(/^ {1,2}/, "")); return; }
    item = { lines: [line] }; g.items.push(item); plain = true;
  });
  for (const gr of groups) {
    gr.items = gr.items.map((it) => ({ text: it.lines.join("\n").replace(/\s+$/, "") })).filter((it) => it.text);
  }
  return { eol, groups };
}

function bullet(prompt) {
  const [first, ...rest] = prompt.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
  return [`- ${first}`, ...rest.map((l) => (l === "" ? "" : `  ${l}`))];
}

// Adds a prompt to the group titled `title` (created at the end if missing).
export function addPrompt(text, title, prompt, level = 3) {
  const { eol, groups } = parse(text);
  const lines = text.split(/\r?\n/);
  const g = groups.find((x) => x.title === title);
  if (g) {
    let at = g.end;
    while (at > g.start + 1 && lines[at - 1].trim() === "") at--;
    lines.splice(at, 0, ...bullet(prompt));
    return lines.join(eol);
  }
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length) lines.push("");
  lines.push(`${"#".repeat(level)} ${title}`, ...bullet(prompt), "");
  return lines.join(eol);
}

// Prompt text as typed into a terminal: leading list numbers/bullets removed from each line.
export function plain(text) {
  return text.split("\n").map((l) => l.replace(/^\s*(?:\d+[.)]|[-*+])\s+/, "")).join("\n").trim();
}
