// A part's engineering data: the mass an observation reports, the materials table a folder adds, and the bill of
// materials of an assembly. The observations are hand-built (a 60 × 40 × 6 plate is 14 400 mm³): the kernel's own
// volume is checked by the 3D service's selfcheck.
import { fabricOfRow } from "./fabric";
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { readFileSync } from "node:fs";
import { billOfMaterials, bodyMass, bomCsv, findMaterial, parseMaterialsCsv, SHIPPED_MATERIALS, withMass } from "./engineering";
import { holeSize, sizedHole } from "./hole-sizes";
import type { BodyObservation, DocumentObservation } from "./observation";
import type { ThreeDDocument } from "./types";

const body = (id: string, featureIds: string[], volume: number): BodyObservation => ({
  id,
  featureIds,
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  mass: { volume, surfaceArea: 1, centerOfMass: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
  faces: [],
  edges: [],
  vertices: [],
});
const observed = (...bodies: BodyObservation[]): DocumentObservation => ({ documentId: "d", digest: "", bodies, errors: {}, rebuildMs: 0 });
const plate = (engineering?: ThreeDDocument["bodyMeta"][string]["engineering"]): ThreeDDocument => ({
  ...newDocument("Plate"),
  features: { extrude1: { id: "extrude1", name: "Plate", type: "box", center: [0, 0, 3], size: [60, 40, 6], operation: "new" } },
  bodyMeta: engineering ? { extrude1: { engineering } } : {},
});

test("a body's mass is its volume × the density of its engineering material, and says where the density was read", () => {
  const obs = withMass(plate({ material: "6061-T6" }), observed(body("body_0", ["sketch1", "extrude1"], 14400)));
  const mass = obs.bodies[0]!.mass;
  // 14.4 cm³ × 2.70 g/cm³ (the shipped table's row, read from the Aalco data sheet).
  assert.ok(Math.abs(mass.grams! - 38.88) < 1e-9);
  assert.equal(mass.massFrom?.from, "volume × density");
  assert.equal(mass.massFrom?.densityGCm3, 2.7);
  assert.match(mass.massFrom!.source, /Aalco/);
  assert.equal(mass.volume, 14400);
});

test("a body with no engineering material has no mass: nothing is guessed from its render material", () => {
  const steelLook = { ...plate(), bodyMeta: { extrude1: { material: { preset: "steel" as const, color: "#9fa6ad", metalness: 0.95, roughness: 0.28, envIntensity: 1 } } } };
  const mass = withMass(steelLook, observed(body("body_0", ["extrude1"], 14400))).bodies[0]!.mass;
  assert.equal(mass.grams, undefined);
  assert.equal(mass.noMass, "no engineering material is declared on this body");
  assert.deepEqual(bodyMass(plate({ material: "unobtainium" }), body("body_0", ["extrude1"], 1)), { reason: 'no materials table has a row "unobtainium"' });
  // A weighed mass stands in place of volume × density.
  assert.deepEqual(bodyMass(plate({ material: "6061-T6", mass: { grams: 41, source: "scale, 2026-10-12" } }), body("body_0", ["extrude1"], 14400)), { grams: 41, from: "declared", source: "scale, 2026-10-12" });
});

test("a materials table of a folder is read before the shipped one; a row with no source is refused", () => {
  const mine = parseMaterialsCsv('id,name,density_g_cm3,source,observed_at\n6061-T6,"plate, lot 7",2.71,mill certificate 4711,2026-10-12\n', "materials/shop.csv");
  assert.equal(findMaterial("6061-t6", mine)?.densityGCm3, 2.71);
  assert.equal(findMaterial("6061-T6")?.densityGCm3, 2.7);
  const mass = bodyMass(plate({ material: "6061-T6" }), body("body_0", ["extrude1"], 1000), mine);
  assert.deepEqual(mass, { grams: 2.71, from: "volume × density", material: "6061-T6", densityGCm3: 2.71, source: "mill certificate 4711" });
  assert.throws(() => parseMaterialsCsv("id,density_g_cm3,source\nX,1.2,\n", "materials/shop.csv"), { message: "materials/shop.csv row 2 (X): no source; a material row names where its numbers were read" });
  assert.throws(() => parseMaterialsCsv("id,density_g_cm3\nX,1.2\n", "materials/shop.csv"), { message: "materials/shop.csv: no source column" });
});

test("a row's Poisson's ratio is read when its source states one, blank when not; a value outside [0, 0.5) is refused", () => {
  // The shipped table (global/materials/engineering.csv), through the generated data the engine carries.
  assert.equal(findMaterial("6061-T6")?.poissonsRatio, 0.33);
  assert.equal(findMaterial("S235JR")?.poissonsRatio, 0.3);
  assert.equal(findMaterial("PETG")?.poissonsRatio, undefined, "Prusament's sheet states none, so the cell is blank");
  const shipped = parseMaterialsCsv(readFileSync(new URL("../../../working/home+user-commandagi+global/materials/engineering.csv", import.meta.url), "utf8"), "engineering.csv");
  assert.deepEqual(shipped.map((m) => [m.id, m.poissonsRatio]), SHIPPED_MATERIALS.map((m) => [m.id, m.poissonsRatio]), "the generated data is the table's");
  const mine = parseMaterialsCsv("id,density_g_cm3,poissons_ratio,source\nX,1.2,0.35,coupon test 3\n", "m.csv");
  assert.equal(mine[0]!.poissonsRatio, 0.35);
  assert.throws(() => parseMaterialsCsv("id,density_g_cm3,poissons_ratio,source\nX,1.2,0.5,coupon\n", "m.csv"), { message: "m.csv row 2 (X): poissons_ratio is a number from 0 to below 0.5, not 0.5" });
});

test("an assembly's bill of materials: linked parts by their file, identical parts as one line, a part that was not read still listed", () => {
  const screw: ThreeDDocument = {
    ...newDocument("socket head cap screw · M4"),
    features: { shank: { id: "shank", name: "Threaded shank", type: "cylinder", center: [0, 0, 0], axis: [0, 0, -1], radius: 2, height: 16, operation: "new" } },
    parameters: { length: { name: "length", value: 20, unit: "mm", bindings: [{ target: "shank", field: "height" }] } },
    bodyMeta: { shank: { engineering: { description: "Hexagon socket head cap screws", process: "purchased" } } },
    standardParts: {
      shank: {
        schema: "commandagi.mechanical-standard-part/v1", id: "iso-4762-m4", catalogId: "commandagi-public-standard-parts", catalogVersion: "2026.1", owner: "org-commandagi", visibility: "public",
        group: "mechanical-fasteners/screws/socket-head-cap", family: "socket-head-cap-screw", name: "socket head cap screw · M4", designation: "ISO 4762 M4×16", designationTemplate: "ISO 4762 M4×{lengthMm}",
        standards: [{ organization: "ISO", number: "4762" }], representation: "nominal", conformance: "reference-only", unit: "mm", parameters: { lengthMm: 16 }, documentParameters: { lengthMm: "length" }, interfaces: [],
        sourcePath: "library/mechanical-fasteners/screws/socket-head-cap/iso-4762-m4.3d.tsx", provenance: { publisher: "CommandAGI", generatedBy: "test", license: "CC0-1.0", notice: "reference only" }, approvedManufacturerPartIds: [], attributes: {},
      },
    },
  };
  const part = (id: string, path: string) => ({ id, name: id, type: "externalPart" as const, path, importer: "3d" as const, placement: { position: [0, 0, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: 1 }, operation: "new" as const });
  const assembly: ThreeDDocument = { ...newDocument("Deck"), isAssembly: true, features: { p: part("p", "plate.3d.tsx"), s1: part("s1", "lib/iso-4762-m4.3d.tsx"), s2: part("s2", "lib/iso-4762-m4.3d.tsx"), lost: part("lost", "missing.3d.tsx") } };
  const engineering = {
    partNumber: "CA-0001", material: "6061-T6", process: "cnc-milling" as const, finish: "anodize clear", make: { shop: "Shop A" },
    suppliers: [{ name: "Shop A", sku: "A-77", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 31.5 }, { quantity: 10, unitPrice: 24 }], source: "quote Q-118", date: "2026-10-01" }],
  };
  const files: Record<string, { doc: ThreeDDocument; observation?: DocumentObservation }> = {
    "plate.3d.tsx": { doc: plate(engineering), observation: observed(body("body_0", ["extrude1"], 14400)) },
    "lib/iso-4762-m4.3d.tsx": { doc: screw },
  };
  const lines = billOfMaterials(assembly, { resolve: (f) => files[f.path ?? f.fileName ?? ""] ?? null });
  assert.deepEqual(lines.map((l) => [l.item, l.quantity, l.part, l.source]), [
    [1, 1, "Plate", "plate.3d.tsx"],
    [2, 2, "socket head cap screw · M4", "lib/iso-4762-m4.3d.tsx"],
    [3, 1, "lost", "missing.3d.tsx"],
  ]);
  assert.ok(Math.abs(lines[0]!.massG! - 38.88) < 1e-9);
  const { partNumber, material, process, finish, supplier, supplierSku, priceBreaks, currency, priceSource, priceDate, maker } = lines[0]!;
  assert.deepEqual([partNumber, material, process, finish, supplier, supplierSku, priceBreaks, currency, priceSource, priceDate, maker], ["CA-0001", "6061-T6", "cnc-milling", "anodize clear", "Shop A", "A-77", "1: 31.5; 10: 24", "USD", "quote Q-118", "2026-10-01", "Shop A"]);
  // A standard part's designation follows its length parameter (20, not the 16 it was made with).
  assert.deepEqual([lines[1]!.designation, lines[1]!.standard, lines[1]!.process], ["ISO 4762 M4×20", "ISO 4762", "purchased"]);
  assert.equal(
    bomCsv(lines),
    [
      "item,qty,part,part_number,designation,standard,description,material,process,finish,manufacturer,mpn,supplier,supplier_sku,price_breaks,currency,moq,lead_time_days,price_source,price_date,maker,mass_g,source",
      "1,1,Plate,CA-0001,,,,6061-T6,cnc-milling,anodize clear,,,Shop A,A-77,1: 31.5; 10: 24,USD,,,quote Q-118,2026-10-01,Shop A,38.88,plate.3d.tsx",
      `2,2,socket head cap screw · M4,ISO 4762 M4×20,ISO 4762 M4×20,ISO 4762,Hexagon socket head cap screws,,purchased${",".repeat(14)}lib/iso-4762-m4.3d.tsx`,
      `3,1,lost${",".repeat(20)}missing.3d.tsx`,
      "",
    ].join("\n"),
  );
});

