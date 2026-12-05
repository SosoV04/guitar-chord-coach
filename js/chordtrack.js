// Reads a whole song's chords at once, the way chord sites do it:
// 1. find the beat (tempo + where each beat falls),
// 2. work out which notes are sounding, with the overtones of lower notes taken out so a
//    G chord doesn't look like Bm,
// 3. score every major and minor chord on every beat,
// 4. pick the most likely chord sequence for the whole song at once (chords tend to last a
//    few beats and change on a beat), instead of deciding moment by moment.
// Pure functions on raw samples, so it runs in the browser and in tests (test/chords.test.mjs).

const NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const LO = 28, HI = 96;                         // E1 .. C7
const HARM = [12, 19, 24, 28, 31, 34, 36];      // overtones 2-8, in semitones above the note
const HARM_W = [0.7, 0.5, 0.4, 0.3, 0.25, 0.2, 0.2];

export const TUNE = {
  stay: 0.92,      // chance a chord carries on to the next beat
  sharp: 30,       // how strongly the per-beat chord scores count against the sequence
  noChord: 0.55,   // score of "no chord" (talking, silence, drums alone)
  bass: 0.5,       // bonus for the chord's root being the lowest note
  minBeats: 2,     // a chord shorter than this many steps is folded into its neighbour
  talk: 0.65,     // chord scores are multiplied by this on beats that sound like talking
  steady: 0.8,     // ...which is when the notes change more than this from moment to moment
  keyShare: 0.6,   // if this much of the song fits one key,
  offKey: 0.12,    // chords outside that key lose this much score
  split: 1,        // steps per beat
};

// ---------- FFT ----------
export function fft(re, im) {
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

const hann = (N) => new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const pause = () => new Promise((r) => setTimeout(r, 0));

// ---------- notes sounding in one frame ----------
// mag: linear magnitudes of an FFT frame. Returns { treble: chroma[12], bass: chroma[12], energy }.
// whiten: semitones either side to compare with. sub: how much of lower notes' overtones to take out
// (w5: extra for the 5th overtone, which lands on the major third and makes minor chords look
// major). treble/bass: which notes count towards the chord and towards the bass note.
export const FEAT = { whiten: 6, sub: 0.7, w5: 4, compress: 10, trebleFrom: 40, trebleTo: 76, bassTo: 55 };
export function notesInFrame(mag, sr, N, o = FEAT) {
  const binHz = sr / N;
  const S = new Float32Array(HI - LO + 1);
  for (let m = LO; m <= HI; m++) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    const a = Math.max(1, Math.round((f * Math.pow(2, -0.45 / 12)) / binHz));
    const b = Math.min(mag.length - 1, Math.max(a, Math.round((f * Math.pow(2, 0.45 / 12)) / binHz)));
    let p = 0;
    for (let i = a; i <= b; i++) if (mag[i] > p) p = mag[i];
    S[m - LO] = p;
  }
  // whiten: compare each semitone with the average around it, so drums and the overall
  // tone colour of the recording don't decide the chord
  const W = new Float32Array(S.length);
  let energy = 0;
  for (let i = 0; i < S.length; i++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - o.whiten); j <= Math.min(S.length - 1, i + o.whiten); j++) { sum += S[j]; n++; }
    W[i] = o.whiten ? Math.max(0, S[i] - sum / n) : S[i];
    energy += S[i] * S[i];
  }
  // a note only counts if it is a local peak
  const wmax = Math.max(...W) || 1;
  const peak = new Float32Array(S.length);
  for (let i = 0; i < S.length; i++) {
    if (((i > 0 && S[i] < S[i - 1]) || (i < S.length - 1 && S[i] < S[i + 1]))) continue;
    peak[i] = Math.log1p(o.compress * W[i] / wmax);
  }
  const note = new Float32Array(S.length);
  const explained = new Float32Array(S.length);
  for (let i = 0; i < S.length; i++) {
    note[i] = Math.max(0, peak[i] - explained[i]);
    if (note[i] > 0) HARM.forEach((h, k) => { if (i + h < S.length) explained[i + h] += note[i] * HARM_W[k] * o.sub * (h === 28 ? o.w5 : 1); });
  }
  const treble = new Array(12).fill(0), bass = new Array(12).fill(0);
  for (let i = 0; i < note.length; i++) {
    const m = i + LO, pc = m % 12;
    if (m >= o.trebleFrom && m <= o.trebleTo) treble[pc] += note[i];
    if (m < o.bassTo) bass[pc] += note[i] * (m < 48 ? 1 : 0.5);
  }
  return { treble, bass, energy };
}

