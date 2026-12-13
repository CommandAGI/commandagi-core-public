// A mill check judges the part's material by the family its grade has in the materials tables along the document's
// folder, as its mass is judged: a shop's own grade (a row its own `materials/<name>.csv` adds) is not "unknown" just
// because the shipped table has no row of it. The geometry is hand-made (a 60 × 40 × 6 plate): what is under test is
// which tables the check reads, not the kernel's build (tests/workbench/dfm-kernel.test.mjs is the kernel's own).
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { checkBodies, runDesignChecks, type CheckGeometry, type CheckMesh } from "./design-checks";
import type { EngineeringMaterial } from "./engineering";
import type { ThreeDDocument } from "./types";

const SIZE: [number, number, number] = [60, 40, 6];

/** The plate's 12 triangles, one group per face, wound outward. */
function plateMesh(body: string): CheckMesh {
  const [w, l, h] = SIZE;
  const corners = [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0], [0, 0, h], [w, 0, h], [w, l, h], [0, l, h]];
  // Each face as two triangles over its four corners, counter-clockwise seen from outside.
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const positions: number[] = [], indices: number[] = [], faceGroups: number[] = [];
  for (const quad of faces) {
    const start = indices.length;
    for (const i of [...quad, quad[0]!, quad[2]!]) {
      indices.push(positions.length / 3);
      positions.push(...corners[i]!);
    }
    faceGroups.push(start, indices.length - start);
  }
  return { body, positions: new Float64Array(positions), indices: new Uint32Array(indices), faceGroups: new Uint32Array(faceGroups) };
}

/** A milled plate of a grade the shipped table may not know. */
function plate(material: string): ThreeDDocument {
  return {
    ...newDocument("Plate"),
    features: { p1: { id: "p1", name: "Plate", type: "box", center: [SIZE[0] / 2, SIZE[1] / 2, SIZE[2] / 2], size: SIZE, operation: "new" } },
    bodyMeta: { p1: { name: "Plate", engineering: { material, process: "cnc-milling" } } },
  };
}

const geometry = (doc: ThreeDDocument): CheckGeometry => ({
  bodies: checkBodies(doc, [{ id: "body_0", featureIds: ["p1"], volume: SIZE[0] * SIZE[1] * SIZE[2], area: 1, bounds: { min: [0, 0, 0], max: [...SIZE] } }]),
  interference: null, holes: [], shafts: [], edges: [], faces: [], symmetry: [], stacks: [], meshes: [plateMesh("body_0")],
});

const MILL = { checks: [{ id: "mill", kind: "mill", options: { limits: { travel_mm: [300, 300, 300], min_wall_mm: 0.5, materials: ["aluminium"] }, tools: [3.175] } }], declared: true };
const materialOf = (report: ReturnType<typeof runDesignChecks>) => report.findings.find((f) => f.rule === "mill.material");

// A shop's own grade: the shipped table has no row "EX-1", and the folder's table says it is aluminium, which the 3018 cuts.
const SHOP: EngineeringMaterial[] = [{ id: "EX-1", name: "plate, lot 7", family: "aluminium", densityGCm3: 2.71, source: "mill certificate 4711" }];

test("a mill check reads the part's grade in the materials tables along the document's folder", () => {
  const doc = plate("EX-1");
  assert.equal(materialOf(runDesignChecks(doc, geometry(doc), MILL, {}, {}, SHOP)), undefined);
  // The same grade with no folder table: the shipped table has no row of it, so its family is not known and the check
  // says so (a warning, never a pass).
  const alone = materialOf(runDesignChecks(doc, geometry(doc), MILL, {}, {}, []));
  assert.deepEqual([alone?.severity, alone?.message], ["warning", "Plate: mill.material was not judged: EX-1 is not in the materials table, so its family is not known; this machine cuts aluminium"]);
  // A grade of a family this machine does not cut fails, whether the row is the folder's or the shipped table's.
  const brass: EngineeringMaterial[] = [{ ...SHOP[0]!, id: "EX-2", family: "brass" }];
  const other = plate("EX-2");
  assert.equal(materialOf(runDesignChecks(other, geometry(other), MILL, {}, {}, brass))?.severity, "error");
});
