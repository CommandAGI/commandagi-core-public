// What a placed file brings into the assembly that places it, as every consumer reads it: the checks (part numbers,
// the logistics lines), the bill of materials and the mass. The bodies are the ones a rebuild of the assembly makes
// (one per placement, one per fastener piece), with hand-made sizes: the kernel's own build is the CLI tests'
// (tests/workbench/linked-parts.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { bodyName } from "./body-names";
import { placementRotate } from "./placement";
import { joinedPath, linkedDocument, type PlacedDocuments } from "./linked-parts";
import { checkBodies, checkDeviceRefs, chosenPlan, planChecks, readAlongSearchPath, registerDesignCheck, runDesignChecks, type CheckGeometry } from "./design-checks";
import { billOfMaterials, withMass } from "./engineering";
import { fastenerSpecs } from "./fasteners";
import type { PartEngineering } from "./engineering";
import type { ExternalPartRef, ThreeDDocument } from "./types";

const part = (name: string, id: string, engineering: PartEngineering): ThreeDDocument => ({
  ...newDocument(name),
  features: { [id]: { id, name, type: "box", center: [0, 0, 3], size: [60, 40, 6], operation: "new" } },
  bodyMeta: { [id]: { name, engineering } },
});
const place = (id: string, fileName: string, position: [number, number, number] = [0, 0, 0], quaternion: [number, number, number, number] = [0, 0, 0, 1], name = id): ExternalPartRef => ({
  id, name, type: "externalPart", fileName, importer: "3d", placement: { position, quaternion, scale: 1 }, operation: "new",
});
const assembly = (name: string, features: ExternalPartRef[], extra: Partial<ThreeDDocument> = {}): ThreeDDocument => ({
  ...newDocument(name), isAssembly: true, features: Object.fromEntries(features.map((f) => [f.id, f])), bodyMeta: {}, ...extra,
});

const BASE = part("Base", "base", { partNumber: "MF-T-BASE", material: "6061-T6", process: "cnc-milling" });
const PLATE = part("Plate", "plate", { partNumber: "MF-T-PLATE", material: "6061-T6", process: "purchased" });
// A dock: a base and a plate held by two screws, a part of its own that it accepts a finding of.
const DOCK = assembly("Dock", [place("base", "Base.3d.tsx", [0, 0, 0], undefined, "Base"), place("plate", "Plate.3d.tsx", [0, 0, 10], undefined, "Plate")], {
  fasteners: [
    { id: "s1", part: "iso-4762-m4", length: 12, at: [-20, 0, 16], clamped: ["Plate"], receiver: "Base" },
    { id: "s2", part: "iso-4762-m4", length: 12, at: [20, 0, 16], clamped: ["Plate"], receiver: "Base" },
  ],
  permitted: [{ id: "gland", check: "holes", body: "base", reason: "cable gland bore" }],
});
const placed: PlacedDocuments = { "3d:name:Base.3d.tsx": BASE, "3d:name:Plate.3d.tsx": PLATE, "3d:name:Dock.3d.tsx": DOCK };
// A bay: the dock twice (the second turned 90° about Z), one more plate, a sourcing and a cost check.
const TURN: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
const BAY = assembly("Bay", [place("a", "Dock.3d.tsx", [0, 0, 0], undefined, "Dock A"), place("b", "Dock.3d.tsx", [100, 0, 0], TURN, "Dock B"), place("p3", "Plate.3d.tsx", [0, 0, 40], undefined, "Plate 3")], {
  checks: [{ id: "sourcing", kind: "sourcing" }, { id: "cost", kind: "cost" }, { id: "process", kind: "process" }],
});

/** The bodies a rebuild of the linked bay makes: one per placement and one per fastener piece. */
function geometry(doc: ThreeDDocument): CheckGeometry {
  const ids = [...Object.values(doc.features).filter((f) => f.type === "externalPart").map((f) => f.id), ...fastenerSpecs(doc.fasteners).specs.flatMap((s) => s.pieces.map((p) => p.id))];
  const raw = ids.map((id) => ({ id, featureIds: doc.features[id] ? [id] : [], volume: 14400, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }));
  return { bodies: checkBodies(doc, raw), interference: null, holes: [], shafts: [], edges: [], faces: [], symmetry: [], stacks: [] };
}

test("a placed assembly's parts, screws and permits are placed in the assembly that places it, under <placement>/<id>", () => {
  const { doc } = linkedDocument(BAY, placed);
  assert.deepEqual(Object.keys(doc.features).sort(), ["a/base", "a/plate", "b/base", "b/plate", "p3"]);
  assert.equal(doc.features["b/plate"]!.name, "Dock B/Plate");
  // The dock's second screw, turned with the dock: (20, 0, 16) → (0, 20, 16), then moved 100 mm along X.
  const s2 = doc.fasteners!.find((s) => s.id === "b/s2")!;
  assert.deepEqual(s2.at.map((v) => Math.round(v * 1e9) / 1e9), [100, 20, 16]);
  assert.deepEqual([s2.clamped, s2.receiver], [["b/plate"], "b/base"]);
  assert.deepEqual(doc.permitted!.map((p) => [p.id, p.body]), [["a/gland", "a/base"], ["b/gland", "b/base"]]);
});

