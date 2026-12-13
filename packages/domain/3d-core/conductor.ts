/**
 * THE 2D→3D RUNG: a planar region extruded through a conductor's finished thickness, carrying a
 * metal material and its ELECTRICAL properties. Band ④.
 *
 * ```
 *  0D points → [route] → 1D CENTRELINE → [offset] → 2D region     ← @commandagi/2d-core/geometry
 *                                             │
 *                                        [extrude]                 ← THIS FILE
 *                                             ▼
 *                                3D body + copper material + electrical
 * ```
 *
 * **3D DEPENDS ON 2D, NEVER THE REVERSE.** The lower three rungs are CONSUMED from the geometry
 * registry, not re-implemented here and not forked: `route` and `offset` are general 2D capabilities
 * (a duct run, a cable route, a seam and a toolpath want the same three rungs) and PCB traces asking
 * first is an accident of order. Writing a second `route` up here would be the six-2D-engines lesson
 * arriving by another road, and `scripts/checks/check-graphics-substrate.mjs` rule 5 exists to say so.
 *
 * Nothing electrical goes DOWN either. `packages/domain/2d-core` must never learn the words copper, layer,
 * net or via; `scripts/checks/check-graphics-boundary.mjs` is that half of the law.
 *
 * ── THERE IS NO COPPER GEOMETRY TYPE ─────────────────────────────────────────────────────────────
 *
 * A "PCB trace" is three separable things, and the ambiguity in the phrase was hiding the design:
 * (1) the sketch ops defining its path, (2) the 3D op turning that path into a body, (3) the
 * electrical properties declared on that body. So a trace's body is an ORDINARY body from an ORDINARY
 * extrude, and copper is `BodyMeta.material` + {@link ConductorElectrical}. Three special cases
 * disappear with the representation: a via is a body joining two planes, a pour is a region swept on
 * a plane, and a conformal conductor stops being a case at all — the planar extraction stack cannot
 * express one BECAUSE it models copper as `{start, end, width, layer}` against a reference plane.
 *
 * ── MULTI-PLANE IS NOT A BRANCH HERE, AND THAT IS DELIBERATE ─────────────────────────────────────
 *
 * A run that changes copper layer does so through a VIA, which is its own producer and its own body;
 * a conductor that crosses several planar facets of a moulded part is drawn in ONE unwrapped sketch
 * plane whose charts are those facets (a plane is trivially developable, so several planes are a
 * degenerate atlas). Either way the op below sees one region in one plane. If a later package needs a
 * special branch for "the non-planar case", this decomposition was built wrong — say so rather than
 * adding the branch.
 */

