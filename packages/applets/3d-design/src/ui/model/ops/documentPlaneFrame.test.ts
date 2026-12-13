import assert from "node:assert/strict";
import test from "node:test";

import { newDocument, addFeature, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { documentPlaneFrame, resolvePlaneFrame } from "./build";
import type { Frame } from "../../kernel/geom";
import { bevelAtlas } from "@commandagi/3d-core/unwrap/fixtures";

// The claim under test is "a sketch is drawable from the DOCUMENT alone", so the expectations are the
// plane definitions themselves — origin, normal, x-axis — not whatever this function happens to return.
// A frame is only correct if it is orthonormal and its normal is the plane's; both are asserted rather
// than a captured triple, so a sign flip or a swapped basis cannot pass.
function assertOrthonormal(frame: Frame): void {
  const dot = (a: readonly number[], b: readonly number[]) =>
    a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  for (const v of [frame.u, frame.v, frame.n]) {
    assert.ok(
      Math.abs(Math.hypot(v[0]!, v[1]!, v[2]!) - 1) < 1e-9,
      "basis vectors are unit length",
    );
  }
  assert.ok(Math.abs(dot(frame.u, frame.v)) < 1e-9, "u ⟂ v");
  assert.ok(Math.abs(dot(frame.u, frame.n)) < 1e-9, "u ⟂ n");
  assert.ok(Math.abs(dot(frame.v, frame.n)) < 1e-9, "v ⟂ n");
}

test("every base plane resolves with no kernel and no rebuild", () => {
  const doc = newDocument("frames");
  for (const id of [BASE_PLANE_IDS.XY, BASE_PLANE_IDS.XZ, BASE_PLANE_IDS.YZ]) {
    const plane = doc.planes[id]!;
    const frame = documentPlaneFrame(doc, { type: "datum", plane: id });
    assert.ok(frame, `${id} must resolve`);
    assert.deepEqual(frame!.origin, plane.origin);
    assert.deepEqual(frame!.n, plane.normal, `${id} keeps its declared normal`);
    assertOrthonormal(frame!);
  }
});

test("it agrees with the kernel path — the rebuild only ever sharpens a face reference", () => {
  const doc = newDocument("frames");
  // `resolvePlaneFrame` is what the rebuild runs. On a datum plane it touches neither occ nor bodies,
  // so the two must be identical; if they ever diverge, the editor would draw on a different plane
  // than the one the feature is evaluated on.
  for (const id of [BASE_PLANE_IDS.XY, BASE_PLANE_IDS.XZ, BASE_PLANE_IDS.YZ]) {
    const ref = { type: "datum", plane: id } as const;
    assert.deepEqual(
      documentPlaneFrame(doc, ref),
      resolvePlaneFrame(doc, ref, undefined as never, []),
    );
  }
});

test("an offset datum-plane FEATURE resolves through its chain", () => {
  const base = newDocument("frames");
  // XY is z-normal at the origin, so a 12 mm offset lands at z = 12 and a further 5 at z = 17. The
  // expected numbers come from the plane definition, not from running this.
  const one = addFeature(base, {
    id: "dp1",
    name: "Offset 12",
    type: "datumPlane",
    base: BASE_PLANE_IDS.XY,
    offset: 12,
  } as never);
  const two = addFeature(one, {
    id: "dp2",
    name: "Offset 5 more",
    type: "datumPlane",
    base: "dp1",
    offset: 5,
  } as never);

  const first = documentPlaneFrame(two, { type: "datum", plane: "dp1" });
  assert.ok(first);
  assert.deepEqual(first!.origin, [0, 0, 12]);
  assert.deepEqual(first!.n, [0, 0, 1]);

  const second = documentPlaneFrame(two, { type: "datum", plane: "dp2" });
  assert.ok(second);
  assert.deepEqual(second!.origin, [0, 0, 17]);
  assert.deepEqual(second!.n, [0, 0, 1]);
});

test("a face-mounted sketch falls to the captured signature, and a nameless plane stays null", () => {
  const doc = newDocument("frames");
  const frame = documentPlaneFrame(doc, {
    type: "face",
    ref: { signature: { point: [1, 2, 3], normal: [0, 1, 0] } },
  } as never);
  assert.ok(frame);
  assert.deepEqual(frame!.origin, [1, 2, 3]);
  assert.deepEqual(frame!.n, [0, 1, 0]);
  assertOrthonormal(frame!);

  // A reference to a plane the document does not contain is a BROKEN document, and must stay loud —
  // the caller reads null as "this sketch is not drawable", never as "use the XY plane".
  assert.equal(documentPlaneFrame(doc, { type: "datum", plane: "no_such_plane" }), null);
});

test("a self-referential datum chain terminates instead of hanging the editor", () => {
  const base = newDocument("frames");
  const looped = addFeature(base, {
    id: "dp_loop",
    name: "Loop",
    type: "datumPlane",
    base: "dp_loop",
    offset: 4,
  } as never);
  assert.equal(documentPlaneFrame(looped, { type: "datum", plane: "dp_loop" }), null);
});

test("an UNWRAP sketch plane has no frame, and BOTH resolvers say so rather than answering", () => {
  const doc = newDocument();
  const ref = { type: "unwrap", domain: bevelAtlas() } as const;
  // Before this refusal existed, both functions fell into their `face` branch for any non-datum ref
  // and read `ref.ref?.signature`: `documentPlaneFrame` returned `null` (which its own contract says
  // means a BROKEN DOCUMENT) and `resolvePlaneFrame` reached the kernel with `undefined`. An atlas of
  // curved charts has no single origin, normal or x-axis; answering with one of its charts' frames
  // would place geometry somewhere nobody drew it.
  assert.throws(() => documentPlaneFrame(doc, ref), /UNWRAP sketch plane/);
  assert.throws(
    () => resolvePlaneFrame(doc, ref, null as never, []),
    /liftPoint\/projectPoint/,
  );
});

test("a curve's start plane resolves from the document: a sketch on it is drawable before any rebuild", () => {
  // The spline leaves (0, 0, 0) along +x, so its start plane is x = 0 with normal +x; its x-axis is world z projected.
  const doc = addFeature(newDocument("frames"), {
    id: "lead",
    name: "Lead",
    type: "curve",
    kind: "spline",
    points: [[0, 0, 0], [50, 0, 10], [80, 30, 40]],
    startTangent: [1, 0, 0],
    endTangent: [0, 0, 1],
  } as never);
  const frame = documentPlaneFrame(doc, { type: "datum", plane: "lead" });
  assert.ok(frame, "the curve's start plane must resolve");
  assert.deepEqual(frame!.origin, [0, 0, 0]);
  assert.deepEqual(frame!.n, [1, 0, 0]);
  assert.deepEqual(frame!.u, [0, 0, 1]);
  assertOrthonormal(frame!);
  // A curve the rebuild refuses (one point) has no plane: the sketch says so instead of drawing somewhere.
  const broken = addFeature(newDocument("frames"), { id: "bad", name: "Bad", type: "curve", kind: "spline", points: [[0, 0, 0]] } as never);
  assert.equal(documentPlaneFrame(broken, { type: "datum", plane: "bad" }), null);
});
