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
  const lines = text.replace(/\r/g, "").split("\n");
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
export const beatTime = (tab, beat) => tab.offset + (beat * 60) / tab.bpm;

// Timeline entries for the play-along view and the game.
export function tabEntries(tab) {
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
  if (!Array.isArray(tab.notes)) throw new Error("That file isn't a Chord Coach tab.");
  return { title: data.title ?? tab.title ?? "", bpm: tab.bpm || 100, offset: tab.offset || 0, notes: tab.notes, chords: tab.chords ?? [] };
}

export function parseAnyTab(name, text) {
  if (/\.(musicxml|xml)$/i.test(name) || /^\s*<\?xml|<score-partwise/.test(text)) return parseMusicXML(text);
  if (/\.json$/i.test(name) || /^\s*\{/.test(text)) return parseTabJSON(text);
  return parseTextTab(text);
}
