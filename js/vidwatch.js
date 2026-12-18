// "🎥 Read the riff from the video": the browser side of vidscan.js.
//
// 1. You pause on a frame and drag a box around the tab drawn on screen (if there is one).
// 2. You tap the neck four times (thickest and thinnest string at the nut, then at a fret), so
//    picture positions can be turned into strings and frets.
// 3. The whole video is then read in the background:
//    - the sound gives each picked note and its exact moment (vidscan.hearNotes)
//    - at each note, a hand tracker (MediaPipe Hand Landmarker, a small neural network that runs
//      in the browser) finds the fretting hand's fingertips, which decide where on the neck the
//      note is played (vidscan.placeNotes)
//    - every half second the tab box is checked, and each new screen of tab is read with OCR
// 4. The on-screen tab (the answer key) and what the fingers and sound found are compared, and
//    the tab goes into the paste box to check before using it. Once used, it's lined up with the
//    video note by note (align.js), so it plays at the speed of the song.
//
// Everything runs on the device; the video isn't sent anywhere. Only the readers (the hand
// tracker and the OCR) are downloaded the first time.
import { neckMapper, fretX, homography, applyH, fingersOnNeck, hearNotes, placeNotes, toTabText,
  findStaffs, cleanStaff, staffColumns, mergeScreens, columnsToText, compareNotes } from "./vidscan.js";
import { decodeMono } from "./detect.js";
import { loadScript, TESSERACT } from "./tabscan.js";

const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0";
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const $ = (id) => document.getElementById(id);
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const parseTime = (s) => {
  const m = String(s).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  return m ? Number(m[1] || 0) * 60 + Number(m[2]) : NaN;
};

let ctx = null;   // what Play along gives us (see initVidWatch)
let step = null;  // "pause" | "box" | "neck" | "range" | "run" | "done"
let box = null;   // { x, y, w, h } in video pixels, or null for "no tab on screen"
let taps = [];    // up to 4 points in video pixels
let cancelled = false;

// ---------- the overlay on the video: drawing the box and the taps ----------
function layout() {
  const v = ctx.video(), wrap = $("pa-wrap");
  const W = wrap.clientWidth, H = wrap.clientHeight, vw = v.videoWidth || 1, vh = v.videoHeight || 1;
  const k = Math.min(W / vw, H / vh);
  return { W, H, k, ox: (W - vw * k) / 2, oy: (H - vh * k) / 2, vw, vh };
}
const toVideo = (e) => {
  const r = $("vr-overlay").getBoundingClientRect(), L = layout();
  return [(e.clientX - r.left - L.ox) / L.k, (e.clientY - r.top - L.oy) / L.k];
};