test("a fastener stack's pieces are lines by their designation, so identical screws are one line with their count; a line is named as the checks name its body (LABS-16)", () => {
  const doc: ThreeDDocument = {
    ...plate({ partNumber: "CA-0001", material: "6061-T6" }),
    fasteners: [
      { id: "f1", part: "iso-4762-m6", length: 18, at: [-10, 0, 6], clamped: ["Lid"], receiver: "Plate" },
      { id: "f2", part: "iso-4762-m6", length: 18, at: [10, 0, 6], clamped: ["Lid"], receiver: "Plate" },
      { id: "f3", part: "iso-4017-m6", length: 30, at: [0, 10, 6], clamped: ["Plate"], washer: "iso-7089-m6", nut: "iso-4032-m6", grip: 6 },
    ],
  };
  const obs = observed(body("body_0", ["extrude1"], 14400), ...["f1", "f2", "f3", "f3.washer", "f3.nut"].map((id) => body(id, [], 100)));
  const lines = billOfMaterials(doc, { observation: obs });
  assert.deepEqual(lines.map((l) => [l.quantity, l.part, l.designation, l.standard, l.process]), [
    [1, "Plate", undefined, undefined, undefined],
    [2, "ISO 4762 M6×18", "ISO 4762 M6×18", "ISO 4762", "purchased"],
    [1, "ISO 4017 M6×30", "ISO 4017 M6×30", "ISO 4017", "purchased"],
    [1, "ISO 7089 M6", "ISO 7089 M6", "ISO 7089", "purchased"],
    [1, "ISO 4032 M6", "ISO 4032 M6", "ISO 4032", "purchased"],
  ]);
});