test("a placed file of two parts: each is named under the placement, never by the placement's name alone (ROUTER-04)", () => {
  // A frame: two bodies, one the file names, one it does not.
  const FRAME: ThreeDDocument = {
    ...newDocument("Frame"),
    features: {
      a1: { id: "a1", name: "", type: "box", center: [0, 0, 3], size: [60, 20, 6], operation: "new" },
      a2: { id: "a2", name: "Rail", type: "box", center: [0, 0, 9], size: [60, 10, 6], operation: "new" },
    },
    bodyMeta: {
      a1: { engineering: { partNumber: "MF-T-A1", process: "purchased" } },
      a2: { engineering: { partNumber: "MF-T-A2", process: "purchased" } },
    },
  };
  const { doc } = linkedDocument(assembly("Bay", [place("car", "Frame.3d.tsx", undefined, undefined, "Car")]), { "3d:name:Frame.3d.tsx": FRAME });
  // Each body keeps its id under the placement and the name the file gives it under the placement's name.
  const named = (id: string) => bodyName(doc, { id, featureIds: ["car", id] });
  assert.equal(named("car/a1"), "Car/a1");
  assert.equal(named("car/a2"), "Car/Rail");
});

test("a bought part with a keep-out or a moving member is not fused into one body where it is placed (the library's servo)", () => {
  // A servo as the library draws it: its case and its horn on a joint, and its lead's keep-out; one part number.
  const box = (id: string, z: number) => ({ id, name: id, type: "box" as const, center: [0, 0, z] as [number, number, number], size: [10, 10, 2] as [number, number, number], operation: "new" as const });
  const SERVO: ThreeDDocument = {
    ...newDocument("Servo"),
    features: { case: box("case", 0), horn: box("horn", 5), lead: box("lead", -5) },
    bodyMeta: { case: { name: "Servo case", engineering: { partNumber: "ADA-169", process: "purchased" } }, horn: { name: "Horn", engineering: { process: "reference" } }, lead: { name: "Lead (keep-out)", engineering: { process: "reference" } } },
    dynamics: { joints: [{ id: "output", kind: "revolute", a: "horn", b: "case", anchor: [0, 0, 4], axis: [0, 0, 1], limits: [-1.57, 1.57] }] } as ThreeDDocument["dynamics"],
  };
  const { doc } = linkedDocument(assembly("Bot", [place("pan", "Servo.3d.tsx")]), { "3d:name:Servo.3d.tsx": SERVO });
  // The placement states no part of its own, so the rebuild keeps each body: pan/case, pan/horn, pan/lead.
  assert.equal(doc.bodyMeta.pan?.engineering, undefined);
  assert.equal(doc.bodyMeta["pan/case"]!.engineering!.partNumber, "ADA-169");
  assert.equal(doc.bodyMeta["pan/lead"]!.engineering!.process, "reference");
  // A file of one part with neither is still that part, as before.
  assert.equal(linkedDocument(assembly("Bay", [place("p", "Plate.3d.tsx")]), placed).doc.bodyMeta.p!.engineering!.partNumber, "MF-T-PLATE");
});

test("bodies that share only a material grade stay bodies of their own, each with its grade and its look", () => {
  // A frame of two members, both S235JR, no part number: not one part.
  const frame: ThreeDDocument = {
    ...newDocument("Frame"),
    features: {
      col: { id: "col", name: "Column", type: "box", center: [0, 0, 500], size: [100, 100, 1000], operation: "new" },
      raf: { id: "raf", name: "Rafter", type: "box", center: [0, 0, 1050], size: [1000, 100, 100], operation: "new" },
    },
    bodyMeta: {
      col: { name: "Column", engineering: { material: "S235JR" }, material: { preset: "custom", color: "#cbd0cc", metalness: 0, roughness: 0.5, envIntensity: 1 } },
      raf: { name: "Rafter", engineering: { material: "S235JR" }, material: { preset: "custom", color: "#a72920", metalness: 0, roughness: 0.5, envIntensity: 1 } },
    },
  };
  const doc = linkedDocument(assembly("Hall", [place("f", "Frame.3d.tsx")]), { ...placed, "3d:name:Frame.3d.tsx": frame }).doc;
  assert.equal(doc.bodyMeta.f?.engineering, undefined, "no part of the placement");
  assert.equal(doc.bodyMeta["f/col"]!.engineering!.material, "S235JR");
  assert.equal(doc.bodyMeta["f/raf"]!.material!.color, "#a72920");
});

test("a screw of the placing assembly names a member by its bare name only when one member has it (CORE-03)", () => {
  const screw = { id: "s9", part: "iso-4762-m4", length: 12, at: [0, 0, 60] as [number, number, number], clamped: ["Plate 3"], receiver: "base" };
  const once = linkedDocument(assembly("Bay", [place("a", "Dock.3d.tsx"), place("p3", "Plate.3d.tsx", [0, 0, 40], undefined, "Plate 3")], { fasteners: [screw] }), placed).doc;
  assert.deepEqual(once.fasteners!.find((s) => s.id === "s9")!.receiver, "a/base");
  // Two docks: "base" is two members' name, so it stays as written and the fasteners check names both.
  const twice = linkedDocument({ ...BAY, fasteners: [screw] }, placed).doc;
  assert.deepEqual(twice.fasteners!.find((s) => s.id === "s9")!.receiver, "base");
});

