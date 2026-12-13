// THE BOARD'S STEP ASSEMBLY, READ BACK — a board declared in code (`board-step.test-util.ts`) is written as STEP and
// read by OpenCascade: no line the reader fails on, one solid per body, the board's holes in its volume and its faces,
// each part where the board puts it. The defect this holds: the export was one slab with no holes and no parts, and
// no data line ended with `;` (145 syntax failures for a four-corner board in OpenCascade's reader).
//
// The reader is OCCT 8 (occt-wasm), the 3D design service's own dependency (`occ-readback.test-util.ts`). Where it is
// not installed, the read-back tests are skipped by name; the text's own checks always run, and the syntax defect is
// held by the text's check here too ("every data line is one whole entity"; docs/verification.md, 2026-10-13: 145
// failures before, 0 now).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/export/board-step.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { pointInPoly } from "../core/geometry";
import { DocumentBoard, projectBoard } from "../model/board-view";
import { boardStep, packageWorldBox } from "./board-step";
import { BOARD, carrier, modelFile } from "./board-step.test-util";
import { occtFolder, readStepInOpenCascade, type StepSolid } from "./occ-readback.test-util";

const noReader = !occtFolder() && "occt-wasm is not installed (commandagi threed install, or COMMANDAGI_OCCT)";
const THICKNESS = 1.6;
/** The board's area from its file: 60 x 40, less the corner the 5 mm arc rounds, the 6 mm cutout and the holes. */
const HOLES = 3 * Math.PI * 0.5 ** 2 + 2 * (Math.PI * 0.5 ** 2 + 1 * 1.2) + Math.PI * 0.2 ** 2; // R5 x 2 and R8 x 1; R4's two slots; V1
const AREA = 60 * 40 - (25 - (25 * Math.PI) / 4) - Math.PI * 3 ** 2 - HOLES;

const made = () => boardStep(projectBoard(carrier()), { name: "Carrier", model: modelFile });
const near = (a: readonly number[], b: readonly number[], eps = 1e-4) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);
const solidAt = (solids: StepSolid[], min: number[], max: number[]) => solids.find((s) => near(s.min, min) && near(s.max, max));

/** The data lines of a STEP text, and the ids each one names. */
function dataLines(text: string): string[] {
  const lines = text.split("\n");
  return lines.slice(lines.indexOf("DATA;") + 1, lines.indexOf("ENDSEC;", lines.indexOf("DATA;")));
}

test("the text: every data line is one whole entity, every id it names is in the file, and each body is a named product", () => {
  const { text } = made();
  assert.ok(text.startsWith("ISO-10303-21;\nHEADER;\n") && text.endsWith("ENDSEC;\nEND-ISO-10303-21;\n"));
  // The part model's own lines wrap; an entity ends at its `;`.
  const entities = dataLines(text).join("\n").split(/;\n/).map((e) => e.replace(/;$/, ""));
  const ids = new Set<string>();
  for (const e of entities) {
    const m = /^#(\d+)\s*=\s*\S/.exec(e);
    assert.ok(m, `not an entity: ${e.slice(0, 60)}`);
    assert.ok(!ids.has(m[1]!), `#${m[1]} is defined twice`);
    ids.add(m[1]!);
  }
  for (const e of entities) for (const ref of e.replace(/'(?:[^']|'')*'/g, "").match(/#\d+/g)!.slice(1)) assert.ok(ids.has(ref.slice(1)), `${ref} is named and not defined`);
  assert.ok(dataLines(text).at(-1)!.endsWith(";"), "the last entity ends too");

  const products = [...text.matchAll(/=PRODUCT\('((?:[^']|'')*)'/g)].map((m) => m[1]);
  const ours = ["Board", "R1 (bounding body)", "R4 (bounding body)", "R5 (bounding body)", "R6 (bounding body)", "R7 (bounding body)", "R8 (bounding body)"];
  // A placed model keeps its own product (the chip's file names it after its writer).
  assert.deepEqual(products, ["Carrier", ...ours, "Open CASCADE STEP translator 8.0 1", "Open CASCADE STEP translator 8.0 1"]);
  const occurrences = [...text.matchAll(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\('\d+','((?:[^']|'')*)'/g)].map((m) => m[1]);
  assert.deepEqual(occurrences, [...ours, "R2", "R3"], "each body is used once under the assembly, a model under its part's reference");
});

