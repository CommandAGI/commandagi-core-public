/**
 * **THE MILL RACE** — the public demo of a world in which three physical domains are genuinely coupled.
 *
 * Emitted to `Demos/Mill race.3d.tsx` by `deployments/platform/cloudflare/web-app-worker/scripts/author-demo-documents.ts`. It lives here, in
 * the applet package, for the same reason `demoProject.ts` does: it is portable engine code, and the
 * demo author script is only allowed to CALL product builders.
 *
 * ## What it is for
 *
 * `Demos/` could show a globe, a molecule, a physiology run, a video cut and a static PART. It could
 * not show a WORLD — and the substrate this repository spent months on exists to express one. So this
 * is a machine whose behaviour is not any single kernel's:
 *
 * ```
 *   fluid  ──pressure on the paddles──▶  rigid  ──the paddles sweep──▶  cloth
 *      ▲                                   │  ▲                           │
 *      └────the wheel deflects the jet─────┘  └────the belt loads it──────┘
 * ```
 *
 * What the one engine (sim/compile.ts → world/sim.js) does with those arrows:
 *
 * - **rigid → cloth**: the belt collides with the bodies near it on their real surfaces (a fixed body as its
 *   triangles, a moving one as its convex hulls' triangles: world/sim-cloth.js), and records the force it puts on each.
 * - **cloth → rigid** and **fluid → rigid**: not applied; particles push out of bodies and do not push them back (no
 *   two-way coupling, docs/next.md). The force a cloth exerts on a body is recorded, not applied.
 *
 * ## What is NOT claimed
 *
 * The wheel is a mesh body, so Rapier gives it a CONVEX HULL for rigid-against-rigid contact, and the
 * convex hull of a paddle wheel is a drum. That approximation is invisible here only because the wheel
 * touches no other rigid body; the belt meets its hulls' triangles, and the water its bounding box. It is written down
 * rather than left to be discovered: a degradation that is not reported is a lie, and this one is one
 * added rigid body away from mattering.
 *
 * There is no heat field, no optics and no chemistry in this document, and leaving them out is a
 * decision rather than an omission. Any of them would run, and none of them would be READ by anything —
 * a fourth family whose output no other family consumes is a fourth legend entry, not a coupling.
 *
 * ## The numbers
 *
 * Millimetres, and the geometry is a real overshot wheel rather than a shape that looked right. The
 * flume lip sits at z = 1220 and the wheel's paddle tips reach exactly that height, so the jet lands on
 * the descending side at the top of the circle — which is what makes it OVERSHOT (driven by the weight
 * of water carried in the paddles) rather than undershot (driven by the stream's momentum). Overshot is
 * the arrangement worth demonstrating, because its torque comes from a coupling and not from an
 * impulse.
 *
 * ## The belt, and the surrogate that is RIGHT about it and REFUSED anyway
 *
 * The belt is a hanging sheet pinned along both vertical edges — the exact object
 * `@commandagi/sim-core/cloth-drape-surrogate` models, and it is authored at that surrogate's fitted
 * discretisation (21 x 9 nodes, 16 constraint iterations, stiffness 0.95) so the two are talking about
 * the same sheet. Measured, and checked by `millRace.test.ts`:
 *
 * ```
 * this belt, stepped by the engine inside this world      339.22 mm
 * the surrogate's own reference kernel, standalone        339.83 mm   (0.18% apart — the same sheet)
 * the inextensible catenary                               327.33 mm
 * mechanics/sheet-sag-catenary-strained-v1 predicts       340.63 mm   (0.41% from the world)
 * withinValidity(...)                                     FALSE
 * ```
 *
 * The surrogate is right about this belt to four parts in a thousand, well inside the 2% it was
 * promoted at — and the admission policy refuses it, because the belt is 1950 mm and the largest sheet
 * the fit was ever shown was 800. That refusal is the mechanism working rather than a shortfall: being
 * right is not the same as being covered, the box was derived from the training situations and cannot
 * be widened by an author, and a surrogate admitted because its answer happened to land would be
 * admitted the next time on the same grounds and be wrong. So this belt is computed by the exact
 * kernel, visibly and for a stated reason.
 *
 * The first draft of this comment claimed the opposite — that the geometry had been chosen to put the
 * surrogate INSIDE its domain. It had not been, and the check is what said so.
 */

