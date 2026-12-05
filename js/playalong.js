// Play-along view: a video (uploaded file or YouTube) plus a chord/note timeline that follows it,
// shown as chord boxes and as highlights on a full guitar neck.
import { CHORDS, findChord, shapeName, transposeName, suggestCapo } from "./chords.js";
import { ChordDetector, getTabAudio, getMicAudio, analyzeAudioFile, chordsFromRecording, decodeMono } from "./detect.js";
import { alignTab, mapFromAlignment } from "./align.js";
import { chartTrack } from "./charttrack.js";
import { chordSVG } from "./diagram.js";
import { fretboardSVG, fretPosition, describeChord, describeNote, noteAt, midiAt } from "./fretboard.js";
import { playNote, strum } from "./sound.js";
import { saveVideo, loadVideo, deleteVideo } from "./videostore.js";
import { initGame, stopRun, refreshGame } from "./game.js";
import { coverage } from "./readiness.js";
import { parseAnyTab, parseTextOrChords, tabEntries, strumTimes, beatTime } from "./tab.js";
import { readTabFrom, isScannable } from "./tabscan.js";
import { ORDER_ID, sortSongs } from "./order.js";
import { initSync, pushSong, deleteSong, uploadVideo, downloadVideo, removeVideo, signedIn, VIDEO_LIMIT } from "./sync.js";

const $ = (id) => document.getElementById(id);
const STORE = "songs";

// ---------- storage ----------
function loadSongs() {
  // (an older version of the app could mistake the synced song order for a song; drop it)
  try { return (JSON.parse(localStorage.getItem(STORE)) ?? []).filter((s) => s?.id !== ORDER_ID); } catch { return []; }
}
function saveSongs() {
  try { localStorage.setItem(STORE, JSON.stringify(songs)); } catch { /* ignore */ }
  document.dispatchEvent(new Event("songs-changed"));
}
const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

let songs = loadSongs();
let song = null; // the song being edited / played
let player = null; // YouTube player
let playerReady = false;
let selected = -1; // index of selected timeline chip
let lastActive = -2;
let fileUrl = null; // object URL of the uploaded video being shown
let videoMissing = false; // this song's video was picked on another device

// A song's video is either a YouTube id (song.videoId) or an uploaded file (song.file = { name }).
const isFile = () => !!song?.file;
const video = () => $("pa-video");

// ---------- a tab with no video plays on its own clock ----------
// So an imported tab or chord chart can be practised (and played in the game) before there's
// a video for it. The notes are played on a little synth so you can hear how it goes.
const tabOnly = () => !!song?.tab && !song.file && !song.videoId;
const clock = { at: 0, since: null, rate: Number(document.getElementById("pa-speed")?.value) || 1, muted: false, heard: 0 };
const clockEnd = () => (song.chords.length ? song.chords[song.chords.length - 1].t + 2 : 0);
function clockTime() {
  if (clock.since === null) return clock.at;
  return Math.min(clockEnd(), clock.at + ((performance.now() - clock.since) / 1000) * clock.rate);
}
const clockPlaying = () => clock.since !== null;
function clockSeek(t) {
  clock.at = Math.max(0, t);
  clock.heard = clock.at;
  if (clockPlaying()) clock.since = performance.now();
}
function clockPlay() {
  if (clockPlaying()) return;
  if (clock.at >= clockEnd() - 0.05) clock.at = 0;
  clock.heard = clock.at;
  clock.since = performance.now();
}
function clockPause() { clock.at = clockTime(); clock.since = null; }
// called every frame: stop at the end, and sound the notes that were just passed
function tickClock() {
  if (!tabOnly() || !clockPlaying()) return;
  const t = clockTime();
  if (!clock.muted) {
    for (const c of song.chords) {
      if (c.t <= clock.heard - 0.001 || c.t > t) continue;
      if (c.note) playNote(midiAt(c.note.s, c.note.f));
    }
    for (const st of strumTimes(song.tab)) {
      if (st.t > clock.heard - 0.001 && st.t <= t) { const shape = findChord(st.name); if (shape) strum(st.up ? { frets: shape.frets.map((f, s) => (s >= 3 ? f : -1)) } : shape); }
    }
    if (!song.tab.strum) {
      for (const c of song.chords) {
        if (!c.note && c.t > clock.heard - 0.001 && c.t <= t) { const shape = findChord(c.name); if (shape) strum(shape); }
      }
    }
  }
  clock.heard = t + 0.001;
  if (t >= clockEnd()) clockPause();
}

// ---------- one interface over all kinds of player ----------
const media = {
  ready: () => tabOnly() || (isFile() ? video().readyState >= 1 : playerReady),
  time: () => (tabOnly() ? clockTime() : isFile() ? video().currentTime : playerReady && player.getCurrentTime ? player.getCurrentTime() : 0),
  playing: () => (tabOnly() ? clockPlaying() : isFile() ? !video().paused && !video().ended : playerReady && player.getPlayerState?.() === 1),
  seek: (t) => { if (tabOnly()) clockSeek(t); else if (isFile()) video().currentTime = t; else if (playerReady) player.seekTo(t, true); },
  play: () => { if (tabOnly()) clockPlay(); else if (isFile()) video().play().catch(() => {}); else if (playerReady) player.playVideo(); },
  pause: () => { if (tabOnly()) clockPause(); else if (isFile()) video().pause(); else if (playerReady) player.pauseVideo(); },
  speed: () => (tabOnly() ? clock.rate : Number($("pa-speed")?.value) || 1),
  rate: (r) => {
    clock.at = clockTime(); if (clockPlaying()) clock.since = performance.now(); clock.rate = r;
    video().playbackRate = r; if (playerReady) player.setPlaybackRate(r);
  },
  mute: (on) => { clock.muted = on; video().muted = on; if (playerReady) on ? player.mute() : player.unMute(); },
  ended: () => (tabOnly() ? clock.at >= clockEnd() && !clockPlaying() : isFile() ? video().ended : playerReady && player.getPlayerState?.() === 0),
  duration: () => (tabOnly() ? clockEnd() : isFile() ? video().duration || 0 : playerReady && player.getDuration ? player.getDuration() || 0 : 0),
};
const now = () => media.time();

