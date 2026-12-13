// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import type { Loop2D, Region2D } from "./sketch/loops";
import { pathPolyline } from "./path";

export interface CylinderRef {
  axisPoint: Vec3;
  axisDir: Vec3;
  radius: number;
}

/** A unit vector perpendicular to `d`. */
function anyPerp(d: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return V.normalize(V.cross(ref, d));
}

/**
 * Wrap flat 2D sketch regions onto a cylindrical surface, building a thin solid
 * tool that can be fused (emboss) or cut (engrave). The sketch's u (x) axis maps
 * to the cylinder's circumference (θ = u / R) and v (y) maps to the axial
 * direction, centred on `center` (a point on the cylinder). Returns null when no
 * region produces geometry.
 */
export function wrapRegionsToCylinder(
  occ: OccApi,
  regions: Region2D[],
  cyl: CylinderRef,
  center: Vec3,
  depth: number,
  mode: "emboss" | "engrave",
): ShapeHandle | null {
  const axisD = V.normalize(cyl.axisDir);
  const R = cyl.radius;

  // Local frame on the cylinder: uAxis is the radial direction at `center`
  // (angle 0), wAxis completes the right-handed circumferential basis.
  const rel = V.sub(center, cyl.axisPoint);
  const v0 = V.dot(rel, axisD);
  let uAxis = V.sub(rel, V.scale(axisD, v0));
  uAxis = V.len(uAxis) < 1e-9 ? anyPerp(axisD) : V.normalize(uAxis);

  // The patch is built on the INNER skin of the mark and thickened OUTWARD by `depth`: an engraved
  // mark spans [R - depth, R] and an embossed one [R, R + depth]. Either way it is one `thicken` in
  // one direction, and it is the same solid this produced before `makeSurfacePatch` replaced
  // `makeCylindricalPatch` — that call thickened INWARD from the outer skin, which is the same span
  // read from the other end. The BOUNDARY is unaffected: angles are taken on the barrel either way.
  const patchRadius = mode === "engrave" ? R - depth : R;

  const loopSolid = (loop: Loop2D): ShapeHandle | null => {
    const pts = pathPolyline(loop);
    if (pts.length < 3) return null;
    // Angle from the sketch's u, taken on the BARREL — a mark is laid out on the surface it is read
    // from, so an embossed mark is the same size as an engraved one, not scaled by (R + depth) / R.
    const boundary: Array<[number, number]> = pts.map(([u, v]) => [u / R, v0 + v]);
    const patch = occ.makeSurfacePatch(
      {
        kind: "cylinder",
        origin: cyl.axisPoint,
        xAxis: uAxis,
        yAxis: V.cross(axisD, uAxis),
        axis: axisD,
        radius: patchRadius,
      },
      boundary,
      [],
      1,
    );
    return occ.thicken(patch, depth, 0);
  };

  const tools: ShapeHandle[] = [];
  for (const region of regions) {
    let solid = loopSolid(region.outer);
    if (!solid) continue;
    for (const hole of region.holes) {
      const h = loopSolid(hole);
      if (h) solid = occ.cut(solid, h);
    }
    tools.push(solid);
  }
  if (tools.length === 0) return null;
  return tools.length === 1 ? tools[0] : occ.fuseMultiple(tools);
}
