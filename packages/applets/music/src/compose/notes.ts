// The note line: the text grammar of a motif and of written-out notes.
//
//   "1:8 2 3 5:4. | r:8 b7,:8( 6, 5,) 1:2-fermata"
//
// A token is a pitch, then `:` and a length, then marks. The pitch is a scale degree `1`..`7` (`'` an octave up,
// `,` an octave down, `#` or `b` before it to raise or lower it), a pitch name with its octave (`Bb3`), or `r` for a
// rest. The length is the note value as a number (`4` a quarter, `8` an eighth, `1` a whole note), dots after it,
// and `t` for a triplet; a token with no length has the length of the token before it. Marks: `(` starts a slur
// and `)` ends one, `~` ties the note to the next, `-.` staccato, `->` accent, `--` tenuto, `-^` marcato, and
// `-sf`, `-tr`, `-fermata`, `-pizz`, `-ghost`, `-harm`, `-mute`, `-trem`. `|` is for the eye.

export type Mark = "staccato" | "accent" | "tenuto" | "marcato" | "sforzando" | "trill" | "fermata" | "pizzicato" | "ghost" | "harmonic" | "muted" | "tremolo";

/** One note of a motif, before it has a key or a time. Lengths are quarter notes. */
export interface MNote {
  dur: number;
  rest?: true;
  /** Scale steps from the tonic: 0 is degree 1, 7 is degree 1 an octave up (in a seven-note scale), −1 is degree 7 below. */
  degree?: number;
  /** Semitones added to the degree's pitch. */
  alter?: number;
  /** A MIDI number: the note is a fixed pitch, not a degree. */
  pitch?: number;
  marks?: readonly Mark[];
  slur?: "start" | "end";
  /** Tied to the next note. */
  tie?: true;
}

const MARKS: Record<string, Mark> = { ".": "staccato", ">": "accent", "-": "tenuto", "^": "marcato", sf: "sforzando", tr: "trill", fermata: "fermata", pizz: "pizzicato", ghost: "ghost", harm: "harmonic", mute: "muted", trem: "tremolo" };
const LETTER_SEMIS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const TOKEN = /^(r|[#b]*[1-7][',]*|[A-G][#b]*-?\d+)(?::(\d+)(\.*)(t)?)?((?:\(|\)|~|-(?:\.|>|-|\^|[a-z]+))*)$/;

export function parseNotes(line: string): MNote[] {
  const notes: MNote[] = [];
  let dur = 1;
  for (const token of line.trim().split(/\s+/)) {
    if (token === "" || token === "|") continue;
    const m = TOKEN.exec(token);
    if (!m) throw new Error(`compose: "${token}" is not a note (as in "5:8", "b3':4.", "Bb3:2", "r:4"; marks such as "-." or "(" go last)`);
    const [, head, value, dots, triplet, suffix] = m;
    if (value) {
      const n = Number(value);
      if (![1, 2, 4, 8, 16, 32, 64].includes(n)) throw new Error(`compose: "${token}": ${n} is not a note value (1, 2, 4, 8, 16, 32, 64)`);
      dur = (4 / n) * (2 - 2 ** -dots!.length) * (triplet ? 2 / 3 : 1);
    }
    const note: MNote = { dur };
    if (head === "r") note.rest = true;
    else if (/^[A-G]/.test(head!)) {
      const p = /^([A-G])([#b]*)(-?\d+)$/.exec(head!)!;
      note.pitch = 12 * (Number(p[3]) + 1) + LETTER_SEMIS[p[1]!]! + (p[2]!.startsWith("#") ? p[2]!.length : -p[2]!.length);
    } else {
      const p = /^([#b]*)([1-7])([',]*)$/.exec(head!)!;
      const octaves = [...p[3]!].reduce((sum, c) => sum + (c === "'" ? 1 : -1), 0);
      note.degree = Number(p[2]) - 1 + 7 * octaves;
      if (p[1]) note.alter = p[1].startsWith("#") ? p[1].length : -p[1].length;
    }
    const marks: Mark[] = [];
    for (const s of suffix!.match(/\(|\)|~|-(?:\.|>|-|\^|[a-z]+)/g) ?? []) {
      if (s === "(") note.slur = "start";
      else if (s === ")") note.slur = "end";
      else if (s === "~") note.tie = true;
      else {
        const mark = MARKS[s.slice(1)];
        if (!mark) throw new Error(`compose: "${token}": "${s}" is not a mark (${Object.keys(MARKS).map((k) => "-" + k).join(" ")})`);
        marks.push(mark);
      }
    }
    if (marks.length) note.marks = marks;
    notes.push(note);
  }
  return notes;
}

/** Quarter notes the line lasts. */
export const lengthOf = (notes: readonly MNote[]) => notes.reduce((sum, n) => sum + n.dur, 0);
