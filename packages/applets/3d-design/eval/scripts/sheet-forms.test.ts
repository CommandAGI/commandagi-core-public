// Beads and louvres (`<sheetForm>`) pressed into a sheet on the exact kernel, checked against their closed form: the
// sheet, plus the outer capsule above its face, less the inner capsule above its far face (a louvre: one half of each).
// A form before the first bend is carried by the flat pattern; one after a bend is refused there.
//
// Run:  cd packages/applets/3d-design/eval && npx tsx --test scripts/sheet-forms.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";

const T = 1.5;
const edge = (point: number[], length: number, dir: number[]) => JSON.stringify({ kind: "edge", signature: { point, length, dir } });
const sketchLine = (id: string, plane: string, a: number[], b: number[]) => `
    <sketch id="${id}" name="${id}" plane={{ type: "datum", plane: "${plane}" }}>
      <point id="a" x={${a[0]}} y={${a[1]}} /><point id="b" x={${b[0]}} y={${b[1]}} /><line id="l" a="a" b="b" />
    </sketch>`;
const PLATE = `
    <sheetMetal id="rules" name="Rules" thickness={${T}} bendRadius={2} kFactor={0.44} relief="rectangular" />
    <sketch id="s" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={-60} y={-40} /><point id="b" x={60} y={-40} /><point id="c" x={60} y={40} /><point id="d" x={-60} y={40} />
      <line id="ab" a="a" b="b" /><line id="bc" a="b" b="c" /><line id="cd" a="c" b="d" /><line id="da" a="d" b="a" />
    </sketch>
    <sheetBase id="base" name="Panel" profile={{ sketch: "s" }} />
    <plane id="top" name="Top face" origin={[0, 0, ${T}]} normal={[0, 0, 1]} xAxis={[1, 0, 0]} />`;

async function build(body: string) {
  const kernel = (await getKernel()) as any;
  const source = `export default () => (\n  <part name="Panel">\n${body}\n  </part>\n);\n`;
  const doc = documentOfGraph(runCodeSource({ path: "panel.3d.tsx", source, inputs: {} }).graph);
  return { kernel, result: rebuild(doc, kernel) as any };
}
const volume = (kernel: any, shape: number) => kernel.occ.getVolume(shape);
const box = (kernel: any, shape: number) => kernel.occ.getBoundingBox(shape);
/** Whether the body is material at p: a 0.2 mm cube there shares its whole volume with it. */
const solidAt = (kernel: any, shape: number, p: number[]) => Math.abs(kernel.occ.getVolume(kernel.occ.intersect(shape, kernel.occ.makeBox(p, [0.2, 0.2, 0.2]))) - 0.008) < 1e-6;

/** A capsule of radius r round a line of length L, above a plane at distance δ from its axis (δ < r, toward the cap). */
const capsuleAbove = (r: number, delta: number, L: number) => {
  const seg = r * r * Math.acos(delta / r) - delta * Math.sqrt(r * r - delta * delta), H = r - delta;
  return L * seg + (Math.PI * H * H * (3 * r - H)) / 3;
};
/** What a form adds to the sheet's volume: outer capsule above the face, less inner capsule above the far face. */
function formAdds(w: number, d: number, t: number, L: number) {
  const R = (w * w / 4 + d * d) / (2 * d), zc = d - R;
  return capsuleAbove(R, 0 - zc, L) - capsuleAbove(R - t, -t - zc, L);
}

test("a bead stands its depth out of the face, keeps the sheet's thickness, and adds its closed-form volume", { timeout: 300_000 }, async () => {
  const { kernel, result } = await build(`${PLATE}${sketchLine("rib", "top", [-40, 0], [40, 0])}
    <sheetForm id="bead" name="Rib" kind="bead" sketch="rib" width={14} depth={4} />`);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 1);
  const shape = result.bodies[0].shape, b = box(kernel, shape);
  assert.ok(Math.abs(b.max[2] - (T + 4)) < 1e-6 && Math.abs(b.min[2]) < 1e-6, `the bead's crown at ${b.max[2]}`);
  const expected = 120 * 80 * T + formAdds(14, 4, T, 80);
  const v = volume(kernel, shape);
  assert.ok(Math.abs(v / expected - 1) < 1e-4, `volume ${v}, closed form ${expected}`);
  // Hollow under its crown: the point half a sheet below the crown's top is inside, one below that is not.
  const at = (z: number) => (solidAt(kernel, shape, [0, 0, z]) ? 0 : 1);
  assert.ok(at(T + 4 - T / 2) < 1e-6, "the crown is material");
  assert.ok(at(T) > 0.1, "under the crown is air");
});

