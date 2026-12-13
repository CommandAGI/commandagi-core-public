// A RASTER ENGRAVE DECLARED IN A NEST'S CODE, TO THE G-CODE THAT BURNS IT — the shipped `Brackets.nest.tsx` with an
// `<engrave>` of the shipped `Harbour.png` (working/home+user-commandagi+examples/2d/code), run as the sandbox runs it, read by the nest
// document's reader, nested, and emitted with the image the file names. What must hold whatever the numbers:
//   - no part is placed over the engraving (a part cut out of it ruins both);
//   - the engrave is burned before any part is scored or freed, at focus height, every burn inside its rectangle;
//   - a dithered engrave burns at one power, in dots; a power ramp does not;
//   - an engrave whose image was not read is refused, never left out, and a hazardous stock refuses it too;
//   - the nesting mode's edits are written back as the smallest change: a new <engrave>, one literal.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/nest/engrave.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { planEngrave, runNest, type NestDoc, type NestDocEngrave } from "@commandagi/fab/nest/doc";
import { placedOnSheet, sheetGcode } from "@commandagi/fab/nest/emit";
import { grayOfImageFile } from "@commandagi/fab/nest/image";
import { declaredNest, nestGraph, nestMeaning, writeBackNest } from "./code-source.js";

const CODE = new URL("../../../../../working/home+user-commandagi+examples/2d/code/", import.meta.url);
const BRACKETS = readFileSync(new URL("Brackets.nest.tsx", CODE), "utf8");
const HARBOUR = grayOfImageFile(new Uint8Array(readFileSync(new URL("Harbour.png", CODE))), "Harbour.png");
const ENGRAVE = '    <engrave id="harbour" src="Harbour.png" xMm={10} yMm={10} widthMm={80} heightMm={45} dpi={254} dither="ordered" />\n';
const WITH_ENGRAVE = BRACKETS.replace("  </nest>", `${ENGRAVE}  </nest>`);

const declared = (text: string) => declaredNest(runCodeSource({ path: "Brackets.nest.tsx", source: text, inputs: {} }).graph);
const images = new Map([["Harbour.png", HARBOUR]]);

/** Every `G1` while the beam is armed, between the engrave's header and the end of its section. */
function engraveBurns(gcode: string): { x: number; y: number; s: number }[] {
  const lines = gcode.split("\n");
  const start = lines.findIndex((l) => l.startsWith("; -- engrave harbour"));
  const end = lines.findIndex((l, i) => i > start && l.startsWith("; ── "));
  assert.ok(start >= 0 && end > start, "the engrave has its section, before the cuts");
  const out: { x: number; y: number; s: number }[] = [];
  let y = NaN;
  let armed = false;
  for (const l of lines.slice(start, end)) {
    const my = / Y(-?[\d.]+)/.exec(l);
    if (my) y = Number(my[1]);
    if (l.startsWith("M3")) armed = true;
    if (l === "M5") armed = false;
    const g1 = /^G1 X(-?[\d.]+)(?: Y(-?[\d.]+))? S(\d+(?:\.\d+)?)/.exec(l);
    if (g1 && armed) out.push({ x: Number(g1[1]), y, s: Number(g1[3]) });
  }
  return out;
}

test("an <engrave> in a nest's code is burned first, inside its rectangle, and no part is placed over it", () => {
  const { doc } = declared(WITH_ENGRAVE);
  const e = doc.engraves![0]!;
  assert.deepEqual(e, { id: "harbour", src: "Harbour.png", xMm: 10, yMm: 10, widthMm: 80, heightMm: 45, dpi: 254, dither: "ordered" });

  const result = runNest(doc);
  assert.equal(result.placements.length, 10, "every part is still placed");
  const kerfGap = 0.5;
  for (const part of placedOnSheet(doc, result, 0)) {
    for (const [x, y] of part.outline) {
      const inside = x > e.xMm - kerfGap && x < e.xMm + e.widthMm + kerfGap && y > e.yMm - kerfGap && y < e.yMm + e.heightMm + kerfGap;
      assert.ok(!inside, `${part.partId} has a corner at ${x},${y}, on the engraving`);
    }
  }

  const gcode = sheetGcode(doc, result, 0, "Brackets.nest.tsx", images);
  const engraveAt = gcode.indexOf("; -- engrave harbour");
  for (const op of ["; ── score ──", "; ── cut ──"]) {
    const at = gcode.indexOf(op);
    if (at >= 0) assert.ok(engraveAt < at, `the engrave comes before ${op}`);
  }
  const burns = engraveBurns(gcode);
  assert.ok(burns.length > 100, `the harbour is burned (${burns.length} burns)`);
  const powers = new Set(burns.filter((b) => b.s > 0).map((b) => b.s));
  assert.equal(powers.size, 1, `ordered dither burns dots at one power: ${[...powers]}`);
  for (const b of burns) {
    assert.ok(b.y >= e.yMm - 1e-6 && b.y <= e.yMm + e.heightMm + 1e-6, `a burn at y ${b.y} is outside the engrave`);
    if (b.s > 0) assert.ok(b.x >= e.xMm - 1e-6 && b.x <= e.xMm + e.widthMm + 1e-6, `a burn ends at x ${b.x}, outside the engrave`);
  }

  // At 254 dpi the engrave is 800 × 450 dots: the image is brought to the scan size before it is dithered. Its program
  // is some 10^5 lines, which the sheet's program takes whole.
  const plan = planEngrave(doc, e, HARBOUR);
  assert.deepEqual([plan.image.widthPx, plan.image.heightPx], [800, 450]);
  assert.ok(gcode.split("\n").length > 100_000, "the whole raster is in the sheet's program");
  assert.ok(plan.plan.estimate.seconds > 0);

  // Tone as power: the same engrave without dither burns at many powers.
  const ramp = { ...doc, engraves: [{ ...e, dither: "none" as const, minPowerPct: 10 }] };
  const rampPowers = new Set(engraveBurns(sheetGcode(ramp, runNest(ramp), 0, "ramp", images)).map((b) => b.s));
  assert.ok(rampPowers.size > 10, `a power ramp has many powers (${rampPowers.size})`);
});