// ---------- helpers ----------
export function parseVideoId(text) {
  const s = text.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith("youtu.be")) return u.pathname.slice(1, 12) || null;
    if (u.hostname.includes("youtube.com")) {
      if (u.searchParams.get("v")) return u.searchParams.get("v");
      const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/);
      if (m) return m[2];
    }
  } catch { /* not a URL */ }
  return null;
}
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Timeline entries: { t, name } for a chord, { t, name, note: { s, f } } for a single note.
// Chord names are the chord that *sounds*; with a capo you play a lower shape (see shown()).
const capo = () => song?.capo || 0;
const shown = (entry) => (entry.note ? entry.name : shapeName(entry.name, capo()));
function diagramFor(entry, size) {
  if (entry.note) return `<div class="note-callout">♪ ${describeNote(entry.note.s, entry.note.f)}</div>`;
  const c = findChord(shown(entry));
  return c ? chordSVG(c, { size }) : `<div class="nodiagram">No diagram for ${esc(shown(entry))} yet</div>`;
}

// ---------- YouTube player ----------
let apiPromise = null;
function loadYouTubeAPI() {
  if (window.YT?.Player) return Promise.resolve();
  apiPromise ??= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = resolve;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => reject(new Error("Could not load YouTube"));
    document.head.appendChild(s);
  });
  return apiPromise;
}

function destroyYouTube() {
  if (player) { player.destroy(); player = null; playerReady = false; }
}

async function showYouTube(videoId) {
  if (!videoId) { destroyYouTube(); return; }
  $("pa-empty").hidden = true;
  try {
    await loadYouTubeAPI();
  } catch {
    $("pa-empty").hidden = false;
    $("pa-empty").textContent = "Couldn't reach YouTube. Check your internet connection.";
    return;
  }
  if (player && playerReady) {
    player.cueVideoById(videoId);
    return;
  }
  destroyYouTube();
  player = new YT.Player("pa-player", {
    videoId,
    playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
    events: {
      onReady: () => {
        playerReady = true;
        player.setPlaybackRate(Number($("pa-speed").value));
        if (!song.title || song.title === "Untitled song") {
          const t = player.getVideoData?.().title;
          if (t) { song.title = t; $("pa-title").value = t; persist(); }
        }
      },
    },
  });
}

// ---------- uploaded video ----------
function clearFileVideo() {
  const v = video();
  v.pause();
  v.removeAttribute("src");
  v.load();
  v.hidden = true;
  if (fileUrl) { URL.revokeObjectURL(fileUrl); fileUrl = null; }
  $("pa-wrap").classList.remove("file");
  $("pa-wrap").style.aspectRatio = "";
  document.querySelector(".pa-layout").classList.remove("portrait");
}

function playFile(blob) {
  clearFileVideo();
  fileUrl = URL.createObjectURL(blob);
  const v = video();
  v.src = fileUrl;
  v.hidden = false;
  v.playbackRate = Number($("pa-speed").value);
  $("pa-wrap").classList.add("file");
  $("pa-empty").hidden = true;
}

async function showFile() {
  const id = song.id;
  let blob = await loadVideo(id);
  if (song.id !== id) return; // switched songs while loading
  if (!blob && song.file.cloud && signedIn()) {
    $("pa-empty").hidden = false;
    $("pa-empty").textContent = "Getting the video from your account…";
    blob = await downloadVideo(id);
    if (blob) saveVideo(id, blob).catch(() => {});
    if (song.id !== id) return;
  }
  if (blob) { videoMissing = false; playFile(blob); return; }
  videoMissing = true;
  $("pa-empty").hidden = false;
  $("pa-empty").innerHTML = song.file.cloud && !signedIn()
    ? `This song's video is saved in your account.<br>Sign in on the My songs tab to get it here, or tap “📁 Choose a video” and pick it again.`
    : `This song's video (${esc(song.file.name)}) isn't on this device yet.<br>Tap “📁 Choose a video” and pick the same video. Your chords and notes are kept.`;
}

// ---------- copying videos to your account, so your other devices can play them ----------
function videoNote(text) { $("pa-video-status").textContent = text; }
const uploading = new Set();

async function backUpVideo(id, blob) {
  const target = songs.find((x) => x.id === id);
  if (!target?.file || target.file.cloud || uploading.has(id)) return;
  const mine = () => song?.id === id;
  if (!signedIn()) { if (mine()) videoNote("Sign in on the My songs tab to keep this video in your account and play it on your other devices."); return; }
  if (blob.size > VIDEO_LIMIT) {
    if (mine()) videoNote(`This video is ${Math.round(blob.size / 1048576)} MB, over the 50 MB limit for syncing, so it stays on this device only. Trim it in your Photos app and choose it again to sync it.`);
    return;
  }
  uploading.add(id);
  if (mine()) videoNote(`Saving the video to your account (${Math.round(blob.size / 1048576)} MB)…`);
  const result = await uploadVideo(id, blob);
  uploading.delete(id);
  if (result === "ok") {
    target.file.cloud = true;
    target.updatedAt = Date.now();
    saveSongs();
    pushSong(target);
    if (mine()) videoNote("✓ Video saved to your account. It will open on your other devices too.");
  } else if (mine()) {
    videoNote(`Couldn't save the video to your account (${result}). It still works on this device.`);
  }
}

// after signing in: back up any videos added while signed out, and fetch a missing one
async function onSignedIn() {
  for (const s of songs.filter((x) => x.file && !x.file.cloud)) {
    const blob = await loadVideo(s.id);
    if (blob) await backUpVideo(s.id, blob);
  }
  if (isFile() && videoMissing) showFile();
}

function showMedia() {
  stopListening();
  videoMissing = false;
  videoNote("");
  $("pa-empty").textContent = "Choose a video or paste a YouTube link to start.";
  clockPause();
  clock.at = 0;
  if (tabOnly()) {
    destroyYouTube();
    clearFileVideo();
    $("pa-empty").hidden = false;
    $("pa-empty").innerHTML = `<div><p>No video for this song yet, so the ${song.tab.notes.length ? "tab plays" : "chords play"} on ${song.tab.notes.length ? "its" : "their"} own and you'll hear how it goes.</p>
      <p><button type="button" class="primary" id="pa-clockplay">▶ Play</button> <button type="button" class="secondary" id="pa-clockrestart">⏮ From the start</button></p>
      <p class="muted">Slow it down with Speed or the tempo below. Add a video any time and line it up.</p></div>`;
  } else if (isFile()) {
    destroyYouTube();
    showFile();
  } else {
    clearFileVideo();
    $("pa-empty").hidden = !!song.videoId;
    showYouTube(song.videoId);
  }
  renderTabSync();
  updateDetectHelp();
}

