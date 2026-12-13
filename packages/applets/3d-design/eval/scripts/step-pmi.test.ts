// A part's tolerances, datums and surface finishes through STEP and back (docs/engineering.md § PMI in STEP): the
// service's export writes them as AP242 semantic PMI, our reader reads the same annotations back, the kernel still reads
// the geometry, and OCCT's own reader (STEPCAFControl_Reader, GD&T mode; scripts/workbench/cad/step_pmi_read.py) lists
// the same PMI. The written file is the golden fixture packages/domain/3d-core/fixtures/step-pmi/plate.step and OCCT's
// listing of it plate.occt.json (UPDATE_GOLDEN=1 writes both).
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { readStepPmi } from "@commandagi/3d-core/step-pmi";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { exportDocument } from "../src/kernel-ops.js";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
const fixtures = join(repo, "packages/domain/3d-core/fixtures/step-pmi");
const reader = join(repo, "scripts/workbench/cad/step_pmi_read.py");

const point = (at: [number, number, number]) => ({ type: "point" as const, at });
const face = (p: [number, number, number], normal: [number, number, number]) => ({ type: "topo" as const, ref: { kind: "face" as const, signature: { point: p, normal } } });

/** A 60 × 40 × 10 plate with a Ø10 H7 bore through its middle, and the GD&T a shop drawing of it would carry. */
function plate(): ThreeDDocument {
  let doc = addFeature(newDocument("Plate"), { id: "plate", name: "Plate", type: "box", center: [0, 0, 5], size: [60, 40, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "bore", name: "Bore", type: "hole", face: { kind: "face", signature: { point: [0, 0, 10], normal: [0, 0, 1] } }, positions: [[0, 0, 10]], diameter: 10, through: true, tolerance: { class: "H7" } } as never);
  return {
    ...doc,
    annotations: [
      { id: "datum_a", type: "datumFeature", letter: "A", anchor: face([-20, -10, 0], [0, 0, -1]), textAt: [-40, -10, 0] },
      { id: "datum_b", type: "datumFeature", letter: "B", anchor: point([-30, 0, 5]) },
      { id: "top_flat", type: "featureControlFrame", characteristic: "flatness", tolerance: 0.05, anchor: face([20, 10, 10], [0, 0, 1]) },
      { id: "side_perp", type: "featureControlFrame", characteristic: "perpendicularity", tolerance: 0.02, datums: [{ letter: "A" }], anchor: point([30, 0, 5]) },
      { id: "bore_pos", type: "featureControlFrame", characteristic: "position", tolerance: 0.1, diameterZone: true, modifier: "M", datums: [{ letter: "A" }, { letter: "B", modifier: "M" }], anchor: point([5, 0, 5]) },
      { id: "thick", type: "linearDimension", a: point([20, -10, 0]), b: point([20, -10, 10]), axis: "z", tolerance: { upper: 0.1, lower: -0.1 } },
      { id: "width", type: "linearDimension", a: point([-30, 5, 5]), b: point([30, 5, 5]), tolerance: { class: "ISO 2768-m" } },
      { id: "bore_basic", type: "radialDimension", measure: "diameter", center: point([0, 0, 10]), value: 5, tolerance: { basic: true } },
      { id: "top_finish", type: "surfaceFinish", roughness: 1.6, requirement: "required", process: "milled", anchor: face([0, 15, 10], [0, 0, 1]) },
      { id: "note", type: "note", text: "deburr", anchor: point([0, 0, 0]) },
    ],
  };
}

/** What an annotation states, without where its label stands or which point of its face anchors it. */
function semantics(a: Record<string, unknown>) {
  const { anchor: _a, a: _ea, b: _eb, center: _c, rim: _r, of: _o, value: _v, textAt: _t, ...rest } = a;
  return rest;
}

/** The kernel's FILE_NAME carries the time of the export. */
const timeless = (text: string) => text.replace(/FILE_NAME\('([^']*)','[^']*'/, "FILE_NAME('$1',''");

test("a part's tolerances, datums and finishes go into its STEP file as AP242 PMI and come back", { timeout: 300_000 }, async () => {
  const doc = plate();
  const out = await exportDocument({ docText: serializeDocument(doc), format: "step" });
  assert.deepEqual(out.pmi, { written: ["datum_a", "datum_b", "top_flat", "side_perp", "bore_pos", "thick", "width", "bore_basic", "top_finish", "bore#1"], unplaced: [] });
  assert.match(out.content, /FILE_SCHEMA\(\('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);

  // Read back: each annotation as it was stated (a drawing's note is not semantic PMI; the H7 bore comes back as its
  // diameter, named `bore_1`: an SDK id has no `#`).
  const back = readStepPmi(out.content);
  assert.deepEqual(back.unread, []);
  const stated = doc.annotations!.filter((a) => a.type !== "note").map((a) => semantics(a as never));
  assert.deepEqual(back.annotations.map((a) => semantics(a as never)), [...stated.filter((a) => a.type !== "surfaceFinish"), { id: "bore_1", type: "radialDimension", measure: "diameter", tolerance: { class: "H7" } }, ...stated.filter((a) => a.type === "surfaceFinish")]);
  // And on the faces it was put on: each end of a dimension measures what was dimensioned.
  const thick = back.annotations.find((a) => a.id === "thick")!;
  const width = back.annotations.find((a) => a.id === "width")!;
  const end = (x: unknown) => (x as { ref: { signature: { point: number[] } } }).ref.signature.point;
  assert.equal(thick.type === "linearDimension" && end(thick.b)[2]! - end(thick.a)[2]!, 10);
  assert.equal(width.type === "linearDimension" && end(width.b)[0]! - end(width.a)[0]!, 60);

  // The geometry still reads: one solid, the plate less its bore.
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const shapes = occ.importSTEP(out.content);
    assert.equal(shapes.length, 1);
    assert.ok(Math.abs(occ.getVolume(shapes[0]!) - (60 * 40 * 10 - Math.PI * 25 * 10)) < 1e-6 * 24000);
  });

  // The golden file, and OCCT's reading of it.
  const golden = join(fixtures, "plate.step");
  if (process.env.UPDATE_GOLDEN) writeFileSync(golden, timeless(out.content));
  assert.equal(timeless(out.content), readFileSync(golden, "utf8"), "the export differs from the golden plate.step (UPDATE_GOLDEN=1 writes it)");
  const listed = occtListing(golden);
  if (!listed) return void console.log("OCCT's reader did not run (uv or cadquery-ocp is not on this machine): the golden listing is not checked again");
  const listing = join(fixtures, "plate.occt.json");
  if (process.env.UPDATE_GOLDEN) writeFileSync(listing, listed);
  assert.deepEqual(JSON.parse(listed), JSON.parse(readFileSync(listing, "utf8")));
});

test("OCCT's reader lists the PMI of the golden file as ours reads it", () => {
  // From the committed listing: what OCCT read from plate.step, held to what the document stated.
  const occt = JSON.parse(readFileSync(join(fixtures, "plate.occt.json"), "utf8"));
  const tol = occt.tolerances.map((t: { type: string; value: number; zone: string; material: string; datums: string[]; on: { surface: string }[] }) => [t.type, t.value, t.zone, t.material, t.datums.join("|"), t.on.map((o) => o.surface).join()]);
  assert.deepEqual(tol, [
    ["Flatness", 0.05, "None", "None", "", "plane"],
    ["Perpendicularity", 0.02, "None", "None", "A", "plane"],
    ["Position", 0.1, "Diameter", "M", "A|B (MaximumMaterialRequirement)", "cylinder"],
  ]);
  const dims = occt.dimensions.map((d: { type: string; value: number; upper?: number; lower?: number; class?: boolean; on: unknown[] }) => [d.type, d.value, d.upper ?? null, d.lower ?? null, !!d.class, d.on.length]);
  // OCCT's XDE holds a lower deviation as its size below the nominal (0.1 for -0.1).
  assert.deepEqual(dims, [
    ["Location_LinearDistance", 10, 0.1, 0.1, false, 2],
    ["Location_LinearDistance", 60, 0.3, 0.3, false, 2],
    ["Size_Diameter", 10, null, null, false, 1],
    ["Size_Diameter", 10, null, null, true, 1],
  ]);
  assert.deepEqual(occt.fits, [{ form: "H", zone: "hole", grade: "7", source: "ISO 286-1" }]);
  assert.deepEqual(new Set(occt.datums.map((d: { letter: string }) => d.letter)), new Set(["A", "B"]));
  assert.deepEqual(occt.finishes.map((f: Record<string, unknown>) => [f.name, f.Ra, f["material removal"], f["manufacturing method"], (f.on as { boxCentre: number[] }).boxCentre]), [
    ["top_finish", { value: 1.6, prefix: "StepBasic_spMicro" }, "required", "milled", [0, 0, 10]],
  ]);
});

/** OCCT's listing of a STEP file's PMI, or null when uv cannot run the reader here. */
function occtListing(file: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), "step-pmi-"));
  try {
    const out = join(dir, "listing.json");
    const run = spawnSync("uv", ["run", "--no-project", "--python", "3.12", "--with", "cadquery-ocp==8.0.1.1.0", "python", reader, file, "--out", out], { encoding: "utf8", timeout: 240_000 });
    if (run.error && (run.error as NodeJS.ErrnoException).code === "ENOENT") return null;
    assert.equal(run.status, 0, `OCCT's reader failed: ${run.stderr.slice(-2000)}`);
    return readFileSync(out, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
