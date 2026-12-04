// Keeps songs (names, chords, notes, timings) in sync across devices through Supabase.
// You sign in with a link sent to your email; each person's songs are rows in the "songs" table,
// protected by row-level security. Videos you upload are NOT synced: they stay on their device.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./sync-config.js";
import { ORDER_ID, getOrder, replaceOrder } from "./order.js";

const SDK = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm";
const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

let sb = null;     // Supabase client
let user = null;
let local;         // { all(), put(song), remove(id) } from the play-along view
let channel = null;
const timers = {};

export const syncEnabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);
export const signedIn = () => !!user;

// ---------- videos (Supabase Storage, private bucket "videos", one folder per person) ----------
export const VIDEO_LIMIT = 50 * 1024 * 1024; // the free plan's largest upload
const videoPath = (songId) => `${user.id}/${songId}`;

// returns "ok", "too-big", "signed-out" or an error message
export async function uploadVideo(songId, blob) {
  if (!user) return "signed-out";
  if (blob.size > VIDEO_LIMIT) return "too-big";
  const { error } = await sb.storage.from("videos").upload(videoPath(songId), blob, {
    upsert: true, contentType: blob.type || "video/mp4",
  });
  return error ? error.message : "ok";
}

export async function downloadVideo(songId) {
  if (!user) return null;
  const { data, error } = await sb.storage.from("videos").download(videoPath(songId));
  return error ? null : data;
}

export function removeVideo(songId) {
  if (user) sb.storage.from("videos").remove([videoPath(songId)]);
}

// ---------- writing ----------
async function write(data) {
  if (!user) return;
  const { error } = await sb.from("songs").upsert({
    user_id: user.id, id: data.id, data: JSON.parse(JSON.stringify(data)),
    updated_at: data.updatedAt ?? Date.now(), deleted: !!data.deleted,
  });
  if (error) status(`Couldn't save to the cloud (${error.message}).`, true);
}

// Called whenever a song changes on this device (debounced so typing a title isn't 30 writes).
export function pushSong(song) {
  if (!user) return;
  clearTimeout(timers[song.id]);
  timers[song.id] = setTimeout(() => write(song), 1200);
}

// The My songs order is one extra row, so dragging a song is a single small write.
export function pushOrder(order) {
  if (!user) return;
  clearTimeout(timers[ORDER_ID]);
  timers[ORDER_ID] = setTimeout(() => write({ id: ORDER_ID, ...order }), 800);
}

// Remembers deletions, so a song deleted while signed out doesn't come back from the cloud.
export function deleteSong(id) {
  const tomb = { id, deleted: true, updatedAt: Date.now() };
  const tombs = load("deleted-songs", {});
  tombs[id] = tomb.updatedAt;
  save("deleted-songs", tombs);
  clearTimeout(timers[id]);
  write(tomb);
}

// ---------- merging: whichever copy was changed most recently wins ----------
function mergeOrder(r) {
  const l = getOrder();
  if ((r.updatedAt ?? 0) > l.updatedAt) replaceOrder(Array.isArray(r.ids) ? r.ids : [], r.updatedAt);
  else if (l.updatedAt > (r.updatedAt ?? 0)) write({ id: ORDER_ID, ...l });
}

function mergeRemote(r) {
  if (!r?.id) return;
  if (r.id === ORDER_ID) { mergeOrder(r); return; }
  const l = local.all().find((s) => s.id === r.id);
  const lt = l?.updatedAt ?? 0;
  const rt = r.updatedAt ?? 0;
  const tomb = load("deleted-songs", {})[r.id] ?? 0;
  if (r.deleted) {
    if (l && lt <= rt) local.remove(r.id);
    return;
  }
  if (tomb > rt) { write({ id: r.id, deleted: true, updatedAt: tomb }); return; }
  if (!l || rt > lt) local.put(r);
  else if (lt > rt) write(l);
}

async function startSync() {
  status("Syncing…");
  const { data: rows, error } = await sb.from("songs").select("id, data");
  if (error) throw error;
  const remoteIds = new Set();
  for (const row of rows) { remoteIds.add(row.id); mergeRemote(row.data); }
  for (const s of local.all()) if (!remoteIds.has(s.id)) write(s); // songs only on this device
  if (!remoteIds.has(ORDER_ID) && getOrder().updatedAt) write({ id: ORDER_ID, ...getOrder() });
  for (const [id, t] of Object.entries(load("deleted-songs", {}))) if (!remoteIds.has(id)) write({ id, deleted: true, updatedAt: t });
  // live updates from your other device
  channel = sb.channel("songs-sync")
    .on("postgres_changes", { event: "*", schema: "public", table: "songs", filter: `user_id=eq.${user.id}` },
      (p) => { if (p.new?.data) mergeRemote(p.new.data); })
    .subscribe(async (state) => {
      // catch anything that changed between the first download and the live feed starting
      if (state !== "SUBSCRIBED") return;
      const { data } = await sb.from("songs").select("id, data");
      data?.forEach((row) => mergeRemote(row.data));
    });
  status(`Synced as ${user.email}`);
  local.signedIn?.();
}

// ---------- signing in ----------
function status(text, bad = false) {
  const el = $("sync-status");
  if (el) { el.textContent = text; el.classList.toggle("bad", bad); }
}

function render() {
  $("sync-form").hidden = !!user;
  $("sync-out").hidden = !user;
  if (!user) status("Sign in on your phone and your computer with the same email to see the same songs on both.");
}

function onUser(u) {
  if ((u?.id ?? null) === (user?.id ?? null)) return;
  if (channel) { sb.removeChannel(channel); channel = null; }
  user = u;
  render();
  if (user) startSync().catch((e) => status(`Sync failed (${e.message}).`, true));
}

export async function initSync(localApi) {
  local = localApi;
  if (!syncEnabled()) { $("sync-box").hidden = true; return; }
  $("sync-box").hidden = false;
  try {
    const { createClient } = await import(SDK);
    sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  } catch {
    status("Couldn't reach the sync service. Your songs are still saved on this device.", true);
    return;
  }
  render();
  sb.auth.onAuthStateChange((_event, session) => onUser(session?.user ?? null));
  const { data } = await sb.auth.getSession();
  onUser(data.session?.user ?? null);

  $("sync-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("sync-email").value.trim();
    status("Sending…");
    const { error } = await sb.auth.signInWithOtp({
      email, options: { emailRedirectTo: location.origin + location.pathname },
    });
    status(error ? `Couldn't send the link (${error.message}).` : `Check your email (${email}) and tap the link. It opens the app signed in.`, !!error);
  });
  $("sync-out").addEventListener("click", () => sb.auth.signOut());
}
