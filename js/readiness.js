// Can a song be played in the game yet? It needs its chords/notes for the whole song:
// from an imported tab, from reading an uploaded video's soundtrack, or from listening to
// a YouTube video all the way through.

// Merges the listened-to stretches [[from, to], ...] and returns how many seconds they cover.
export function heardSeconds(song) {
  const h = [...(song.heard ?? [])].sort((a, b) => a[0] - b[0]);
  let total = 0, end = -Infinity;
  for (const [a, b] of h) {
    const from = Math.max(a, end);
    if (b > from) total += b - from;
    end = Math.max(end, b);
  }
  return total;
}

// 0-1, or null when we don't know (older songs saved before this was tracked)
export function coverage(song) {
  if (!song.duration || !song.heard) return null;
  return Math.min(1, heardSeconds(song) / Math.max(1, song.duration - 2));
}

export function readiness(song) {
  if (!song) return { state: "empty", text: "Pick a song first." };
  if (song.tab) return { state: "ready", text: "Ready to play: uses the tab you imported." };
  if (!song.chords?.length) {
    return { state: "empty", text: "This song needs its chords or a tab before you can play it here." };
  }
  const c = coverage(song);
  if (c === null || c >= 0.9) return { state: "ready", text: "Ready to play." };
  return {
    state: "partial", pct: Math.round(c * 100),
    text: `Only ${Math.round(c * 100)}% of this song has been captured so far, so the game will stop where the chords run out.`,
  };
}
