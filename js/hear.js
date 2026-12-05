// Checks what you play into the microphone in the "Play it" game.
//
// The game always knows what you *should* be playing, so instead of guessing which of 24 chords
// is sounding (the Play along detector's job), this asks a simpler, more reliable question:
// "did a new strum or pick just happen, and does it sound like the chord or note on screen,
// more than the other chords in this song?"
//
// 1. Onsets: a fast loudness tracker spots the moment you strum or pick (a sudden jump above the
//    room's background level, which is learned automatically). That gives the exact timing and
//    stops a chord that is still ringing from counting again.
// 2. Pitch: a high-resolution spectrum is turned into a 1-per-semitone spectrum that keeps the
//    octave, and compared with what the real chord shape (or tab note) produces on a guitar,
//    including each string's overtones.
import { findChord, shapeName, transposeName } from "./chords.js";

const OPEN_MIDI = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4
const NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const LO = 38, HI = 100;                         // semitone range we look at (D2 .. E7)
const HARM = [0, 12, 19, 24, 28, 31];            // overtones 1-6, in semitones above the note
const HARM_W = [1, 0.8, 0.6, 0.5, 0.4, 0.3];
const COMMON = ["Em", "Am", "C", "G", "D", "E", "A", "Dm", "F"]; // wrong chords a beginner might play

// ---------- tuning (checked against simulated guitar in test/hear.test.mjs) ----------
export const TUNE = {
  chordMin: 0.5,       // how close the sound must be to the chord's shape (0-1)
  chordMargin: 0.03,   // ...and it may only trail the closest other chord by this much
  noteShare: 0.65,     // a tab note must be at least this strong compared with the strongest note
  onsetRise: 7,        // dB jump in ~15 ms that counts as a strum or pick
  onsetAboveFloor: 12, // and it must be this many dB above the room's background
  frameAboveFloor: 8,  // pitch frames quieter than this over the background are ignored
};

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------- semitone spectrum ----------
// db: Float32Array from AnalyserNode.getFloatFrequencyData (or the same thing computed offline).
// Returns { L: compressed semitone spectrum (index m - LO), level: dB of the loudest peak }.
export function semitoneSpectrum(db, sampleRate, fftSize) {
  const binHz = sampleRate / fftSize;
  const S = new Float32Array(HI - LO + 1);
  let max = 0;
  for (let m = LO; m <= HI; m++) {
    const f = midiHz(m);
    const a = Math.max(1, Math.floor((f * Math.pow(2, -0.4 / 12)) / binHz));
    const b = Math.max(a, Math.min(db.length - 1, Math.ceil((f * Math.pow(2, 0.4 / 12)) / binHz)));
    let peak = 0;
    for (let i = a; i <= b; i++) {
      const v = Math.pow(10, db[i] / 20);
      if (v > peak && isFinite(v)) peak = v;
    }
    S[m - LO] = peak;
    if (peak > max) max = peak;
  }
  const L = new Float32Array(S.length);
  if (max > 0) for (let i = 0; i < S.length; i++) L[i] = Math.log1p(30 * S[i] / max);
  return { L, level: max > 0 ? 20 * Math.log10(max) : -200 };
}

