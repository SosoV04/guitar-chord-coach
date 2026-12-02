// Live chord detection from an audio stream, entirely in the browser.
// Method: FFT -> 12-note "chroma" profile -> compare with major/minor chord templates
// -> smooth over ~1 second so a chord is only reported once it has held steady.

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

// ---------- checking what you play (game mode) ----------
// Reduces any chord name to the major/minor triad the detector knows: "A7" -> "A", "F#m7" -> "F#m".
const PCS = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
export function triadOf(name) {
  const m = /^([A-G](?:#|b)?)(.*)$/.exec(String(name).trim());
  if (!m || PCS[m[1]] === undefined) return null;
  const minor = /^m(?!aj)/.test(m[2]);
  return { root: PCS[m[1]], name: NOTE_NAMES[PCS[m[1]]] + (minor ? "m" : "") };
}

// Does this frame sound like the chord we want? Accepts it when the wanted chord is the best
// match, or within a whisker of it (open-string voicings blur the line between e.g. G and Em).
export function hearsChord(frame, target) {
  const want = triadOf(target);
  if (!want || frame.energy < 1e-7) return false;
  const max = Math.max(...frame.chroma);
  if (max <= 0) return false;
  const total = frame.chroma.reduce((a, b) => a + b, 0);
  const sorted = [...frame.chroma].sort((a, b) => b - a);
  if ((sorted[0] + sorted[1] + sorted[2]) / total < 0.4) return false;
  const c = normalize(frame.chroma.map((x) => Math.log1p(20 * x / max)));
  const bmax = Math.max(...frame.bass) || 1;
  let best = 0, mine = 0;
  for (const t of TEMPLATES) {
    const score = dot(c, t.v) + BASS_WEIGHT * (frame.bass[t.root] / bmax);
    best = Math.max(best, score);
    if (t.name === want.name) mine = score;
  }
  return mine >= 0.66 && mine >= best - 0.04;
}

// The few strongest notes right now (pitch classes), for riffs where notes ring into each other.
export function strongNotes(frame, k = 2, minShare = 0.15) {
  if (frame.energy < 1e-7) return [];
  const total = frame.chroma.reduce((a, b) => a + b, 0) || 1;
  return frame.chroma.map((v, pc) => ({ pc, share: v / total }))
    .sort((a, b) => b.share - a.share).slice(0, k).filter((n) => n.share >= minShare).map((n) => n.pc);
}

// Strongest note being played (pitch class 0-11), or null if nothing clear.
export function loudestNote(frame) {
  if (frame.energy < 1e-7) return null;
  const total = frame.chroma.reduce((a, b) => a + b, 0);
  let pc = 0;
  for (let i = 1; i < 12; i++) if (frame.chroma[i] > frame.chroma[pc]) pc = i;
  return frame.chroma[pc] / total > 0.3 ? pc : null;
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
  constructor({ getTime, isPlaying, onChord, onFrame }) {
    Object.assign(this, { getTime, isPlaying, onChord, onFrame });
    this.smoother = new ChordSmoother();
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
    this.timer = setInterval(() => this.tick(), 150);
  }

  reset() { this.smoother.reset(); }

  tick() {
    if (!this.isPlaying()) { this.reset(); this.onFrame?.(null, 0, false); return; }
    const t = this.getTime();
    this.analyser.getFloatFrequencyData(this.buf);
    const frame = chromaFromSpectrum(this.buf, this.ctx.sampleRate, this.analyser.fftSize);
    const m = matchChord(frame, this.smoother.current);
    this.onFrame?.(m?.name ?? null, m?.score ?? 0, true);
    const change = this.smoother.push(t, m?.name ?? null);
    if (change) this.onChord(change.name, change.t);
  }

  stop() {
    clearInterval(this.timer);
    try { this.src?.disconnect(this.analyser); } catch { /* already gone */ }
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.ownCtx?.close();
    this.reset();
  }
}

// ---------- whole-file analysis (for videos you upload) ----------
// Decodes the file's soundtrack and runs the same detector over it, much faster than real time.

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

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

// onProgress(fraction 0-1). Returns { chords: [{ t, name }], strums: [{ t, up }] }.
export async function analyzeAudioFile(file, onProgress = () => {}) {
  const audio = await decodeAudio(file);
  const sr = audio.sampleRate;
  const mono = audio.getChannelData(0).slice();
  for (let c = 1; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += ch[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;

  // same window length (~0.35s) as the live analyser
  const N = sr <= 24000 ? 8192 : 16384;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N);
  const re = new Float32Array(N), im = new Float32Array(N), db = new Float32Array(N / 2);
  const smoother = new ChordSmoother();
  const out = [];
  const hop = 0.15;
  const duration = mono.length / sr;
  let lastYield = performance.now();

  for (let t = N / sr; t <= duration; t += hop) {
    const end = Math.round(t * sr);
    for (let i = 0; i < N; i++) { re[i] = mono[end - N + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < N / 2; k++) db[k] = 20 * Math.log10(Math.hypot(re[k], im[k]) / N);
    const frame = chromaFromSpectrum(db, sr, N);
    const m = matchChord(frame, smoother.current);
    const change = smoother.push(t, m?.name ?? null);
    if (change) out.push(change);
    if (performance.now() - lastYield > 40) { // keep the page responsive
      onProgress(t / duration);
      await new Promise((r) => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }
  onProgress(1);
  // drop blips: a "chord" that lasts under a second is almost always the moment between two chords
  const steady = out.filter((c, i) => !out[i + 1] || out[i + 1].t - c.t >= 1);
  const chords = steady.filter((c, i) => i === 0 || c.name !== steady[i - 1].name);
  await new Promise((r) => setTimeout(r, 0));
  return { chords, strums: findStrums(mono, sr), duration };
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
