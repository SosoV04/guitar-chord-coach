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

export class ChordDetector {
  // getTime(): current video time in seconds. isPlaying(): whether to analyse right now.
  // onChord(name, time): called when a new steady chord starts.
  // onFrame(name|null, score): called every frame, for the live status display.
  constructor({ getTime, isPlaying, onChord, onFrame }) {
    Object.assign(this, { getTime, isPlaying, onChord, onFrame });
    this.history = [];
    this.current = null;
  }

  async start(stream) {
    this.stream = stream;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.src = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 16384;
    this.analyser.smoothingTimeConstant = 0;
    this.src.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.frequencyBinCount);
    this.timer = setInterval(() => this.tick(), 150);
  }

  reset() {
    this.history = [];
    this.current = null;
  }

  tick() {
    if (!this.isPlaying()) { this.reset(); this.onFrame?.(null, 0, false); return; }
    const t = this.getTime();
    const last = this.history[this.history.length - 1];
    if (last && (t < last.t || t - last.t > 1.5)) this.reset(); // user seeked
    this.analyser.getFloatFrequencyData(this.buf);
    const frame = chromaFromSpectrum(this.buf, this.ctx.sampleRate, this.analyser.fftSize);
    const m = matchChord(frame, this.current);
    this.onFrame?.(m?.name ?? null, m?.score ?? 0, true);
    this.history.push({ t, name: m?.name ?? null });
    if (this.history.length > 7) this.history.shift();

    // a chord counts once it wins at least 3 of the last 7 frames and most of the
    // frames where any chord was heard (gaps between strums don't count against it)
    const counts = {};
    let heard = 0;
    for (const h of this.history) if (h.name) { counts[h.name] = (counts[h.name] ?? 0) + 1; heard++; }
    const [name, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const needed = this.current ? 4 : 3; // changing away from a chord needs a bit more evidence
    if (name && n >= needed && n * 2 > heard && name !== this.current) {
      this.current = name;
      const first = this.history.find((h) => h.name === name);
      // the FFT window looks ~0.35s into the past, so start the chord a little earlier
      this.onChord(name, Math.max(0, first.t - 0.2));
    }
  }

  stop() {
    clearInterval(this.timer);
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.ctx?.close();
    this.reset();
  }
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
