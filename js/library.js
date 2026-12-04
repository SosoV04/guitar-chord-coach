// "My songs" tab: every saved song (synced across your devices when signed in).
// Tap Play to open it in Play along with the game ready to start.
// Drag a song by its ⠿ handle (finger or mouse) to put your songs in your own order; it syncs.
import { videoIds } from "./videostore.js";
import { readiness } from "./readiness.js";
import { setOrder, sortSongs } from "./order.js";
import { pushOrder } from "./sync.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let api; // { songs(), open(id, play), newSong(), show(view) }
let drag = null; // the song being dragged, if any

function when(ms) {
  if (!ms) return "";
  const days = Math.floor((Date.now() - ms) / 86400000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 30 ? `${days} days ago` : new Date(ms).toLocaleDateString();
}

async function render() {
  const list = $("sl-list");
  if (!list || document.getElementById("songs").hidden || drag) return;
  const q = $("sl-search").value.trim().toLowerCase();
  const local = await videoIds();
  if (drag) return;
  const best = load("game-best", {});
  const songs = sortSongs(api.songs()
    .filter((s) => s.videoId || s.file || s.chords?.length)
    .filter((s) => !q || (s.title || "").toLowerCase().includes(q)));
  // reordering a filtered list would be confusing, so the handles only show when you're not searching
  list.classList.toggle("can-reorder", !q && songs.length > 1);
  if (!songs.length) {
    list.innerHTML = q ? `<p class="muted">No songs match “${esc(q)}”.</p>`
      : `<p class="muted">No songs yet. Tap <b>＋ Add a song</b> to choose a video, paste a YouTube link or import a tab.</p>`;
    return;
  }
  const focused = document.activeElement?.closest?.(".drag") && document.activeElement.closest(".song-card")?.dataset.id;
  list.innerHTML = songs.map((s) => {
    const kind = s.tab ? "📄 Tab" : s.file ? "📁 Video" : s.videoId ? "▶ YouTube" : "♪";
    const notes = s.chords?.filter((c) => c.note).length ?? 0;
    const chords = (s.chords?.length ?? 0) - notes;
    const what = [chords && `${chords} chord${chords === 1 ? "" : "s"}`, notes && `${notes} note${notes === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "no chords yet";
    const video = s.videoId ? "plays from YouTube"
      : !s.file ? "no video yet"
      : local.has(s.id) ? "video on this device"
      : s.file.cloud ? "☁️ video downloads when you open it"
      : "video is on your other device";
    const r = readiness(s);
    const badge = r.state === "ready" ? `<span class="badge ok">✓ Ready to play</span>`
      : r.state === "partial" ? `<span class="badge warn">⚠️ ${r.pct}% captured</span>`
      : `<span class="badge warn">⚠️ Needs chords or a tab</span>`;
    const thumb = s.videoId ? `<img src="https://i.ytimg.com/vi/${encodeURIComponent(s.videoId)}/mqdefault.jpg" alt="" loading="lazy" onerror="this.remove()">` : `<span>${s.tab ? "📄" : "🎸"}</span>`;
    return `<div class="song-card" data-id="${esc(s.id)}">
      <button class="drag" data-act="drag" aria-label="Move ${esc(s.title || "song")} (drag, or use the arrow keys)" title="Drag to reorder">⠿</button>
      <div class="thumb">${thumb}</div>
      <div class="info">
        <b class="title-row">${esc(s.title || "Untitled song")} <button class="rename" data-act="rename" aria-label="Rename ${esc(s.title || "song")}" title="Rename">✏️</button></b>
        <small>${kind} · ${what} ${badge}</small>
        <small class="muted">${video}${best[s.id] ? ` · best ${best[s.id]} pts` : ""}${s.updatedAt ? ` · ${when(s.updatedAt)}` : ""}</small>
      </div>
      <div class="actions">
        <button class="${r.state === "empty" ? "secondary" : "primary"}" data-act="play">🎮 Play</button>
        <button class="secondary" data-act="open">Open</button>
      </div>
    </div>`;
  }).join("");
  if (focused) list.querySelector(`.song-card[data-id="${CSS.escape(focused)}"] .drag`)?.focus();
}

// swap the title for a text box; Enter or tapping away saves, Esc cancels
function startRename(card) {
  const song = api.songs().find((s) => s.id === card.dataset.id);
  const title = card.querySelector(".title-row");
  title.outerHTML = `<form class="rename-form"><input type="text" maxlength="80" value="${esc(song.title === "Untitled song" ? "" : song.title)}" placeholder="Song or riff name" aria-label="Song name"><button class="primary">Save</button></form>`;
  const form = card.querySelector(".rename-form");
  const input = form.querySelector("input");
  input.focus();
  input.select();
  let done = false;
  const finish = (saveIt) => {
    if (done) return;
    done = true;
    if (saveIt) api.rename(song.id, input.value); // re-renders the list
    else render();
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); finish(true); });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") finish(false); });
  input.addEventListener("blur", () => setTimeout(() => finish(true), 150));
}

// ---------- reordering: drag the ⠿ handle with a finger or the mouse ----------
const cards = () => [...$("sl-list").querySelectorAll(".song-card")];
const pageY = (e) => e.clientY + window.scrollY;

function saveOrder(before) {
  const ids = cards().map((c) => c.dataset.id);
  if (ids.join() === before) return;
  pushOrder(setOrder(ids)); // syncs to your other devices
}

function startDrag(e) {
  const handle = e.target.closest(".drag");
  if (!handle || drag || (e.pointerType === "mouse" && e.button !== 0)) return;
  e.preventDefault();
  const card = handle.closest(".song-card");
  handle.setPointerCapture(e.pointerId);
  drag = { card, handle, pointer: e.pointerId, startY: pageY(e), y: pageY(e), clientY: e.clientY, before: cards().map((c) => c.dataset.id).join() };
  card.classList.add("dragging");
  $("sl-list").classList.add("reordering");
  drag.frame = requestAnimationFrame(dragFrame);
}

function moveDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) return;
  drag.clientY = e.clientY;
  drag.y = pageY(e);
}

// runs every frame while dragging: scrolls near the screen edges, swaps past neighbours, follows the finger
function dragFrame() {
  if (!drag) return;
  const edge = 70;
  const speed = drag.clientY < edge ? -(edge - drag.clientY) / 4 : drag.clientY > innerHeight - edge ? (drag.clientY - innerHeight + edge) / 4 : 0;
  if (speed) {
    const was = window.scrollY;
    window.scrollBy(0, Math.max(-18, Math.min(18, speed)));
    drag.y += window.scrollY - was;
  }
  const { card } = drag;
  const list = cards();
  const i = list.indexOf(card);
  const top = card.offsetTop;
  const mid = (el) => el.offsetTop + el.offsetHeight / 2;
  const y = drag.y - drag.startY + top + card.offsetHeight / 2; // where the middle of the dragged card is
  const prev = list[i - 1], next = list[i + 1];
  // move the neighbour, not the dragged card: taking the card out of the page would drop the finger's grip
  if (next && y > mid(next)) card.before(next);
  else if (prev && y < mid(prev)) card.after(prev);
  drag.startY += card.offsetTop - top; // keep the card under the finger after it moves in the list
  card.style.transform = `translateY(${drag.y - drag.startY}px)`;
  drag.frame = requestAnimationFrame(dragFrame);
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) return;
  const { card, before, frame } = drag;
  cancelAnimationFrame(frame);
  card.style.transform = "";
  card.classList.remove("dragging");
  $("sl-list").classList.remove("reordering");
  drag = null;
  saveOrder(before);
}

// arrow keys on a focused handle move that song up or down one place
function keyMove(e) {
  const handle = e.target.closest(".drag");
  if (!handle || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
  e.preventDefault();
  const card = handle.closest(".song-card");
  const before = cards().map((c) => c.dataset.id).join();
  if (e.key === "ArrowUp" && card.previousElementSibling) card.after(card.previousElementSibling);
  else if (e.key === "ArrowDown" && card.nextElementSibling) card.before(card.nextElementSibling);
  else return;
  saveOrder(before); // re-renders the list; render() puts focus back on this handle
}

export function initLibrary(opts) {
  api = opts;
  $("sl-search").addEventListener("input", render);
  $("sl-new").addEventListener("click", () => { api.newSong(); api.show("playalong"); });
  $("sl-list").addEventListener("click", (e) => {
    const card = e.target.closest(".song-card");
    if (!card) return;
    if (e.target.closest(".rename-form")) return;
    const act = e.target.closest("[data-act]")?.dataset.act ?? "open";
    if (act === "drag") return;
    if (act === "rename") { startRename(card); return; }
    api.open(card.dataset.id, act === "play");
  });
  $("sl-list").addEventListener("pointerdown", startDrag);
  $("sl-list").addEventListener("pointermove", moveDrag);
  $("sl-list").addEventListener("pointerup", endDrag);
  $("sl-list").addEventListener("pointercancel", endDrag);
  $("sl-list").addEventListener("lostpointercapture", endDrag);
  $("sl-list").addEventListener("keydown", keyMove);
  document.addEventListener("songs-changed", render);
  document.addEventListener("song-order-changed", render);
  document.addEventListener("view-shown", (e) => { if (e.detail === "songs") render(); });
  render();
}