test("the report says which body is the part's model and which is a bounding body, why, and what the file leaves out", () => {
  const { report } = made();
  assert.equal(report.outline, "edge cuts");
  assert.equal(report.holes, 7, "the cutout, R5's two holes, R8's one, R4's two slots and the via that goes through");
  const by = Object.fromEntries(report.bodies.map((b) => [b.ref, b]));
  assert.deepEqual([by.R2, by.R3], [
    { ref: "R2", name: "R2", shape: "model", file: "Chips.3dshapes/Chip_0805.step" },
    { ref: "R3", name: "R3", shape: "model", file: "Chips.3dshapes/Chip_0805.step" },
  ]);
  for (const ref of ["R1", "R4", "R5", "R6", "R7", "R8"]) assert.deepEqual([by[ref]!.name, by[ref]!.shape], [`${ref} (bounding body)`, "bounding body"]);
  assert.equal(by.R1!.reason, "its footprint names no 3D model");
  // A model under KiCad's library variable is looked for beside the board, then at the shipped library's address.
  assert.match(by.R6!.reason!, /was not found \(Chips\.3dshapes\/Nowhere\.step, Chips\.3dshapes\/Nowhere\.stp, cloud:\/\/home\/user-commandagi\/assets\/kicad\/3dmodels\/Chips\.3dshapes\/Nowhere\.step\)/);
  assert.match(by.R7!.reason!, /is scaled/);
  assert.deepEqual(report.omitted, [
    { what: "the via at 44, 34", reason: "it does not go through the board (a blind or buried via is not cut)" },
    { what: "the hole of R8 pad 2", reason: "it is not wholly inside the board's outline" },
  ]);
  // With no reader of model files every part is a bounding body, and says the model was not read.
  const plain = boardStep(projectBoard(carrier()));
  assert.ok(plain.report.bodies.every((b) => b.shape === "bounding body"));
  assert.match(plain.report.bodies.find((b) => b.ref === "R2")!.reason!, /Chip_0805\.wrl was not read here/);
});

test("a hole that overlaps another is left out and named, never merged into one slot", () => {
  // V1's 0.4 mm drill is at (40, 34); this via's is 0.3 mm away, so the two holes would cut one another: KiCad's
  // drills are separate holes and the file does not draw a slot they do not make.
  const two = boardStep(projectBoard(carrier(BOARD.replace("  </board>", '    <via name="V3" pcbX={40.3} pcbY={34} drill={0.4} diameter={0.8} />\n  </board>'))));
  assert.equal(two.report.holes, 7, "the second hole is not cut");
  assert.deepEqual(two.report.omitted, [
    { what: "the via at 44, 34", reason: "it does not go through the board (a blind or buried via is not cut)" },
    { what: "the hole of R8 pad 2", reason: "it is not wholly inside the board's outline" },
    { what: "the via at 40.3, 34", reason: "it overlaps the via at 40, 34" },
  ]);
  // A hole that clears its neighbour by more than the two radii is cut: the rule is the holes' own sizes.
  const clear = boardStep(projectBoard(carrier(BOARD.replace("  </board>", '    <via name="V3" pcbX={40.41} pcbY={34} drill={0.4} diameter={0.8} />\n  </board>'))));
  assert.equal(clear.report.holes, 8);
  assert.ok(!clear.report.omitted.some((o) => o.what === "the via at 40.41, 34"));
});

test("a model file that is not a STEP assembly of one product is refused by name, and the part is a bounding body", () => {
  const notStep = boardStep(projectBoard(carrier()), { model: (path) => (modelFile(path) === null ? null : "solid chip\nendsolid chip\n") });
  assert.match(notStep.report.bodies.find((b) => b.ref === "R2")!.reason!, /Chip_0805\.step cannot be placed: it is not a STEP file/);
  assert.ok(!notStep.text.includes("endsolid"));
  const twice = (text: string) => text.replace("ENDSEC;\nEND-ISO", "#900001=PRODUCT_DEFINITION('design','',#6,#9);\n#900002=PRODUCT_DEFINITION_SHAPE('','',#900001);\n#900003=SHAPE_DEFINITION_REPRESENTATION(#900002,#10);\nENDSEC;\nEND-ISO");
  const two = boardStep(projectBoard(carrier()), { model: (path) => (modelFile(path) === null ? null : twice(modelFile(path)!)) });
  assert.match(two.report.bodies.find((b) => b.ref === "R3")!.reason!, /cannot be placed: it holds 2 products at its top, not one/);
});

