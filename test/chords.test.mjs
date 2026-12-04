// Reads the chords of simulated songs (guitar, bass, drums, a singer, talking) and checks how
// much of each song gets the right chord. Run: node test/chords.test.mjs
import { makeSong, makeTutorial, lessonScore, accuracy, SR } from "./songsim.mjs";
import { chordTrack } from "../js/chordtrack.js";
import { Recorder, chordsFromRecording } from "../js/detect.js";
import { suggestCapo } from "../js/chords.js";

let failed = false;
const check = (label, value, need) => {
  if (value < need) failed = true;
  console.log(`${value < need ? "FAIL" : "ok  "} ${label.padEnd(48)} ${(value * 100).toFixed(1)}%`);
};

// 1. uploaded videos: the whole soundtrack at once
const scores = [];
for (let s = 1; s <= 16; s++) {
  const song = makeSong(s);
  const { chords, bpm } = await chordTrack(song.mono, SR);
  scores.push(accuracy(chords, song.truth));
  if (Math.min(Math.abs(bpm - song.bpm), Math.abs(bpm * 2 - song.bpm), Math.abs(bpm - song.bpm * 2)) > 3 && process.env.VERBOSE) console.log(`  song ${s}: tempo ${bpm}, really ${song.bpm}`);
}
check("songs read correctly (average, 16 songs)", scores.reduce((a, b) => a + b) / scores.length, 0.85);
check("worst song", Math.min(...scores), 0.6);

// 2. YouTube: the sound is recorded while it plays (with a jump forward), then read again
{
  const song = makeSong(5, { bars: 24, intro: 0 });
  const rec = new Recorder();
  rec.setRate(SR * 2); // a 44.1 kHz AudioContext, recorded at half rate
  const up = new Float32Array(song.mono.length * 2);
  for (let i = 0; i < up.length; i++) up[i] = song.mono[i >> 1];
  const hop = Math.round(0.15 * SR * 2);
  const skipFrom = 10, skipTo = 16; // you skipped ahead
  for (let pos = hop; pos <= up.length; pos += hop) {
    const end = pos / (SR * 2);
    if (end > skipFrom && end < skipTo) continue;
    rec.write(up.subarray(pos - hop, pos), end, 1);
  }
  const r = rec.result();
  const { chords, covered } = await chordsFromRecording(r);
  check("YouTube re-read: heard parts covered", Math.min(1, covered.reduce((a, [x, y]) => a + y - x, 0) / (song.duration - (skipTo - skipFrom))), 0.9);
  const heardTruth = song.truth.filter((c) => c.t >= skipTo);
  check("YouTube re-read: chords after the jump", accuracy(chords.filter((c) => c.t >= skipTo - 1), [{ t: skipTo, name: song.truth.filter((c) => c.t <= skipTo).pop().name }, ...heardTruth]), 0.8);
}
// 3. a capo song: G, Cadd9, Em, D shapes with a capo on fret 4 sound like B, E, G#m, F#.
// The chords are read as they sound, and the capo suggestion should bring back the shapes.
for (const capo of [2, 4]) {
  const song = makeSong(40 + capo, { capo, intro: 0, outro: false });
  const { chords } = await chordTrack(song.mono, SR);
  check(`capo ${capo} song: sounding chords read correctly`, accuracy(chords, song.truth), 0.8);
  const tip = suggestCapo(chords);
  const shapes = tip ? tip.shapes.join(" ") : "none";
  check(`capo ${capo} song: suggests capo ${capo} (got ${tip?.capo ?? "none"}: ${shapes})`, tip?.capo === capo && tip.allOpen ? 1 : 0, 1);
}
// 4. a guitar lesson video: lots of talking, single chords shown one at a time, then the song,
// all with a capo on 4. Talking shouldn't turn into chords, and the capo should be spotted.
{
  let right = 0, junk = 0, capoOk = 0;
  for (const s of [1, 2, 3, 4]) {
    const tut = makeTutorial(s, 4);
    const { chords } = await chordTrack(tut.mono, SR);
    const r = lessonScore(chords, tut.truth);
    right += r.right / 4; junk += r.junk;
    const tip = suggestCapo(chords);
    if (tip?.capo === 4 && tip.allOpen) capoOk++;
  }
  check("lesson videos: chords right while playing", right, 0.9);
  check(`lesson videos: no chords while talking (${junk} stray in 4 videos)`, junk <= 4 ? 1 : 0, 1);
  check(`lesson videos: capo 4 spotted (${capoOk} of 4)`, capoOk / 4, 1);
}
process.exit(failed ? 1 : 0);
