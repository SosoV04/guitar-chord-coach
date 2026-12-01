// "My songs" tab: every saved song (synced across your devices when signed in).
// Tap Play to open it in Play along with the game ready to start.
import { videoIds } from "./videostore.js";
import { readiness } from "./readiness.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let api; // { songs(), open(id, play), newSong(), show(view) }

function when(ms) {
  if (!ms) return "";
  const days = Math.floor((Date.now() - ms) / 86400000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 30 ? `${days} days ago` : new Date(ms).toLocaleDateString();
}

async function render() {
  const list = $("sl-list");
  if (!list || document.getElementById("songs").hidden) return;
  const q = $("sl-search").value.trim().toLowerCase();
  const local = await videoIds();
  const best = load("game-best", {});
  const songs = api.songs()
    .filter((s) => s.videoId || s.file || s.chords?.length)
    .filter((s) => !q || (s.title || "").toLowerCase().includes(q))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  if (!songs.length) {
    list.innerHTML = q ? `<p class="muted">No songs match “${esc(q)}”.</p>`
      : `<p class="muted">No songs yet. Tap <b>＋ Add a song</b> to choose a video, paste a YouTube link or import a tab.</p>`;
    return;
  }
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

export function initLibrary(opts) {
  api = opts;
  $("sl-search").addEventListener("input", render);
  $("sl-new").addEventListener("click", () => { api.newSong(); api.show("playalong"); });
  $("sl-list").addEventListener("click", (e) => {
    const card = e.target.closest(".song-card");
    if (!card) return;
    if (e.target.closest(".rename-form")) return;
    const act = e.target.closest("[data-act]")?.dataset.act ?? "open";
    if (act === "rename") { startRename(card); return; }
    api.open(card.dataset.id, act === "play");
  });
  document.addEventListener("songs-changed", render);
  document.addEventListener("view-shown", (e) => { if (e.detail === "songs") render(); });
  render();
}