import {
  evaluateGeometry,
  type GeometryOperatorRegistry,
  type GeometryRefusal,
  refuse,
} from "@commandagi/2d-core/geometry";
import { PORTABLE_ONLY, builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import {
  type Chain,
  type Region,
  chainIsSimple,
  chainLength,
  chainValue,
  chainVertices,
  flattenChain,
  points as pointsValue,
} from "@commandagi/2d-core/geometry/values";
import type { Vec2 } from "@commandagi/2d-core/2d/geometry";
import type { Vec3 } from "./kernel/geom";
import type { Id } from "./ids";
import {
  type BodyMeta,
  type ConductorElectrical,
  type MaterialDef,
  materialFromPreset,
} from "./materials";
import type {
  CopperPourFeature,
  DatumPlane,
  Feature,
  GenerateViaFeature,
  PcbTraceFeature,
  PlaneRef,
  PlatedHoleFeature,
  ThreeDDocument,
} from "./types";
import { CONDUCTOR_TYPES, TerminalError, pathPoints, planeElevation } from "./terminals";
import type {
  LengthMeasurement,
  LiftedPath,
  PlanarSurface,
  UnwrapChart,
  UnwrapDomain,
} from "./unwrap";
import { atlasSides, liftPath, measurePath } from "./unwrap";
import { type ConductorChart, type ConductorPatch, conductorPatches } from "./conductor-patch";

/**
 * ANNEALED COPPER'S CONDUCTIVITY, S/m at 20 °C — re-exported, NOT declared.
 *
 * It moved to `@commandagi/sim-core/materials`, beside {@link ConductorElectrical} whose
 * `conductivitySPerM` field it is the starting value for, because it had become TWO numbers: this
 * one, and `app-eda`'s `lib/engine/parasitics.ts` `RHO_COPPER_20C = 1.68e-8` (CRC, pure bar stock),
 * which that file used as ITS fallback for the same conductor. A trace declared σ = 5.8e7 while the
 * extraction reading it computed with 5.952e7. The full argument, and the anchor, are on the
 * declaration.
 *
 * The re-export is here so `model/conductor` stays the import path every consumer already uses — the
 * same reason `./materials.ts` re-exports rather than copies.
 */
export { COPPER_CONDUCTIVITY_S_PER_M } from "./materials";

/** The copper preset every conductor gets unless its feature overrides it. */
export function copperMaterial(): MaterialDef {
  return materialFromPreset("copper");
}

/**
 * WHICH electrical property this conductor has not stated, or `null` when it is complete.
 *
 * A named refusal rather than a boolean, following `layer-stack.ts`'s rule: a nominal foil thickness
 * or an assumed Dk is a number a fab house quotes, and one invented here would be believed. The
 * TypeScript types make all three required, which covers documents this build authored; this covers
 * the ones it reads — a document an agent's tool call wrote, an import, a hand edit of the code.
 */
export function unstatedConductorProperty(e: ConductorElectrical | undefined): string | null {
  if (!e)
    return "conductivitySPerM, finishedThicknessMm and dielectricEpsR (no electrical block at all)";
  const missing: string[] = [];
  const stated = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
  if (!stated(e.conductivitySPerM)) missing.push("conductivitySPerM");
  if (!stated(e.finishedThicknessMm)) missing.push("finishedThicknessMm");
  if (!stated(e.dielectricEpsR)) missing.push("dielectricEpsR");
  if (missing.length === 0) {
    // Zero and negative are STATED but impossible, and they are worth separating from absent: a
    // conductor of zero thickness is a document a user can fix, an absent field is one a tool forgot.
    if (e.conductivitySPerM <= 0) return "conductivitySPerM (stated as ≤ 0; a conductor conducts)";
    if (e.finishedThicknessMm <= 0)
      return "finishedThicknessMm (stated as ≤ 0; an extrusion of zero distance produces no body)";
    if (e.dielectricEpsR < 1)
      return "dielectricEpsR (stated below 1; vacuum is 1 and no material is below it)";
    return null;
  }
  return missing.join(", ");
}

/** The `BodyMeta` a conductor's body carries — the material AND the electrical half, together. */
export type ConductorFeature =
  | PcbTraceFeature
  | CopperPourFeature
  | GenerateViaFeature
  | PlatedHoleFeature;

export function conductorBodyMeta(feature: ConductorFeature): BodyMeta {
  return {
    name: feature.name,
    material: feature.material ?? copperMaterial(),
    electrical: feature.conductor,
  };
}

/**
 * THE `BodyMeta` A BODY ACTUALLY HAS — what the author wrote, with its conductor's declaration
 * beneath it.
 *
 * A conductor's material and electrical properties are declared on the FEATURE, because that is the
 * thing an author edits and the thing a parametric change re-evaluates. A trace's body may be renamed
 * by a later boolean (`combine1`), so `doc.bodyMeta` is not the place a conductor states them.
 * This resolves the two: the conductor's declaration is the base,
 * an explicit `doc.bodyMeta` entry (a rename, a hide, a paint) overrides it field by field, and
 * everything that reads `BodyMeta` — mass properties, the materials panel, a future electrical stage
 * — gets one answer.
 *
 * `lineage` is the body's `featureIds`: every feature that produced it. A boolean of a trace and a
 * pour is one body with two conductor ancestors; the first in lineage order wins, deterministically,
 * rather than an arbitrary one.
 */
export function resolveBodyMeta(
  doc: ThreeDDocument,
  bodyId: string,
  lineage: readonly Id[],
): BodyMeta | undefined {
  const authored = doc.bodyMeta?.[bodyId];
  // A mesh operator derives geometry from its input. Appearance and placement follow the same
  // source chain; an explicit output override wins. Walk iteratively so malformed cyclic input
  // cannot recurse forever while an error is being displayed.
  const modifier = lineage
    .map((id) => doc.features[id])
    .find((feature) => feature?.type === "meshModifier");
  if (modifier?.type === "meshModifier") {
    const chain: BodyMeta[] = [];
    const seen = new Set<string>([modifier.id]);
    let input = modifier.input;
    while (input && !seen.has(input)) {
      seen.add(input);
      const meta = doc.bodyMeta?.[`mesh_${input}`];
      if (meta) chain.push(meta);
      const source = doc.features[input];
      input = source?.type === "meshModifier" ? source.input : "";
    }
    if (chain.length) return Object.assign({}, ...chain.reverse(), authored);
  }
  for (const id of lineage) {
    const feature = doc.features[id];
    if (!feature || !CONDUCTOR_TYPES.has(feature.type)) continue;
    const base = conductorBodyMeta(feature as ConductorFeature);
    return authored ? { ...base, ...authored } : base;
  }
  return authored;
}

/** One body and the features that produced it — the `featureIds` a rebuild already records. */
export interface BodyLineage {
  bodyId: string;
  featureIds: readonly Id[];
}

/**
 * EVERY BODY'S `BodyMeta`, RESOLVED — the ONE answer to "what material is this body", computed once.
 *
 * Clause 1 says a conductor's copper and electrical properties are "readable by ANYTHING that reads
 * BodyMeta". That was false for a day: only three read sites went through {@link resolveBodyMeta}
 * (the mass readout and the materials panel), while the RENDERER, the optimiser's density lookup, the
 * exporter and six panels read `doc.bodyMeta` raw — so a copper trace rendered in the default
 * material and an optimiser minimising MASS valued it at the default density, while the MeasurePanel
 * beside it said copper. Two answers to one question is the thing this repo forbids outright, and
 * shipping the second one inside the change that introduced the first is how it happens.
 *
 * A caller with a body list resolves the WHOLE map here and reads it like `doc.bodyMeta`, which is
 * what makes converting a read site a one-line change instead of a redesign.
 */
export function resolveDocumentBodyMeta(
  doc: ThreeDDocument,
  bodies: readonly BodyLineage[],
): Record<string, BodyMeta> {
  const out: Record<string, BodyMeta> = { ...(doc.bodyMeta ?? {}) };
  for (const body of bodies) {
    const resolved = resolveBodyMeta(doc, body.bodyId, body.featureIds);
    if (resolved) out[body.bodyId] = resolved;
  }
  return out;
}
/* ── the ladder ──────────────────────────────────────────────────────────────────────────────────── */

/** One shared registry: the same four operators every 2D domain has, chosen once. */
let sharedRegistry: GeometryOperatorRegistry | null = null;
function geometryRegistry(): GeometryOperatorRegistry {
  return (sharedRegistry ??= builtinGeometryOperators());
}

/**
 * WHERE THE REGION LIVES — DATA THE PLAN CARRIES, NEVER A BRANCH THE LADDER TAKES.
 *
 * W5's bar says "a trace whose path crosses a curved face produces ONE body, through the SAME code
 * path as a flat one. If it needs a special branch, W3b was built wrong." The 0D/1D/2D rungs really
 * do not branch: `route` and `offset` run on the sketch's own (u,v) and neither has any way to ask
 * whether that domain is flat. What differs is the MAP from those coordinates into world space —
 * affine for a datum plane, the atlas's lift for an unwrapped surface — and that is a value, so it
 * is carried here rather than tested for.
 *
 * The lift is not decoration. `chainLength` measures the FLAT ruler; on a non-isometric unwrap that
 * is not the length on the part, which is precisely the plausible-wrong-answer a theorem guarantees.
 * So an unwrap mount carries {@link measurePath}'s measurement and {@link ConductorPlan.lengthMm} is
 * the surface length in both cases.
 */
export type ConductorMount =
  | {
      kind: "plane";
      /** The datum plane the region lives in. */
      plane: Id;
      /**
       * THAT PLANE AS A SURFACE — the same `PlanarSurface` an unwrapped atlas is built of.
       *
       * It is here because it is what makes "multi-surface is not a case" true rather than argued:
       * the kernel rung takes an ATLAS, a flat conductor is an atlas of ONE chart, and the number of
       * charts is data. It also DELETES a duplicate derivation — `buildTraceSolid` took a
       * `ConductorFrame` resolved a second time by the rebuild, from the same `doc.planes` entry
       * `conductorSurface` had already refused the absence of.
       */
      surface: PlanarSurface;
    }
  | {
      kind: "unwrap";
      /** The atlas the sketch is mounted on — carried inline on the sketch's own `PlaneRef` (W16). */
      domain: UnwrapDomain;
      /**
       * The CENTRELINE lifted onto the part. `conductors.length > 1` is a run that came apart — a
       * break nobody drew — and is refused before a plan is returned.
       */
      lift: LiftedPath;
      /** Both readings of the run's length, and the distortion bracket between them. */
      measurement: LengthMeasurement;
    };

/** What the 2D→3D rung produces before a kernel is involved. Pure, and therefore testable. */
export interface ConductorPlan {
  feature: Id;
  /**
   * THE 1D CENTRELINE — a first-class value, not an intermediate that only the outline survives.
   * Length matching, crosstalk pairing and any parasitic extraction read THIS; under a fused sweep
   * each of them would re-derive it from the outline, and re-deriving it is how two answers to one
   * question start.
   *
   * A POUR has one too, and it is its closed boundary: the thing a pour's edge clearance is measured
   * from. That a pour and a run differ only in whether the centreline is widened is the evidence
   * that a zone stopped being a special entity.
   *
   * ── IT IS A LIST, BECAUSE A RUN IS A LIST OF CURVES ─────────────────────────────────────────
   *
   * `map.ts` settled that when it built the lift: *"A SEAM IS A CUT IN 2D THAT IS NOT A CUT IN 3D. A
   * trace crossing one is ONE continuous conductor; in the flattened view it is TWO CURVES with
   * endpoints on opposite edges of the domain."* The lift has taken a list of curves since it was
   * written; the DOCUMENT could only express one, so a seam-crossing conductor could be lifted but
   * never authored — and `mountOn` refused it as a split run. `ConductorPathRef.breakAfter` closes
   * that gap and this is the shape it produces. One entry for every run that does not cross a cut,
   * which is every run on a datum plane.
   */
  centrelines: Chain[];
  /**
   * Exact centreline length in mm, ON THE PART — `r·θ` over arcs, never a chord sum, and the
   * SURFACE length rather than the flat one wherever the two differ.
   */
  lengthMm: number;
  /** The 2D outline of each centreline, in the sketch domain's own (u,v) millimetres. */
  regions: Region[];
  /** Where that region lives, as data. See {@link ConductorMount}. */
  mount: ConductorMount;
  /**
   * THE 2D->3D RUNG'S OWN PRODUCT: the region cut into the patches the part's surfaces can carry,
   * each a closed boundary in ONE surface's own parameters.
   *
   * ONE entry for a conductor on a datum plane, several for one crossing a moulded corner — and the
   * kernel makes the same two calls per entry either way. This is the value that made W6's "a path
   * spanning several surfaces sweeps into ONE body" true without a branch: the several is a LENGTH.
   */
  patches: ConductorPatch[];
  /** The copper layer's name. */
  layer: string;
  /** How far the extrude travels along the surface normal, mm. The conductor's finished thickness. */
  distanceMm: number;
  /** What the produced body carries. */
  bodyMeta: BodyMeta;
}

/**
 * A DATUM PLANE AS A SURFACE — the same {@link PlanarSurface} an unwrapped atlas is built of.
 *
 * `S(u,v) = origin + u*xAxis + v*yAxis`, with `yAxis = normal x xAxis`, so `Su x Sv` is the plane's
 * DECLARED NORMAL and a conductor thickened along it grows the way `extrude(face, frame.n, d)` used
 * to. This is the same arithmetic `resolvePlaneFrame`/`datumPlaneToFrame` perform for the rebuild —
 * it is written here because a plan that carries its own surface needs no frame handed to it, which
 * is what removed the second resolution rather than adding a third.
 */
function planarSurfaceOf(plane: DatumPlane): PlanarSurface {
  const n = normalize3(plane.normal);
  const u = normalize3(plane.xAxis);
  const v = cross3(n, u);
  return { kind: "plane", origin: plane.origin, xAxis: u, yAxis: v, axis: cross3(u, v) };
}

function normalize3(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 0)) throw new Error("a datum plane states a zero-length normal or x-axis");
  return [a[0] / l, a[1] / l, a[2] / l];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** How far past the drawn copper a plane's synthetic chart reaches, mm. */