async function useFile(file) {
  if (isFile() && videoMissing) {
    // the song came from another device: attach this video to it and keep its chords
    videoMissing = false;
    playFile(file);
    try { await saveVideo(song.id, file); } catch { /* still plays this time */ }
    $("pa-status").textContent = "Video added. Your chords and notes are ready, press play.";
    backUpVideo(song.id, file);
    return;
  }
  // a song with no video yet (e.g. an imported tab) gets this video; otherwise start a new song
  const fresh = !song.videoId && !song.file && (!song.chords.length || !!song.tab);
  if (!fresh) newSong();
  song.file = { name: file.name, size: file.size };
  song.videoId = "";
  if (!song.title || song.title === "Untitled song") {
    song.title = file.name.replace(/\.[^.]+$/, "") || "Untitled song";
    $("pa-title").value = song.title;
  }
  persist();
  stopListening();
  destroyYouTube();
  playFile(file);
  updateDetectHelp();
  $("pa-url").value = "";
  try {
    await saveVideo(song.id, file);
  } catch {
    $("pa-status").textContent = "Couldn't keep a copy of the video on this device (not enough space?). It works now, but you'll need to choose it again next time.";
  }
  backUpVideo(song.id, file);
  if (hasKey(song)) { renderTabSync(); lineUpTab(); } // the tab or chart says what's played; the video says when
  else findChordsInFile(file);
}

// ---------- imported tabs ----------
function applyTab() {
  // the tab's notes replace automatically found chords; anything added by hand stays
  song.chords = song.chords.filter((c) => !c.tab && !c.auto).concat(tabEntries(song.tab)).sort((a, b) => a.t - b.t);
  persist();
  renderTimeline();
  renderTabSync();
}

// A PDF or picture of a tab or chord chart. A PDF made from text is read exactly and imported
// straight away; anything read by OCR goes into the paste box first, to check and fix.
let pastedName = "";
async function importScanned(file) {
  const status = (text) => { $("pa-status").textContent = text; };
  const { text, ocr } = await readTabFrom(file, status);
  // the first line of writing (not tab) is usually the song's name
  const heading = text.split("\n").map((l) => l.trim()).find((l) => /[a-z]{3}/i.test(l) && !/\|/.test(l)) ?? "";
  if (!ocr) {
    try {
      const tab = parseTextOrChords(text);
      tab.title ||= heading.slice(0, 80);
      importTab(tab, file.name);
      return;
    } catch { /* show it for fixing below */ }
  }
  const box = $("pa-tabtext");
  box.value = text;
  pastedName = file.name;
  box.closest("details").open = true;
  status(ocr
    ? "I read the picture. Reading pictures isn't perfect, so check the text below against it: for a tab, every string needs its own line with the fret numbers in the right place; for chords, check the chord names and the strumming line (like “d  udud  udu”). Fix anything that's off, then press “Use this tab”."
    : "I read the PDF but couldn't find a tab or chords in it. Here's the text: fix it below, then press “Use this tab”.");
  box.scrollIntoView({ behavior: "smooth", block: "center" });
}

