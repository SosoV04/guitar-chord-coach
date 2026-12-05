// Plays simulated guitar (right chords, sloppy chords, wrong chords, talking, silence, riffs)
// into the "Play it" listener and checks it judges each cue correctly. Run: node test/hear.test.mjs
import { SR, FFT, rand, setSeed, strum, pluck, mute, talk, micColour, analyse } from "./sim.mjs";
import { AudioTape, OnsetTracker, Judge } from "../js/hear.js";
import { findChord } from "../js/chords.js";

const OPEN = [40, 45, 50, 55, 59, 64];
const EARLY = 0.35;
const WRONG = { G: "Em", C: "Am", D: "Dm", Em: "G", Am: "C", A: "D", E: "Am", Dm: "Am", F: "C", A7: "D", Bm: "D" };

// cues the way game.js builds them
function cuesFor(entries) {
  const cues = [];
  for (const c of entries) {
    if (c.note) {
      const last = cues[cues.length - 1];
      if (last?.notes && c.t - last.t < 0.45) { last.dots.push(c); continue; }
      cues.push({ t: c.t, notes: true, dots: [c] });
    } else cues.push({ t: c.t, name: c.name, dots: [c] });
  }
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    const lastDot = Math.max(...c.dots.map((d) => d.t));
    c.deadline = Math.max(c.t + 0.4, Math.min(next ? next.t + 0.1 : Infinity, lastDot + (c.notes ? 0.6 : 1.2)));
    if (c.notes) { c.midis = c.dots.map((d) => OPEN[d.note.s] + d.note.f); c.pcs = new Set(c.midis.map((m) => m % 12)); }
  });
  return cues;
}

function runNew(buf, cues, names, capo = 0) {
  const got = [];
  const judge = new Judge(names, undefined, capo);
  const onset = new OnsetTracker(SR);
  const tape = new AudioTape(SR);
  let i = 0, nextFrame = 0.05;
  for (let pos = 0; pos + 1024 <= buf.length && i < cues.length; pos += 1024) {
    const chunk = buf.subarray(pos, pos + 1024);
    tape.push(chunk);
    for (const t of onset.push(chunk)) judge.addOnset(t - 0.006, t - 0.006); // song time = tape time here
    const t = tape.time;
    const cue = cues[i];
    if (t > cue.deadline) { got.push(false); i++; continue; }
    if (t < nextFrame) continue;
    nextFrame = t + 0.05;
    const c = cue.notes ? { kind: "notes", notes: cue.dots.map((d) => ({ t: d.t, midi: OPEN[d.note.s] + d.note.f })) } : { kind: "chord", name: cue.name };
    const o = judge.check(tape, t, c, cue.t - EARLY, cue.deadline);
    if (o) { got.push(Math.abs(o.song - cue.t) < 0.6 ? true : "late"); judge.consumeBefore(o); i++; }
  }
  while (got.length < cues.length) got.push(false);
  return got;
}

// ---------- scenarios ----------
const tally = {};
function score(kind, expect, got) {
  const t = (tally[kind] ??= { right: 0, n: 0 });
  t.n++;
  if ((got === true) === expect) t.right++;
}

function chordSong(seed, behaviours, prog = ["G", "C", "D", "Em"], gap = 2) {
  setSeed(seed);
  const n = behaviours.length;
  const buf = new Float32Array(Math.round((n * gap + 3) * SR));
  const entries = behaviours.map((_, k) => ({ t: 1 + k * gap, name: prog[k % prog.length] }));
  behaviours.forEach((b, k) => {
    const e = entries[k];
    const jitter = (rand() - 0.5) * 0.3;
    if (b === "right" || b === "sloppy") {
      if (k > 0 && rand() < 0.5) mute(buf, e.t + jitter - 0.08);
      strum(buf, e.t + jitter, findChord(e.name).frets, { dead: b === "sloppy" ? 1 + Math.floor(rand() * 4) : -1 });
      if (rand() < 0.5) strum(buf, e.t + jitter + gap / 2, findChord(e.name).frets, { up: true, amp: 0.15 }); // a second strum in the bar
    } else if (b === "wrong") {
      strum(buf, e.t + jitter, findChord(WRONG[e.name]).frets);
    } else if (b === "talk") {
      talk(buf, e.t - 0.3, 1.2);
    } // "skip": nothing, the previous chord keeps ringing
  });
  micColour(buf);
  const cues = cuesFor(entries);
  const names = [...new Set(entries.map((e) => e.name))];
  const nw = runNew(buf, cues, names);
  behaviours.forEach((b, k) => score(`chord: ${b}`, b === "right" || b === "sloppy", nw[k]));
}