const PLANE_CHART_MARGIN_MM = 1;

/**
 * THE CHARTS A CONDUCTOR'S COPPER LIES ON — one either way, and the reason W6 needed no branch.
 *
 * A datum plane becomes an atlas of ONE chart whose rectangle contains the drawn region with room to
 * spare, so clipping it is the identity and the flat case reaches {@link conductorPatches}'s general
 * path rather than skipping past it. An unwrapped domain contributes its own charts, each with the
 * material side {@link atlasSides} propagated from the atlas's anchor.
 */
function conductorAtlas(
  mount: ConductorMount,
  rings: { outer: [number, number][] },
): ConductorChart[] {
  if (mount.kind === "plane") {
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const [x, y] of rings.outer) {
      uMin = Math.min(uMin, x);
      uMax = Math.max(uMax, x);
      vMin = Math.min(vMin, y);
      vMax = Math.max(vMax, y);
    }
    const m = PLANE_CHART_MARGIN_MM;
    const chart: UnwrapChart = {
      id: mount.plane,
      surface: mount.surface,
      rect: { uMin: uMin - m, uMax: uMax + m, vMin: vMin - m, vMax: vMax + m },
    };
    return [{ chart, side: 1 }];
  }
  const sides = atlasSides(mount.domain);
  return mount.domain.charts.map((chart) => ({ chart, side: sides.get(chart.id)! }));
}

const toVec2 = (p: readonly [number, number]): Vec2 => ({ x: p[0], y: p[1] });