test("each placed part is what its file states: its part number in the checks, its material in the mass", () => {
  const { doc } = linkedDocument(BAY, placed);
  const bodies = geometry(doc).bodies;
  assert.deepEqual(bodies.filter((b) => !b.stack).map((b) => [b.id, b.partNumber, b.process]), [
    ["a/base", "MF-T-BASE", "cnc-milling"], ["a/plate", "MF-T-PLATE", "purchased"], ["b/base", "MF-T-BASE", "cnc-milling"], ["b/plate", "MF-T-PLATE", "purchased"], ["p3", "MF-T-PLATE", "purchased"],
  ]);
  const body = (id: string) => ({ id, featureIds: [id], bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] }, mass: { volume: 14400, surfaceArea: 1, centerOfMass: [0, 0, 0] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }, faces: [], edges: [], vertices: [] });
  const masses = withMass(doc, { documentId: "d", digest: "", bodies: [body("p3"), body("a/base")], errors: {}, rebuildMs: 0 }).bodies.map((b) => b.mass.grams);
  // 14.4 cm³ of 6061-T6 at 2.70 g/cm³ (the shipped table).
  assert.deepEqual(masses.map((g) => Math.round(g! * 1e6) / 1e6), [38.88, 38.88]);
  // The assembly's own statement for a placement stands before the file's.
  const own = linkedDocument({ ...BAY, bodyMeta: { p3: { engineering: { partNumber: "MF-T-PLATE-B", process: "purchased" } } } }, placed).doc;
  assert.equal(own.bodyMeta.p3!.engineering!.partNumber, "MF-T-PLATE-B");
});

test("a part placed several times is one finding with its count; the materials the caller read name an unknown grade", () => {
  const { doc } = linkedDocument(BAY, placed);
  const report = runDesignChecks(doc, geometry(doc), undefined, {}, placed, []);
  const findings = report.findings.map((f) => [f.check, f.rule, f.body?.partNumber ?? f.body?.id, (f.data as { count?: number } | undefined)?.count ?? 1]);
  assert.deepEqual(findings.filter(([check]) => check === "sourcing"), [
    ["sourcing", "no-maker", "MF-T-BASE", 2],
    ["sourcing", "no-supplier", "MF-T-PLATE", 3],
    ["sourcing", "no-supplier", "ISO 4762 M4×12", 4],
  ]);
  assert.match(report.findings.find((f) => f.rule === "no-supplier" && f.body?.partNumber === "MF-T-PLATE")!.message, /3 parts of the part number MF-T-PLATE: Dock A\/Plate, Dock B\/Plate, Plate 3/);
  assert.equal(report.findings.filter((f) => f.rule === "unknown-material").length, 0, "6061-T6 is a row of the shipped table");
  const unknown = linkedDocument({ ...BAY, features: { ...BAY.features, o1: place("o1", "Vee.3d.tsx") } }, { ...placed, "3d:name:Vee.3d.tsx": part("Vee", "vee", { partNumber: "MF-SH-VEE-20", material: "O1", process: "purchased" }) }).doc;
  const warned = runDesignChecks(unknown, geometry(unknown), undefined, {}, placed, []).findings.filter((f) => f.rule === "unknown-material");
  assert.deepEqual(warned.map((f) => [f.check, f.severity, f.data?.material]), [["process", "warning", "O1"]]);
  // A caller that read no materials tables (the editor's page) names none unknown.
  assert.equal(runDesignChecks(unknown, geometry(unknown), undefined, {}, placed).findings.filter((f) => f.rule === "unknown-material").length, 0);
});

test("one part number on a part of the assembly and on a placed part of another material is a collision (P7)", () => {
  const inline = { ...BAY, features: { ...BAY.features, own: { id: "own", name: "Own plate", type: "box" as const, center: [0, 0, 80] as [number, number, number], size: [60, 40, 6] as [number, number, number], operation: "new" as const } }, bodyMeta: { own: { name: "Own plate", engineering: { partNumber: "MF-T-PLATE", material: "PEEK", process: "purchased" as const } } } };
  const { doc } = linkedDocument(inline, placed);
  const g = geometry(doc);
  const raw = { id: "body_0", featureIds: ["own"], volume: 14400, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } };
  const report = runDesignChecks(doc, { ...g, bodies: [...g.bodies, ...checkBodies(doc, [raw])] }, undefined, {}, placed);
  const collision = report.findings.filter((f) => f.rule === "part-number-collision");
  assert.equal(collision.length, 1);
  assert.match(collision[0]!.message, /share the part number MF-T-PLATE but differ in material/);
});

test("the bill of materials of an assembly of placed files lists its screws, and one line per part number with its quantity", () => {
  const resolve = (f: ExternalPartRef) => (placed[`3d:name:${f.fileName}`] ? { doc: placed[`3d:name:${f.fileName}`]! } : null);
  const bom = (assembled: ThreeDDocument) => {
    const { doc } = linkedDocument(assembled, placed);
    const bodies = geometry(doc).bodies.map((b) => ({ id: b.id, featureIds: doc.features[b.id] ? [b.id] : [], bounds: b.bounds, mass: { volume: b.volume, surfaceArea: 1, centerOfMass: [0, 0, 0] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }, faces: [], edges: [], vertices: [] }));
    return billOfMaterials(doc, { resolve, observation: { documentId: "d", digest: "", bodies, errors: {}, rebuildMs: 0 } }).map((l) => [l.quantity, l.partNumber ?? l.designation]);
  };
  assert.deepEqual(bom(BAY), [[2, "MF-T-BASE"], [3, "MF-T-PLATE"], [4, "ISO 4762 M4×12"]]);
  // A dock alone: its screws are lines though every body of it is a placed file.
  assert.deepEqual(bom(DOCK), [[1, "MF-T-BASE"], [1, "MF-T-PLATE"], [2, "ISO 4762 M4×12"]]);
});

