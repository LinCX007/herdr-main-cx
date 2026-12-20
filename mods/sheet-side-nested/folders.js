// Folder containers for the spaces list, ported from the spaces-sidebar mod. One level of named,
// foldable groups, kept in the same shared "space.folders" as spaces-sidebar (see model.js).
// This file holds the glue: dialogs, the folder menu, and "new space in a folder".

import { notify, openOverlay, pickFolder, run, setShared, shared, spaces } from "herdr";
import * as model from "./model.js";

const MOD = "sheet-side-nested";
const PENDING = "sheet.folder.pending";
const PENDING_MS = 8000;

// Opens the name dialog: { title, value?, folder? (rename), around? (space to put in the new one), on? }.
export function naming(p) {
  openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 196, props: { naming: p } });
}

export function openFolderMenu(f) {
  openOverlay({ mod: MOD, kind: "popup", width: 216, height: 140, props: { menu: "folder", folder: f.id } });
}

// Loads the model, lets `fn` change it, writes it back when it really changed.
export function change(fn) {
  const m = model.load();
  fn(m);
  model.save(m);
}

// A new space on the folder's machine; the next space to show up there is filed into the folder.
// On this computer the system folder picker asks which folder the space opens in (as ctrl-shift-n
// does); cancelling makes nothing. The picker is local only, so another machine keeps its default.
export function newSpaceIn(f) {
  const file = (folder) => {
    setShared(PENDING, { folder: f.id, at: Date.now(), known: spaces().map((s) => s.id) });
    run("space.new", folder ? { folder } : { machine: f.on ?? "" });
  };
  if (f.on) return file(null);
  pickFolder({ prompt: "Select a folder for the new space" })
    .then((folder) => { if (folder) file(folder); })
    .catch((e) => notify({ title: "New space", body: String(e), level: "error" }));
}

// A new space from a plain "+": on this computer the system folder picker asks which folder it
// opens in (cancel makes nothing); another machine keeps its default shell folder.
export function newSpacePicked(machine) {
  if (machine) return run("space.new", { machine });
  pickFolder({ prompt: "Select a folder for the new space" })
    .then((folder) => { if (folder) run("space.new", { folder, machine: "" }); })
    .catch((e) => notify({ title: "New space", body: String(e), level: "error" }));
}

// The folder a just-made space was asked for, if it is still fresh and fits.
export function pendingFolder(m, id) {
  const p = shared(PENDING);
  if (!p || Date.now() - p.at > PENDING_MS) return null;
  if ((p.known ?? []).includes(id)) return null;
  const f = model.folder(m, p.folder);
  return f && f.on === model.machineOf(id) ? f : null;
}

export const clearPending = () => { if (shared(PENDING)) setShared(PENDING, null); };
