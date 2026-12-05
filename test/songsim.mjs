// Simulated songs (guitar, bass, drums, a singer, sometimes talking) with known chords, for
// testing how well Play along reads a song's chords.
import { findChord } from "../js/chords.js";

export const SR = 22050; // the rate Play along decodes uploaded videos at
let seed = 1;
export const setSeed = (s) => { seed = s; };
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rand() * a.length)];
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const OPEN = [40, 45, 50, 55, 59, 64];
const NOTE = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

// ring: seconds until the string is stopped (fingers lift for the next chord)
function pluck(buf, t, midi, amp, decay = 0.996, bright = 0.5, ring = 3) {
  const at = Math.round(t * SR);
  if (at < 0 || at >= buf.length) return;
  const N = Math.max(2, Math.round(SR / (hz(midi) * (1 + (rand() - 0.5) * 0.004))));
  const line = new Float32Array(N).map(() => rand() * 2 - 1);
  for (let i = 1; i < N; i++) line[i] = bright * line[i] + (1 - bright) * line[i - 1];
  const len = Math.min(buf.length - at, Math.round(SR * Math.min(3, ring)));
  const fade = Math.round(SR * 0.03);
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const a = line[idx], b = line[(idx + 1) % N];
    line[idx] = decay * 0.5 * (a + b);
    idx = (idx + 1) % N;
    buf[at + i] += amp * a * Math.min(1, (len - i) / fade);
  }
}

function shapeFor(name) {
  const m = /^([A-G](?:#|b)?)(m?)(7?)$/.exec(name);
  const pc = NOTE.indexOf(m[1]), minor = !!m[2];
  if (rand() < 0.6) { const s = findChord(name); if (s) return s.frets; }
  const fE = ((pc - 4) % 12 + 12) % 12 || 12, fA = ((pc - 9) % 12 + 12) % 12 || 12;
  if (fA < fE) return minor ? [-1, fA, fA + 2, fA + 2, fA + 1, fA] : [-1, fA, fA + 2, fA + 2, fA + 2, fA];
  return minor ? [fE, fE + 2, fE + 2, fE, fE, fE] : [fE, fE + 2, fE + 2, fE + 1, fE, fE];
}

function strum(buf, t, frets, amp, up, until = Infinity) {
  const order = up ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5];
  let k = 0;
  for (const s of order) {
    if (frets[s] < 0 || (up && s < 2)) continue;
    // fretted notes stop when the hand moves to the next chord; open strings ring on
    pluck(buf, t + k++ * 0.01, OPEN[s] + frets[s], amp * (0.7 + rand() * 0.5), 0.996, 0.5, frets[s] > 0 ? until - t : 3);
  }
}

function kick(buf, t, amp) {
  const at = Math.round(t * SR);
  let ph = 0;
  for (let i = 0; i < SR * 0.18 && at + i < buf.length; i++) {
    const f = 50 + 70 * Math.exp(-i / (SR * 0.03));
    ph += 2 * Math.PI * f / SR;
    buf[at + i] += amp * Math.sin(ph) * Math.exp(-i / (SR * 0.06));
  }
}
function noise(buf, t, amp, dur, hp) {
  const at = Math.round(t * SR);
  let prev = 0;
  for (let i = 0; i < SR * dur && at + i < buf.length; i++) {
    const x = rand() * 2 - 1, y = hp ? x - prev : x; prev = x;
    buf[at + i] += amp * y * Math.exp(-i / (SR * dur * 0.3));
  }
}

// a singer: a bright buzzy tone with vibrato, following chord notes with some passing notes
function sing(buf, t, dur, midi, amp) {
  const at = Math.round(t * SR), n = Math.round(dur * SR);
  let ph = 0, y1 = 0, y2 = 0;
  const f0 = hz(midi), fm = 700 + rand() * 500, r = 0.95, w = 2 * Math.PI * fm / SR;
  for (let i = 0; i < n && at + i < buf.length; i++) {
    const env = Math.min(1, i / (SR * 0.05)) * Math.min(1, (n - i) / (SR * 0.05));
    ph += 2 * Math.PI * f0 * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * i / SR)) / SR;
    let x = 0;
    for (let h = 1; h <= 8; h++) x += Math.sin(h * ph) / h;
    const y = x + 2 * r * Math.cos(w) * y1 - r * r * y2;
    y2 = y1; y1 = y;
    buf[at + i] += amp * env * (0.6 * x + 0.04 * y);
  }
}

