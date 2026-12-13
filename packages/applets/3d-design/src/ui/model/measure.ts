// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, ShapeHandle, FaceHandle } from "../kernel/occ/api";
import type { Vec3 } from "../kernel/geom";

/**
 * Inspection / measurement helpers over the OCC kernel. Pure reads — no document
 * mutation — so the measure panel and tests can call them directly.
 */

export interface MassProps {
  /**
   * `null` when the kernel could not measure it. A failed measurement is never reported as 0: a
   * body that weighs nothing passes a mass budget, and an optimiser minimising mass would prefer it.
   */
  volume: number | null;
  /** Total surface area. Kept as `area` for existing callers. */
  area: number | null;
  /** Total surface area (explicit alias of `area`). */
  surfaceArea: number | null;
  centerOfMass: Vec3 | null;
  bbox: {
    min: Vec3;
    max: Vec3;
    size: [number, number, number];
    /** Space diagonal of the axis-aligned bounding box. */
    diagonal: number;
  } | null;
  /** The measurements that failed, with the kernel's reason. Empty when every value is measured. */
  unmeasured: { what: "volume" | "surfaceArea" | "centerOfMass" | "bbox"; reason: string }[];
}

export function massProperties(occ: OccApi, shape: ShapeHandle): MassProps {
  const unmeasured: MassProps["unmeasured"] = [];
  const read = <T>(what: MassProps["unmeasured"][number]["what"], fn: () => T): T | null => {
    const r = measured(fn);
    if ("reason" in r) {
      unmeasured.push({ what, reason: r.reason });
      return null;
    }
    return r.value;
  };
  const volume = read("volume", () => occ.getVolume(shape));
  const surfaceArea = read("surfaceArea", () => occ.getSurfaceArea(shape));
  const centerOfMass = read("centerOfMass", () => occ.getCenterOfMass(shape));
  const b = read("bbox", () => occ.getBoundingBox(shape));
  const size: [number, number, number] | null = b
    ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
    : null;
  return {
    volume,
    area: surfaceArea,
    surfaceArea,
    centerOfMass,
    bbox:
      b && size ? { min: b.min, max: b.max, size, diagonal: Math.hypot(size[0], size[1], size[2]) } : null,
    unmeasured,
  };
}

/**
 * Whole-model summary: body count plus the total volume and surface area
 * summed across every body. A body that cannot be measured does not count as
 * 0: the totals are `null`, and `unmeasuredBodies` says how many are missing.
 */
export function modelStats(
  occ: OccApi,
  shapes: ShapeHandle[],
): { bodyCount: number; totalVolume: number | null; totalArea: number | null; unmeasuredBodies: number } {
  let totalVolume = 0;
  let totalArea = 0;
  let unmeasuredBodies = 0;
  for (const shape of shapes) {
    const v = measured(() => occ.getVolume(shape));
    const a = measured(() => occ.getSurfaceArea(shape));
    if ("value" in v && "value" in a) {
      totalVolume += v.value;
      totalArea += a.value;
    } else unmeasuredBodies++;
  }
  return {
    bodyCount: shapes.length,
    totalVolume: unmeasuredBodies ? null : totalVolume,
    totalArea: unmeasuredBodies ? null : totalArea,
    unmeasuredBodies,
  };
}

/** Minimum distance between two sub-shapes (faces / edges). */
export function distanceBetween(occ: OccApi, a: ShapeHandle, b: ShapeHandle): number | null {
  return safe(() => occ.measureDistance(a, b), null);
}

/** Angle (radians) between two planar faces. */
export function angleBetween(occ: OccApi, a: ShapeHandle, b: ShapeHandle): number | null {
  return safe(() => occ.measureAngle(a, b), null);
}

/**
 * Dihedral angle (in DEGREES, in [0, 180]) between two faces, computed from the
 * angle between their normals. Adjacent perpendicular faces give 90°; opposite
 * (anti-parallel) faces give 180°.
 */
export function faceAngle(occ: OccApi, a: FaceHandle, b: FaceHandle): number {
  const na = occ.faceNormal(a);
  const nb = occ.faceNormal(b);
  const dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2];
  const lenA = Math.hypot(na[0], na[1], na[2]);
  const lenB = Math.hypot(nb[0], nb[1], nb[2]);
  const cos = clamp(dot / (lenA * lenB), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Minimum clearance (closest-approach distance) between two shapes, plus the
 * two closest points. Returns null on failure.
 */
export function minClearance(
  occ: OccApi,
  a: ShapeHandle,
  b: ShapeHandle,
): { distance: number; pointA: Vec3; pointB: Vec3 } | null {
  return safe(() => {
    const { point1, point2 } = occ.getClosestPoints(a, b);
    const distance = Math.hypot(
      point2[0] - point1[0],
      point2[1] - point1[1],
      point2[2] - point1[2],
    );
    return { distance, pointA: point1, pointB: point2 };
  }, null);
}

/**
 * Overlap (interference) volume between two solids: 0 if they do not intersect, `null` if the check
 * could not be made. "Could not check" is not "clear": the browser's payload kernel cannot intersect,
 * and reading its refusal as 0 told the user that every pair of bodies was clear.
 */
export function interferenceVolume(occ: OccApi, a: ShapeHandle, b: ShapeHandle): number | null {
  const r = measured(() => {
    const x = occ.intersect(a, b);
    if (occ.getSolids(x).length === 0) return 0;
    const v = occ.getVolume(x);
    return v > 1e-6 ? v : 0;
  });
  return "value" in r ? r.value : null;
}

/** All pairs of bodies that interfere, with their overlap volume; `volume: null` for a pair that could not be checked. */
export function findInterferences(
  occ: OccApi,
  bodies: { id: string; shape: ShapeHandle }[],
): { a: string; b: string; volume: number | null }[] {
  const out: { a: string; b: string; volume: number | null }[] = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const v = interferenceVolume(occ, bodies[i].shape, bodies[j].shape);
      if (v == null || v > 0) out.push({ a: bodies[i].id, b: bodies[j].id, volume: v });
    }
  }
  return out;
}

/** A measurement, or why it failed. A non-finite number is a failure too (JSON carries NaN as null). */
function measured<T>(fn: () => T): { value: T } | { reason: string } {
  try {
    const value = fn();
    if (value == null || (typeof value === "number" && !Number.isFinite(value)))
      return { reason: `the kernel returned ${String(value)}` };
    return { value };
  } catch (e) {
    return { reason: e instanceof Error ? e.message : String(e) };
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    const v = fn();
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}