// ---------- what a chord or a note should sound like ----------
// name: the chord that sounds. With a capo, it's the lower shape played capo frets higher.
function notesOfChord(name, capo = 0) {
  const shape = findChord(shapeName(name, capo));
  if (shape) return shape.frets.map((f, s) => (f >= 0 ? OPEN_MIDI[s] + f + capo : null)).filter((m) => m !== null);
  // unknown chord: a plain triad in the middle of the guitar's range
  const m = /^([A-G](?:#|b)?)(m(?!aj))?/.exec(String(name));
  const pc = m ? { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 }[m[1]] : undefined;
  if (pc === undefined) return [];
  const root = 40 + ((pc - 4 + 12) % 12);
  return [root, root + 7, root + 12, root + (m[2] ? 15 : 16), root + 19];
}

function template(notes) {
  const T = new Float32Array(HI - LO + 1);
  for (const n of notes) HARM.forEach((h, k) => { const i = n + h - LO; if (i >= 0 && i < T.length) T[i] += HARM_W[k]; });
  return unit(T);
}
function unit(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// the "root" chord (A7 -> A, F#m7 -> F#m): a chord counts as right if you play its plain version
function family(name) {
  const m = /^([A-G](?:#|b)?)(m(?!aj))?/.exec(String(name));
  if (!m) return name;
  const pc = { "C#": "C#", Db: "C#", "D#": "Eb", Eb: "Eb", "F#": "F#", Gb: "F#", "G#": "Ab", Ab: "Ab", "A#": "Bb", Bb: "Bb" }[m[1]] ?? m[1];
  return pc + (m[2] ? "m" : "");
}

// Set up the chords to compare against for one song (names are the chords that sound; the
// common beginner shapes are moved up by the capo too).
export function chordBook(songChordNames, capo = 0) {
  const names = [...new Set([...songChordNames, ...COMMON.map((n) => transposeName(n, capo))])];
  const book = new Map();
  book.capo = capo;
  for (const name of names) {
    const notes = notesOfChord(name, capo);
    if (notes.length) book.set(name, { name, family: family(name), T: template(notes) });
  }
  return book;
}

// How well each chord in the book fits this frame (cosine similarity, 0-1).
export function chordScores(L, book) {
  const u = unit(L);
  const out = new Map();
  for (const [name, c] of book) out.set(name, dot(u, c.T));
  return out;
}

// Is this frame the target chord? Close enough to its shape, and not clearly another chord.
export function isChord(L, target, book, tune = TUNE) {
  if (!book.has(target)) book.set(target, { name: target, family: family(target), T: template(notesOfChord(target, book.capo || 0)) });
  const scores = chordScores(L, book);
  const mine = scores.get(target);
  const fam = book.get(target).family;
  let other = 0;
  for (const [name, s] of scores) if (book.get(name).family !== fam) other = Math.max(other, s);
  return { ok: mine >= tune.chordMin && mine >= other - tune.chordMargin, score: mine, other };
}

// Strength of each note (with its overtones) relative to the strongest note right now.
export function noteStrengths(L) {
  const sal = new Float32Array(L.length);
  let max = 0;
  for (let i = 0; i < L.length; i++) {
    let s = 0;
    HARM.forEach((h, k) => { if (i + h < L.length) s += HARM_W[k] * L[i + h]; });
    sal[i] = s;
    if (s > max) max = s;
  }
  if (max > 0) for (let i = 0; i < sal.length; i++) sal[i] /= max;
  return sal;
}

// Is any of these exact notes (MIDI numbers) clearly sounding?
// The note must stand out from the notes a semitone either side, so a wrong fret doesn't count.
export function hasNote(L, midis, tune = TUNE) {
  const sal = noteStrengths(L);
  let best = 0;
  for (const m of midis) {
    const i = m - LO;
    if (i < 1 || i >= sal.length - 1) continue;
    if (sal[i] < sal[i - 1] || sal[i] < sal[i + 1]) continue;
    best = Math.max(best, sal[i]);
  }
  return { ok: best >= tune.noteShare, score: best };
}

// What it sounds like you're playing, for the "I hear" box.
export function describe(L, book) {
  const scores = chordScores(L, book);
  let best = null, bs = 0;
  for (const [name, s] of scores) if (s > bs) { bs = s; best = name; }
  if (best && bs >= TUNE.chordMin + 0.05) return shapeName(best, book.capo || 0); // the shape you'd play
  const sal = noteStrengths(L);
  let i = 0;
  for (let k = 1; k < sal.length; k++) if (sal[k] > sal[i]) i = k;
  return NAMES[(i + LO) % 12];
}

// ---------- onsets (the moment you strum or pick) ----------
// Feed it short blocks of samples; it learns the background level and reports sudden jumps.
export class OnsetTracker {
  constructor(sampleRate, tune = TUNE) {
    this.tune = tune;
    this.block = Math.round(sampleRate * 0.0055) || 256; // ~5.5 ms blocks
    this.dt = this.block / sampleRate;
    this.hist = [];              // recent block levels (dB)
    this.floor = -70;            // background level (dB), learned
    this.lastOnset = -1;
    this.carry = new Float32Array(0);
    this.t = 0;                  // seconds of audio seen so far
    this.hp = 0; this.prevX = 0;
  }

  // samples: Float32Array of new audio. Returns onset times (seconds of audio, block end).
  push(samples) {
    const all = new Float32Array(this.carry.length + samples.length);
    all.set(this.carry); all.set(samples, this.carry.length);
    const out = [];
    let i = 0;
    for (; i + this.block <= all.length; i += this.block) {
      let e = 0;
      for (let k = i; k < i + this.block; k++) {
        // first difference: tilts towards the bright click of a pick or strum, so a new note
        // stands out even while the last one is still ringing
        this.hp = all[k] - this.prevX;
        this.prevX = all[k];
        e += this.hp * this.hp;
      }
      const db = 10 * Math.log10(e / this.block + 1e-12);
      this.t += this.dt;
      // background: follows quiet moments quickly, loud ones very slowly
      this.floor += (db < this.floor ? 0.08 : 0.0015) * (db - this.floor);
      const past = this.hist.slice(-6, -2);                    // ~11-33 ms ago
      const before = past.length ? Math.min(...past) : db;
      if (db - before >= this.tune.onsetRise && db - this.floor >= this.tune.onsetAboveFloor && this.t - this.lastOnset > 0.08) {
        this.lastOnset = this.t;
        out.push(this.t);
      }
      this.hist.push(db);
      if (this.hist.length > 40) this.hist.shift();
    }
    this.carry = all.slice(i);
    return out;
  }
  get level() { return this.hist.length ? this.hist[this.hist.length - 1] : -120; }
}

// ---------- spectrum of just the sound after a strum ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
const scratch = {};
// samples: the audio from just after a strum up to now (or the next strum). Zero-padded so the
// semitone spectrum still separates the low strings.
export function spectrumOf(samples, sampleRate) {
  const N = sampleRate <= 24000 ? 8192 : 16384;
  if (!scratch[N]) scratch[N] = { re: new Float32Array(N), im: new Float32Array(N), db: new Float32Array(N / 2) };
  const { re, im, db } = scratch[N];
  const n = Math.min(samples.length, N);
  re.fill(0); im.fill(0);
  for (let i = 0; i < n; i++) re[i] = samples[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));
  fft(re, im);
  for (let k = 0; k < N / 2; k++) db[k] = 20 * Math.log10(Math.hypot(re[k], im[k]) / n + 1e-20);
  return semitoneSpectrum(db, sampleRate, N);
}

// Keeps the last couple of seconds of microphone audio, numbered by sample.
export class AudioTape {
  constructor(sampleRate, seconds = 2.5) {
    this.sr = sampleRate;
    this.buf = new Float32Array(Math.round(sampleRate * seconds));
    this.n = 0; // samples written so far
  }
  push(samples) {
    let e = 0;
    for (let i = 0; i < samples.length; i++) { this.buf[(this.n + i) % this.buf.length] = samples[i]; e += samples[i] * samples[i]; }
    this.n += samples.length;
    // background level (dB): follows quiet moments quickly, loud ones very slowly
    const db = 10 * Math.log10(e / (samples.length || 1) + 1e-12);
    this.floor = this.floor === undefined ? db : this.floor + (db < this.floor ? 0.1 : 0.002) * (db - this.floor);
  }
  get time() { return this.n / this.sr; }
  // audio between two times (seconds on the tape), or null if it has already been overwritten
  slice(t0, t1) {
    const a = Math.round(t0 * this.sr), b = Math.min(this.n, Math.round(t1 * this.sr));
    if (b <= a || a < this.n - this.buf.length) return null;
    const out = new Float32Array(b - a);
    for (let i = 0; i < out.length; i++) out[i] = this.buf[(a + i) % this.buf.length];
    return out;
  }
}

// in a fast riff, a pick should match the note written closest to when it happened
function notesNear(notes, t) {
  const near = notes.filter((n) => Math.abs(n.t - t) <= 0.1).map((n) => n.midi);
  if (near.length) return near;
  const closest = notes.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  return [closest.midi];
}

// ---------- the judge: turns strums + pitch into "you played the cue" ----------
// Everything here is in tape seconds (time since the microphone opened); the game converts to
// song time. A cue is { kind: "chord", name } or { kind: "notes", notes: [{ t, midi }] } (song times).
export class Judge {
  constructor(songChordNames, tune = TUNE, capo = 0) {
    this.tune = tune;
    this.book = chordBook(songChordNames, capo);
    this.onsets = []; // { t, song, used }
  }
  reset() { this.onsets = []; }
  addOnset(t, song) { this.onsets.push({ t, song, used: false }); if (this.onsets.length > 40) this.onsets.shift(); }

  // now: tape time. from/to: song-time window in which the cue may be played.
  // Returns the onset that played the cue, or null.
  check(tape, now, cue, from, to) {
    return this.checkMany(tape, now, [{ spec: cue, from, to, t: (from + to) / 2 }])?.onset ?? null;
  }

  // Several cues at once (fast runs): each new pick sound is matched to whichever waiting cue
  // it fits, nearest in time first, so a missed note doesn't swallow the next one's pick.
  // cues: [{ spec, from, to, t }]. Returns { onset, cue } or null.
  checkMany(tape, now, cues) {
    for (let i = 0; i < this.onsets.length; i++) {
      const o = this.onsets[i];
      if (o.used) continue;
      const fits = cues.filter((c) => o.song >= c.from && o.song <= c.to);
      if (!fits.length) { if (now - o.t > 1) o.used = true; continue; }
      const chord = fits.some((c) => c.spec.kind === "chord");
      const next = this.onsets.slice(i + 1).find((x) => x.t > o.t + 0.05);
      const end = Math.min(now, next ? next.t - 0.01 : Infinity, o.t + 0.4);
      const span = end - o.t;
      const enough = chord ? 0.18 : 0.08;
      // judge on what came after the strum only; wait until there's enough of it, unless the
      // next strum already cut it short
      if (span < enough && !(next && span >= 0.06)) continue;
      const audio = tape.slice(o.t + 0.012, end);
      if (!audio) { o.used = true; continue; }
      const { L } = spectrumOf(audio, tape.sr);
      fits.sort((a, b) => Math.abs(a.t - o.song) - Math.abs(b.t - o.song));
      for (const c of fits) {
        const r = c.spec.kind === "chord" ? isChord(L, c.spec.name, this.book, this.tune) : hasNote(L, notesNear(c.spec.notes, o.song), this.tune);
        if (r.ok) { o.used = true; return { onset: o, cue: c }; }
      }
      // give it one more look with more sound, then let it go: a wrong chord or a noise
      if (next || span >= 0.38) o.used = true;
    }
    return null;
  }

  // Notes played without a clear pick sound (soft picking, legato, a slide into the note): is
  // the note's pitch there now, when it wasn't just before? t0..t1: tape times around when the
  // note is due; midis: the note(s).
  heardWithoutPick(tape, t0, t1, midis) {
    const now = tape.slice(t0, t1), before = tape.slice(t0 - 0.25, t0);
    if (!now || now.length < tape.sr * 0.08) return false;
    let e = 0;
    for (const x of now) e += x * x;
    if (10 * Math.log10(e / now.length + 1e-12) < (tape.floor ?? -90) + 12) return false; // just the room
    const a = hasNote(spectrumOf(now, tape.sr).L, midis, this.tune);
    if (!a.ok) return false;
    if (!before) return true;
    const b = hasNote(spectrumOf(before, tape.sr).L, midis, this.tune);
    return !b.ok || a.score > b.score + 0.15; // already ringing from before doesn't count
  }

  // after a hit, the rest of that strum (and its echoes) shouldn't count for the next cue
  consumeBefore(o) { for (const x of this.onsets) if (x.t <= o.t + 0.06) x.used = true; }
}
