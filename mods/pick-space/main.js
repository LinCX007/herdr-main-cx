// New space with a folder picker. Bound to ctrl-shift-n via keys.json ("mod.open:pick-space").
// Opens as a tiny overlay, shows the system folder dialog, then runs space.new { folder }.
// Cancel in the dialog = no space is created.
import { View, div } from "gpui-kit";
import { run, props, closeOverlay, pickFolder, notify } from "herdr";

export default class PickSpace extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => {
      let folder = null;
      try {
        folder = await pickFolder({ prompt: "Select a folder for the new space" });
      } catch (e) {
        notify({ title: "New space", body: String(e), level: "error" });
      }
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
      if (folder) run("space.new", { folder });
    });
  }

  render() {
    return div().size_full();
  }
}