function importTab(tab, fileName = "") {
  const hasVideo = !!(song.videoId || song.file);
  if (song.tab || (!hasVideo && song.chords.length)) newSong();
  song.tab = tab;
  if (!song.title || song.title === "Untitled song") {
    song.title = tab.title || fileName.replace(/\.[^.]+$/, "").replace(/\.chordcoach$/, "") || "Imported tab";
    $("pa-title").value = song.title;
  }
  // if a video is already playing, start the tab where the video is now
  if (hasVideo && media.ready() && !tab.offset) tab.offset = Math.round(now() * 100) / 100;
  applyTab();
  if (!hasVideo) showMedia();
  const what = tab.notes.length ? `${tab.notes.length} notes` : `${tab.chords.length} chords${tab.strum ? " and the strumming pattern" : ""}`;
  $("pa-status").textContent = `Imported ${what}.` + (hasVideo ? " Line the tab up with the video below." : " Press ▶ Play to hear it, or play it in 🎮 Play it. Add the video any time (📁 Choose a video or a YouTube link) and line them up.");
  $("pa-tabsync").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

let notesHint = null;
function renderTabSync() {
  const tab = song?.tab;
  $("pa-tabsync").hidden = !tab;
  if (!tab) return;
  $("ts-bpm").value = tab.bpm;
  $("ts-title").textContent = tabOnly() ? "Tempo" : tab.notes.length ? "Line the tab up with the video" : "Line the chords up with the recording";
  $("ts-hint").hidden = tabOnly();
  $("ts-now").hidden = tabOnly();
  $("ts-align").hidden = tabOnly() || !hasKey(song);
  $("ts-align").textContent = tab.notes.length ? "🎯 Line up the tab" : "🎯 Line up the chords";
  notesHint ??= $("ts-hint").innerHTML;
  $("ts-hint").innerHTML = tab.notes.length ? notesHint : "Press <b>🎯 Line up the chords</b> and I'll listen to the recording and time every chord of the chart to it: the chords come from the chart, the timing, beats per bar and strumming pattern come from the recording (for YouTube, press 🎧 Listen first and play the whole song). Works best with a recording of the whole song played straight through.";
  updateDetectHelp();
  const first = tab.notes[0] ?? tab.chords.find((c) => c.name);
  const t = tab.map?.length ? beatTime(tab, first?.beat ?? 0) : tab.offset;
  $("ts-info").textContent = `${tab.map?.length ? (tab.notes.length ? "Lined up note by note. " : "Lined up with the recording. ") : ""}${tab.notes.length ? "Tab" : "Chords"} start${tab.notes.length ? "s" : ""} at ${fmt(t)}.${String(Math.round((t % 1) * 100)).padStart(2, "0")} · ${tab.notes.length ? `${tab.notes.length} notes` : `${tab.chords.length} chords`}`;
}

function moveTab(change) {
  // lined up note by note: moving the start moves every note; a new tempo starts over
  if (song.tab.map && change.offset !== undefined) {
    const d = change.offset - song.tab.offset;
    song.tab.map = song.tab.map.map(([b, t]) => [b, Math.round((t + d) * 1000) / 1000]);
  }
  if (change.bpm !== undefined && change.bpm !== song.tab.bpm) delete song.tab.map;
  Object.assign(song.tab, change);
  song.tab.offset = Math.max(0, Math.round(song.tab.offset * 100) / 100);
  applyTab();
}

// ---------- songs ----------
function persist() {
  if (!song) return;
  song.updatedAt = Date.now();
  pushSong(song);
  const i = songs.findIndex((s) => s.id === song.id);
  if (i === -1) songs.unshift(song); else songs[i] = song;
  saveSongs();
  renderSongList();
}

function renderSongList() {
  const sel = $("pa-songs");
  sel.innerHTML = songs.length
    ? sortSongs(songs).map((s) => `<option value="${s.id}">${s.file ? "📁 " : ""}${esc(s.title || "Untitled song")}</option>`).join("")
    : `<option value="">No saved songs yet</option>`;
  if (song && songs.some((s) => s.id === song.id)) sel.value = song.id;
  $("pa-delete").hidden = !(song && songs.some((s) => s.id === song.id));
}

function openSong(s) {
  stopRun();
  song = s;
  selected = -1;
  lastActive = -2;
  $("pa-title").value = s.title === "Untitled song" ? "" : s.title;
  $("pa-url").value = s.videoId ? `https://www.youtube.com/watch?v=${s.videoId}` : "";
  // songs captured before the capo setting existed (or before the capo was spotted)
  const capoNote = autoCapo(s);
  if (capoNote) persist();
  $("pa-status").textContent = capoNote.trim();
  renderCapo();
  try { localStorage.setItem("current-song", s.id); } catch { /* ignore */ }
  renderSongList();
  renderTimeline();
  renderTabSync();
  showMedia();
}

function newSong() {
  openSong({ id: Date.now().toString(36), title: "Untitled song", videoId: "", chords: [] });
}

// ---------- capo ----------
function renderCapo() {
  $("pa-capo").value = String(capo());
  const tip = suggestCapo(song.chords);
  const hint = $("pa-capo-hint");
  if (tip && tip.capo !== capo()) {
    hint.hidden = false;
    hint.innerHTML = `Easier with <button type="button" class="linkish" data-capo="${tip.capo}">capo ${tip.capo}</button>: ${tip.shapes.slice(0, 5).map(esc).join(", ")}`;
  } else hint.hidden = true;
}
function setCapo(n) {
  song.capo = n;
  persist();
  renderCapo();
  renderTimeline();
}
// After chords are found: songs played with a capo come out as hard barre chords (a capo on
// fret 4 turns C into E). If one capo turns them all into open shapes, the guitarist almost
// certainly used it, so show those shapes.
function autoCapo(forSong) {
  if (forSong.capo !== undefined) return "";
  const tip = suggestCapo(forSong.chords);
  if (!tip?.allOpen) return "";
  forSong.capo = tip.capo;
  return ` Looks like a capo song: showing the shapes for capo ${tip.capo}. If the video's capo is somewhere else, change it next to Speed.`;
}

// ---------- timeline ----------
function activeIndex(t) {
  let idx = -1;
  for (let i = 0; i < song.chords.length; i++) {
    if (song.chords[i].t <= t + 0.05) idx = i; else break;
  }
  return idx;
}

function chipLabel(c) {
  return c.note ? `♪ ${esc(c.name)}` : esc(shown(c));
}

function renderTimeline() {
  refreshGame();
  const tl = $("pa-timeline");
  if (!song.chords.length) {
    tl.innerHTML = `<p class="muted">No chords yet. ${isFile() ? "Press “🎧 Find the chords”." : "Press “Listen &amp; detect chords”, then play the video."}</p>`;
  } else {
    tl.innerHTML = song.chords.map((c, i) =>
      `<button class="chip${i === selected ? " selected" : ""}${c.note ? " note" : ""}" data-i="${i}"><b>${chipLabel(c)}</b><small>${fmt(c.t)}</small></button>`
    ).join("");
  }
  $("pa-nudge").hidden = selected < 0;
  if (selected >= 0) {
    const c = song.chords[selected];
    $("pa-sel-label").textContent = `${c.note ? "Note " : ""}${shown(c)} at ${fmt(c.t)}`;
  }
  lastActive = -2;
  update(true);
}

function addEntry(entry) {
  song.chords.push({ ...entry, t: Math.round(entry.t * 100) / 100 });
  song.chords.sort((a, b) => a.t - b.t);
  persist();
  renderTimeline();
}
// you pick the shape you see; it's stored as the chord that sounds with the capo on
function addChord(name, t = now()) {
  name = name.trim();
  if (name) addEntry({ t, name: transposeName(name, capo()) });
}

// ---------- the neck ----------
function renderNeck(cur, next) {
  const labels = $("pa-labels").value;
  const flip = $("pa-flip").checked;
  const opts = { labels, flip };
  let steps = "";
  let title = "Where to put your fingers";
  if (cur?.note) {
    opts.marks = [{ s: cur.note.s, f: cur.note.f, cls: "now", text: cur.name }];
    title = `Play the note ${cur.name}`;
    steps = `<li>${describeNote(cur.note.s, cur.note.f)}</li>`;
  } else if (cur) {
    const shape = findChord(shown(cur));
    const onCapo = capo() ? ` (capo on fret ${capo()})` : "";
    if (shape) {
      opts.chord = shape;
      title = `Play ${shown(cur)}${onCapo}`;
      steps = describeChord(shape);
    } else {
      title = `${shown(cur)}: no shape for this chord yet`;
    }
  }
  if (next?.note) opts.marks = [...(opts.marks ?? []), { s: next.note.s, f: next.note.f, cls: "ghost", text: "" }];
  else if (next) opts.ghost = findChord(shown(next)) ?? null;

  $("pa-neck-title").textContent = title;
  $("pa-board").innerHTML = fretboardSVG(opts);
  $("pa-steps").innerHTML = steps;

  // on a narrow screen, scroll so the highlighted frets are visible
  const frets = cur?.note ? [cur.note.f] : (opts.chord?.frets ?? []).filter((f) => f > 0);
  const box = $("pa-board");
  if (box.scrollWidth > box.clientWidth) {
    const lo = frets.length ? Math.min(...frets) : 0;
    box.scrollLeft = Math.max(0, fretPosition(Math.max(0, lo - 1)) * box.scrollWidth - 40);
  }
}

// ---------- now / next display, called every frame ----------
// ---------- how much of the video has been listened to (for the game's "ready" check) ----------
let lastHeardSave = 0;
function markHeard(t) {
  const d = media.duration();
  if (d) song.duration = Math.round(d * 10) / 10;
  const h = (song.heard ??= []);
  const last = h[h.length - 1];
  if (last && t >= last[0] - 0.5 && t <= last[1] + 1.5) last[1] = Math.max(last[1], Math.round(t * 10) / 10);
  else h.push([Math.round(t * 10) / 10, Math.round(t * 10) / 10]);
  if (h.length > 40) { // keep it small: merge overlapping stretches
    h.sort((a, b) => a[0] - b[0]);
    song.heard = h.reduce((out, cur) => {
      const prev = out[out.length - 1];
      if (prev && cur[0] <= prev[1] + 1) prev[1] = Math.max(prev[1], cur[1]); else out.push([...cur]);
      return out;
    }, []);
  }
  if (Date.now() - lastHeardSave > 5000) { lastHeardSave = Date.now(); persist(); }
}

let lastNote = "", lastCoverage = "";
function updateHints() {
  // tell people when a YouTube video is playing but nothing is being recorded
  const c = coverage(song);
  if (detector && media.ended()) stopListening("Finished listening. Your chords are saved.");
  const capturing = !!detector || analysing;
  const needsListening = song.videoId && !song.tab && (c === null ? !song.chords.length : c < 0.9);
  const note = media.playing() && !capturing && needsListening
    ? "⚠️ Not recording chords right now. Press “🎧 Listen & detect chords” below to capture them while the video plays."
    : "";
  if (note !== lastNote) { lastNote = note; videoNote(note); }
  const cov = song.videoId && !song.tab && c !== null && c < 1
    ? `Listened to ${Math.round(c * 100)}% of this video so far. ${c >= 0.9 ? "That's enough to play it in the game." : "Keep listening until the end to play it in the game."}`
    : "";
  if (cov !== lastCoverage) { lastCoverage = cov; $("pa-coverage").textContent = cov; }
}

function update(force = false) {
  if (!song) return;
  const t = now();
  updateHints();
  const i = activeIndex(t);
  const nextEntry = song.chords[i + 1];
  $("pa-next-in").textContent = nextEntry && media.ready() ? `in ${Math.max(0, nextEntry.t - t).toFixed(1)}s` : "";
  if (i === lastActive && !force) return;
  lastActive = i;

  const cur = song.chords[i];
  $("pa-now-name").textContent = cur ? shown(cur) : "–";
  $("pa-now-capo").textContent = cur && !cur.note && capo() ? `capo ${capo()} · sounds like ${cur.name}` : "";
  $("pa-now-diagram").innerHTML = cur ? diagramFor(cur, 170) : "";
  $("pa-next-name").textContent = nextEntry ? shown(nextEntry) : "–";
  $("pa-next-diagram").innerHTML = nextEntry ? diagramFor(nextEntry, 120) : "";
  renderNeck(cur, nextEntry);

  document.querySelectorAll("#pa-timeline .chip").forEach((el) => el.classList.toggle("active", Number(el.dataset.i) === i));
  const activeEl = document.querySelector(`#pa-timeline .chip[data-i="${i}"]`);
  if (activeEl) {
    const tl = $("pa-timeline");
    tl.scrollLeft = activeEl.offsetLeft - tl.offsetLeft - tl.clientWidth / 3;
  }
}
function loop() {
  tickClock();
  const btn = document.getElementById("pa-clockplay");
  if (btn) { const label = clockPlaying() ? "⏸ Pause" : "▶ Play"; if (btn.textContent !== label) btn.textContent = label; }
  if (!document.getElementById("playalong").hidden) update();
  requestAnimationFrame(loop);
}

// ---------- automatic detection ----------
let detector = null;
let analysing = false;

function addDetected(name, t) {
  // replace chords already on the timeline close to this moment (re-detecting a section);
  // notes you added by hand are kept
  song.chords = song.chords.filter((c) => c.note || Math.abs(c.t - t) >= 1);
  const before = song.chords.filter((c) => c.t < t && !c.note).pop();
  if (before && before.name === name) return;
  song.chords.push({ t: Math.round(t * 100) / 100, name, auto: true });
  song.chords.sort((a, b) => a.t - b.t);
  persist();
  renderTimeline();
}

function updateDetectHelp() {
  const file = isFile();
  const tabNotes = hasKey(song), what = song?.tab?.notes?.length ? "tab" : "chords";
  $("pa-listen").textContent = tabNotes ? (file ? `🎯 Line up the ${what}` : `🎧 Listen (to line up the ${what})`) : file ? "🎧 Find the chords" : "🎧 Listen & detect chords";
  $("pa-mic").hidden = file || !!detector;
  $("pa-detect-help").innerHTML = file
    ? "Chords are found automatically when you choose a video. Press the button to run it again (for example after clearing the chords)."
    : "Press the button below. In the box that pops up, choose <b>this tab</b> and switch on <b>Also share tab audio</b>. Then play the video. Chords appear as the song plays and are saved, so next time they show up right on cue.";
}

function setListening(on) {
  $("pa-listen").hidden = on;
  $("pa-mic").hidden = on || isFile();
  $("pa-stop").hidden = !on;
}

function stopListening(message = "") {
  if (!detector) return;
  const rec = detector.recording(), forSong = detector.song;
  detector.stop();
  detector = null;
  setListening(false);
  $("pa-status").textContent = message;
  if (!rec || !forSong) return;
  // a tab or chord chart: what was heard is used to line it up, not to find chords
  if (hasKey(forSong)) { recordings.set(forSong.id, rec); if (song === forSong) lineUpTab(); }
  else refineChords(rec, forSong);
}

// ---------- lining a tab up with the video, note by note (align.js) ----------
// A tab of notes or a chord chart says WHAT is played; the video or recording only says when.
const hasKey = (s) => !!(s?.tab && (s.tab.notes?.length || s.tab.chart || s.tab.chords?.some((c) => c.name)));
const recordings = new Map(); // song id -> what was heard while listening to its YouTube video
async function lineUpTab() {
  const forSong = song, tab = forSong.tab;
  if (!hasKey(forSong) || analysing) return;
  const what = tab.notes.length ? "tab" : "chords";
  let audio = null;
  if (isFile()) {
    const file = await loadVideo(forSong.id);
    if (!file) { $("pa-status").textContent = `Choose the video again first, then press 🎯 Line up the ${what}.`; return; }
    try { audio = await decodeMono(file); } catch { $("pa-status").textContent = `This browser can't read the sound from this file. Line the ${what} up by hand below.`; return; }
  } else {
    const rec = recordings.get(forSong.id);
    if (!rec) {
      $("pa-status").textContent = tab.notes.length
        ? "To line the tab up with a YouTube video, I need to hear it: press “🎧 Listen”, share the tab's audio and play the video through the part with the tab (all of it). Press Stop when it's done and I'll line it up."
        : "To time the chart's chords to a YouTube video, I need to hear it: press “🎧 Listen”, share the tab's audio and play the whole song. Press Stop when it's done and I'll line the chords up.";
      return;
    }
    audio = { mono: rec.mono, sr: rec.sr };
  }
  analysing = true;
  $("ts-align").disabled = true;
  $("pa-progress").hidden = false;
  const bar = $("pa-progress").firstElementChild;
  $("pa-status").textContent = tab.notes.length ? "Lining the tab up with the video, note by note…" : "Timing the chart's chords to the recording…";
  try {
    if (!tab.notes.length) return await lineUpChart(forSong, audio, bar);
    // if you already set the start by hand, look around there
    const nominal = ((tab.notes[tab.notes.length - 1].beat - tab.notes[0].beat) * 60) / tab.bpm;
    const near = !tab.map && tab.offset > 0 ? [tab.offset - 20, tab.offset + nominal * 2.5 + 20] : null;
    const r = await alignTab(tab, audio.mono, audio.sr, { near, onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; } });
    if (!r) { $("pa-status").textContent = "I couldn't find the tab's notes in the video. Line it up by hand below."; return; }
    tab.map = mapFromAlignment(tab, r.times);
    tab.bpm = r.bpm;
    tab.offset = Math.round(beatTime(tab, 0) * 100) / 100; // where beat 0 falls, for moving it by hand
    if (song === forSong) { applyTab(); } else { forSong.chords = forSong.chords.filter((c) => !c.tab && !c.auto).concat(tabEntries(tab)).sort((a, b) => a.t - b.t); forSong.updatedAt = Date.now(); saveSongs(); pushSong(forSong); }
    $("pa-status").textContent = `Lined up all ${tab.notes.length} notes: the tab starts at ${fmt(r.start)} and is played at about ${r.bpm} bpm, speeding up and slowing down with the video.` +
      (r.confidence < 0.45 ? " It wasn't a clear match, so check a few notes (the video might have a lot of talking or other instruments)." : "");
  } catch (err) {
    $("pa-status").textContent = `Couldn't line the tab up (${err.message}).`;
  } finally {
    analysing = false;
    $("ts-align").disabled = false;
    $("pa-progress").hidden = true;
    bar.style.width = "0";
  }
}