test("a board whose Edge.Cuts close no loop is the rectangle around its elements, and the report says so", () => {
  const open = BOARD.replace(/ {4}<graphic kind="line" layer="Edge\.Cuts" points=\{\[\[0, 40\], \[0, 0\]\]\}[^\n]*\n/, "");
  const { report } = boardStep(projectBoard(carrier(open)));
  assert.equal(report.outline, "edge cuts", "the round cutout is still a closed loop, so it is the outline");
  assert.deepEqual(report.omitted[0], { what: "4 Edge.Cuts drawings", reason: "they close no loop" });
  const none = boardStep(projectBoard(carrier(BOARD.replace(/ {4}<graphic [^\n]*\n/g, ""))));
  assert.equal(none.report.outline, "bounding rectangle");
});

test("a bounding body is over its part's pads, whatever the part's turn and side", () => {
  // R4 is turned 30°: a box turned the other way leaves its pads' centres outside.
  for (const side of ["", ' layer="bottom"']) {
    const board = projectBoard(carrier(BOARD.replace("pcbRotation={30}", `pcbRotation={30}${side}`)));
    for (const fp of board.footprints()) {
      const box = packageWorldBox(fp, THICKNESS, 0)!;
      const corners = box.corners.map(([x, y]) => ({ x, y }));
      for (const pad of fp.pads) assert.ok(pointInPoly({ x: pad.at.x, y: -pad.at.y }, corners), `${fp.ref} pad ${pad.number} is under its body`);
    }
  }
});

test("read back in OpenCascade: no failure, a solid per body, the holes in the board's volume and faces", { skip: noReader }, async () => {
  const { text } = made();
  const back = await readStepInOpenCascade(text);
  assert.equal(back.read, true);
  assert.deepEqual(back.failures, [], "the reader reports no failure");
  assert.equal(back.roots, 1, "one root: the assembly");
  assert.equal(back.solids.length, 9, "the board, six bounding bodies and two models");

  const board = solidAt(back.solids, [0, -40, 0], [60, 0, THICKNESS]);
  assert.ok(board, "the board spans its outline and its thickness");
  assert.ok(Math.abs(board.volume - AREA * THICKNESS) < 1e-3, `the board's volume is its area less its holes, times its thickness (${board.volume} against ${AREA * THICKNESS})`);
  // Cylinders: the arc corner, the cutout's two halves, four round holes of two halves each, two slots of two ends each.
  assert.deepEqual([board.planes, board.cylinders], [2 + 4 + 2 * 2, 1 + 2 + 4 * 2 + 2 * 2]);

  // The models: where KiCad's own STEP export puts them (kicad-cli 10.0.6 on this board's .kicad_pcb, 2026-10-13; its
  // Z differs by the copper it leaves out of the board). R2 turned 90° on top; R3 on the bottom with its own offset
  // (0.5, 0.25, 0.1) and quarter turn.
  assert.ok(solidAt(back.solids, [19.375, -11, 1.6], [20.625, -8.6, 2.1]), "R2's model");
  assert.ok(solidAt(back.solids, [29.875, -11.25, -0.6], [31.125, -8.85, -0.1]), "R3's model, under the board");
  for (const s of back.solids.filter((x) => x !== board)) assert.equal(s.planes, 6, "a bounding body and the chip's model are boxes");
  // R1's bounding body sits on the top face, over its pads at (10, 10).
  const r1 = back.solids.find((s) => s.min[2] === THICKNESS && s.min[0] < 10 && s.max[0] > 10 && s.min[1] < -10 && s.max[1] > -10);
  assert.ok(r1 && r1.max[2] > THICKNESS);
});

test("read back in OpenCascade: the board the editor's own gestures route keeps reading, with a via cut through it", { skip: noReader }, async () => {
  const doc = new DocumentBoard(carrier());
  doc.addVia({ x: 50, y: 34 }, 1, 0.6, ["F.Cu", "B.Cu"], 0);
  const { text, report } = boardStep(doc);
  assert.equal(report.holes, 8);
  const back = await readStepInOpenCascade(text);
  assert.deepEqual(back.failures, []);
  const board = solidAt(back.solids, [0, -40, 0], [60, 0, THICKNESS])!;
  assert.ok(Math.abs(board.volume - (AREA - Math.PI * 0.3 ** 2) * THICKNESS) < 1e-3);
});
