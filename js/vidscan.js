// Reading a riff out of a video: the pure parts (no browser needed, tested in test/vidscan.test.mjs).
// The browser side (grabbing frames, the hand tracker, OCR, the buttons) is in vidwatch.js.
//
// Three things in a guitar video say what's played, and each is good at a different part:
// 1. The sound says WHICH notes (pitches) are played and WHEN, very precisely.
// 2. The fretting hand says WHERE on the neck. The same note can be played in up to five places
//    (an E on the 2nd string's 5th fret is also the open high e); the sound can't tell them
//    apart, but the hand can: it's either down near the nut or up around fret 5.
//    A hand tracker (MediaPipe Hand Landmarker, a small neural network) finds the fingertips in
//    each frame, and four taps on the neck (two at the nut, two at a fret) turn picture positions
//    into string and fret numbers.
// 3. The tab drawn on screen (if the video has one) is the answer key. It's read with OCR, and
//    what the sound and the fingers found is checked against it.
import { fft } from "./chordtrack.js";
import { onsets } from "./align.js";

export const OPEN_MIDI = [40, 45, 50, 55, 59, 64]; // low E .. high e
const LO = 38, HI = 100;
const HARM = [0, 12, 19, 24, 28, 31];
const HARM_W = [1, 0.8, 0.6, 0.5, 0.4, 0.3];
const MAX_FRET = 19;

// ---------- the neck: picture position -> string and fret ----------
// Where fret f sits along the string, as a fraction of the string's length from the nut.
export const fretX = (f) => 1 - Math.pow(2, -f / 12);
export const fretAt = (x) => -12 * Math.log2(Math.max(1e-6, 1 - x));

// The 3x3 matrix taking 4 points `src` to 4 points `dst` (perspective, like a photo of a plane).
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyH(H, [x, y]) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// taps: four picture points { lowA, highA, lowB, highB }: the thickest and thinnest string at
// fret A (0 = the nut), then at fret B. Returns a function picture point -> { s, f } where s is
// the string (0 = low E .. 5 = high e, fractional) and f the position along the neck in frets
// (fractional: 4.6 is between the 4th and 5th fret wires).
export function neckMapper({ lowA, highA, lowB, highB, fretA = 0, fretB = 12 }) {
  const a = fretX(fretA), b = fretX(fretB);
  const H = homography([lowA, highA, lowB, highB], [[a, 0], [a, 5], [b, 0], [b, 5]]);
  if (!H) return null;
  return (p) => {
    const [x, s] = applyH(H, p);
    return { s, f: x >= 1 ? 99 : fretAt(x) };
  };
}

// A fingertip pressing between fret wires f-1 and f plays fret f. Fingers sit just behind the
// wire, sometimes a touch over it.
export const fretUnder = (f) => Math.max(1, Math.ceil(f - 0.15));

// Fingertips of the fretting hand that are on the neck, as { s, fret }.
// hands: arrays of 21 picture points (MediaPipe hand landmarks); tips are 8, 12, 16, 20.
export function fingersOnNeck(hands, toNeck) {
  let best = null;
  for (const lm of hands) {
    const tips = [8, 12, 16, 20].map((i) => toNeck(lm[i]))
      .filter((p) => p.s > -0.8 && p.s < 5.8 && p.f > -0.5 && p.f < MAX_FRET + 2);
    if (!best || tips.length > best.length) best = tips;
  }
  return (best ?? []).map((p) => ({ s: p.s, f: p.f, fret: fretUnder(p.f) }));
}

// ---------- the sound: which notes, and when ----------
function toRate(mono, sr) {
  if (sr < 30000) return { x: mono, sr };
  const k = Math.round(sr / 22050);
  const x = new Float32Array(Math.floor(mono.length / k));
  for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += mono[i * k + j]; x[i] = s / k; }
  return { x, sr: sr / k };
}

const N = 4096;
function semis(x, sr, start, win, re, im) {
  for (let i = 0; i < N; i++) { const j = start + i; re[i] = (j >= 0 && j < x.length ? x[j] : 0) * win[i]; im[i] = 0; }
  fft(re, im);
  const binHz = sr / N;
  const S = new Float32Array(HI - LO + 1);
  for (let m = LO; m <= HI; m++) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    const a = Math.max(1, Math.floor((f * Math.pow(2, -0.45 / 12)) / binHz));
    const b = Math.max(a, Math.min(N / 2 - 1, Math.ceil((f * Math.pow(2, 0.45 / 12)) / binHz)));
    let p = 0;
    for (let i = a; i <= b; i++) { const v = re[i] * re[i] + im[i] * im[i]; if (v > p) p = v; }
    S[m - LO] = Math.sqrt(p);
  }
  return S;
}

