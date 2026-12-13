// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, FaceHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";

/**
 * Translation that brings `faceB` flush onto `faceA`'s plane (coincident mate).
 * Requires the two faces to be (anti)parallel — returns null otherwise. The
 * body owning faceB should be translated by the returned vector so faceB lies
 * in faceA's plane.
 */
export function flushMateTranslation(
  occ: OccApi,
  faceA: FaceHandle,
  faceB: FaceHandle,
): Vec3 | null {
  const nA = V.normalize(occ.faceNormal(faceA));
  const nB = V.normalize(occ.faceNormal(faceB));
  if (Math.abs(V.dot(nA, nB)) < 0.99) return null; // not parallel
  const cA = occ.faceCenter(faceA);
  const cB = occ.faceCenter(faceB);
  // Signed distance from faceB's centre to faceA's plane, along nA.
  const gap = V.dot(V.sub(cA, cB), nA);
  return V.scale(nA, gap);
}
