// Keeps uploaded videos inside the browser (IndexedDB), so a song's video is still there next time.
// Nothing is uploaded anywhere: the file stays on this phone or computer.
const DB = "chord-coach";
const STORE = "videos";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const saveVideo = (id, file) => run("readwrite", (s) => s.put(file, id));
export const loadVideo = (id) => run("readonly", (s) => s.get(id)).catch(() => undefined);
export const deleteVideo = (id) => run("readwrite", (s) => s.delete(id)).catch(() => {});
export const videoIds = () => run("readonly", (s) => s.getAllKeys()).then((k) => new Set(k)).catch(() => new Set());