/**
 * WHERE A CONDUCTOR'S COPPER LIES, resolved from the SKETCH and checked against what the conductor
 * declares — or the named reason the two do not agree.
 *
 * A sketch's (u,v) and the layer's (u,v) are the same coordinates only when they are the same
 * surface, and every conductor below reads the first and builds in the second. So this is a
 * precondition with a name, not a comment: without it a trace sketched somewhere else would produce
 * a body the author never drew, and every downstream measurement of it would be wrong while looking
 * ordinary.
 *
 * The switch is EXHAUSTIVE over `PlaneRef`'s discriminant on purpose. `PlaneRef` grew its third kind
 * under a ternary once already, and the compiler has nothing to complain about when a union widens
 * under a ternary.
 */
/**
 * WHICH SURFACE a conductor's copper lies on, resolved from the SKETCH and checked against what the
 * conductor DECLARES — or the named reason the two do not agree.
 *
 * A sketch's (u,v) and the layer's (u,v) are the same coordinates only when they are the same
 * surface, and every conductor below reads the first and builds in the second. So this is a
 * precondition with a name, not a comment: without it a trace sketched somewhere else would produce
 * a body the author never drew, and every downstream measurement of it would be wrong while looking
 * ordinary.
 *
 * It reads DECLARATIONS ONLY — no path points, so the disagreement is reported before a run with a
 * deleted point can report something else instead. The lift that turns an unwrap answer into a
 * {@link ConductorMount} happens once the points are in hand, in {@link mountOn}.
 *
 * The switch is EXHAUSTIVE over `PlaneRef`'s discriminant on purpose. `PlaneRef` grew its third kind
 * under a ternary once already, and the compiler has nothing to complain about when a union widens
 * under a ternary.
 */
type ConductorSurface =
  | { kind: "plane"; plane: Id; surface: PlanarSurface }
  | { kind: "unwrap"; domain: UnwrapDomain };

function conductorSurface(
  doc: ThreeDDocument,
  feature: PcbTraceFeature | CopperPourFeature,
): ConductorSurface | GeometryRefusal {
  const sketch = doc.features[feature.path.sketch];
  if (!sketch || sketch.type !== "sketch") {
    return refuse(
      "path-sketch-missing",
      `"${feature.path.sketch}" is not a sketch feature in this document.`,
    );
  }
  const on = sketch.plane;
  const declared = feature.layer.plane;
  switch (on.type) {
    case "datum": {
      if (declared === undefined) {
        return refuse(
          "layer-plane-unstated",
          `${feature.type} "${feature.id}" is drawn on ${describePlaneRef(on)} but its copper layer ` +
            `"${feature.layer.name}" names no plane. An absent plane means "this layer is a curved surface", and ` +
            `this sketch is on a flat one — the two accounts disagree about what the copper is lying on.`,
        );
      }
      if (on.plane !== declared) {
        return refuse(
          "sketch-not-on-its-layer-plane",
          `sketch "${feature.path.sketch}" is drawn on ${describePlaneRef(on)}, ` +
            `but the conductor declares copper layer plane "${declared}". The sketch's (u,v) and the layer's (u,v) ` +
            `are the same coordinates only when they are the same plane; extruding one in the other would put the ` +
            `copper somewhere the author never drew it.`,
        );
      }
      if (!doc.planes?.[declared]) {
        return refuse(
          "layer-plane-missing",
          `${feature.type} "${feature.id}" is on copper layer "${feature.layer.name}", whose datum plane ` +
            `"${declared}" is not in this document.`,
        );
      }
      return { kind: "plane", plane: declared, surface: planarSurfaceOf(doc.planes[declared]!) };
    }
    case "unwrap": {
      if (declared !== undefined) {
        return refuse(
          "layer-plane-on-an-unwrapped-surface",
          `sketch "${feature.path.sketch}" is drawn on ${describePlaneRef(on)}, while ${feature.type} ` +
            `"${feature.id}" ALSO declares copper layer plane "${declared}". A conductor lies on ONE surface; ` +
            `naming a plane as well restates a plane the copper is not in.`,
        );
      }
      return { kind: "unwrap", domain: on.domain };
    }
    case "face":
      return refuse(
        "sketch-not-on-its-layer-plane",
        `sketch "${feature.path.sketch}" is drawn on ${describePlaneRef(on)}. A conductor is laid out in a 2D ` +
          `domain — a datum plane, or a curved surface's unwrapped domain — and a raw model face is neither.`,
      );
  }
}

/**
 * The surface plus the CENTRELINE, as the mount the plan carries.
 *
 * ── IT IS THE ROUTED CENTRELINE, NOT THE AUTHORED POINTS, AND THE DIFFERENCE IS MEASURABLE ──────
 *
 * This took `feature.path`'s own points for a day, and on a 90° run from (4, 6) to (16, 14) on a
 * cylinder it reported `lengthMm` 14.42 mm where the copper is 20 — the CHORD of an elbow the route
 * had already emitted a corner for. The rule is a property of the op; the copper is what the op
 * produced; so the lift and the measurement must be of that, and the caller routes before it mounts.
 *
 * The lift is also where "a seam is a cut in 2D that is NOT a cut in 3D" is enforced: a run crossing
 * one is a single continuous conductor, and lifting it back as two would give the design an open
 * circuit nobody drew — silently, in a net that still looks routed.
 */
function mountOn(
  surface: ConductorSurface,
  feature: PcbTraceFeature | CopperPourFeature,
  centrelines: readonly Chain[],
): ConductorMount | GeometryRefusal {
  if (surface.kind === "plane") {
    // A DATUM PLANE'S DOMAIN HAS NO CUT. Every identification an atlas carries is a statement that
    // two edges are one curve on the part; a plane declares none, so nothing can rejoin two curves
    // drawn apart in it and a break really is a break in the copper. Refused rather than fused into
    // a body whose two halves are not connected on the part.
    if (centrelines.length > 1)
      return refuse(
        "path-break-on-a-flat-domain",
        `${feature.type} "${feature.id}" breaks its drawn curve into ${centrelines.length} pieces, ` +
          `but it is drawn on datum plane "${surface.plane}". A break says the flat domain is CUT ` +
          `there and the part is not — a plane has no cut, so the pieces are separate copper. Draw ` +
          `them as separate conductors, or mount the run on the surface's unwrapped domain.`,
      );
    return surface;
  }
  // Arcs are flattened by the ONE routine that does it, to the tolerance it declares — `map.ts` walks
  // polylines, and a second flattener here would be a second approximation under a stated bound.
  const polylines = centrelines.map(
    (c) => flattenChain(c).map((v) => [v.x, v.y]) as [number, number][],
  );
  const lift = liftPath(surface.domain, polylines);
  if (lift.conductors.length !== 1) {
    return refuse(
      "lift-split-the-conductor",
      `${feature.type} "${feature.id}" lifts onto unwrap "${surface.domain.id}" as ${lift.conductors.length} ` +
        `separate conductor(s) with ${lift.openEnds.length} open end(s). A run drawn as one curve is one ` +
        `piece of copper; a lift that splits it introduces an open nobody drew.`,
    );
  }
  return {
    kind: "unwrap",
    domain: surface.domain,
    lift,
    measurement: measurePath(surface.domain, polylines),
  };
}

