// "Play it" game: the song scrolls past as guitar tab (six string lanes, fret numbers on the
// strings, coloured by finger, strum arrows on top). You play along on your guitar and the
// microphone checks whether you got each chord or note right and on time.
import { getMicAudio, chromaFromSpectrum, matchChord, hearsChord, loudestNote } from "./detect.js";
import { NOTE_NAMES, OPEN_MIDI, STRING_SHORT } from "./fretboard.js";
import { findChord } from "./chords.js";

const $ = (id) => document.getElementById(id);
const PPS = 170;          // pixels per second the tab moves
const EARLY = 0.35;       // you can play a cue this many seconds before its time
const PERFECT = 0.25;     // within this many seconds = Perfect
const LATENCY = 0.17;     // the analyser looks ~0.35s back; a sound is heard about half that late
const STARS = [0.5, 0.75, 0.92];
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

// finger colours (0 = open string)
const FINGER = ["#d9d4cc", "#4aa8ff", "#5fd37a", "#ffd23f", "#ff7ab8"];
const HIT = "#5fd37a", MISS = "#ff6b6b";

let api;           // { media, getSong, beforeStart }
let mic = null;    // { stream, ctx, analyser, buf, timer }
let run = null;    // the game in progress
let view = null;   // cues/strums shown on the tab (also before you press Start)
let frameLevel = 0;
let open = false;
let pop = null;    // { text, color, at } feedback bubble

// ---------- microphone ----------
async function openMic() {
  if (mic) return mic;
  const stream = await getMicAudio();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") await ctx.resume();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 16384;
  analyser.smoothingTimeConstant = 0;
  ctx.createMediaStreamSource(stream).connect(analyser);
  mic = { stream, ctx, analyser, buf: new Float32Array(analyser.frequencyBinCount) };
  mic.timer = setInterval(listen, 60);
  return mic;
}

function closeMic() {
  if (!mic) return;
  clearInterval(mic.timer);
  mic.stream.getTracks().forEach((t) => t.stop());
  mic.ctx.close();
  mic = null;
}

// ---------- cues ----------
const pcOfNote = (cue) => (OPEN_MIDI[cue.note.s] + cue.note.f) % 12;
const matches = (cue, frame) => (cue.note ? loudestNote(frame) === pcOfNote(cue) : hearsChord(frame, cue.name));

function buildView(song) {
  const cues = song.chords.map((c) => {
    const cue = { ...c, status: "pending" };
    // which strings/frets/fingers to show on the tab
    if (c.note) cue.dots = [{ s: c.note.s, f: c.note.f, finger: c.note.f ? -1 : 0 }];
    else {
      const shape = findChord(c.name);
      cue.dots = shape ? shape.frets.map((f, s) => ({ s, f, finger: f > 0 ? (shape.fingers?.[s] ?? -1) : 0 })).filter((d) => d.f >= 0) : [];
    }
    return cue;
  });
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    c.end = next ? next.t : c.t + 2;
    const room = next ? next.t - c.t : 2;
    c.deadline = c.t + Math.max(0.4, Math.min(1.2, room - 0.05));
  });
  // strum arrows: detected strums, or one down-strum per chord if the song has none
  const strums = song.strums?.length ? song.strums : cues.filter((c) => !c.note).map((c) => ({ t: c.t, up: false }));
  return { cues, strums };
}

// ---------- listening, ~16 times a second ----------
function listen() {
  mic.analyser.getFloatFrequencyData(mic.buf);
  const frame = chromaFromSpectrum(mic.buf, mic.ctx.sampleRate, mic.analyser.fftSize);
  frameLevel = Math.max(0, Math.min(1, (Math.log10(frame.energy + 1e-12) + 9) / 6));
  const chord = matchChord(frame);
  const pc = loudestNote(frame);
  $("gm-hear").textContent = chord ? chord.name : pc !== null ? NOTE_NAMES[pc] : "–";

  if (!run || run.countdown || run.done) return;
  const now = api.media.time();
  const cue = view.cues.find((c) => c.status === "pending");
  if (!cue) return;
  if (now < cue.t - EARLY && !run.waiting) { run.streakFrames = 0; return; }
  if (matches(cue, frame)) {
    if (!run.streakFrames) run.firstHeard = now;
    run.streakFrames = (run.streakFrames ?? 0) + 1;
    if (run.streakFrames >= 2) hit(cue, run.firstHeard - LATENCY);
  } else {
    run.streakFrames = 0;
  }
}

