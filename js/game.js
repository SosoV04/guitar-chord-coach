// "Play it" game: the song scrolls past as guitar tab (six string lanes, fret numbers on the
// strings, coloured by finger, strum arrows on top). You play along on your guitar and the
// microphone checks whether you got each chord or note right and on time.
import { getMicAudio } from "./detect.js";
import { AudioTape, OnsetTracker, Judge, spectrumOf, describe, TUNE } from "./hear.js";
import { NOTE_NAMES, OPEN_MIDI, STRING_SHORT } from "./fretboard.js";
import { findChord, shapeName } from "./chords.js";
import { readiness } from "./readiness.js";
import { strumTimes, beatTime } from "./tab.js";

const $ = (id) => document.getElementById(id);
const PPS = 170;          // pixels per second the tab moves
const EARLY = 0.35;       // you can play a cue this many seconds before its time
const PERFECT = 0.25;     // within this many seconds = Perfect
const STARS = [0.5, 0.75, 0.92];
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

// finger colours (0 = open string)
const FINGER = ["#d9d4cc", "#4aa8ff", "#5fd37a", "#ffd23f", "#ff7ab8"];
const HIT = "#5fd37a", MISS = "#ff6b6b";

let api;           // { media, getSong, beforeStart }
let mic = null;    // { stream, ctx, analyser, buf, tape, onsets, timer }
let judge = null;  // checks each strum against the cue (hear.js)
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
  analyser.fftSize = 8192; // ~0.17 s of audio, so a late timer tick never loses any
  ctx.createMediaStreamSource(stream).connect(analyser);
  mic = {
    stream, ctx, analyser, buf: new Float32Array(analyser.fftSize),
    tape: new AudioTape(ctx.sampleRate), onsets: new OnsetTracker(ctx.sampleRate),
    last: null, nextCheck: 0, nextHear: 0,
  };
  mic.timer = setInterval(listen, 25);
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
function buildView(song) {
  const capo = song.capo || 0;
  const entries = [...song.chords].sort((x, y) => x.t - y.t);
  const cues = [];
  // a chord chart with a strumming pattern: every down-strum is checked against its chord
  const pattern = song.tab && !song.tab.notes?.length ? strumTimes(song.tab) : [];
  for (const c of entries) {
    if (!c.note && !c.name) continue; // a break with no chord (talking)
    if (c.note) {
      const last = cues[cues.length - 1];
      const dot = { s: c.note.s, f: c.note.f, t: c.t, tech: c.tech };
      // From a tab, every picked note is checked on its own; a hammer-on, pull-off, slide or
      // bend isn't picked, so it rides along with the note before it.
      // Notes tapped in by hand are less exact, so fast ones are checked a beat at a time.
      const joins = song.tab ? !!c.tech : c.t - last?.t < 0.45;
      if (last?.notes && joins) { last.dots.push(dot); last.names.add(c.name); continue; }
      cues.push({ t: c.t, notes: true, name: c.name, names: new Set([c.name]), dots: [dot], status: "pending" });
    } else if (pattern.length && c.tab) {
      // with a capo you play (and see) a lower shape than the chord that sounds
      const shape = findChord(shapeName(c.name, capo));
      const nextChord = entries.find((x) => !x.note && x.t > c.t + 0.01);
      const downs = pattern.filter((p) => !p.up && p.t >= c.t - 0.01 && p.t < (nextChord?.t ?? Infinity) - 0.01);
      downs.forEach((p, i) => cues.push({
        t: p.t, name: shapeName(c.name, capo), sounds: c.name, status: "pending", strum: true,
        // the shape is drawn once, on the first strum of the chord
        dots: shape && i === 0 ? shape.frets.map((f, s) => ({ s, f, t: p.t, finger: f > 0 ? (shape.fingers?.[s] ?? -1) : 0 })).filter((d) => d.f >= 0) : [],
      }));
    } else {
      // c.name is the chord that sounds; with a capo you play (and see) a lower shape
      const shape = findChord(shapeName(c.name, capo));
      cues.push({
        ...c, sounds: c.name, name: shapeName(c.name, capo), status: "pending",
        dots: shape ? shape.frets.map((f, s) => ({ s, f, t: c.t, finger: f > 0 ? (shape.fingers?.[s] ?? -1) : 0 })).filter((d) => d.f >= 0) : [],
      });
    }
  }
  for (const c of cues) {
    if (!c.notes) { c.spec = { kind: "chord", name: c.sounds ?? c.name }; continue; }
    // judge the picked note(s), not the hammer-ons/pull-offs that follow without a pick
    const picked = c.dots.filter((d) => !d.tech);
    c.spec = { kind: "notes", notes: (picked.length ? picked : c.dots).map((d) => ({ t: d.t, midi: OPEN_MIDI[d.s] + d.f })) };
    c.pcs = new Set(c.dots.map((d) => (OPEN_MIDI[d.s] + d.f) % 12));
    c.name = [...c.names].join(" ");
    // one finger per fret, starting from the lowest fretted note around here
    const fretted = c.dots.filter((d) => d.f > 0).map((d) => d.f);
    const pos = fretted.length ? Math.min(...fretted) : 1;
    c.dots.forEach((d) => { d.finger = d.f === 0 ? 0 : Math.max(1, Math.min(4, d.f - pos + 1)); });
  }
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    const lastDot = Math.max(...c.dots.map((d) => d.t), c.t);
    c.end = next ? next.t : lastDot + 2;
    c.deadline = Math.max(c.t + 0.4, Math.min(next ? next.t + 0.1 : Infinity, lastDot + (c.notes ? 0.6 : 1.2)));
  });
  // every dot in time order, so each can draw a line to the next one
  const dots = cues.flatMap((c) => c.dots.map((d) => Object.assign(d, { cue: c }))).sort((x, y) => x.t - y.t);
  dots.forEach((d, i) => { d.next = dots.slice(i + 1).find((n) => n.t > d.t + 0.01)?.t ?? d.t + 1.5; });
  // speed: spread fast notes out so their circles don't overlap
  const gaps = dots.slice(1).map((d, i) => d.t - dots[i].t).filter((g) => g > 0.02).sort((x, y) => x - y);
  const small = gaps[Math.floor(gaps.length * 0.1)] ?? 1;
  const pps = Math.max(170, Math.min(520, 34 / small));
  // strum arrows: picks from a tab, detected strums, or one down-strum per chord
  const strums = pattern.length ? pattern.map((p) => ({ t: p.t, up: p.up }))
    : song.tab
    ? dots.filter((d) => !d.tech && d.cue.notes).map((d) => ({ t: d.t, up: false, pick: true }))
      .concat(cues.filter((c) => !c.notes).map((c) => ({ t: c.t, up: false })))
    : song.strums?.length ? song.strums : cues.filter((c) => !c.notes).map((c) => ({ t: c.t, up: false }));
  const labels = song.tab ? (song.tab.chords ?? []).map((c) => ({ t: beatTime(song.tab, c.beat), name: c.name })) : [];
  return { cues, dots, strums, labels, pps };
}