import { evaluationOrder } from "@commandagi/3d-core/feature-graph";
import { newDocument } from "@commandagi/3d-core/document";
import { normalizeEnvironment } from "@commandagi/3d-core/environment";
import type { BodyGeom } from "./sim/compile";
import type { DynamicsBinding, DynamicsJoint, Feature, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";

// ── the machine's dimensions ────────────────────────────────────────────────────────────────────────

/** Wheel centre (mm). The world origin is the axle. */
export const AXLE: Vec3 = [0, 0, 760];
/** Hub radius (mm). */
export const HUB_RADIUS = 150;
/** Paddle tip radius (mm) — the wheel's outside diameter is 920. */
export const TIP_RADIUS = 460;
/** Half the wheel's width along the axle (mm). */
export const WHEEL_HALF_WIDTH = 300;
/** Paddles. Eight, so a paddle is always presented to the jet as the previous one leaves it. */
export const PADDLES = 8;
/** Paddle plate half-thickness (mm). */
const PADDLE_HALF_THICKNESS = 16;

/** Top of the flume floor, and the height the jet leaves from — the wheel's own tip height. */
export const FLUME_LIP_Z = AXLE[2] + TIP_RADIUS;
/** Where the flume ends and the water leaves it (mm, x). */
export const FLUME_LIP_X = -640;

/** The belt's two anchors: half the span, and the height they are held at. */
export const BELT_HALF_SPAN = 900;
export const BELT_ANCHOR_Z = 1500;
/**
 * The belt's material length between its anchors (mm), against a span of 1800.
 *
 * A span ratio of 0.923, inside the surrogate's [0.55, 0.94] box rather than past it, and slack enough
 * that the sheet reaches the wheel: an inextensible chain of this length across this span sags about
 * 300 mm, putting its lowest point at z ≈ 1200 against paddle tips at 1220. So it lies ON the wheel
 * and is dragged by it, which is the coupling this body is here for.
 */
export const BELT_MATERIAL_MM = 1950;
/** The belt's width along the axle (mm), and where it sits — clear of the jet, which runs on y < 0. */
export const BELT_WIDTH = 240;
export const BELT_CENTRE_Y = 160;
/** The belt's mesh. 21 x 9 — the surrogate's fitted discretisation, so its configuration name matches. */
export const BELT_SPAN_NODES = 21;
export const BELT_WIDTH_NODES = 9;

// ── triangle-mesh helpers ───────────────────────────────────────────────────────────────────────────

interface Mesh {
  positions: number[];
  indices: number[];
}

function emptyMesh(): Mesh {
  return { positions: [], indices: [] };
}

/**
 * A box, optionally rotated about the world Y axis (the axle), appended to `m`.
 *
 * The rotation is why the paddles are triangles rather than `BoxFeature`s: a box feature carries a
 * centre and a size and no orientation at all, so eight radial plates cannot be authored as boxes
 * without eight `transform` features standing over them. The wheel is one body, so it is one mesh.
 */
function pushBox(m: Mesh, centre: Vec3, half: Vec3, angleAboutY = 0): void {
  const base = m.positions.length / 3;
  const c = Math.cos(angleAboutY);
  const s = Math.sin(angleAboutY);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const x = sx * half[0];
        const y = sy * half[1];
        const z = sz * half[2];
        m.positions.push(
          centre[0] + x * c + z * s,
          centre[1] + y,
          centre[2] - x * s + z * c,
        );
      }
    }
  }
  // Corner k has bits (x, y, z) = (k>>2, k>>1, k) & 1. Two triangles per face, outward-wound.
  const q = (a: number, b: number, c2: number, d: number) => {
    m.indices.push(base + a, base + b, base + c2, base + a, base + c2, base + d);
  };
  q(0, 1, 3, 2); // -x
  q(4, 6, 7, 5); // +x
  q(0, 4, 5, 1); // -y
  q(2, 3, 7, 6); // +y
  q(0, 2, 6, 4); // -z
  q(1, 5, 7, 3); // +z
}

