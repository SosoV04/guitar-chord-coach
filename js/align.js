// Lines a tab up with a recording, note by note ("score following").
//
// The tab says which notes come in which order and roughly how long each lasts; the recording
// says what was really played and when. Both are turned into the same kind of picture, a
// strip of "which pitches are sounding" every ~46 ms, and the best way to stretch the tab's
// strip along the recording's is found with dynamic time warping (DTW): it may speed up or
// slow down anywhere (between half and double the tab's tempo), but never go backwards.
// Each note then gets the moment it is really played, and is snapped onto the pick sound
// (onset) nearest to it.
//
// Pure functions on raw samples, so it runs in the browser and in tests (test/align.test.mjs).
import { fft } from "./chordtrack.js";

const OPEN_MIDI = [40, 45, 50, 55, 59, 64];
const LO = 38, HI = 100;
const HARM = [0, 12, 19, 24, 28, 31];
const HARM_W = [1, 0.8, 0.6, 0.5, 0.4, 0.3];
const N = 4096;            // ~0.19 s windows at 22 kHz
const HOP = 1024;          // a frame every ~46 ms
const COARSE = 4;          // the first, rough pass looks at every 4th frame
const pause = () => new Promise((r) => setTimeout(r, 0));

// ---------- the recording ----------
function toRate(mono, sr) {
  if (sr < 30000) return { x: mono, sr };
  const k = Math.round(sr / 22050);
  const x = new Float32Array(Math.floor(mono.length / k));
  for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += mono[i * k + j]; x[i] = s / k; }
  return { x, sr: sr / k };
}

