// Live chord detection from an audio stream, entirely in the browser.
// Method: FFT -> 12-note "chroma" profile -> compare with major/minor chord templates
// -> smooth over ~1 second so a chord is only reported once it has held steady.

import { chordTrack, fft } from "./chordtrack.js";

export const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

const TEMPLATES = [];
for (let root = 0; root < 12; root++) {
  for (const [suffix, third] of [["", 4], ["m", 3]]) {
    // each chord note also contributes its overtones: the 3rd harmonic lands a fifth up,
    // the 5th harmonic a major third up. Including them makes templates match real strings.
    const v = new Array(12).fill(0);
    for (const note of [root, root + third, root + 7]) {
      v[note % 12] += 1;
      v[(note + 7) % 12] += 0.35;
      v[(note + 4) % 12] += 0.15;
    }
    TEMPLATES.push({ name: NOTE_NAMES[root] + suffix, root, v: normalize(v) });
  }
}

function normalize(v) {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
const BASS_WEIGHT = 0.2;
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

// Turn one FFT frame (dB values) into a chroma vector plus a bass chroma.
export function chromaFromSpectrum(db, sampleRate, fftSize) {
  const chroma = new Array(12).fill(0);
  const bass = new Array(12).fill(0);
  const binHz = sampleRate / fftSize;
  let energy = 0;
  const lo = Math.floor(60 / binHz);
  const hi = Math.min(db.length - 1, Math.ceil(1600 / binHz));
  for (let i = lo; i <= hi; i++) {
    const f = i * binHz;
    const mag = Math.pow(10, db[i] / 20);
    if (!isFinite(mag)) continue;
    const midi = 12 * Math.log2(f / 440) + 69;
    const nearest = Math.round(midi);
    const off = Math.abs(midi - nearest);
    if (off > 0.4) continue;
    const w = mag * (1 - off); // trust bins near a note centre more
    const pc = ((nearest % 12) + 12) % 12;
    chroma[pc] += w;
    if (f < 200) bass[pc] += w * (200 - f) / 140; // lowest notes count most
    energy += mag * mag;
  }
  return { chroma, bass, energy };
}

// Best matching chord for one frame, or null when nothing chord-like is heard.
export function matchChord({ chroma, bass, energy }, current = null, minScore = 0.68, minEnergy = 1e-7) {
  if (energy < minEnergy) return null;
  const max = Math.max(...chroma);
  if (max <= 0) return null;
  // compress loud peaks so one loud note doesn't dominate
  // noise and speech spread energy over all 12 notes; a strummed chord concentrates it
  const sorted = [...chroma].sort((a, b) => b - a);
  const total = chroma.reduce((a, b) => a + b, 0);
  if ((sorted[0] + sorted[1] + sorted[2]) / total < 0.4) return null;
  const c = normalize(chroma.map((x) => Math.log1p(20 * x / max)));
  const bmax = Math.max(...bass) || 1;
  let best = null;
  let second = 0;
  for (const t of TEMPLATES) {
    const score = dot(c, t.v) + BASS_WEIGHT * (bass[t.root] / bmax) + (t.name === current ? 0.03 : 0);
    if (!best || score > best.score) { second = best ? best.score : 0; best = { name: t.name, score }; }
    else if (score > second) second = score;
  }
  // reject frames that don't look like a chord (speech, noise, single notes)
  if (best.score < minScore) return null;
  best.margin = best.score - second;
  return best;
}

// One live guess. state keeps the last frame's notes: when they keep changing from one
// moment to the next (a voice talking or singing a melody) it's not a strummed chord.
export function liveGuess(frame, state) {
  const n = Math.hypot(...frame.chroma) || 1;
  const c = frame.chroma.map((x) => x / n);
  const steady = state.prevChroma ? c.reduce((a, x, i) => a + x * state.prevChroma[i], 0) : 1;
  state.prevChroma = c;
  state.steadyRun = steady >= 0.85 ? (state.steadyRun ?? 0) + 1 : 0;
  if (state.steadyRun < 1) return null;
  return matchChord(frame, state.smoother?.current ?? null);
}

// Turns a stream of per-frame guesses into steady chord changes.
// A chord counts once it wins at least 3 of the last 7 frames and most of the frames where
// any chord was heard (gaps between strums don't count against it).
export class ChordSmoother {
  constructor() { this.reset(); }
  reset() { this.history = []; this.current = null; }
  // returns { name, t } when a new chord starts, otherwise null
  push(t, name) {
    const last = this.history[this.history.length - 1];
    if (last && (t < last.t || t - last.t > 1.5)) this.reset(); // user seeked
    this.history.push({ t, name });
    if (this.history.length > 7) this.history.shift();
    const counts = {};
    let heard = 0;
    for (const h of this.history) if (h.name) { counts[h.name] = (counts[h.name] ?? 0) + 1; heard++; }
    const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const needed = this.current ? 4 : 3; // changing away from a chord needs a bit more evidence
    if (best && n >= needed && n * 2 > heard && best !== this.current) {
      this.current = best;
      const first = this.history.find((h) => h.name === best);
      // the FFT window looks ~0.35s into the past, so start the chord a little earlier
      return { name: best, t: Math.max(0, first.t - 0.2) };
    }
    return null;
  }
}

export class ChordDetector {
  // getTime(): current video time in seconds. isPlaying(): whether to analyse right now.
  // onChord(name, time): called when a new steady chord starts.
  // onFrame(name|null, score): called every frame, for the live status display.
  // getSpeed(): playback speed. While it listens it also keeps a copy of the sound by video
  // time, so the whole song can be read again beat by beat at the end (see recording()).
  constructor({ getTime, isPlaying, onChord, onFrame, getSpeed = () => 1 }) {
    Object.assign(this, { getTime, isPlaying, onChord, onFrame, getSpeed });
    this.smoother = new ChordSmoother();
    this.rec = new Recorder();
  }

  // Listen to a MediaStream (shared tab audio or microphone).
  async start(stream) {
    this.stream = stream;
    this.ownCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ownCtx.state === "suspended") await this.ownCtx.resume();
    await this.startNode(this.ownCtx, this.ownCtx.createMediaStreamSource(stream));
  }

  // Listen to an audio node that already exists (e.g. a <video> element's sound).
  async startNode(ctx, node) {
    this.ctx = ctx;
    if (ctx.state === "suspended") await ctx.resume();
    this.src = node;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 16384;
    this.analyser.smoothingTimeConstant = 0;
    node.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.frequencyBinCount);
    this.wave = new Float32Array(this.analyser.fftSize);
    this.rec.setRate(ctx.sampleRate);
    this.timer = setInterval(() => this.tick(), 150);
  }

  reset() { this.smoother.reset(); }

  tick() {
    const ctxNow = this.ctx.currentTime;
    const fresh = this.lastCtx === undefined ? 0 : Math.round((ctxNow - this.lastCtx) * this.ctx.sampleRate);
    this.lastCtx = ctxNow;
    if (!this.isPlaying()) { this.reset(); this.onFrame?.(null, 0, false); return; }
    const t = this.getTime();
    if (fresh > 0) {
      this.analyser.getFloatTimeDomainData(this.wave);
      const n = Math.min(fresh, this.wave.length);
      this.rec.write(this.wave.subarray(this.wave.length - n), t, this.getSpeed());
    }
    this.analyser.getFloatFrequencyData(this.buf);
    const frame = chromaFromSpectrum(this.buf, this.ctx.sampleRate, this.analyser.fftSize);
    const m = liveGuess(frame, this);
    this.onFrame?.(m?.name ?? null, m?.score ?? 0, true);
    const change = this.smoother.push(t, m?.name ?? null);
    if (change) this.onChord(change.name, change.t);
  }

  // what was heard, laid out by video time: { mono, sr, covered: [[from, to], ...] } or null
  recording() { return this.rec.result(); }

  stop() {
    clearInterval(this.timer);
    try { this.src?.disconnect(this.analyser); } catch { /* already gone */ }
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.ownCtx?.close();
    this.reset();
  }
}

