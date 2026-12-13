import assert from "node:assert/strict";
import test from "node:test";

import { pointToPlane, type Frame, type Vec3 } from "../../kernel/geom";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { sketchesByPinnedFeature, sketchPinDependencies } from "@commandagi/3d-core/sketch/pins";
import { presentationBounds, presentationOrder } from "@commandagi/3d-core/feature-graph";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Sketch, SketchPin } from "@commandagi/3d-core/sketch/types";
import {
  resolvePin,
  resolveSketchPins,
  SketchPinError,
  anchorsFor,
  pinTargetIsLegal,
} from "./external";
import { solveSketch } from "./solver";

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A box, spelled out. Every expected value below is derived from THESE numbers by hand (the projection
// of a corner onto a rotated frame is a two-line closed form), never read back from the resolver — a
// test written from current output would lock in whatever the resolver happens to do.
const BOX = { x: [0, 10], y: [0, 20], z: [0, 5] } as const;

function boxCorners(offset: Vec3 = [0, 0, 0]): Vec3[] {
  const out: Vec3[] = [];
  for (const x of BOX.x)
    for (const y of BOX.y)
      for (const z of BOX.z) out.push([x + offset[0], y + offset[1], z + offset[2]]);
  return out;
}

/**
 * The twelve edges of the box, as endpoint pairs: two corners are joined when they differ in exactly
 * one coordinate. Present because a `body` pin samples edges as well as vertices, and a fake that
 * offered only vertices would not exercise the path the real kernel takes.
 */
function boxEdges(offset: Vec3 = [0, 0, 0]): [Vec3, Vec3][] {
  const c = boxCorners(offset);
  const pairs: [Vec3, Vec3][] = [];
  for (let i = 0; i < c.length; i++) {
    for (let j = i + 1; j < c.length; j++) {
      const differing = [0, 1, 2].filter((k) => c[i]![k] !== c[j]![k]).length;
      if (differing === 1) pairs.push([c[i]!, c[j]!]);
    }
  }
  return pairs;
}

/** A minimal OccApi over one box body: handles are indices into flat tables. */
function boxKernel(offset: Vec3 = [0, 0, 0]) {
  const verts = boxCorners(offset);
  const edges = boxEdges(offset);
  const vHandle = verts.map((_, i) => 1000 + i);
  const eHandle = edges.map((_, i) => 2000 + i);
  return {
    getVertices: (shape: number) => (shape === 1 ? vHandle : []),
    vertexPosition: (h: number) => verts[h - 1000]!,
    getEdges: (shape: number) => (shape === 1 ? eHandle : []),
    getFaces: () => [],
    discretizeEdge: (h: number) => {
      const [a, b] = edges[h - 2000]!;
      return [a, b];
    },
    edgeMidpoint: (h: number) => {
      const [a, b] = edges[h - 2000]!;
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2] as Vec3;
    },
    edgeLength: (h: number) => {
      const [a, b] = edges[h - 2000]!;
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    },
  } as never;
}

const BODIES = [{ shape: 1, featureIds: ["feat_box"] }];

/** The XY plane, sketch u = world X, v = world Y. */
const XY: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };

/** The XY plane turned 45° about Z — the case where "bottom-left" is a fact about the PLANE. */
const R = Math.SQRT1_2;
const XY45: Frame = { origin: [0, 0, 0], u: [R, R, 0], v: [-R, R, 0], n: [0, 0, 1] };

function close(actual: [number, number], expected: [number, number], msg: string) {
  assert.ok(
    Math.abs(actual[0] - expected[0]) < 1e-9 && Math.abs(actual[1] - expected[1]) < 1e-9,
    `${msg}: got [${actual}], want [${expected}]`,
  );
}

const bodyPin = (anchor: SketchPin["anchor"]): SketchPin => ({
  target: { kind: "body", feature: "feat_box" },
  anchor,
});

test("a body's flattened corners are the projected bounding box, not a 3D corner", () => {
  const occ = boxKernel();
  // On the XY plane the box spans u∈[0,10] (its X) and v∈[0,20] (its Y). The Z extent is projected
  // away entirely — that is what "as they would be when projected on the sketch plane" means.
  close(resolvePin(bodyPin("minU_minV"), XY, occ, BODIES), [0, 0], "bottom-left");
  close(resolvePin(bodyPin("maxU_maxV"), XY, occ, BODIES), [10, 20], "top-right");
  close(resolvePin(bodyPin("maxU_minV"), XY, occ, BODIES), [10, 0], "bottom-right");
  close(resolvePin(bodyPin("minU_maxV"), XY, occ, BODIES), [0, 20], "top-left");
  close(resolvePin(bodyPin("center"), XY, occ, BODIES), [5, 10], "center");
  close(resolvePin(bodyPin("minU"), XY, occ, BODIES), [0, 10], "left edge midpoint");
  close(resolvePin(bodyPin("maxV"), XY, occ, BODIES), [5, 20], "top edge midpoint");
});