// speech: syllables whose pitch glides (100-200 Hz voices), with breathy noise and pauses
export function talk(buf, t, dur, amp) {
  let s = t;
  while (s < t + dur) {
    const syl = 0.08 + rand() * 0.22;
    const f0 = 100 + rand() * 100, glide = (rand() - 0.5) * 0.5;
    const at = Math.round(s * SR), n = Math.round(syl * SR);
    let ph = 0, y1 = 0, y2 = 0;
    const fm = 400 + rand() * 1400, r = 0.93, w = 2 * Math.PI * fm / SR;
    for (let i = 0; i < n && at + i < buf.length; i++) {
      const env = Math.sin(Math.PI * i / n);
      ph += 2 * Math.PI * f0 * (1 + glide * i / n) / SR;
      let x = 0;
      for (let h = 1; h <= 12; h++) x += Math.sin(h * ph) / h;
      x += 0.3 * (rand() * 2 - 1);
      const y = x + 2 * r * Math.cos(w) * y1 - r * r * y2;
      y2 = y1; y1 = y;
      buf[at + i] += amp * env * (0.4 * x + 0.06 * y);
    }
    s += syl + (rand() < 0.15 ? 0.3 + rand() * 0.5 : 0.02 + rand() * 0.08);
  }
}

const KEYS_MAJ = [[0, ""], [5, ""], [7, ""], [9, "m"]];             // I IV V vi
const KEYS_MORE = [[2, "m"], [4, "m"], [7, "7"], [0, "7"]];        // ii iii V7 I7

// Returns { mono, truth: [{ t, name }], duration, bpm }
export function makeSong(s, opts = {}) {
  setSeed(s);
  // with a capo, the guitarist plays G-family open shapes (Cadd9 for C) and the song sounds
  // `capo` semitones higher
  const capo = opts.capo ?? 0;
  const key = capo ? (7 + capo) % 12 : Math.floor(rand() * 12);
  const bpm = opts.bpm ?? 70 + Math.floor(rand() * 70);
  const beat = 60 / bpm;
  const bars = opts.bars ?? 16;
  const pool = [...KEYS_MAJ, ...(rand() < 0.5 ? KEYS_MORE : [])];
  const prog = capo ? [[0, ""], [5, ""], [9, "m"], [7, ""]] : Array.from({ length: 4 }, () => pick(pool));
  const intro = opts.intro ?? (rand() < 0.5 ? 3 : 0); // seconds of talking first (a tutorial)
  const duration = intro + bars * 4 * beat + 2;
  const mono = new Float32Array(Math.round(duration * SR));
  const band = opts.band ?? rand() < 0.7;
  const singer = opts.singer ?? rand() < 0.6;
  if (intro) talk(mono, 0.3, intro - 0.5, 0.05);
  const truth = [];
  const pattern = pick([[0, 1, 2, 3], [0, 1, 1.5, 2.5, 3, 3.5], [0, 2], [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]]);
  for (let b = 0; b < bars; b++) {
    const halves = !capo && rand() < 0.2 ? 2 : 1;
    for (let h = 0; h < halves; h++) {
      const [deg, q] = halves === 2 && h === 1 ? pick(pool) : prog[b % 4];
      const name = NOTE[(key + deg) % 12] + q;
      const t0 = intro + (b * 4 + h * 2) * beat;
      if (!truth.length || truth[truth.length - 1].name !== name) truth.push({ t: t0, name });
      const CADD9 = [-1, 3, 2, 0, 3, 3];
      const shape = NOTE[(key + deg - capo + 12) % 12] + q;
      const frets = capo ? (shape === "C" ? CADD9 : findChord(shape).frets).map((f) => (f < 0 ? f : f + capo)) : shapeFor(name.replace("7", ""));
      for (const p of pattern) if (p < 4 / halves) strum(mono, t0 + p * beat + (rand() - 0.5) * 0.02, frets, 0.12, p % 1 !== 0, t0 + (4 / halves) * beat);
      const root = 28 + ((key + deg - 4 + 24) % 12);
      if (band) {
        pluck(mono, t0, root + 12, 0.25, 0.998, 0.2);
        if (halves === 1) pluck(mono, t0 + 2 * beat, root + 12 + (rand() < 0.5 ? 7 : 0), 0.2, 0.998, 0.2);
      }
      if (singer) {
        const tones = [0, q.includes("m") ? 3 : 4, 7].map((x) => 60 + ((key + deg + x) % 12));
        for (let k = 0; k < 4 / halves; k++) {
          const m = rand() < 0.3 ? pick(tones) + pick([2, -1, 5]) : pick(tones);
          sing(mono, t0 + k * beat, beat * 0.9, m, 0.04);
        }
      }
    }
    if (band) for (let k = 0; k < 4; k++) {
      const t = intro + (b * 4 + k) * beat;
      if (k % 2 === 0) kick(mono, t, 0.4); else noise(mono, t, 0.25, 0.12, false);
      noise(mono, t, 0.06, 0.04, true); noise(mono, t + beat / 2, 0.05, 0.04, true);
    }
  }
  if (opts.outro ?? rand() < 0.3) talk(mono, duration - 1.8, 1.5, 0.05);
  // phone recording: bass roll-off, hiss
  let hp = 0, px = 0;
  for (let i = 0; i < mono.length; i++) { hp = 0.98 * (hp + mono[i] - px); px = mono[i]; mono[i] = hp + 0.002 * (rand() * 2 - 1); }
  truth.push({ t: duration - (opts.outro ? 1.9 : 2), name: null });
  return { mono, truth, duration, bpm, intro };
}

