// Checks reading a riff from a video, with a simulated video:
// - a riff played on a simulated guitar (the sound), with a tempo that wanders and a little talk
// - the fretting hand's fingertips, seen through a tilted camera with some wobble (the fingers)
// - an on-screen tab, drawn as a picture, read screen by screen (the answer key)
// Run: node test/vidscan.test.mjs
import assert from "assert";
import { neckMapper, fingersOnNeck, hearNotes, placeNotes, toTabText, findStaffs, cleanStaff, staffColumns,
  mergeScreens, columnsToText, compareNotes, homography, applyH, fretX, OPEN_MIDI } from "../js/vidscan.js";
import { parseTextTab } from "../js/tab.js";

let seed = Number(process.env.SEED || 11);
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const SR = 22050;
function pluck(buf, t, midi, amp = 0.3, ring = 0.9) {
  const at = Math.round(t * SR);
  const f = 440 * Math.pow(2, (midi - 69) / 12) * (1 + (rand() - 0.5) * 0.004);
  const N = Math.max(2, Math.round(SR / f));
  const line = new Float32Array(N).map(() => rand() * 2 - 1);
  for (let i = 1; i < N; i++) line[i] = 0.5 * line[i] + 0.5 * line[i - 1];
  let idx = 0;
  const len = Math.round(SR * Math.min(0.9, ring)); // a string stops when it's played again
  for (let i = 0; i < len && at + i < buf.length; i++) {
    const a = line[idx], b = line[(idx + 1) % N];
    line[idx] = 0.996 * 0.5 * (a + b);
    idx = (idx + 1) % N;
    buf[at + i] += amp * a * Math.min(1, (len - i) / 400);
  }
}