// ---------- listening ----------
// Every 25 ms: copy the new microphone audio onto the tape and look for strums. Every 50 ms:
// check the strums near the current cue against what it should sound like (see hear.js).
function listen() {
  const { ctx, analyser, buf, tape, onsets } = mic;
  analyser.getFloatTimeDomainData(buf);
  const nowCtx = ctx.currentTime;
  const fresh = mic.last === null ? 0 : Math.min(buf.length, Math.round((nowCtx - mic.last) * ctx.sampleRate));
  mic.last = nowCtx;
  if (fresh <= 0) return;
  const chunk = buf.subarray(buf.length - fresh);
  tape.push(chunk);
  // song time of a moment on the tape: the video was that much earlier, and you heard the video
  // (and the mic heard you) a little late
  const speed = api.media.speed?.() || 1;
  const lag = 0.03 + Math.min(0.25, ctx.outputLatency || ctx.baseLatency || 0);
  const songNow = api.media.time();
  for (const t of onsets.push(chunk)) {
    judge?.addOnset(t - 0.006, songNow - (tape.time - t + lag) * (api.media.playing() ? speed : 0));
  }
  frameLevel = Math.max(0, Math.min(1, (onsets.level - onsets.floor) / 40));

  if (tape.time >= mic.nextHear) { // the "I hear" box, a few times a second
    mic.nextHear = tape.time + 0.15;
    const quiet = onsets.level - onsets.floor < TUNE.frameAboveFloor;
    const audio = quiet ? null : tape.slice(tape.time - 0.3, tape.time);
    $("gm-hear").textContent = audio && judge ? describe(spectrumOf(audio, tape.sr).L, judge.book) : "–";
  }

  if (!run || run.countdown || run.done || !judge || tape.time < mic.nextCheck) return;
  mic.nextCheck = tape.time + 0.05;
  const first = view.cues.find((c) => c.status === "pending");
  if (!first) return;
  // the cues you could be playing right now: just the next one in "wait for me", otherwise
  // every waiting cue whose window is open (fast runs have several)
  const open = run.waitMode ? [first]
    : view.cues.filter((c) => c.status === "pending" && c.t - EARLY <= songNow + 0.05 && c.deadline >= songNow - 1).slice(0, 8);
  const found = judge.checkMany(tape, tape.time, open.map((c) => ({
    spec: c.spec, t: c.t, from: c.t - EARLY, to: run.waitMode ? Infinity : c.deadline, ref: c,
  })));
  if (found) { judge.consumeBefore(found.onset); hit(found.cue.ref, found.onset.song); return; }
  // a note whose pitch is there at the right time counts even if its pick wasn't heard
  if (run.waitMode || !api.media.playing()) return;
  const toTape = (songT) => tape.time - (songNow - songT) / speed - lag;
  for (const c of open) {
    if (!c.notes || songNow < c.t + 0.12 || songNow > c.t + 0.45) continue;
    const midis = c.spec.notes.map((n) => n.midi);
    if (judge.heardWithoutPick(tape, toTape(c.t - 0.06), toTape(Math.min(songNow, c.t + 0.35)), midis)) { hit(c, null); return; }
  }
}