// ---------- beats ----------
// Onset strength (how much new sound starts at each moment), ~86 values per second at 22 kHz.
function onsetEnvelope(mono, sr) {
  const N = 1024, hop = 256;
  const re = new Float32Array(N), im = new Float32Array(N), win = hann(N);
  const maxBin = Math.min(N / 2, Math.round((6000 / sr) * N));
  let prev = new Float32Array(maxBin);
  const env = [];
  for (let start = 0; start + N <= mono.length; start += hop) {
    for (let i = 0; i < N; i++) { re[i] = mono[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(maxBin);
    let f = 0;
    for (let k = 1; k < maxBin; k++) { mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k])); f += Math.max(0, mag[k] - prev[k]); }
    prev = mag;
    env.push(f);
  }
  // remove the slow-moving part, keep the bumps
  const out = new Float32Array(env.length);
  const W = 16;
  for (let i = 0; i < env.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(env.length - 1, i + W); j++) { s += env[j]; n++; }
    out[i] = Math.max(0, env[i] - s / n);
  }
  return { env: out, dt: hop / sr, offset: N / 2 / sr };
}

// Tempo from the envelope's self-similarity, preferring something around 100 bpm.
function findPeriod(env, dt) {
  const lo = Math.round(60 / 180 / dt), hi = Math.round(60 / 55 / dt);
  let best = lo, bs = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag];
    s /= env.length - lag;
    const bpm = 60 / (lag * dt);
    s *= Math.exp(-0.5 * Math.pow(Math.log2(bpm / 100) / 0.9, 2));
    if (s > bs) { bs = s; best = lag; }
  }
  return best;
}

// Beat times: the path of evenly-ish spaced moments that lands on the most onsets.
export function findBeats(mono, sr) {
  const { env, dt, offset } = onsetEnvelope(mono, sr);
  if (env.length < 10) return { beats: [], bpm: 0, firstSound: 0 };
  const P = findPeriod(env, dt);
  const max = Math.max(...env) || 1;
  const o = env.map((x) => x / max);
  const score = new Float32Array(o.length), from = new Int32Array(o.length).fill(-1);
  for (let i = 0; i < o.length; i++) {
    let best = 0, arg = -1;
    for (let j = i - Math.round(P * 1.5); j <= i - Math.round(P * 0.67); j++) {
      if (j < 0) continue;
      const s = score[j] - 2 * Math.pow(Math.log((i - j) / P), 2) * 4;
      if (s > best || arg < 0) { best = s; arg = j; }
    }
    score[i] = o[i] + (arg >= 0 ? Math.max(0, best) : 0);
    from[i] = arg >= 0 && best > 0 ? arg : -1;
  }
  // start from the best-scoring place near the end and walk back
  let i = 0;
  for (let k = Math.max(0, o.length - P); k < o.length; k++) if (score[k] > score[i]) i = k;
  const beats = [];
  while (i >= 0) { beats.push(i * dt + offset); i = from[i]; }
  beats.reverse();
  // fill in the start and end of the song at the same tempo
  const period = P * dt;
  while (beats.length && beats[0] - period > 0) beats.unshift(beats[0] - period);
  const dur = mono.length / sr;
  while (beats.length && beats[beats.length - 1] + period < dur) beats.push(beats[beats.length - 1] + period);
  const loudest = Math.max(...env);
  const first = env.findIndex((x) => x > loudest * 0.3);
  return { beats, bpm: Math.round(60 / period), firstSound: Math.max(0, first * dt + offset - 0.05) };
}

// ---------- chords ----------
const TEMPLATES = [];
for (let root = 0; root < 12; root++) {
  for (const [q, third] of [["", 4], ["m", 3]]) {
    const v = new Array(12).fill(0);
    v[root] = 1; v[(root + third) % 12] = 1; v[(root + 7) % 12] = 1;
    TEMPLATES.push({ name: NAMES[root] + q, root, v: unit(v) });
  }
}
function unit(v) { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); }
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

// score of each chord (and "no chord" last) for one beat.
// inKey: null, or a Set of the chord names that belong to the song's key.
function beatScores(f, tune, inKey = null) {
  const total = f.treble.reduce((a, b) => a + b, 0);
  const c = unit(f.treble);
  const btotal = f.bass.reduce((a, b) => a + b, 0) || 1;
  // talking: one voice gliding around, so the notes keep changing and few sound at once.
  // A strummed chord holds the same 3+ notes for the whole beat.
  const talky = f.steady < tune.steady || f.notes < 2.2;
  const out = TEMPLATES.map((t) => {
    if (total <= 0) return 0;
    let s = dot(c, t.v) + tune.bass * (f.bass[t.root] / btotal);
    if (talky) s *= tune.talk;
    if (inKey && !inKey.has(t.name)) s -= tune.offKey;
    return s;
  });
  out.push(tune.noChord);
  return out;
}

