// Importing tabs. A tab is stored in beats, so it can be stretched to the video's tempo:
//   { title, bpm, offset, notes: [{ beat, s, f, tech }], chords: [{ beat, name }] }
// s = string (0 = low E ... 5 = high e), f = fret, tech = "h" hammer-on, "p" pull-off, "s" slide, "b" bend, or "".
import { noteAt } from "./fretboard.js";

// ---------- MusicXML (exported by Guitar Pro, MuseScore, TuxGuitar, Songsterr…) ----------
// Holds exact rhythm. Uses each note's <string>/<fret>; repeats are played twice.
export function parseMusicXML(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("That file isn't valid MusicXML.");
  const part = [...doc.querySelectorAll("part")].find((p) => p.querySelector("technical > fret")) ?? doc.querySelector("part");
  if (!part) throw new Error("No music found in that file.");
  const title = doc.querySelector("work-title, movement-title")?.textContent.trim() || "";
  let bpm = Number(doc.querySelector("sound[tempo]")?.getAttribute("tempo")) || 0;
  if (!bpm) {
    const m = doc.querySelector("metronome per-minute");
    bpm = Number(m?.textContent) || 100;
  }

  // play order with simple repeats: |: ... :| twice
  const measures = [...part.querySelectorAll(":scope > measure")];
  const order = [];
  let repeatStart = 0;
  const done = new Set();
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (m.querySelector('barline > repeat[direction="forward"]')) repeatStart = i;
    order.push(m);
    if (m.querySelector('barline > repeat[direction="backward"]') && !done.has(i)) {
      done.add(i);
      for (let j = repeatStart; j <= i; j++) order.push(measures[j]);
      repeatStart = i + 1;
    }
  }

  let divisions = 1;
  let measureStart = 0; // in beats (quarter notes)
  const notes = [], chords = [];
  for (const m of order) {
    const d = m.querySelector("attributes > divisions");
    if (d) divisions = Number(d.textContent) || divisions;
    let pos = 0, longest = 0, lastStart = 0;
    for (const el of m.children) {
      const dur = Number(el.querySelector(":scope > duration")?.textContent) || 0;
      if (el.tagName === "backup") pos -= dur;
      else if (el.tagName === "forward") pos += dur;
      else if (el.tagName === "harmony") {
        const root = el.querySelector("root-step")?.textContent ?? "";
        const alter = Number(el.querySelector("root-alter")?.textContent) || 0;
        const kind = el.querySelector("kind")?.textContent ?? "major";
        const suffix = kind.startsWith("minor") ? "m" : kind.includes("dominant") ? "7" : "";
        if (root) chords.push({ beat: measureStart + pos / divisions, name: root + (alter > 0 ? "#" : alter < 0 ? "b" : "") + suffix });
      } else if (el.tagName === "note") {
        const isChord = !!el.querySelector(":scope > chord");
        const start = isChord ? lastStart : pos;
        if (!isChord) { lastStart = pos; pos += dur; }
        const fret = el.querySelector("technical > fret");
        const string = el.querySelector("technical > string");
        if (fret && string && !el.querySelector(":scope > rest")) {
          const tied = [...el.querySelectorAll(":scope > tie")].some((t) => t.getAttribute("type") === "stop");
          if (!tied) {
            const t = el.querySelector("technical");
            const tech = t.querySelector('hammer-on[type="stop"], hammer-on:not([type="start"])') ? "h"
              : t.querySelector('pull-off[type="stop"], pull-off:not([type="start"])') ? "p"
              : el.querySelector('slide[type="stop"], glissando[type="stop"]') ? "s"
              : t.querySelector("bend") ? "b" : "";
            notes.push({ beat: measureStart + start / divisions, s: 6 - Number(string.textContent), f: Number(fret.textContent), tech });
          }
        }
      }
      longest = Math.max(longest, pos);
    }
    measureStart += longest / divisions;
  }
  if (!notes.length) throw new Error("This file has no guitar tab in it (no string and fret numbers). Export it from Guitar Pro or MuseScore with a TAB staff.");
  return clean({ title, bpm, offset: 0, notes, chords });
}