function multiplier() { return Math.min(4, 1 + Math.floor(run.streak / 5)); }
function feedback(text, color) { pop = { text, color, at: performance.now() }; }

function hit(cue, when) {
  run.streakFrames = 0;
  const off = when - cue.t;
  const perfect = run.waitMode || Math.abs(off) <= PERFECT;
  cue.status = perfect ? "perfect" : "good";
  cue.at = performance.now();
  run.streak++;
  run.best = Math.max(run.best, run.streak);
  run.score += (perfect ? 100 : 60) * multiplier();
  run[cue.status]++;
  feedback(perfect ? (run.waitMode ? "Yes!" : "Perfect!") : off < 0 ? "Good, a bit early" : "Good, a bit late", perfect ? HIT : "#4aa8ff");
  if (run.waiting) { run.waiting = false; message(""); api.media.play(); }
  updateScore();
}

function miss(cue) {
  cue.status = "miss";
  cue.at = performance.now();
  run.miss++;
  run.streak = 0;
  feedback("Missed", MISS);
  updateScore();
}

function progress() {
  const total = view.cues.length || 1;
  return (run.perfect + run.good * 0.6) / total;
}

function updateScore() {
  $("gm-score").textContent = run.score;
  $("gm-streak").textContent = run.streak >= 5 ? `${run.streak} ×${multiplier()}` : run.streak;
  const p = progress();
  $("gm-fill").style.width = `${Math.min(100, p * 100)}%`;
  document.querySelectorAll("#gm .star").forEach((el, i) => el.classList.toggle("on", p >= STARS[i]));
}

function message(text, cls = "info") {
  const m = $("gm-msg");
  m.textContent = text;
  m.className = text ? `lane-msg show ${cls}` : "lane-msg";
}