// Keeps the sound heard while listening to a YouTube video, placed by video time (seeking
// around is fine), at about 22-24 kHz, in 30-second pieces.
export class Recorder {
  constructor() { this.parts = new Map(); this.step = 2; this.sr = 24000; this.heard = new Set(); }
  setRate(ctxRate) { this.step = ctxRate >= 44100 ? 2 : 1; this.sr = ctxRate / this.step; }
  // samples: the newest audio, ending at video time `end`
  write(samples, end, speed) {
    const per = 30 * this.sr, step = this.step;
    const count = Math.floor(samples.length / step);
    for (let j = 0; j < count; j++) {
      let v = 0;
      for (let k = 0; k < step; k++) v += samples[j * step + k];
      const t = end - ((count - j) / this.sr) * speed;
      if (t < 0) continue;
      const pos = Math.round(t * this.sr), part = Math.floor(pos / per);
      let a = this.parts.get(part);
      if (!a) { a = new Float32Array(per); this.parts.set(part, a); }
      a[pos - part * per] = v / step;
      this.heard.add(Math.floor(t * 4)); // quarter seconds that were heard
    }
  }
  result() {
    if (this.heard.size < 4 * 20) return null; // under 20 s: not worth it
    const last = Math.max(...this.parts.keys());
    const per = 30 * this.sr;
    const mono = new Float32Array((last + 1) * per);
    for (const [k, a] of this.parts) mono.set(a, k * per);
    const q = [...this.heard].sort((a, b) => a - b);
    const covered = [];
    for (const x of q) {
      const cur = covered[covered.length - 1];
      if (cur && x / 4 <= cur[1] + 0.5) cur[1] = (x + 1) / 4; else covered.push([x / 4, (x + 1) / 4]);
    }
    return { mono, sr: this.sr, covered: covered.filter(([a, b]) => b - a >= 8) };
  }
}

