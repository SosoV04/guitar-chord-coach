// Times a chord chart from a recording of the whole song (Play along with a chart + audio).
//
// The chart is the answer key: only its chords, in its sections. The recording only decides
// WHEN: the beat is found, every beat gets a score for each chord (chordtrack.js), and the
// most likely walk through the chart's sections is found (Viterbi). Each section plays its
// chords in order; when it ends, the next section is usually the one the chart has next, but
// the recording may repeat a chorus or skip a verse, and stretches with no chords (talking,
// a count-in) are allowed. From the strums on the beat grid it also works out the bar length
// and the strumming pattern.
import { beatFeatures, beatChordScores, chordIndex, NO_CHORD, TUNE } from "./chordtrack.js";
import { onsets } from "./align.js";
import { transposeName } from "./chords.js";

export const CHART_TUNE = { stay: 0.72, sharp: 30, noChord: 0.5, nextInChart: 0.75, gapStay: 0.9 };

// chart: { sections: [{ name, chords }], order: [section index, ...] }
// Returns { chords: [{ beat, t, name, section, first }], beats, bpm, barBeats, barStart, strum,
// endBeat, shift (semitones the recording is above the chart), chart (in the recording's key) }.
export async function chartTrack(mono, sr, chart, onProgress = () => {}, tune = CHART_TUNE) {
  const bf = await beatFeatures(mono, sr, (p) => onProgress(p * 0.9), TUNE);
  if (!bf.perBeat) return null;
  const { beats, perBeat, found } = bf;
  const scores = beatChordScores(perBeat, { ...TUNE, noChord: tune.noChord });

  // the recording may be in another key than the chart (another capo, or the chart is written
  // in a different key): try every key and keep the one the recording fits best
  let best = null;
  for (let shift = 0; shift < 12; shift++) {
    const named = shift ? { ...chart, sections: chart.sections.map((sec) => ({ ...sec, chords: sec.chords.map((n) => transposeName(n, shift)) })) } : chart;
    const run = walk(named, scores, tune);
    if (shift === 0) run.logp += 0.5 * beats.length * 0.05; // the chart's own key, unless another is clearly better
    if (!best || run.logp > best.logp) best = { ...run, shift, chart: named };
  }
  const { path, states } = best;
  chart = best.chart;
  const B = beats.length;
  onProgress(0.95);

  // a new entry every time the walk moves to another chord of the chart
  const chords = [];
  let endBeat = B;
  for (let b = 0; b < B; b++) {
    const st = states[path[b]];
    if (b && path[b] === path[b - 1]) continue;
    if (st.k < 0) { if (chords.length) chords.push({ beat: b, t: beats[b], name: null }); continue; }
    chords.push({ beat: b, t: beats[b], name: st.name, section: chart.sections[st.k].name, first: st.i === 0 });
  }
  // drop gaps (and chords repeated right after a gap) at the end; keep the gaps in between
  while (chords.length && !chords[chords.length - 1].name) endBeat = chords.pop().beat;
  const merged = chords.filter((c, i) => !(i && c.name && c.name === chords[i - 1].name && !c.first));

  // bar length, bar lines and strumming pattern from where chords change and where strums are
  const { barBeats, barStart } = findBars(merged.filter((c) => c.name).map((c) => c.beat));
  const strum = strumPattern(onsets(...downTo22k(mono, sr)), beats, barBeats, barStart);
  onProgress(1);
  return { chords: merged, beats, bpm: found.bpm, barBeats, barStart, strum, endBeat, shift: best.shift, chart };
}

