// Chord shapes. Strings are listed low to high: E A D G B e.
// frets: -1 = muted (x), 0 = open, n = fret number.
// fingers: 0 = none, 1 = index, 2 = middle, 3 = ring, 4 = pinky.
// barre (optional): { fret, from, to } where from/to are string indexes 0-5.

export const CHORDS = [
  // Beginner essentials
  { name: "Em", group: "Start here", frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0] },
  { name: "Am", group: "Start here", frets: [-1, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] },
  { name: "C", group: "Start here", frets: [-1, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] },
  { name: "G", group: "Start here", frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3] },
  { name: "D", group: "Start here", frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2] },
  { name: "E", group: "Start here", frets: [0, 2, 2, 1, 0, 0], fingers: [0, 2, 3, 1, 0, 0] },
  { name: "A", group: "Start here", frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0] },
  { name: "Dm", group: "Start here", frets: [-1, -1, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1] },

  // Seventh chords
  { name: "A7", group: "Sevenths", frets: [-1, 0, 2, 0, 2, 0], fingers: [0, 0, 2, 0, 3, 0] },
  { name: "D7", group: "Sevenths", frets: [-1, -1, 0, 2, 1, 2], fingers: [0, 0, 0, 2, 1, 3] },
  { name: "E7", group: "Sevenths", frets: [0, 2, 0, 1, 0, 0], fingers: [0, 2, 0, 1, 0, 0] },
  { name: "G7", group: "Sevenths", frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1] },
  { name: "C7", group: "Sevenths", frets: [-1, 3, 2, 3, 1, 0], fingers: [0, 3, 2, 4, 1, 0] },
  { name: "B7", group: "Sevenths", frets: [-1, 2, 1, 2, 0, 2], fingers: [0, 2, 1, 3, 0, 4] },

  // Next steps
  { name: "Fmaj7", group: "Next steps", frets: [-1, -1, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0] },
  { name: "F", group: "Next steps", frets: [-1, -1, 3, 2, 1, 1], fingers: [0, 0, 3, 2, 1, 1],
    barre: { fret: 1, from: 4, to: 5 }, tip: "Easy F: flatten your index finger across the top two strings." },
  { name: "Bm", group: "Next steps", frets: [-1, 2, 4, 4, 3, 2], fingers: [0, 1, 3, 4, 2, 1],
    barre: { fret: 2, from: 1, to: 5 }, tip: "Barre the 2nd fret with your index finger from the A string down." },
  { name: "Asus2", group: "Next steps", frets: [-1, 0, 2, 2, 0, 0], fingers: [0, 0, 1, 2, 0, 0] },
  { name: "Dsus2", group: "Next steps", frets: [-1, -1, 0, 2, 3, 0], fingers: [0, 0, 0, 1, 3, 0] },
  { name: "Cadd9", group: "Next steps", frets: [-1, 3, 2, 0, 3, 0], fingers: [0, 2, 1, 0, 3, 0] },
  { name: "C/E", group: "Next steps", frets: [0, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0], tip: "A C chord with the open low E ringing in the bass: strum all six strings." },
  { name: "F (open)", group: "Next steps", frets: [-1, 3, 3, 2, 1, 0], fingers: [0, 3, 4, 2, 1, 0], tip: "The easy open F from worship charts: no barre, the high e rings open." },
];

export const GROUPS = ["Start here", "Sevenths", "Next steps"];

const PC = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
const SPELL = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

// Movable barre shapes for any root. f = barre fret.
const SHAPES = {
  "": [
    { base: 4, make: (f) => ({ frets: [f, f + 2, f + 2, f + 1, f, f], fingers: [1, 3, 4, 2, 1, 1], barre: { fret: f, from: 0, to: 5 } }) },
    { base: 9, make: (f) => ({ frets: [-1, f, f + 2, f + 2, f + 2, f], fingers: [0, 1, 2, 3, 4, 1], barre: { fret: f, from: 1, to: 5 } }) },
  ],
  m: [
    { base: 4, make: (f) => ({ frets: [f, f + 2, f + 2, f, f, f], fingers: [1, 3, 4, 1, 1, 1], barre: { fret: f, from: 0, to: 5 } }) },
    { base: 9, make: (f) => ({ frets: [-1, f, f + 2, f + 2, f + 1, f], fingers: [0, 1, 3, 4, 2, 1], barre: { fret: f, from: 1, to: 5 } }) },
  ],
  "7": [
    { base: 4, make: (f) => ({ frets: [f, f + 2, f, f + 1, f, f], fingers: [1, 3, 1, 2, 1, 1], barre: { fret: f, from: 0, to: 5 } }) },
    { base: 9, make: (f) => ({ frets: [-1, f, f + 2, f, f + 2, f], fingers: [0, 1, 3, 1, 4, 1], barre: { fret: f, from: 1, to: 5 } }) },
  ],
};

// Splits "F#m" into root "F#" and quality "m".
function parseName(name) {
  const m = /^([A-G](?:#|b)?)(.*)$/.exec(String(name).trim());
  if (!m || PC[m[1]] === undefined) return null;
  return { pc: PC[m[1]], quality: m[2] };
}

// Same chord, spelled the way this app names it (A# -> Bb, Gb -> F#, ...).
export function canonicalName(name) {
  const p = parseName(name);
  return p ? SPELL[p.pc] + p.quality : name;
}

// Library shape if we have one, otherwise the lowest barre shape that fits.
export function findChord(name) {
  const exact = CHORDS.find((c) => c.name === name);
  if (exact) return exact;
  const p = parseName(name);
  if (!p) return undefined;
  const canon = SPELL[p.pc] + p.quality;
  const lib = CHORDS.find((c) => c.name === canon);
  if (lib) return { ...lib, name };
  const shapes = SHAPES[p.quality];
  if (!shapes) return undefined;
  const options = shapes.map((sh) => ({ sh, f: (p.pc - sh.base + 12) % 12 || 12 }));
  options.sort((a, b) => a.f - b.f);
  const { sh, f } = options[0];
  return { name, group: "Barre", ...sh.make(f), tip: `Barre chord: index finger across fret ${f}.` };
}
