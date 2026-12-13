// PAINT AND PHOTO DOCUMENTS IN PYTHON AND IN RUST, EDITED WITH THE BITMAP EDITOR'S OWN GESTURES — golden rewrites of
// the shipped `Sketch.paint.py|.rs` and `Harbour.img.py|.rs` (working/home+user-commandagi+examples/2d/code) through the one write-back the TSX
// uses. Each case runs the file as the sandbox does, edits the graph the way the editor does, writes the edit back in
// the file's language, and checks the smallest change and the round trip. The refusal is the named case: a computed
// attribute.
//
// Run:  cd packages/applets/paint && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { addFilter, addLayer, addStroke, moveLayer, patchLayer, removeLayer, stackLayers } from "./document";
import * as photo from "./photo/document";
import { stackMeaning, writeBackStack, type StackKind } from "./code-source";
import { addShapeLayer, cropPainting, moveContent, paintBucket } from "./edit";

after(closeLanguages);

const STROKE = {
  points: [
    { x: 10, y: 20, pressure: 0.5, t: 0 },
    { x: 30.25, y: 40, pressure: 0.75, t: 16 },
  ],
  brush: { kind: "round" as const, size: 8, opacity: 1, flow: 1, spacing: 0.3, jitter: 0 },
  color: [1, 0, 0, 1] as [number, number, number, number],
};

const LANGUAGES = [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];

