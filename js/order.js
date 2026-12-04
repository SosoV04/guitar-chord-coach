// The order you've dragged your songs into on the My songs tab.
// Stored on this device and synced as one extra row ("__order__") in the songs table,
// so the same order shows up on your phone and computer. The newest change to the order wins.
const KEY = "song-order";
export const ORDER_ID = "__order__";

export function getOrder() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY));
    if (o && Array.isArray(o.ids)) return { ids: o.ids, updatedAt: o.updatedAt ?? 0 };
  } catch { /* ignore */ }
  return { ids: [], updatedAt: 0 };
}

// Saves a new order. Songs this device doesn't know about yet (still syncing in) keep their place at the end.
export function setOrder(ids, updatedAt = Date.now()) {
  const keep = getOrder().ids.filter((id) => !ids.includes(id));
  const order = { ids: [...ids, ...keep], updatedAt };
  try { localStorage.setItem(KEY, JSON.stringify(order)); } catch { /* ignore */ }
  document.dispatchEvent(new Event("song-order-changed"));
  return order;
}

// Used when the order arrives from your other device: take it as is.
export function replaceOrder(ids, updatedAt) {
  try { localStorage.setItem(KEY, JSON.stringify({ ids, updatedAt })); } catch { /* ignore */ }
  document.dispatchEvent(new Event("song-order-changed"));
}

// Songs you've placed keep your order. Songs added since then go on top, newest first.
export function sortSongs(songs) {
  const pos = new Map(getOrder().ids.map((id, i) => [id, i]));
  return [...songs].sort((a, b) => {
    const pa = pos.get(a.id), pb = pos.get(b.id);
    if (pa === undefined && pb === undefined) return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    return pa - pb;
  });
}
