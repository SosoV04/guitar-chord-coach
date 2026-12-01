// A full guitar neck drawn as SVG, used to show exactly which string and fret to play.
// Strings are indexed low to high like chords.js: 0 = low E ... 5 = high e.

export const OPEN_MIDI = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4
export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const STRING_SHORT = ["E", "A", "D", "G", "B", "e"];
export const STRING_LONG = ["low E", "A", "D", "G", "B", "high e"];
const FINGER_NAMES = ["", "index", "middle", "ring", "pinky"];

export const noteAt = (s, f) => NOTE_NAMES[(OPEN_MIDI[s] + f) % 12];
export const midiAt = (s, f) => OPEN_MIDI[s] + f;
const isNatural = (name) => name.length === 1;
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || "th");

// Geometry (viewBox units). Frets get a little narrower up the neck, like a real guitar.
const LEFT = 78;      // x of the nut
const TOP = 22;       // y of the top string
const GAP = 32;       // distance between strings
const FIRST = 76;     // width of fret 1
const TAPER = 0.965;

function fretWires(count) {
  const xs = [LEFT];
  let w = FIRST;
  for (let f = 1; f <= count; f++) { xs.push(xs[f - 1] + w); w *= TAPER; }
  return xs;
}

/**
 * opts:
 *  frets      number of frets to draw (default 12)
 *  chord      { frets, fingers, barre } from chords.js – drawn as the main highlight
 *  ghost      same shape, drawn faintly (e.g. the next chord)
 *  marks      [{ s, f, cls, text }] extra dots (single notes, quiz answers, "show all Cs")
 *  labels     "off" | "natural" | "all" – note names on every fret
 *  flip       false: high e on top (like tab). true: low E on top (like looking down at your guitar)
 */
