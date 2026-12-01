// Fretboard tab: learn where every note lives on the neck.
import { fretboardSVG, noteAt, midiAt, describeNote, NOTE_NAMES, STRING_LONG } from "./fretboard.js";
import { playNote } from "./sound.js";

const $ = (id) => document.getElementById(id);
const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const NATURALS = ["C", "D", "E", "F", "G", "A", "B"];
const FRETS = 12;

let marks = [];      // dots to draw
let showing = null;  // note picked in "Show me every…"
let quiz = null;     // { s, name, right, total, locked }

function render() {
  const labels = quiz ? "off" : $("nk-labels").value;
  $("nk-board").innerHTML = fretboardSVG({ frets: FRETS, labels, flip: $("nk-flip").checked, marks });
}

function showEvery(name) {
  showing = showing === name ? null : name;
  marks = [];
  if (showing) {
    for (let s = 0; s < 6; s++) for (let f = 0; f <= FRETS; f++) {
      if (noteAt(s, f) === showing) marks.push({ s, f, cls: "now", text: showing });
    }
    $("nk-tapped").textContent = `Every ${showing} up to the 12th fret. Notice the pattern: it repeats on every string, just shifted.`;
  } else {
    $("nk-tapped").textContent = "Tap a fret.";
  }
  document.querySelectorAll("#nk-notes button").forEach((b) => b.classList.toggle("on", b.dataset.note === showing));
  render();
}

function nextQuestion() {
  const s = Math.floor(Math.random() * 6);
  const name = NATURALS[Math.floor(Math.random() * NATURALS.length)];
  quiz = { ...quiz, s, name, locked: false };
  marks = [];
  $("nk-ask").innerHTML = `Find <b>${name}</b> on the <b>${STRING_LONG[s]}</b> string`;
  $("nk-result").textContent = "";
  $("nk-tapped").innerHTML = $("nk-ask").innerHTML; // repeat it right under the neck
  render();
}

function answer(s, f) {
  if (quiz.locked) return;
  quiz.locked = true;
  quiz.total++;
  const ok = s === quiz.s && noteAt(s, f) === quiz.name;
  if (ok) {
    quiz.right++;
    marks = [{ s, f, cls: "good" }];
    $("nk-result").textContent = "Yes! 🎉";
  } else {
    // show where it really is (the lowest place on that string)
    let real = 0;
    while (noteAt(quiz.s, real) !== quiz.name) real++;
    marks = [{ s, f, cls: "bad" }, { s: quiz.s, f: real, cls: "good" }];
    $("nk-result").innerHTML = noteAt(s, f) === quiz.name
      ? `Right note, wrong string! On the ${STRING_LONG[quiz.s]} string, ${quiz.name} is at ${describeNote(quiz.s, real).replace(/^.*string, /, "")}.`
      : `That's ${noteAt(s, f)}. ${quiz.name} is here: ${describeNote(quiz.s, real)}.`;
    playNote(midiAt(quiz.s, real));
  }
  $("nk-score").textContent = `${quiz.right} / ${quiz.total}`;
  $("nk-tapped").innerHTML = ok ? "Yes! 🎉" : $("nk-result").innerHTML;
  render();
  const q = quiz;
  setTimeout(() => { if (quiz === q) nextQuestion(); }, ok ? 900 : 2200);
}

export function initNeck() {
  $("nk-labels").value = pref("nk-labels", "all");
  $("nk-labels").addEventListener("change", () => { setPref("nk-labels", $("nk-labels").value); render(); });
  $("nk-flip").checked = pref("fb-flip", "0") === "1";
  $("nk-flip").addEventListener("change", () => {
    setPref("fb-flip", $("nk-flip").checked ? "1" : "0");
    const pa = $("pa-flip");
    if (pa) { pa.checked = $("nk-flip").checked; pa.dispatchEvent(new Event("change")); }
    render();
  });

  $("pa-flip")?.addEventListener("change", () => { $("nk-flip").checked = $("pa-flip").checked; render(); });

  $("nk-notes").innerHTML = NOTE_NAMES.map((n) => `<button type="button" data-note="${n}" class="${n.length > 1 ? "sharp" : ""}">${n}</button>`).join("");
  $("nk-notes").addEventListener("click", (e) => {
    const b = e.target.closest("[data-note]");
    if (b && !quiz) showEvery(b.dataset.note);
  });

  $("nk-board").addEventListener("click", (e) => {
    const hit = e.target.closest("[data-s]");
    if (!hit) return;
    const s = Number(hit.dataset.s), f = Number(hit.dataset.f);
    playNote(midiAt(s, f));
    if (quiz) { answer(s, f); return; }
    if (!showing) marks = [{ s, f, cls: "now" }];
    $("nk-tapped").innerHTML = `<b class="big">${noteAt(s, f)}</b> ${describeNote(s, f)}`;
    render();
  });

  $("nk-start").addEventListener("click", () => {
    if (quiz) {
      quiz = null;
      marks = [];
      $("nk-start").textContent = "Start";
      $("nk-ask").textContent = "";
      $("nk-result").textContent = "";
      $("nk-tapped").textContent = "Tap a fret.";
      render();
      return;
    }
    if (showing) showEvery(showing); // turn it off
    quiz = { right: 0, total: 0 };
    $("nk-start").textContent = "Stop";
    $("nk-score").textContent = "";
    nextQuestion();
  });
  $("nk-ask").textContent = "Note names are hidden while you play. Tap the right fret.";
  render();
}