// ---------- plain-text tab (copied from a website) ----------
//   e|-----------------|
//   B|-----------------|
//   G|-------4-4h6p4---|
// Text tabs don't say exactly how long each note is, so every column counts as a sixteenth
// note by default; adjust the tempo afterwards to line it up with the video.
export function parseTextTab(text, colsPerBeat = 4) {
  // long and short dashes (from PDFs and word processors) count as one column each
  const lines = text.replace(/\r/g, "").replace(/[\u2012-\u2015\u2212]/g, "-").split("\n");
  const isString = (l) => /^\s*[eBGDAEbgdaE]?\s*[|:]?[-0-9hpbsr/\\~x|*.()\s]+$/.test(l) && /-{2,}/.test(l);
  const notes = [];
  let beatBase = 0;
  for (let i = 0; i + 5 < lines.length; i++) {
    const block = lines.slice(i, i + 6);
    if (!block.every(isString)) continue;
    // strip the string names and line them up
    const rows = block.map((l) => l.replace(/^\s*[eBGDAEbgda]?\s*\|?/, "").replace(/\|/g, ""));
    const width = Math.max(...rows.map((r) => r.length));
    for (let r = 0; r < 6; r++) {
      const s = 5 - r; // first line is the high e
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        if (!/\d/.test(row[c]) || /\d/.test(row[c - 1] ?? "")) continue;
        let num = row[c];
        if (/\d/.test(row[c + 1] ?? "")) num += row[c + 1];
        const before = (row[c - 1] ?? "").toLowerCase();
        const tech = before === "h" ? "h" : before === "p" ? "p" : before === "/" || before === "\\" || before === "s" ? "s" : before === "b" ? "b" : "";
        notes.push({ beat: beatBase + c / colsPerBeat, s, f: Number(num), tech });
      }
    }
    beatBase += Math.ceil(width / colsPerBeat);
    i += 5;
  }
  if (!notes.length) throw new Error("I couldn't find any tab lines. Paste the six lines that start with e|, B|, G|, D|, A|, E|.");
  return clean({ title: "", bpm: 100, offset: 0, notes, chords: [] });
}

