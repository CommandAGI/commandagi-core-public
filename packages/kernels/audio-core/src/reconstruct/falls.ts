// How a note lives after its start. A struck or plucked note falls all its life; a bowed, blown or held one keeps
// its level, or swells. One stem's part can hold both (a piano's chords over held strings), and no one instrument
// plays both: a part is split by how its notes fall (index.ts `groupNotes`), so each half gets an instrument of
// its own. A held note also has a shape that is the player's (a swell, a fade), and a stroke its own colour: both
// are read here and written on the notes a preset plays (build.ts), so that no two notes are the same.
import type { Curve } from "../performance";
import { median } from "../analysis/common";
import { voiceOf } from "./fit";
import type { Heard } from "./hear";
import type { HeardNote } from "./notes";

type Spectra = Pick<Heard, "mix" | "lowMix" | "dt">;

/** dB per second of a note's level (its harmonics together) after its top in the first fifth of a second, by a
 *  line through the first seven tenths of what follows (1.2 s at most): the end of a note is its let-go, not its
 *  fall. None for a note that gives under 0.2 s of that: its fall is the window's. */
export function fallOf(heard: Spectra, note: HeardNote): number | null {
  const v = voiceOf(heard, note);
  const dt = (note.within ?? heard).dt;
  let peak = 0;
  for (let j = 1; j < Math.min(v.total.length, Math.round(0.2 / dt) + 1); j++) if (v.total[j]! > v.total[peak]!) peak = j;
  const last = Math.min(peak + Math.round(1.2 / dt), peak + Math.floor(0.7 * (v.total.length - peak)));
  const points: [number, number][] = [];
  for (let j = peak; j < last; j++) if (v.total[j]! > 0 && v.total[peak]! > 0) points.push([(j - peak) * dt, 20 * Math.log10(v.total[j]! / v.total[peak]!)]);
  if (points.length < Math.round(0.2 / dt)) return null;
  const mx = points.reduce((s, p) => s + p[0], 0) / points.length, my = points.reduce((s, p) => s + p[1], 0) / points.length;
  const spread = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  return spread > 0 ? points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / spread : null;
}

/** A note falls as a struck one from this many dB a second, and is held above the other. Between the two it is
 *  either (a struck note in a long room, a bowed note let go). */
export const STRUCK_UNDER = -12;
export const HELD_OVER = -6;

/** Whether a part's notes fall as struck ones do: of its notes that say how they live (eight at least, and two in
 *  five of the part), three in four fall by `STRUCK_UNDER` or faster. Such a part is not played by an instrument
 *  that holds its notes (refine.ts `screenGroup`): a bow, a breath or a voice does not die away as a string does. The
 *  other way is not held: a bass guitar's note falls slowly enough to read as held, and a bass guitar plays it. */
export function fallsAsStruck(heard: Spectra, notes: readonly HeardNote[]): boolean {
  const falls = notes.map((n) => fallOf(heard, n)).filter((f): f is number => f !== null);
  return falls.length >= Math.max(8, 0.4 * notes.length) && falls.filter((f) => f <= STRUCK_UNDER).length >= 0.75 * falls.length;
}

/** A part's notes as the ones that fall and the ones that are held, when it has both: two in five of its notes
 *  say which, and a quarter of those (eight at least) are on each side. A note that does not say (short, or between
 *  the two) goes with the nearest note in time and pitch that does (a semitone counts as a tenth of a second). Null:
 *  the part is one kind, or too few of its notes say. The split is by each note's own life, not by a recognised
 *  instrument: a note that falls is then played by an instrument that falls. */
export function splitByFall(heard: Spectra, notes: readonly HeardNote[]): { struck: HeardNote[]; held: HeardNote[] } | null {
  const falls = notes.map((n) => fallOf(heard, n));
  const said = notes.map((_, i) => (falls[i] === null ? null : falls[i]! <= STRUCK_UNDER ? "struck" : falls[i]! >= HELD_OVER ? "held" : null));
  const count = (kind: string) => said.filter((s) => s === kind).length;
  const least = Math.max(8, 0.25 * (count("struck") + count("held")));
  if (falls.filter((f) => f !== null).length < 0.4 * notes.length || count("struck") < least || count("held") < least) return null;
  const struck: HeardNote[] = [], held: HeardNote[] = [];
  notes.forEach((n, i) => {
    let kind = said[i];
    if (!kind) {
      let best = Infinity;
      notes.forEach((m, j) => {
        if (!said[j]) return;
        const apart = Math.abs(m.t - n.t) + 0.1 * Math.abs(m.pitch - n.pitch);
        if (apart < best) {
          best = apart;
          kind = said[j];
        }
      });
    }
    (kind === "struck" ? struck : held).push(n);
  });
  return { struck, held };
}

/** A held note's level over its own time against its level at the start (the top of its first fifth of a second):
 *  the player's swell or fade, the middle of five frames, a point every eighth of a second, between a third and
 *  twice. None when its level moves by under 4 dB (a steady note, read with its noise), or for a note under 0.4 s. */
export function shapeOf(heard: Spectra, note: HeardNote): Curve | undefined {
  if (note.dur < 0.4 || note.from === "harmony") return undefined;
  const v = voiceOf(heard, note);
  const dt = (note.within ?? heard).dt;
  if (!(v.level > 0)) return undefined;
  const ratio = (j: number) => {
    const near: number[] = [];
    for (let k = Math.max(2, j - 2); k <= Math.min(v.total.length - 1, j + 2); k++) near.push(v.total[k]! / v.level);
    return Math.max(1 / 3, Math.min(2, median(near)));
  };
  const step = Math.max(1, Math.round(0.125 / dt));
  const curve: [number, number][] = [];
  // Not the last tenth of a second: there the note is let go, and its end is the instrument's.
  for (let j = Math.round(0.1 / dt); j < v.total.length - Math.round(0.1 / dt); j += step) curve.push([+(j * dt).toFixed(3), +ratio(j).toFixed(3)]);
  const levels = curve.map(([, r]) => r);
  if (curve.length < 2 || Math.max(...levels) < 1.6 * Math.min(...levels)) return undefined;
  // The start is the instrument's own: the curve is 1 until its first point.
  return [[0, 1], ...curve.slice(0, 32)];
}

/** Each note's colour against its neighbours': where its strength at its start lies among its harmonics (their
 *  centre, in harmonic numbers), against the middle of the eight notes nearest in pitch, as a part of the range
 *  −1..1 (an octave of the centre is the whole range). A stroke nearer the bridge, a harder hammer, a brighter bow. */
export function coloursOf(notes: readonly HeardNote[]): Map<HeardNote, number> {
  const centre = (n: HeardNote) => {
    let sum = 0, weight = 0;
    for (let h = 0; h < Math.min(8, n.gained.length); h++) {
      sum += (h + 1) * n.gained[h]!;
      weight += n.gained[h]!;
    }
    return weight > 0 ? sum / weight : 0;
  };
  const read = notes.map((n) => ({ note: n, centre: centre(n) })).filter((r) => r.centre > 0 && r.note.from !== "harmony");
  const out = new Map<HeardNote, number>();
  if (read.length < 4) return out;
  for (const r of read) {
    const near = read.slice().sort((a, b) => Math.abs(a.note.pitch - r.note.pitch) - Math.abs(b.note.pitch - r.note.pitch)).slice(0, 9).map((x) => x.centre);
    out.set(r.note, Math.max(-1, Math.min(1, Math.log2(r.centre / median(near)))));
  }
  return out;
}
