// THE ATLASES THE TESTS ARE ABOUT, written once so every clause argues about the same geometry.
//
// These are not toys. `bevelAtlas` is Jacob's motivating case verbatim — *"a MIC has traces rounding a
// beveled corner, connecting to something, and then turning 90deg and rounding another beveled
// corner"* — and it is DEVELOPABLE, so it flattens exactly, in closed form, with no mesh and no
// numerical solve. `fullCylinderAtlas` is the FFC case (a flat flex circuit wrapped onto a barrel) and
// it is the one that forces a seam for a topological reason rather than a distortional one.
//
// Exported from the package because a fixture that only tests can build is a fixture nothing else can
// check against — and because W5/W6 lift traces onto exactly these shapes.

import type { Id } from "../ids";
import type { FittedChartMap, UnwrapChart } from "./chart";
import { IDENTITY_PLACEMENT } from "./chart";
import type { UnwrapDomainSpec, UnwrapIdentification } from "./domain";
import { buildUnwrapDomain } from "./domain";
import type { UnwrapDomain } from "./domain";
import type { ConicalSurface, CylindricalSurface, PlanarSurface } from "./surface";
import { orthonormalFrame } from "./surface";
import { fitConformalMap } from "./fit";

/** A planar chart written with explicit axes — `axis` is `xAxis × yAxis`, the face normal. */
function planeChart(
  id: Id,
  origin: [number, number, number],
  xAxis: [number, number, number],
  yAxis: [number, number, number],
  uMax: number,
  vMin: number,
  vMax: number,
): UnwrapChart {
  const axis: [number, number, number] = [
    xAxis[1] * yAxis[2] - xAxis[2] * yAxis[1],
    xAxis[2] * yAxis[0] - xAxis[0] * yAxis[2],
    xAxis[0] * yAxis[1] - xAxis[1] * yAxis[0],
  ];
  const surface: PlanarSurface = { kind: "plane", origin, xAxis, yAxis, axis };
  return { id, surface, rect: { uMin: 0, uMax, vMin, vMax } };
}

/**
 * THE ANCHOR every atlas below declares.
 *
 * `buildUnwrapDomain` refuses an atlas whose charts all float, because the chart the layout starts
 * from fixes the absolute coordinates of the flat domain — and taking it from array position 0 let a
 * permutation of the chart list move every sketch coordinate on the part. Which chart carries it is a
 * choice about the document; that it is a choice at all is the point.
 */
function anchored(chart: UnwrapChart): UnwrapChart {
  return { ...chart, placement: IDENTITY_PLACEMENT };
}

/**
 * PLANE → BEVEL → PLANE → BEVEL → PLANE, along one direction: a corrugated rail with two constant-
 * radius fillets. Five charts, four identifications, ZERO seams.
 *
 * The geometry, in the y = anything cross-section (the rails run along +Y):
 *
 *      z=0  ──────────────┐                              top    (12 mm)
 *                          ╲  r = 3 fillet, u ∈ [-π/2, 0]
 *      x=0                  │                            web    (9 mm)
 *                           ╱ r = 3 fillet
 *      z=-12 ──────────────┘                             foot   (10 mm)
 *
 * Every fillet is a portion of a CYLINDER, and a cylinder is developable — which is why the whole
 * path flattens EXACTLY. The unwrapped width is the classic bend allowance,
 * `12 + 3·(π/2) + 9 + 3·(π/2) + 10`, computed nowhere in the implementation.
 */
export const BEVEL_RADIUS = 3;
export const BEVEL_LENGTH = 20;
export const BEVEL_TOP = 12;
export const BEVEL_WEB = 9;
export const BEVEL_FOOT = 10;