function repeatSong(seed) {
  // the same chord four times in a row, 1 s apart; you only strum the 1st and 3rd
  setSeed(seed);
  const buf = new Float32Array(7 * SR);
  const entries = [1, 2, 3, 4].map((t) => ({ t, name: "G" }));
  strum(buf, 1.02, findChord("G").frets); strum(buf, 3.01, findChord("G").frets);
  micColour(buf);
  const cues = cuesFor(entries);
  const nw = runNew(buf, cues, ["G"]);
  [true, false, true, false].forEach((e, k) => score(`same chord again: ${e ? "strummed" : "not strummed"}`, e, nw[k]));
}

function capoSong(seed) {
  // the video says Cadd9 with a capo on fret 4 (it sounds like E); you play that shape with your
  // own capo on 4, or the wrong shape (Am, which sounds like C#m)
  setSeed(seed);
  const capo = 4, up = (frets) => frets.map((f) => (f < 0 ? f : f + capo));
  const buf = new Float32Array(9 * SR);
  const entries = [{ t: 1, name: "E" }, { t: 3, name: "B" }, { t: 5, name: "E" }, { t: 7, name: "B" }];
  strum(buf, 1.03, up([-1, 3, 2, 0, 3, 3]));            // Cadd9 shape: right
  strum(buf, 3.02, up(findChord("G").frets));            // G shape: right
  mute(buf, 4.9); strum(buf, 5.01, up(findChord("Am").frets)); // wrong
  micColour(buf);
  const cues = cuesFor(entries);
  const got = runNew(buf, cues, ["E", "B"], capo);
  [true, true, false, false].forEach((e, k) => score(`capo 4: ${e ? "right shape" : "wrong shape / nothing"}`, e, got[k]));
}

// ---------- the Stairway solo, every picked note its own cue (as from an imported tab) ----------
import fs from "fs";
const SOLO = JSON.parse(fs.readFileSync(new URL("./stairway-solo.json", import.meta.url))).tab.notes.slice(0, 80);
function soloCues(bpm) {
  const cues = [];
  for (const n of SOLO) {
    const t = 1 + (n.beat * 60) / bpm, midi = OPEN[n.s] + n.f;
    const last = cues[cues.length - 1];
    if (last && n.tech) { last.all.push({ t, midi }); continue; }
    cues.push({ t, notes: true, picked: [{ t, midi }], all: [{ t, midi }] });
  }
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    const lastDot = Math.max(...c.all.map((d) => d.t));
    c.deadline = Math.max(c.t + 0.4, Math.min(next ? next.t + 0.1 : Infinity, lastDot + 0.6));
    c.spec = { kind: "notes", notes: c.picked };
  });
  return cues;
}
// soft: share of picks played very softly (no clear pick sound); wrong: play a semitone off
function soloAudio(cues, { soft = 0.3, wrong = false, seed = 1, skip = null } = {}) {
  setSeed(seed);
  const end = cues[cues.length - 1].t + 2;
  const buf = new Float32Array(Math.round(end * SR));
  for (const [ci, c] of cues.entries()) for (const [k, d] of c.all.entries()) {
    if (skip?.has(ci)) continue;
    const t = d.t + (rand() - 0.5) * 0.08;
    const amp = k > 0 ? 0.08 : rand() < soft ? 0.07 : 0.3; // hammer-ons/slides are always soft
    pluck(buf, Math.round(t * SR), d.midi + (wrong ? 1 : 0), amp);
  }
  micColour(buf);
  return buf;
}
// the game's listening loop. multi = new (all open cues + pitch without a pick), else old.
function runGame(buf, cues, multi) {
  const judge = new Judge([]);
  const onset = new OnsetTracker(SR);
  const tape = new AudioTape(SR);
  const st = cues.map(() => "pending");
  let nextCheck = 0;
  for (let pos = 0; pos + 1024 <= buf.length; pos += 1024) {
    const chunk = buf.subarray(pos, pos + 1024);
    tape.push(chunk);
    for (const t of onset.push(chunk)) judge.addOnset(t - 0.006, t - 0.006);
    const now = tape.time;
    cues.forEach((c, i) => { if (st[i] === "pending" && now > c.deadline && (multi || i === st.indexOf("pending"))) st[i] = "miss"; });
    if (now < nextCheck) continue;
    nextCheck = now + 0.05;
    const first = st.indexOf("pending");
    if (first < 0) break;
    const open = multi ? cues.map((c, i) => ({ c, i })).filter(({ c, i }) => st[i] === "pending" && c.t - EARLY <= now + 0.05 && c.deadline >= now - 1).slice(0, 8) : [{ c: cues[first], i: first }];
    const f = judge.checkMany(tape, now, open.map(({ c, i }) => ({ spec: c.spec, t: c.t, from: c.t - EARLY, to: c.deadline, i })));
    if (f) { judge.consumeBefore(f.onset); st[f.cue.i] = "hit"; continue; }
    if (!multi) continue;
    for (const { c, i } of open) {
      if (now < c.t + 0.12 || now > c.t + 0.45) continue;
      if (judge.heardWithoutPick(tape, c.t - 0.06, Math.min(now, c.t + 0.35), c.spec.notes.map((n) => n.midi))) { st[i] = "hit"; break; }
    }
  }
  return st.map((x) => x === "hit");
}
function soloSong(seed) {
  for (const bpm of [60, 90]) {
    const cues = soloCues(bpm);
    const right = soloAudio(cues, { seed });
    const wrongBuf = soloAudio(cues, { seed, wrong: true });
    const silent = new Float32Array(right.length); micColour(silent);
    for (const [label, buf, expect] of [["right notes", right, true], ["a semitone off", wrongBuf, false], ["silent", silent, false]]) {
      const o = runGame(buf, cues, false), n = runGame(buf, cues, true);
      cues.forEach((_, k) => { score(`solo @${bpm}: ${label} (old way)`, expect, o[k]); score(`solo @${bpm}: ${label}`, expect, n[k]); });
    }
    // you miss every 4th note: the notes you did play should still count
    const skip = new Set(cues.map((_, i) => i).filter((i) => i % 4 === 2));
    const some = soloAudio(cues, { seed, skip });
    const o = runGame(some, cues, false), n = runGame(some, cues, true);
    cues.forEach((_, k) => {
      const lbl = skip.has(k) ? "skipped notes" : "played notes, some skipped";
      score(`solo @${bpm}: ${lbl} (old way)`, !skip.has(k), o[k]); score(`solo @${bpm}: ${lbl}`, !skip.has(k), n[k]);
    });
  }
}

