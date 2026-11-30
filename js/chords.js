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
];

export const GROUPS = ["Start here", "Sevenths", "Next steps"];

export function findChord(name) {
  return CHORDS.find((c) => c.name === name);
}
