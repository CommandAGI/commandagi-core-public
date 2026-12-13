// ENGINEERING DATA AND DRAWINGS, against the real kernel: the shipped example `Deck plate.3d.tsx` (a plate with a
// counterbored hole and two clearance holes by their standard name, a boss, engineering data and a drawing sheet) is rebuilt on OCCT, and
// what the service answers is held to numbers worked out by hand here.
//
//   /observe   each body's mass is its exact volume × the density of its engineering material
//   /sheet     the drawing: views with hidden lines, hole callouts, the document's dimensions, the title block;
//              a change of the model changes the drawing
//   /bom       the bill of materials with that mass
//
// `--write-fixture` (tsx scripts/engineering.test.ts --write-fixture) writes the plate as the kernel rebuilt it to
// packages/domain/3d-core/fixtures/drawing-plate.json, which 3d-core's own drawing test reads without a kernel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { observeRebuild } from "@commandagi/app-3d-design/ui/model/observe";
import { withMass } from "@commandagi/3d-core/engineering";
import { billOfMaterialsOf, drawingSheet } from "../src/kernel-ops.js";
import { observeThreeD } from "../src/observe.js";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";

const EXAMPLE = fileURLToPath(new URL("../../../../../working/home+user-commandagi+examples/mechanical/code/Deck plate.3d.tsx", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../../../../domain/3d-core/fixtures/drawing-plate.json", import.meta.url));
// The golden drawing's part: a blind hole, a counterbore from the far side, a pocket and an edge break.
const HOLES_PART = fileURLToPath(new URL("../../../../domain/3d-core/fixtures/drawing-holes.3d.tsx", import.meta.url));
const HOLES_FIXTURE = fileURLToPath(new URL("../../../../domain/3d-core/fixtures/drawing-holes.json", import.meta.url));

// The plate by hand: 60 × 40 × 6, less a Ø4.5 hole through with a Ø8 × 4.4 counterbore, less two Ø4.5 holes, plus a
// Ø12 × 3 boss.
const VOLUME = 60 * 40 * 6 - Math.PI * 2.25 ** 2 * 6 * 3 - Math.PI * (4 ** 2 - 2.25 ** 2) * 4.4 + Math.PI * 6 ** 2 * 3;

/** Numbers as the fixture keeps them: six decimals are far below what a drawing reads. */
const rounded = (v: unknown): unknown => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as ArrayLike<unknown>, rounded) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)])) : v);

async function fixture(file = EXAMPLE) {
  const doc = await readThreeD(file);
  const result = rebuild(doc, (await getKernel()) as never);
  const observation = withMass(doc, observeRebuild(result as never, doc.id, ""));
  return rounded({ doc: deserializeDocument(serializeDocument(doc)), observation, meshes: result.meshes.map((m) => ({ id: m.id, positions: m.mesh.positions, indices: m.mesh.indices })) });
}

