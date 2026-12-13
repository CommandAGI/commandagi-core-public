/**
 * DATUM PLANE RESOLUTION — the arithmetic, and the seam it closes.
 *
 * The offsets here are the same published JLCPCB `JLC04161H-7628` partial sums `app-eda`'s layer
 * tests are anchored on, computed by hand, so a plane that landed at the wrong elevation fails
 * against a fabricator's number rather than against this code's own output.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "./document";
import type { DatumPlane, ThreeDDocument } from "./types";
import {
  DatumPlaneError,
  datumPlaneFrom,
  documentPlane,
  resolveDatumPlanes,
  withResolvedDatumPlanes,
} from "./datum-planes";

const XY: DatumPlane = {
  id: "plane_xy",
  name: "XY",
  origin: [0, 0, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  builtin: "XY",
};

function docWith(planes: { id: string; base: string; offset: number }[]): ThreeDDocument {
  let doc: ThreeDDocument = { ...newDocument("board"), planes: { plane_xy: XY } };
  for (const p of planes) {
    doc = addFeature(doc, {
      id: p.id,
      name: p.id,
      type: "datumPlane",
      base: p.base,
      offset: p.offset,
    } as never);
  }
  return doc;
}

test("a datum plane is origin + n·offset, and the offset is MILLIMETRES", () => {
  // A base whose normal is not unit length: the offset must still be millimetres, so the normal is
  // normalised. Without that, `offset: 1.5512` on a normal of length 2 lands 3.1024 mm up.
  const base: DatumPlane = {
    id: "b",
    name: "b",
    origin: [1, 2, 3],
    normal: [0, 0, 2],
    xAxis: [0, 1, 0],
  };
  const plane = datumPlaneFrom(base, {
    id: "f_cu",
    name: "F.Cu",
    type: "datumPlane",
    base: "b",
    offset: 1.5512,
  });
  assert.deepEqual(plane.origin, [1, 2, 3 + 1.5512]);
  assert.deepEqual(plane.normal, [0, 0, 1]);
  // The x-axis is INHERITED, which is what makes one layer's (u, v) comparable with the next one's.
  assert.deepEqual(plane.xAxis, [0, 1, 0]);
  assert.equal(plane.name, "F.Cu");
});

test("a chain of datum planes resolves in dependency order, whatever order they are stored in", () => {
  // The JLC cross-section expressed as a chain rather than as four independent offsets — B.Cu at the
  // datum, then the plies upward. The features are authored TOP FIRST, i.e. each before its base.
  const doc = docWith([
    { id: "p_fcu", base: "p_in1", offset: 0.0152 + 0.2104 },
    { id: "p_in1", base: "p_in2", offset: 1.065 + 0.0152 },
    { id: "p_in2", base: "p_bcu", offset: 0.035 + 0.2104 },
    { id: "p_bcu", base: "plane_xy", offset: 0 },
  ]);
  const resolved = resolveDatumPlanes(doc);
  assert.equal(resolved.size, 4);
  assert.equal(resolved.get("p_bcu")!.origin[2], 0);
  assert.ok(Math.abs(resolved.get("p_in2")!.origin[2] - 0.2454) < 1e-12);
  assert.ok(Math.abs(resolved.get("p_in1")!.origin[2] - 1.3256) < 1e-12);
  // F.Cu at 1.5512 mm, and its own 0.035 mm foil makes the 1.5862 mm of copper + laminate JLC
  // publishes for this stackup.
  assert.ok(Math.abs(resolved.get("p_fcu")!.origin[2] - 1.5512) < 1e-12);
  assert.ok(Math.abs(resolved.get("p_fcu")!.origin[2] + 0.035 - 1.5862) < 1e-12);
});

test("THE SEAM: a generated-but-not-rebuilt document answers `documentPlane`", () => {
  const doc = docWith([{ id: "p_fcu", base: "plane_xy", offset: 1.5512 }]);
  // `doc.planes` holds only the builtin — this is exactly the state W4's generator leaves, and it
  // is the state in which `terminals.ts` reported `layer-plane-missing` for every pad.
  assert.equal(doc.planes.p_fcu, undefined);
  assert.equal(documentPlane(doc, "p_fcu")!.origin[2], 1.5512);
  assert.equal(documentPlane(doc, "plane_xy")!.id, "plane_xy");
  assert.equal(documentPlane(doc, "nothing"), null);

  const materialised = withResolvedDatumPlanes(doc);
  assert.equal(materialised.planes.p_fcu!.origin[2], 1.5512);
  // Idempotent: a second pass returns the SAME object, so it is safe on every edit.
  assert.equal(withResolvedDatumPlanes(materialised), materialised);
  // And the features remain the authority — nothing was deleted or rewritten.
  assert.deepEqual(materialised.features, doc.features);
});

test("a missing base and a cycle are REFUSED by name, never anchored at the origin", () => {
  const orphan = docWith([{ id: "p", base: "not_here", offset: 1 }]);
  assert.throws(() => resolveDatumPlanes(orphan), (e: unknown) => {
    assert.ok(e instanceof DatumPlaneError);
    assert.equal(e.code, "datum-base-missing");
    return true;
  });
  const loop = docWith([
    { id: "a", base: "b", offset: 1 },
    { id: "b", base: "a", offset: 1 },
  ]);
  assert.throws(() => resolveDatumPlanes(loop), /offset from itself/);
});

test("a document with no datum-plane features is returned unchanged", () => {
  const doc: ThreeDDocument = { ...newDocument("bare"), planes: { plane_xy: XY } };
  assert.equal(withResolvedDatumPlanes(doc), doc);
  assert.equal(resolveDatumPlanes(doc).size, 0);
});

/**
 * A NAMED PLANE THAT IS NOT A FEATURE IS STILL THE BASE CASE.
 *
 * `resolveDatumPlanes` prefers the FEATURE over `doc.planes`, because `withResolvedDatumPlanes`
 * writes its own answers back into that map and reading it first froze every generated plane at its
 * first materialisation (`pcb-mode.test.ts` — "a materialised plane is RE-DERIVED"). The correction
 * must not become "features always win over everything": `plane_xy`, and any plane an import or a
 * STEP file carries, have no derivation to re-run, so `doc.planes` is their only account and a
 * feature-only lookup would lose them — taking every plane offset FROM one with it.
 */
test("a named plane that no feature derives is answered from `doc.planes`", () => {
  const imported: DatumPlane = {
    id: "from_step",
    name: "STEP datum A",
    origin: [3, 4, 5],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  };
  const doc: ThreeDDocument = {
    ...docWith([{ id: "p_fcu", base: "from_step", offset: 1 }]),
    planes: { plane_xy: XY, from_step: imported },
  };
  assert.deepEqual(documentPlane(doc, "from_step")!.origin, [3, 4, 5]);
  assert.deepEqual(documentPlane(doc, "p_fcu")!.origin, [3, 4, 6]);
});

test("a plane at an angle turns its base about the base's x axis, then offsets along the turned normal", () => {
  const base = { id: "plane_xy", name: "Top", origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const p = datumPlaneFrom(base, { id: "tilt", name: "Tilt", type: "datumPlane", base: "plane_xy", offset: 5, angle: Math.PI / 2 } as never);
  assert.deepEqual(p.normal.map((c) => Math.round(c * 1e9) / 1e9 + 0), [0, -1, 0]);
  assert.deepEqual(p.origin.map((c) => Math.round(c * 1e9) / 1e9 + 0), [0, -5, 0]);
  assert.deepEqual(p.xAxis, [1, 0, 0], "the axis it turns about stays in the plane");
});
