/**
 * A TACTILE SKIN on a part: `<tactile id body face at normal along rows cols pitch />` places a grid of taxels
 * (pressure cells) on one face of a body. A skin makes no geometry. The device definition that this body is a link of
 * declares the same grid as a `tactile` channel (`@commandagi/world/tactile.js` `skinOfDesign`), and a simulated run
 * records what each taxel reads (docs/devices.md § a tactile skin).
 */
import type { Vec3 } from "./kernel/geom";
import type { TopoTarget } from "./types";

export interface TactileSkin {
  /** The skin's id: the channel a definition names it by. @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** The body the skin is on, by its id or name. @pick body @pattern \S */
  body: string;
  /** The face the taxels lie on, as the editor picked it. The grid's place is `at`, `normal` and `along`. @pick face */
  face?: TopoTarget;
  /** The grid's centre, on the face, in the body's frame. @unit mm */
  at: Vec3;
  /** The face's outward normal at `at`: the side a contact presses from. */
  normal: Vec3;
  /** The direction each row runs along the face (square to `normal`); the rows step along normal × along. */
  along: Vec3;
  /** Taxels across the rows. @integer @minimum 1 @maximum 64 */
  rows: number;
  /** Taxels along each row. @integer @minimum 1 @maximum 64 */
  cols: number;
  /** The distance between two taxels' centres, in both directions. @unit mm @exclusiveMinimum 0 */
  pitch: number;
  /** The elastomer over the taxels. @unit mm @exclusiveMinimum 0 @default 1 */
  thickness?: number;
  /** The most pressure a taxel reads, in kPa; above it the taxel reads this. Absent: no limit. @exclusiveMinimum 0 */
  saturation?: number;
}