/**
 * WHAT A SKETCH IS DRAWN ON, said in the reader's terms — and said EXHAUSTIVELY.
 *
 * `PlaneRef` grew a third kind (`{type:"unwrap"}`, W16's atlas of flattened faces) and this refusal
 * was a ternary on `=== "datum"`, so every unwrap-mounted sketch — the entire point of that work, and
 * the surface a MID conductor lives on — was refused with a sentence calling it "a model face". A
 * REFUSAL NAMES WHAT FAILED, and a ternary cannot be made to: the compiler has nothing to complain
 * about when a union widens under it. A switch over the discriminant does, which is why this is one.
 */
function describePlaneRef(on: PlaneRef): string {
  switch (on.type) {
    case "datum":
      return `datum plane "${on.plane}"`;
    case "face":
      return "a model face";
    case "unwrap":
      return (
        `the UNWRAPPED sketch plane "${on.domain.id}" — an atlas of ${on.domain.charts.length} ` +
        `flattened face(s)`
      );
  }
}

/**
 * The declared points of a conductor's path, SPLIT INTO THE CURVES IT WAS DRAWN AS, or the refusal
 * reading them produced.
 *
 * `breakAfter` names the points at which the drawn curve ENDS and the next begins. A break is the
 * only way to say "the flat domain is cut here and the part is not" — the two curves' facing ends
 * land on the same point of the part and the lift rejoins them there. It cannot be inferred:
 * `map.ts` measured why, and the measurement is a wrapped flex circuit reading 0 mm. In the flat
 * domain the STEP `[2piR, y] -> [0, y]` and the STEP `[0, y] -> [2piR, y]` are the same two points,
 * and the first means "stop at the cut and resume on the other side" while the second means "run all
 * the way round the barrel". Nothing in the geometry tells them apart, so the author says.
 */
function conductorPathCurves(
  doc: ThreeDDocument,
  feature: PcbTraceFeature | CopperPourFeature,
  minimum: number,
  what: string,
): [number, number][][] | GeometryRefusal {
  let pts: [number, number][];
  try {
    pts = pathPoints(doc, feature.id, feature.path.sketch, feature.path.points);
  } catch (e) {
    if (e instanceof TerminalError) return refuse(e.code, e.message);
    throw e;
  }
  if (pts.length < minimum) {
    return refuse(
      "conductor-path-too-short",
      `${feature.type} "${feature.id}" names ${pts.length} point(s); ${what}.`,
    );
  }
  const breaks = new Set(feature.path.breakAfter ?? []);
  for (const id of breaks) {
    if (!feature.path.points.includes(id))
      return refuse(
        "path-break-names-a-point-off-the-run",
        `${feature.type} "${feature.id}" breaks its drawn curve after point "${id}", which the run ` +
          `does not pass through. A break is a place ON the run where the flat domain is cut.`,
      );
  }
  const curves: [number, number][][] = [[]];
  feature.path.points.forEach((id, index) => {
    curves[curves.length - 1]!.push(pts[index]!);
    if (breaks.has(id) && index + 1 < pts.length) curves.push([]);
  });
  for (const curve of curves)
    if (curve.length < 2)
      return refuse(
        "path-break-leaves-a-curve-of-one-point",
        `${feature.type} "${feature.id}" breaks its drawn curve so that one piece holds ` +
          `${curve.length} point(s). A curve with fewer than two points is drawn nowhere and has no ` +
          `length; a break marks where the DOMAIN is cut, not where a point is.`,
      );
  return curves;
}

/** The `route` rung, run with the conductor's own rule. Every refusal is returned VERBATIM. */
function routeCentreline(
  feature: PcbTraceFeature | CopperPourFeature,
  pts: readonly [number, number][],
): Chain | GeometryRefusal {
  const routed = evaluateGeometry(
    geometryRegistry(),
    feature.type === "pcbTrace" && feature.centreline === "arc-through-three-points"
      ? "arcThroughThreePoints"
      : "route",
    { rule: feature.rule, ...(feature.bias ? { bias: feature.bias } : {}) },
    pointsValue(pts.map(toVec2)),
    { dim: "0D", vertexCount: pts.length },
    PORTABLE_ONLY,
  );
  if (routed.kind === "refuse") return routed;
  if (routed.value.dim !== "1D") {
    return refuse(
      "route-produced-wrong-rung",
      `route returned ${routed.value.dim}, not a centreline`,
    );
  }
  return routed.value.chain;
}

/** The run's length ON THE PART, and the flat reading where the two are the same thing. */
function conductorLengthMm(mount: ConductorMount, centrelines: readonly Chain[]): number {
  return mount.kind === "unwrap"
    ? mount.measurement.surfaceLength
    : centrelines.reduce((total, c) => total + chainLength(c), 0);
}

/**
 * ROUTE then OFFSET then state the extrusion — the whole 2D→3D rung, in the order the ladder names.
 *
 * Every refusal from the registry is returned VERBATIM. There is no path here that substitutes a
 * different operator, widens a validity window or returns a nearest fit: a caller that gets a
 * `refuse` has a sentence naming what failed, and one that got a quiet approximation would have a
 * wrong conductor and no way to know.
 */