// How much each note (with its overtones) is sounding, from a semitone spectrum.
// The note's own pitch must be there too, so the octave below a note doesn't win.
function salience(L) {
  const sal = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) {
    if (i + LO < 40) continue; // below the low E
    let s = 0;
    HARM.forEach((h, k) => { if (i + h < L.length) s += HARM_W[k] * L[i + h]; });
    sal[i] = s * Math.min(1, L[i] / 0.5);
  }
  return sal;
}

// Every picked note in the recording: [{ t, midi: [main, (second)], v }], between from and to.
// Notes that were already ringing before the pick don't count again: only what got louder.
export function hearNotes(mono, sr0, { from = 0, to = Infinity } = {}) {
  const { x, sr } = toRate(mono, sr0);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float32Array(N), im = new Float32Array(N);
  const on = onsets(x, sr).filter((o) => o.t >= from && o.t <= to);
  // loudness gate: picks far quieter than the playing are noise, breath, the room
  const rms = (t) => {
    const a = Math.max(0, Math.round((t + 0.01) * sr)), b = Math.min(x.length, a + Math.round(0.08 * sr));
    let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i];
    return Math.sqrt(e / Math.max(1, b - a));
  };
  const levels = on.map((o) => rms(o.t)).sort((a, b) => a - b);
  const loud = levels[Math.floor(levels.length * 0.9)] || 1;
  const out = [];
  let lastT = -1;
  for (const o of on) {
    if (o.t - lastT < 0.06) continue;
    if (rms(o.t) < loud * 0.12) continue;
    const after = semis(x, sr, Math.round((o.t + 0.015) * sr), win, re, im);
    const before = semis(x, sr, Math.round((o.t - 0.01) * sr) - N, win, re, im);
    let max = 0;
    for (const v of after) if (v > max) max = v;
    if (!max) continue;
    const L = new Float32Array(after.length);
    for (let i = 0; i < L.length; i++) {
      // what got louder counts most; a note picked again while it still rings keeps some weight
      const gain = Math.max(after[i] - 0.8 * before[i], 0.3 * after[i]);
      L[i] = Math.log1p((20 * gain) / max);
    }
    const sal = salience(L);
    let i1 = -1;
    for (let i = 0; i < sal.length; i++) if (i1 < 0 || sal[i] > sal[i1]) i1 = i;
    if (i1 < 0 || sal[i1] < 0.6) continue;
    // On guitars (and through small speakers) a note's 2nd or 3rd overtone is often louder than
    // the note itself, so the strongest "note" is often an octave too high. A picked note has
    // nothing new below its own pitch, so the note is the lowest strong, new peak that has
    // overtones above it.
    let Lmax = 0;
    for (const v of L) if (v > Lmax) Lmax = v;
    for (let c = 40 - LO; c < i1; c++) {
      // (low notes share FFT bins with their neighbours, so "a peak" allows a near-tie)
      if (L[c] < 0.45 * Lmax || L[c] < 0.97 * L[c - 1] || L[c] < 0.97 * (L[c + 1] ?? 0)) continue;
      // the octave below a note shares its even overtones; only the real note has the odd ones
      // (an octave + fifth, two octaves + a third above it)
      if (Math.max(L[c + 19] ?? 0, L[c + 28] ?? 0) < 0.3 * Lmax) continue;
      if (after[c] < 1.2 * before[c]) continue; // still ringing from before, not just picked
      if (sal[c] < 0.5 * sal[i1]) continue;
      i1 = c;
      break;
    }
    const midi = [i1 + LO];
    // a second note at the same time (a double stop), if it's strong and not just an overtone
    let i2 = -1;
    for (let i = 0; i < sal.length; i++) {
      const d = i - i1;
      if (Math.abs(d) < 2 || HARM.includes(d) || HARM.includes(-d)) continue;
      if (sal[i] < sal[i - 1] || sal[i] < (sal[i + 1] ?? 0)) continue;
      if (i2 < 0 || sal[i] > sal[i2]) i2 = i;
    }
    if (i2 >= 0 && sal[i2] > 0.85 * sal[i1] && after[i2] > 1.3 * before[i2]) midi.push(i2 + LO);
    out.push({ t: Math.round(o.t * 1000) / 1000, midi, v: sal[i1] });
    lastT = o.t;
  }
  return out;
}