// The most likely walk through the chart's sections, beat by beat (Viterbi). States: every chord
// of every section, plus one "no chord" state (talking, a count-in, a break).
function walk(chart, scores, tune) {
  const states = [];
  const firstOf = [], lastOf = [];
  chart.sections.forEach((sec, k) => {
    firstOf[k] = states.length;
    sec.chords.forEach((name, i) => states.push({ k, i, name, col: chordIndex(name) }));
    lastOf[k] = states.length - 1;
  });
  const GAP = states.length;
  states.push({ k: -1, name: null, col: NO_CHORD });
  const K = chart.sections.length;

  // which section tends to follow which, from the chart's own order
  const follow = Array.from({ length: K }, () => new Array(K).fill(0.15));
  chart.order.forEach((k, j) => { if (j + 1 < chart.order.length) follow[k][chart.order[j + 1]] += 1; });
  const nextLog = follow.map((row) => {
    const sum = row.reduce((a, b) => a + b, 0);
    return row.map((x) => Math.log((x / sum) * (1 - 0.05)));
  });
  const L = Math.log;
  const stay = L(tune.stay), move = L(1 - tune.stay);
  const toGap = L(1 - tune.stay) + L(0.05);
  const startLog = new Array(K).fill(L(0.3 / K));
  startLog[chart.order[0]] = L(0.7);

  const S = states.length, B = scores.length;
  const emit = (b, s) => tune.sharp * (states[s].col >= 0 ? scores[b][states[s].col] : 0);
  let prev = new Float64Array(S).fill(-Infinity);
  for (let k = 0; k < K; k++) prev[firstOf[k]] = startLog[k] + emit(0, firstOf[k]);
  prev[GAP] = L(0.5) + emit(0, GAP);
  const back = new Int32Array(B * S);
  for (let b = 1; b < B; b++) {
    const cur = new Float64Array(S).fill(-Infinity);
    const set = (to, from, v) => { if (v > cur[to]) { cur[to] = v; back[b * S + to] = from; } };
    for (let s = 0; s < GAP; s++) {
      if (prev[s] === -Infinity) continue;
      const st = states[s];
      set(s, s, prev[s] + stay);
      if (s < lastOf[st.k]) set(s + 1, s, prev[s] + move);
      else {
        for (let k = 0; k < K; k++) set(firstOf[k], s, prev[s] + move + nextLog[st.k][k]);
        set(GAP, s, prev[s] + toGap);
      }
    }
    if (prev[GAP] > -Infinity) {
      set(GAP, GAP, prev[GAP] + L(tune.gapStay));
      for (let k = 0; k < K; k++) set(firstOf[k], GAP, prev[GAP] + L(1 - tune.gapStay) + startLog[k]);
    }
    for (let s = 0; s < S; s++) if (cur[s] > -Infinity) cur[s] += emit(b, s);
    prev = cur;
  }
  let s = 0;
  for (let j = 1; j < S; j++) if (prev[j] > prev[s]) s = j;
  const logp = prev[s];
  const path = new Int32Array(B);
  for (let b = B - 1; b >= 0; b--) { path[b] = s; if (b) s = back[b * S + s]; }
  return { path, states, logp };
}

// Chords mostly change on the first beat of a bar: try 3 and 4 beats a bar at every offset.
export function findBars(changeBeats) {
  let best = { barBeats: 4, barStart: 0, fit: -1 };
  for (const bar of [4, 3]) {
    for (let p = 0; p < bar; p++) {
      const fit = changeBeats.filter((b) => (((b - p) % bar) + bar) % bar === 0).length / (changeBeats.length || 1) - (bar === 3 ? 0.08 : 0);
      if (fit > best.fit) best = { barBeats: bar, barStart: p, fit };
    }
  }
  return best;
}

function downTo22k(mono, sr) {
  if (sr < 30000) return [mono, sr];
  const k = Math.round(sr / 22050), x = new Float32Array(Math.floor(mono.length / k));
  for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += mono[i * k + j]; x[i] = s / k; }
  return [x, sr / k];
}

// Strums placed on a grid of eighth notes (two slots a beat); a slot that has a strum in most
// bars is part of the pattern: "d" on the beat, "u" between beats. Returns e.g. "d-dudu-u".
export function strumPattern(strums, beats, barBeats, barStart) {
  const slots = barBeats * 2;
  const counts = new Array(slots).fill(0);
  let bars = 0;
  for (let b0 = barStart; b0 + barBeats < beats.length; b0 += barBeats) {
    const hits = new Array(slots).fill(false);
    for (let k = 0; k < slots; k++) {
      const bi = b0 + Math.floor(k / 2);
      const t0 = beats[bi], t1 = beats[bi + 1];
      const t = k % 2 ? (t0 + t1) / 2 : t0, w = (t1 - t0) / 4;
      hits[k] = strums.some((o) => Math.abs(o.t - t) <= w);
    }
    if (!hits.some(Boolean)) continue; // a bar with no playing (talking)
    bars++;
    hits.forEach((h, k) => { if (h) counts[k]++; });
  }
  if (!bars) return "";
  return counts.map((c, k) => (c / bars >= 0.45 ? (k % 2 ? "u" : "d") : "-")).join("");
}