// A chord chart: its chords (in its sections, verse, chorus...) are the answer key. The
// recording decides when each one starts, how many beats a bar has and the strumming pattern
// (charttrack.js).
const chartOf = (tab) => tab.chart ?? { sections: [{ name: "Song", chords: tab.chords.filter((c) => c.name).map((c) => c.name) }], order: [0] };
async function lineUpChart(forSong, audio, bar) {
  const tab = forSong.tab, chart = chartOf(tab);
  const r = await chartTrack(audio.mono, audio.sr, chart, (p) => { bar.style.width = `${Math.round(p * 100)}%`; });
  if (!r || !r.chords.some((c) => c.name)) { $("pa-status").textContent = "I couldn't hear the chart's chords in this recording. Line it up by hand below."; return; }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  tab.chart = chart; // kept, so it can be lined up again (the chords below are now in the recording's order)
  tab.chords = r.chords.map((c) => ({ beat: c.beat, name: c.name, ...(c.first ? { section: c.section } : {}) }));
  tab.map = r.beats.map((t, i) => [i, r3(t)]);
  tab.bpm = r.bpm;
  Object.assign(tab, { barBeats: r.barBeats, barStart: r.barStart, endBeat: r.endBeat });
  const written = tab.strum;
  if (/[du]/.test(r.strum)) tab.strum = r.strum;
  tab.offset = Math.round(beatTime(tab, 0) * 100) / 100;
  const capoNote = autoCapo(forSong);
  if (song === forSong) { applyTab(); renderCapo(); }
  else { forSong.chords = forSong.chords.filter((c) => !c.tab && !c.auto).concat(tabEntries(tab)).sort((a, b) => a.t - b.t); forSong.updatedAt = Date.now(); saveSongs(); pushSong(forSong); }
  const played = [];
  for (const c of r.chords) if (c.first && c.section !== played[played.length - 1]) played.push(c.section);
  const pattern = tab.strum ? [...tab.strum].map((ch) => (ch === "-" ? "·" : ch.toUpperCase())).join(" ") : "";
  $("pa-status").textContent = `Timed the chart to the recording: ${played.join(", ")}. ${r.barBeats} beats a bar at about ${r.bpm} bpm` +
    (pattern ? `, strumming ${pattern}${written && written !== tab.strum ? " (heard in the recording; the chart wrote it differently)" : ""}.` : ".") + capoNote;
}

