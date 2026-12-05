// Lines the Stairway to Heaven solo tab up with a simulated lesson video: talking first, then
// the solo played with a tempo that drifts (faster and slower than the tab says), slides and
// hammer-ons played softly, then more talking. Checks how close each note lands.
// Run: node test/align.test.mjs
import fs from "fs";
import { SR as SR22, talk, setSeed } from "./songsim.mjs";
import { alignTab, mapFromAlignment } from "../js/align.js";
import { beatTime } from "../js/tab.js";
import { Recorder } from "../js/detect.js";

const OPEN = [40, 45, 50, 55, 59, 64];
const tab = JSON.parse(fs.readFileSync(new URL("./stairway-solo.json", import.meta.url))).tab;

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
function pluck(buf, at, midi, amp) {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const N = Math.max(2, Math.round(SR22 / f));
  const line = new Float32Array(N).map(() => rand() * 2 - 1);
  for (let i = 1; i < N; i++) line[i] = 0.5 * line[i] + 0.5 * line[i - 1];
  let idx = 0;
  for (let i = 0; i < SR22 * 1.5 && at + i < buf.length; i++) {
    const a = line[idx], b = line[(idx + 1) % N];
    line[idx] = 0.996 * 0.5 * (a + b);
    idx = (idx + 1) % N;
    buf[at + i] += amp * a;
  }
}

// the player's real timing: around `bpm`, drifting +-12%, plus small human jitter
function play(bpm, intro, s) {
  seed = s; setSeed(s);
  const notes = tab.notes;
  const lastBeat = notes[notes.length - 1].beat;
  const times = [];
  let t = intro, beat = 0;
  const truth = new Map();
  const step = 0.05;
  for (let b = 0; b <= lastBeat + 1e-9; b = Math.round((b + step) * 1000) / 1000) {
    truth.set(b, t);
    const local = bpm * (1 + 0.12 * Math.sin(b / 6) + 0.05 * Math.sin(b / 1.7));
    t += (step * 60) / local;
  }
  const real = notes.map((n) => {
    const b0 = Math.floor(n.beat / step) * step;
    const base = truth.get(Math.round(b0 * 1000) / 1000) + ((n.beat - b0) * 60) / bpm;
    return base + (rand() - 0.5) * 0.03;
  });
  const dur = real[real.length - 1] + 12;
  const buf = new Float32Array(Math.round(dur * SR22));
  talk(buf, 0.5, intro - 1.5, 0.05);
  notes.forEach((n, k) => pluck(buf, Math.round(real[k] * SR22), OPEN[n.s] + n.f, n.tech ? 0.08 : 0.3));
  talk(buf, real[real.length - 1] + 3, 8, 0.05);
  for (let i = 0; i < buf.length; i++) buf[i] += 0.002 * (rand() * 2 - 1);
  return { buf, real };
}

let failed = false;
const check = (label, ok) => { if (!ok) failed = true; console.log(`${ok ? "ok  " : "FAIL"} ${label}`); };
for (const [bpm, intro, s] of [[72, 20, 1], [95, 35, 2], [50, 12, 3]]) {
  const { buf, real } = play(bpm, intro, s);
  const plain = { ...tab, bpm: 60, offset: 0 };
  // the best a single tempo can do: the right average tempo, started at the right moment
  const avg = (tab.notes[tab.notes.length - 1].beat * 60) / (real[real.length - 1] - real[0]);
  const steadyErr = tab.notes.map((n, k) => Math.abs(beatTime({ ...plain, bpm: avg, offset: real[0] }, n.beat) - real[k]));
  const t0 = Date.now();
  const r = await alignTab(plain, buf, SR22);
  const aligned = { ...plain, map: mapFromAlignment(plain, r.times) };
  const err = tab.notes.map((n, k) => Math.abs(beatTime(aligned, n.beat) - real[k]));
  const within = (e, s) => e.filter((x) => x <= s).length / e.length;
  const med = (e) => [...e].sort((a, b) => a - b)[Math.floor(e.length / 2)];
  console.log(`  played at ~${bpm} bpm, solo starts at ${intro}s: aligned in ${((Date.now() - t0) / 1000).toFixed(1)}s, tempo found ${r.bpm}, ` +
    `notes within 0.1 s: ${(within(err, 0.1) * 100).toFixed(0)}% (one steady tempo, set perfectly: ${(within(steadyErr, 0.1) * 100).toFixed(0)}%), median error ${(med(err) * 1000).toFixed(0)} ms`);
  if (process.env.VERBOSE) console.log(err.map((e, k) => e > 0.1 ? `${k}${tab.notes[k].tech || ""}@${tab.notes[k].beat}:${(e * 1000).toFixed(0)}` : null).filter(Boolean).join(" "));
  check(`~${bpm} bpm: 90% of notes within 0.1 s`, within(err, 0.1) >= 0.9);
  if (bpm !== 72) continue;
  // YouTube: the sound recorded while listening (44.1 kHz, kept by video time), from 5 s in
  const rec = new Recorder();
  rec.setRate(SR22 * 2);
  const hop = Math.round(0.15 * SR22) * 2, up = new Float32Array(hop);
  for (let pos = Math.round(5 * SR22); pos + hop / 2 <= buf.length; pos += hop / 2) {
    for (let i = 0; i < hop; i++) up[i] = buf[pos + (i >> 1)];
    rec.write(up, (pos + hop / 2) / SR22, 1);
  }
  const heard = rec.result();
  const r2 = await alignTab(plain, heard.mono, heard.sr);
  const err2 = tab.notes.map((n, k) => Math.abs(beatTime({ ...plain, map: mapFromAlignment(plain, r2.times) }, n.beat) - real[k]));
  console.log(`  YouTube (recorded while listening): notes within 0.1 s: ${(within(err2, 0.1) * 100).toFixed(0)}%`);
  check("YouTube recording: 90% of notes within 0.1 s", within(err2, 0.1) >= 0.9);
}
process.exit(failed ? 1 : 0);