// ---------- chord charts (chords over lyrics, ChordPro, or a list of chords) ----------
//   G        C         Em
//   O come to the altar...      or   [G]O come to the [C]altar
// Chord charts say which chords come in which order but not for how long, so each chord
// gets one bar (beatsPerChord) by default; change the tempo to line it up with the video.
const CHORD_RE = /^[A-G](?:#|b)?(?:maj7|maj|m7|min|m|dim7|dim|aug|sus2|sus4|sus|add9|add2|7|6|9|5|2|4)*(?:\/[A-G](?:#|b)?)?$/;
export const isChordName = (w) => CHORD_RE.test(w);

export function chordNamesIn(text) {
  const out = [];
  const bracketed = [...text.matchAll(/\[([A-G][^\]\s]{0,12})\]/g)].map((m) => m[1]).filter(isChordName);
  if (bracketed.length) return bracketed; // ChordPro
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    // "F (open)" is how some charts write the easy F; keep it as one name
    const line = raw.replace(/\b([A-G](?:#|b)?)\s*\(open\)/g, "$1(open)");
    const words = line.trim().split(/[\s|,]+/).filter((w) => w && !/^[-–—.:/x\d()]+$/i.test(w) && !/^x\d+$/i.test(w));
    if (!words.length) continue;
    const names = words.map((w) => w.replace(/\(open\)$/, "")).filter(isChordName);
    // a chord line is (almost) nothing but chord names; lyrics lines are skipped
    if (names.length && names.length >= words.length * 0.75) {
      words.forEach((w) => { const n = w.replace(/\(open\)$/, ""); if (isChordName(n)) out.push(w.endsWith("(open)") ? `${n} (open)` : n); });
    }
  }
  return out;
}

export function parseChordChart(text) {
  const names = chordNamesIn(text);
  if (!names.length) throw new Error("I couldn't find any tab lines or chord names. Paste the six lines that start with e|, B|, G|, D|, A|, E|, or the chords of the song.");
  // 6/8 counts in eighth notes, six to a bar; anything else counts four beats to a bar
  const sixEight = /\b6\s*\/\s*8\b/.test(text);
  const bar = sixEight ? 6 : 4;
  return {
    title: "", bpm: sixEight ? 120 : 80, offset: 0, notes: [], barBeats: bar,
    strum: strumPatternIn(text),
    chords: names.map((name, i) => ({ beat: i * bar, name })),
  };
}

// A strumming pattern written under the counts, like
//   1 2 3 4 5 6
//   d  udud  udu
// becomes one slot per column: "d--udud--udu". The slots are spread evenly over each chord.
export function strumPatternIn(text) {
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const m = /^\s*([du][du\s]*[du])[\s,.]*$/i.exec(line);
    if (m && /[du].*[du]/i.test(m[1]) && m[1].replace(/\s/g, "").length >= 3) return m[1].toLowerCase().replace(/\s/g, "-");
  }
  return "";
}

// Song times of every strum of a chord chart: [{ t, up, name }]
export function strumTimes(tab) {
  const pattern = tab.strum || "";
  if (!pattern || tab.notes?.length) return [];
  const chords = tab.chords ?? [];
  const out = [];
  chords.forEach((c, i) => {
    const bar = tab.barBeats || 4;
    const len = Math.min(bar, (chords[i + 1]?.beat ?? Infinity) - c.beat);
    // a chord that lasts several bars repeats the pattern
    for (let start = 0; start < len - 0.001; start += bar) {
      [...pattern].forEach((ch, k) => {
        const beat = c.beat + start + (k * bar) / pattern.length;
        if ((ch === "d" || ch === "u") && beat < c.beat + len - 0.001) out.push({ t: Math.round(beatTime(tab, beat) * 1000) / 1000, up: ch === "u", name: c.name });
      });
    }
  });
  return out;
}

// Tab lines if there are any, otherwise a chord chart.
export function parseTextOrChords(text) {
  try { return parseTextTab(text); }
  catch (err) { if (chordNamesIn(text).length) return parseChordChart(text); throw err; }
}

function clean(tab) {
  tab.notes.sort((a, b) => a.beat - b.beat || a.s - b.s);
  tab.chords.sort((a, b) => a.beat - b.beat);
  // start at beat 0
  const first = tab.notes[0]?.beat ?? 0;
  tab.notes.forEach((n) => { n.beat = round(n.beat - first); });
  tab.chords.forEach((c) => { c.beat = round(Math.max(0, c.beat - first)); });
  return tab;
}
const round = (x) => Math.round(x * 1000) / 1000;

// ---------- turning beats into video times ----------
// When a beat is played in the video. With tab.map (anchors [beat, seconds] from lining the tab
// up with the video, note by note) it follows the player's real timing, speeding up and slowing
// down; without it, a steady tempo from tab.offset.
export function beatTime(tab, beat) {
  const m = tab.map;
  if (!m?.length) return tab.offset + (beat * 60) / tab.bpm;
  if (m.length === 1) return m[0][1] + ((beat - m[0][0]) * 60) / tab.bpm;
  const spb = (m[m.length - 1][1] - m[0][1]) / (m[m.length - 1][0] - m[0][0] || 1); // overall pace
  if (beat <= m[0][0]) return m[0][1] - (m[0][0] - beat) * spb;
  if (beat >= m[m.length - 1][0]) return m[m.length - 1][1] + (beat - m[m.length - 1][0]) * spb;
  let lo = 0, hi = m.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (m[mid][0] <= beat) lo = mid; else hi = mid; }
  const [b0, t0] = m[lo], [b1, t1] = m[hi];
  return t0 + ((beat - b0) / (b1 - b0)) * (t1 - t0);
}

// Timeline entries for the play-along view and the game.
export function tabEntries(tab) {
  // a chord chart: just the chords, one after another
  if (!tab.notes.length) {
    return (tab.chords ?? []).map((c) => ({ t: Math.round(beatTime(tab, c.beat) * 1000) / 1000, name: c.name, tab: true }));
  }
  return tab.notes.map((n) => ({
    t: Math.round(beatTime(tab, n.beat) * 1000) / 1000,
    name: noteAt(n.s, n.f),
    note: { s: n.s, f: n.f },
    tech: n.tech || undefined,
    tab: true,
  }));
}

// JSON file made by this app ("Chord Coach tab")
export function parseTabJSON(text) {
  const data = JSON.parse(text);
  const tab = data.tab ?? data;
  if (!Array.isArray(tab.notes) && Array.isArray(tab.chords)) tab.notes = [];
  if (!Array.isArray(tab.notes)) throw new Error("That file isn't a Chord Coach tab.");
  const out = { title: data.title ?? tab.title ?? "", bpm: tab.bpm || 100, offset: tab.offset || 0, notes: tab.notes, chords: tab.chords ?? [] };
  if (Array.isArray(tab.map)) out.map = tab.map;
  if (tab.barBeats) out.barBeats = tab.barBeats;
  if (tab.strum) out.strum = tab.strum;
  return out;
}

export function parseAnyTab(name, text) {
  if (/\.(musicxml|xml)$/i.test(name) || /^\s*<\?xml|<score-partwise/.test(text)) return parseMusicXML(text);
  if (/\.json$/i.test(name) || /^\s*\{/.test(text)) return parseTabJSON(text);
  return parseTextOrChords(text);
}