// Share of the song (from the first chord to the end of the last) where the detected chord is
// right. 7th chords count as their plain major/minor chord, as the detector only names those.
export function accuracy(found, truth) {
  const plain = (n) => n && n.replace("7", "");
  const at = (list, t) => { let c = null; for (const x of list) { if (x.t <= t) c = x.name; else break; } return c; };
  let ok = 0, n = 0;
  for (let t = truth[0].t + 0.3; t < truth[truth.length - 1].t; t += 0.1) {
    n++;
    if (plain(at(found, t)) === plain(at(truth, t))) ok++;
  }
  return ok / n;
}

// A guitar lesson video: talking, showing single chords, then playing the song (with a capo),
// more talking, playing again. Truth has name: null while there's no chord being played.
export function makeTutorial(s, capo = 4) {
  setSeed(s * 7 + 1);
  const parts = [];
  const add = (mono, truth) => {
    const off = parts.reduce((a, p) => a + p.mono.length, 0) / SR;
    parts.push({ mono, truth: truth.map((c) => ({ t: c.t + off, name: c.name })) });
  };
  const talkPart = (dur) => { const m = new Float32Array(Math.round(dur * SR)); talk(m, 0.2, dur - 0.4, 0.05); add(m, [{ t: 0, name: null }]); };
  const NOTE2 = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  // demo: "this is the C chord" -> strum it twice, talk
  const demo = (shape, frets) => {
    const m = new Float32Array(Math.round(5 * SR));
    strum(m, 0.3, frets.map((f) => (f < 0 ? f : f + capo)), 0.12, false, 2.3);
    strum(m, 1.3, frets.map((f) => (f < 0 ? f : f + capo)), 0.1, false, 2.3);
    talk(m, 2.6, 2.2, 0.05);
    const pc = (NOTE2.indexOf(shape.replace("m", "")) + capo) % 12;
    add(m, [{ t: 0.3, name: NOTE2[pc] + (shape.endsWith("m") ? "m" : "") }, { t: 2.4, name: null }]);
  };
  talkPart(14);
  demo("C", [-1, 3, 2, 0, 3, 3]);
  demo("G", [3, 2, 0, 0, 3, 3]);
  demo("Em", [0, 2, 2, 0, 0, 0]);
  talkPart(8);
  const a = makeSong(s * 3 + 50, { capo, intro: 0, outro: false, bars: 8, band: false, singer: false });
  add(a.mono, a.truth.slice(0, -1).concat([{ t: a.truth[a.truth.length - 1].t, name: null }]));
  talkPart(12);
  const b = makeSong(s * 3 + 51, { capo, intro: 0, outro: false, bars: 8, band: false, singer: true });
  add(b.mono, b.truth.slice(0, -1).concat([{ t: b.truth[b.truth.length - 1].t, name: null }]));
  talkPart(6);
  const total = parts.reduce((x, p) => x + p.mono.length, 0);
  const mono = new Float32Array(total);
  let o = 0;
  const truth = [];
  for (const p of parts) { mono.set(p.mono, o); o += p.mono.length; truth.push(...p.truth); }
  const merged = truth.filter((c, i) => i === 0 || c.name !== truth[i - 1].name);
  merged.push({ t: total / SR, name: null });
  return { mono, truth: merged, duration: total / SR };
}

// For lesson videos: how often the chord is right while one is played, and how many chords
// appear while nobody is playing (talking).
export function lessonScore(found, truth) {
  const at = (list, t) => { let c = null; for (const x of list) { if (x.t <= t) c = x.name; else break; } return c; };
  let ok = 0, n = 0;
  for (let t = 0; t < truth[truth.length - 1].t; t += 0.1) {
    const want = at(truth, t);
    if (!want) continue;
    n++;
    if (at(found, t)?.replace("7", "") === want.replace("7", "")) ok++;
  }
  const junk = found.filter((c) => {
    const want = at(truth, c.t), soon = at(truth, c.t + 1), before = at(truth, c.t - 1);
    return !want && !soon && !before; // well inside a talking stretch
  }).length;
  return { right: ok / n, junk };
}