// After listening: read everything that was heard again, the whole stretch at once and lined
// up to the beat, which is more reliable than the moment-by-moment guesses made while playing.
async function refineChords(rec, forSong) {
  let found;
  try { ({ chords: found } = await chordsFromRecording(rec)); } catch { return; }
  if (!found.length) return;
  const inside = (t) => rec.covered.some(([a, b]) => t >= a - 0.5 && t <= b + 0.5);
  forSong.chords = forSong.chords.filter((c) => c.note || !c.auto || !inside(c.t))
    .concat(found.map((c) => ({ t: Math.round(c.t * 100) / 100, name: c.name, auto: true })))
    .sort((a, b) => a.t - b.t);
  const capoNote = autoCapo(forSong);
  if (song !== forSong) { forSong.updatedAt = Date.now(); saveSongs(); pushSong(forSong); return; }
  persist();
  renderCapo();
  renderTimeline();
  $("pa-status").textContent = `Lined the chords up to the beat. Fix any that look wrong below.${capoNote}`;
}

// Reads the whole soundtrack at once. Falls back to listening while it plays if the
// browser can't decode this file's audio.
async function findChordsInFile(file) {
  if (analysing) return;
  if (hasKey(song)) return lineUpTab(); // the tab already says what's played, just not when
  if (!file) file = await loadVideo(song.id);
  if (!file) { $("pa-status").textContent = "Choose the video again first."; return; }
  const forSong = song;
  analysing = true;
  $("pa-listen").disabled = true;
  $("pa-progress").hidden = false;
  const bar = $("pa-progress").firstElementChild;
  $("pa-status").textContent = "Finding the chords…";
  try {
    const { chords: found, strums, duration } = await analyzeAudioFile(file, (p) => { bar.style.width = `${Math.round(p * 100)}%`; });
    forSong.strums = strums;
    forSong.duration = Math.round(duration * 10) / 10;
    forSong.heard = [[0, forSong.duration]]; // the whole soundtrack was read
    if (song !== forSong) return;
    // replace earlier automatic chords; keep anything added by hand
    song.chords = song.chords.filter((c) => c.note || !c.auto)
      .concat(found.map((c) => ({ t: Math.round(c.t * 100) / 100, name: c.name, auto: true })))
      .sort((a, b) => a.t - b.t);
    const capoNote = autoCapo(song);
    persist();
    renderCapo();
    renderTimeline();
    $("pa-status").textContent = found.length
      ? `Found ${found.length} chord change${found.length === 1 ? "" : "s"}. Press play and follow the neck. Fix any that look wrong below.${capoNote}`
      : "I couldn't hear clear chords in this video (lots of talking or single notes?). You can tap them in by hand below.";
  } catch {
    if (song !== forSong) return;
    $("pa-status").textContent = "This browser can't read the sound from this file directly, so I'll listen while it plays instead. Press play.";
    startListening(false);
  } finally {
    analysing = false;
    $("pa-listen").disabled = false;
    $("pa-progress").hidden = true;
    bar.style.width = "0";
  }
}

