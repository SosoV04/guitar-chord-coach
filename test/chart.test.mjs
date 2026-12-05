// Times a chord chart from a simulated full-song recording (capo 4, talking first, a chorus
// played one extra time) and checks the chords, the bar length and the strumming pattern.
// Run: node test/chart.test.mjs
import { readFileSync } from "node:fs";
import { makeChartSong, plainChord, accuracy, SR } from "./songsim.mjs";
import { chartSections, strumTimes } from "../js/tab.js";
import { chartTrack } from "../js/charttrack.js";
import { chordTrack } from "../js/chordtrack.js";
import { canonicalName } from "../js/chords.js";

let failed = false;
const check = (label, value, need, pct = true) => {
  if (value < need) failed = true;
  console.log(`${value < need ? "FAIL" : "ok  "} ${label.padEnd(52)} ${pct ? (value * 100).toFixed(1) + "%" : value}`);
};
const chart = chartSections(readFileSync(new URL("./fixtures/altar-chart.txt", import.meta.url), "utf8"));
const plain = (list) => list.map((c) => ({ t: c.t, name: c.name && canonicalName(plainChord(c.name)) }));
const patStr = (pattern, barBeats) => Array.from({ length: barBeats * 2 }, (_, k) => (pattern.includes(k / 2) ? (k % 2 ? "u" : "d") : "-")).join("");

const cases = [
  { s: 1 },
  { s: 2, order: [...chart.order.slice(0, -1), 2, chart.order.at(-1)] }, // an extra chorus
  { s: 3, intro: 12 },
  { s: 4, order: chart.order.filter((k, i) => i !== 3) },              // skips verse 2
  { s: 5, barBeats: 3 },
  { s: 6, pattern: [0, 1, 2, 3] },
  { s: 8, breakAt: 3 },                                                // stops to talk after the first chorus
  { s: 7, capo: 1, shift: -3, intro: 0 },                                        // played 3 semitones lower than the chart (B -> Ab)
];
const mine = [], plainScores = [];
let bars = 0, pats = 0;
for (const c of cases) {
  const song = makeChartSong(c.s, chart, c);
  const r = await chartTrack(song.mono, SR, chart);
  if (c.capo === 1) check("found the recording is 3 semitones lower", r.shift === 9 ? 1 : 0, 1);
  const a = accuracy(plain(r.chords), song.truth);
  const u = accuracy(plain((await chordTrack(song.mono, SR)).chords), song.truth);
  mine.push(a); plainScores.push(u);
  const want = patStr(song.pattern, song.barBeats);
  if (r.barBeats === song.barBeats) bars++;
  if (r.strum === want) pats++;
  console.log(`  song ${c.s}: chart ${(a * 100).toFixed(1)}%  hearing only ${(u * 100).toFixed(1)}%  bar ${r.barBeats}/${song.barBeats}  strum ${r.strum} (${want})  tempo ${r.bpm}/${song.bpm}`);
  // the play-along strums follow the found beats
  const tab = { chords: r.chords.filter((x) => x.name).map((x) => ({ beat: x.beat, name: x.name })), strum: r.strum, barBeats: r.barBeats, barStart: r.barStart, endBeat: r.endBeat, map: r.beats.map((t, i) => [i, t]), bpm: r.bpm };
  if (!strumTimes(tab).length) { failed = true; console.log("FAIL no strums to play along with"); }
}
const avg = (x) => x.reduce((a, b) => a + b) / x.length;
check("chords right with the chart (average)", avg(mine), 0.9);
check("worst song with the chart", Math.min(...mine), 0.8);
check("at least as good as hearing alone", avg(mine) - avg(plainScores) + 0.01, 0.0);
check("bar length found", bars / cases.length, 0.8);
check("strum pattern found", pats / cases.length, 0.6);
process.exit(failed ? 1 : 0);