test("on a rotated plane the corners are the rotated projection, not the axis-aligned one", () => {
  const occ = boxKernel();
  // Hand-derived: u = (x+y)/√2 over the box's corners runs 0 … (10+20)/√2; v = (y−x)/√2 runs
  // −10/√2 … 20/√2. If the resolver were projecting onto world axes instead of the frame, every one
  // of these would come out as the un-rotated numbers of the previous test.
  const maxU = 30 * R;
  const minV = -10 * R;
  const maxV = 20 * R;
  close(resolvePin(bodyPin("minU_minV"), XY45, occ, BODIES), [0, minV], "bottom-left");
  close(resolvePin(bodyPin("maxU_maxV"), XY45, occ, BODIES), [maxU, maxV], "top-right");
  close(resolvePin(bodyPin("center"), XY45, occ, BODIES), [maxU / 2, (minV + maxV) / 2], "center");
  // …and the projected box is genuinely wider than the un-rotated one, so the two tests cannot both
  // be satisfied by ignoring the frame.
  assert.ok(maxU > 10 + 1, "control: the 45° projection is wider than the axis-aligned extent");
});

test("an offset shifts the anchor in sketch space, by exactly the offset", () => {
  const occ = boxKernel();
  const pin: SketchPin = { ...bodyPin("minU_minV"), offset: [2, -3] };
  close(resolvePin(pin, XY, occ, BODIES), [2, -3], "offset applied after projection");
});

test("a vertex pin lands on that vertex, and only that vertex", () => {
  const occ = boxKernel();
  const corner: Vec3 = [10, 20, 5];
  const pin: SketchPin = {
    target: { kind: "vertex", ref: { kind: "vertex", signature: { point: corner } } },
    anchor: "vertex",
  };
  close(resolvePin(pin, XY, occ, BODIES), pointToPlane(XY, corner), "the vertex itself");

  // MUST-FAIL CONTROL: a reference to a point that is not a vertex of anything must not resolve to
  // the nearest one. A signature match that silently accepts "close enough" is how an associative
  // reference ends up following the wrong corner after an edit.
  const stray: SketchPin = {
    target: { kind: "vertex", ref: { kind: "vertex", signature: { point: [10, 20, 3] } } },
    anchor: "vertex",
  };
  assert.throws(() => resolvePin(stray, XY, occ, BODIES), SketchPinError);
});

test("a pin follows the model: move the body, and the derived point moves with it", () => {
  const sketch: Sketch = emptySketch();
  sketch.points["p"] = { id: "p", x: 999, y: 999, pin: bodyPin("maxU_maxV") };
  sketch.pointOrder.push("p");

  resolveSketchPins(sketch, XY, boxKernel(), BODIES);
  close([sketch.points["p"]!.x, sketch.points["p"]!.y], [10, 20], "before the body moves");

  // The same document, the same pin — only the geometry upstream changed.
  resolveSketchPins(sketch, XY, boxKernel([7, -4, 0]), BODIES);
  close([sketch.points["p"]!.x, sketch.points["p"]!.y], [17, 16], "after the body moves");
});

test("a pin whose target is gone fails loudly rather than holding a stale position", () => {
  const sketch: Sketch = emptySketch();
  sketch.points["p"] = { id: "p", x: 1, y: 2, pin: bodyPin("center") };
  sketch.pointOrder.push("p");
  assert.throws(
    () =>
      resolveSketchPins(sketch, XY, boxKernel(), [{ shape: 1, featureIds: ["some_other_feat"] }]),
    SketchPinError,
    "a dangling pin must be reported, not silently left at its last value",
  );
});

test("the solver takes a pinned point as fixed, and an ordinary point as free", () => {
  const sketch: Sketch = emptySketch();
  sketch.points["free"] = { id: "free", x: 1, y: 1 };
  sketch.points["pinned"] = { id: "pinned", x: 2, y: 2, pin: bodyPin("center") };
  sketch.pointOrder.push("free", "pinned");

  const fixedFlags: boolean[] = [];
  const gcs = {
    createGroup: () => ({}),
    addPoint2d: (_g: unknown, x: number, y: number, fixed: boolean) => {
      fixedFlags.push(fixed);
      return { x, y };
    },
    solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }),
    getPoint2d: (h: { x: number; y: number }) => h,
    freeGroup: () => {},
  } as never;

  solveSketch(sketch, gcs);
  assert.deepEqual(
    fixedFlags,
    [false, true],
    "only the pinned point is handed to PlaneGCS as fixed",
  );
});

test("a vertex target offers only the vertex anchor; everything else offers the box", () => {
  assert.deepEqual(anchorsFor("vertex"), ["vertex"]);
  for (const kind of ["body", "face", "edge"] as const) {
    const anchors = anchorsFor(kind);
    assert.ok(!anchors.includes("vertex"), `${kind} has no single vertex to take`);
    assert.ok(
      anchors.includes("minU_minV") && anchors.includes("maxU_maxV"),
      `${kind} has corners`,
    );
  }
});

