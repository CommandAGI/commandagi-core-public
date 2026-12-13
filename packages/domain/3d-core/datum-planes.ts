/**
 * DATUM PLANES ARE ARITHMETIC, AND THE ARITHMETIC NEVER NEEDED A KERNEL.
 *
 * A `DatumPlaneFeature` says "`offset` millimetres along `base`'s normal". Resolving it is
 * `origin + n·offset` and nothing else — no b-rep, no OCCT, no tessellation. It lived inside
 * `rebuild.ts`'s per-feature switch anyway, which left a seam nobody had walked across:
 *
 *   • W4's `generateLayerPlanes` produces datum-plane FEATURES for every copper layer;
 *   • W3b's `terminals.ts` resolves a `CopperLayerRef` through `doc.planes`, the RESOLVED map;
 *   • and the only thing that filled `doc.planes` from those features was the kernel rebuild.
 *
 * So a board whose layer planes had been generated but not rebuilt reported `layer-plane-missing`
 * for every pad — a headless netlist, an agent tool, a drag commit and this package's own
 * autoplacement all hit it. This module is that join, and it is the SAME arithmetic rather than a
 * second copy: `rebuild.ts`'s `datumPlane` arm calls {@link datumPlaneFrom`}.
 *
 * A datum plane may be based on another datum plane, so resolution is a walk with a visited set. A
 * base that is missing, or a chain that loops, is REFUSED by name — the alternative is a plane
 * silently anchored to the origin, which is the same defect `generateLayerPlanes` refuses one level
 * up ("a stack silently anchored to XY would put every layer in the wrong place and look right").
 */

import type { Id } from "./ids";
import type { DatumAxisFeature, DatumPlane, DatumPlaneFeature, DatumPointFeature, ThreeDDocument, Vec3 } from "./types";
import type { Line } from "./construction";
import { asPlane, ConstructionUnresolved, placeDatumAxis, placeDatumPlane, placeDatumPoint, signatureReader } from "./construction-features";

export class DatumPlaneError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DatumPlaneError";
  }
}

const normalize = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l < 1e-12 ? v : [v[0] / l, v[1] / l, v[2] / l];
};

/** `v` turned about the unit axis `k` by `angle` (Rodrigues); `v` itself at 0. */
function turned(v: Vec3, k: Vec3, angle: number): Vec3 {
  if (!angle) return v;
  const c = Math.cos(angle), s = Math.sin(angle);
  const dot = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
  const cross: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return normalize([0, 1, 2].map((i) => v[i]! * c + cross[i]! * s + k[i]! * dot * (1 - c)) as Vec3);
}

/**
 * ONE datum plane, from its base, its angle about the base's x axis, and its offset. The whole of the derivation.
 *
 * The normal is normalised so the offset is millimetres rather than multiples of whatever length the
 * base's normal happened to be stored with, and the x-axis is inherited so a sketch's (u, v) means
 * the same thing on every plane of a stack — which is what makes a layer's coordinates comparable
 * across the cross-section at all.
 */
export function datumPlaneFrom(base: DatumPlane, feature: DatumPlaneFeature): DatumPlane {
  const n = turned(normalize(base.normal), normalize(base.xAxis), feature.angle ?? 0);
  return {
    id: feature.id,
    name: feature.name,
    origin: [
      base.origin[0] + n[0] * feature.offset,
      base.origin[1] + n[1] * feature.offset,
      base.origin[2] + n[2] * feature.offset,
    ],
    normal: n,
    xAxis: base.xAxis,
  };
}

/**
 * Every datum-plane FEATURE resolved, keyed by id. `doc.planes` (builtins and imported planes) is
 * the base case; a feature based on another feature resolves after it.
 */
export function resolveDatumPlanes(doc: ThreeDDocument): Map<Id, DatumPlane> {
  return resolveConstruction(doc).planes;
}

/** The methods that read only planes: the ones a document alone places (the others read the bodies' edges and faces). */
const PLANE_ONLY = new Set([undefined, "offset", "midplane"]);

/**
 * Every construction feature the document alone places: the planes (a missing base or a loop refused by name, as
 * above), and the axes and points that read only planes, coordinates and corners. A feature that reads an edge or a
 * face is left out: its place is the rebuild's (`placeDatumPlane` with the bodies' reader).
 */