// ---------- drawing the tab ----------
function draw() {
  const canvas = $("gm-canvas");
  const lane = $("gm-lane");
  const dpr = window.devicePixelRatio || 1;
  const W = lane.clientWidth, H = lane.clientHeight;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  const top = 58, gap = (H - top - 18) / 5;
  const y = (s) => top + (5 - s) * gap; // high e on top, like tab
  const hitX = Math.max(70, W * 0.2);
  const now = api.media.time();
  const xAt = (t) => hitX + (t - now) * PPS;
  const R = Math.min(15, gap * 0.46);

  // strings
  for (let s = 0; s < 6; s++) {
    g.strokeStyle = "rgba(255,255,255,.28)";
    g.lineWidth = 1 + (5 - s) * 0.35;
    g.beginPath(); g.moveTo(0, y(s)); g.lineTo(W, y(s)); g.stroke();
  }
  // beat-ish grid from strums, faint
  // strum arrows along the top
  g.textAlign = "center"; g.textBaseline = "middle";
  for (const st of view?.strums ?? []) {
    const x = xAt(st.t);
    if (x < -20 || x > W + 20) continue;
    const passed = st.t < now;
    g.fillStyle = passed ? "rgba(255,255,255,.3)" : "#fff";
    g.font = "700 18px system-ui, sans-serif";
    g.fillText(st.up ? "↑" : "↓", x, 14);
    g.strokeStyle = "rgba(255,255,255,.08)";
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, 26); g.lineTo(x, H - 10); g.stroke();
  }

  // cues
  for (const c of view?.cues ?? []) {
    const x = xAt(c.t), xe = Math.min(xAt(c.end) - R - 4, x + PPS * 2.5);
    if (xe < -R || x > W + R) continue;
    const faded = c.status === "miss";
    const ring = c.status === "pending" ? null : c.status === "miss" ? MISS : HIT;
    g.globalAlpha = faded ? 0.45 : 1;
    // sustain lines along each string
    for (const d of c.dots) {
      if (xe <= x + R) continue;
      g.strokeStyle = d.finger > 0 ? FINGER[d.finger] : d.finger === 0 ? FINGER[0] : "#ffffff";
      g.globalAlpha = (faded ? 0.3 : 0.75);
      g.lineWidth = 4;
      g.beginPath(); g.moveTo(x + R, y(d.s)); g.lineTo(xe, y(d.s)); g.stroke();
    }
    g.globalAlpha = faded ? 0.45 : 1;
    // chord bracket + name
    if (c.dots.length > 1) {
      const ys = c.dots.map((d) => y(d.s));
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x, Math.min(...ys)); g.lineTo(x, Math.max(...ys)); g.stroke();
    }
    if (!c.note) {
      g.fillStyle = "#fff"; g.font = "800 15px system-ui, sans-serif";
      g.fillText(c.name, x, 36);
    }
    // the dots
    for (const d of c.dots) {
      const col = d.finger > 0 ? FINGER[d.finger] : d.finger === 0 ? FINGER[0] : "#ffffff";
      g.beginPath(); g.arc(x, y(d.s), R, 0, Math.PI * 2);
      g.fillStyle = "#1c1a17"; g.fill();
      g.lineWidth = 3; g.strokeStyle = ring ?? col; g.stroke();
      g.fillStyle = ring ?? col;
      g.font = `800 ${Math.round(R * 1.05)}px system-ui, sans-serif`;
      g.fillText(String(d.f), x, y(d.s) + 1);
    }
    g.globalAlpha = 1;
  }

  // playhead + string names
  const grad = g.createLinearGradient(hitX - 14, 0, hitX + 14, 0);
  grad.addColorStop(0, "rgba(231,130,63,0)"); grad.addColorStop(0.5, "rgba(231,130,63,.35)"); grad.addColorStop(1, "rgba(231,130,63,0)");
  g.fillStyle = grad; g.fillRect(hitX - 14, top - gap / 2, 28, gap * 6);
  g.fillStyle = "#e7823f"; g.fillRect(hitX - 1.5, top - gap / 2, 3, gap * 6);
  g.fillStyle = "#1c1a17"; g.fillRect(0, top - gap / 2, 34, gap * 6);
  for (let s = 0; s < 6; s++) {
    g.beginPath(); g.arc(18, y(s), 11, 0, Math.PI * 2);
    g.fillStyle = "#26231f"; g.fill();
    g.strokeStyle = "rgba(255,255,255,.6)"; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = "#fff"; g.font = "700 12px system-ui, sans-serif";
    g.fillText(STRING_SHORT[s], 18, y(s) + 1);
  }

  // feedback bubble
  if (pop) {
    const age = (performance.now() - pop.at) / 900;
    if (age > 1) pop = null;
    else {
      g.globalAlpha = 1 - age;
      g.fillStyle = pop.color; g.font = "800 20px system-ui, sans-serif"; g.textAlign = "left";
      g.fillText(pop.text, hitX + 14, top - 10 - age * 14 + gap * 2.5);
      g.globalAlpha = 1; g.textAlign = "center";
    }
  }
  $("gm-level").style.width = `${Math.round(frameLevel * 100)}%`;
}

// ---------- the game loop ----------
function frame() {
  if (!open) return;
  if (!view) view = buildView(api.getSong());
  draw();
  if (run && !run.done && !run.countdown) {
    const now = api.media.time();
    const cue = view.cues.find((c) => c.status === "pending");
    if (cue && run.waitMode && now >= cue.t && !run.waiting) {
      run.waiting = true;
      api.media.pause();
      message(`Play ${cue.note ? `the note ${cue.name}` : cue.name} to keep going`, "wait");
    } else if (cue && !run.waitMode && now > cue.deadline) {
      miss(cue);
    }
    const last = view.cues[view.cues.length - 1];
    if (!cue && (now > last.t + 1.5 || api.media.ended() || !api.media.playing())) finish();
  }
  requestAnimationFrame(frame);
}