// ---------- putting each note on the neck ----------
// Where a note can be played: [{ s, f }].
export function placesFor(midi) {
  const out = [];
  for (let s = 0; s < 6; s++) { const f = midi - OPEN_MIDI[s]; if (f >= 0 && f <= MAX_FRET) out.push({ s, f }); }
  return out;
}

// How well a place fits the fingertips seen at that moment (lower is better).
function handCost({ s, f }, tips) {
  if (!tips?.length) return 0.06 * f; // no hand seen: lower frets are a little more likely
  if (f === 0) {
    // an open string: fine, unless a finger is pressing that very string
    const covered = tips.some((p) => Math.abs(p.s - s) < 0.45 && p.fret <= 5);
    return covered ? 2.2 : 0.7;
  }
  let best = 9;
  for (const p of tips) best = Math.min(best, Math.abs(p.fret - f) + 0.7 * Math.max(0, Math.abs(p.s - s) - 0.4));
  return Math.min(best, 5);
}

// The hand moves as little as it can: up to 4 frets apart is one hand position.
function moveCost(a, b) {
  if (a.f === 0 || b.f === 0) return 0.1;
  return 0.45 * Math.max(0, Math.abs(a.f - b.f) - 3) + 0.05 * Math.abs(a.s - b.s);
}

// notes: hearNotes() output. tipsAt(t): fingertips at that moment (or null).
// Returns [{ t, s, f, midi }], one per heard note (two for a double stop).
export function placeNotes(notes, tipsAt = () => null) {
  if (!notes.length) return [];
  const opts = notes.map((n) => placesFor(n.midi[0]));
  const tips = notes.map((n) => tipsAt(n.t));
  // Viterbi over every note's possible places
  let cost = opts[0].map((o) => handCost(o, tips[0]));
  const back = [opts[0].map(() => -1)];
  for (let k = 1; k < notes.length; k++) {
    const next = [], bk = [];
    for (const o of opts[k]) {
      let best = Infinity, arg = 0;
      opts[k - 1].forEach((p, j) => { const c = cost[j] + moveCost(p, o); if (c < best) { best = c; arg = j; } });
      next.push(best + handCost(o, tips[k]));
      bk.push(arg);
    }
    cost = next;
    back.push(bk);
  }
  let j = cost.indexOf(Math.min(...cost));
  const pick = [];
  for (let k = notes.length - 1; k >= 0; k--) { pick[k] = opts[k][j]; j = back[k][j]; }
  const out = [];
  notes.forEach((n, k) => {
    if (!pick[k]) return;
    out.push({ t: n.t, s: pick[k].s, f: pick[k].f, midi: n.midi[0] });
    if (n.midi[1] !== undefined) {
      // the second note of a double stop: another string, close to the first
      const p = placesFor(n.midi[1]).filter((q) => q.s !== pick[k].s)
        .sort((a, b) => (handCost(a, tips[k]) + Math.abs(a.f - pick[k].f) * 0.3) - (handCost(b, tips[k]) + Math.abs(b.f - pick[k].f) * 0.3))[0];
      if (p) out.push({ t: n.t, s: p.s, f: p.f, midi: n.midi[1] });
    }
  });
  return out;
}

// ---------- writing it out as a text tab ----------
// One column per 1/8 second, so the tab's spacing follows the playing (4 columns = 1 beat
// at 120 bpm when it's imported). Lines are 64 columns long.
export function toTabText(notes, { step = 0.125, width = 64 } = {}) {
  if (!notes.length) return "";
  const t0 = notes[0].t;
  const cols = [];
  let lastCol = -2, lastT = null, lastWide = false;
  for (const n of notes) {
    let c;
    if (lastT !== null && Math.abs(n.t - lastT) < 0.01) c = lastCol; // same moment: same column
    else c = Math.max(Math.round((n.t - t0) / step), lastCol + (lastWide ? 3 : 2));
    if (c !== lastCol) lastWide = false;
    cols.push({ c, s: n.s, f: n.f });
    lastWide ||= n.f >= 10;
    lastCol = c; lastT = n.t;
  }
  const total = Math.ceil((lastCol + 3) / width) * width;
  const rows = Array.from({ length: 6 }, () => Array(total).fill("-"));
  for (const { c, s, f } of cols) {
    const txt = String(f);
    for (let i = 0; i < txt.length; i++) rows[s][c + i] = txt[i];
  }
  const names = ["E", "A", "D", "G", "B", "e"];
  const blocks = [];
  for (let a = 0; a < total; a += width) {
    blocks.push([5, 4, 3, 2, 1, 0].map((s) => `${names[s]}|${rows[s].slice(a, a + width).join("")}|`).join("\n"));
  }
  return blocks.join("\n\n");
}