// Pitch frames: for every semitone, how strongly it sounds (log scale), plus loudness.
async function audioFrames(mono, sr0, onProgress) {
  const { x, sr } = toRate(mono, sr0);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float32Array(N), im = new Float32Array(N);
  const binHz = sr / N;
  const bins = [];
  for (let m = LO; m <= HI; m++) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    const a = Math.max(1, Math.floor((f * Math.pow(2, -0.45 / 12)) / binHz));
    bins.push([a, Math.max(a, Math.min(N / 2 - 1, Math.ceil((f * Math.pow(2, 0.45 / 12)) / binHz)))]);
  }
  const frames = [];
  let last = performance.now();
  for (let start = 0; start + N <= x.length; start += HOP) {
    for (let i = 0; i < N; i++) { re[i] = x[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const S = new Float32Array(bins.length);
    let max = 0;
    bins.forEach(([a, b], k) => {
      let p = 0;
      for (let i = a; i <= b; i++) { const v = re[i] * re[i] + im[i] * im[i]; if (v > p) p = v; }
      S[k] = Math.sqrt(p);
      if (S[k] > max) max = S[k];
    });
    frames.push({ S, max });
    if (performance.now() - last > 40) { onProgress(0.6 * start / x.length); await pause(); last = performance.now(); }
  }
  // quiet frames (silence, the room) carry no pitch information
  const loud = frames.map((f) => f.max).sort((a, b) => a - b)[Math.floor(frames.length * 0.95)] || 1;
  const feats = frames.map(({ S, max }) => {
    if (max < loud * 0.01) return null;
    const v = new Float32Array(S.length);
    for (let i = 0; i < S.length; i++) v[i] = Math.log1p((20 * S[i]) / max);
    return unit(v);
  });
  return { feats, dt: HOP / sr, t0: N / 2 / sr, x, sr };
}

function unit(v) {
  let n = 0;
  for (const a of v) n += a * a;
  n = Math.sqrt(n);
  if (!n) return null;
  return v.map((a) => a / n);
}

// ---------- the tab ----------
// notes: [{ beat, s, f, tech }]. Renders the tab at `bpm`, with each note ringing until the
// next note on its string (or fading after a couple of seconds).
function tabFrames(notes, bpm, dt) {
  const spb = 60 / bpm;
  const ev = notes.map((n) => ({ t: n.beat * spb, midi: OPEN_MIDI[n.s] + n.f, s: n.s }));
  const end = Math.max(...ev.map((e) => e.t)) + 1.5;
  ev.forEach((e, i) => {
    const nextSame = ev.slice(i + 1).find((x) => x.s === e.s);
    e.off = Math.min(e.t + 2.5, nextSame ? nextSame.t : Infinity, end);
  });
  const M = Math.ceil(end / dt) + 1;
  const feats = [];
  for (let i = 0; i < M; i++) {
    const t = i * dt;
    const v = new Float32Array(HI - LO + 1);
    for (const e of ev) {
      if (e.t > t + dt / 2 || e.off < t - dt / 2) continue;
      const w = Math.exp(-Math.max(0, t - e.t) / 0.7);
      HARM.forEach((h, k) => { const j = e.midi + h - LO; if (j >= 0 && j < v.length) v[j] += w * HARM_W[k]; });
    }
    for (let j = 0; j < v.length; j++) v[j] = Math.log1p(4 * v[j]);
    feats.push(unit(v));
  }
  return { feats, ev, M };
}

const cosCost = (a, b) => {
  if (!a || !b) return 0.9;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return 1 - s;
};

// ---------- subsequence DTW ----------
// rows: the tab's frames (all of them); cols: the recording's frames (the tab may start and
// end anywhere). Steps (1,1), (1,2) and (2,1) keep the tempo between half and double.
function dtw(A, B, j0 = 0, j1 = B.length) {
  const M = A.length, W = j1 - j0;
  const INF = 1e18;
  let prev2 = new Float64Array(W).fill(INF), prev = new Float64Array(W), cur = new Float64Array(W);
  const back = new Uint8Array(M * W); // 1 = (i-1,j-1), 2 = (i-1,j-2), 3 = (i-2,j-1)
  for (let j = 0; j < W; j++) prev[j] = cosCost(A[0], B[j0 + j]);
  for (let i = 1; i < M; i++) {
    for (let j = 0; j < W; j++) {
      const c = cosCost(A[i], B[j0 + j]);
      let best = INF, arg = 0;
      if (j >= 1 && prev[j - 1] < best) { best = prev[j - 1]; arg = 1; }
      if (j >= 2 && prev[j - 2] + c * 0.5 < best) { best = prev[j - 2] + c * 0.5; arg = 2; }
      if (j >= 1 && i >= 2 && prev2[j - 1] + c * 0.5 < best) { best = prev2[j - 1] + c * 0.5; arg = 3; }
      cur[j] = best + c;
      back[i * W + j] = arg;
    }
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  let end = 0;
  for (let j = 1; j < W; j++) if (prev[j] < prev[end]) end = j;
  // walk back: for every tab frame, the recording frame it lands on
  const map = new Int32Array(M).fill(-1);
  let i = M - 1, j = end;
  while (i >= 0 && j >= 0) {
    if (map[i] < 0 || j < map[i]) map[i] = j;
    const a = i > 0 ? back[i * W + j] : 0;
    if (!a) break;
    if (a === 1) { i--; j--; } else if (a === 2) { i--; j -= 2; } else { i -= 2; j--; }
  }
  for (let k = 1; k < M; k++) if (map[k] < 0) map[k] = map[k - 1]; // rows skipped by a (2,1) step
  for (let k = M - 2; k >= 0; k--) if (map[k] < 0) map[k] = map[k + 1];
  return { map: Array.from(map, (m) => m + j0), cost: prev[end] / M };
}

// ---------- pick sounds, for the final snap ----------
export function onsets(x, sr) {
  const n = 512, hop = 128;
  const win = new Float32Array(n).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const re = new Float32Array(n), im = new Float32Array(n);
  let prev = new Float32Array(n / 2);
  const flux = [];
  for (let s = 0; s + n <= x.length; s += hop) {
    for (let i = 0; i < n; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let f = 0;
    const mag = new Float32Array(n / 2);
    for (let k = 2; k < n / 2; k++) { mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k])); f += Math.max(0, mag[k] - prev[k]); }
    prev = mag;
    flux.push(f);
  }
  const out = [];
  const W = 12;
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] < flux[i - 1] || flux[i] < flux[i + 1]) continue;
    let s = 0, c = 0;
    for (let j = Math.max(0, i - W); j < Math.min(flux.length, i + W); j++) { s += flux[j]; c++; }
    if (flux[i] > (s / c) * 1.5) out.push({ t: (i * hop + n / 2) / sr, v: flux[i] });
  }
  return out;
}