export function resolveConstruction(doc: ThreeDDocument): { planes: Map<Id, DatumPlane>; axes: Map<Id, Line>; points: Map<Id, Vec3> } {
  const out = new Map<Id, DatumPlane>();
  const axes = new Map<Id, Line>();
  const points = new Map<Id, Vec3>();
  const features = new Map<Id, DatumPlaneFeature>();
  const axisFeatures = new Map<Id, DatumAxisFeature>();
  const pointFeatures = new Map<Id, DatumPointFeature>();
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (feature?.type === "datumPlane") features.set(id, feature);
    if (feature?.type === "datumAxis") axisFeatures.set(id, feature);
    if (feature?.type === "datumPoint") pointFeatures.set(id, feature);
  }
  const unplaced = new Set<Id>();
  const tryPlace = <T,>(place: () => T): T | null => {
    try {
      return place();
    } catch (e) {
      if (e instanceof ConstructionUnresolved || (e instanceof Error && !(e instanceof DatumPlaneError))) return null;
      throw e;
    }
  };
  const axisOf = (id: Id): Line | null => {
    if (axes.has(id)) return axes.get(id)!;
    const f = axisFeatures.get(id);
    if (!f || unplaced.has(id)) return null;
    unplaced.add(id);
    const placed = tryPlace(() => placeDatumAxis(f, reader));
    unplaced.delete(id);
    if (placed) axes.set(id, placed);
    return placed;
  };
  const pointOf = (id: Id): Vec3 | null => {
    if (points.has(id)) return points.get(id)!;
    const f = pointFeatures.get(id);
    if (!f || unplaced.has(id)) return null;
    unplaced.add(id);
    const placed = tryPlace(() => placeDatumPoint(f, reader));
    unplaced.delete(id);
    if (placed) points.set(id, placed);
    return placed;
  };
  const planeOf = (id: Id) => {
    if (!features.has(id)) {
      const named = doc.planes?.[id];
      if (named) return asPlane(named);
    }
    if (!features.has(id) || unresolvable.has(id)) return null;
    const p = resolve(id);
    return p ? asPlane(p) : null;
  };
  const reader = signatureReader(planeOf, axisOf, pointOf);
  const unresolvable = new Set<Id>();

  const resolving = new Set<Id>();
  /** The plane, or null when it is a feature that reads the bodies (the rebuild places it). */
  const resolve = (id: Id): DatumPlane | null => {
    const already = out.get(id);
    if (already) return already;
    if (unresolvable.has(id)) return null;
    // THE FEATURE WINS OVER `doc.planes`, AND THE ORDER IS THE WHOLE CORRECTNESS OF THIS FUNCTION.
    //
    // It was the other way round, and `withResolvedDatumPlanes` writes its own answers INTO
    // `doc.planes` — so the first materialisation FROZE every generated plane. Measured end to end:
    // a JLCPCB 4-layer stack whose core went 1.065 → 0.5 mm regenerated the F.Cu datum FEATURE at
    // offset 0.9862 correctly, while the resolved plane stayed at z = 1.5512 and the held component
    // stayed with it. Nothing reported it, and it was worse than stale — `rebuild.ts` and `ops/build.ts`
    // resolve computed-FIRST, so after a stack edit the kernel built copper at the new elevation while
    // `documentPads`, `planarPlacement` and the autoplacer worked at the old one. Two answers to one
    // question, which is the defect this whole module exists to close, produced by this module.
    //
    // `doc.planes` stays the BASE CASE — builtins (`plane_xy`) and imported planes, which are not
    // features and have no derivation. A plane that IS a feature is always re-derived.
    const feature = features.get(id);
    if (!feature) {
      const named = doc.planes?.[id];
      if (named) return named;
      throw new DatumPlaneError(
        "datum-base-missing",
        `datum plane base "${id}" is neither a named plane nor a datum-plane feature in this ` +
          `document. Every generated plane is an offset from its base, so a base that is not there ` +
          `leaves nothing to offset FROM; anchoring it at the origin would put the plane in the ` +
          `wrong place and look right.`,
      );
    }
    if (resolving.has(id)) {
      throw new DatumPlaneError(
        "datum-base-cycle",
        `datum plane "${id}" is offset from itself, through ${[...resolving].join(" → ")}. A plane ` +
          `defined in terms of its own position has no position.`,
      );
    }
    resolving.add(id);
    let plane: DatumPlane | null = null;
    // An offset or a midplane reads planes only: a base that is missing, or a loop, is refused (`resolve` throws).
    const bases = PLANE_ONLY.has(feature.method) ? [feature.base, ...(feature.method === "midplane" && feature.base2 ? [feature.base2] : [])].map(resolve) : [];
    if (bases.every((b) => b)) plane = feature.method === "midplane" ? tryPlace(() => placeDatumPlane(feature, reader)) : PLANE_ONLY.has(feature.method) ? datumPlaneFrom(bases[0]!, feature) : tryPlace(() => placeDatumPlane(feature, reader));
    resolving.delete(id);
    if (!plane) {
      unresolvable.add(id);
      return null;
    }
    out.set(id, plane);
    return plane;
  };

  for (const id of features.keys()) resolve(id);
  for (const id of axisFeatures.keys()) axisOf(id);
  for (const id of pointFeatures.keys()) pointOf(id);
  return { planes: out, axes, points };
}