test("a placed latch closed by moves keeps its joint's stop: the turn about the joint's axis shifts its limits (CORE-58)", () => {
  // A latch arm turns −10°…0 about z through (10, 0, 0) on its base; the dock places the latch turned 90° and closes it.
  const LATCH: ThreeDDocument = {
    ...newDocument("Latch"),
    features: {
      base: { id: "base", name: "Base", type: "box", center: [0, 0, 5], size: [30, 30, 10], operation: "new" },
      arm: { id: "arm", name: "Arm", type: "box", center: [10, 10, 15], size: [4, 20, 10], operation: "new" },
    },
    bodyMeta: {},
    dynamics: { joints: [{ id: "latchJ", kind: "revolute", a: "Arm", b: "base", anchor: [10, 0, 10], axis: [0, 0, 1], limits: [-Math.PI / 18, 0] }] },
  };
  const t = -Math.PI / 18, c = [10, 0, 10];
  const closed = { position: [c[0]! - (c[0]! * Math.cos(t) - c[1]! * Math.sin(t)), c[1]! - (c[0]! * Math.sin(t) + c[1]! * Math.cos(t)), 0] as [number, number, number], quaternion: [0, 0, Math.sin(t / 2), Math.cos(t / 2)] as [number, number, number, number], scale: 1 };
  const dock = (latch: ExternalPartRef) => linkedDocument(assembly("Dock", [latch]), { ...placed, "3d:name:Latch.3d.tsx": LATCH }).doc.dynamics?.joints ?? [];
  const [j] = dock({ ...place("l", "Latch.3d.tsx", [100, 0, 0], TURN), moves: [{ body: "arm", placement: closed }] });
  assert.deepEqual([j!.id, j!.a, j!.b], ["l/latchJ", "l/arm", "l/base"]);
  // (10, 0, 10) turned 90° about z is (0, 10, 10), then 100 mm along x; the axis stays z.
  assert.deepEqual([...j!.anchor, ...j!.axis!].map((v) => Math.round(v * 1e9) / 1e9), [100, 10, 10, 0, 0, 1]);
  assert.deepEqual(j!.limits!.map((v) => Math.round(((v * 180) / Math.PI) * 1e6) / 1e6 + 0), [0, 10]);
  // Left out with the arm; kept as the file says when the latch is moved off its axis.
  assert.deepEqual(dock({ ...place("l", "Latch.3d.tsx"), omit: ["Arm"] }), []);
  const [off] = dock({ ...place("l", "Latch.3d.tsx"), moves: [{ body: "arm", placement: { position: [0, 0, 5], quaternion: [0, 0, 0, 1], scale: 1 } }] });
  assert.deepEqual(off!.limits, [-Math.PI / 18, 0]);
});

test("omit and moves name a placed assembly by its id, and a name that matches nothing is an error (CORE-59)", () => {
  // A station places a dock that places a pallet (an assembly of its own: a plate on a base, a screw, a label).
  const PALLET = assembly("Pallet", [place("pbase", "Base.3d.tsx", [0, 0, 0], undefined, "Pallet base"), place("pplate", "Plate.3d.tsx", [0, 0, 6], undefined, "Pallet plate")], {
    fasteners: [{ id: "ps", part: "iso-4762-m4", length: 12, at: [0, 0, 12], clamped: ["pplate"], receiver: "pbase" }],
    items: [{ id: "label", name: "Pallet label", qty: 1 }],
  });
  const SLOT = assembly("Slot", [place("base", "Base.3d.tsx"), place("pallet", "Pallet.3d.tsx", [0, 0, 20])]);
  const all: PlacedDocuments = { ...placed, "3d:name:Pallet.3d.tsx": PALLET, "3d:name:Slot.3d.tsx": SLOT };
  const station = (extra: Partial<ExternalPartRef>) => assembly("Station", [{ ...place("dock", "Slot.3d.tsx"), ...extra }]);

  const left = linkedDocument(station({ omit: ["pallet"] }), all).doc;
  assert.deepEqual(Object.keys(left.features).sort(), ["dock/base"], "the pallet's members are left out with it");
  assert.deepEqual([left.fasteners ?? [], left.items ?? []], [[], []], "its screw and its label go with it");

  const lifted = linkedDocument(station({ moves: [{ body: "pallet", placement: { position: [0, 0, 15], quaternion: [0, 0, 0, 1], scale: 1 } }] }), all).doc;
  assert.deepEqual(["dock/base", "dock/pallet/pbase", "dock/pallet/pplate"].map((id) => (lifted.features[id] as ExternalPartRef).placement.position[2]), [0, 35, 41]);
  assert.equal(lifted.fasteners!.find((s) => s.id === "dock/pallet/ps")!.at[2], 47, "the screw that holds only what moved moves with it");

  assert.throws(() => linkedDocument(station({ omit: ["palet"] }), all), /dock: omit names "palet", and Slot\.3d\.tsx has nothing called that/);
  assert.throws(() => linkedDocument(station({ moves: [{ body: "lid", placement: { position: [0, 0, 1], quaternion: [0, 0, 0, 1], scale: 1 } }] }), all), /moves names "lid"/);
});

test("a placed file of several parts names each body <placement>/<its name>, never its placement's name twice (ROUTER-04)", () => {
  const CAR: ThreeDDocument = {
    ...newDocument("Car"),
    features: {
      a1: { id: "a1", name: "A1", type: "box", center: [0, 0, 0], size: [10, 10, 10], operation: "new" },
      a2: { id: "a2", name: "A2", type: "box", center: [20, 0, 0], size: [10, 10, 10], operation: "new" },
    },
    bodyMeta: { a1: { engineering: { partNumber: "MF-T-A1", process: "purchased" } }, a2: { engineering: { partNumber: "MF-T-A2", process: "purchased" } } },
  };
  const { doc } = linkedDocument(assembly("Train", [place("car", "Car.3d.tsx")]), { "3d:name:Car.3d.tsx": CAR });
  const raw = ["car/a1", "car/a2"].map((id) => ({ id: `body_${id}`, featureIds: [id], volume: 1000, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }));
  const bodies = checkBodies(doc, raw);
  // `<placement name>/<the name its file gives it>` (docs/engineering.md § its bodies); this placement has no name, so its id.
  assert.deepEqual(bodies.map((b) => [b.name, b.partNumber]), [["car/A1", "MF-T-A1"], ["car/A2", "MF-T-A2"]]);
  const clash: CheckGeometry = {
    ...geometry(doc), bodies,
    interference: { bodies: [], engagements: [], close: [], unmeasured: [], clearance: null, pairs: 1,
      clashes: [{ a: { id: "body_car/a1", name: "car/a1" }, b: { id: "body_car/a2", name: "car/a2" }, volume: 5, outsideThreads: 5, bounds: { min: [0, 0, 0], max: [1, 1, 1] } }] },
  };
  const report = runDesignChecks(doc, clash, undefined, {}, { "3d:name:Car.3d.tsx": CAR });
  assert.deepEqual(report.findings.filter((f) => f.rule === "clash").map((f) => f.message), ["car/a1 and car/a2 share 5 mm³ of space"]);
});