// The uploaded video's own sound, routed through the Web Audio API (created once, on a tap).
let elementAudio = null;
function videoAudioNode() {
  if (!elementAudio) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const node = ctx.createMediaElementSource(video());
    node.connect(ctx.destination); // keep the video audible
    elementAudio = { ctx, node };
  }
  return elementAudio;
}

async function startListening(useMic) {
  if (!song.videoId && !isFile()) { $("pa-status").textContent = "Choose a video or load a YouTube link first."; return; }
  const onFrame = (name, score, playing) => {
    if (playing) markHeard(now());
    $("pa-status").textContent = !playing
      ? "Listening. Press play on the video."
      : name ? `Listening… hearing ${name}` : "Listening… no clear chord right now";
  };
  // with a tab of notes, listening only records the sound (to line the tab up afterwards)
  const onChord = hasKey(song) ? () => {} : addDetected;
  detector = new ChordDetector({ getTime: now, isPlaying: media.playing, getSpeed: media.speed, onChord, onFrame });
  detector.song = song;

  if (isFile() && !useMic) {
    try {
      const { ctx, node } = videoAudioNode();
      await detector.startNode(ctx, node);
    } catch (err) {
      detector = null;
      $("pa-status").textContent = `Couldn't listen to this video (${err.message}).`;
      return;
    }
  } else {
    let stream;
    try {
      if (!useMic && !navigator.mediaDevices?.getDisplayMedia) throw new Error("unsupported");
      stream = useMic ? await getMicAudio() : await getTabAudio();
    } catch (err) {
      detector = null;
      const msg = err.message === "no-audio"
        ? "No sound was shared. Try again and switch on “Also share tab audio”."
        : err.message === "unsupported"
          ? "This browser can't share tab audio. Use Chrome or Edge, or press “Use microphone instead”."
          : err.name === "NotAllowedError" ? "Sharing was cancelled." : `Couldn't start listening (${err.message}).`;
      $("pa-status").textContent = msg;
      return;
    }
    stream.getTracks().forEach((tr) => tr.addEventListener("ended", () => stopListening("Stopped listening.")));
    await detector.start(stream);
  }
  setListening(true);
  $("pa-status").textContent = "Listening. Press play on the video.";
  if (media.ready() && !media.playing()) media.play();
}

// ---------- used by the My songs tab ----------
export const getSongs = () => songs;
export function renameSong(id, title) {
  const s = songs.find((x) => x.id === id);
  if (!s) return;
  s.title = title.trim() || "Untitled song";
  s.updatedAt = Date.now();
  pushSong(s); // syncs to your other devices
  saveSongs();
  renderSongList();
  if (song?.id === id) $("pa-title").value = s.title === "Untitled song" ? "" : s.title;
}
export function startNewSong() { if (song.videoId || song.file || song.chords.length) newSong(); }
export function openSongById(id) {
  const s = songs.find((x) => x.id === id);
  if (s && song !== s) openSong(s);
}