export function traceConductorPlan(
  doc: ThreeDDocument,
  feature: PcbTraceFeature,
): ConductorPlan | GeometryRefusal {
  if (feature.centreline !== undefined) {
    if (feature.centreline !== "arc-through-three-points")
      return refuse(
        "trace-centreline-unknown",
        "The trace centreline construction is not recognized.",
      );
    if (feature.rule !== "any" || feature.bias !== undefined)
      return refuse(
        "arc-routing-rule-conflict",
        "A circular arc requires rule any and no routing bias.",
      );
    if (feature.path.points.length !== 3 || (feature.path.breakAfter ?? []).length)
      return refuse(
        "arc-needs-three-points",
        "A circular arc needs exactly three ordered points in one unbroken path.",
      );
    const sketch = doc.features[feature.path.sketch];
    if (sketch?.type === "sketch" && sketch.plane.type === "unwrap")
      return refuse(
        "arc-requires-planar-mount",
        "An analytic circular trace requires a planar mount.",
      );
  }
  const unstated = unstatedConductorProperty(feature.conductor);
  if (unstated) {
    return refuse(
      "conductor-property-unstated",
      `trace "${feature.id}" does not state ${unstated}. This is refused rather than defaulted: a nominal ` +
        `copper thickness or dielectric constant is a number a fab house quotes, and one invented here would be believed.`,
    );
  }
  if (!(feature.width > 0)) {
    return refuse(
      "trace-width-not-positive",
      `trace "${feature.id}" has width ${feature.width}. A width of zero offsets a centreline to nothing.`,
    );
  }

  // THE (u,v) CORRESPONDENCE IS PROVEN, NOT ASSUMED — and it is proven the same way whether the
  // domain is flat or an atlas of flattened faces. The mount is the ANSWER, not a branch.
  const surface = conductorSurface(doc, feature);
  if ("kind" in surface && surface.kind === "refuse") return surface as GeometryRefusal;

  const curves = conductorPathCurves(doc, feature, 2, "a run needs at least two");
  if ("kind" in curves) return curves;

  const centrelines: Chain[] = [];
  for (const curve of curves) {
    const routed = routeCentreline(feature, curve);
    if ("kind" in routed) return routed;
    centrelines.push(routed);
  }

  // ROUTE, THEN MOUNT. The lift and the measurement are of the COPPER — `route`'s output, corners
  // included — and not of the points the author clicked.
  const mount = mountOn(surface as ConductorSurface, feature, centrelines);
  if ("kind" in mount && mount.kind === "refuse") return mount as GeometryRefusal;

  const offsetParams: Record<string, unknown> = { width: feature.width };
  if (feature.join) offsetParams.join = feature.join;
  if (feature.cap) offsetParams.cap = feature.cap;
  const regions: Region[] = [];
  for (const centreline of centrelines) {
    const offsetted = evaluateGeometry(
      geometryRegistry(),
      "offset",
      offsetParams,
      chainValue(centreline),
      {
        dim: "1D",
        vertexCount: chainVertices(centreline).length,
        closed: centreline.closed,
        simple: chainIsSimple(centreline),
      },
      PORTABLE_ONLY,
    );
    if (offsetted.kind === "refuse") return offsetted;
    if (offsetted.value.dim !== "2D") {
      return refuse(
        "offset-produced-wrong-rung",
        `offset returned ${offsetted.value.dim}, not a region`,
      );
    }
    regions.push(offsetted.value.region);
  }

  const patches = conductorPlanPatches(mount as ConductorMount, regions, `trace "${feature.id}"`);
  if ("kind" in patches) return patches;

  return {
    feature: feature.id,
    centrelines,
    lengthMm: conductorLengthMm(mount as ConductorMount, centrelines),
    regions,
    mount: mount as ConductorMount,
    patches,
    layer: feature.layer.name,
    distanceMm: feature.conductor.finishedThicknessMm,
    bodyMeta: conductorBodyMeta(feature),
  };
}

/**
 * The 2D->3D rung, as a REFUSAL rather than a throw.
 *
 * Every other rung above returns `GeometryRefusal` and the caller sees one sentence naming what
 * failed; a throw from this one would be the only way a conductor could fail that a caller had to
 * catch. `conductorPatches` throws because it is the pure geometry and its preconditions are
 * programming errors from anywhere else; here they are a document a user can fix.
 */
function conductorPlanPatches(
  mount: ConductorMount,
  regions: readonly Region[],
  what: string,
): ConductorPatch[] | GeometryRefusal {
  // ONE CURVE AT A TIME. Two curves either side of a seam can land on the SAME chart, and their
  // copper is two pieces of it — cutting them together would ask a chart for one patch holding both.
  const out: ConductorPatch[] = [];
  try {
    for (const region of regions) {
      const rings = regionRings(region);
      out.push(...conductorPatches(conductorAtlas(mount, rings), rings, what));
    }
  } catch (e) {
    return refuse("conductor-region-has-no-patches", e instanceof Error ? e.message : String(e));
  }
  return out;
}

/**
 * A POUR'S PLAN — the SAME ladder, one rung shorter, and that is the whole of "a zone is a region
 * swept on a plane".
 *
 * `EdaCopper.zones` rode as verbatim KiCad `SList` s-expressions because "an unfilled outline and a
 * fill result are the same form". They are — IN THE EXCHANGE FORMAT, which is where that fact now
 * lives. Here a pour is a closed boundary routed under the conductor's own angle rule and extruded
 * through the conductor's own finished thickness: it reaches {@link buildTraceSolid} unchanged,
 * carries {@link conductorBodyMeta} unchanged, and needs no arm of its own anywhere downstream.
 *
 * THE BOUNDARY IS THE REGION. There is no `offset` rung: a pour states an area directly rather than
 * a centreline to be widened, so the closed chain's own vertices ARE the ring. That is one rung
 * skipped, not a second implementation of one — `route` still produces the boundary and every corner
 * the angle rule inserts is in it.
 */