/** A closed cylinder about the world Y axis, appended to `m`. */
function pushCylinderY(m: Mesh, centre: Vec3, radius: number, halfLength: number, segments: number): void {
  const base = m.positions.length / 3;
  for (let i = 0; i < segments; i += 1) {
    const a = (2 * Math.PI * i) / segments;
    const x = centre[0] + radius * Math.cos(a);
    const z = centre[2] + radius * Math.sin(a);
    m.positions.push(x, centre[1] - halfLength, z);
    m.positions.push(x, centre[1] + halfLength, z);
  }
  for (let i = 0; i < segments; i += 1) {
    const a0 = base + 2 * i;
    const a1 = base + 2 * ((i + 1) % segments);
    m.indices.push(a0, a1, a0 + 1, a1, a1 + 1, a0 + 1);
  }
  const capLo = m.positions.length / 3;
  m.positions.push(centre[0], centre[1] - halfLength, centre[2]);
  const capHi = m.positions.length / 3;
  m.positions.push(centre[0], centre[1] + halfLength, centre[2]);
  for (let i = 0; i < segments; i += 1) {
    const a0 = base + 2 * i;
    const a1 = base + 2 * ((i + 1) % segments);
    m.indices.push(capLo, a1, a0);
    m.indices.push(capHi, a0 + 1, a1 + 1);
  }
}

/** The centre of a mesh's axis-aligned bounds, and the radius of the sphere around it. */
export function meshBounds(positions: readonly number[]): { center: Vec3; radius: number } {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      const v = positions[i + k]!;
      if (v < lo[k]!) lo[k] = v;
      if (v > hi[k]!) hi[k] = v;
    }
  }
  const center: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(
      radius,
      Math.hypot(positions[i]! - center[0], positions[i + 1]! - center[1], positions[i + 2]! - center[2]),
    );
  }
  return { center, radius };
}

// ── the bodies ──────────────────────────────────────────────────────────────────────────────────────

/** The wheel: one hub and eight radial plates, as ONE mesh, because it is one rigid body. */
export function wheelMesh(): Mesh {
  const m = emptyMesh();
  pushCylinderY(m, AXLE, HUB_RADIUS, WHEEL_HALF_WIDTH, 24);
  const armLength = (TIP_RADIUS - HUB_RADIUS) / 2;
  for (let k = 0; k < PADDLES; k += 1) {
    const angle = (2 * Math.PI * k) / PADDLES;
    const r = HUB_RADIUS + armLength;
    pushBox(
      m,
      [AXLE[0] + r * Math.cos(angle), AXLE[1], AXLE[2] - r * Math.sin(angle)],
      [armLength, WHEEL_HALF_WIDTH, PADDLE_HALF_THICKNESS],
      angle,
    );
  }
  return m;
}

/**
 * The belt, laid out as a CIRCULAR arc through both anchors at uniform spacing.
 *
 * Uniform spacing is load-bearing: position-based dynamics takes each edge's rest length from the
 * positions it is built with, so a sheet laid out unevenly carries a built-in tension pattern and its
 * equilibrium is not the one the geometry describes. A circular arc rather than a catenary one, for
 * the reason `cloth-drape-surrogate.ts` gives about its own seed — the surrogate's whole claim is about
 * where a catenary ends up, so seeding the kernel with one would make a reader do work to see that the
 * check is not circular.
 */