// ---------- wiring ----------
export function initPlayAlong() {
  $("pa-palette").innerHTML = CHORDS.map((c) => `<button type="button" data-chord="${c.name}">${c.name}</button>`).join("");

  $("pa-labels").value = pref("pa-labels", "off");
  $("pa-flip").checked = pref("fb-flip", "0") === "1";
  $("pa-labels").addEventListener("change", () => { setPref("pa-labels", $("pa-labels").value); update(true); });
  $("pa-flip").addEventListener("change", () => { setPref("fb-flip", $("pa-flip").checked ? "1" : "0"); update(true); });

  // tapping the neck: hear the note, or (in tap mode) add it to the timeline
  $("pa-board").addEventListener("click", (e) => {
    const hit = e.target.closest("[data-s]");
    if (!hit) return;
    const s = Number(hit.dataset.s), f = Number(hit.dataset.f);
    playNote(midiAt(s, f));
    if ($("pa-tapnotes").checked) addEntry({ t: now(), name: noteAt(s, f), note: { s, f } });
  });

  $("pa-tabfile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      if (isScannable(file)) await importScanned(file);
      else importTab(parseAnyTab(file.name, await file.text()), file.name);
    } catch (err) { $("pa-status").textContent = `Couldn't read that tab: ${err.message}`; $("pa-status").scrollIntoView({ block: "nearest" }); }
  });
  $("pa-tabpaste").addEventListener("click", () => {
    try { importTab(parseTextOrChords($("pa-tabtext").value), pastedName); $("pa-tabtext").value = ""; pastedName = ""; }
    catch (err) { $("pa-status").textContent = err.message; }
  });
  $("pa-empty").addEventListener("click", (e) => {
    if (e.target.id === "pa-clockplay") media.playing() ? media.pause() : media.play();
    if (e.target.id === "pa-clockrestart") { media.seek(0); media.play(); }
  });
  $("ts-now").addEventListener("click", () => moveTab({ offset: now() }));
  $("ts-align").addEventListener("click", () => lineUpTab());
  $("pa-tabsync").addEventListener("click", (e) => {
    const d = e.target.dataset.shift;
    if (d) moveTab({ offset: song.tab.offset + Number(d) });
  });
  $("ts-bpm").addEventListener("change", () => {
    const bpm = Number($("ts-bpm").value);
    if (bpm >= 20 && bpm <= 300) moveTab({ bpm });
  });
  $("ts-remove").addEventListener("click", () => {
    if (!confirm("Remove the tab from this song?")) return;
    song.chords = song.chords.filter((c) => !c.tab);
    delete song.tab;
    persist();
    renderTimeline();
    renderTabSync();
  });

  $("pa-file").addEventListener("change", (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) useFile(file);
  });

  $("pa-listen").addEventListener("click", () => (isFile() ? findChordsInFile() : startListening(false)));
  $("pa-mic").addEventListener("click", () => startListening(true));
  $("pa-stop").addEventListener("click", () => stopListening("Stopped listening. Your chords are saved."));
  $("pa-clear").addEventListener("click", () => {
    if (!song.chords.length || !confirm("Remove all chords and notes from this song?")) return;
    song.chords = [];
    selected = -1;
    persist();
    renderTimeline();
  });

  $("pa-load").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = parseVideoId($("pa-url").value);
    if (!id) { $("pa-url").setCustomValidity("That doesn't look like a YouTube link"); $("pa-url").reportValidity(); return; }
    $("pa-url").setCustomValidity("");
    if ((song.videoId && song.videoId !== id) || song.file) {
      if (song.chords.length || song.file) newSong(); // keep the old song; start a fresh one for the new video
      $("pa-url").value = `https://www.youtube.com/watch?v=${id}`;
    }
    song.videoId = id;
    persist();
    showMedia();
  });
  $("pa-url").addEventListener("input", () => $("pa-url").setCustomValidity(""));

  $("pa-title").addEventListener("input", () => { song.title = $("pa-title").value.trim() || "Untitled song"; persist(); });
  $("pa-speed").addEventListener("change", () => media.rate(Number($("pa-speed").value)));

  // portrait videos (like Instagram reels) get a tall frame instead of a letterbox
  video().addEventListener("loadedmetadata", () => {
    const v = video();
    if (v.videoWidth && v.videoHeight) $("pa-wrap").style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    document.querySelector(".pa-layout").classList.toggle("portrait", v.videoHeight > v.videoWidth);
    v.playbackRate = Number($("pa-speed").value);
  });
  video().addEventListener("seeked", () => update(true));

  $("pa-songs").addEventListener("change", () => {
    const s = songs.find((x) => x.id === $("pa-songs").value);
    if (s) openSong(s);
  });
  $("pa-new").addEventListener("click", newSong);
  $("pa-delete").addEventListener("click", () => {
    if (song.file) { deleteVideo(song.id); removeVideo(song.id); }
    deleteSong(song.id);
    songs = songs.filter((s) => s.id !== song.id);
    saveSongs();
    songs.length ? openSong(songs[0]) : newSong();
  });

  $("pa-capo").addEventListener("change", () => setCapo(Number($("pa-capo").value)));
  $("pa-capo-hint").addEventListener("click", (e) => {
    const b = e.target.closest("[data-capo]");
    if (b) setCapo(Number(b.dataset.capo));
  });
  $("pa-palette").addEventListener("click", (e) => {
    const b = e.target.closest("[data-chord]");
    if (b) addChord(b.dataset.chord);
  });
  $("pa-custom").addEventListener("submit", (e) => {
    e.preventDefault();
    addChord($("pa-custom-name").value);
    $("pa-custom-name").value = "";
  });
  $("pa-undo").addEventListener("click", () => {
    if (!song.chords.length) return;
    // remove the most recently added chord (latest time is the usual case while tapping along)
    song.chords.pop();
    selected = -1;
    persist();
    renderTimeline();
  });

  $("pa-timeline").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const i = Number(chip.dataset.i);
    selected = selected === i ? -1 : i;
    media.seek(song.chords[i].t);
    renderTimeline();
  });
  $("pa-nudge").addEventListener("click", (e) => {
    if (selected < 0) return;
    const c = song.chords[selected];
    if (e.target.dataset.nudge) {
      c.t = Math.max(0, Math.round((c.t + Number(e.target.dataset.nudge)) * 100) / 100);
      song.chords.sort((a, b) => a.t - b.t);
      selected = song.chords.indexOf(c);
    } else if (e.target.id === "pa-sel-delete") {
      song.chords.splice(selected, 1);
      selected = -1;
    } else return;
    persist();
    renderTimeline();
  });

  $("pa-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(songs, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "chord-coach-songs.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("pa-import").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data)) throw new Error();
      for (const s of data) {
        if (!s?.id || !Array.isArray(s.chords)) continue;
        const i = songs.findIndex((x) => x.id === s.id);
        if (i === -1) songs.push(s); else songs[i] = s;
      }
      saveSongs();
      openSong(songs[0]);
    } catch {
      alert("That file isn't a Chord Coach backup.");
    }
    e.target.value = "";
  });

  // space = play/pause
  document.addEventListener("keydown", (e) => {
    if (document.getElementById("playalong").hidden || !media.ready()) return;
    if (e.code === "Space" && !["INPUT", "SELECT", "TEXTAREA", "BUTTON", "VIDEO"].includes(e.target.tagName)) {
      e.preventDefault();
      media.playing() ? media.pause() : media.play();
    }
  });

  initSync({
    signedIn: onSignedIn,
    all: () => songs,
    put: (s) => {
      const i = songs.findIndex((x) => x.id === s.id);
      if (i === -1) songs.unshift(s); else songs[i] = s;
      saveSongs();
      if (song?.id === s.id) {
        const sameVideo = song.videoId === s.videoId && !!song.file === !!s.file;
        song = s;
        lastActive = -2;
        selected = -1;
        renderTimeline();
        renderTabSync();
        if (!sameVideo) showMedia();
        else if (isFile() && videoMissing && s.file?.cloud) showFile();
      }
      renderSongList();
    },
    remove: (id) => {
      songs = songs.filter((x) => x.id !== id);
      saveSongs();
      deleteVideo(id);
      if (song?.id === id) songs.length ? openSong(songs[0]) : newSong();
      else renderSongList();
    },
  });

  document.addEventListener("song-order-changed", renderSongList);

  initGame({ media, getSong: () => song, beforeStart: () => stopListening() });

  let currentId = null;
  try { currentId = localStorage.getItem("current-song"); } catch { /* ignore */ }
  const start = songs.find((s) => s.id === currentId) ?? songs[0];
  start ? openSong(start) : newSong();
  requestAnimationFrame(loop);
}