// The chords of each major key (and its relative minor): I ii iii IV V vi, plus the two
// borrowed chords pop and worship songs use most (bVII and a major II).
function keyChords(root) {
  const n = (x, q = "") => NAMES[(root + x) % 12] + q;
  return new Set([n(0), n(2, "m"), n(4, "m"), n(5), n(7), n(9, "m"), n(10), n(2)]);
}
// Which key fits these chords (with how long each lasts) best; null if none clearly does.
function findKey(chords, tune) {
  const total = chords.reduce((a, c) => a + c.dur, 0);
  if (!total) return null;
  let best = null;
  for (let root = 0; root < 12; root++) {
    const set = keyChords(root);
    // the core six count fully, the borrowed two only a little
    const core = new Set([...set].slice(0, 6));
    const fit = chords.reduce((a, c) => a + (core.has(c.name) ? c.dur : set.has(c.name) ? c.dur * 0.3 : 0), 0) / total;
    if (!best || fit > best.fit) best = { root, set, fit };
  }
  return best.fit >= tune.keyShare ? best : null;
}

// Most likely chord on every beat, all at once (Viterbi).
function bestPath(scores, tune) {
  const K = scores[0].length, change = Math.log((1 - tune.stay) / (K - 1)), stay = Math.log(tune.stay);
  let prev = scores[0].map((s) => tune.sharp * s);
  const back = [];
  for (let b = 1; b < scores.length; b++) {
    let top = 0;
    for (let k = 1; k < K; k++) if (prev[k] > prev[top]) top = k;
    const cur = new Array(K), from = new Array(K);
    for (let k = 0; k < K; k++) {
      const s1 = prev[k] + stay, s2 = prev[top] + change;
      if (s1 >= s2) { cur[k] = s1; from[k] = k; } else { cur[k] = s2; from[k] = top; }
      cur[k] += tune.sharp * scores[b][k];
    }
    back.push(from);
    prev = cur;
  }
  let k = 0;
  for (let j = 1; j < K; j++) if (prev[j] > prev[k]) k = j;
  const path = [k];
  for (let b = back.length - 1; b >= 0; b--) { k = back[b][k]; path.push(k); }
  return path.reverse();
}

// mono: Float32Array of the soundtrack. Returns { chords: [{ t, name }], beats, bpm }.
export async function chordTrack(mono, sr, onProgress = () => {}, tune = TUNE) {
  const bf = await beatFeatures(mono, sr, onProgress, tune);
  if (!bf.perBeat) return { chords: [], beats: bf.found.beats, bpm: bf.found.bpm };
  const { found, beats, perBeat } = bf;
  const { bpm } = found;
  // first pass: any chord. Then find the song's key and go again, keeping out chords that
  // don't belong to it unless the sound really insists (talking, noise and passing notes
  // otherwise turn into stray chords)
  let path = bestPath(perBeat.map((f) => beatScores(f, tune)), tune);
  const key = findKey(runsOf(path, beats).filter((r) => r.k < TEMPLATES.length).map((r) => ({ name: TEMPLATES[r.k].name, dur: r.dur })), tune);
  if (key) path = bestPath(perBeat.map((f) => beatScores(f, tune, key.set)), tune);
  // tidy: fold very short chords into the one before
  const runs = [];
  path.forEach((k, b) => { if (!runs.length || runs[runs.length - 1].k !== k) runs.push({ k, b, n: 1 }); else runs[runs.length - 1].n++; });
  const kept = [];
  for (const r of runs) {
    if (r.n < tune.minBeats && kept.length) { kept[kept.length - 1].n += r.n; continue; }
    if (kept.length && kept[kept.length - 1].k === r.k) { kept[kept.length - 1].n += r.n; continue; }
    kept.push({ ...r });
  }
  const chords = [];
  for (const r of kept) {
    const name = r.k < TEMPLATES.length ? TEMPLATES[r.k].name : null;
    // the first chord starts with the first strum, not at the start of the beat grid
    const nextT = beats[kept[kept.indexOf(r) + 1]?.b] ?? Infinity;
    const first = !chords.length && found.firstSound < nextT ? found.firstSound : 0;
    const t = Math.round(Math.max(beats[r.b], first) * 100) / 100;
    if (name && chords[chords.length - 1]?.name !== name) chords.push({ t, name }); // gaps (talking, silence) are skipped
  }
  onProgress(1);
  return { chords, beats: found.beats, bpm, key: key ? NAMES[key.root] : null };
}

