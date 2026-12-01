// Plays a chord as a quick strum using a simple plucked-string synth.
// Open strings, low to high: E2 A2 D3 G3 B3 E4 (MIDI numbers).
const OPEN_MIDI = [40, 45, 50, 55, 59, 64];
let ctx;

function pluck(freq, when, duration = 2.2) {
  const sr = ctx.sampleRate;
  const period = Math.round(sr / freq);
  const length = Math.round(sr * duration);
  const buffer = ctx.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);
  // Karplus-Strong: noise burst through a delay line with averaging.
  const ring = new Float32Array(period);
  for (let i = 0; i < period; i++) ring[i] = Math.random() * 2 - 1;
  let idx = 0;
  for (let i = 0; i < length; i++) {
    const next = (idx + 1) % period;
    const v = 0.996 * 0.5 * (ring[idx] + ring[next]);
    data[i] = ring[idx];
    ring[idx] = v;
    idx = next;
  }
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = 0.22;
  src.connect(gain).connect(ctx.destination);
  src.start(when);
}

export function strum(chord) {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  const now = ctx.currentTime + 0.02;
  let n = 0;
  chord.frets.forEach((fret, s) => {
    if (fret < 0) return;
    const midi = OPEN_MIDI[s] + fret;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    pluck(freq, now + n * 0.035);
    n++;
  });
}

// Plays one note (MIDI number), e.g. when you tap a fret on the neck.
export function playNote(midi) {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  pluck(440 * Math.pow(2, (midi - 69) / 12), ctx.currentTime + 0.02, 1.6);
}
