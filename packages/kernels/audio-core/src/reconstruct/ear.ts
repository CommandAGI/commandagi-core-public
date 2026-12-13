// The distance a listener agrees with. The comparison (analysis/compare.ts) reads where the energy is, cell by
// cell; a listener also hears how the sound is made, and whether it is smooth. On the owner's four songs
// (2026-11-13) the comparison alone said three of the four rebuilds with real instruments were farther than the
// ones with synthesizers, and the owner heard all four as much nearer (docs/music.md § the ear's distance). So the
// distance that a reconstruction is chosen and judged by is four readings together:
//
//   sound    the comparison's distance (0 the same, about 1 unrelated)
//   traits   how far the two sounds' traits are (traits.ts), in its units
//   edges    the clicks a second the attempt has over the target's (analysis/edges.ts), full at four
//   width    the octaves between the two sounds' side-to-middle ratios (seat.ts `widthOf`), three at most
//
// The weights are set against twelve things the owner heard (ear.test.ts holds the figures): of two rebuilds of a
// song, the one named nearer must be nearer here. They are the weights that agree with all twelve by the widest
// margin (0.04), on a grid of steps of 0.05 (the width's: 0.01).
import type { Pcm } from "../performance";
import { compare, type CompareOptions } from "../analysis/compare";
import { edgesOf, type Edges } from "../analysis/edges";
import { widthOf } from "./seat";
import { traitDistance, traitsOf, type Traits } from "./traits";

/** What one unit of the traits' distance, a full count of clicks and an octave of width add to the comparison's
 *  distance. */
export const EAR_TRAITS = 1.45;
export const EAR_EDGES = 0.4;
export const EAR_WIDTH = 0.08;
const EDGES_FULL = 4;
/** A side 26 dB under the middle is as narrow as none (seat.ts `widthDistance`). */
const WIDTH_FLOOR = 0.05;
const WIDTH_CAP = 3;

export interface EarDistance {
  /** The four readings together: lower is nearer to what a listener hears. */
  distance: number;
  sound: number;
  traits: number;
  edges: number;
  /** Octaves between the two side-to-middle ratios. 0 when the widths were not given. */
  width: number;
}

/** The four readings as one distance. `clicks` are the attempt's and the target's, per second; `widths` their
 *  side-to-middle ratios (none: the width counts for nothing). */
export function earOf(sound: number, traits: number, clicks: { attempt: number; target: number }, widths?: { attempt: number; target: number }): EarDistance {
  const edges = Math.min(1, Math.max(0, clicks.attempt - clicks.target) / EDGES_FULL);
  const width = widths ? Math.min(WIDTH_CAP, Math.abs(Math.log2(Math.max(widths.attempt, WIDTH_FLOOR) / Math.max(widths.target, WIDTH_FLOOR)))) : 0;
  return { distance: +(sound + EAR_TRAITS * traits + EAR_EDGES * edges + EAR_WIDTH * width).toFixed(4), sound, traits: +traits.toFixed(4), edges: +edges.toFixed(4), width: +width.toFixed(4) };
}

/** What is read of the target once, for many attempts. */
export interface EarTarget {
  pcm: Pcm;
  traits: Traits;
  edges: Edges;
  /** The side-to-middle ratio. */
  width: number;
}

export const earTarget = (pcm: Pcm): EarTarget => ({ pcm, traits: traitsOf(pcm), edges: edgesOf(pcm), width: widthOf(pcm).ratio });

/** How far an attempt is from a target, as a listener would say it. */
export function earDistance(target: EarTarget, attempt: Pcm, options: CompareOptions = {}): EarDistance {
  return earOf(compare(target.pcm, attempt, options).distance, traitDistance(target.traits, traitsOf(attempt)).distance, { attempt: edgesOf(attempt).clicks, target: target.edges.clicks }, { attempt: widthOf(attempt).ratio, target: target.width });
}