function finish() {
  run.done = true;
  api.media.pause();
  const total = view.cues.length;
  const right = run.perfect + run.good;
  const bests = load("game-best", {});
  const id = api.getSong().id;
  let record = "";
  if (!run.waitMode && run.score > (bests[id] ?? 0)) { bests[id] = run.score; save("game-best", bests); record = " 🏆 New best!"; }
  $("gm-best").textContent = bests[id] ?? "–";
  const p = progress();
  const stars = STARS.filter((s) => p >= s).length;
  $("gm-results").hidden = false;
  $("gm-results").innerHTML = `
    <div class="big-score">${"★".repeat(stars)}${"☆".repeat(3 - stars)} ${run.score} pts${record}</div>
    <p>You got <b>${right} of ${total}</b> · ${run.perfect} perfect · ${run.good} good · ${run.miss} missed · longest streak ${run.best}</p>
    <p class="muted">${stars === 3 ? "Brilliant. Try it at a faster speed!" : stars >= 1 ? "Nice! Play it again to earn another star." : "Keep going. Try 0.5× speed or switch on “Wait for me”."}</p>`;
  $("gm-go").textContent = "▶ Play again";
  $("gm-go").disabled = false;
  message("");
}

async function start() {
  const song = api.getSong();
  if (!song.chords.length) { message("This song has no chords yet. Find or add some first.", "miss"); return; }
  if (!api.media.ready()) { message("Choose a video first.", "miss"); return; }
  api.beforeStart();
  $("gm-go").disabled = true;
  $("gm-go").textContent = "Playing…";
  try {
    await openMic();
  } catch (err) {
    $("gm-go").disabled = false;
    $("gm-go").textContent = "▶ Start";
    message(err.name === "NotAllowedError"
      ? "I need the microphone to hear your guitar. Allow it in your browser's settings and try again."
      : `Couldn't open the microphone (${err.message}).`, "miss");
    return;
  }
  api.media.mute(!$("gm-sound").checked);
  view = buildView(song);
  run = { score: 0, streak: 0, best: 0, perfect: 0, good: 0, miss: 0, waitMode: $("gm-wait").checked, countdown: true, done: false, waiting: false };
  updateScore();
  $("gm-results").hidden = true;
  api.media.pause();
  api.media.seek(Math.max(0, view.cues[0].t - 3));
  for (const n of ["3", "2", "1"]) {
    message(n, "count");
    await new Promise((r) => setTimeout(r, 700));
    if (!run || run.done) return;
  }
  message("");
  run.countdown = false;
  api.media.play();
}

function stop() {
  if (run) { run.done = true; run = null; }
  api.media.pause();
  api.media.mute(false);
  closeMic();
}

function close() {
  stop();
  open = false;
  document.getElementById("playalong").classList.remove("gaming");
  $("gm").hidden = true;
  $("gm-launch").hidden = false;
}

export function initGame(opts) {
  api = opts;
  $("gm-wait").checked = load("game-wait", false);
  $("gm-wait").addEventListener("change", () => save("game-wait", $("gm-wait").checked));
  $("gm-sound").addEventListener("change", () => { if (run && !run.done) api.media.mute(!$("gm-sound").checked); });

  $("gm-open").addEventListener("click", () => {
    document.getElementById("playalong").classList.add("gaming");
    $("gm").hidden = false;
    $("gm-launch").hidden = true;
    $("gm-best").textContent = load("game-best", {})[api.getSong().id] ?? "–";
    $("gm-results").hidden = true;
    $("gm-score").textContent = "0";
    $("gm-streak").textContent = "0";
    $("gm-fill").style.width = "0";
    document.querySelectorAll("#gm .star").forEach((el) => el.classList.remove("on"));
    $("gm-go").textContent = "▶ Start";
    $("gm-go").disabled = false;
    message("Press Start, then play along on your guitar. I'll listen.", "info");
    view = null;
    if (!open) { open = true; requestAnimationFrame(frame); }
    $("gm").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("gm-close").addEventListener("click", close);
  $("gm-go").addEventListener("click", start);
}

// switching songs or tabs ends a game
export function stopGame() {
  if (api && open) close();
}

// the song's chords changed (edited, synced): redraw the tab
export function refreshGame() {
  if (open && !run) view = null;
}