test("a hole's size wins over its diameter and its head", () => {
  assert.equal(holeSize("M4 close fit").diameter, 4.3);
  // The fields hold an M4 hole's numbers and the size says M5: the hole is an M5 hole.
  assert.deepEqual(sizedHole({ size: "M5 normal fit", diameter: 4.5, style: "counterbore", headDiameter: 8, headDepth: 4.4 }), { size: "M5 normal fit", diameter: 5.5, style: "counterbore", headDiameter: 10, headDepth: 5.4 });
  assert.deepEqual(sizedHole({ diameter: 6 }), { diameter: 6 });
});

test("a fabric is a materials row too: the shipped fabrics table reads as a cloth's fabric in SI, and a tension that does not rise is refused", () => {
  const rows = parseMaterialsCsv(readFileSync(new URL("../../../working/home+user-commandagi+global/materials/fabrics.csv", import.meta.url), "utf8"), "fabrics.csv");
  const knit = rows.find((r) => r.id === "ACRYLIC-RIB-KNIT")!;
  const fabric = fabricOfRow(knit);
  assert.ok(!("error" in fabric));
  assert.equal(fabric.density, 0.44, "440 g/m² is 0.44 kg/m²");
  assert.deepEqual(fabric.stretch[0], [[0.48, 11]], "the course: 0.55 N on a 50 mm strip at 48 %");
  assert.ok(rows.every((r) => !("error" in fabricOfRow(r))), "every shipped fabric states one");
  assert.throws(() => parseMaterialsCsv("id,density_g_cm3,areal_density_g_m2,tension_u_n_m,tension_v_n_m,source\nK,0.1,200,0.3:30 0.1:40,10,est\n", "m.csv"), /tension_u_n_m: the table "0.3:30 0.1:40" does not rise/);
  assert.deepEqual(fabricOfRow(parseMaterialsCsv("id,density_g_cm3,source\nPLA,1.24,sheet\n", "m.csv")[0]!), { error: "PLA states no fabric (areal_density_g_m2, tension_u_n_m, tension_v_n_m)" });
});