test("an engrave whose image was not read is refused; so is one on a hazardous stock; one off the sheet is warned", () => {
  const { doc } = declared(WITH_ENGRAVE);
  const result = runNest(doc);
  assert.throws(() => sheetGcode(doc, result, 0, "x"), /engrave harbour needs its image Harbour\.png, which was not read/);
  const many = { ...doc, parts: doc.parts.map((p) => ({ ...p, quantity: 40 })) };
  const manyResult = runNest(many);
  assert.ok(manyResult.sheets > 1, "the fixture uses more than one sheet");
  assert.throws(() => sheetGcode(many, manyResult, 1, "x"), /engrave harbour needs its image Harbour\.png, which was not read/);
  const pvc: NestDoc = { ...doc, stock: { ...doc.stock, materialId: "pvc" } };
  assert.throws(() => planEngrave(pvc, doc.engraves![0]!, HARBOUR), /must not be cut with a laser/);
  const off: NestDocEngrave = { ...doc.engraves![0]!, xMm: 280 };
  assert.match(planEngrave(doc, off, HARBOUR).warnings.join("\n"), /not inside the sheet's usable area/);
  const squashed: NestDocEngrave = { ...doc.engraves![0]!, heightMm: 64 };
  assert.match(planEngrave(doc, squashed, HARBOUR).warnings.join("\n"), /stretched/);
  assert.throws(() => declared(WITH_ENGRAVE.replace('dither="ordered"', 'dither="halftone"')), /engraves\[0\]\.dither must be one of none, ordered, floyd-steinberg/);
  assert.throws(() => declared(WITH_ENGRAVE.replace('id="harbour"', 'id="tab"')), /two nodes are called tab/);
});

test("every sheet reserves, shows in its job and burns the declared engrave", () => {
  const { doc } = declared(WITH_ENGRAVE);
  const many: NestDoc = { ...doc, parts: doc.parts.map((p) => ({ ...p, quantity: 40 })) };
  const result = runNest(many);
  assert.ok(result.sheets > 1, "the nest spans multiple sheets");
  for (let sheet = 0; sheet < result.sheets; sheet++) {
    for (const part of placedOnSheet(many, result, sheet)) {
      for (const [x, y] of part.outline) {
        const inside = x > 10 - 0.5 && x < 90 + 0.5 && y > 10 - 0.5 && y < 55 + 0.5;
        assert.ok(!inside, `${part.partId} overlaps the engrave on sheet ${sheet + 1}`);
      }
    }
    const gcode = sheetGcode(many, result, sheet, `Brackets-sheet-${sheet + 1}`, images);
    const engraveAt = gcode.indexOf("; -- engrave harbour");
    assert.ok(engraveAt >= 0, `sheet ${sheet + 1} has its engrave`);
    const firstCut = gcode.indexOf("; ── cut ──");
    if (firstCut >= 0) assert.ok(engraveAt < firstCut, `sheet ${sheet + 1} burns before it cuts`);
    assert.ok(engraveBurns(gcode).length > 100, `sheet ${sheet + 1} burns the image`);
  }
});

test("the nesting mode's engrave edits are written back as the smallest change", () => {
  const write = (text: string, edit: (d: NestDoc) => NestDoc) => {
    const before = declared(text);
    const after = edit(before.doc);
    const r = writeBackNest(text, before.graph, nestGraph(after), "Brackets");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(nestMeaning(declared(r.text).graph), nestMeaning(nestGraph(after)), "the written file declares the edited nest");
    return r.text;
  };
  const added = write(BRACKETS, (d) => ({
    ...d,
    engraves: [{ id: "harbour", src: "Harbour.png", xMm: 10, yMm: 10, widthMm: 80, heightMm: 45, dpi: 254, dither: "ordered" }],
  }));
  assert.ok(added.startsWith(BRACKETS.slice(0, BRACKETS.indexOf("  </nest>"))), "nothing before the new element changes");
  assert.match(added, /<engrave[\s\S]*id="harbour"[\s\S]*src="Harbour.png"[\s\S]*dither="ordered"[\s\S]*\/>\n {2}<\/nest>/);
  const redithered = write(WITH_ENGRAVE, (d) => ({ ...d, engraves: d.engraves!.map((e) => ({ ...e, dither: "floyd-steinberg" as const })) }));
  assert.equal(redithered, WITH_ENGRAVE.replace('dither="ordered"', 'dither="floyd-steinberg"'));
  const removed = write(WITH_ENGRAVE, (d) => ({ ...d, engraves: [] }));
  assert.equal(removed, BRACKETS);
});