function multiplier() { return Math.min(4, 1 + Math.floor(run.streak / 5)); }
function feedback(text, color) { pop = { text, color, at: performance.now() }; }

// when: song time it was played, or null when the note was heard but not its pick
function hit(cue, when) {
  const off = when === null ? 0 : when - cue.t;
  const perfect = run.waitMode || (when !== null && Math.abs(off) <= PERFECT);
  cue.status = perfect ? "perfect" : "good";
  cue.at = performance.now();
  run.streak++;
  run.best = Math.max(run.best, run.streak);
  run.score += (perfect ? 100 : 60) * multiplier();
  run[cue.status]++;
  feedback(perfect ? (run.waitMode ? "Yes!" : "Perfect!") : when === null ? "Good" : off < 0 ? "Good, a bit early" : "Good, a bit late", perfect ? HIT : "#4aa8ff");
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
  const pps = view?.pps ?? PPS;
  const xAt = (t) => hitX + (t - now) * pps;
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
    g.font = st.pick ? "700 13px system-ui, sans-serif" : "700 18px system-ui, sans-serif";
    g.fillText(st.up ? "↑" : "↓", x, 14);
    g.strokeStyle = "rgba(255,255,255,.08)";
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, 26); g.lineTo(x, H - 10); g.stroke();
  }

  // chord names from an imported tab
  g.font = "800 15px system-ui, sans-serif"; g.fillStyle = "#fff";
  for (const l of view?.labels ?? []) {
    const x = xAt(l.t);
    if (x > -40 && x < W + 40) { g.textAlign = "left"; g.fillText(l.name, x - 6, 36); g.textAlign = "center"; }
  }

  const colour = (d) => (d.finger > 0 ? FINGER[d.finger] : d.finger === 0 ? FINGER[0] : "#ffffff");
  const style = (c) => ({ faded: c.status === "miss", ring: c.status === "pending" ? null : c.status === "miss" ? MISS : HIT });
  const visible = (view?.dots ?? []).filter((d) => xAt(d.next) > -R && xAt(d.t) < W + R);

  // lines along the string until the next note
  for (const d of visible) {
    const x = xAt(d.t), xe = Math.min(xAt(d.next) - R - 3, x + pps * 2.5);
    if (xe <= x + R) continue;
    g.globalAlpha = style(d.cue).faded ? 0.3 : 0.7;
    g.strokeStyle = colour(d); g.lineWidth = 4;
    g.beginPath(); g.moveTo(x + R, y(d.s)); g.lineTo(xe, y(d.s)); g.stroke();
  }
  g.globalAlpha = 1;
  // chord brackets + names
  for (const c of view?.cues ?? []) {
    if (c.notes) continue;
    const x = xAt(c.t);
    if (x < -R || x > W + R) continue;
    g.globalAlpha = style(c).faded ? 0.45 : 1;
    if (c.dots.length > 1) {
      const ys = c.dots.map((d) => y(d.s));
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x, Math.min(...ys)); g.lineTo(x, Math.max(...ys)); g.stroke();
    }
    g.fillStyle = "#fff"; g.font = "800 15px system-ui, sans-serif";
    g.fillText(c.name, x, 36);
  }
  // the dots
  for (const d of visible) {
    const x = xAt(d.t);
    if (x < -R || x > W + R) continue;
    const { faded, ring } = style(d.cue);
    g.globalAlpha = faded ? 0.45 : 1;
    const col = colour(d);
    g.beginPath(); g.arc(x, y(d.s), R, 0, Math.PI * 2);
    g.fillStyle = "#1c1a17"; g.fill();
    g.lineWidth = 3; g.strokeStyle = ring ?? col; g.stroke();
    g.fillStyle = ring ?? col;
    g.font = `800 ${Math.round(R * 1.05)}px system-ui, sans-serif`;
    g.fillText(String(d.f), x, y(d.s) + 1);
    if (d.tech) { // h = hammer-on, p = pull-off, s = slide, b = bend: don't pick this one
      g.fillStyle = "#fff"; g.font = "700 11px system-ui, sans-serif";
      g.fillText(d.tech, x, y(d.s) - R - 6);
    }
  }
  g.globalAlpha = 1;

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
      message(`Play ${cue.notes ? `${cue.name} (${[...new Set(cue.dots.map((d) => `${STRING_SHORT[d.s]} string fret ${d.f}`))].slice(0, 3).join(", ")})` : cue.name} to keep going`, "wait");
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
  if (readiness(song).state === "empty") { renderReady(); return; }
  if (!api.media.ready()) { message("This song's video isn't loaded yet. Wait a moment, or open it in Play along.", "miss"); return; }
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
  judge = new Judge(view.cues.filter((c) => !c.notes).map((c) => c.sounds), undefined, song.capo || 0);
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