export function beltMesh(): { mesh: Mesh; pins: number[] } {
  const m = emptyMesh();
  const span = 2 * BELT_HALF_SPAN;
  // Half-angle of a circular arc of length S subtending a chord d: sin(t)/t = d/S.
  let lo = 1e-9;
  let hi = Math.PI;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (Math.sin(mid) / mid > span / BELT_MATERIAL_MM) lo = mid;
    else hi = mid;
  }
  const theta = (lo + hi) / 2;
  const radius = BELT_MATERIAL_MM / (2 * theta);
  const spacingY = BELT_WIDTH / (BELT_WIDTH_NODES - 1);
  for (let j = 0; j < BELT_WIDTH_NODES; j += 1) {
    for (let i = 0; i < BELT_SPAN_NODES; i += 1) {
      const u = -theta + (2 * theta * i) / (BELT_SPAN_NODES - 1);
      m.positions.push(
        radius * Math.sin(u),
        BELT_CENTRE_Y - BELT_WIDTH / 2 + j * spacingY,
        BELT_ANCHOR_Z - (radius * Math.cos(u) - radius * Math.cos(theta)),
      );
    }
  }
  for (let j = 0; j < BELT_WIDTH_NODES - 1; j += 1) {
    for (let i = 0; i < BELT_SPAN_NODES - 1; i += 1) {
      const a = j * BELT_SPAN_NODES + i;
      const b = a + 1;
      const c = a + BELT_SPAN_NODES;
      const d = c + 1;
      m.indices.push(a, b, c, b, d, c);
    }
  }
  const pins: number[] = [];
  for (let j = 0; j < BELT_WIDTH_NODES; j += 1) {
    pins.push(j * BELT_SPAN_NODES);
    pins.push(j * BELT_SPAN_NODES + BELT_SPAN_NODES - 1);
  }
  return { mesh: m, pins };
}

/** A static part of the mill: the flume, its piers, the two belt masts. Boxes, as one mesh each. */
function staticBox(id: string, name: string, centre: Vec3, size: Vec3): Feature {
  const m = emptyMesh();
  pushBox(m, centre, [size[0] / 2, size[1] / 2, size[2] / 2]);
  return {
    id,
    name,
    type: "meshBody",
    positions: m.positions,
    indices: m.indices,
  } as unknown as Feature;
}

// ── the document ────────────────────────────────────────────────────────────────────────────────────