function pourConductorPlan(
  doc: ThreeDDocument,
  feature: CopperPourFeature,
): ConductorPlan | GeometryRefusal {
  const unstated = unstatedConductorProperty(feature.conductor);
  if (unstated) {
    return refuse(
      "conductor-property-unstated",
      `pour "${feature.id}" does not state ${unstated}. This is refused rather than defaulted: a nominal ` +
        `copper thickness or dielectric constant is a number a fab house quotes, and one invented here would be believed.`,
    );
  }

  const surface = conductorSurface(doc, feature);
  if ("kind" in surface && surface.kind === "refuse") return surface as GeometryRefusal;

  if ((feature.path.breakAfter ?? []).length)
    return refuse(
      "pour-boundary-broken",
      `pour "${feature.id}" breaks its drawn curve. A pour states ONE closed boundary — the area it ` +
        `fills — and a boundary with a gap in it encloses nothing.`,
    );
  const curves = conductorPathCurves(doc, feature, 3, "an area needs at least three");
  if ("kind" in curves) return curves;
  const pts = curves[0]!;

  // The boundary CLOSES: the route runs the authored points and then back to the first, so the angle
  // rule shapes the closing leg exactly as it shapes every other one. A pour whose last point is the
  // first is not re-closed — that is the author already having drawn it.
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const closes = Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-9;
  const ring = routeCentreline(feature, closes ? pts : [...pts, first]);
  if ("kind" in ring) return ring;
  const centreline: Chain = { segments: ring.segments, closed: true };

  const mount = mountOn(surface as ConductorSurface, feature, [centreline]);
  if ("kind" in mount && mount.kind === "refuse") return mount as GeometryRefusal;

  const vertices = chainVertices(centreline);
  // The closing vertex repeats the first; a ring states each corner once.
  const rings = [
    vertices.length > 1 &&
    Math.abs(vertices[0]!.x - vertices[vertices.length - 1]!.x) < 1e-12 &&
    Math.abs(vertices[0]!.y - vertices[vertices.length - 1]!.y) < 1e-12
      ? vertices.slice(0, -1)
      : vertices,
  ];
  if (rings[0]!.length < 3) {
    return refuse(
      "pour-boundary-encloses-nothing",
      `pour "${feature.id}" routes to ${rings[0]!.length} distinct corner(s); an area needs three.`,
    );
  }

  const region: Region = { rings };
  const patches = conductorPlanPatches(mount as ConductorMount, [region], `pour "${feature.id}"`);
  if ("kind" in patches) return patches;

  return {
    feature: feature.id,
    centrelines: [centreline],
    lengthMm: conductorLengthMm(mount as ConductorMount, [centreline]),
    regions: [region],
    mount: mount as ConductorMount,
    patches,
    layer: feature.layer.name,
    distanceMm: feature.conductor.finishedThicknessMm,
    bodyMeta: conductorBodyMeta(feature),
  };
}

/**
 * THE PLAN FOR ANY CONDUCTOR THAT PRODUCES A REGION — one door, so a caller never switches on type.
 *
 * `pourConductorPlan` is module-private BECAUSE this is that door: an exported second entry point is
 * an invitation to switch on the type at the call site, which is the special-casing this package
 * exists to delete — and its only outside references would be tests.
 *
 * `parasitic extraction`, the board simulator and the 3D projection all want "the conductors in this
 * document and what each one lays down". Asking them to know which of two functions to call would be
 * the special-casing this package exists to delete.
 */
export function conductorPlan(
  doc: ThreeDDocument,
  feature: PcbTraceFeature | CopperPourFeature,
): ConductorPlan | GeometryRefusal {
  return feature.type === "pcbTrace"
    ? traceConductorPlan(doc, feature)
    : pourConductorPlan(doc, feature);
}

/**
 * A region's rings split into OUTER and HOLES, by AREA rather than by position.
 *
 * `Region.rings` distinguishes the two by WINDING, deliberately and correctly — but a kernel face
 * wants them named, and "ring zero is the outer one" is an assumption about the producer rather than
 * a fact about the value. A constant-width offset of a CLOSED centreline is an annulus: two rings, and
 * which comes first is `strokeToPath`'s business, not this file's. The largest absolute area is the
 * boundary and everything inside it is a hole — which is true of any region a planar offset produces.
 */
export function regionRings(region: Region): {
  outer: [number, number][];
  holes: [number, number][][];
} {
  const rings = region.rings.filter((r) => r.length >= 3);
  if (rings.length === 0) {
    throw new Error(
      "a conductor's region has no ring with three or more points — there is no face to extrude, and an " +
        "empty face silently produces no body rather than an error a user can act on",
    );
  }
  const area = (r: readonly { x: number; y: number }[]): number => {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
      const p = r[i]!;
      const q = r[(i + 1) % r.length]!;
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  };
  let outerIndex = 0;
  let best = -1;
  for (const [i, r] of rings.entries()) {
    const a = area(r);
    if (a > best) {
      best = a;
      outerIndex = i;
    }
  }
  const pts = (r: readonly { x: number; y: number }[]): [number, number][] =>
    r.map((p) => [p.x, p.y] as [number, number]);
  return {
    outer: pts(rings[outerIndex]!),
    holes: rings.filter((_, i) => i !== outerIndex).map(pts),
  };
}

/* ── vias and plated holes: the same barrel, two bands ──────────────────────────────────────────── */

/** One barrel: a cylinder spanning the layer planes, at a point the sketch placed. */
export interface BarrelPlan {
  /** The sketch point that placed it. */
  point: Id;
  /** Centre in the outermost layer plane's (u,v) mm — READ from the sketch point, never stored here. */
  at: [number, number];
  /** Finished hole diameter, mm. */
  drillMm: number;
  /** Outer diameter of the plated barrel and its annular pads, mm. */
  padDiameterMm: number;
  /** Where the barrel starts and ends along the plane normal, mm, measured from the document origin. */
  fromElevationMm: number;
  toElevationMm: number;
  /**
   * Where the barrel starts along the normal, RELATIVE TO THE PLACEMENT PLANE — the number a kernel
   * needs, because it builds the cylinder from a point it got by lifting `at` out of that plane.
   * Carried alongside the absolute elevations rather than left to each caller to subtract, so the two
   * cannot disagree.
   */
  axisOffsetMm: number;
  /**
   * Barrel length, mm — the plane span plus ONE copper thickness.
   *
   * A layer plane is that layer's BOTTOM face (W4's datum convention) and copper extrudes along `+n`
   * from it, so the barrel runs from the lowest layer's bottom face to the highest layer's TOP face:
   * `(hi - lo) + t`, not `+ 2t`. See {@link viaPlan} for the measurement that corrected this.
   */
  lengthMm: number;
}