// A whole song played from a chord chart (sections in an order), with a capo: the guitarist
// plays open shapes and the song sounds `capo` semitones higher. Chart chords are named as they
// sound (E2, C#m7, Bsus count as E, C#m, B). Each chord lasts 2, 4 or 8 beats; the same strum
// pattern every bar. Returns { mono, truth: [{ t, name }], bpm, pattern, barBeats, intro }.
const SHAPE_OF = { G: [3, 2, 0, 0, 3, 3], C: [-1, 3, 2, 0, 3, 3], Em: [0, 2, 2, 0, 0, 0], Am: [-1, 0, 2, 2, 1, 0], D: [-1, -1, 0, 2, 3, 2], Bm: [-1, 2, 4, 4, 3, 2] };
export const plainChord = (n) => { const m = /^([A-G](?:#|b)?)(m(?!aj))?/.exec(n || ""); return m ? m[1] + (m[2] || "") : null; };
export function makeChartSong(s, chart, opts = {}) {
  setSeed(s);
  const capo = opts.capo ?? 4;
  const bpm = opts.bpm ?? 68 + Math.floor(rand() * 20);
  const beat = 60 / bpm;
  const barBeats = opts.barBeats ?? 4;
  // pattern in beats: "d-du-udu" = 0, 1, 1.5, 2.5, 3, 3.5
  const pattern = opts.pattern ?? (barBeats === 3 ? [0, 1, 1.5, 2, 2.5] : [0, 1, 1.5, 2.5, 3, 3.5]);
  const order = opts.order ?? chart.order;
  const intro = opts.intro ?? 6; // talking before the song
  const plan = [];
  for (const [j, k] of order.entries()) {
    if (j && j === opts.breakAt) plan.push([null, 12]); // stops to talk for a while
    const chords = chart.sections[k].chords;
    for (let i = 0; i < chords.length; i++) {
      // mostly one bar; sometimes two; sometimes two chords share a bar
      const r = rand();
      if (r < 0.15 && i + 1 < chords.length && barBeats === 4) { plan.push([chords[i], 2], [chords[i + 1], 2]); i++; }
      else plan.push([chords[i], r > 0.8 ? barBeats * 2 : barBeats]);
    }
  }
  const totalBeats = plan.reduce((a, p) => a + p[1], 0);
  const duration = intro + totalBeats * beat + 3;
  const mono = new Float32Array(Math.round(duration * SR));
  if (intro) talk(mono, 0.3, intro - 0.8, 0.05);
  const truth = [];
  let b = 0;
  for (const [name, len] of plan) {
    const t0 = intro + b * beat;
    if (!name) { talk(mono, t0 + 0.3, len * beat - 0.6, 0.05); if (truth.at(-1)?.name) truth.push({ t: t0, name: null }); b += len; continue; }
    const FLAT = { "D#": "Eb", "G#": "Ab", "A#": "Bb", Db: "C#", Gb: "F#" };
    const written = plainChord(name), root = written.replace("m", ""), minor = written.endsWith("m");
    const pc = (NOTE.indexOf(FLAT[root] || root) + (opts.shift ?? 0) + 12) % 12; // shift: played in another key
    const sound = NOTE[pc] + (minor ? "m" : "");
    if (!truth.length || truth[truth.length - 1].name !== sound) truth.push({ t: t0, name: sound });
    const shape = NOTE[(pc - capo + 12) % 12] + (minor ? "m" : "");
    const frets = (SHAPE_OF[shape] || findChord(shape).frets).map((f) => (f < 0 ? f : f + capo));
    for (let bb = 0; bb < len; bb += barBeats) for (const p of pattern) {
      if (bb + p >= len) continue;
      strum(mono, t0 + (bb + p) * beat + (rand() - 0.5) * 0.02, frets, 0.12, p % 1 !== 0, t0 + len * beat);
    }
    if (opts.singer ?? true) {
      const tones = [0, minor ? 3 : 4, 7].map((x) => 60 + ((pc + x) % 12));
      for (let k = 0; k < len; k++) if (rand() < 0.7) sing(mono, t0 + k * beat, beat * 0.9, rand() < 0.3 ? pick(tones) + pick([2, -1, 5]) : pick(tones), 0.04);
    }
    b += len;
  }
  let hp = 0, px = 0;
  for (let i = 0; i < mono.length; i++) { hp = 0.98 * (hp + mono[i] - px); px = mono[i]; mono[i] = hp + 0.002 * (rand() * 2 - 1); }
  truth.push({ t: intro + totalBeats * beat, name: null });
  return { mono, truth, bpm, pattern, barBeats, intro };
}