export function bevelSpec(id = "unwrap_bevel"): UnwrapDomainSpec {
  const r = BEVEL_RADIUS;
  const L = BEVEL_LENGTH;

  // The first fillet, spanning the corner between the top face (z = 0) and the web (x = 0).
  // THE ANCHOR: this atlas declares the UPPER FILLET as the chart its flat domain is measured from,
  // so the rail runs x = -16.71 (the far edge of the top face) to x = 23.71 (the far edge of the
  // foot). Which chart carries it is a choice about the document and nothing more; that it is a
  // CHOICE rather than "whichever chart is first in the array" is the whole point — see
  // `buildUnwrapDomain`'s anchor refusal.
  const fillet1: UnwrapChart = {
    id: "fillet1",
    placement: IDENTITY_PLACEMENT,
    surface: {
      kind: "cylinder",
      origin: [-r, 0, -r],
      xAxis: [1, 0, 0],
      yAxis: [0, 0, -1],
      axis: [0, 1, 0],
      radius: r,
    },
    rect: { uMin: -Math.PI / 2, uMax: 0, vMin: 0, vMax: L },
  };
  // The second fillet, between the web (x = 0) and the foot. Its centre sits at (-r, ., zFoot + r), so
  // e_r sweeps from +x (the web tangent) to -z (the foot tangent): u runs 0 .. +π/2, the opposite way
  // round from the first fillet, which is what makes the rail turn back rather than spiral.
  const zFoot = -(2 * r + BEVEL_WEB);
  const fillet2: UnwrapChart = {
    id: "fillet2",
    surface: {
      kind: "cylinder",
      origin: [-r, 0, zFoot + r],
      xAxis: [1, 0, 0],
      yAxis: [0, 0, -1],
      axis: [0, 1, 0],
      radius: r,
    },
    rect: { uMin: 0, uMax: Math.PI / 2, vMin: 0, vMax: L },
  };

  const top = planeChart("top", [-r, 0, 0], [-1, 0, 0], [0, 1, 0], BEVEL_TOP, 0, L);
  const web = planeChart("web", [0, 0, -r], [0, 0, -1], [0, 1, 0], BEVEL_WEB, 0, L);
  const foot = planeChart("foot", [-r, 0, zFoot], [-1, 0, 0], [0, 1, 0], BEVEL_FOOT, 0, L);

  const span = { from: 0, to: L };
  const identifications: UnwrapIdentification[] = [
    {
      id: "j_top_fillet1",
      label: "top face ↔ upper fillet",
      a: { chart: "top", edge: { param: "u", at: 0, ...span } },
      b: { chart: "fillet1", edge: { param: "u", at: -Math.PI / 2, ...span } },
    },
    {
      id: "j_fillet1_web",
      label: "upper fillet ↔ web",
      a: { chart: "fillet1", edge: { param: "u", at: 0, ...span } },
      b: { chart: "web", edge: { param: "u", at: 0, ...span } },
    },
    {
      id: "j_web_fillet2",
      label: "web ↔ lower fillet",
      a: { chart: "web", edge: { param: "u", at: BEVEL_WEB, ...span } },
      b: { chart: "fillet2", edge: { param: "u", at: 0, ...span } },
    },
    {
      id: "j_fillet2_foot",
      label: "lower fillet ↔ foot",
      a: { chart: "fillet2", edge: { param: "u", at: Math.PI / 2, ...span } },
      b: { chart: "foot", edge: { param: "u", at: 0, ...span } },
    },
  ];
  return { id, charts: [fillet1, top, web, fillet2, foot], identifications, isometric: true };
}

export function bevelAtlas(): UnwrapDomain {
  return buildUnwrapDomain(bevelSpec());
}

/**
 * A FULL CYLINDER — the FFC case, and the one that forces a seam TOPOLOGICALLY.
 *
 * A tube is not a disc, so no map flattens it without a cut. The identification between its own two
 * ends is that cut: a seam, which is a cut in 2D that is NOT a cut in 3D. A trace crossing it is one
 * continuous conductor.
 */
export const BARREL_RADIUS = 12;
export const BARREL_HEIGHT = 30;

export function barrelSpec(withSeam = true, id = "unwrap_barrel"): UnwrapDomainSpec {
  const chart: UnwrapChart = {
    id: "barrel",
    surface: {
      kind: "cylinder",
      ...orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]),
      radius: BARREL_RADIUS,
    },
    rect: { uMin: 0, uMax: 2 * Math.PI, vMin: 0, vMax: BARREL_HEIGHT },
    placement: IDENTITY_PLACEMENT,
  };
  const seam: UnwrapIdentification = {
    id: "seam_barrel",
    label: "barrel seam",
    a: { chart: "barrel", edge: { param: "u", at: 0, from: 0, to: BARREL_HEIGHT } },
    b: { chart: "barrel", edge: { param: "u", at: 2 * Math.PI, from: 0, to: BARREL_HEIGHT } },
  };
  return {
    id,
    charts: [chart],
    identifications: withSeam ? [seam] : [],
    isometric: true,
  };
}

export function barrelAtlas(): UnwrapDomain {
  return buildUnwrapDomain(barrelSpec());
}

/** A doubly-curved patch: a moulded boss. Declaring THIS isometric is a refusal. */
export const DOME_RADIUS = 25;

export function domeSpec(isometric: boolean, id = "unwrap_dome"): UnwrapDomainSpec {
  const chart: UnwrapChart = {
    id: "dome",
    surface: {
      kind: "sphere",
      ...orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]),
      radius: DOME_RADIUS,
    },
    rect: { uMin: -0.6, uMax: 0.6, vMin: 0, vMax: Math.PI / 3 },
    placement: IDENTITY_PLACEMENT,
  };
  return { id, charts: [chart], isometric };
}