test("a placed file's fit covers its own bodies' clash where the file is placed (CORE-61)", () => {
  // A part of two bodies pressed together (Ø10 H7/s6): alone, its fit covers the clash; placed, it must still.
  const PRESS: ThreeDDocument = {
    ...part("Press", "a", { partNumber: "MF-T-PRESS", material: "6061-T6", process: "cnc-milling" }),
    features: {
      a: { id: "a", name: "A", type: "box", center: [0, 0, 0], size: [30, 30, 10], operation: "new" },
      b: { id: "b", name: "B", type: "box", center: [0, 0, 4], size: [30, 30, 10], operation: "new" },
    },
    parameters: {
      hole: { name: "hole", value: 10, tolerance: { class: "H7" } },
      pin: { name: "pin", value: 10, tolerance: { class: "s6" } },
    },
    checks: [{ id: "press", kind: "fit", hole: "hole", shaft: "pin", intent: "interference", pair: ["a", "b"] }],
  };
  const { doc } = linkedDocument(assembly("Holder", [place("pa", "Press.3d.tsx")]), { "3d:name:Press.3d.tsx": PRESS });
  const bodies = (): CheckGeometry["bodies"] => ["pa/a", "pa/b"].map((id) => ({
    id, featureIds: [id], volume: 9000, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] },
  })).map((raw) => checkBodies(doc, [raw as never])[0]!);
  const clash = (volume: number): CheckGeometry => ({
    ...geometry(doc), bodies: bodies(),
    interference: { bodies: [], engagements: [], close: [], unmeasured: [], clearance: null, pairs: 1,
      clashes: [{ a: { id: "pa/a", name: "pa/A" }, b: { id: "pa/b", name: "pa/B" }, volume, outsideThreads: volume, bounds: { min: [0, 0, 0], max: [1, 1, 1] } }] },
  });
  const pressed = runDesignChecks(doc, clash(0.5), undefined, {}, { "3d:name:Press.3d.tsx": PRESS });
  const covered = pressed.findings.filter((f) => f.kind === "interference" && f.rule === "clash");
  assert.deepEqual(covered.map((f) => [f.suppressedBy, f.coveredSeverity]), [["pa/press", "error"]], "the placed fit covers what its file's fit covers");
  assert.equal(pressed.errors, 0, "what makes the file pass alone passes where it is placed");
  // A body placed wrongly shares more than the fit's largest interference: the clash stands, naming the fit.
  const wrong = runDesignChecks(doc, clash(20), undefined, {}, { "3d:name:Press.3d.tsx": PRESS });
  const standing = wrong.findings.filter((f) => f.kind === "interference" && f.rule === "clash");
  assert.deepEqual(standing.map((f) => [f.severity, f.suppressedBy, (f.data as { fit?: { check: string } }).fit?.check]), [["error", undefined, "pa/press"]]);
});