if (process.argv.includes("--write-fixture")) {
  writeFileSync(FIXTURE, JSON.stringify(await fixture()) + "\n");
  writeFileSync(HOLES_FIXTURE, JSON.stringify(await fixture(HOLES_PART)) + "\n");
  console.log(`wrote ${FIXTURE} and ${HOLES_FIXTURE}`);
} else {
  test("an observation says each body's mass: its exact volume × the density of its engineering material", async () => {
    const docText = serializeDocument(await readThreeD(EXAMPLE));
    const { observation } = await observeThreeD(docText, "d");
    assert.deepEqual(observation.errors, {});
    assert.equal(observation.bodies.length, 1);
    const mass = observation.bodies[0]!.mass;
    assert.ok(Math.abs(mass.volume - VOLUME) < 1e-3, `volume ${mass.volume} against ${VOLUME} by hand`);
    // 6061-T6 is 2.70 g/cm³ in the shipped table.
    assert.ok(Math.abs(mass.grams! - (VOLUME / 1000) * 2.7) < 1e-5);
    assert.deepEqual([mass.massFrom?.from, mass.massFrom?.material, mass.massFrom?.densityGCm3], ["volume × density", "6061-T6", 2.7]);
    // The caller's own table is read first, and a cached rebuild still takes it.
    const mine = [{ id: "6061-T6", densityGCm3: 2.71, source: "mill certificate 4711" }];
    const again = await observeThreeD(docText, "d", {}, mine);
    assert.equal(again.observation.cached, true);
    assert.ok(Math.abs(again.observation.bodies[0]!.mass.grams! - (VOLUME / 1000) * 2.71) < 1e-5);
    assert.equal(again.observation.bodies[0]!.mass.massFrom?.source, "mill certificate 4711");
  });

  test("a sheet is drawn from the rebuild: hole callouts, the document's dimensions and the title block", async () => {
    const doc = await readThreeD(EXAMPLE);
    const sheet = await drawingSheet({ docText: serializeDocument(doc) });
    assert.deepEqual(sheet.warnings, []);
    assert.deepEqual(
      sheet.dimensions.map((d) => [d.view, d.kind, d.text]).sort((a, b) => `${a}`.localeCompare(`${b}`)),
      [
        ["top", "hole", "2× Ø4.5 THRU (M4 normal fit)"],
        ["top", "hole", "Ø4.5 THRU CBORE Ø8 ↧4.4 (M4 normal fit)"],
        ["top", "location", "H1"],
        ["top", "location", "H2"],
        ["top", "location", "H3"],
        ["front", "linear", "40"],
        ["front", "note", "BREAK SHARP EDGES 0.2"],
        ["front", "overall", "60"],
        ["front", "overall", "9"],
        ["top", "linear", "40"],
        ["top", "overall", "40"],
      ].sort((a, b) => `${a}`.localeCompare(`${b}`)),
    );
    assert.deepEqual([sheet.title.title, sheet.title.number, sheet.title.material, sheet.title.finish, sheet.title.scale, sheet.title.checkedBy], ["Deck plate", "EX-0001", "6061-T6 (EN AW-6061 T6)", "anodize clear", "2:1", ""]);
    assert.equal(sheet.title.mass, `${Number(((VOLUME / 1000) * 2.7).toFixed(2))} g`);
    // The front view looks at the plate's edge: the holes are behind it, dashed. A sheet that draws no hidden lines
    // has none.
    const view = Object.fromEntries(sheet.views.map((v) => [v.id, v]));
    assert.ok(view.front!.hidden >= 6 && view.front!.visible >= 4, `the front view has ${view.front!.hidden} hidden lines`);
    const solidOnly = await drawingSheet({ docText: serializeDocument({ ...doc, drawings: [{ ...doc.drawings![0]!, hiddenLines: false }] }) });
    assert.deepEqual(solidOnly.views.map((v) => v.hidden), [0, 0, 0]);
    assert.ok(sheet.content!.startsWith("<svg") && sheet.content!.includes("Ø4.5 THRU"));
    const dxf = await drawingSheet({ docText: serializeDocument(doc), format: "dxf" });
    // DXF and PDF fonts have no depth symbol: the callout says it in words there.
    assert.ok(dxf.content!.includes("%%c4.5 THRU") && dxf.content!.includes("CBORE %%c8 x 4.4 DEEP") && dxf.content!.endsWith("EOF\n"));
    const pdf = await drawingSheet({ docText: serializeDocument(doc), format: "pdf" });
    assert.ok(Buffer.from(pdf.contentBase64!, "base64").toString("latin1").startsWith("%PDF-1.4"));

    // The drawing follows the model: a plate 80 long, its holes 5.5 ("M5 normal fit"), and nothing in the sheet edited.
    const wider = structuredClone(doc);
    Object.assign(wider.features.plate!, { size: [80, 40, 6] });
    Object.assign(wider.features.hole1!, { size: "M5 normal fit" });
    const redrawn = await drawingSheet({ docText: serializeDocument(wider) });
    const texts = redrawn.dimensions.map((d) => d.text);
    assert.ok(texts.includes("80") && !texts.includes("60"));
    assert.ok(texts.includes("Ø5.5 THRU CBORE Ø10 ↧5.4 (M5 normal fit)"), texts.join(" | "));

    // A build that is not whole draws no sheet; a document with no sheet says how to declare one.
    const broken = structuredClone(doc);
    Object.assign(broken.features.hole1!, { face: { kind: "face", signature: { point: [0, 0, 900], normal: [0, 0, 1] } } });
    await assert.rejects(drawingSheet({ docText: serializeDocument(broken) }), /the build failed in 1 feature[^]*hole1/);
    await assert.rejects(drawingSheet({ docText: serializeDocument({ ...doc, drawings: [] }) }), /the document declares no drawing sheet: add a <sheet id views> element/);
    await assert.rejects(drawingSheet({ docText: serializeDocument(doc), sheet: "b" }), /no sheet "b" \(the document has sheet1\)/);
  });

  test("the bill of materials lists the part with its engineering data and its mass from this rebuild", async () => {
    const { lines, csv } = await billOfMaterialsOf({ docText: serializeDocument(await readThreeD(EXAMPLE)) });
    assert.equal(lines.length, 1);
    const { part, partNumber, material, process, finish, supplier, priceBreaks, currency, priceSource, maker } = lines[0]!;
    assert.deepEqual([part, partNumber, material, process, finish, supplier, priceBreaks, currency, priceSource, maker], ["Deck plate", "EX-0001", "6061-T6", "cnc-milling", "anodize clear", "a machine shop", "1: 18", "USD", "example value, not a quote", "a machine shop"]);
    assert.ok(Math.abs(lines[0]!.massG! - (VOLUME / 1000) * 2.7) < 1e-5);
    assert.equal(csv.split("\n")[0], "item,qty,part,part_number,designation,standard,description,material,process,finish,manufacturer,mpn,supplier,supplier_sku,price_breaks,currency,moq,lead_time_days,price_source,price_date,maker,mass_g,source");
  });

  // A pattern of a hole feature drills where the seed drilled, moved as each copy is: the rebuild says so, so a sheet
  // calls each copy out from the feature. Each place it records is the centre of a rim the kernel cut.
  test("a circular and a mirrored pattern of a hole feature record each copy where the kernel drilled it", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cagi-pattern-holes-")), "Flange.3d.tsx");
    writeFileSync(file, `export default () => (
  <part name="Flange">
    <cylinder id="disc" center={[0, 0, 0]} axis={[0, 0, 1]} radius={30} height={8} operation="new" />
    <hole id="bolt" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={[[20, 5, 8]]} diameter={5.5} through={true} tolerance={{ upper: 0.1, lower: 0 }} />
    <circularPattern id="bolts" seedFeature="bolt" axis={{ type: "datumAxis", axis: "Z" }} count={3} />
    <hole id="pin" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={[[-5, -12, 8]]} diameter={3} through={false} depth={4} />
    <mirror id="pins" seedFeature="pin" plane={{ type: "datum", plane: "plane_yz" }} />
  </part>
);
`);
    const doc = await readThreeD(file);
    const result = rebuild(doc, (await getKernel()) as never);
    const observation = observeRebuild(result as never, doc.id, "");
    assert.deepEqual(observation.errors, {});
    const r3 = (v: number) => Math.round(v * 1e3) / 1e3 + 0;
    const placed = (id: string) => observation.holes!.filter((h) => h.feature === id).flatMap((h) => h.centres.map((c) => c.map(r3)));
    const turn = (a: number) => [r3(20 * Math.cos(a) - 5 * Math.sin(a)), r3(20 * Math.sin(a) + 5 * Math.cos(a)), 8];
    assert.deepEqual(placed("bolt"), [turn(0), turn((2 * Math.PI) / 3), turn((4 * Math.PI) / 3)]);
    assert.deepEqual(placed("pin"), [[-5, -12, 8], [5, -12, 8]]);
    assert.ok(observation.holes!.filter((h) => h.feature === "pin").every((h) => r3(h.axis[2]) === -1 && h.depth === 4));
    // Each recorded place is on a rim of the hole's radius, which the kernel cut there.
    const rims = observation.bodies[0]!.edges.flatMap((e) => (e.curve?.type === "circle" ? [e.curve] : []));
    for (const h of observation.holes!)
      for (const c of h.centres)
        assert.ok(rims.some((r) => Math.abs(r.radius - h.diameter / 2) < 1e-6 && Math.hypot(r.center[0] - c[0], r.center[1] - c[1], r.center[2] - c[2]) < 1e-6), `${h.feature} at ${c}`);
  });

  test("the fixture 3d-core draws without a kernel is this example", async () => {
    const committed = JSON.parse(readFileSync(FIXTURE, "utf8")) as { doc: unknown; observation: { bodies: { mass: { volume: number } }[] } };
    const now = (await fixture()) as typeof committed;
    assert.deepEqual(committed.doc, JSON.parse(JSON.stringify(now.doc)), "run: tsx scripts/engineering.test.ts --write-fixture");
    assert.ok(Math.abs(committed.observation.bodies[0]!.mass.volume - VOLUME) < 1e-3);
    const holes = JSON.parse(readFileSync(HOLES_FIXTURE, "utf8")) as { doc: unknown; observation: { holes: unknown } };
    const rebuilt = (await fixture(HOLES_PART)) as typeof holes;
    assert.deepEqual([holes.doc, holes.observation.holes], JSON.parse(JSON.stringify([rebuilt.doc, rebuilt.observation.holes])), "run: tsx scripts/engineering.test.ts --write-fixture");
  });
}
