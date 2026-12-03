// Simulated guitar + microphone, for testing the game's listening without a real guitar.
export const SR = 48000;
const OPEN = [40, 45, 50, 55, 59, 64];
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

let seed = 12345;
export const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
export const setSeed = (s) => { seed = s; };

// Karplus-Strong plucked string, added into buf from sample `at`
export function pluck(buf, at, midi, amp = 0.3, decay = 0.996) {
  const f = hz(midi) * (1 + (rand() - 0.5) * 0.004); // a little out of tune
  const N = Math.max(2, Math.round(SR / f));
  const line = new Float32Array(N).map(() => (rand() * 2 - 1));
  // pick position brightness: low-pass the excitation a bit
  for (let i = 1; i < N; i++) line[i] = 0.6 * line[i] + 0.4 * line[i - 1];
  const len = Math.min(buf.length - at, SR * 4);
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const a = line[idx], b = line[(idx + 1) % N];
    const y = decay * 0.5 * (a + b);
    line[idx] = y;
    idx = (idx + 1) % N;
    buf[at + i] += amp * a;
  }
}

// strum a shape: frets low->high (-1 = muted). dead: index of a string that buzzes/doesn't ring
export function strum(buf, t, frets, { amp = 0.25, dead = -1, up = false } = {}) {
  const order = [0, 1, 2, 3, 4, 5];
  if (up) order.reverse();
  let k = 0;
  for (const s of order) {
    if (frets[s] < 0) continue;
    const at = Math.round((t + k * 0.012) * SR);
    k++;
    if (s === dead) { pluck(buf, at, OPEN[s] + frets[s], amp * 0.15, 0.9); continue; }
    pluck(buf, at, OPEN[s] + frets[s], amp * (0.8 + rand() * 0.4));
  }
}

// muting: fade the audio out after t (palm on the strings)
export function mute(buf, t, over = 0.05) {
  const a = Math.round(t * SR), n = Math.round(over * SR);
  for (let i = a; i < buf.length; i++) buf[i] *= i < a + n ? 1 - (i - a) / n : 0.02;
}

// talking-like noise: bursts of filtered noise with a moving formant
export function talk(buf, t, dur, amp = 0.05) {
  const a = Math.round(t * SR), n = Math.round(dur * SR);
  let y1 = 0, y2 = 0;
  for (let i = 0; i < n && a + i < buf.length; i++) {
    const f = 300 + 900 * (0.5 + 0.5 * Math.sin(i / SR * 9));
    const r = 0.97, w = 2 * Math.PI * f / SR;
    const x = (rand() * 2 - 1) * (0.5 + 0.5 * Math.sin(i / SR * 25));
    // add a voiced 140 Hz buzz
    const v = Math.sign(Math.sin(2 * Math.PI * 140 * i / SR)) * 0.3;
    const y = x + v + 2 * r * Math.cos(w) * y1 - r * r * y2;
    y2 = y1; y1 = y;
    buf[a + i] += amp * y * 0.05;
  }
}

// what a phone mic does: weak bass, background hiss and a bit of hum
export function micColour(buf, noise = Number(process.env.NOISE ?? 0.002)) {
  let hp = 0, px = 0;
  for (let i = 0; i < buf.length; i++) {
    hp = 0.985 * (hp + buf[i] - px); px = buf[i];
    buf[i] = hp + noise * (rand() * 2 - 1) + noise * 0.5 * Math.sin(2 * Math.PI * 50 * i / SR);
  }
}

// ---------- the analyser, like an AnalyserNode with fftSize 16384 ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
export const FFT = 16384;
const win = new Float32Array(FFT).map((_, i) => 0.42 - 0.5 * Math.cos(2 * Math.PI * i / FFT) + 0.08 * Math.cos(4 * Math.PI * i / FFT));
const re = new Float32Array(FFT), im = new Float32Array(FFT);
export function analyse(buf, end) {
  for (let i = 0; i < FFT; i++) { const j = end - FFT + i; re[i] = (j >= 0 ? buf[j] : 0) * win[i]; im[i] = 0; }
  fft(re, im);
  const db = new Float32Array(FFT / 2);
  for (let k = 0; k < FFT / 2; k++) db[k] = 20 * Math.log10(Math.hypot(re[k], im[k]) / FFT + 1e-20);
  return db;
}