test("a placed file's accept covers its own check's kind in every check here, and one that covers nothing warns, never refuses (CORE-62, ROUTER-05, IC1-21, PCBC-23)", () => {
  // A pallet of two parts: alone, its `ballPress` accept covers their clash in its `clash` check.
  const PALLET: ThreeDDocument = {
    ...assembly("Pallet", []),
    features: {
      a: { id: "a", name: "A", type: "box", center: [0, 0, 0], size: [30, 30, 10], operation: "new" },
      b: { id: "b", name: "B", type: "box", center: [0, 0, 4], size: [30, 30, 10], operation: "new" },
    },
    bodyMeta: { a: { name: "A", engineering: { partNumber: "MF-T-PA", process: "purchased" } }, b: { name: "B", engineering: { partNumber: "MF-T-PB", process: "purchased" } } },
    checks: [{ id: "clash", kind: "interference" }],
    accepted: [
      { id: "ballPress", check: "clash", body: "a", other: "b", maxVolume: 0.1, reason: "the ball is pressed into its seat" },
      // A region accept of this file's check, sized against its own bodies: where it is placed it covers nothing.
      { id: "skirt", check: "clash", body: "a", region: { min: [-50, -50, -50], max: [50, 50, 50] }, reason: "the skirt meets the plate" },
    ],
  };
  // The placer names its checks differently, as only it can: a lift sweep beside the clash it lifts.
  const HOLDER = assembly("Holder", [place("pallet", "Pallet.3d.tsx"), place("plate", "Plate.3d.tsx", [0, 0, 40])], { checks: [{ id: "liftSweep", kind: "interference", bodies: ["pallet"] }] });
  const docs: PlacedDocuments = { "3d:name:Pallet.3d.tsx": PALLET, "3d:name:Plate.3d.tsx": PLATE };
  const { doc } = linkedDocument(HOLDER, docs);
  const bodies = ["pallet/a", "pallet/b", "plate"].map((id) => checkBodies(doc, [{ id, featureIds: [id], volume: 9000, area: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as never])[0]!);
  const clash = (volume: number): CheckGeometry => ({
    ...geometry(doc), bodies,
    interference: { bodies: [], engagements: [], close: [], unmeasured: [], clearance: null, pairs: 1,
      clashes: [{ a: { id: "pallet/a", name: "pallet/A" }, b: { id: "pallet/b", name: "pallet/B" }, volume, outsideThreads: volume, bounds: { min: [0, 0, 0], max: [1, 1, 1] } }] },
  });
  const pressed = runDesignChecks(doc, clash(0.05), undefined, {}, docs);
  // The pallet's own `clash` runs here too (`pallet/clash`): its accept covers it there as it does alone.
  assert.deepEqual(pressed.findings.filter((f) => f.rule === "clash").map((f) => [f.check, f.suppressedBy]), [["liftSweep", "pallet/ballPress"], ["pallet/clash", "pallet/ballPress"]], "the placed accept covers the clash in the placer's check, by its kind");
  assert.deepEqual([pressed.errors, pressed.accepts.find((a) => a.id === "pallet/ballPress")!.status], [0, "used"]);
  // A clash larger than the accept's bound is not covered: the accept warns (never refuses), and the clash stands.
  const loose = runDesignChecks(doc, clash(5), undefined, {}, docs);
  assert.deepEqual(loose.findings.filter((f) => f.rule === "clash").map((f) => [f.check, f.severity, f.suppressedBy]), [["liftSweep", "error", undefined], ["pallet/clash", "error", undefined]]);
  assert.deepEqual(loose.findings.filter((f) => f.rule === "accept-unused").map((f) => [f.severity, f.check]), [["warning", "liftSweep"], ["warning", "liftSweep"]], "a placed accept that covers nothing here warns");
  // Its region is sized in its own file, against its own bodies: here it only covers nothing.
  const skirt = loose.accepts.find((a) => a.id === "pallet/skirt")!;
  assert.equal(skirt.status, "unused", JSON.stringify(skirt));
  assert.deepEqual(loose.findings.filter((f) => f.rule === "accept-refused"), [], "a placed file is not re-judged where it is placed");
  // A check narrowed by `bodies`/`against` never compared the pair: the accept is not stale for it (PCBC-23).
  const narrowed = runDesignChecks({ ...doc, checks: [{ id: "liftSweep", kind: "interference", bodies: ["pallet/a"], against: ["plate"] }] }, clash(5), undefined, {}, docs);
  assert.deepEqual(narrowed.findings.filter((f) => f.rule === "accept-unused" && f.message.includes("ballPress")), [], "a pair the check left out is not a stale accept");
});

test("checkDeviceRefs reads the devices of the parts a document places (ROUTER-10)", () => {
  const SLA = part("Shade", "shade", { partNumber: "MF-T-SHADE", process: "sla-printing", make: { device: "cloud://home/user-commandagi/global/devices/elegoo-saturn-4-ultra/definition.tsx" } });
  const machine = assembly("Machine", [place("shade", "Shade.3d.tsx")], { checks: [{ id: "process", kind: "process" }] });
  assert.deepEqual(checkDeviceRefs(machine), [], "the machine makes nothing on a device itself");
  assert.deepEqual(checkDeviceRefs(machine, { "3d:name:Shade.3d.tsx": SLA }), ["cloud://home/user-commandagi/global/devices/elegoo-saturn-4-ultra/definition.tsx"]);
});

test("a manufacturability place's extent is its box, not its point: a region accept round it is used (ROUTER-06)", () => {
  // A check of a DFM place: an extent (`data.box`) in the body's own frame, and a point in the model.
  registerDesignCheck("cup-extent", {
    needs: () => ({}),
    limits: [],
    run: (ctx) => [ctx.finding({ rule: "print.cup", severity: "error", body: ctx.bodies[0]!.id, world: [0.5, 0.5, 0.5], message: "a cup seals against the vat", data: { status: "fail", box: [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]] } })],
  });
  const CUP: ThreeDDocument = {
    ...part("Cup", "c", { partNumber: "MF-T-CUP", process: "sla-printing" }),
    checks: [{ id: "cups", kind: "cup-extent" }],
    accepted: [{ id: "skirt", check: "cups", body: "c", region: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, reason: "the skirt's cup is vented at the slicer" }],
  };
  const cup = { ...geometry(CUP), bodies: checkBodies(CUP, [{ id: "c", featureIds: ["c"], volume: 1, area: 1, bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }]) };
  const report = runDesignChecks(CUP, cup);
  assert.deepEqual([report.findings.filter((f) => f.rule === "print.cup").map((f) => !!f.suppressedBy), report.accepts![0]!.status], [[true], "used"], "a box round the cup is its extent, not its point");
});

test("an accept or a permit that names no check of the document is an error naming the check (CORE-63)", () => {
  const named = { ...BAY, accepted: [{ id: "ballPress", check: "interference", body: "Plate 3", rule: "no-supplier", reason: "a kind, not the id" }], permitted: [{ id: "gland2", check: "holes", body: "p3", reason: "no check of that id" }] };
  const { doc } = linkedDocument(named, placed);
  const report = runDesignChecks(doc, geometry(doc), undefined, {}, placed);
  assert.deepEqual(report.findings.filter((f) => f.rule.endsWith("-unknown-check")).map((f) => [f.rule, f.severity, f.message]), [
    ["accept-unknown-check", "error", '<accept id="ballPress">: check "interference" is not a check of this document (its checks: sourcing, cost, process); it accepts nothing'],
    ["permitted-unknown-check", "error", '<permitted id="gland2">: check "holes" is not a check of this document (its checks: sourcing, cost, process); it permits nothing'],
  ]);
  assert.equal(report.accepts!.find((a) => a.id === "ballPress")!.status, "refused");
  // A placed file's permit names its own file's checks: the placing document does not judge it (the dock's `holes`).
  assert.equal(report.findings.filter((f) => f.message.includes("a/gland")).length, 0);
  // A permit of a body that is not there is an error too.
  const typo = { ...BAY, permitted: [{ id: "plate3", check: "sourcing", body: "Plate3", reason: "a typo" }] };
  const linked = linkedDocument(typo, placed).doc;
  assert.deepEqual(runDesignChecks(linked, geometry(linked), undefined, {}, placed).findings.filter((f) => f.rule === "permitted-unknown-body").map((f) => f.message), [
    '<permitted id="plate3">: no body is called "Plate3" (by the id the document gives it, its name or its part number); it permits nothing',
  ]);
});