/** A sketch with one point pinned to the body built by `feature`. */
function sketchPinnedTo(feature: string): Sketch {
  const sketch = emptySketch();
  sketch.points["p"] = {
    id: "p",
    x: 0,
    y: 0,
    pin: { target: { kind: "body", feature }, anchor: "center" },
  };
  sketch.pointOrder.push("p");
  return sketch;
}

test("a sketch reports exactly the features its pins follow", () => {
  assert.deepEqual(sketchPinDependencies(emptySketch()), [], "an unpinned sketch follows nothing");
  assert.deepEqual(sketchPinDependencies(sketchPinnedTo("feat_box")), ["feat_box"]);

  // Two pins on the same body is ONE dependency, not two — the timeline cares about features.
  const two = sketchPinnedTo("feat_box");
  two.points["q"] = {
    id: "q",
    x: 0,
    y: 0,
    pin: { target: { kind: "body", feature: "feat_box" }, anchor: "maxU_maxV" },
  };
  two.pointOrder.push("q");
  assert.deepEqual(sketchPinDependencies(two), ["feat_box"]);
});

/**
 * box → sketch (pinned to the box) → extrude (of that sketch). Three features and two real edges,
 * which is the smallest document in which "prior" has to mean ANCESTOR rather than a list index.
 */
function pinnedDoc(pinTo = "feat_box"): ThreeDDocument {
  return {
    id: "d",
    name: "d",
    units: "mm",
    planes: {},
    parameters: {},
    bodyMeta: {},
    features: {
      feat_box: {
        id: "feat_box",
        name: "Box",
        type: "box",
        center: [0, 0, 0],
        size: [1, 1, 1],
        operation: "new",
      },
      feat_sketch: {
        id: "feat_sketch",
        name: "Sketch",
        type: "sketch",
        plane: { type: "datum", plane: "plane_xy" },
        sketch: sketchPinnedTo(pinTo),
      },
      feat_extrude: {
        id: "feat_extrude",
        name: "Extrude",
        type: "extrude",
        profile: { sketch: "feat_sketch" },
        distance: 5,
        operation: "new",
      },
    },
  } as unknown as ThreeDDocument;
}

test("a pin may name anything that is not DOWNSTREAM of the sketch", () => {
  const doc = pinnedDoc();
  assert.equal(
    pinTargetIsLegal(doc, "feat_sketch", "feat_box"),
    true,
    "the block the sketch already follows is a legal target",
  );
  // The tempting circular pick: pinning the sketch to the solid its own extrude produces. Under a
  // timeline this was refused because the extrude came LATER; under the graph it is refused because it
  // is a CYCLE, which is the reason that survives reordering the list.
  assert.equal(
    pinTargetIsLegal(doc, "feat_sketch", "feat_extrude"),
    false,
    "a feature downstream of the sketch is not a legal target",
  );
  assert.equal(
    pinTargetIsLegal(doc, "feat_sketch", "feat_sketch"),
    false,
    "and neither is the sketch itself",
  );
  assert.equal(
    pinTargetIsLegal(doc, "feat_sketch", "feat_deleted"),
    false,
    "a feature that is not in the document at all is not a legal target",
  );
});

test("a pinned sketch cannot be SHOWN above what it follows, or below what follows it", () => {
  const doc = pinnedDoc();
  assert.deepEqual(presentationOrder(doc), ["feat_box", "feat_sketch", "feat_extrude"]);
  const bounds = presentationBounds(doc, "feat_sketch");
  assert.equal(bounds.min, 1, "one past the feature it follows");
  assert.equal(bounds.minBlockedBy, "feat_box");
  assert.equal(bounds.max, 1, "and one before the feature that follows IT");
  assert.equal(bounds.maxBlockedBy, "feat_extrude");

  // Control: a sketch that follows nothing is free, and so is an unpinned one.
  const free = pinnedDoc("feat_gone");
  const freeBounds = presentationBounds(free, "feat_sketch");
  assert.equal(
    freeBounds.min,
    0,
    "a dangling pin constrains nothing — the rebuild reports it instead",
  );
  assert.equal(freeBounds.minBlockedBy, null);
});

test("deleting a feature can name the sketches it would strand", () => {
  const sketches = [
    { id: "s1", sketch: sketchPinnedTo("feat_box") },
    { id: "s2", sketch: emptySketch() },
    { id: "s3", sketch: sketchPinnedTo("feat_box") },
  ];
  assert.deepEqual(sketchesByPinnedFeature(sketches).get("feat_box"), ["s1", "s3"]);
  assert.deepEqual(
    sketchesByPinnedFeature(sketches).get("feat_other") ?? [],
    [],
    "control: an unrelated feature strands nothing",
  );
});