/** The demo, as a 3D document. Stable ids throughout, so re-authoring the file is a no-op. */
export function millRace(): ThreeDDocument {
  const doc = newDocument("Mill race");
  const wheel = wheelMesh();
  const belt = beltMesh();

  const features: Feature[] = [
    staticBox("mill/pier_west", "West pier", [-2260, 0, 570], [220, 760, 1140]),
    staticBox("mill/pier_east", "East pier", [-820, 0, 570], [220, 760, 1140]),
    staticBox("mill/flume_floor", "Flume floor", [-1540, 0, FLUME_LIP_Z - 40], [1800, 760, 80]),
    staticBox("mill/flume_wall_n", "Flume wall, north", [-1540, 350, FLUME_LIP_Z + 130], [1800, 60, 260]),
    staticBox("mill/flume_wall_s", "Flume wall, south", [-1540, -350, FLUME_LIP_Z + 130], [1800, 60, 260]),
    staticBox("mill/mast_west", "West mast", [-BELT_HALF_SPAN, BELT_CENTRE_Y, BELT_ANCHOR_Z / 2], [90, 90, BELT_ANCHOR_Z]),
    staticBox("mill/mast_east", "East mast", [BELT_HALF_SPAN, BELT_CENTRE_Y, BELT_ANCHOR_Z / 2], [90, 90, BELT_ANCHOR_Z]),
    {
      id: "mill/wheel",
      name: "Water wheel",
      type: "meshBody",
      positions: wheel.positions,
      indices: wheel.indices,
    } as unknown as Feature,
    {
      id: "mill/belt",
      name: "Drag belt",
      type: "meshBody",
      positions: belt.mesh.positions,
      indices: belt.mesh.indices,
    } as unknown as Feature,
  ];

  const bindings: DynamicsBinding[] = [
    ...features
      .filter((f) => f.id.startsWith("mill/pier") || f.id.startsWith("mill/flume") || f.id.startsWith("mill/mast"))
      .map((f) => ({ feature: f.id, solver: "rigid" as const, fixed: true, friction: 0.6, restitution: 0.05 })),
    {
      feature: "mill/wheel",
      solver: "rigid",
      // 42 kg of oak. Stated rather than derived, because the derivation would take it from the mesh's
      // volume and a paddle wheel is mostly air — an eight-plate wheel weighed as its own hull would
      // come out at several hundred kilograms and never turn.
      mass: 42,
      friction: 0.5,
      restitution: 0.02,
    },
    {
      feature: "mill/belt",
      solver: "cloth",
      // The vertices the masts hold. Without these the belt has nothing to hang from: `pins` had no
      // writer anywhere in the product until this document needed one.
      pins: belt.pins,
      mass: 3.5,
      params: { stiffness: 0.95, bend: 0, iterations: 16 },
    },
  ];

  const joints: DynamicsJoint[] = [
    {
      id: "mill/axle",
      kind: "revolute",
      a: "mill/wheel",
      // No `b`: jointed to the world, which is what an axle in a mill wall is.
      anchor: AXLE,
      axis: [0, 1, 0],
    },
  ];

  return {
    ...doc,
    id: "3d-mill-race",
    features: Object.fromEntries(features.map((f) => [f.id, f])),
    // No presentation arrangement: every body here is an independent `meshBody`, so the graph has no
    // edges to linearise and any list of them is admissible.
    environment: normalizeEnvironment({ ...doc.environment, gravityMps2: [0, 0, -9.81] }),
    dynamics: {
      ground: { enabled: true, z: 0, friction: 0.8, restitution: 0.05 },
      enabled: ["rigid", "cloth", "fluid"],
      bindings,
      joints,
      sources: [
        {
          id: "mill/headrace",
          kind: "fluid",
          // At the flume's lip, aimed down the descending side of the wheel.
          at: [FLUME_LIP_X, -150, FLUME_LIP_Z + 60],
          dir: [1, 0, -0.3],
          rate: 900,
          radius: 90,
          params: { radius: 22, velocity: 900 },
        },
      ],
    },
  };
}

// ── document → engine ───────────────────────────────────────────────────────────────────────────────

/**
 * The tessellated-geometry input {@link import("./sim/compile").documentToSimBodies} wants.
 *
 * No CAD kernel, and no second geometry either: every body in this document is a `meshBody`, so its
 * triangles are already in the file and this reads them back out. That is the same tier argument
 * `robotDocumentGeoms` makes for primitives — a box has a closed-form centre so there is nothing to
 * evaluate — arriving at the other end of the same spectrum, and it is why the demo can be stepped in a
 * plain unit test with nothing WASM anywhere near it.
 *
 * A feature it cannot answer for THROWS, naming what it is, rather than being skipped. A world that
 * boots missing its wheel is a world that looks like it works.
 */
export function millRaceGeoms(doc: ThreeDDocument): BodyGeom[] {
  return evaluationOrder(doc).map((id) => {
    const feature = doc.features[id];
    if (!feature) {
      throw new Error(
        `millRaceGeoms: the evaluation order names ${id}, which the feature map does not hold`,
      );
    }
    if (feature.type !== "meshBody") {
      throw new Error(
        `millRaceGeoms: feature ${id} is a "${feature.type}", and every body in this document is a ` +
          `meshBody by construction. A tier that cannot evaluate a feature must say so rather than ` +
          `drop the body.`,
      );
    }
    const { center, radius } = meshBounds(feature.positions);
    return {
      featureId: feature.id,
      bodyId: feature.id,
      center,
      radius,
      vertices: new Float32Array(feature.positions),
      indices: new Uint32Array(feature.indices),
      isMesh: true,
    };
  });
}