export function fretboardSVG({ frets = 12, chord = null, ghost = null, marks = [], labels = "off", flip = false } = {}) {
  const used = [chord, ghost].filter(Boolean).flatMap((c) => c.frets).concat(marks.map((m) => m.f));
  frets = Math.max(frets, ...used.map((f) => f + 1));
  const xs = fretWires(frets);
  const W = xs[frets] + 14;
  const H = TOP + GAP * 5 + 40;
  const row = (s) => (flip ? s : 5 - s);
  const y = (s) => TOP + row(s) * GAP;
  const cx = (f) => (f === 0 ? LEFT - 22 : (xs[f - 1] + xs[f]) / 2);
  const R = 12.5;

  let o = `<svg class="fretboard" viewBox="0 0 ${W} ${H}" role="img" aria-label="Guitar neck">`;
  // wood
  o += `<rect x="${LEFT}" y="${TOP - 14}" width="${xs[frets] - LEFT}" height="${GAP * 5 + 28}" class="fb-wood" rx="3"/>`;
  // inlay dots
  const midY = TOP + GAP * 2.5;
  for (const f of [3, 5, 7, 9, 15, 17, 19, 21]) if (f <= frets) o += `<circle cx="${cx(f)}" cy="${midY}" r="6" class="fb-inlay"/>`;
  if (frets >= 12) for (const dy of [-GAP, GAP]) o += `<circle cx="${cx(12)}" cy="${midY + dy}" r="6" class="fb-inlay"/>`;
  // frets + nut
  for (let f = 1; f <= frets; f++) o += `<line x1="${xs[f]}" y1="${TOP - 14}" x2="${xs[f]}" y2="${TOP + GAP * 5 + 14}" class="fb-fret"/>`;
  o += `<rect x="${LEFT - 5}" y="${TOP - 14}" width="7" height="${GAP * 5 + 28}" class="fb-nut" rx="2"/>`;
  // fret numbers
  for (let f = 1; f <= frets; f++) {
    o += `<text x="${cx(f)}" y="${H - 8}" class="fb-num${[3, 5, 7, 9, 12, 15].includes(f) ? " strong" : ""}" text-anchor="middle">${f}</text>`;
  }
  o += `<text x="${cx(0)}" y="${H - 8}" class="fb-num" text-anchor="middle">open</text>`;

  const muted = new Set();
  (chord?.frets ?? []).forEach((f, s) => { if (f < 0) muted.add(s); });

  // strings (thicker for the low ones) + their names
  for (let s = 0; s < 6; s++) {
    o += `<line x1="${LEFT - 40}" y1="${y(s)}" x2="${xs[frets] + 6}" y2="${y(s)}" class="fb-string${muted.has(s) ? " muted" : ""}" stroke-width="${(3.4 - s * 0.45).toFixed(2)}"/>`;
    o += `<text x="10" y="${y(s) + 5}" class="fb-sname">${STRING_SHORT[s]}</text>`;
  }

  // note-name labels on every position
  const hot = new Set();
  (chord?.frets ?? []).forEach((f, s) => { if (f >= 0) hot.add(`${s}:${f}`); });
  marks.forEach((m) => hot.add(`${m.s}:${m.f}`));
  if (labels !== "off") {
    for (let s = 0; s < 6; s++) for (let f = 0; f <= frets; f++) {
      const n = noteAt(s, f);
      if (hot.has(`${s}:${f}`) || (labels === "natural" && !isNatural(n))) continue;
      o += `<g class="fb-label"><circle cx="${cx(f)}" cy="${y(s)}" r="10"/><text x="${cx(f)}" y="${y(s) + 4}" text-anchor="middle">${n}</text></g>`;
    }
  }

  // next chord, faint
  if (ghost) ghost.frets.forEach((f, s) => {
    if (f > 0 && !hot.has(`${s}:${f}`)) o += `<circle cx="${cx(f)}" cy="${y(s)}" r="${R}" class="fb-ghost"/>`;
  });

  // the chord to play now
  if (chord) {
    if (chord.barre) {
      const { fret, from, to } = chord.barre;
      const [y1, y2] = [y(from), y(to)].sort((a, b) => a - b);
      o += `<rect x="${cx(fret) - R}" y="${y1 - R}" width="${R * 2}" height="${y2 - y1 + R * 2}" rx="${R}" class="fb-barre"/>`;
    }
    chord.frets.forEach((f, s) => {
      if (f < 0) {
        o += `<g class="fb-x"><circle cx="${cx(0)}" cy="${y(s)}" r="${R}"/><text x="${cx(0)}" y="${y(s) + 5}" text-anchor="middle">✕</text></g>`;
        return;
      }
      const text = labels !== "off" ? noteAt(s, f) : f === 0 ? "0" : (chord.fingers?.[s] || "");
      o += `<g class="fb-dot${f === 0 ? " open" : ""}"><circle cx="${cx(f)}" cy="${y(s)}" r="${R}"/><text x="${cx(f)}" y="${y(s) + 5}" text-anchor="middle">${text}</text></g>`;
    });
  }

  for (const m of marks) {
    o += `<g class="fb-dot ${m.cls ?? ""}"><circle cx="${cx(m.f)}" cy="${y(m.s)}" r="${R}"/><text x="${cx(m.f)}" y="${y(m.s) + 5}" text-anchor="middle">${m.text ?? noteAt(m.s, m.f)}</text></g>`;
  }

  // invisible tap targets, one per string/fret
  for (let s = 0; s < 6; s++) for (let f = 0; f <= frets; f++) {
    const x1 = f === 0 ? LEFT - 44 : xs[f - 1];
    const x2 = f === 0 ? LEFT : xs[f];
    o += `<rect x="${x1}" y="${y(s) - GAP / 2}" width="${x2 - x1}" height="${GAP}" class="fb-hit" data-s="${s}" data-f="${f}"><title>${STRING_LONG[s]} string, ${f ? `fret ${f}` : "open"}: ${noteAt(s, f)}</title></rect>`;
  }
  return o + `</svg>`;
}

// Where on the drawing a fret is, as a fraction of the width (used to scroll it into view).
export function fretPosition(f, frets = 12) {
  const xs = fretWires(Math.max(frets, f + 1));
  return (f === 0 ? LEFT - 22 : (xs[f - 1] + xs[f]) / 2) / (xs[xs.length - 1] + 14);
}

// Plain-words instructions, e.g. "A string: 3rd fret (C), ring finger".
export function describeChord(chord) {
  return [5, 4, 3, 2, 1, 0].map((s) => {
    const f = chord.frets[s];
    const name = `<b>${STRING_LONG[s]}</b> string`;
    if (f < 0) return `<li class="skip">${name}: don't play it</li>`;
    if (f === 0) return `<li>${name}: play it open (${noteAt(s, 0)})</li>`;
    const finger = FINGER_NAMES[chord.fingers?.[s] ?? 0];
    const barre = chord.barre && f === chord.barre.fret && s >= chord.barre.from && s <= chord.barre.to;
    return `<li>${name}: ${ordinal(f)} fret (${noteAt(s, f)})${finger ? `, ${finger} finger` : ""}${barre ? " (barre)" : ""}</li>`;
  }).join("");
}

export function describeNote(s, f) {
  return `<b>${STRING_LONG[s]}</b> string, ${f ? `${ordinal(f)} fret` : "open"}`;
}
