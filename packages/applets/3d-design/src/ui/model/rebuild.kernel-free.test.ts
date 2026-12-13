import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import type { CurveFeature, MoleculeFeature } from "@commandagi/3d-core/types";
import { rebuild } from "./rebuild";

test("kernel-free molecule rebuilds produce viewport primitives without loading OCC", () => {
  const molecule: MoleculeFeature = {
    id: "molecule_1",
    name: "Water",
    type: "molecule",
    positions: [0, 0, 0, 0.96, 0, 0, -0.24, 0.93, 0],
    elements: [8, 1, 1],
    bonds: [0, 1, 0, 2],
  };
  const base = newDocument("Kernel-free molecule");
  const document = {
    ...base,
    features: { [molecule.id]: molecule },
  };

  const result = rebuild(document, null);

  assert.equal(result.bodies.length, 0);
  assert.equal(result.meshes.length, 0);
  assert.equal(result.errors[molecule.id], undefined);
  assert.equal(result.extras.length, 1);
  assert.equal(result.extras[0]?.kind, "molecule");
  assert.deepEqual(
    result.extras[0]?.kind === "molecule" ? Array.from(result.extras[0].elements) : [],
    [8, 1, 1],
  );
});

test("a curve in space needs no kernel: the page draws it, and its start plane is a datum a profile is drawn on", () => {
  const curve: CurveFeature = {
    id: "lead",
    name: "Lead",
    type: "curve",
    kind: "spline",
    points: [[5, 0, 0], [30, 10, 15], [60, 0, 40]],
    startTangent: [0, 3, 4],
    endTangent: [1, 0, 0],
    xAxis: [1, 0, 0],
  };
  const result = rebuild({ ...newDocument("Kernel-free curve"), features: { [curve.id]: curve } }, null);
  assert.deepEqual(result.errors, {});
  const plane = result.datums.lead!;
  assert.deepEqual([plane.origin, plane.xAxis], [[5, 0, 0], [1, 0, 0]]);
  assert.ok(Math.hypot(plane.normal[0], plane.normal[1] - 0.6, plane.normal[2] - 0.8) < 1e-12, `normal ${plane.normal}`);
  const drawn = result.extras.find((e) => e.kind === "curve");
  assert.ok(drawn?.kind === "curve" && !drawn.closed);
  // The line runs through every point of the curve, first to last.
  const at = (i: number) => Array.from(drawn.positions.slice(3 * i, 3 * i + 3));
  assert.deepEqual(at(0), [5, 0, 0]);
  assert.deepEqual(at(drawn.positions.length / 3 - 1), [60, 0, 40]);
  // A bend that does not fit between its points is the curve's own error, said in its words.
  const bent = rebuild(
    { ...newDocument("Kernel-free bend"), features: { lead: { ...curve, kind: "polyline", points: [[0, 0, 0], [5, 0, 0], [5, 5, 3]], bendRadius: 10 } } },
    null,
  );
  assert.match(bent.errors.lead ?? "", /^curve: the bend radius 10\.0* does not fit between points 0 .* and 1 .*\(radius_too_large\)$/);
});

// THE PAGE'S KERNEL IS ITS SKETCH SOLVER ALONE (`document.ts` init: `{ gcs }`; the b-rep kernel is the service's). A
// document that needs no b-rep (meshes, molecules) is built on the page with it. Found by the file list's 3D thumbnails
// (2026-11-23): "Cannot create proxy with a non-object as target or handler" from the rebuild's watch of the b-rep
// kernel's calls, made over a kernel with no `occ`.
test("a document of no b-rep builds with the page's kernel, which is its sketch solver alone", async () => {
  const molecule: MoleculeFeature = { id: "molecule_1", name: "Water", type: "molecule", positions: [0, 0, 0, 0.96, 0, 0, -0.24, 0.93, 0], elements: [8, 1, 1], bonds: [0, 1, 0, 2] };
  const doc = { ...newDocument("The page's kernel"), features: { [molecule.id]: molecule } };
  const result = rebuild(doc, { gcs: {} } as unknown as Parameters<typeof rebuild>[1]);
  assert.deepEqual(result.errors, {});
  assert.equal(result.extras[0]?.kind, "molecule");
});
