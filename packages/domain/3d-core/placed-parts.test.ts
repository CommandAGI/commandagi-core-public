// A placed file is read as what its code states (docs/formats.md § logistics, the roll-up): the bodies the
// placed document states are its parts, and what the placement states of the part itself says more of it. The
// bodies are the ones a rebuild of the assembly makes, hand-made as the linked parts' tests make them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { linkedDocument, type PlacedDocuments } from "./linked-parts";
import { checkBodies, runDesignChecks, type CheckGeometry } from "./design-checks";
import { fastenerSpecs } from "./fasteners";
import { bomTable } from "@commandagi/world/logistics.js";
import type { ExternalPartRef, ThreeDDocument } from "./types";

const part = (name: string, id: string, engineering: Record<string, unknown>): ThreeDDocument => ({
  ...newDocument(name),
  features: { [id]: { id, name, type: "box", center: [0, 0, 3], size: [60, 40, 6], operation: "new" } },
  bodyMeta: { [id]: { name, engineering } },
});
const place = (id: string, fileName: string, name = id): ExternalPartRef => ({
  id, name, type: "externalPart", fileName, importer: "3d", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new",
});
const assembly = (name: string, features: ExternalPartRef[], extra: Partial<ThreeDDocument> = {}): ThreeDDocument => ({
  ...newDocument(name), isAssembly: true, features: Object.fromEntries(features.map((f) => [f.id, f])), bodyMeta: {}, ...extra,
});
const SCREW = part("Screw", "screw", { partNumber: "MF-SHCS-M4x12", process: "purchased", suppliers: [{ name: "Shop", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 0.2 }] }] });
const placed: PlacedDocuments = { "3d:name:Screw.3d.tsx": SCREW };
const geometry = (doc: ThreeDDocument): CheckGeometry => {
  const ids = [...Object.values(doc.features).filter((f) => f.type === "externalPart").map((f) => f.id), ...fastenerSpecs(doc.fasteners).specs.flatMap((s) => s.pieces.map((p) => p.id))];
  const raw = ids.map((id) => ({ id, featureIds: doc.features[id] ? [id] : [], volume: 14400, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }));
  return { bodies: checkBodies(doc, raw), interference: null, holes: [], shafts: [], edges: [], faces: [], symmetry: [], stacks: [] };
};

test("a placed file of one part is one line: what the placement states says more of it (docs/formats.md § logistics)", () => {
  const offers = [{ name: "Shop", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 5 }] }];
  const doc = assembly("Plate", [place("screw", "Screw.3d.tsx", "Screw")], {
    checks: [{ id: "sourcing", kind: "sourcing" }, { id: "cost", kind: "cost" }],
    bodyMeta: { screw: { name: "Screw", engineering: { partNumber: "MF-SHCS-M4x12", process: "purchased", suppliers: offers } } },
  });
  const report = runDesignChecks(doc, geometry(doc), undefined, {}, placed, []);
  assert.deepEqual(report.findings.filter((f) => f.rule === "no-supplier").map((f) => f.body?.partNumber), []);
  const screws = report.logistics!.lines.filter((l) => l.id === "screw");
  assert.equal(screws.length, 1);
  assert.equal((screws[0]! as { supplier?: string }).supplier, "Shop");
  assert.deepEqual(report.logistics!.quantities[0]!.unpriced, []);
});

test("a rod is a line of the bill with its material, length, strands and holds; a rod with no price stays unpriced (docs/formats.md § logistics, rods)", () => {
  const doc = assembly("Head", [place("screw", "Screw.3d.tsx", "Screw")], {
    checks: [{ id: "cost", kind: "cost" }],
    ports: [{ id: "pad1", body: "screw", at: [0, 0, 0], hold: "crimp" }],
    bodyMeta: { screw: { name: "Screw", engineering: { partNumber: "MF-SHCS-M4x12", process: "purchased", suppliers: [{ name: "Shop", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 5 }] }] } } },
  });
  const features = doc.features as Record<string, unknown>;
  features.hair = { id: "hair", name: "Hair", type: "rod", material: "nylon", strands: [[[0, 0, 0], [0, 0, 10]], [[1, 0, 0], [1, 0, 10]]], from: { body: "mesh_scalp", hold: "solder" } };
  features.lead = { id: "lead", name: "Lead", type: "rod", points: [[0, 0, 0], [3, 4, 0]], from: { port: "pad1" }, to: { body: "mesh_scalp", hold: "insert" } };
  features.spare = { id: "spare", name: "Spare", type: "rod", points: [[0, 0, 0], [0, 0, 5]], suppressed: true };
  const report = runDesignChecks(doc, geometry(doc), undefined, {}, placed, []);
  const lines = report.logistics!.lines;
  const hair = lines.find((l) => l.id === "hair")!, lead = lines.find((l) => l.id === "lead")!;
  assert.deepEqual(hair.rod, { material: "nylon", length: 10, strands: 2, from: { kind: "solder", on: "mesh_scalp" } });
  assert.equal(hair.qty, 2);
  assert.deepEqual(lead.rod, { length: 5, strands: 1, from: { kind: "crimp", on: "pad1" }, to: { kind: "insert", on: "mesh_scalp" } });
  assert.equal(lines.some((l) => l.id === "spare"), false);
  // Unpriced, never zero: the roll-up lists the rod without a price, and the cost check warns where a bought part is an error.
  assert.equal(hair.unitPrice, undefined);
  assert.deepEqual(report.logistics!.quantities[0]!.unpriced, ["hair", "lead"]);
  assert.deepEqual(report.findings.filter((f) => f.rule === "no-price").map((f) => [f.body?.id, f.severity]), [["hair", "warning"], ["lead", "warning"]]);
  const table = bomTable(report.logistics, 1);
  assert.deepEqual(table.lines.find((l) => l.id === "hair")!.rod, hair.rod);
  assert.equal(table.lines.find((l) => l.id === "hair")!.extended, null);
});
