// What the kernel imports: an IGES file, a STEP file and a FreeCAD document's saved BReps, each written by the tool
// for its format (tests/workbench/fixtures/previews/fixtures.json says which), rebuilt by the real kernel.
//
// The IGES read comes first, on a kernel that has written nothing: a reader must set up its own translator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { overallBounds } from "@commandagi/3d-core/observation";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { fcstdShapes } from "@commandagi/app-3d-design/ui/model/fcstd";
import { observeThreeD } from "../src/observe.js";

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../../tests/workbench/fixtures/previews/${name}`, import.meta.url)));
const imported = (name: string, format: "step" | "iges" | "brep", data: string, doc: ThreeDDocument = newDocument(name), id = "f0") =>
  addFeature(doc, { id, name, type: "import", format, data, operation: "new" } as Feature);
const observe = async (doc: ThreeDDocument) => (await observeThreeD(serializeDocument(doc), "d")).observation;
const size = (obs: Awaited<ReturnType<typeof observe>>) => {
  const b = overallBounds(obs)!;
  return b.max.map((v, i) => Math.round((v - b.min[i]!) * 100) / 100);
};

test("an IGES file is imported on a kernel that has written nothing", async () => {
  const obs = await observe(imported("mounting-plate.iges", "iges", fixture("mounting-plate.iges").toString("utf8")));
  assert.deepEqual(obs.errors, {});
  assert.equal(obs.bodies.length, 1);
  // examples/mechanical/code/Mounting plate.3d.tsx: the plate this file was exported from.
  assert.deepEqual(size(obs), PLATE);
});

test("a STEP file that KiCad wrote is imported", async () => {
  const obs = await observe(imported("ecc83-pp.step", "step", fixture("ecc83-pp.step").toString("utf8")));
  assert.deepEqual(obs.errors, {});
  assert.equal(obs.bodies.length, 1);
  assert.deepEqual(size(obs), BOARD);
});

test("a FreeCAD document: each visible shape's saved BRep is imported, hidden objects and sketches are not", async () => {
  for (const [name, want] of Object.entries(FREECAD)) {
    const { shapes, warnings } = fcstdShapes(fixture(name));
    assert.deepEqual(warnings, [], name);
    assert.deepEqual(shapes.map((s) => s.label), want.labels, name);
    let doc = newDocument(name);
    shapes.forEach((s, i) => (doc = imported(s.label, "brep", s.brep, doc, `f${i}`)));
    const obs = await observe(doc);
    assert.deepEqual(obs.errors, {}, name);
    assert.deepEqual(obs.bodies.map((b) => b.faces.length), want.faces, `${name}: one body per shape, with its faces`);
    assert.deepEqual(size(obs), want.size, name);
  }
});

test("a file that is not one of the three imports nothing and says so", async () => {
  for (const format of ["iges", "step", "brep"] as const) {
    const obs = await observe(imported("words", format, "these bytes are not a CAD file\n"));
    assert.equal(obs.bodies.length, 0, format);
    assert.match(obs.errors.f0 ?? "", /no geometry/, format);
  }
});

const PLATE = [60, 40, 6];
const BOARD = [52.07, 46.36, 1.51];
// The engine block's bolts, polygons and spline are flat faces that FreeCAD shows: one face each, no solid.
const FREECAD: Record<string, { labels: string[]; faces: number[]; size: number[] }> = {
  "EngineBlock.FCStd": {
    labels: ["Crankcase", "Engine block", "Bolt 007", "Bolt 008", "Bolt 009", "Polygon004", "Polygon005", "Polygon006", "Polygon007", "BSpline001"],
    faces: [22, 11, 1, 1, 1, 1, 1, 1, 1, 1],
    size: [150, 100, 195],
  },
  "PartDesignExample.FCStd": { labels: ["Body"], faces: [23], size: [145, 70, 100] },
};
