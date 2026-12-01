// Keeps songs (names, chords, notes, timings) in sync across devices through Firebase.
// You sign in with Google; each person's songs live under users/<their id>/songs.
// Videos you upload are NOT synced: they stay on the device you picked them on.
import { firebaseConfig } from "./firebase-config.js";

const V = "10.12.2";
const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

let fb = null;     // loaded Firebase functions + instances
let user = null;
let local;         // { all(), put(song), remove(id) } from the play-along view
let unsubscribe = null;
const timers = {};

export const syncEnabled = () => !!firebaseConfig;

async function loadFirebase() {
  if (fb) return fb;
  const base = `https://www.gstatic.com/firebasejs/${V}`;
  const [app, auth, store] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-auth.js`), import(`${base}/firebase-firestore.js`),
  ]);
  const a = app.initializeApp(firebaseConfig);
  fb = { ...auth, ...store, auth: auth.getAuth(a), db: store.getFirestore(a) };
  return fb;
}

const songsCol = () => fb.collection(fb.db, "users", user.uid, "songs");
const songDoc = (id) => fb.doc(fb.db, "users", user.uid, "songs", id);
const clean = (o) => JSON.parse(JSON.stringify(o)); // Firestore rejects undefined values

// ---------- writing ----------
function write(data) {
  fb.setDoc(songDoc(data.id), clean(data)).catch((e) => status(`Couldn't save to the cloud (${e.code ?? e.message}).`, true));
}

// Called whenever a song changes on this device (debounced so typing a title isn't 30 writes).
export function pushSong(song) {
  if (!user) return;
  clearTimeout(timers[song.id]);
  timers[song.id] = setTimeout(() => write(song), 1200);
}

// Remembers deletions, so a song deleted while signed out doesn't come back from the cloud.
export function deleteSong(id) {
  const tomb = { id, deleted: true, updatedAt: Date.now() };
  const tombs = load("deleted-songs", {});
  tombs[id] = tomb.updatedAt;
  save("deleted-songs", tombs);
  clearTimeout(timers[id]);
  if (user) write(tomb);
}

// ---------- merging: whichever copy was changed most recently wins ----------
function mergeRemote(r) {
  const l = local.all().find((s) => s.id === r.id);
  const lt = l?.updatedAt ?? 0;
  const tomb = load("deleted-songs", {})[r.id] ?? 0;
  if (r.deleted) {
    if (l && lt <= r.updatedAt) local.remove(r.id);
    return;
  }
  if (tomb > (r.updatedAt ?? 0)) { write({ id: r.id, deleted: true, updatedAt: tomb }); return; }
  if (!l || (r.updatedAt ?? 0) > lt) local.put(r);
  else if (lt > (r.updatedAt ?? 0)) write(l);
}

async function startSync() {
  status("Syncing…");
  const snap = await fb.getDocs(songsCol());
  const remoteIds = new Set();
  snap.forEach((d) => { remoteIds.add(d.id); mergeRemote(d.data()); });
  for (const s of local.all()) if (!remoteIds.has(s.id)) write(s); // songs only on this device
  for (const [id, t] of Object.entries(load("deleted-songs", {}))) if (!remoteIds.has(id)) write({ id, deleted: true, updatedAt: t });
  // live updates from your other device
  unsubscribe = fb.onSnapshot(songsCol(), (qs) => {
    qs.docChanges().forEach((ch) => { if (ch.type !== "removed") mergeRemote(ch.doc.data()); });
  });
  status(`Synced with ${user.email || "your account"}`);
}

// ---------- signing in ----------
function status(text, bad = false) {
  const el = $("sync-status");
  if (el) { el.textContent = text; el.classList.toggle("bad", bad); }
}

function renderButton() {
  $("sync-btn").textContent = user ? "Sign out" : "☁️ Sign in to sync";
  if (!user) status("Sign in with Google on your phone and your computer to see the same songs on both.");
}

export async function initSync(localApi) {
  local = localApi;
  if (!syncEnabled()) { $("sync-box").hidden = true; return; }
  $("sync-box").hidden = false;
  try {
    await loadFirebase();
  } catch {
    status("Couldn't reach the sync service. Your songs are still saved on this device.", true);
    return;
  }
  renderButton();
  fb.onAuthStateChanged(fb.auth, (u) => {
    unsubscribe?.();
    unsubscribe = null;
    user = u;
    renderButton();
    if (user) startSync().catch((e) => status(`Sync failed (${e.code ?? e.message}).`, true));
  });
  $("sync-btn").addEventListener("click", async () => {
    if (user) { fb.signOut(fb.auth); return; }
    const provider = new fb.GoogleAuthProvider();
    try {
      await fb.signInWithPopup(fb.auth, provider);
    } catch (e) {
      if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
        fb.signInWithRedirect(fb.auth, provider);
      } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
        status(`Sign-in didn't work (${e.code ?? e.message}).`, true);
      }
    }
  });
}