// ---------- the tab drawn on screen ----------
// gray: Uint8Array of a w x h picture (the box around the on-screen tab).
// Finds each set of six evenly spaced string lines. Returns [{ ys: [6 line centres, top first],
// gap, thick, bg }] top to bottom.
export function findStaffs(gray, w, h) {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[v]++;
  let acc = 0, bg = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= gray.length / 2) { bg = v; break; } }
  const ink = (v) => Math.abs(v - bg) > 50;
  // rows where most of the width is ink are string lines
  const rowInk = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) if (ink(gray[y * w + x])) n++;
    rowInk[y] = n / w;
  }
  const lines = [];
  for (let y = 0; y < h; y++) {
    if (rowInk[y] < 0.45) continue;
    const last = lines[lines.length - 1];
    if (last && y - last.y1 <= 1) last.y1 = y; else lines.push({ y0: y, y1: y });
  }
  const centres = lines.map((l) => ({ y: (l.y0 + l.y1) / 2, thick: l.y1 - l.y0 + 1 }));
  const staffs = [];
  for (let i = 0; i + 5 < centres.length; i++) {
    const six = centres.slice(i, i + 6);
    const gaps = six.slice(1).map((c, k) => c.y - six[k].y);
    const gap = gaps.reduce((a, b) => a + b, 0) / 5;
    if (gap < 4 || gaps.some((g) => Math.abs(g - gap) > gap * 0.25)) continue;
    staffs.push({ ys: six.map((c) => c.y), gap, thick: Math.max(...six.map((c) => c.thick)), bg });
    i += 5;
  }
  return staffs;
}

// Takes the string lines and bar lines out of the picture so only the numbers are left.
// Long runs of ink along a string line are the line; tall thin runs crossing all six lines are
// bar lines. Returns a new picture: black numbers on white.
export function cleanStaff(gray, w, h, staff) {
  const { ys, gap, thick, bg } = staff;
  const ink = (v) => Math.abs(v - bg) > 50;
  const out = new Uint8Array(w * h).fill(255);
  for (let i = 0; i < gray.length; i++) if (ink(gray[i])) out[i] = 0;
  const maxRun = Math.max(6, gap * 1.1);
  for (const yc of ys) {
    for (let y = Math.floor(yc - thick / 2 - 1); y <= Math.ceil(yc + thick / 2 + 1); y++) {
      if (y < 0 || y >= h) continue;
      let x = 0;
      while (x < w) {
        if (out[y * w + x]) { x++; continue; }
        let e = x;
        while (e < w && !out[y * w + e]) e++;
        if (e - x > maxRun) for (let k = x; k < e; k++) out[y * w + k] = 255;
        x = e;
      }
    }
  }
  // bar lines: a column that's ink from the top line to the bottom line
  const top = Math.max(0, Math.floor(ys[0])), bottom = Math.min(h - 1, Math.ceil(ys[5]));
  for (let x = 0; x < w; x++) {
    let n = 0;
    for (let y = top; y <= bottom; y++) if (ink(gray[y * w + x])) n++;
    if (n <= (bottom - top + 1) * 0.75) continue;
    // the bar line, and any bit of it sticking out past the top and bottom lines
    for (let y = Math.max(0, Math.floor(top - gap * 0.6)); y <= Math.min(h - 1, Math.ceil(bottom + gap * 0.6)); y++) {
      if (!ink(gray[y * w + x])) continue;
      out[y * w + x] = 255;
      if (x > 0) out[y * w + x - 1] = 255;
      if (x < w - 1) out[y * w + x + 1] = 255;
    }
  }
  return out;
}

