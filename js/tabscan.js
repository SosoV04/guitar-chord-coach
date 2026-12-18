// Reading a tab out of a PDF or a picture (photo, screenshot).
// The result is plain text tab (e|---5---...) that goes into the "Paste a text tab" box,
// so it can be checked and fixed before it's used.
//
// PDFs made from text (most tab PDFs from websites, Google Docs, Word) are read exactly.
// Their fonts are usually not monospaced (a long dash is wider than a 5), so each character's
// position on the page is worked out and the line is rebuilt with one column per dash.
// Scanned PDFs and pictures go through OCR (Tesseract), which is good but not perfect.

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
export const TESSERACT = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";

const DASHES = /[-‒-―−_]/;
const isDash = (c) => DASHES.test(c);

// rough character widths in em for a typical sans-serif font; the plain hyphen is measured
const EM = { "—": 1, "―": 1, "–": 0.53, "‒": 0.53, "−": 0.58, "|": 0.28, "/": 0.4, "\\": 0.4, " ": 0.3, ".": 0.3, ":": 0.3, "(": 0.35, ")": 0.35, i: 0.25, l: 0.25 };
const emWidth = (c, hyphen) => (c === "-" ? hyphen : EM[c] ?? 0.57);

// One tab row, given each character's left edge and the width of one tab column (same units).
// Characters are placed in the column under them; the gaps become dashes.
export function rebuildRow(chars, unit) {
  const bar = chars.findIndex((ch, i) => i < 4 && ch.c === "|");
  const label = bar >= 0 ? chars.slice(0, bar).map((ch) => ch.c).join("").trim() : "";
  const body = bar >= 0 ? chars.slice(bar + 1) : chars;
  const x0 = bar >= 0 ? chars[bar].x + chars[bar].w : body[0]?.x ?? 0;
  let out = "", prev = "";
  for (const ch of body) {
    if (ch.c === " ") { prev = ""; continue; }
    // the digits of one fret number (and h, p, b, / between notes) stay together
    const joined = /\d/.test(ch.c) && /[\dhpb/\\]/.test(prev);
    const col = joined ? out.length : Math.max(out.length, Math.round((ch.x - x0) / unit));
    prev = ch.c;
    out = out.padEnd(col, "-") + (isDash(ch.c) ? "-" : ch.c);
  }
  return `${label || "?"}|${out}`;
}

// A line counts as a tab row if it starts with a string name and | or is mostly dashes.
const looksLikeRow = (text) => /^\s*[a-gA-G]?\s*\|/.test(text) || (text.match(/[-‒-―−_]/g)?.length ?? 0) >= 8;

export function loadScript(src, global) {
  if (window[global]) return Promise.resolve(window[global]);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => (window[global] ? resolve(window[global]) : reject(new Error(`${global} didn't load`)));
    s.onerror = () => reject(new Error("Couldn't download the reader. Check your internet connection."));
    document.head.appendChild(s);
  });
}

// ---------- PDF with real text ----------
// items: pdf.js text items ({ str, transform, width }). Returns the page as text.
export function textFromPdfItems(items) {
  const parts = items.filter((it) => it.str && it.str.trim()).map((it) => ({
    str: it.str, x: it.transform[4], y: it.transform[5], w: it.width,
    size: Math.hypot(it.transform[0], it.transform[1]) || 10,
  }));
  // how wide is a plain hyphen in this font? Solve it from lines that are mostly dashes.
  const guesses = [];
  for (const p of parts) {
    const n = [...p.str].filter((c) => c === "-").length;
    if (n < 6) continue;
    const others = [...p.str].reduce((sum, c) => sum + (c === "-" ? 0 : emWidth(c, 0)), 0);
    const h = (p.w / p.size - others) / n;
    if (h > 0.2 && h < 0.9) guesses.push(h);
  }
  guesses.sort((a, b) => a - b);
  const hyphen = guesses.length ? guesses[Math.floor(guesses.length / 2)] : 0.5;

  // group the pieces into lines, top of the page first
  const lines = [];
  for (const p of parts.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.find((l) => Math.abs(l.y - p.y) < p.size * 0.4);
    if (line) line.parts.push(p); else lines.push({ y: p.y, parts: [p], size: p.size });
  }
  return lines.map((line) => {
    line.parts.sort((a, b) => a.x - b.x);
    const text = line.parts.map((p, i) => {
      const prev = line.parts[i - 1];
      return prev && p.x - (prev.x + prev.w) > p.size * 0.15 ? ` ${p.str}` : p.str;
    }).join("");
    if (!looksLikeRow(text)) return text;
    // each character's left edge, scaled so each piece ends where the PDF says it does
    const chars = [];
    for (const p of line.parts) {
      const cs = [...p.str];
      const est = cs.map((c) => emWidth(c, hyphen));
      const scale = p.w / (est.reduce((a, b) => a + b, 0) || 1);
      let x = p.x;
      cs.forEach((c, i) => { const w = est[i] * scale; chars.push({ c, x, w }); x += w; });
    }
    return rebuildRow(chars, hyphen * line.size);
  }).join("\n");
}