// ---------- the whole thing ----------
// tab: { bpm, offset, notes }. mono/sr: the recording. near: optional [from, to] seconds to
// search in (e.g. around where the tab was lined up by hand).
// Returns { times: [seconds for each note], bpm, start, end, confidence } or null.
export async function alignTab(tab, mono, sr, { near = null, onProgress = () => {} } = {}) {
  const notes = tab.notes;
  if (!notes?.length) return null;
  const A = await audioFrames(mono, sr, onProgress);
  const { feats: B, dt, t0 } = A;
  if (B.length < 20) return null;

  // 1. rough pass on every 4th frame, trying a few tempos (the tab's tempo may be far off)
  const coarseB = [];
  for (let j = 0; j + COARSE <= B.length; j += COARSE) {
    const v = new Float32Array(HI - LO + 1);
    let any = false;
    for (let k = 0; k < COARSE; k++) if (B[j + k]) { any = true; B[j + k].forEach((x, i) => { v[i] += x; }); }
    coarseB.push(any ? unit(v) : null);
  }
  let lo = 0, hi = coarseB.length;
  if (near) { lo = Math.max(0, Math.floor((near[0] - t0) / dt / COARSE)); hi = Math.min(coarseB.length, Math.ceil((near[1] - t0) / dt / COARSE)); }
  let best = null;
  for (const factor of [0.5, 0.7, 1, 1.4, 2]) {
    const bpm = tab.bpm * factor;
    const T = tabFrames(notes, bpm, dt * COARSE);
    if (T.M > (hi - lo) * 2.2) continue; // can't fit
    const r = dtw(T.feats, coarseB, lo, hi);
    if (!best || r.cost < best.cost) best = { ...r, bpm, M: T.M };
    await pause();
  }
  onProgress(0.75);
  if (!best) return null;
  // the stretch of the recording the rough pass picked, with some room either side
  const roughStart = best.map[0] * COARSE, roughEnd = best.map[best.map.length - 1] * COARSE + COARSE;
  const pad = Math.round(4 / dt);
  const j0 = Math.max(0, roughStart - pad), j1 = Math.min(B.length, roughEnd + pad);
  // local tempo from the rough pass, so the fine pass's half-to-double range is centred on it
  const bpm = best.bpm * (best.M * COARSE) / Math.max(1, roughEnd - roughStart);

  // 2. fine pass
  const T = tabFrames(notes, bpm, dt);
  const fine = dtw(T.feats, B, j0, j1);
  onProgress(0.9);
  await pause();

  // 3. each note's time, then snapped to the nearest pick sound (not for hammer-ons, pull-offs,
  // slides and bends, which make little or none)
  const frameT = (j) => t0 + j * dt;
  const raw = T.ev.map((e) => {
    const i = Math.min(T.M - 1, Math.round(e.t / dt));
    return frameT(fine.map[i]) - (dt / 2);
  });
  const on = onsets(A.x, A.sr);
  // how much this note's pitch (with its overtones) grows from just before to just after t
  const tmpl = (midi) => unit(Float32Array.from({ length: HI - LO + 1 }, (_, j) => {
    const k = HARM.indexOf(j + LO - midi);
    return k >= 0 ? HARM_W[k] : 0;
  }));
  const fit = (v, T) => (v && T ? v.reduce((a, x, i) => a + x * T[i], 0) : 0);
  const frameAt = (t) => Math.max(0, Math.min(B.length - 1, Math.round((t - t0) / dt)));
  const gain = (t, T) => fit(B[frameAt(t + 0.1)], T) - fit(B[frameAt(t - 0.08)], T);
  const times = raw.map((t, k) => {
    if (notes[k].tech) return t;
    // only between the neighbouring notes, and not too far from where the warp put it
    const lo = Math.max(t - 0.3, k > 0 ? (raw[k - 1] + t) / 2 : -Infinity);
    const hi = Math.min(t + 0.3, k < raw.length - 1 ? (raw[k + 1] + t) / 2 : Infinity);
    const T = tmpl(OPEN_MIDI[notes[k].s] + notes[k].f);
    let best = null;
    for (const o of on) {
      if (o.t < lo || o.t > hi) continue;
      const score = gain(o.t, T) - Math.abs(o.t - t) * 0.3;
      if (!best || score > best.score) best = { t: o.t, score };
    }
    return best && best.score > 0.02 ? best.t : t;
  });
  // slides, hammer-ons, pull-offs and bends: placed between the picked notes around them, by beat
  for (let k = 0; k < times.length; k++) {
    if (!notes[k].tech) continue;
    let p = k - 1; while (p >= 0 && notes[p].tech) p--;
    let q = k + 1; while (q < notes.length && notes[q].tech) q++;
    if (p < 0 || q >= notes.length || notes[q].beat === notes[p].beat) continue;
    times[k] = times[p] + ((notes[k].beat - notes[p].beat) / (notes[q].beat - notes[p].beat)) * (times[q] - times[p]);
  }
  // keep the order (two notes on one beat share a time)
  for (let k = 1; k < times.length; k++) {
    if (notes[k].beat === notes[k - 1].beat) times[k] = times[k - 1];
    else if (times[k] <= times[k - 1]) times[k] = times[k - 1] + 0.02;
  }
  onProgress(1);
  const span = notes[notes.length - 1].beat - notes[0].beat;
  return {
    times: times.map((t) => Math.round(t * 1000) / 1000),
    bpm: span > 0 ? Math.round((span * 60) / (times[times.length - 1] - times[0])) : Math.round(bpm),
    start: times[0],
    end: times[times.length - 1],
    confidence: Math.max(0, 1 - fine.cost),
  };
}

// The tab's own timing from an alignment: an anchor for every beat that has a note.
export function mapFromAlignment(tab, times) {
  const map = [];
  tab.notes.forEach((n, k) => {
    if (!map.length || n.beat > map[map.length - 1][0]) map.push([n.beat, times[k]]);
  });
  return map;
}