// ---------- the Play it tab ----------
function renderReady() {
  const r = readiness(api.getSong());
  $("gm-ready").hidden = r.state === "ready";
  $("gm-ready").className = `game-ready ${r.state}`;
  $("gm-ready-text").innerHTML = r.state === "empty"
    ? `<b>⚠️ ${r.text}</b><br>Open it in <b>Play along</b> and let it listen to the whole video (uploaded videos are read automatically), or import a tab for it.`
    : r.state === "partial"
      ? `<b>⚠️ ${r.text}</b><br>Go back to <b>Play along</b> and keep listening until the end, or import a tab. You can still press Start to play what's there.`
      : "";
  $("gm-go").disabled = r.state === "empty" || (run && !run.done);
  if (!run || run.done) $("gm-go").textContent = r.state === "partial" ? "▶ Play anyway" : run?.done ? "▶ Play again" : "▶ Start";
}

function resetScoreboard() {
  $("gm-best").textContent = load("game-best", {})[api.getSong()?.id] ?? "–";
  $("gm-results").hidden = true;
  $("gm-score").textContent = "0";
  $("gm-streak").textContent = "0";
  $("gm-fill").style.width = "0";
  document.querySelectorAll("#gm .star").forEach((el) => el.classList.remove("on"));
}

// called when the Play it tab is shown
export function openGameView() {
  document.getElementById("playalong").classList.add("gaming");
  $("gm").hidden = false;
  $("gm-launch").hidden = true;
  resetScoreboard();
  renderReady();
  message(readiness(api.getSong()).state === "empty" ? "" : "Press Start, then play along on your guitar. I'll listen.", "info");
  view = null;
  if (!open) { open = true; requestAnimationFrame(frame); }
}

// called when leaving the Play it tab
export function closeGameView() {
  if (!api) return;
  if (open || run) stop();
  open = false;
  document.getElementById("playalong").classList.remove("gaming");
  $("gm").hidden = true;
  $("gm-launch").hidden = false;
}

// a different song was opened: stop any game in progress, keep the tab open
export function stopRun() {
  if (!api || !run) return;
  stop();
}

export function initGame(opts) {
  api = opts;
  $("gm-wait").checked = load("game-wait", false);
  $("gm-wait").addEventListener("change", () => save("game-wait", $("gm-wait").checked));
  $("gm-sound").addEventListener("change", () => { if (run && !run.done) api.media.mute(!$("gm-sound").checked); });
  $("gm-go").addEventListener("click", start);
  $("gm-import").addEventListener("click", () => document.getElementById("pa-tabfile").click());
  // gm-open, gm-close and gm-to-pa switch tabs; app.js wires those
}

// the song changed (opened, edited, synced): redraw the tab and re-check if it's playable
export function refreshGame() {
  if (!open) return;
  if (!run || run.done) { view = null; resetScoreboard(); }
  renderReady();
}