// The beat grid and, for every beat, which notes sound (treble and bass), how steady they are
// and how many sound at once (talking has few and they keep changing).
export async function beatFeatures(mono, sr, onProgress = () => {}, tune = TUNE) {
  const found = findBeats(mono, sr);
  // judge chords on half beats, so a change still lands in the right place when the tempo
  // was read as 2/3 or 3/2 of the real one
  const beats = tune.split > 1 ? found.beats.flatMap((t, i, a) => {
    const next = a[i + 1] ?? t + (t - (a[i - 1] ?? t - 0.5));
    return Array.from({ length: tune.split }, (_, k) => t + (k * (next - t)) / tune.split);
  }) : found.beats;
  onProgress(0.15);
  await pause();
  // pitch frames: ~0.37 s windows, every ~0.09 s
  const N = sr <= 24000 ? 8192 : 16384, hop = N / 4;
  const re = new Float32Array(N), im = new Float32Array(N), win = hann(N), mag = new Float32Array(N / 2);
  const frames = [];
  let last = performance.now();
  for (let start = 0; start + N <= mono.length; start += hop) {
    for (let i = 0; i < N; i++) { re[i] = mono[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    const f = notesInFrame(mag, sr, N);
    const tot = f.treble.reduce((a, b) => a + b, 0) || 1;
    f.notes = f.treble.filter((x) => x / tot > 0.12).length; // how many notes are clearly sounding
    const prev = frames[frames.length - 1];
    f.steady = prev ? dot(unit(f.treble), unit(prev.treble)) : 1; // same notes as a moment ago?
    frames.push({ t: (start + N / 2) / sr, ...f });
    if (performance.now() - last > 40) { onProgress(0.15 + 0.8 * (start / mono.length)); await pause(); last = performance.now(); }
  }
  if (!frames.length || beats.length < 2) return { found, beats, perBeat: null };
  // average the notes over each beat
  const quiet = Math.max(...frames.map((f) => f.energy)) * 1e-4;
  const perBeat = [];
  for (let b = 0; b < beats.length; b++) {
    const t0 = beats[b], t1 = beats[b + 1] ?? t0 + (beats[b] - beats[b - 1]);
    const inside = frames.filter((f) => f.t >= t0 && f.t < t1);
    const use = inside.length ? inside : [frames.reduce((a, f) => (Math.abs(f.t - (t0 + t1) / 2) < Math.abs(a.t - (t0 + t1) / 2) ? f : a))];
    const treble = new Array(12).fill(0), bass = new Array(12).fill(0);
    let loud = 0, steady = 0, notes = 0;
    for (const f of use) {
      f.treble.forEach((x, i) => { treble[i] += x; });
      f.bass.forEach((x, i) => { bass[i] += x; });
      loud += f.energy; steady += f.steady; notes += f.notes;
    }
    const n = use.length;
    perBeat.push({ treble: loud / n < quiet ? new Array(12).fill(0) : treble, bass, steady: steady / n, notes: notes / n });
  }
  return { found, beats, perBeat };
}

// Every beat's score for each of the 24 chords (index: see chordIndex) and, last, "no chord".
export const beatChordScores = (perBeat, tune = TUNE) => perBeat.map((f) => beatScores(f, tune));
// Index of a chord's plain major/minor version in beatChordScores rows ("E2" and "Esus2" -> E,
// "C#m7" -> C#m), or -1.
export function chordIndex(name) {
  const m = /^([A-G])(#|b)?(.*)$/.exec(String(name).trim());
  if (!m) return -1;
  const pc = ("C D EF G A B".indexOf(m[1]) + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12) % 12;
  const minor = /^(m(?!aj)|min|-)/.test(m[3]);
  return TEMPLATES.findIndex((t) => t.root === pc && t.name.endsWith("m") === minor);
}
export const NO_CHORD = TEMPLATES.length;

function runsOf(path, beats) {
  const runs = [];
  path.forEach((k, b) => {
    const dur = (beats[b + 1] ?? beats[b] + 0.5) - beats[b];
    if (runs.length && runs[runs.length - 1].k === k) runs[runs.length - 1].dur += dur;
    else runs.push({ k, dur });
  });
  return runs;
}
