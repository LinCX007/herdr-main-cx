// Moves terminals beside the focused pane. terminal.keep right after terminal.park is lost (the
// terminal ends up in no tab), so each step waits until the app shows the one before it.
import { run, panes, notify } from "herdr";

const STEP = 500;
const SETTLE = 1500;
const TRIES = 10;
const shown = (terminal) => panes().some((p) => p.terminal === terminal);

function until(cx, test, then, fail, left = TRIES) {
  if (test()) return then(cx);
  if (!left) return fail(cx);
  cx.timer.after(STEP, (cx) => until(cx, test, then, fail, left - 1));
}

export function move(cx, terminals, place, done) {
  const [terminal, ...rest] = terminals;
  if (!terminal) return done(cx);
  const lost = (cx) => {
    run("terminal.keep", { terminal }); // no place: a tab of its own
    notify({ title: "Merge failed", body: `${terminal} was put in a new tab.`, level: "error" });
    done(cx);
  };
  run("terminal.park", { terminal });
  until(cx, () => !shown(terminal), (cx) => cx.timer.after(SETTLE, (cx) => {
    run("terminal.keep", { terminal, place });
    cx.timer.after(SETTLE, (cx) => until(cx, () => shown(terminal), (cx) => move(cx, rest, place, done), lost));
  }), lost);
}