export interface ViaPlan {
  feature: Id;
  /** The plane the placement points live in — the sketch's own plane, PROVEN to be a declared layer. */
  plane: Id;
  /** The copper layers the barrel touches, as declared. */
  layers: string[];
  barrels: BarrelPlan[];
  bodyMeta: BodyMeta;
}

/**
 * The barrels a via or plated hole produces.
 *
 * The centres are READ from the sketch points on every call rather than copied onto the feature, and
 * that is exactly what makes a via constrainable by machinery that already exists: solve the sketch
 * and the barrel moves, because there is no second copy of the position to go stale. A separate
 * via-placement type would have had to rebuild `distance`, `midpoint` and `symmetric` for itself.
 */
export function viaPlan(
  doc: ThreeDDocument,
  feature: GenerateViaFeature | PlatedHoleFeature,
): ViaPlan | GeometryRefusal {
  const unstated = unstatedConductorProperty(feature.conductor);
  if (unstated) {
    return refuse(
      "conductor-property-unstated",
      `${feature.type} "${feature.id}" does not state ${unstated}.`,
    );
  }
  if (!(feature.drillMm > 0) || !(feature.padDiameterMm > feature.drillMm)) {
    return refuse(
      "via-annulus-not-positive",
      `${feature.type} "${feature.id}" has drill ${feature.drillMm} mm and pad ${feature.padDiameterMm} mm. ` +
        `The pad must be larger than the hole it surrounds, or there is no annular ring to land on.`,
    );
  }

  // A BARREL JOINS PARALLEL PLANES AT DECLARED OFFSETS — that is what gives it a length — so every
  // layer it touches must name one. An unwrapped curved surface has no such plane and a via on one is
  // not a thing this rung can build; it is refused by name rather than placed at an invented height.
  const sketchPlane = doc.features[feature.at.sketch];
  if (!sketchPlane || sketchPlane.type !== "sketch") {
    return refuse(
      "path-sketch-missing",
      `"${feature.at.sketch}" is not a sketch feature in this document.`,
    );
  }
  const on = sketchPlane.plane;
  const placementPlane =
    on.type === "datum" ? feature.layers.find((l) => l.plane === on.plane) : undefined;
  if (!placementPlane || placementPlane.plane === undefined) {
    return refuse(
      "sketch-not-on-its-layer-plane",
      `${feature.type} "${feature.id}" places its points in sketch "${feature.at.sketch}", which is not drawn on ` +
        `any of the copper layer planes it declares (${feature.layers.map((l) => l.name).join(", ")}). A barrel is ` +
        `placed in one of the planes it joins; a sketch somewhere else names coordinates that mean something different.`,
    );
  }

  let at: [number, number][];
  const elevations: number[] = [];
  try {
    at = pathPoints(doc, feature.id, feature.at.sketch, feature.at.points);
    if (feature.layers.length < 2) {
      return refuse(
        "barrel-spans-one-layer",
        `${feature.type} "${feature.id}" declares ${feature.layers.length} copper layer(s); a barrel joins layers.`,
      );
    }
    for (const layer of feature.layers) {
      const plane: DatumPlane | undefined =
        layer.plane === undefined ? undefined : doc.planes?.[layer.plane];
      if (!plane) {
        return refuse(
          "layer-plane-missing",
          `${feature.type} "${feature.id}" touches copper layer "${layer.name}", whose datum plane ` +
            `"${layer.plane ?? "(none — the layer is a curved surface)"}" is not in this document.`,
        );
      }
      elevations.push(planeElevation(plane));
    }
  } catch (e) {
    if (e instanceof TerminalError) return refuse(e.code, e.message);
    throw e;
  }

  const lo = Math.min(...elevations);
  const hi = Math.max(...elevations);
  if (hi - lo < 1e-9) {
    return refuse(
      "barrel-has-no-span",
      `${feature.type} "${feature.id}" touches ${feature.layers.length} layers whose planes are all at the same ` +
        `elevation. A barrel of zero length joins nothing, and this is a layer stack that has not been laid out.`,
    );
  }
  // ── WHERE THE BARREL STARTS AND STOPS, DERIVED FROM W4's DATUM CONVENTION ─────────────────────
  //
  // A LAYER PLANE IS THAT LAYER'S BOTTOM FACE. `packages/applets/eda`'s `datumElevations` says so in
  // words — "millimetres from the datum conductor's bottom face to THIS layer's bottom face,
  // positive upward" — and `layer-planes.ts` generates the planes from exactly those offsets. A
  // trace's copper is then extruded along `+n` FROM that plane, so every layer's copper occupies
  // `[E, E + t]`.
  //
  // A through barrel therefore spans from the BOTTOM face of the lowest copper to the TOP face of
  // the highest: `[lo, hi + t]`, length `(hi - lo) + t`.
  //
  // This read `[lo - t, hi + t]`, length `(hi - lo) + 2t`, on the reasoning that "the planes are the
  // copper's own surfaces, so the conductor lands IN them" — which is true of the TOP surface and
  // false of the bottom, because both layers extrude the same way. Two conventions inside one work
  // package, disagreeing by one copper thickness: on this file's own fixture (planes at z = 0 and
  // z = 1.6, t = 0.035) it produced a 1.670 mm barrel whose bottom face sat at z = -0.035, i.e. a
  // 35 µm copper stub protruding out of the back of the board. The correct barrel is 1.635 mm with
  // its bottom face flush at z = 0.
  const t = feature.conductor.finishedThicknessMm;
  const length = hi - lo + t;

  const placementElevation = planeElevation(doc.planes[placementPlane.plane!]!);
  return {
    feature: feature.id,
    plane: placementPlane.plane!,
    layers: feature.layers.map((l) => l.name),
    barrels: at.map((p, i) => ({
      point: feature.at.points[i]!,
      at: p,
      drillMm: feature.drillMm,
      padDiameterMm: feature.padDiameterMm,
      fromElevationMm: lo,
      toElevationMm: hi + t,
      axisOffsetMm: lo - placementElevation,
      lengthMm: length,
    })),
    bodyMeta: conductorBodyMeta(feature),
  };
}

/** Whether this feature is a conductor — the ones that produce a body of copper. */
export function isConductor(feature: Feature): boolean {
  return CONDUCTOR_TYPES.has(feature.type);
}
