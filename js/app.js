import { CHORDS, GROUPS, findChord } from "./chords.js";
import { chordSVG } from "./diagram.js";
import { strum } from "./sound.js";
import { initPlayAlong, getSongs, openSongById, startNewSong, renameSong } from "./playalong.js";
import { initLibrary } from "./library.js";
import { openGameView, closeGameView } from "./game.js";
import { initNeck } from "./neck.js";

const $ = (id) => document.getElementById(id);

// ---------- small storage helpers (never let storage errors break the page) ----------
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

// ---------- tabs ----------
const tabs = document.querySelectorAll(".tabs button");
// "Play it" (game) shares the video player with Play along, so it's the same section in game mode
function show(view) {
  const section = view === "game" ? "playalong" : view;
  if (view !== "game") closeGameView();
  tabs.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === view)));
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== section));
  if (view === "game") openGameView();
  save("view", view);
  document.dispatchEvent(new CustomEvent("view-shown", { detail: view }));
}
tabs.forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));

// ---------- chord library ----------
function renderLibrary() {
  const root = $("library-groups");
  root.innerHTML = GROUPS.map((g) => `
    <h2>${g}</h2>
    <div class="grid">
      ${CHORDS.filter((c) => c.group === g).map((c) => `
        <button class="chord-tile" data-chord="${c.name}" aria-label="Play ${c.name}">
          <div class="name">${c.name}</div>
          ${chordSVG(c, { size: 140 })}
          ${c.tip ? `<div class="tip">${c.tip}</div>` : ""}
        </button>`).join("")}
    </div>`).join("");
  root.addEventListener("click", (e) => {
    const tile = e.target.closest("[data-chord]");
    if (tile) strum(findChord(tile.dataset.chord));
  });
}
renderLibrary();

// ---------- flashcards ----------
// Each chord has a weight; "Again" makes it come up more, "Got it" less.
const weights = load("drill-weights", {});
const weightOf = (c) => weights[c.name] ?? (c.group === "Start here" ? 4 : 2);
let drillChord = null;
let drillCount = load("drill-count", 0);

function pickWeighted(exclude) {
  const pool = CHORDS.filter((c) => c !== exclude);
  const total = pool.reduce((s, c) => s + weightOf(c), 0);
  let r = Math.random() * total;
  for (const c of pool) { r -= weightOf(c); if (r <= 0) return c; }
  return pool[pool.length - 1];
}
function nextCard() {
  drillChord = pickWeighted(drillChord);
  $("drill-name").textContent = drillChord.name;
  $("drill-body").innerHTML = "";
  $("drill-flip").hidden = false;
  $("drill-again").hidden = $("drill-good").hidden = true;
  $("drill-stats").textContent = drillCount ? `${drillCount} cards practised` : "";
}
$("drill-flip").addEventListener("click", () => {
  $("drill-body").innerHTML = chordSVG(drillChord, { size: 200 });
  strum(drillChord);
  $("drill-flip").hidden = true;
  $("drill-again").hidden = $("drill-good").hidden = false;
});
function grade(good) {
  const w = weightOf(drillChord);
  weights[drillChord.name] = good ? Math.max(1, w / 2) : Math.min(16, w * 2);
  drillCount++;
  save("drill-weights", weights);
  save("drill-count", drillCount);
  nextCard();
}
$("drill-good").addEventListener("click", () => grade(true));
$("drill-again").addEventListener("click", () => grade(false));
nextCard();

// ---------- name that chord ----------
let quizChord = null;
let quizScore = { right: 0, total: 0 };
function shuffle(a) { return a.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map((p) => p[1]); }
function nextQuiz() {
  quizChord = pickWeighted(quizChord);
  const others = shuffle(CHORDS.filter((c) => c !== quizChord)).slice(0, 3);
  $("quiz-diagram").innerHTML = chordSVG(quizChord, { size: 200, showFingers: false });
  $("quiz-choices").innerHTML = shuffle([quizChord, ...others])
    .map((c) => `<button data-name="${c.name}">${c.name}</button>`).join("");
  $("quiz-score").textContent = quizScore.total ? `${quizScore.right} / ${quizScore.total} correct` : "";
}
$("quiz-choices").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || $("quiz-choices").dataset.locked) return;
  $("quiz-choices").dataset.locked = "1";
  const ok = btn.dataset.name === quizChord.name;
  quizScore.total++;
  if (ok) quizScore.right++;
  btn.classList.add(ok ? "right" : "wrong");
  $("quiz-choices").querySelector(`[data-name="${quizChord.name}"]`).classList.add("right");
  strum(quizChord);
  setTimeout(() => { delete $("quiz-choices").dataset.locked; nextQuiz(); }, ok ? 700 : 1500);
});
nextQuiz();

// ---------- one-minute chord changes ----------
const best = load("changes-best", {});
const options = CHORDS.map((c) => `<option>${c.name}</option>`).join("");
$("chg-a").innerHTML = options;
$("chg-b").innerHTML = options;
$("chg-a").value = "C";
$("chg-b").value = "G";
const pairKey = () => [$("chg-a").value, $("chg-b").value].sort().join("-");
function renderPair() {
  $("chg-diagrams").innerHTML = [$("chg-a").value, $("chg-b").value]
    .map((n) => `<div class="center"><strong>${n}</strong><br>${chordSVG(findChord(n), { size: 140 })}</div>`).join("");
  const b = best[pairKey()];
  $("chg-best").textContent = b ? `Your best for ${$("chg-a").value} ⇄ ${$("chg-b").value}: ${b} changes` : "";
}
$("chg-a").addEventListener("change", renderPair);
$("chg-b").addEventListener("change", renderPair);
renderPair();

let timer = null;
$("chg-start").addEventListener("click", () => {
  if (timer) return;
  let left = 60;
  $("chg-record").hidden = true;
  $("chg-start").disabled = true;
  const tick = () => {
    $("chg-timer").textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (left-- <= 0) {
      clearInterval(timer); timer = null;
      $("chg-start").disabled = false;
      $("chg-start").textContent = "Go again";
      $("chg-record").hidden = false;
      $("chg-count").focus();
    }
  };
  tick();
  timer = setInterval(tick, 1000);
});
$("chg-save").addEventListener("click", () => {
  const n = parseInt($("chg-count").value, 10);
  if (!(n >= 0)) return;
  const k = pairKey();
  best[k] = Math.max(best[k] ?? 0, n);
  save("changes-best", best);
  $("chg-record").hidden = true;
  $("chg-count").value = "";
  renderPair();
});
initPlayAlong();
$("gm-open").addEventListener("click", () => { show("game"); window.scrollTo({ top: 0 }); });
$("gm-close").addEventListener("click", () => show("playalong"));
$("gm-to-pa").addEventListener("click", () => { show("playalong"); $("pa-detect").scrollIntoView({ behavior: "smooth", block: "center" }); });
initLibrary({ songs: getSongs, rename: renameSong, newSong: startNewSong, show, open: (id, play) => { openSongById(id); show(play ? "game" : "playalong"); window.scrollTo({ top: 0 }); } });
show(load("view", "songs"));
initNeck();