test("a placed file's own checks run where it is placed, on its bodies only, and name the placement (a planted clash fails only its own check)", () => {
  // A pallet whose two parts clash: alone, its own `clash` check fails. It also declares a fit, which reads only what
  // its file states and is not run again where it is placed.
  const PALLET: ThreeDDocument = {
    ...assembly("Pallet", []),
    features: {
      a: { id: "a", name: "A", type: "box", center: [0, 0, 0], size: [30, 30, 10], operation: "new" },
      b: { id: "b", name: "B", type: "box", center: [0, 0, 4], size: [30, 30, 10], operation: "new" },
    },
    bodyMeta: { a: { name: "A", engineering: { partNumber: "MF-T-PA", process: "purchased" } }, b: { name: "B", engineering: { partNumber: "MF-T-PB", process: "purchased" } } },
    parameters: { bore: { name: "bore", value: 10, tolerance: { class: "H7" } }, pin: { name: "pin", value: 10, tolerance: { class: "g6" } } },
    checks: [{ id: "clash", kind: "interference" }, { id: "gap", kind: "clearance", min: 1, bodies: ["b"] }, { id: "slide", kind: "fit", hole: "bore", shaft: "pin", intent: "clearance" }],
  };
  // The holder's own check reads only its plate: the pallet's planted clash is not its business.
  const HOLDER = assembly("Holder", [place("pallet", "Pallet.3d.tsx", [0, 0, 100]), place("plate", "Plate.3d.tsx", [0, 0, 40])], { checks: [{ id: "plateClear", kind: "interference", bodies: ["plate"] }] });
  const docs: PlacedDocuments = { "3d:name:Pallet.3d.tsx": PALLET, "3d:name:Plate.3d.tsx": PLATE };
  const { doc } = linkedDocument(HOLDER, docs);
  assert.deepEqual(doc.checks!.map((c) => [c.id, c.bodies]), [["plateClear", ["plate"]], ["pallet/clash", undefined], ["pallet/gap", ["pallet/b"]], ["pallet/slide", undefined]], "its checks come with it, their bodies moved");
  assert.deepEqual(planChecks(doc).checks.map((c) => c.id), ["plateClear", "pallet/clash", "pallet/gap"], "a check that measures nothing says there what it says alone");
  const box = (id: string, z: number) => checkBodies(doc, [{ id, featureIds: id.includes("/") ? [id.split("/")[0], id] : [id], volume: 9000, area: 1, bounds: { min: [0, 0, z], max: [30, 30, z + 10] } } as never])[0]!;
  const geometry2: CheckGeometry = {
    ...geometry(doc), bodies: [box("pallet/a", 95), box("pallet/b", 99), box("plate", 37)],
    interference: { bodies: [], engagements: [], unmeasured: [], clearance: 1, pairs: 3,
      clashes: [
        // The planted clash, inside the pallet.
        { a: { id: "pallet/a", name: "Pallet/A" }, b: { id: "pallet/b", name: "Pallet/B" }, volume: 2, outsideThreads: 2, bounds: { min: [0, 0, 99], max: [1, 1, 100] } },
        // A clash between the pallet and the holder's plate: the holder's, not the pallet's.
        { a: { id: "plate", name: "Plate" }, b: { id: "pallet/a", name: "Pallet/A" }, volume: 3, outsideThreads: 3, bounds: { min: [0, 0, 46], max: [1, 1, 47] } },
      ],
      // The plate is near the pallet's B, which the pallet's gap check does not compare: not its body.
      close: [{ a: { id: "pallet/b", name: "Pallet/B" }, b: { id: "plate", name: "Plate" }, distance: 0.5, points: { a: [0, 0, 99], b: [0, 0, 98.5] } }] },
  };
  const report = runDesignChecks(doc, geometry2, undefined, {}, docs);
  assert.deepEqual(report.findings.map((f) => [f.check, f.rule, f.body?.id, f.other?.id]), [
    ["plateClear", "clash", "plate", "pallet/a"],
    ["pallet/clash", "clash", "pallet/a", "pallet/b"],
  ]);
  assert.deepEqual(report.checks.map((c) => [c.id, c.status]), [["plateClear", "failed"], ["pallet/clash", "failed"], ["pallet/gap", "passed"]]);
  // The finding is where the pallet puts it, and in its body's own frame (the pallet's frame) as alone.
  const planted = report.findings.find((f) => f.check === "pallet/clash")!;
  assert.deepEqual([planted.world, planted.local], [[0.5, 0.5, 99.5], [0.5, 0.5, -0.5]]);
  // `--only` names a placed file's check by its id here.
  assert.deepEqual(chosenPlan(doc, ["pallet/clash"]).plan.checks.map((c) => c.id), ["pallet/clash"], "and runs no default check");
  // A holder that declares no check runs the default set and the pallet's own.
  assert.deepEqual(planChecks(linkedDocument({ ...HOLDER, checks: [] }, docs).doc).checks.map((c) => c.id), ["interference", "pallet/clash", "pallet/gap"]);
});