const RIFF = [[1, 6], [2, 6], [3, 4], [2, 6], [3, 4], [3, 6], [3, 4], [2, 6], [1, 7], [2, 6], [3, 4], [2, 6], [0, 7], [1, 6], [2, 4], [1, 6]];
function riffSong(seed, mode) {
  setSeed(seed);
  const spb = 0.6, buf = new Float32Array(Math.round((RIFF.length * spb / 4 + 3) * SR));
  const entries = RIFF.map(([s, f], k) => ({ t: 1 + k * spb / 4, note: { s, f } }));
  entries.forEach((e, k) => {
    const t = e.t + (rand() - 0.5) * 0.06;
    if (mode === "right") pluck(buf, Math.round(t * SR), OPEN[e.note.s] + e.note.f, 0.3);
    if (mode === "wrong") pluck(buf, Math.round(t * SR), OPEN[e.note.s] + e.note.f + (k % 2 ? 1 : -1), 0.3);
    if (mode === "wrong-string") pluck(buf, Math.round(t * SR), OPEN[e.note.s] + e.note.f + 5, 0.3); // same fret, next string up
  });
  if (mode === "talk") talk(buf, 0.8, RIFF.length * spb / 4 + 0.5);
  micColour(buf);
  const cues = cuesFor(entries);
  const nw = runNew(buf, cues, []);
  cues.forEach((_, k) => score(`riff: ${mode}`, mode === "right", nw[k]));
}

const B = ["right", "sloppy", "wrong", "skip", "talk"];
for (let s = 1; s <= 12; s++) {
  const beh = Array.from({ length: 10 }, (_, k) => B[(k * 3 + s) % B.length]);
  chordSong(s, beh);
  chordSong(100 + s, beh, ["Am", "F", "C", "G"]);
  chordSong(200 + s, beh, ["A", "D", "E", "Bm"]);
  repeatSong(300 + s);
  capoSong(500 + s);
}
soloSong(1); soloSong(2);
for (let s = 1; s <= 4; s++) for (const m of ["right", "wrong", "wrong-string", "silent", "talk"]) riffSong(400 + s * 7, m);

// wrong-string riff notes a fourth up often land on another note of the same riff, so that one
// can't score high; everything else should be judged right nearly every time
const NEED = { "riff: wrong-string": 0.5 };
for (const k of ["60", "90"]) for (const l of ["right notes", "a semitone off", "silent", "skipped notes", "played notes, some skipped"]) NEED[`solo @${k}: ${l} (old way)`] = 0; // for comparison only
let failed = false;
console.log("Cues judged correctly");
for (const [k, t] of Object.entries(tally)) {
  const p = t.right / t.n, need = NEED[k] ?? 0.95;
  if (p < need) failed = true;
  console.log(`${p < need ? "FAIL" : "ok  "} ${k.padEnd(36)} ${String(Math.round(p * 100)).padStart(3)}%  (${t.n} cues)`);
}
process.exit(failed ? 1 : 0);