export function domeAtlas(): UnwrapDomain {
  return buildUnwrapDomain(domeSpec(false));
}

/** A torus patch — the case where the mean distortion is a lie in both directions at once. */
export function tubeSpec(id = "unwrap_tube"): UnwrapDomainSpec {
  const chart: UnwrapChart = {
    id: "tube",
    surface: {
      kind: "torus",
      ...orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]),
      majorRadius: 20,
      minorRadius: 5,
    },
    rect: { uMin: -0.5, uMax: 0.5, vMin: -Math.PI + 0.4, vMax: Math.PI - 0.4 },
    placement: IDENTITY_PLACEMENT,
  };
  return { id, charts: [chart], isometric: false };
}

export function tubeAtlas(): UnwrapDomain {
  return buildUnwrapDomain(tubeSpec());
}

/**
 * A DEVELOPABLE patch flattened NUMERICALLY instead of in closed form — a cylinder strip whose map is
 * a fit rather than the exact `(R·u, v)`.
 *
 * Not a thing anyone would author on purpose: it exists because a fitted map is the only way a patch
 * can be developable and still fail to unwrap isometrically, which is the one case that exercises the
 * second half of the isometry proof. Phase 1's closed forms are exact by construction, so without
 * this the check would be a guard nobody could break — and a guard nobody can break is a green tick
 * that means "not examined".
 */
export function fittedCylinderChart(): UnwrapChart {
  const base: UnwrapChart = {
    id: "fitted_strip",
    surface: {
      kind: "cylinder",
      ...orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]),
      radius: BARREL_RADIUS,
    },
    rect: { uMin: 0, uMax: 1.2, vMin: 0, vMax: 10 },
    placement: IDENTITY_PLACEMENT,
  };
  return { ...base, map: fitConformalMap(base, { scaffold: 10 }) };
}

/** The moulded boss, flattened CONFORMALLY: angles preserved, area paid — and honest about it. */
export function conformalDomeSpec(id = "unwrap_dome_conformal"): UnwrapDomainSpec {
  const base = domeSpec(false).charts[0]!;
  return {
    id,
    charts: [{ ...base, id: "dome", map: fitConformalMap(base, { scaffold: 12 }) }],
    isometric: false,
    // The fit is judged against a number that is STATED. 10 microns over a 25 mm boss is two orders
    // below anything a moulding process holds, and the fit lands an order below it again — so this
    // admits the map on the merits rather than by being drawn round it.
    fitTolerance: 0.01,
  };
}

export function conformalDomeAtlas(): UnwrapDomain {
  return buildUnwrapDomain(conformalDomeSpec());
}

/**
 * A MILLED CHANNEL — plane, half-cylinder groove, plane — every chart developable, the two flat faces
 * in the SAME plane, and the groove between them very much not.
 *
 * This is the shape that broke `planarRunFacts`'s precondition: a two-vertex run from the left face
 * to the right face has both ENDS on `z = 0` with normal `+z`, so a vertex-only test called it
 * coplanar and admitted it to a microstrip closed form — while the trace it describes dives 3 mm into
 * the groove and back out. Adding a midpoint to the same run on the same part flipped the answer,
 * which is the tell: the proof was of the polyline, not of the geometry. A channel in a face is about
 * as ordinary as a feature gets, which is why this is the fixture and not a contrived one.
 */
export const CHANNEL_RADIUS = 3;
export const CHANNEL_LENGTH = 20;
export const CHANNEL_FACE = 8;

export function channelSpec(id = "unwrap_channel"): UnwrapDomainSpec {
  const r = CHANNEL_RADIUS;
  const L = CHANNEL_LENGTH;
  // The groove: a half-cylinder hanging below z = 0, centred on the origin and running along +Y.
  // u sweeps from -π (the -x lip) to 0 (the +x lip) through -π/2, the bottom of the channel.
  const groove: UnwrapChart = {
    id: "groove",
    surface: {
      kind: "cylinder",
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 0, 1],
      axis: [0, 1, 0],
      radius: r,
    } satisfies CylindricalSurface,
    rect: { uMin: -Math.PI, uMax: 0, vMin: 0, vMax: L },
  };
  // The left face runs from x = -r outwards in -x; the right face from x = +r outwards in +x. Both
  // lie in z = 0, so they are the SAME plane — the case a run may legitimately be coplanar across.
  const left = anchored(planeChart("left", [-r, 0, 0], [-1, 0, 0], [0, 1, 0], CHANNEL_FACE, 0, L));
  const right = planeChart("right", [r, 0, 0], [1, 0, 0], [0, 1, 0], CHANNEL_FACE, 0, L);
  const span = { from: 0, to: L };
  return {
    id,
    charts: [left, groove, right],
    identifications: [
      {
        id: "j_left_groove",
        label: "left face ↔ groove",
        a: { chart: "left", edge: { param: "u", at: 0, ...span } },
        b: { chart: "groove", edge: { param: "u", at: -Math.PI, ...span } },
      },
      {
        id: "j_groove_right",
        label: "groove ↔ right face",
        a: { chart: "groove", edge: { param: "u", at: 0, ...span } },
        b: { chart: "right", edge: { param: "u", at: 0, ...span } },
      },
    ],
    isometric: true,
  };
}