test("a check's device ref is looked for along the document's search path: two folders up, the user level, cloud://home/user-commandagi/global", async () => {
  // A drive: the document in shop/cells/, the printer's definition two folders up, at the drive's root.
  const drive = new Map([["devices/printer/definition.tsx", "the printer"], ["shop/devices/mill/definition.tsx", "the mill"]]);
  const reads: string[] = [];
  const reader = (folder: string, levels: Record<string, string> = {}) => async (at: string) => {
    reads.push(at);
    if (at in levels) return levels[at]!;
    if (/^[a-z]+:\/\/|^~/.test(at)) return null;
    const p = joinedPath(folder, at);
    if (p.startsWith("..")) throw new Error(`${at} leaves the drive`);
    return drive.get(p) ?? null;
  };
  assert.deepEqual(await readAlongSearchPath("devices/printer/definition.tsx", reader("shop/cells")), { at: "../../devices/printer/definition.tsx", value: "the printer" });
  assert.deepEqual(await readAlongSearchPath("./devices/mill/definition.tsx", reader("shop/cells")), { at: "../devices/mill/definition.tsx", value: "the mill" });
  // A ref that names its place is read there, and from the folders above that.
  assert.deepEqual(await readAlongSearchPath("../../devices/printer/definition.tsx", reader("shop/cells")), { at: "../../devices/printer/definition.tsx", value: "the printer" });
  // Past the drive's root the climb stops; then the user level, then what ships.
  reads.length = 0;
  const shipped = { "cloud://home/user-commandagi/global/devices/laser/definition.tsx": "the shipped laser" };
  assert.deepEqual(await readAlongSearchPath("devices/laser/definition.tsx", reader("shop/cells", shipped)), { at: "cloud://home/user-commandagi/global/devices/laser/definition.tsx", value: "the shipped laser" });
  assert.deepEqual(reads, ["devices/laser/definition.tsx", "../devices/laser/definition.tsx", "../../devices/laser/definition.tsx", "../../../devices/laser/definition.tsx", "~/.commandagi/devices/laser/definition.tsx", "cloud://home/user-commandagi/global/devices/laser/definition.tsx"]);
  const user = { "~/.commandagi/devices/laser/definition.tsx": "my laser", ...shipped };
  assert.equal((await readAlongSearchPath("devices/laser/definition.tsx", reader("shop/cells", user)))?.value, "my laser", "the user level comes before what ships");
  assert.equal(await readAlongSearchPath("devices/none/definition.tsx", reader("shop/cells")), null);
  // A placed file's check names a device from its own folder: here, that folder's path is before it.
  const ARM: ThreeDDocument = { ...part("Arm", "arm", { partNumber: "MF-T-ARM", process: "fdm-printing" }), checks: [{ id: "print", kind: "printability", options: { device: "devices/printer/definition.tsx" } }] };
  const cell = assembly("Cell", [place("arm", "arm/Arm.3d.tsx")]);
  assert.deepEqual(checkDeviceRefs(cell, { "3d:name:arm/Arm.3d.tsx": ARM }), ["arm/devices/printer/definition.tsx"]);
  assert.deepEqual(await readAlongSearchPath("arm/devices/printer/definition.tsx", reader("shop/cells")), { at: "../../devices/printer/definition.tsx", value: "the printer" }, "its file's folder, then each folder above it");
});

test("a turned body of a placed file is turned once: the placing document carries the placement, not the body's transform again", () => {
  // The file turns its body 90° about Z at the origin; its own rebuild applies that. The bay places the file at x = 100.
  const turn: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const FRAME: ThreeDDocument = {
    ...newDocument("Frame"),
    features: {
      a1: { id: "a1", name: "", type: "box", center: [20, 0, 3], size: [60, 20, 6], operation: "new" },
      a2: { id: "a2", name: "Rail", type: "box", center: [0, 0, 9], size: [60, 10, 6], operation: "new" },
    },
    bodyMeta: { a1: { transform: { position: [0, 0, 0], quaternion: turn, scale: 1, pivot: [0, 0, 0] } } },
  };
  const { doc } = linkedDocument(assembly("Bay", [place("car", "Frame.3d.tsx", [100, 0, 0], undefined, "Car")]), { "3d:name:Frame.3d.tsx": FRAME });
  assert.equal(doc.bodyMeta?.["car/a1"]?.transform, undefined);
  // World pose of the body's centre: the file's turn, then the placement. (20, 0, 3) -> (0, 20, 3) -> (100, 20, 3).
  const turned = placementRotate(FRAME.bodyMeta!.a1!.transform!.quaternion, [20, 0, 3]);
  assert.deepEqual([turned[0] + 100, turned[1], turned[2]].map((v) => Math.round(v * 1e9) / 1e9), [100, 20, 3]);
});

// A request whose placed files form a cycle is refused by its chain: a depth limit used to end it silently, nine
// levels down, with the parts below unlinked.
test("a cycle of placed documents in a request is refused, naming the chain", () => {
  const cyclic: PlacedDocuments = {
    "3d:name:A.3d.tsx": assembly("A", [place("b", "B.3d.tsx")]),
    "3d:name:B.3d.tsx": assembly("B", [place("a", "A.3d.tsx")]),
  };
  assert.throws(() => linkedDocument(assembly("Top", [place("x", "A.3d.tsx")]), cyclic), /the placed files form a cycle: 3d:name:A\.3d\.tsx → 3d:name:B\.3d\.tsx → 3d:name:A\.3d\.tsx/);
});
