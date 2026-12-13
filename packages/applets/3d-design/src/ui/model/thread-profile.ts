/**
 * A thread's groove: the space between two teeth of the ISO 68-1 basic profile, in the plane through the axis.
 *
 * ISO 68-1: flanks at 60° (30° each side of the radius), the fundamental triangle's height H = (√3/2)·P, the crest flat
 * P/8 on a screw's major diameter and P/4 on a nut's minor diameter. So the groove is P − P/8 = 7P/8 wide at the
 * surface of a shaft and P − P/4 = 3P/4 at the surface of a hole. At the basic depth 5H/8 its flat root is P/4 (a shaft)
 * or P/8 (a hole). The depth is the feature's: a deeper groove has a narrower root, and one so deep that its flanks
 * meet is refused.
 *
 * Coordinates are (u, v) in the plane through the axis: u along the axis from the profile's middle, v outward along
 * the radius from the surface. The material is at v < 0 for a shaft and v > 0 for a hole. The groove's mouth is moved
 * `clear` off the surface into the air along its flanks: a mouth on the surface makes the cut and the body share a
 * face, and the cut then removes almost nothing.
 */

export const ISO_FLANK = Math.PI / 6;
const TAN = Math.tan(ISO_FLANK);

/** The fundamental triangle's height, H = (√3/2)·P. */
export const isoH = (pitch: number): number => (Math.sqrt(3) / 2) * pitch;
/** The basic profile's thread depth, 5H/8. */
export const isoBasicDepth = (pitch: number): number => (5 / 8) * isoH(pitch);
/** The groove's width at the surface: 7P/8 on a shaft, 3P/4 in a hole. */
export const isoMouth = (pitch: number, internal: boolean): number => (internal ? 0.75 : 0.875) * pitch;
/** The deepest groove whose flanks do not meet. */
export const isoMaxDepth = (pitch: number, internal: boolean): number => isoMouth(pitch, internal) / 2 / TAN;

export interface ThreadGroove {
  /** The closed outline, (u, v): the mouth's two corners in the air, then the root's. */
  outline: [number, number][];
  /** How far the mouth is moved into the air. */
  clear: number;
  /** The root's width (0: the flanks meet at the root). */
  root: number;
}

/** The groove of a thread of `pitch` and radial `depth`, on a shaft or in a hole. Throws when the flanks would meet. */
export function threadGroove(pitch: number, depth: number, internal: boolean): ThreadGroove {
  if (!(pitch > 0) || !(depth > 0)) throw new Error("a thread needs a pitch and a depth greater than 0");
  const mouth = isoMouth(pitch, internal);
  const max = isoMaxDepth(pitch, internal);
  if (depth > max * (1 + 1e-9))
    throw new Error(`a thread of pitch ${pitch} mm is at most ${max.toFixed(4)} mm deep${internal ? " in a hole" : " on a shaft"} (its 60° flanks meet there); the depth is ${depth} mm (ISO 68-1's is ${isoBasicDepth(pitch).toFixed(4)} mm)`);
  const root = Math.max(0, mouth - 2 * depth * TAN);
  // The mouth in the air stays narrower than one pitch, so the turns of the cut tool do not overlap each other.
  const clear = Math.min(0.25 * depth, (0.9 * (pitch - mouth)) / 2 / TAN);
  const into = internal ? 1 : -1;
  const a = mouth / 2 + clear * TAN;
  const b = root / 2;
  const outline: [number, number][] =
    b > 1e-9 * pitch
      ? [[-a, -into * clear], [a, -into * clear], [b, into * depth], [-b, into * depth]]
      : [[-a, -into * clear], [a, -into * clear], [0, into * depth]];
  return { outline, clear, root };
}