let fails = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "✓" : "✗"} ${name}${info ? `  (${info})` : ""}`); if (!ok) fails++; };

// ---------- 1. the neck through a tilted camera ----------
// a made-up camera: neck coordinates (x along the string, s across) -> picture pixels
const cam = homography([[0, 0], [0, 5], [1, 0], [1, 5]], [[180, 420], [170, 300], [1500, 520], [1510, 360]]);
const toPic = (s, f) => applyH(cam, [fretX(f), s]);
const taps = { lowA: toPic(0, 0), highA: toPic(5, 0), lowB: toPic(0, 12), highB: toPic(5, 12), fretA: 0, fretB: 12 };
const toNeck = neckMapper(taps);
let ok = 0, tot = 0;
for (let f = 1; f <= 15; f++) for (let s = 0; s < 6; s++) {
  // fingertip somewhere in the back two thirds of the fret space, a bit off the string
  const pos = f - 1 + 0.35 + rand() * 0.55;
  const [x, y] = toPic(s + (rand() - 0.5) * 0.5, pos);
  const hand = Array.from({ length: 21 }, () => [5000, 5000]); // other landmarks: off the neck
  hand[8] = [x + (rand() - 0.5) * 4, y + (rand() - 0.5) * 4];
  const tips = fingersOnNeck([hand], toNeck);
  tot++;
  if (tips.length && tips[0].fret === f && Math.round(tips[0].s) === s) ok++;
}
check("fingertips land on the right string and fret", ok / tot >= 0.95, `${ok}/${tot}`);

// ---------- 2. a riff: sound + fingers ----------
// a riff up the neck (5th to 8th fret) with some open strings, played twice, then an
// open-position phrase: every note has two or more places it could be played
const riffA = [[1, 7], [2, 5], [3, 7], [2, 7], [3, 5], [2, 5], [1, 5], [0, 0], [1, 7], [2, 5], [3, 7], [3, 5], [4, 8], [3, 7], [2, 7], [2, 5]];
const riffB = [[4, 0], [3, 2], [2, 2], [3, 0], [4, 1], [5, 0], [4, 3], [5, 3], [4, 1], [3, 2], [2, 0], [1, 2]];
const played = [...riffA, ...riffA, ...riffB, ...riffB];
const buf = new Float32Array(SR * 30);
// talking before the riff
for (let i = 0; i < SR * 2.5; i++) buf[i] += 0.02 * Math.sin(i * 0.05 * (1 + 0.3 * Math.sin(i / 3000))) * (rand() * 0.5 + 0.5);
const truth = [];
let t = 3;
for (const [s, f] of played) {
  truth.push({ t, s, f });
  t += 0.24 * (1 + 0.25 * Math.sin(t / 2)) + (rand() - 0.5) * 0.03; // a tempo that wanders
}
truth.forEach((n, k) => {
  const next = truth.slice(k + 1).find((m) => m.s === n.s);
  pluck(buf, n.t, OPEN_MIDI[n.s] + n.f, 0.22 + rand() * 0.1, next ? next.t - n.t : 0.9);
});
for (let i = 0; i < buf.length; i++) buf[i] += (rand() - 0.5) * 0.002;

const heard = hearNotes(buf, SR, { from: 2.8 });
let pitchHits = 0;
for (const n of truth) {
  const h = heard.find((x) => Math.abs(x.t - n.t) < 0.06);
  if (h && h.midi[0] === OPEN_MIDI[n.s] + n.f) pitchHits++;
}
const extra = heard.filter((h) => !truth.some((n) => Math.abs(h.t - n.t) < 0.06)).length;
check("heard the right notes", pitchHits / truth.length >= 0.9, `${pitchHits}/${truth.length} notes, ${extra} extra`);

// fingertips seen at each moment: the finger playing the note, plus the hand's other fingers
// resting nearby (one fret either side, other strings), all with camera wobble
function tipsAt(time) {
  const n = truth.find((x) => Math.abs(x.t - time) < 0.08);
  if (!n) return [];
  const base = n.f || (truth.find((x) => x.f > 0 && Math.abs(x.t - time) < 1)?.f ?? 2);
  const pts = [];
  if (n.f > 0) pts.push([n.s, n.f - 0.4]);
  pts.push([Math.min(5, n.s + 1 + rand()), base + 0.6 + rand() * 0.3], [Math.max(0, n.s - 1.5), Math.max(0.6, base - 0.4)]);
  if (n.f === 0) pts.push([n.s === 5 ? 3 : 5, base - 0.4]);
  const hand = Array.from({ length: 21 }, () => [5000, 5000]);
  pts.forEach(([s, f], k) => { const [x, y] = toPic(s, f); hand[[8, 12, 16, 20][k]] = [x + (rand() - 0.5) * 8, y + (rand() - 0.5) * 8]; });
  return fingersOnNeck([hand], toNeck);
}
const placeScore = (notes) => {
  let hit = 0;
  for (const n of truth) if (notes.some((x) => Math.abs(x.t - n.t) < 0.06 && x.s === n.s && x.f === n.f)) hit++;
  return hit;
};
const withHands = placeNotes(heard, tipsAt);
const soundOnly = placeNotes(heard);
const handHits = placeScore(withHands), soundHits = placeScore(soundOnly);
check("with the fingers, notes go in the right place on the neck", handHits / truth.length >= 0.85, `${handHits}/${truth.length} (sound alone: ${soundHits}/${truth.length})`);
check("the fingers help", handHits > soundHits);

// the transcription becomes a text tab the app can import, with the notes in order
const text = toTabText(withHands);
const back = parseTextTab(text);
check("transcription imports as a tab", back.notes.length === withHands.length, `${back.notes.length} notes`);
assert.deepStrictEqual(back.notes.slice(0, 5).map((n) => [n.s, n.f]), withHands.slice(0, 5).map((n) => [n.s, n.f]));

// ---------- 3. the on-screen tab ----------
// draw a screen of tab: dark background, light string lines, bar lines, digits as blocks
function drawScreen(cols) {
  const w = 640, h = 140, gap = 18, top = 25;
  const g = new Uint8Array(w * h).fill(20);
  const ys = [0, 1, 2, 3, 4, 5].map((r) => top + r * gap);
  for (const y of ys) for (let x = 10; x < w - 10; x++) { g[y * w + x] = 230; g[(y + 1) * w + x] = 230; }
  for (const bx of [10, 320, w - 11]) for (let y = ys[0]; y <= ys[5] + 1; y++) { g[y * w + bx] = 230; g[y * w + bx + 1] = 230; }
  const symbols = [];
  cols.forEach((c, k) => {
    const x = 30 + k * 36;
    for (const n of c.notes) {
      const y = ys[5 - n.s];
      const text = String(n.f);
      const x0 = x - 5, x1 = x0 + 10 * text.length;
      for (let yy = y - 7; yy <= y + 7; yy++) for (let xx = x0 - 2; xx < x1 + 2; xx++) g[yy * w + xx] = 20; // the box behind the number
      for (let yy = y - 6; yy <= y + 6; yy++) for (let xx = x0; xx < x1; xx += 3) g[yy * w + xx] = 230;  // "the digits"
      symbols.push({ text, x0, x1, y0: y - 6, y1: y + 6 });
    }
  });
  return { g, w, h, symbols };
}
const screenCols = (notes) => notes.map(([s, f]) => ({ notes: [{ s, f }] }));
const scr = drawScreen(screenCols(riffA.slice(0, 16)));
const staffs = findStaffs(scr.g, scr.w, scr.h);
check("finds the six string lines", staffs.length === 1 && Math.abs(staffs[0].gap - 18) < 1, `${staffs.length} staff(s)`);
const clean = cleanStaff(scr.g, scr.w, scr.h, staffs[0]);
// between the numbers, the string line is gone; the bar line is gone; a number's ink is kept
const y2 = Math.round(staffs[0].ys[2]);
let lineInk = 0;
for (let x = 300; x < 340; x++) if (clean[y2 * scr.w + x] === 0 && Math.abs(x - 318) > 8) lineInk++;
const barGone = clean[Math.round((staffs[0].ys[2] + staffs[0].ys[3]) / 2) * scr.w + 320] === 255;
const digitKept = scr.symbols.some((sy) => clean[Math.round((sy.y0 + sy.y1) / 2) * scr.w + sy.x0] === 0);
check("string lines and bar lines are wiped, numbers kept", lineInk === 0 && barGone && digitKept, `line ink ${lineInk}, bar gone ${barGone}, digits kept ${digitKept}`);
const cols = staffColumns(scr.symbols, staffs[0]);
check("numbers land on the right strings", JSON.stringify(cols.map((c) => [c.notes[0].s, c.notes[0].f])) === JSON.stringify(riffA.slice(0, 16)));

// a tab that scrolls: each screen shows 12 columns, moving on 4 at a time; plus repeats of the
// same screen (the cursor moved)
const allCols = screenCols(played);
const screens = [];
for (let a = 0; a + 12 <= allCols.length; a += 4) { screens.push(allCols.slice(a, a + 12)); screens.push(allCols.slice(a, a + 12)); }
const merged = mergeScreens(screens);
check("scrolling screens join into one tab", merged.length === allCols.length - (allCols.length - 12) % 4, `${merged.length} columns`);
// a tab shown a page at a time
const pages = [];
for (let a = 0; a < allCols.length; a += 14) pages.push(allCols.slice(a, a + 14), allCols.slice(a, a + 14));
check("page-by-page screens join into one tab", mergeScreens(pages).length === allCols.length);
const screenTab = parseTextTab(columnsToText(mergeScreens(pages)));
check("on-screen tab imports", screenTab.notes.length === played.length);

// ---------- 4. the check ----------
const cmp = compareNotes(withHands, screenTab.notes);
check("transcription agrees with the on-screen tab", cmp.pitch / cmp.total >= 0.85, `pitch ${cmp.pitch}/${cmp.total}, same place ${cmp.place}/${cmp.total}`);

console.log(fails ? `\n${fails} check(s) failed` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
