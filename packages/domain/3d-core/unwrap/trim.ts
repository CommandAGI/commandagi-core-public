import type { Vec2 } from "../kernel/geom";

/** Exact boundary in a planar chart's local parameters; arc sweeps are signed radians. */
export type PlanarTrimSegment =
  | { kind: "line"; from: Vec2; to: Vec2 }
  | { kind: "arc"; center: Vec2; radius: number; startAngle: number; sweep: number };

export interface PlanarTrim {
  loops: PlanarTrimSegment[][];
}
