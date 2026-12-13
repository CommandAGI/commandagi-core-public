// A BODY'S MASS PROPERTIES IN ONE CALL ARE THE FOUR CALLS' NUMBERS, TO THE BIT (OccApi.getMassProperties).
// A placed file's source is observed with one kernel call that runs VolumeProperties once and SurfaceProperties once
// (scripts/workbench/occt-wasm/mass.cpp), where getVolume, getSurfaceArea, getCenterOfMass and getInertia ran four
// integrations. Here, on OCCT through our build: every body the suite's fixtures measure (boxes, fillets, sweeps,
// lofts, NURBS and rational faces), the repository's STEP files as a source build reads them (the NIST CTC parts' B-spline
// faces), a lone face and a lone edge. deepStrictEqual compares each number by Object.is: no tolerance.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadOcct } from "../../eval/src/occ";
import { OccApiImpl } from "../../src/ui/kernel/occ/impl";
import type { ShapeHandle } from "../../src/ui/kernel/occ/api";
import { OccGeometry } from "../../src/ui/model/geometry-occ";
import type { Body } from "../../src/ui/model/geometry";
import { sourceShape, translatedSource } from "../../src/ui/model/sources";
import { FIXTURES } from "./fixtures";
import { runFixture } from "./harness";

const STEP_FILES = [
  "packages/domain/3d-core/fixtures/step-pmi/nist/nist_ctc_01_asme1_ap242-e1.stp",
  "packages/domain/3d-core/fixtures/step-pmi/nist/nist_ctc_03_asme1_ap242-e2.stp",
  "packages/domain/3d-core/fixtures/step-pmi/nist/nist_ctc_05_asme1_ap242-e1.stp",
  "packages/applets/eda/src/lib/export/__fixtures__/Chips.3dshapes/Chip_0805.step",
  "tests/workbench/fixtures/previews/ecc83-pp.step",
  "packages/domain/fab/src/cam/fixtures/lamp-plate-r.step",
];

/** The fixtures of 2.4 s or more (43.7 s of the 59.9 s all take, 2026-11-07): the suite's own gate runs them. */
const SLOW = new Set(["F16", "F19", "F39", "F40", "F45", "F46", "F47"]);

/** The four calls, one by one, as `observedMass` made them before. */
function separately(occ: OccApiImpl, s: ShapeHandle) {
  let inertia: { inertia: number[] | null; noInertia?: string };
  try {
    inertia = { inertia: occ.getInertia(s) };
  } catch (e) {
    inertia = { inertia: null, noInertia: (e as Error).message };
  }
  return { volume: occ.getVolume(s), surfaceArea: occ.getSurfaceArea(s), centerOfMass: occ.getCenterOfMass(s), ...inertia };
}

test("one call gives what volume, area, centre of mass and inertia give one by one, on every fixture body and STEP file", async () => {
  const occ = new OccApiImpl(await loadOcct());
  const g = new OccGeometry(occ, { engine: "occt", build: "mass" });
  let compared = 0;
  let rational = 0;
  const same = (s: ShapeHandle, where: string) => {
    assert.deepStrictEqual(occ.getMassProperties(s), separately(occ, s), where);
    compared++;
  };
  const measure = g.measure.bind(g);
  g.measure = (b: Body) => {
    const s = b.handle as ShapeHandle;
    // A body with a face off the five analytic surfaces takes the adaptive volume (kernel/occ/volume.ts).
    if (occ.getFaces(s).some((f) => !["plane", "cylinder", "cone", "sphere", "torus"].includes(occ.getFaceType(f)))) rational++;
    same(s, "a fixture's body");
    return measure(b);
  };
  for (const f of FIXTURES) if (!SLOW.has(f.id)) runFixture(g, f, { full: false });
  const root = new URL("../../../../../", import.meta.url);
  for (const file of STEP_FILES) {
    const shape = sourceShape(occ, translatedSource(occ, "step", readFileSync(new URL(file, root), "utf8")));
    same(shape, file);
    same(occ.getFaces(shape)[0]!, `${file}: a face alone`);
    same(occ.getEdges(shape)[0]!, `${file}: an edge alone`);
  }
  assert.ok(compared > 100, `${compared} bodies compared`);
  assert.ok(rational >= 20, `${rational} fixture bodies with a face off the analytic surfaces`);
});
