// Sheet metal and weldments from a `.3d.tsx`, on the exact kernel: the part's rules, a base flange from a sketch, edge
// flanges (bend positions, offsets, reliefs), a hem, a fold along a sketch line, the flat pattern with its bends and its
// DXF; and frame members along a sketch's lines, mitred or butted, with their cut list and an end cap.
// Closed form checked: flat length = base + Σ (wall + bend allowance) − Σ setbacks, bend allowance = θ (r + K t).
//
// Run:  cd packages/applets/3d-design/eval && npx tsx --test scripts/sheet-metal.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { flatPattern2D } from "@commandagi/app-3d-design/ui/model/flat-pattern";
import { flatPatternDxf, readDxfEntities, bendTableCsv, parseGaugeCsv } from "@commandagi/3d-core/sheet-metal";
import { cutList } from "@commandagi/3d-core/weldment";
import { getKernel } from "../src/kernel.js";

const BA = (deg: number, r: number, t: number, k: number) => ((deg * Math.PI) / 180) * (r + k * t);
const edge = (point: number[], length: number, dir: number[]) => JSON.stringify({ kind: "edge", signature: { point, length, dir } });

function read(body: string) {
  const source = `export default () => (\n  <part name="Sheet">\n${body}\n  </part>\n);\n`;
  return documentOfGraph(runCodeSource({ path: "sheet.3d.tsx", source, inputs: {} }).graph);
}

const RECT = (w: number, h: number) => `
    <sketch id="s" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={${-w / 2}} y={${-h / 2}} /><point id="b" x={${w / 2}} y={${-h / 2}} />
      <point id="c" x={${w / 2}} y={${h / 2}} /><point id="d" x={${-w / 2}} y={${h / 2}} />
      <line id="ab" a="a" b="b" /><line id="bc" a="b" b="c" /><line id="cd" a="c" b="d" /><line id="da" a="d" b="a" />
    </sketch>`;

async function build(body: string) {
  const kernel = await getKernel();
  const doc = read(body);
  const result = rebuild(doc, kernel as never) as any;
  return { kernel, doc, result };
}
const extent = (kernel: any, shape: number) => {
  const { min, max } = kernel.occ.getBoundingBox(shape);
  return [0, 1, 2].map((k) => max[k] - min[k]);
};

const RULES = `<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.44} relief="rectangular" />`;

test("rules, a base flange, two edge flanges and a hem unfold to the K-factor length, and the DXF reads back", { timeout: 300_000 }, async () => {
  const folded = `${RULES}${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sheetFlange id="fa" name="Front flange" edge={${edge([0, -20, 2], 60, [1, 0, 0])}} length={20} angle={Math.PI / 2} />
    <sheetFlange id="fb" name="Back flange" edge={${edge([0, 20, 2], 60, [1, 0, 0])}} length={20} angle={Math.PI / 2} />
    <sheetHem id="hem" name="Hem" edge={${edge([0, -24, 24], 60, [1, 0, 0])}} length={8} gap={1} />`;
  const { kernel, result } = await build(folded);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 1);
  // Folded: 60 wide; the walls stand 2 + 2 + 20 mm, and the hem's bend rounds over the front wall's end (r + t more).
  const [x, , z] = extent(kernel, result.bodies[0].shape);
  assert.ok(Math.abs(x - 60) < 1e-6 && Math.abs(z - (24 + 0.5 + 2)) < 1e-6, `folded ${x} × ${z}`);

  const flat = await build(`${folded}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  assert.equal(flat.result.bodies.length, 1);
  const size = extent(kernel, flat.result.bodies[0].shape);
  const expected = 40 + 2 * (20 + BA(90, 2, 2, 0.44)) + 8 + BA(180, 0.5, 2, 0.44);
  assert.ok(Math.abs(size[1] - expected) < 1e-6, `flat length ${size[1]}, the K-factor formula says ${expected}`);
  assert.ok(Math.abs(size[2] - 2) < 1e-6, `the flat is ${size[2]} thick`);

  const info = flat.result.flatPatterns.flat;
  assert.equal(info.bends.length, 3);
  const pattern = flatPattern2D(kernel.occ, flat.result.bodies[0].shape, info);
  const dxf = flatPatternDxf(pattern);
  const ents = readDxfEntities(dxf);
  const outline = ents.filter((e) => e.layer === "OUTLINE");
  assert.equal(outline.length, 4, `the flat's outline is one rectangle: ${outline.length} entities`);
  const ys = outline.flatMap((e) => [Number(e.codes[20]), Number(e.codes[21])]);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - expected) < 1e-4, "the DXF's outline is the flat length");
  assert.equal(ents.filter((e) => e.layer === "BEND_UP" || e.layer === "BEND_DOWN").length, 3);
  // The two edge flanges bend up from the base; the hem bends the other way from the front flange's wall.
  assert.deepEqual(info.bends.map((b: any) => b.up), [true, true, false]);
  assert.match(bendTableCsv(pattern), /^bend,name,direction/);
});