/**
 * THE PRECEDENCE, IN ONE EXPRESSION — for every caller that has ALREADY resolved the datums.
 *
 * `documentPlane` below resolves the whole document per call, which a walk over many producers must
 * not do. Such a walk therefore holds the resolved map itself and asks this — so that hoisting the
 * resolution does not, as it did, hoist a DIFFERENT answer with it.
 *
 * MEASURED, and this function exists because of it: `model/terminals.ts`'s `requirePlane` read
 * `doc.planes?.[id] ?? datums.get(id)` — the MATERIALISATION first — while `documentPlane` read the
 * FEATURE first. On a document holding both entries under one id (which every board that has been
 * through `withResolvedDatumPlanes` and then had its cross-section edited does), `documentPads` minted
 * the pad's (u,v) against one plane and `app-eda`'s `padPoint` drew the crosshair against the other.
 * Two answers to one question, in the two halves of one pad. Neither half was wrong on its own, and
 * nothing said they disagreed.
 *
 * `doc.planes` stays the BASE CASE — builtins (`plane_xy`) and imported planes, which are not features
 * and have no derivation. A plane that IS a feature is always the feature's.
 */
export function planeIn(
  datums: ReadonlyMap<Id, DatumPlane> | Readonly<Record<Id, DatumPlane>> | undefined,
  doc: ThreeDDocument,
  id: Id,
): DatumPlane | null {
  // A `ReadonlyMap` (what `resolveDatumPlanes` returns and `documentPads` carries) or a plain record
  // (what `RebuildResult.datums` is). `instanceof Map` does not narrow a `ReadonlyMap`, so the shape
  // is discriminated by the one method only the map has.
  const asMap = datums as ReadonlyMap<Id, DatumPlane> | undefined;
  const resolved =
    datums === undefined
      ? undefined
      : typeof asMap?.get === "function"
        ? asMap.get(id)
        : (datums as Readonly<Record<Id, DatumPlane>>)[id];
  return resolved ?? doc.planes?.[id] ?? null;
}

/**
 * THE ONE LOOKUP: what plane does this id name? A named plane, or a resolved datum-plane feature.
 *
 * This is the question `rebuild.ts` asks as `datums[id] ?? doc.planes[id]`, asked once, in the model,
 * so every headless consumer gets the same answer the editor does.
 */
export function documentPlane(doc: ThreeDDocument, id: Id): DatumPlane | null {
  // Computed FIRST, matching `rebuild.ts`'s `datums[id] ?? doc.planes[id]` and `resolveDatumPlanes`
  // above. `doc.planes` is a MATERIALISATION of the features, so preferring it would return the answer
  // from before the last stack edit — see the header there.
  return planeIn(resolveDatumPlanes(doc), doc, id);
}

/**
 * MATERIALISE every datum-plane feature into `doc.planes`.
 *
 * This is not a second account of the plane: the features remain the authority, this is the same
 * derivation the rebuild performs, and it is idempotent — running it again on an unchanged document
 * returns the same object. It exists so a document that has been GENERATED but not REBUILT still
 * answers `documentPads`, the planar assembly constraint and the autoplacer, none of which have a
 * kernel and none of which ever needed one.
 */
export function withResolvedDatumPlanes(doc: ThreeDDocument): ThreeDDocument {
  const resolved = resolveDatumPlanes(doc);
  if (resolved.size === 0) return doc;
  let changed = false;
  const planes: Record<Id, DatumPlane> = { ...(doc.planes ?? {}) };
  for (const [id, plane] of resolved) {
    const current = planes[id];
    if (
      current &&
      current.name === plane.name &&
      current.origin.every((v, i) => Math.abs(v - plane.origin[i]!) <= 1e-12) &&
      current.normal.every((v, i) => Math.abs(v - plane.normal[i]!) <= 1e-12) &&
      current.xAxis.every((v, i) => Math.abs(v - plane.xAxis[i]!) <= 1e-12)
    ) {
      continue;
    }
    planes[id] = plane;
    changed = true;
  }
  return changed ? { ...doc, planes } : doc;
}