// symbols: OCR'd digits [{ text, x0, x1, y0, y1 }] (picture coordinates), staff from findStaffs.
// Returns the staff's columns left to right: [{ x, notes: [{ s, f }] }].
export function staffColumns(symbols, staff) {
  const { ys, gap } = staff;
  const digits = [];
  for (const sym of symbols) {
    if (!/^\d+$/.test(sym.text)) continue;
    const yc = (sym.y0 + sym.y1) / 2;
    let r = 0;
    ys.forEach((y, k) => { if (Math.abs(y - yc) < Math.abs(ys[r] - yc)) r = k; });
    if (Math.abs(ys[r] - yc) > gap * 0.55) continue;
    // Tesseract may give "12" as one symbol or two; split into single digits by width
    const n = sym.text.length, w = (sym.x1 - sym.x0) / n;
    for (let i = 0; i < n; i++) digits.push({ d: sym.text[i], x0: sym.x0 + i * w, x1: sym.x0 + (i + 1) * w, s: 5 - r });
  }
  digits.sort((a, b) => a.x0 - b.x0);
  const dw = median(digits.map((d) => d.x1 - d.x0)) || gap * 0.6;
  // join neighbouring digits on the same string into one fret number (1 2 -> 12)
  const nums = [];
  for (const d of digits) {
    const prev = nums.filter((n) => n.s === d.s).pop();
    if (prev && prev.text.length === 1 && d.x0 - prev.x1 < dw * 0.45 && Number(prev.text + d.d) <= 24) {
      prev.text += d.d; prev.x1 = d.x1;
    } else nums.push({ text: d.d, x0: d.x0, x1: d.x1, s: d.s });
  }
  // numbers stacked above each other are played together
  const cols = [];
  for (const n of nums.sort((a, b) => (a.x0 + a.x1) - (b.x0 + b.x1))) {
    const x = (n.x0 + n.x1) / 2;
    const col = cols.find((c) => Math.abs(c.x - x) < dw * 0.7);
    const note = { s: n.s, f: Number(n.text) };
    if (col && !col.notes.some((m) => m.s === note.s)) col.notes.push(note);
    else cols.push({ x, notes: [note] });
  }
  cols.forEach((c) => c.notes.sort((a, b) => a.s - b.s));
  return cols.sort((a, b) => a.x - b.x);
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

const colKey = (c) => c.notes.map((n) => `${n.s}:${n.f}`).join(",");

// Every screen of tab read during the video, in order, becomes one tab. A screen that's the
// same as the last one (the cursor moved, nothing else) is skipped; a tab that scrolls along
// overlaps the last screen, so only the new part is added.
export function mergeScreens(screens) {
  const out = [];
  let last = null;
  for (const cols of screens) {
    const keys = cols.map(colKey);
    if (!keys.length) continue;
    const sig = keys.join("|");
    if (sig === last) continue;
    last = sig;
    // longest overlap between the end of what we have and the start of this screen
    let k = Math.min(out.length, keys.length);
    for (; k > 0; k--) {
      let ok = true;
      for (let i = 0; i < k && ok; i++) ok = colKey(out[out.length - k + i]) === keys[i];
      if (ok) break;
    }
    if (k < 3 && k < keys.length) k = 0; // a tiny overlap is probably a coincidence (riffs repeat)
    out.push(...cols.slice(k));
  }
  return out;
}

// Columns -> text tab (one column of space between notes, wider after two-digit frets).
export function columnsToText(cols, width = 64) {
  const notes = [];
  let t = 0;
  for (const c of cols) {
    for (const n of c.notes) notes.push({ t, s: n.s, f: n.f });
    t += c.notes.some((n) => n.f >= 10) ? 0.375 : 0.25;
  }
  return toTabText(notes, { step: 0.125, width });
}

// ---------- checking one against the other ----------
// a: what the sound and fingers found, b: the on-screen tab (the answer key); both [{ s, f }]
// in playing order. Lines them up (some notes may be missing from either) and counts how many
// of the tab's notes were found with the same pitch, and in the same place on the neck.
export function compareNotes(a, b) {
  const pa = a.map((n) => OPEN_MIDI[n.s] + n.f), pb = b.map((n) => OPEN_MIDI[n.s] + n.f);
  const n = pa.length, m = pb.length;
  const S = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 1; i <= n; i++) S[i][0] = -i * 0.6;
  for (let j = 1; j <= m; j++) S[0][j] = -j * 0.6;
  const score = (i, j) => (pa[i] === pb[j] ? 2 : Math.abs(pa[i] - pb[j]) === 12 ? 0.5 : -1);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    S[i][j] = Math.max(S[i - 1][j - 1] + score(i - 1, j - 1), S[i - 1][j] - 0.6, S[i][j - 1] - 0.6);
  }
  let i = n, j = m, pitch = 0, place = 0;
  const wrong = [];
  while (i > 0 && j > 0) {
    if (S[i][j] === S[i - 1][j - 1] + score(i - 1, j - 1)) {
      if (pa[i - 1] === pb[j - 1]) {
        pitch++;
        if (a[i - 1].s === b[j - 1].s) place++;
      } else wrong.push(j - 1);
      i--; j--;
    } else if (S[i][j] === S[i - 1][j] - 0.6) i--;
    else j--;
  }
  return { pitch, place, total: m, found: n, wrong: wrong.reverse() };
}