test("a bead pressed from the other face (reverse) and a louvre (one half of a form, open along its line)", { timeout: 300_000 }, async () => {
  const back = await build(`${PLATE}${sketchLine("rib", "plane_xy", [-30, 10], [30, 10])}
    <sheetForm id="bead" name="Rib" kind="bead" sketch="rib" width={12} depth={3} reverse />`);
  assert.deepEqual(back.result.errors, {});
  const bb = box(back.kernel, back.result.bodies[0].shape);
  assert.ok(Math.abs(bb.min[2] + 3) < 1e-6, `the reversed bead's crown at ${bb.min[2]}`);
  assert.ok(Math.abs(volume(back.kernel, back.result.bodies[0].shape) / (120 * 80 * T + formAdds(12, 3, T, 60)) - 1) < 1e-4);

  const { kernel, result } = await build(`${PLATE}${sketchLine("vent", "top", [-25, -10], [25, -10])}
    <sheetForm id="louvre" name="Vent" kind="louvre" sketch="vent" width={16} depth={5} />`);
  assert.deepEqual(result.errors, {});
  const shape = result.bodies[0].shape, v = volume(kernel, shape), expected = 120 * 80 * T + formAdds(16, 5, T, 50) / 2;
  assert.ok(Math.abs(v / expected - 1) < 1e-4, `louvre volume ${v}, closed form ${expected}`);
  // Open on its line: the point just above the face on the line, under the hood's lip, is air; the sheet on the
  // other side of the line is whole.
  const at = (p: number[]) => (solidAt(kernel, shape, p) ? 0 : 1);
  assert.ok(at([0, -10, T + 1]) > 0.1, "the louvre is open along its line");
  assert.ok(at([0, -10 - 3, T / 2]) < 1e-6, "the sheet beside the louvre is whole");
});

test("a bead before the first bend rides into the flat pattern; one after a bend is refused there; a form deeper than half its width is refused", { timeout: 300_000 }, async () => {
  const folded = `${PLATE}${sketchLine("rib", "top", [-40, 0], [40, 0])}
    <sheetForm id="bead" name="Rib" kind="bead" sketch="rib" width={14} depth={4} />
    <sheetFlange id="lip" name="Lip" edge={${edge([0, -40, T], 120, [1, 0, 0])}} length={15} angle={Math.PI / 2} />`;
  const flat = await build(`${folded}\n    <unfold id="flat" name="Flat pattern" />`);
  assert.deepEqual(flat.result.errors, {});
  const fb = box(flat.kernel, flat.result.bodies[0].shape);
  assert.ok(Math.abs(fb.max[2] - fb.min[2] - (T + 4)) < 1e-6, `the flat is ${fb.max[2] - fb.min[2]} high with its bead`);

  const late = await build(`${PLATE}
    <sheetFlange id="lip" name="Lip" edge={${edge([0, -40, T], 120, [1, 0, 0])}} length={15} angle={Math.PI / 2} />
    ${sketchLine("rib", "top", [-40, 0], [40, 0])}
    <sheetForm id="bead" name="Rib" kind="bead" sketch="rib" width={14} depth={4} />
    <unfold id="flat" name="Flat pattern" />`);
  assert.match(late.result.errors.flat ?? "", /Rib is formed after the bend Lip/);

  const deep = await build(`${PLATE}${sketchLine("rib", "top", [-40, 0], [40, 0])}
    <sheetForm id="bead" name="Rib" kind="bead" sketch="rib" width={8} depth={5} />`);
  assert.match(deep.result.errors.bead ?? "", /more than half its width/);
});
