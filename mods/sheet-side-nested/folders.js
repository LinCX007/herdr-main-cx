// Folder containers for the spaces list, ported from the spaces-sidebar mod. One level of named,
// foldable groups, kept in the same shared "space.folders" as spaces-sidebar (see model.js).
// This file holds the glue: dialogs, the folder menu, and "new space in a folder".

import { openOverlay, run, setShared, shared, spaces } from "herdr";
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
export function newSpaceIn(f) {
  setShared(PENDING, { folder: f.id, at: Date.now(), known: spaces().map((s) => s.id) });
  run("space.new", { machine: f.on ?? "" });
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
