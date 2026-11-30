// Draws a chord diagram as an inline SVG string.
// Reused by the chord library, the drill and (later) the play-along view.

const STRINGS = 6;
const FRETS_SHOWN = 4;

export function chordSVG(chord, { size = 160, showFingers = true } = {}) {
  const w = size;
  const h = size * 1.2;
  const padX = w * 0.16;
  const top = h * 0.2;
  const bottom = h * 0.06;
  const gridW = w - padX * 2;
  const gridH = h - top - bottom;
  const sx = gridW / (STRINGS - 1);
  const fy = gridH / FRETS_SHOWN;
  const dotR = Math.min(sx, fy) * 0.36;

  const played = chord.frets.filter((f) => f > 0);
  const maxFret = played.length ? Math.max(...played) : 0;
  const minFret = played.length ? Math.min(...played) : 0;
  const startFret = maxFret > FRETS_SHOWN ? minFret : 1;

  const x = (s) => padX + s * sx;
  const yMid = (fret) => top + (fret - startFret + 0.5) * fy;

  let out = `<svg class="diagram" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${chord.name} chord diagram">`;

  // nut or starting fret label
  if (startFret === 1) {
    out += `<rect x="${x(0) - 1}" y="${top - 4}" width="${gridW + 2}" height="5" class="nut"/>`;
  } else {
    out += `<text x="${padX - 8}" y="${top + fy * 0.62}" class="fretnum" text-anchor="end">${startFret}fr</text>`;
  }

  for (let f = 0; f <= FRETS_SHOWN; f++) {
    const y = top + f * fy;
    out += `<line x1="${x(0)}" y1="${y}" x2="${x(STRINGS - 1)}" y2="${y}" class="fret"/>`;
  }
  for (let s = 0; s < STRINGS; s++) {
    out += `<line x1="${x(s)}" y1="${top}" x2="${x(s)}" y2="${top + gridH}" class="string"/>`;
  }

  // open / muted markers above the nut
  chord.frets.forEach((f, s) => {
    const cy = top - fy * 0.45;
    if (f === 0) {
      out += `<circle cx="${x(s)}" cy="${cy}" r="${dotR * 0.6}" class="open"/>`;
    } else if (f < 0) {
      const d = dotR * 0.55;
      out += `<path d="M${x(s) - d} ${cy - d}L${x(s) + d} ${cy + d}M${x(s) + d} ${cy - d}L${x(s) - d} ${cy + d}" class="mute"/>`;
    }
  });

  // barre
  if (chord.barre) {
    const { fret, from, to } = chord.barre;
    const y = yMid(fret);
    out += `<rect x="${x(from) - dotR}" y="${y - dotR}" width="${x(to) - x(from) + dotR * 2}" height="${dotR * 2}" rx="${dotR}" class="dot"/>`;
  }

  // finger dots
  chord.frets.forEach((f, s) => {
    if (f <= 0) return;
    const inBarre = chord.barre && f === chord.barre.fret && s >= chord.barre.from && s <= chord.barre.to;
    const cy = yMid(f);
    if (!inBarre) out += `<circle cx="${x(s)}" cy="${cy}" r="${dotR}" class="dot"/>`;
    const finger = chord.fingers?.[s];
    if (showFingers && finger && (!inBarre || s === chord.barre.to)) {
      out += `<text x="${x(s)}" y="${cy + dotR * 0.42}" class="finger" text-anchor="middle" font-size="${dotR * 1.35}">${finger}</text>`;
    }
  });

  out += `</svg>`;
  return out;
}