export function channelAtlas(): UnwrapDomain {
  return buildUnwrapDomain(channelSpec());
}

/**
 * A CONICAL BEVEL — the other half of the motivating MID case, and the one nothing exercised.
 *
 * W16's brief says it in as many words: *"a constant-radius fillet or bevel between two planar faces
 * is a portion of a CYLINDER or a CONE, and both are DEVELOPABLE."* Every acceptance test was written
 * on cylindrical fillets, so `chartLocal`'s developed sector, its `tryLocalToParam` inverse (whose own
 * comment warns about the `ρ·sinα − R` mis-rearrangement) and its isometry were shipped unasserted.
 *
 * The anchor is the classical development of a cone: a frustum's lateral surface unrolls to a plane
 * ANNULAR SECTOR whose inner radius is `R/sinα`, whose outer radius is `(R + h·sinα)/sinα`, and whose
 * opening angle is `Δu·sinα` — so an arc at height `v` is `(R + v·sinα)·Δu`, exactly the arc length of
 * the real circle of radius `R + v·sinα` there. None of that expression appears in the implementation.
 */
export const CONE_RADIUS = 8;
export const CONE_HALF_ANGLE = Math.PI / 6;
export const CONE_SPAN = 0.9;
export const CONE_HEIGHT = 10;

export function coneSpec(id = "unwrap_cone"): UnwrapDomainSpec {
  const chart: UnwrapChart = {
    id: "cone",
    surface: {
      kind: "cone",
      ...orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]),
      radius: CONE_RADIUS,
      halfAngle: CONE_HALF_ANGLE,
    } satisfies ConicalSurface,
    rect: { uMin: 0, uMax: CONE_SPAN, vMin: 0, vMax: CONE_HEIGHT },
    placement: IDENTITY_PLACEMENT,
  };
  return { id, charts: [chart], isometric: true };
}

export function coneAtlas(): UnwrapDomain {
  return buildUnwrapDomain(coneSpec());
}

/**
 * A PLANAR patch whose flattening STRETCHES — flat geometry, non-isometric map.
 *
 * Not a thing anyone would author on purpose, and it exists for the same reason
 * {@link fittedCylinderChart} does: it is the ONLY way the middle conjunct of "flat" can be reached.
 * A plane's closed form is `(u,v) ↦ (u,v)`, an isometry by construction, so no analytic chart can be
 * flat and mis-scaled at once — and a chart whose map came from the numerical path can. Without it,
 * `chartPlane`'s unit-scale test is a guard nobody can break, and a fitted planar patch whose map
 * stretched by 30% would be reported `coplanar: true` and handed to Hammerstad–Jensen with a width
 * that is not the width of the copper.
 *
 * The map is a degree-1 tensor-product Bernstein — the exact linear map `x = 1.3·u`, `y = v` written
 * in the basis `chart.ts` evaluates — so it is a legal fitted map and nothing about it is a stub.
 */
export const STRETCH_FACTOR = 1.3;

export function stretchedPlaneChart(): UnwrapChart {
  const base = anchored(planeChart("stretched", [0, 0, 0], [1, 0, 0], [0, 1, 0], 10, 0, 6));
  const r = base.rect;
  // Bernstein degree 1 over the normalized rectangle: the corner coefficients ARE the corner values.
  const map: FittedChartMap = {
    kind: "fitted",
    degreeU: 1,
    degreeV: 1,
    x: [
      [STRETCH_FACTOR * r.uMin, STRETCH_FACTOR * r.uMin],
      [STRETCH_FACTOR * r.uMax, STRETCH_FACTOR * r.uMax],
    ],
    y: [
      [r.vMin, r.vMax],
      [r.vMin, r.vMax],
    ],
    scaffold: 2,
    residual: 0,
  };
  return { ...base, map };
}

export function stretchedPlaneSpec(id = "unwrap_stretched"): UnwrapDomainSpec {
  return { id, charts: [stretchedPlaneChart()], isometric: false, fitTolerance: 1e-9 };
}