for (const { lang, skip: noToolchain } of LANGUAGES) {
  const twin = (file: string) => {
    const path = repo(`working/home+user-commandagi+examples/2d/code/${file}`);
    const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
    return { file, skip, text: skip ? "" : readFileSync(path, "utf8") };
  };
  // A new Rust element is written with its children parameter only when the twod signatures say which tags hold children.
  const sketch = twin(`Sketch.paint.${lang}`);
  const harbour = twin(`Harbour.img.${lang}`);
  const run = async (file: string, text: string): Promise<OpGraph> => (await runCode(file, text)).graph;
  const writeBack = async (file: string, text: string, kind: StackKind, name: string, edit: (g: OpGraph) => OpGraph) => {
    const before = await run(file, text);
    const next = edit(before);
    return { r: writeBackStack(text, kind, before, next, name, new Set(), { language: lang }), next };
  };
  const written = async (file: string, text: string, kind: StackKind, name: string, edit: (g: OpGraph) => OpGraph): Promise<string> => {
    const { r, next } = await writeBack(file, text, kind, name, edit);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(stackMeaning(await run(file, r.text), kind), stackMeaning(next, kind), "the written file declares the edited document");
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const attr = (name: string, v: string | number) => (lang === "py" ? `${name}=${v}` : `.${name}(${v})`);
  const slotNamed = (g: OpGraph, name: string) => stackLayers(g).find((id) => g.nodes[id]!.inputs.name === name)!;
  const paint = (edit: (g: OpGraph) => OpGraph) => written(sketch.file, sketch.text, "paint", "Sketch", edit);
  const img = (edit: (g: OpGraph) => OpGraph) => written(harbour.file, harbour.text, "photo", "Harbour", edit);

  test(`${sketch.file}: opacity on the stack slot rewrites the layer's literal; blend is a new attribute`, { skip: sketch.skip }, async () => {
    const faded = await paint((g) => patchLayer(g, slotNamed(g, "Ink"), { opacity: 0.4 }));
    assert.equal(faded, replaced(sketch.text, attr("opacity", 0.9), attr("opacity", 0.4)));
    const multiplied = await paint((g) => patchLayer(g, slotNamed(g, "Ink"), { blend: "multiply" }));
    assert.match(multiplied, lang === "py" ? /blend="multiply"/ : /\.attr\("blend", "multiply"\)/);
  });

  test(`${sketch.file}: a stroke on a layer is a new stroke in it; a new layer goes on top`, { skip: sketch.skip }, async () => {
    const stroked = await paint((g) => addStroke(g, slotNamed(g, "Ink"), STROKE).graph);
    assert.match(stroked.replace(/\s+/g, " "), lang === "py" ? /stroke\( points=\[\[10, 20, 0.5, 0\], \[30.25, 40, 0.75, 16\]\]/ : /stroke\(\[\]\) ?\.points\(\[\[10(\.0)?, 20(\.0)?, 0.5, 0(\.0)?\], \[30.25, 40(\.0)?, 0.75, 16(\.0)?\]\]\)/);
    const layered = await paint((g) => addLayer(g, { name: "Wash", width: 480, height: 320 }).graph);
    assert.ok(layered.indexOf('"Wash"') > layered.indexOf('"Ink"'), "on top: after Ink");
  });

  test(`${sketch.file}: reordering and removing layers move and remove their elements`, { skip: sketch.skip }, async () => {
    const moved = await paint((g) => moveLayer(g, slotNamed(g, "Paper"), 1));
    assert.ok(moved.indexOf('"Ink"') < moved.indexOf('"Paper"'), moved);
    const removed = await paint((g) => removeLayer(g, slotNamed(g, "Paper")));
    assert.ok(!removed.includes('"Paper"'), removed);
    assert.equal(removed.split("\n").length, sketch.text.split("\n").length - 1, "one line goes");
  });

  test(`${sketch.file}: a bucket in a wand's selection, a moved layer, a shape layer and a crop are written in the file's language`, { skip: sketch.skip }, async () => {
    const filled = await paint((g) => paintBucket(g, slotNamed(g, "Ink"), { x: 40, y: 30, tolerance: 32, color: [0, 0.5, 1, 1], selection: [{ wand: [40, 30], contiguous: false }] }).graph);
    assert.match(filled.replace(/\s+/g, " "), lang === "py" ? /bucket\( ?x=40, y=30, tolerance=32, color=\[0, 0.5, 1, 1\], selection=\[\{"wand": \[40, 30\], "contiguous": False\}\]/ : /bucket\(\) ?\.x\(40\) ?\.y\(30\)/);
    const moved = await paint((g) => moveContent(g, slotNamed(g, "Ink"), 12, -4).graph);
    assert.match(moved.replace(/\s+/g, " "), lang === "py" ? /move\(dx=12, dy=-4\)/ : /move_\(\) ?\.attr\("dx", 12\) ?\.attr\("dy", -4\)/);
    const shaped = await paint((g) => addShapeLayer(g, { shape: "ellipse", x: 10, y: 10, w: 80, h: 40, fill: [1, 0, 0, 1] }, "Ellipse 1").graph);
    assert.ok(shaped.indexOf('"Ellipse 1"') > shaped.indexOf('"Ink"'), "on top: after Ink");
    const cropped = await paint((g) => cropPainting(g, { x: 5, y: 5, width: 200, height: 150 }));
    assert.match(cropped, lang === "py" ? /width=200/ : /\.width\(200\)/);
  });

  test(`${sketch.file}: a filter on a painted layer is its element after the layer's strokes; a stroke after it is written after it`, { skip: sketch.skip }, async () => {
    const blurred = await paint((g) => addFilter(g, slotNamed(g, "Ink"), { type: "gaussianBlur", radius: 4 }).graph);
    assert.match(blurred.replace(/\s+/g, " "), lang === "py" ? /gaussianBlur\(radius=4\)/ : /gaussian_blur\(\[\]\) ?\.attr\("radius", 4\)/);
    const painted = await written(sketch.file, blurred, "paint", "Sketch", (g) => addStroke(g, slotNamed(g, "Ink"), STROKE).graph);
    assert.ok(painted.lastIndexOf("stroke(") > painted.indexOf(lang === "py" ? "gaussianBlur(" : "gaussian_blur("), "the new stroke is after the filter");
  });

  test(`${sketch.file}: a computed opacity is refused by name`, { skip: sketch.skip }, async () => {
    const computed = replaced(sketch.text, attr("opacity", 0.9), attr("opacity", lang === "py" ? "0.3 * 3" : "0.3 * 3.0"));
    const { r } = await writeBack(sketch.file, computed, "paint", "Sketch", (g) => patchLayer(g, slotNamed(g, "Ink"), { opacity: 0.5 }));
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /Ink's opacity is computed by `0.3 \* 3(\.0)?` in line \d+; change it in the code/);
  });

  test(`${harbour.file}: a slider rewrites one literal; a new adjustment is a new element, its name imported`, { skip: harbour.skip }, async () => {
    const exposure = (g: OpGraph) => photo.stackLayers(g).find((id) => g.nodes[id]!.type === "photo.adjust" && (g.nodes[id]!.inputs.adjustment as { type: string }).type === "exposure")!;
    const brighter = await img((g) => photo.setAdjustment(g, exposure(g), { type: "exposure", ev: 0.8, offset: 0, gamma: 1 }));
    assert.equal(brighter, replaced(harbour.text, attr("ev", 0.35), attr("ev", 0.8)));
    const levels = await img((g) => photo.addAdjustmentLayer(g, "levels", { name: "Levels" }).graph);
    assert.match(levels, lang === "py" ? /^from commandagi\.design\.twod import .*\blevels\b/m : /\blevels\(\[\]\)/);
    assert.ok(levels.indexOf('"Levels"') > levels.indexOf('"Mood"'), "on top: after Mood");
  });

  test(`${harbour.file}: a filter goes on its raster after the one there; removing a layer takes its line out`, { skip: harbour.skip }, async () => {
    const sharpened = await img((g) => photo.addFilter(g, photo.stackLayers(g)[0]!, "sharpen").graph);
    assert.match(sharpened.replace(/\s+/g, " "), lang === "py" ? /gaussianBlur\(radius=0.5\), sharpen\(/ : /gaussian_blur\(\[\]\)\.radius\(0.5\), sharpen\(/);
    if (lang === "py") assert.match(sharpened, /^from commandagi\.design\.twod import .*\bsharpen\b/m);
    const mood = (g: OpGraph) => photo.stackLayers(g).find((id) => g.nodes[id]!.inputs.name === "Mood")!;
    const removed = await img((g) => photo.removeLayer(g, mood(g)));
    assert.ok(!removed.includes('"Mood"'), removed);
    assert.equal(removed.split("\n").length, harbour.text.split("\n").length - 1, "one line goes");
  });
}