async function openPdf(file) {
  const pdfjs = await loadScript(PDFJS, "pdfjsLib");
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
}

// ---------- OCR (pictures and scanned PDFs) ----------
let ocrWorker = null;
async function ocr(canvas, onProgress) {
  const T = await loadScript(TESSERACT, "Tesseract");
  let progress = onProgress;
  let failed;
  const failure = new Promise((_, reject) => { failed = reject; });
  const fail = () => failed(new Error("Couldn't read the picture (the text reader didn't download). Check your internet connection and try again."));
  if (!ocrWorker) {
    ocrWorker = T.createWorker("eng", 1, {
      logger: (m) => { if (m.status === "recognizing text") progress?.(m.progress); },
      errorHandler: fail,
    });
  }
  let data;
  try {
    const worker = await Promise.race([ocrWorker, failure]);
    await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
    const timeout = setTimeout(fail, 120000);
    ({ data } = await Promise.race([worker.recognize(canvas), failure]));
    clearTimeout(timeout);
  } catch (err) {
    const w = ocrWorker;
    ocrWorker = null;
    Promise.resolve(w).then((x) => x.terminate()).catch(() => {});
    throw err;
  }
  const rows = [];
  for (const line of data.lines ?? []) {
    const symbols = (line.words ?? []).flatMap((w) => w.symbols ?? []);
    const chars = symbols.map((s) => ({ c: s.text, x: s.bbox.x0, w: s.bbox.x1 - s.bbox.x0 }));
    const text = chars.map((c) => c.c).join("");
    if (!chars.length) continue;
    if (!looksLikeRow(text) && !/\d/.test(text)) { rows.push(line.text.trim()); continue; }
    // one column is about as wide as a digit (tab sites use monospaced fonts)
    const widths = chars.filter((c) => /\d/.test(c.c)).map((c) => c.w).sort((a, b) => a - b);
    const unit = widths.length ? widths[Math.floor(widths.length / 2)] * 1.1 : (line.bbox.y1 - line.bbox.y0) * 0.6;
    rows.push(looksLikeRow(text) ? rebuildRow(chars, unit) : line.text.trim());
  }
  return rows.join("\n");
}

function imageToCanvas(img) {
  // Tesseract reads best when text is 20-40px tall: blow small pictures up
  const scale = Math.max(1, Math.min(3, 1800 / (img.naturalWidth || img.width)));
  const c = document.createElement("canvas");
  c.width = Math.round((img.naturalWidth || img.width) * scale);
  c.height = Math.round((img.naturalHeight || img.height) * scale);
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return imageToCanvas(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const isScannable = (file) => /\.pdf$/i.test(file.name) || file.type === "application/pdf" || file.type.startsWith("image/");

// Returns { text, ocr } where ocr says whether it had to guess from a picture.
export async function readTabFrom(file, onStatus = () => {}) {
  if (file.type.startsWith("image/")) {
    onStatus("Reading the picture… (the first time takes a little longer)");
    return { text: await ocr(await loadImage(file), (p) => onStatus(`Reading the picture… ${Math.round(p * 100)}%`)), ocr: true };
  }
  onStatus("Opening the PDF…");
  const pdf = await openPdf(file);
  const pages = [];
  let scanned = false;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    if (items.some((it) => /\d/.test(it.str))) { pages.push(textFromPdfItems(items)); continue; }
    // no text on this page: it's a scan, so read the picture of it
    scanned = true;
    onStatus(`Page ${n} of ${pdf.numPages} is a picture, reading it…`);
    const viewport = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    pages.push(await ocr(canvas, (p) => onStatus(`Reading page ${n} of ${pdf.numPages}… ${Math.round(p * 100)}%`)));
  }
  return { text: pages.join("\n\n"), ocr: scanned };
}
