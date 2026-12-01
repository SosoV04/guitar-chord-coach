// "Play it" game: the song's chords and notes scroll toward a line, you play them on your guitar,
// and the microphone checks whether you got each one right and on time.
import { getMicAudio, chromaFromSpectrum, matchChord, hearsChord, loudestNote } from "./detect.js";
import { NOTE_NAMES, OPEN_MIDI, STRING_LONG } from "./fretboard.js";

const $ = (id) => document.getElementById(id);
const PPS = 150;          // pixels per second the cues move
const HIT_X = 90;         // where the "now" line sits in the lane
const EARLY = 0.35;       // you can play a cue this many seconds before its time
const PERFECT = 0.25;     // within this many seconds = Perfect
const LATENCY = 0.17;     // the analyser looks ~0.35s back; a sound is heard about half that late
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let api;           // { media, getSong, beforeStart }
let mic = null;    // { stream, ctx, analyser, buf, timer }
let run = null;    // the game in progress
let frameLevel = 0;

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

function buildCues(song) {
  const list = song.chords.map((c) => ({ ...c, status: "pending" }));
  list.forEach((c, i) => {
    const next = list[i + 1];
    const room = next ? next.t - c.t : 2;
    c.deadline = c.t + Math.max(0.4, Math.min(1.2, room - 0.05));
  });
  return list;
}

function renderCues() {
  $("gm-cues").innerHTML = run.cues.map((c, i) => `
    <div class="cue${c.note ? " note" : ""}" data-i="${i}">
      <b>${c.note ? "♪ " : ""}${esc(c.name)}</b>
      ${c.note ? `<small>${STRING_LONG[c.note.s]} · ${c.note.f ? `fret ${c.note.f}` : "open"}</small>` : ""}
    </div>`).join("");
  run.els = [...$("gm-cues").children];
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
  const cue = run.cues.find((c) => c.status === "pending");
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

function flash(text, cls) {
  const m = $("gm-msg");
  m.textContent = text;
  m.className = `lane-msg show ${cls}`;
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { m.className = "lane-msg"; }, 700);
}

function hit(cue, when) {
  run.streakFrames = 0;
  const off = when - cue.t;
  const perfect = run.waitMode || Math.abs(off) <= PERFECT;
  cue.status = perfect ? "perfect" : "good";
  run.streak++;
  run.best = Math.max(run.best, run.streak);
  run.score += (perfect ? 100 : 60) * multiplier();
  run[cue.status]++;
  flash(perfect ? (run.waitMode ? "Yes!" : "Perfect!") : off < 0 ? "Good (a bit early)" : "Good (a bit late)", cue.status);
  if (run.waiting) { run.waiting = false; api.media.play(); }
  updateScore();
}

function miss(cue) {
  cue.status = "miss";
  run.miss++;
  run.streak = 0;
  flash("Missed", "miss");
  updateScore();
}

function updateScore() {
  $("gm-score").textContent = run.score;
  $("gm-streak").textContent = run.streak >= 5 ? `${run.streak} ×${multiplier()}` : run.streak;
}

// ---------- the game loop ----------
function frame() {
  if (!run || run.done) return;
  const now = api.media.time();
  const laneW = $("gm-lane").clientWidth;
  run.cues.forEach((c, i) => {
    const x = HIT_X + (c.t - now) * PPS;
    const el = run.els[i];
    el.style.transform = `translateX(${x}px)`;
    el.hidden = x > laneW + 40 || x < -200;
    el.className = `cue${c.note ? " note" : ""} ${c.status}`;
  });
  $("gm-level").style.width = `${Math.round(frameLevel * 100)}%`;

  if (!run.countdown) {
    const cue = run.cues.find((c) => c.status === "pending");
    if (cue && run.waitMode && now >= cue.t && !run.waiting) {
      run.waiting = true;
      api.media.pause();
      $("gm-msg").textContent = `Play ${cue.name} to keep going`;
      $("gm-msg").className = "lane-msg show wait";
    } else if (cue && !run.waitMode && now > cue.deadline) {
      miss(cue);
    }
    const last = run.cues[run.cues.length - 1];
    if (!cue && (now > last.t + 1.5 || api.media.ended())) finish();
    else if (!cue && !api.media.playing()) finish();
  }
  requestAnimationFrame(frame);
}