// After listening to a YouTube video: read everything that was heard again, beat by beat.
// Returns chords inside the stretches that were heard: [{ t, name }], plus those stretches.
export async function chordsFromRecording(rec) {
  const { chords } = await chordTrack(rec.mono, rec.sr);
  const inside = (t) => rec.covered.some(([a, b]) => t >= a && t <= b);
  const out = chords.filter((c) => inside(c.t));
  // the chord already playing where each stretch starts
  for (const [a] of rec.covered) {
    const before = chords.filter((c) => c.t < a).pop();
    if (before && !out.some((c) => Math.abs(c.t - a) < 0.5)) out.push({ t: a, name: before.name });
  }
  return { chords: out.sort((x, y) => x.t - y.t), covered: rec.covered };
}

// ---------- whole-file analysis (for videos you upload) ----------
// Decodes the file's soundtrack and reads its chords beat by beat, much faster than real time.

async function decodeAudio(file) {
  const data = await file.arrayBuffer();
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  let ctx;
  try { ctx = new OAC(1, 1, 22050); } catch { ctx = new OAC(1, 1, 44100); } // lower rate = less memory
  return ctx.decodeAudioData(data);
}

// Strum / pick moments: sudden jumps in loudness across the spectrum ("spectral flux").
// Returns [{ t, up }] where up = true for a strum that falls between two beats (likely an upstroke).
function findStrums(mono, sr) {
  const N = 1024, hop = 512;
  const re = new Float32Array(N), im = new Float32Array(N);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const maxBin = Math.min(N / 2, Math.round((5000 / sr) * N));
  let prev = new Float32Array(maxBin);
  const flux = [];
  for (let start = 0; start + N <= mono.length; start += hop) {
    for (let i = 0; i < N; i++) { re[i] = mono[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(maxBin);
    let f = 0;
    for (let k = 1; k < maxBin; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      f += Math.max(0, mag[k] - prev[k]);
    }
    prev = mag;
    flux.push(f);
  }
  const dt = hop / sr;
  const W = Math.round(0.5 / dt);
  const peaks = [];
  const loud = [...flux].sort((a, b) => a - b)[Math.floor(flux.length * 0.95)] || 1;
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] < flux[i - 1] || flux[i] < flux[i + 1]) continue;
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - W); j < Math.min(flux.length, i + W); j++) { sum += flux[j]; n++; }
    if (flux[i] < (sum / n) * 1.6 || flux[i] < loud * 0.25) continue;
    const t = (i * hop + N / 2) / sr;
    if (peaks.length && t - peaks[peaks.length - 1] < 0.12) continue;
    peaks.push(t);
  }
  // guess up-strokes: a strum that comes much sooner than the usual gap is probably on the "and"
  const gaps = peaks.slice(1).map((t, i) => t - peaks[i]).sort((a, b) => a - b);
  const usual = gaps[Math.floor(gaps.length / 2)] ?? 1;
  return peaks.map((t, i) => ({ t: Math.round(t * 100) / 100, up: i > 0 && t - peaks[i - 1] < usual * 0.62 }));
}

// onProgress(fraction 0-1). Returns { chords: [{ t, name }], strums: [{ t, up }], bpm, duration }.
// The file's soundtrack as one channel: { mono, sr }.
export async function decodeMono(file) {
  const audio = await decodeAudio(file);
  const sr = audio.sampleRate;
  const mono = audio.getChannelData(0).slice();
  for (let c = 1; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += ch[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;
  return { mono, sr };
}

export async function analyzeAudioFile(file, onProgress = () => {}) {
  const { mono, sr } = await decodeMono(file);

  // the whole song at once: beats first, then the most likely chord on each beat (chordtrack.js)
  const { chords, bpm } = await chordTrack(mono, sr, (p) => onProgress(p * 0.95));
  await new Promise((r) => setTimeout(r, 0));
  const strums = findStrums(mono, sr);
  onProgress(1);
  return { chords, strums, bpm, duration: mono.length / sr };
}

// Ask the browser for this tab's audio (Chrome/Edge) or fall back to the microphone.
export async function getTabAudio() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    preferCurrentTab: true,
    selfBrowserSurface: "include",
    systemAudio: "include",
  });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("no-audio");
  }
  return stream;
}

export async function getMicAudio() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
}
