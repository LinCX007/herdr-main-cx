// The bar's own tab order, so switching space never moves a tab.
// A tab keeps its slot while it exists, shown or not; new ones go last.
export function stableOrder(saved, shownIds, liveIds) {
  const live = new Set(liveIds);
  const kept = saved.filter(id => live.has(id));
  return [...kept, ...shownIds.filter(id => !kept.includes(id))];
}

// Drop `from` onto `to`: it takes that tab's place.
export function moveTab(order, from, to) {
  const at = order.indexOf(to);
  if (at < 0 || !order.includes(from)) return order;
  const next = order.filter(id => id !== from);
  next.splice(at, 0, from);
  return next;
}
