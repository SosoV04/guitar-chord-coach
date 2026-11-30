// Play-along view: a YouTube player plus a chord timeline that follows the video.
import { CHORDS, findChord } from "./chords.js";
import { ChordDetector, getTabAudio, getMicAudio } from "./detect.js";
import { chordSVG } from "./diagram.js";

const $ = (id) => document.getElementById(id);
const STORE = "songs";

// ---------- storage ----------
function loadSongs() {
  try { return JSON.parse(localStorage.getItem(STORE)) ?? []; } catch { return []; }
}
function saveSongs() {
  try { localStorage.setItem(STORE, JSON.stringify(songs)); } catch { /* ignore */ }
}

let songs = loadSongs();
let song = null; // the song being edited / played
let player = null;
let playerReady = false;
let selected = -1; // index of selected timeline chip
let lastActive = -2;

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
const now = () => (playerReady && player.getCurrentTime ? player.getCurrentTime() : 0);

function diagramFor(name, size) {
  const c = findChord(name);
  return c ? chordSVG(c, { size }) : `<div class="nodiagram">No diagram for ${esc(name)} yet</div>`;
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

async function showVideo(videoId) {
  $("pa-empty").hidden = !!videoId;
  if (!videoId) {
    if (player) { player.destroy(); player = null; playerReady = false; }
    return;
  }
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
  if (player) player.destroy();
  playerReady = false;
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

// ---------- songs ----------
function persist() {
  if (!song) return;
  const i = songs.findIndex((s) => s.id === song.id);
  if (i === -1) songs.unshift(song); else songs[i] = song;
  saveSongs();
  renderSongList();
}

function renderSongList() {
  const sel = $("pa-songs");
  sel.innerHTML = songs.length
    ? songs.map((s) => `<option value="${s.id}">${esc(s.title || "Untitled song")}</option>`).join("")
    : `<option value="">No saved songs yet</option>`;
  if (song && songs.some((s) => s.id === song.id)) sel.value = song.id;
  $("pa-delete").hidden = !(song && songs.some((s) => s.id === song.id));
}

function openSong(s) {
  song = s;
  selected = -1;
  lastActive = -2;
  $("pa-title").value = s.title === "Untitled song" ? "" : s.title;
  $("pa-url").value = s.videoId ? `https://www.youtube.com/watch?v=${s.videoId}` : "";
  try { localStorage.setItem("current-song", s.id); } catch { /* ignore */ }
  renderSongList();
  renderTimeline();
  showVideo(s.videoId);
}

function newSong() {
  openSong({ id: Date.now().toString(36), title: "Untitled song", videoId: "", chords: [] });
}

// ---------- timeline ----------
function activeIndex(t) {
  let idx = -1;
  for (let i = 0; i < song.chords.length; i++) {
    if (song.chords[i].t <= t + 0.05) idx = i; else break;
  }
  return idx;
}

function renderTimeline() {
  const tl = $("pa-timeline");
  if (!song.chords.length) {
    tl.innerHTML = `<p class="muted">No chords yet. Press “Listen &amp; detect chords”, then play the video.</p>`;
  } else {
    tl.innerHTML = song.chords.map((c, i) =>
      `<button class="chip${i === selected ? " selected" : ""}" data-i="${i}"><b>${esc(c.name)}</b><small>${fmt(c.t)}</small></button>`
    ).join("");
  }
  $("pa-nudge").hidden = selected < 0;
  if (selected >= 0) {
    const c = song.chords[selected];
    $("pa-sel-label").textContent = `${c.name} at ${fmt(c.t)}`;
  }
  lastActive = -2;
  update(true);
}

function addChord(name, t = now()) {
  name = name.trim();
  if (!name) return;
  song.chords.push({ t: Math.round(t * 100) / 100, name });
  song.chords.sort((a, b) => a.t - b.t);
  persist();
  renderTimeline();
}

// ---------- now / next display, called every frame ----------
function update(force = false) {
  if (!song) return;
  const t = now();
  const i = activeIndex(t);
  const nextChord = song.chords[i + 1];
  $("pa-next-in").textContent = nextChord && playerReady ? `in ${Math.max(0, nextChord.t - t).toFixed(1)}s` : "";
  if (i === lastActive && !force) return;
  lastActive = i;

  const cur = song.chords[i];
  $("pa-now-name").textContent = cur ? cur.name : "–";
  $("pa-now-diagram").innerHTML = cur ? diagramFor(cur.name, 170) : "";
  $("pa-next-name").textContent = nextChord ? nextChord.name : "–";
  $("pa-next-diagram").innerHTML = nextChord ? diagramFor(nextChord.name, 120) : "";

  document.querySelectorAll("#pa-timeline .chip").forEach((el) => el.classList.toggle("active", Number(el.dataset.i) === i));
  const activeEl = document.querySelector(`#pa-timeline .chip[data-i="${i}"]`);
  if (activeEl) {
    const tl = $("pa-timeline");
    tl.scrollLeft = activeEl.offsetLeft - tl.offsetLeft - tl.clientWidth / 3;
  }
}
function loop() {
  if (!document.getElementById("playalong").hidden) update();
  requestAnimationFrame(loop);
}

// ---------- automatic detection ----------
let detector = null;
const isPlaying = () => playerReady && player.getPlayerState?.() === 1;

function addDetected(name, t) {
  // replace anything already on the timeline close to this moment (re-detecting a section)
  song.chords = song.chords.filter((c) => Math.abs(c.t - t) >= 1);
  const before = song.chords.filter((c) => c.t < t).pop();
  if (before && before.name === name) return;
  song.chords.push({ t: Math.round(t * 100) / 100, name, auto: true });
  song.chords.sort((a, b) => a.t - b.t);
  persist();
  renderTimeline();
}

function setListening(on) {
  $("pa-listen").hidden = on;
  $("pa-mic").hidden = on;
  $("pa-stop").hidden = !on;
}

function stopListening(message = "") {
  detector?.stop();
  detector = null;
  setListening(false);
  $("pa-status").textContent = message;
}

async function startListening(useMic) {
  if (!song.videoId) { $("pa-status").textContent = "Load a YouTube video first."; return; }
  let stream;
  try {
    if (!useMic && !navigator.mediaDevices?.getDisplayMedia) throw new Error("unsupported");
    stream = useMic ? await getMicAudio() : await getTabAudio();
  } catch (err) {
    const msg = err.message === "no-audio"
      ? "No sound was shared. Try again and switch on “Also share tab audio”."
      : err.message === "unsupported"
        ? "This browser can't share tab audio. Use Chrome or Edge, or press “Use microphone instead”."
        : err.name === "NotAllowedError" ? "Sharing was cancelled." : `Couldn't start listening (${err.message}).`;
    $("pa-status").textContent = msg;
    return;
  }
  detector = new ChordDetector({
    getTime: now,
    isPlaying,
    onChord: addDetected,
    onFrame: (name, score, playing) => {
      $("pa-status").textContent = !playing
        ? "Listening. Press play on the video."
        : name ? `Listening… hearing ${name}` : "Listening… no clear chord right now";
    },
  });
  stream.getTracks().forEach((tr) => tr.addEventListener("ended", () => stopListening("Stopped listening.")));
  await detector.start(stream);
  setListening(true);
  $("pa-status").textContent = "Listening. Press play on the video.";
  if (playerReady && !isPlaying()) player.playVideo();
}

// ---------- wiring ----------
export function initPlayAlong() {
  $("pa-palette").innerHTML = CHORDS.map((c) => `<button type="button" data-chord="${c.name}">${c.name}</button>`).join("");

  $("pa-listen").addEventListener("click", () => startListening(false));
  $("pa-mic").addEventListener("click", () => startListening(true));
  $("pa-stop").addEventListener("click", () => stopListening("Stopped listening. Your chords are saved."));
  $("pa-clear").addEventListener("click", () => {
    if (!song.chords.length || !confirm("Remove all chords from this song?")) return;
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
    if (song.videoId && song.videoId !== id && song.chords.length) {
      newSong(); // keep the old song's chords; start a fresh song for the new video
      $("pa-url").value = `https://www.youtube.com/watch?v=${id}`;
    }
    song.videoId = id;
    persist();
    showVideo(id);
  });
  $("pa-url").addEventListener("input", () => $("pa-url").setCustomValidity(""));

  $("pa-title").addEventListener("input", () => { song.title = $("pa-title").value.trim() || "Untitled song"; persist(); });
  $("pa-speed").addEventListener("change", () => { if (playerReady) player.setPlaybackRate(Number($("pa-speed").value)); });

  $("pa-songs").addEventListener("change", () => {
    const s = songs.find((x) => x.id === $("pa-songs").value);
    if (s) openSong(s);
  });
  $("pa-new").addEventListener("click", newSong);
  $("pa-delete").addEventListener("click", () => {
    songs = songs.filter((s) => s.id !== song.id);
    saveSongs();
    songs.length ? openSong(songs[0]) : newSong();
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
    if (playerReady) player.seekTo(song.chords[i].t, true);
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

  // keyboard: typing a chord name's first letter isn't reliable, so just space = play/pause
  document.addEventListener("keydown", (e) => {
    if (document.getElementById("playalong").hidden || !playerReady) return;
    if (e.code === "Space" && !["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(e.target.tagName)) {
      e.preventDefault();
      player.getPlayerState() === 1 ? player.pauseVideo() : player.playVideo();
    }
  });

  let currentId = null;
  try { currentId = localStorage.getItem("current-song"); } catch { /* ignore */ }
  const start = songs.find((s) => s.id === currentId) ?? songs[0];
  start ? openSong(start) : newSong();
  requestAnimationFrame(loop);
}