test("a flange set back (material inside) with offsets is relieved, and its flat subtracts the setback", { timeout: 300_000 }, async () => {
  const folded = `${RULES}${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sheetFlange id="fa" name="Short flange" edge={${edge([0, -20, 2], 60, [1, 0, 0])}} length={15} angle={Math.PI / 2} position="materialInside" startOffset={10} endOffset={10} />`;
  const { kernel, result } = await build(folded);
  assert.deepEqual(result.errors, {});
  const box = kernel.occ.getBoundingBox(result.bodies[0].shape);
  // Material inside: the wall's outer face is where the edge was.
  assert.ok(Math.abs(box.min[1] + 20) < 1e-6, `the wall's outer face is at y ${box.min[1]}`);
  const flat = await build(`${folded}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  const fb = kernel.occ.getBoundingBox(flat.result.bodies[0].shape);
  const expected = 40 - (2 + 2) + 15 + BA(90, 2, 2, 0.44);
  assert.ok(Math.abs(fb.max[1] - fb.min[1] - expected) < 1e-6, `flat length ${fb.max[1] - fb.min[1]}, expected ${expected}`);
  // The setback runs the flange's 40 mm; a relief (2 wide, 2 past the setback's 4) at each end of it.
  const volume = kernel.occ.getVolume(flat.result.bodies[0].shape);
  const plain = 2 * (60 * 40 - 40 * 4 + 40 * (15 + BA(90, 2, 2, 0.44)));
  assert.ok(Math.abs(plain - volume - 2 * 2 * (2 * (4 + 2))) < 1e-6, `reliefs: ${plain - volume} mm³ removed`);
});

test("a fold along a sketch line, then a flange on the folded side, unfolds through both", { timeout: 300_000 }, async () => {
  const folded = `${RULES}${RECT(80, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sketch id="bendLine" name="Bend line" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="p" x={10} y={-20} /><point id="q" x={10} y={20} /><line id="l" a="p" b="q" />
    </sketch>
    <sheetFold id="fold" name="Fold" sketch="bendLine" angle={Math.PI / 2} />`;
  const { kernel, result } = await build(folded);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 1);
  const [, , z] = extent(kernel, result.bodies[0].shape);
  // The fold bends toward the face the line is on (the bottom, z = 0): the far side hangs down.
  assert.ok(z > 20, `folded height ${z}`);
  const flat = await build(`${folded}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  const [fx, fy, fz] = extent(kernel, flat.result.bodies[0].shape);
  assert.ok(Math.abs(fx - 80) < 1e-6 && Math.abs(fy - 40) < 1e-6 && Math.abs(fz - 2) < 1e-6, `flat ${fx} × ${fy} × ${fz}`);
  assert.equal(flat.result.flatPatterns.flat.bends.length, 1);
  const [l0, l1] = flat.result.flatPatterns.flat.bends[0].lines;
  assert.ok(Math.abs(Math.abs(l1[0][0] - l0[0][0]) - BA(90, 2, 2, 0.44)) < 1e-6, "the bend zone is the allowance wide, about the line");
});

const FRAME = `
    <sketch id="f" name="Frame" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={0} y={0} /><point id="b" x={400} y={0} /><point id="c" x={400} y={300} /><point id="d" x={0} y={300} />
      <line id="ab" a="a" b="b" /><line id="bc" a="b" b="c" /><line id="cd" a="c" b="d" /><line id="da" a="d" b="a" />
    </sketch>`;

test("frame members along a rectangle: four mitred tubes, cut 440 and 340 long, in the cut list", { timeout: 300_000 }, async () => {
  const { kernel, result } = await build(`${FRAME}
    <frameMember id="frame" name="Frame" sketch="f" section="squareTube" size="40x40x3" corner="miter" />`);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 4);
  const rows = cutList(result.frames.frame);
  assert.deepEqual(rows.map((r) => [r.quantity, r.length.toFixed(3), r.startAngle, r.endAngle]), [[2, "440.000", 45, 45], [2, "340.000", 45, 45]]);
  const [x, y, z] = extent(kernel, result.bodies[0].shape);
  assert.ok(Math.abs(x - 440) < 1e-6 && Math.abs(y - 40) < 1e-6 && Math.abs(z - 40) < 1e-6, `the first member is ${x} × ${y} × ${z}`);
  // A mitred tube: its section's area times its centre-line length.
  const area = 40 * 40 - 34 * 34;
  assert.ok(Math.abs(kernel.occ.getVolume(result.bodies[0].shape) - area * 400) < 1e-3);
});

test("butt corners: two members run through, two stop between them; an end cap closes an open end", { timeout: 300_000 }, async () => {
  const { result } = await build(`${FRAME}
    <frameMember id="frame" name="Frame" sketch="f" section="squareTube" size="40x40x3" corner="butt" />`);
  assert.deepEqual(result.errors, {});
  const lengths = result.frames.frame.map((m: any) => Math.round(m.length * 1000) / 1000).sort((a: number, b: number) => a - b);
  // Each corner's first line runs through to the other's outer face; the second stops at the first's inner face.
  assert.deepEqual(lengths, [260, 300, 400, 440]);
  const open = await build(`
    <sketch id="f" name="Post" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={0} y={0} /><point id="b" x={200} y={0} /><line id="ab" a="a" b="b" />
    </sketch>
    <frameMember id="post" name="Post" sketch="f" section="squareTube" size="40x40x3" corner="miter" />
    <endCap id="cap" name="End cap" face={{ kind: "face", signature: { point: [200, 18.5, 0], normal: [1, 0, 0] } }} thickness={3} />`);
  assert.deepEqual(open.result.errors, {});
  assert.equal(open.result.bodies.length, 2);
  const capVolume = open.kernel.occ.getVolume(open.result.bodies[1].shape);
  assert.ok(Math.abs(capVolume - 40 * 40 * 3) < 1e-6, `cap ${capVolume}`);
});

// ── the second round: gauges, corner reliefs, chosen bends and refold, a fold through a hole, convert, joints ─────────

test("a gauge sets the sheet's thickness: steel 16 ga is 1.519 mm; a custom table from CSV; an unknown gauge is refused", { timeout: 300_000 }, async () => {
  const steel = await build(`<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.44} relief="rectangular" gaugeTable="steel" gauge="16" />${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />`);
  assert.deepEqual(steel.result.errors, {});
  assert.ok(Math.abs(extent(steel.kernel, steel.result.bodies[0].shape)[2] - 1.519) < 1e-9);
  const rows = parseGaugeCsv("gauge,thickness,bend_radius,k_factor\nA,1.25,1.5,0.4\nB,3,,\n");
  assert.deepEqual(rows, [{ gauge: "A", thickness: 1.25, bendRadius: 1.5, kFactor: 0.4 }, { gauge: "B", thickness: 3 }]);
  const custom = await build(`<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.44} relief="rectangular" gaugeTable="custom" gauge="A" gauges={${JSON.stringify(rows)}} />${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />`);
  assert.ok(Math.abs(extent(custom.kernel, custom.result.bodies[0].shape)[2] - 1.25) < 1e-9);
  const wrong = await build(`<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.44} relief="rectangular" gaugeTable="aluminium" gauge="15" />${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />`);
  assert.match(String(wrong.result.errors.base), /aluminium gauge table has no gauge 15/);
});

const ADJACENT = (relief: string, corner = "") => `<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.44} relief="rectangular" cornerRelief="${relief}" cornerReliefSize={3} />${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sheetFlange id="fa" name="Front" edge={${edge([0, -20, 2], 60, [1, 0, 0])}} length={15} angle={Math.PI / 2} />
    <sheetFlange id="fb" name="Side" edge={${edge([30, 0, 2], 40, [0, 1, 0])}} length={15} angle={Math.PI / 2} />${corner}
    <unfold id="flat" name="Flat pattern" />`;

test("corner reliefs where two flanges meet: the rules' round, one corner set square, none", { timeout: 300_000 }, async () => {
  const flatOf = async (body: string) => {
    const b = await build(body);
    assert.deepEqual(b.result.errors, {});
    const shape = b.result.bodies[0].shape;
    return { volume: b.kernel.occ.getVolume(shape), ents: readDxfEntities(flatPatternDxf(flatPattern2D(b.kernel.occ, shape, b.result.flatPatterns.flat))) };
  };
  const none = await flatOf(ADJACENT("none"));
  const round = await flatOf(ADJACENT("round"));
  const square = await flatOf(ADJACENT("round", `\n    <sheetCorner id="c1" name="Corner" flanges={["fa", "fb"]} relief="square" size={4} />`));
  assert.ok(none.volume - round.volume > 2 * (Math.PI * 9) / 4 - 1e-6, `the round removed ${none.volume - round.volume} mm³`);
  assert.ok(round.ents.some((e) => e.layer === "OUTLINE" && (e.type === "ARC" || e.type === "CIRCLE")), "the round relief is an arc of the flat's outline");
  assert.ok(!none.ents.some((e) => e.type === "ARC" || e.type === "CIRCLE"));
  assert.ok(!square.ents.some((e) => e.type === "ARC" || e.type === "CIRCLE"), "the corner set square is no arc");
  assert.ok(none.volume - square.volume > 2 * 16 - 1e-6, `the square removed ${none.volume - square.volume} mm³`);
});

const BRACKET = `${RULES}${RECT(60, 40)}
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sheetFlange id="fa" name="Front flange" edge={${edge([0, -20, 2], 60, [1, 0, 0])}} length={20} angle={Math.PI / 2} />
    <sheetFlange id="fb" name="Back flange" edge={${edge([0, 20, 2], 60, [1, 0, 0])}} length={20} angle={Math.PI / 2} />`;

test("unfold chosen bends: the front flange flat, the back one standing; refold bends it again, a cut across the bend carried", { timeout: 300_000 }, async () => {
  const ba = BA(90, 2, 2, 0.44);
  const folded = await build(BRACKET);
  const foldedVolume = folded.kernel.occ.getVolume(folded.result.bodies[0].shape);
  const part = await build(`${BRACKET}\n    <unfold id="u" name="Unfold" bends={["fa"]} />`);
  assert.deepEqual(part.result.errors, {});
  const [x, y, z] = extent(part.kernel, part.result.bodies[0].shape);
  assert.ok(Math.abs(x - 60) < 1e-6 && Math.abs(y - (40 + 20 + ba + 4)) < 1e-6 && Math.abs(z - 24) < 1e-6, `partly flat ${x} × ${y} × ${z}`);
  assert.equal(part.result.flatPatterns.u.bends.length, 1);
  const refolded = await build(`${BRACKET}\n    <unfold id="u" name="Unfold" bends={["fa"]} />\n    <sheetRefold id="r" name="Refold" unfold="u" />`);
  assert.deepEqual(refolded.result.errors, {});
  const back = refolded.result.bodies[0].shape;
  const [rx, ry, rz] = extent(refolded.kernel, back);
  assert.ok(Math.abs(rx - 60) < 1e-6 && Math.abs(ry - 48) < 1e-6 && Math.abs(rz - 24) < 1e-6, `refolded ${rx} × ${ry} × ${rz}`);
  assert.ok(Math.abs(refolded.kernel.occ.getVolume(back) - foldedVolume) < 1e-6 * foldedVolume, "refolded, the part is as it was folded");
  // A 10 mm square cut across the flat bend zone, then refolded: the notch goes through the bend (faceted there).
  const cut = await build(`${BRACKET}\n    <unfold id="u" name="Unfold" bends={["fa"]} />
    <box id="notch" name="Notch" center={[0, ${-20 - ba / 2}, 1]} size={[10, 10, 10]} operation="cut" />
    <sheetRefold id="r" name="Refold" unfold="u" />`);
  assert.deepEqual(cut.result.errors, {});
  const [cx, cy, cz] = extent(cut.kernel, cut.result.bodies[0].shape);
  // Faceted where the notch crosses it, the bend stands proud of the true one by its slices' overlap (under 0.01 mm).
  assert.ok(Math.abs(cx - 60) < 1e-6 && Math.abs(cy - 48) < 0.01 && Math.abs(cz - 24) < 0.01, `notched and refolded ${cx} × ${cy} × ${cz}`);
  const removed = foldedVolume - cut.kernel.occ.getVolume(cut.result.bodies[0].shape);
  assert.ok(removed > 150 && removed < 260, `the notch took ${removed} mm³ of the folded part (200 flat)`);
});

test("a fold whose line crosses a hole: the bend is faceted through it; flat, the plate is whole again", { timeout: 300_000 }, async () => {
  const doc = `<sheetMetal id="rules" name="Rules" thickness={2} bendRadius={2} kFactor={0.5} relief="rectangular" />
    <sketch id="s" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={-40} y={-20} /><point id="b" x={40} y={-20} /><point id="c" x={40} y={20} /><point id="d" x={-40} y={20} />
      <line id="ab" a="a" b="b" /><line id="bc" a="b" b="c" /><line id="cd" a="c" b="d" /><line id="da" a="d" b="a" />
      <point id="o" x={10} y={0} /><circle id="hole" center="o" radius={5} />
    </sketch>
    <sheetBase id="base" name="Base flange" profile={{ sketch: "s" }} />
    <sketch id="bendLine" name="Bend line" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="p" x={10} y={-20} /><point id="q" x={10} y={20} /><line id="l" a="p" b="q" />
    </sketch>
    <sheetFold id="fold" name="Fold" sketch="bendLine" angle={Math.PI / 2} />`;
  const plate = 2 * (80 * 40 - Math.PI * 25);
  const folded = await build(doc);
  assert.deepEqual(folded.result.errors, {});
  assert.equal(folded.result.bodies.length, 1);
  const v = folded.kernel.occ.getVolume(folded.result.bodies[0].shape);
  // K = 0.5: the neutral fibre is the middle, so a bend keeps the volume; the facets keep it to within 1 %.
  assert.ok(Math.abs(v - plate) < 0.01 * plate, `folded ${v}, flat ${plate}`);
  const flat = await build(`${doc}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  assert.ok(Math.abs(flat.kernel.occ.getVolume(flat.result.bodies[0].shape) - plate) < 1e-6 * plate);
});

test("convert a shelled box to sheet metal: four walls become flanges; its flat is the K-factor's", { timeout: 300_000 }, async () => {
  const doc = `${RULES}
    <box id="box" name="Box" center={[0, 0, 15]} size={[60, 40, 30]} operation="new" />
    <shell id="shell" name="Shell" faces={[{ kind: "face", signature: { point: [0, 0, 30], normal: [0, 0, 1] } }]} thickness={2} />
    <sheetConvert id="convert" name="Convert" face={{ kind: "face", signature: { point: [0, 0, 2], normal: [0, 0, 1] } }} />`;
  const folded = await build(doc);
  assert.deepEqual(folded.result.errors, {});
  const [x, y, z] = extent(folded.kernel, folded.result.bodies[0].shape);
  assert.ok(Math.abs(x - 60) < 1e-6 && Math.abs(y - 40) < 1e-6 && Math.abs(z - 30) < 1e-6, `converted ${x} × ${y} × ${z}`);
  const flat = await build(`${doc}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  const [fx, fy, fz] = extent(flat.kernel, flat.result.bodies[0].shape);
  const dev = 26 + BA(90, 2, 2, 0.44);
  assert.ok(Math.abs(fx - (60 - 8 + 2 * dev)) < 1e-6 && Math.abs(fy - (40 - 8 + 2 * dev)) < 1e-6 && Math.abs(fz - 2) < 1e-6, `flat ${fx} × ${fy} × ${fz}`);
  assert.equal(flat.result.flatPatterns.flat.bends.length, 4);
});

const TEE = (joint: string, section = "squareTube", size = "40x40x3") => `${FRAME.replace("</sketch>", `<point id="m1" x={200} y={0} /><point id="m2" x={200} y={300} /><line id="mid" a="m1" b="m2" />\n    </sketch>`)}
    <frameMember id="frame" name="Frame" sketch="f" section="${section}" size="${size}" corner="miter" joint="${joint}" />`;

test("T-joints: a middle member trimmed, butted or coped to the two it meets; three members at a point", { timeout: 300_000 }, async () => {
  for (const joint of ["trim", "butt"]) {
    const { result } = await build(TEE(joint));
    assert.deepEqual(result.errors, {});
    assert.equal(result.bodies.length, 5);
    const mid = result.frames.frame.find((m: any) => m.segment === "mid");
    assert.ok(Math.abs(mid.length - 260) < 1e-6, `${joint}: the middle member is ${mid.length}`);
  }
  const coped = await build(TEE("cope", "roundTube", "42.4x3.2"));
  assert.deepEqual(coped.result.errors, {});
  const mid = coped.result.frames.frame.find((m: any) => m.segment === "mid");
  assert.deepEqual(mid.coped, [true, true]);
  // Coped to a round tube of its own size, the saddle's tips reach the other's centre line: 300 overall.
  assert.ok(Math.abs(mid.length - 300) < 1e-6, `coped ${mid.length}`);
  const three = await build(`
    <sketch id="f" name="Three" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="o" x={0} y={0} /><point id="a" x={300} y={0} /><point id="b" x={-300} y={0} /><point id="c" x={0} y={300} />
      <line id="oa" a="o" b="a" /><line id="ob" a="o" b="b" /><line id="oc" a="o" b="c" />
    </sketch>
    <frameMember id="frame" name="Frame" sketch="f" section="squareTube" size="40x40x3" corner="miter" joint="trim" />`);
  assert.deepEqual(three.result.errors, {});
  const lengths = Object.fromEntries(three.result.frames.frame.map((m: any) => [m.segment, Math.round(m.length * 1000) / 1000]));
  assert.deepEqual(lengths, { oa: 300, ob: 300, oc: 280 });
});

test("end caps named by member: a post's two free ends", { timeout: 300_000 }, async () => {
  const { kernel, result } = await build(`
    <sketch id="f" name="Post" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={0} y={0} /><point id="b" x={200} y={0} /><line id="ab" a="a" b="b" />
    </sketch>
    <frameMember id="post" name="Post" sketch="f" section="squareTube" size="40x40x3" corner="miter" />
    <endCap id="caps" name="End caps" member="post" thickness={3} />`);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 3);
  const [x] = extent(kernel, kernel.occ.fuse(kernel.occ.fuse(result.bodies[0].shape, result.bodies[1].shape), result.bodies[2].shape));
  assert.ok(Math.abs(x - 206) < 1e-6, `capped ${x}`);
});
