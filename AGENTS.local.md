## Issues tab: the `tickets` mod (main-cx layout)
- `mods/tickets` replaces `branch-issue` in the block `issues` of `layouts/main-cx.json`
  (backup: `.backup/tickets-merge/`; `branch-issue` stays installed for switching back).
- `node ~/.config/herdr-app/mods/tickets/store.mjs list|add|sync|publish --dir <folder>`
  is the way for agents to read or add tickets. Tests: `node --test mods/tickets/store.test.mjs`.

## Top tab bar (`mods/my-tabs`)
- Tabs keep a fixed order (`shared("tab_order")`, logic in `order.js`); switching space must never move a tab.
  Dragging is the only reorder. Test: copy `order.js` to `.temp/tab-order/order.mjs`, then `node --test .temp/tab-order/order.test.mjs`.

## Two computers
- This folder is a git working tree of the private repo `LinCX007/herdr-main-cx`; sync with `sync/sync.ps1`.
- A new personal mod needs a `!/mods/<name>/` line in `.gitignore`, or the other computer never gets it.