function finish() {
  run.done = true;
  api.media.pause();
  const total = run.cues.length;
  const right = run.perfect + run.good;
  const bests = load("game-best", {});
  const id = api.getSong().id;
  let record = "";
  if (!run.waitMode) {
    if (run.score > (bests[id] ?? 0)) { bests[id] = run.score; save("game-best", bests); record = " 🏆 New best!"; }
  }
  $("gm-best").textContent = bests[id] ?? "–";
  const pct = Math.round((right / total) * 100);
  $("gm-results").hidden = false;
  $("gm-results").innerHTML = `
    <div class="big-score">${run.score}${record}</div>
    <p>You got <b>${right} of ${total}</b> (${pct}%) · ${run.perfect} perfect · ${run.good} good · ${run.miss} missed · longest streak ${run.best}</p>
    <p class="muted">${pct >= 90 ? "Brilliant. Try it at a faster speed!" : pct >= 60 ? "Nice! Play it again to beat your score." : "Keep going. Try a slower speed or switch on “Wait for me”."}</p>`;
  $("gm-go").textContent = "▶ Play again";
  $("gm-go").disabled = false;
  $("gm-msg").className = "lane-msg";
}

async function start() {
  const song = api.getSong();
  if (!song.chords.length) { flash("This song has no chords yet. Find or add some first.", "miss"); return; }
  if (!api.media.ready()) { flash("Choose a video first.", "miss"); return; }
  api.beforeStart();
  $("gm-go").disabled = true;
  $("gm-go").textContent = "Playing…";
  try {
    await openMic();
  } catch (err) {
    $("gm-go").disabled = false;
    $("gm-go").textContent = "▶ Start";
    $("gm-msg").textContent = err.name === "NotAllowedError"
      ? "I need the microphone to hear your guitar. Allow it in your browser's settings and try again."
      : `Couldn't open the microphone (${err.message}).`;
    $("gm-msg").className = "lane-msg show miss";
    return;
  }
  api.media.mute(!$("gm-sound").checked);
  run = {
    cues: buildCues(song), score: 0, streak: 0, best: 0, perfect: 0, good: 0, miss: 0,
    waitMode: $("gm-wait").checked, countdown: true, done: false, waiting: false,
  };
  renderCues();
  updateScore();
  $("gm-results").hidden = true;
  api.media.pause();
  api.media.seek(Math.max(0, run.cues[0].t - 3));
  requestAnimationFrame(frame);
  for (const n of ["3", "2", "1"]) {
    $("gm-msg").textContent = n;
    $("gm-msg").className = "lane-msg show count";
    await new Promise((r) => setTimeout(r, 700));
    if (!run || run.done) return;
  }
  $("gm-msg").className = "lane-msg";
  run.countdown = false;
  api.media.play();
}

function stop() {
  if (run) { run.done = true; run = null; }
  api.media.pause();
  api.media.mute(false);
  closeMic();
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
    $("gm-cues").innerHTML = "";
    $("gm-score").textContent = "0";
    $("gm-streak").textContent = "0";
    $("gm-go").textContent = "▶ Start";
    $("gm-msg").textContent = "Press Start, then play along on your guitar. Your phone or computer will listen.";
    $("gm-msg").className = "lane-msg show info";
    $("gm").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("gm-close").addEventListener("click", () => {
    stop();
    document.getElementById("playalong").classList.remove("gaming");
    $("gm").hidden = true;
    $("gm-launch").hidden = false;
  });
  $("gm-go").addEventListener("click", start);
}

// switching songs or tabs ends a game
export function stopGame() {
  if (!api) return;
  stop();
  document.getElementById("playalong").classList.remove("gaming");
  $("gm").hidden = true;
  $("gm-launch").hidden = false;
}