function draw() {
  const c = $("vr-overlay"), L = layout();
  const dpr = window.devicePixelRatio || 1;
  c.width = L.W * dpr; c.height = L.H * dpr;
  const g = c.getContext("2d");
  g.setTransform(dpr * L.k, 0, 0, dpr * L.k, dpr * L.ox, dpr * L.oy);
  const px = 1 / L.k; // one screen pixel, in video pixels
  if (step === "box" && box) {
    g.fillStyle = "rgba(0,0,0,0.45)";
    g.fillRect(0, 0, L.vw, box.y); g.fillRect(0, box.y + box.h, L.vw, L.vh - box.y - box.h);
    g.strokeStyle = "#ffd23f"; g.lineWidth = 3 * px;
    g.strokeRect(box.x, box.y, box.w, box.h);
  }
  if (step === "neck") {
    const names = ["1", "2", "3", "4"];
    // once all four taps are in, draw the strings and frets they give, to check by eye
    const neck = taps.length === 4 ? neckGrid() : null;
    if (neck) {
      g.strokeStyle = "rgba(255,210,63,0.85)"; g.lineWidth = 1.5 * px;
      for (let s = 0; s < 6; s++) { g.beginPath(); for (let f = 0; f <= 15; f += 0.5) { const [x, y] = neck(s, f); f ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
      g.strokeStyle = "rgba(77,208,225,0.9)";
      for (let f = 0; f <= 15; f++) {
        const [x0, y0] = neck(-0.3, f), [x1, y1] = neck(5.3, f);
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        if (f % 2 || f === 12) { g.fillStyle = "#4dd0e1"; g.font = `${14 * px}px sans-serif`; g.fillText(String(f), x1 - 6 * px, y1 - 6 * px); }
      }
    }
    taps.forEach(([x, y], i) => {
      g.fillStyle = "#ff4d6d"; g.beginPath(); g.arc(x, y, 7 * px, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fff"; g.font = `bold ${12 * px}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(names[i], x, y);
    });
  }
}

const fretsChosen = () => ({ fretA: Number($("vr-fretA").value), fretB: Number($("vr-fretB").value) });
function tapsObject() {
  const [lowA, highA, lowB, highB] = taps;
  return { lowA, highA, lowB, highB, ...fretsChosen() };
}
// (string, fret) -> picture point, from the taps
function neckGrid() {
  const { fretA, fretB } = fretsChosen();
  const a = fretX(fretA), b = fretX(fretB);
  const H = homography([[a, 0], [a, 5], [b, 0], [b, 5]], taps);
  return H ? (s, f) => applyH(H, [fretX(f), s]) : null;
}

function overlayOn(on) {
  $("vr-overlay").hidden = !on;
  if (on) draw();
}

// ---------- the steps ----------
const TAP_HINTS = () => {
  const { fretA, fretB } = fretsChosen();
  const at = (f) => (f === 0 ? "at the nut (where the strings leave the headstock)" : `on fret wire ${f}`);
  return [
    `Tap 1: the <b>thickest</b> string ${at(fretA)}.`,
    `Tap 2: the <b>thinnest</b> string ${at(fretA)}.`,
    `Tap 3: the <b>thickest</b> string ${at(fretB)} (the wire, not the dot).`,
    `Tap 4: the <b>thinnest</b> string ${at(fretB)}.`,
  ];
};

function buttons(list) {
  $("vr-buttons").innerHTML = list.map(([id, label, primary]) => `<button class="${primary ? "primary" : "secondary"}" data-vr="${id}">${label}</button>`).join("");
}

function show(next) {
  step = next;
  $("vr").hidden = false;
  $("vr-fret-row").hidden = next !== "neck";
  $("vr-range-row").hidden = next !== "range";
  $("vr-progress").hidden = next !== "run";
  if (next !== "done") $("vr-result").innerHTML = "";
  const v = ctx.video();
  if (next === "pause") {
    $("vr-step").innerHTML = "Play the video and <b>pause it on a moment where the tab is on screen and the hand on the neck is easy to see</b>. Then press Next.";
    buttons([["next-box", "Next", true], ["cancel", "Cancel"]]);
    overlayOn(false);
  } else if (next === "box") {
    v.pause();
    if (!box) box = { x: 0, y: Math.round(v.videoHeight * 0.7), w: v.videoWidth, h: Math.round(v.videoHeight * 0.3) };
    $("vr-step").innerHTML = "<b>Drag a box around the tab</b> (the six lines with the numbers on them). I've guessed the bottom of the video. If this video has no tab on screen, press “No tab on screen”.";
    buttons([["next-neck", "Use this box", true], ["no-box", "No tab on screen"], ["back-pause", "Back"], ["cancel", "Cancel"]]);
    overlayOn(true);
  } else if (next === "neck") {
    v.pause();
    $("vr-step").innerHTML = neckHint();
    buttons(neckButtons());
    overlayOn(true);
  } else if (next === "range") {
    const d = v.duration || 0;
    if (!$("vr-from").value) $("vr-from").value = fmt(0);
    if (!$("vr-to").value) $("vr-to").value = fmt(Math.ceil(d));
    $("vr-step").innerHTML = "Which part of the video is the riff? Reading only that part is quicker and skips the talking. (Pause on the start and press “Now”, then the same for the end.)";
    buttons([["go", "🎥 Read the riff", true], ["back-neck", "Back"], ["cancel", "Cancel"]]);
    overlayOn(false);
  }
}

function neckHint() {
  const hints = TAP_HINTS();
  if (taps.length < 4) {
    return `Now show me the neck, so I can tell which fret each finger is on. ${hints[taps.length]}<br><span class="muted">Pick a fret you can see clearly for taps 3 and 4 (12 has the double dot; 5 or 7 work too). If the nut is out of the picture, set where taps 1 and 2 go. This assumes the camera doesn't move.</span>`;
  }
  return "Check the yellow strings and blue fret lines sit on the real ones (roughly is fine). If they're off, press Undo and tap again.";
}
function neckButtons() {
  const list = [];
  if (taps.length === 4) list.push(["next-range", "Next", true]);
  if (taps.length) list.push(["undo", "Undo"]);
  list.push(["skip-neck", "Skip the fingers (sound only)"], ["back-box", "Back"], ["cancel", "Cancel"]);
  return list;
}

function close() {
  cancelled = true;
  step = null;
  $("vr").hidden = true;
  overlayOn(false);
}

// ---------- reading the video ----------
let handsP = null;
function handTracker() {
  handsP ??= (async () => {
    const vision = await import(`${MP}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const make = (delegate) => vision.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate }, runningMode: "IMAGE", numHands: 2,
      minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3,
    });
    try { return await make("GPU"); } catch { return make("CPU"); }
  })();
  handsP.catch(() => { handsP = null; });
  return handsP;
}

let ocrP = null;
function digitReader() {
  ocrP ??= (async () => {
    const T = await loadScript(TESSERACT, "Tesseract");
    const w = await T.createWorker("eng", 1);
    // block mode (6): sparse mode (11) finds nothing on these clean pictures
    await w.setParameters({ tessedit_char_whitelist: "0123456789", tessedit_pageseg_mode: "6" });
    return w;
  })();
  ocrP.catch(() => { ocrP = null; });
  return ocrP;
}

function seek(v, t) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); v.removeEventListener("seeked", done); resolve(); };
    const timer = setTimeout(done, 3000);
    v.addEventListener("seeked", done);
    v.currentTime = Math.min(Math.max(0, t), (v.duration || t) - 0.01);
  });
}

// A small thumbnail of just the numbers in the tab box (string lines, bar lines and a moving
// cursor line taken out), to notice when the screen of tab changes. null when there's no tab.
function signature(g, w, h) {
  const staffs = findStaffs(g, w, h);
  if (!staffs.length) return null;
  const cleaned = staffs.map((st) => cleanStaff(g, w, h, st));
  const SW = 192, SH = 48, out = new Uint8Array(SW * SH);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (cleaned.every((c) => c[i] === 0)) out[Math.floor((y * SH) / h) * SW + Math.floor((x * SW) / w)] = 1;
  }
  return out;
}
// how different two thumbnails are, compared with how much there is on them (0 = same)
const sigDiff = (a, b) => {
  if (!a || !b) return a === b ? 0 : 1;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] !== b[i]; na += a[i]; nb += b[i]; }
  return d / Math.max(1, na, nb);
};

function grayOf(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  return g;
}

// One screen of tab -> its columns (all its rows of tab, top to bottom, joined).
async function readScreen(cropCanvas) {
  const w = cropCanvas.width, h = cropCanvas.height;
  const g = grayOf(cropCanvas);
  const staffs = findStaffs(g, w, h);
  if (!staffs.length) return [];
  const ocr = await digitReader();
  const cols = [];
  for (const st of staffs) {
    const clean = cleanStaff(g, w, h, st);
    // just this row of tab, blown up so the numbers are ~30 px tall for the OCR
    const y0 = Math.max(0, Math.floor(st.ys[0] - st.gap)), y1 = Math.min(h, Math.ceil(st.ys[5] + st.gap));
    const k = Math.max(2, Math.min(4, 48 / st.gap));
    const c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round((y1 - y0) * k);
    const small = new ImageData(w, y1 - y0);
    for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) {
      const v = clean[y * w + x], i = ((y - y0) * w + x) * 4;
      small.data[i] = small.data[i + 1] = small.data[i + 2] = v; small.data[i + 3] = 255;
    }
    const tmp = document.createElement("canvas");
    tmp.width = w; tmp.height = y1 - y0;
    tmp.getContext("2d").putImageData(small, 0, 0);
    const cg = c.getContext("2d");
    cg.imageSmoothingEnabled = true;
    cg.drawImage(tmp, 0, 0, c.width, c.height);
    const { data } = await ocr.recognize(c);
    const symbols = [];
    for (const s of data.symbols ?? (data.words ?? []).flatMap((wd) => wd.symbols ?? [])) {
      if (!/^\d$/.test(s.text) || s.confidence < 40) continue;
      symbols.push({ text: s.text, x0: s.bbox.x0 / k, x1: s.bbox.x1 / k, y0: s.bbox.y0 / k + y0, y1: s.bbox.y1 / k + y0 });
    }
    cols.push(...staffColumns(symbols, st));
  }
  return cols;
}

async function run() {
  const from = parseTime($("vr-from").value), to = parseTime($("vr-to").value);
  if (!(from >= 0) || !(to > from)) { $("vr-step").textContent = "The start and end times don't look right (use minutes:seconds, like 1:05)."; return; }
  step = "run";
  cancelled = false;
  $("vr-range-row").hidden = true;
  $("vr-progress").hidden = false;
  buttons([["cancel", "Stop"]]);
  const bar = $("vr-progress").firstElementChild;
  const say = (text, p = null) => { $("vr-step").textContent = text; if (p !== null) bar.style.width = `${Math.round(p * 100)}%`; };
  const forSong = ctx.song();
  const toNeck = taps.length === 4 ? neckMapper(tapsObject()) : null;
  const tabBox = box;
  let url = null;
  try {
    const blob = await ctx.videoBlob();
    if (!blob) throw new Error("the video isn't on this device; choose it again first");
    say("Listening for every note…", 0.02);
    const { mono, sr } = await decodeMono(blob);
    if (cancelled) return;
    const heard = hearNotes(mono, sr, { from, to });
    say(`Heard ${heard.length} notes. Getting the readers ready (the first time takes a little while)…`, 0.1);
    const hands = toNeck ? await handTracker().catch(() => null) : null;
    if (toNeck && !hands) say("The hand tracker didn't download, so I'll place notes from the sound only.");
    if (cancelled) return;

    // the moments to look at: each note (for the fingers), and every half second (for the tab)
    const times = [];
    if (hands) for (const n of heard) times.push({ t: n.t + 0.05, kind: "hand", at: n.t });
    if (tabBox) for (let t = from; t <= to; t += 0.5) times.push({ t, kind: "tab" });
    times.sort((a, b) => a.t - b.t);

    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    url = URL.createObjectURL(blob);
    v.src = url;
    await new Promise((resolve, reject) => { v.onloadeddata = resolve; v.onerror = () => reject(new Error("this browser can't open the video's pictures")); });
    const frame = document.createElement("canvas");
    const fw = Math.min(v.videoWidth, 960), fh = Math.round(v.videoHeight * fw / v.videoWidth);
    frame.width = fw; frame.height = fh;
    const fg = frame.getContext("2d", { willReadFrequently: true });
    const crop = document.createElement("canvas");
    if (tabBox) { crop.width = Math.round(tabBox.w); crop.height = Math.round(tabBox.h); }
    const cg = crop.getContext("2d", { willReadFrequently: true });

    const tips = new Map(); // note time -> fingertips
    const screens = [];
    let lastRead = null, lastSig = null, pending = false, handSeen = 0;
    for (let i = 0; i < times.length; i++) {
      if (cancelled) return;
      const { t, kind, at } = times[i];
      await seek(v, t);
      if (kind === "hand") {
        fg.drawImage(v, 0, 0, fw, fh);
        const r = hands.detect(frame);
        const found = (r.landmarks ?? []).map((lm) => lm.map((p) => [p.x * v.videoWidth, p.y * v.videoHeight]));
        const ft = fingersOnNeck(found, toNeck);
        if (ft.length) handSeen++;
        tips.set(at, ft);
      } else {
        cg.drawImage(v, tabBox.x, tabBox.y, tabBox.w, tabBox.h, 0, 0, crop.width, crop.height);
        const sig = signature(grayOf(crop), crop.width, crop.height);
        // read a screen when it has changed since the last one read, once it has stopped moving
        if (sig && sigDiff(sig, lastRead) > 0.3) pending = true;
        if (pending && sig && sigDiff(sig, lastSig) < 0.15) {
          pending = false;
          lastRead = sig;
          const cols = await readScreen(crop);
          if (cols.length) screens.push(cols);
        }
        lastSig = sig;
      }
      if (i % 4 === 0) say(`Watching the video… ${fmt(t)} of ${fmt(to)}${screens.length ? ` · ${screens.length} screens of tab read` : ""}`, 0.1 + 0.85 * (i / times.length));
    }

    // put it together
    const placed = placeNotes(heard, (t) => tips.get(t) ?? null);
    const fingerText = toTabText(placed);
    const screenCols = mergeScreens(screens);
    const screenNotes = screenCols.flatMap((c) => c.notes);
    const screenText = screenNotes.length >= 4 ? columnsToText(screenCols) : "";
    const cmp = screenText && placed.length ? compareNotes(placed, screenNotes) : null;
    bar.style.width = "100%";
    if (ctx.song() !== forSong) return;
    showResult({ placed, fingerText, screenText, screenNotes, cmp, handSeen, usedHands: !!hands, heard });
  } catch (err) {
    say(`Couldn't read the video (${err.message}).`);
    buttons([["back-range", "Try again"], ["cancel", "Close"]]);
  } finally {
    if (url) URL.revokeObjectURL(url);
    $("vr-progress").hidden = true;
    bar.style.width = "0";
  }
}

let result = null;
function showResult(r) {
  result = r;
  step = "done";
  const lines = [];
  const pct = (a, b) => `${Math.round((100 * a) / Math.max(1, b))}%`;
  const fingers = r.usedHands && r.handSeen > 0;
  if (r.placed.length) {
    lines.push(`<b>From the sound${fingers ? " and the fingers" : ""}:</b> ${r.placed.length} notes.` +
      (r.usedHands ? ` The fretting hand was found for ${r.handSeen} of ${r.heard.length} of them${r.handSeen < r.heard.length * 0.5 ? " (if that's low, check the neck taps, or the hand may be hidden)" : ""}.` : ""));
  } else lines.push("I couldn't hear any clear notes in that part of the video.");
  if (r.screenText) {
    lines.push(`<b>From the tab on screen:</b> ${r.screenNotes.length} notes.`);
    if (r.cmp) {
      lines.push(`<b>Check:</b> the sound matches the on-screen tab on ${r.cmp.pitch} of ${r.cmp.total} notes (${pct(r.cmp.pitch, r.cmp.total)})` +
        (fingers ? `, and the fingers put ${r.cmp.place} of them on the same string and fret (${pct(r.cmp.place, r.cmp.total)}).` : ".") +
        (r.cmp.pitch / r.cmp.total < 0.6 ? " That's low: the OCR may have misread the tab, or the chosen part of the video has more (or less) than the tab shows." : ""));
    }
  } else if (box) lines.push("I couldn't read a tab in the box (no six string lines found, or no numbers on them).");
  const best = r.screenText ? "screen" : "fingers";
  lines.push(r.screenText || r.fingerText
    ? `Press <b>${best === "screen" ? "Use the on-screen tab" : "Use what the fingers played"}</b> and it goes on the lit-up neck, lined up with the video note by note, so it plays at the song's speed (slow the video down with Speed). It's also in the “Paste a text tab” box if you'd like to fix a number first and press Use this tab.`
    : "");
  $("vr-result").innerHTML = lines.filter(Boolean).map((l) => `<p>${l}</p>`).join("");
  $("vr-step").textContent = "Done.";
  const list = [];
  if (r.screenText) list.push(["use-screen", "Use the on-screen tab", best === "screen"]);
  if (r.fingerText) list.push(["use-fingers", "Use what the fingers played", best !== "screen"]);
  list.push(["back-range", "Read again"], ["cancel", "Close"]);
  buttons(list);
  if (r.screenText || r.fingerText) ctx.putTabText(best === "screen" ? r.screenText : r.fingerText);
}

// ---------- wiring ----------
// opts: { song(), video(), isFile(), videoBlob(), putTabText(text), useTab(), status(text) }
export function initVidWatch(opts) {
  ctx = opts;
  $("pa-vidread").addEventListener("click", () => {
    if (!ctx.isFile()) {
      ctx.status("To read the fingers and the tab on screen I need the video itself, not a YouTube link (YouTube doesn't let apps look at its pictures). On a computer, screen-record the video with its sound (Windows: Win+Alt+R; Mac: Shift+Cmd+5), or save it, then use 📁 Choose a video and press this again.");
      return;
    }
    if (!ctx.video().videoWidth) { ctx.status("Wait for the video to load, then try again."); return; }
    cancelled = false;
    taps = [];
    $("vr-from").value = ""; $("vr-to").value = "";
    show("pause");
    $("vr").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  $("vr").addEventListener("click", (e) => {
    const a = e.target.dataset.vr;
    if (!a) return;
    const v = ctx.video();
    if (a === "cancel") close();
    else if (a === "next-box" || a === "back-box") show("box");
    else if (a === "back-pause") show("pause");
    else if (a === "no-box") { box = null; show("neck"); }
    else if (a === "next-neck") show("neck");
    else if (a === "back-neck") show("neck");
    else if (a === "skip-neck") { taps = []; if (!box) { $("vr-step").innerHTML = "With no tab on screen and no neck taps, I'd only have the sound to go on. Tap the neck, or go back and mark the tab."; return; } show("range"); }
    else if (a === "undo") { taps.pop(); show("neck"); }
    else if (a === "next-range" || a === "back-range") show("range");
    else if (a === "from-now") $("vr-from").value = fmt(v.currentTime);
    else if (a === "to-now") $("vr-to").value = fmt(Math.ceil(v.currentTime));
    else if (a === "go") run();
    else if (a === "use-screen" || a === "use-fingers") {
      ctx.putTabText(a === "use-screen" ? result.screenText : result.fingerText);
      ctx.useTab();
      close();
    }
  });
  ["vr-fretA", "vr-fretB"].forEach((id) => $(id).addEventListener("change", () => { if (step === "neck") { $("vr-step").innerHTML = neckHint(); draw(); } }));

  // drawing the box, tapping the neck
  const ov = $("vr-overlay");
  let dragFrom = null;
  ov.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const p = toVideo(e);
    if (step === "box") { dragFrom = p; ov.setPointerCapture(e.pointerId); }
    else if (step === "neck" && taps.length < 4) { taps.push(p); show("neck"); }
  });
  ov.addEventListener("pointermove", (e) => {
    if (step !== "box" || !dragFrom) return;
    const [x, y] = toVideo(e), L = layout();
    const x0 = Math.max(0, Math.min(x, dragFrom[0])), y0 = Math.max(0, Math.min(y, dragFrom[1]));
    const x1 = Math.min(L.vw, Math.max(x, dragFrom[0])), y1 = Math.min(L.vh, Math.max(y, dragFrom[1]));
    if (x1 - x0 > 10 && y1 - y0 > 10) { box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; draw(); }
  });
  ov.addEventListener("pointerup", () => { dragFrom = null; });
  window.addEventListener("resize", () => { if (!$("vr-overlay").hidden) draw(); });
}

// When the song changes, put the reader away.
export function resetVidWatch() { if (step) close(); box = null; taps = []; }
