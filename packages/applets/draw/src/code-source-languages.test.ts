// A DRAWING IN PYTHON AND IN RUST, EDITED WITH THE DRAW EDITOR'S OWN GESTURES — golden rewrites of the shipped
// `Poster.draw.py` and `Poster.draw.rs` (working/home+user-commandagi+examples/2d/code) through the one write-back the TSX uses. Each case runs
// the file as the sandbox does (Pyodide; the local host's Rust compile), edits the graph the way the editor does,
// writes the edit back in the file's language, and checks the new text is the old one with the smallest change and
// that it runs to the edited drawing (the round trip). The refusal is the named case: a computed attribute.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { addShape, expandCompound, groupNodes, layerChildIds, listLayers, makeCompound, removeSubtree, resizePage, snapshotParams, transformSubtree, translateAff } from "./ui/graphdoc.js";
import { addPage, ellipseParams, evaluateDrawGraph, listPages, removePage, rectParams } from "./graph/document.js";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import { installGeometryKernel } from "./graph/context.js";
import { roundSubpath } from "./operate.js";
import { drawingMeaning, writeBackDrawing } from "./code-source.js";
import { appendChannel } from "@commandagi/document/graph";
import { linkNode } from "./graph/link.js";
import { editSketchNode } from "./graph/sketch-edit.js";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Poster.draw.py", skip: skipPython },
  { lang: "rs" as const, file: "Poster.draw.rs", skip: skipRust },
];

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/2d/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const POSTER = skip ? "" : readFileSync(path, "utf8");
  const run = async (text: string): Promise<OpGraph> => (await runCode(file, text)).graph;
  const written = async (text: string, edit: (g: OpGraph) => OpGraph): Promise<string> => {
    const before = await run(text);
    const next = edit(before);
    const r = writeBackDrawing(text, before, next, "Poster", { language: lang });
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(drawingMeaning(await run(r.text)), drawingMeaning(next), "the written file declares the edited drawing");
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const layer = (g: OpGraph, name: string) => listLayers(g).find((l) => l.inputs.name === name)!.id;
  const child = (g: OpGraph, layerName: string, type: string) => layerChildIds(g, layer(g, layerName)).find((id) => g.nodes[id]!.type === type)!;
  const rectOf = (g: OpGraph) => layerChildIds(g, layer(g, "Artwork")).find((id) => g.nodes[id]!.inputs.w === 420)!;
  const move = (id: (g: OpGraph) => string, dx: number, dy: number) => (g: OpGraph) => transformSubtree(g, id(g), translateAff(dx, dy), snapshotParams(g, id(g)));
  const x = (n: number) => (lang === "py" ? `x=${n}` : `.x(${n})`);
  const y = (n: number) => (lang === "py" ? `y=${n}` : `.y(${n})`);
  const sep = lang === "py" ? ", " : "";

  test(`${file}: a drag rewrites the position literals and nothing else`, { skip }, async () => {
    assert.equal(await written(POSTER, move(rectOf, 15, -20)), replaced(POSTER, `${x(60)}${sep}${y(60)}`, `${x(75)}${sep}${y(40)}`));
  });

  test(`${file}: a new rectangle is a new element after the layer's last, its name imported; Delete removes it`, { skip }, async () => {
    const added = await written(POSTER, (g) => addShape(g, layer(g, "Artwork"), "rect", rectParams(100, 300, 50, 40, { fill: "#cccccc" }), { x: 60, y: 60 }).graph);
    const flat = added.replace(/\s+/g, " ");
    assert.match(flat, lang === "py" ? /name="Sun", \), rect\(x=100, y=300, w=50, h=40, rx=0, fill="#cccccc"\), name="Artwork"/ : /\.name\("Sun"\), rect\(\)\.x\(100\)\.y\(300\)\.w\(50\)\.h\(40\)\.rx\(0\)\.fill\("#cccccc"\), \]\)/);
    const removed = await written(POSTER, (g) => removeSubtree(g, child(g, "Artwork", "text")));
    assert.ok(!removed.includes("Open studio"), removed);
    assert.equal(removed.split("\n").length, POSTER.split("\n").length - 1, "one line goes");
  });

  test(`${file}: Group moves the chosen shapes into a new group as they were written`, { skip }, async () => {
    const grouped = await written(POSTER, (g) => groupNodes(g, [child(g, "Artwork", "rect"), child(g, "Artwork", "text")], "Title")!.graph);
    assert.match(grouped, lang === "py" ? /group\(\n\s+rect\(x=60, y=60/ : /group\(\[\n\s+rect\(\)\.x\(60\)\.y\(60\)/);
  });

  test(`${file}: Pathfinder writes a compound around the shapes as they were written; Expand writes one path`, { skip }, async (t) => {
    installGeometryKernel(registerClipperKernel(builtinGeometryOperators()));
    t.after(() => installGeometryKernel(null));
    const compounded = await written(POSTER, (g) => {
      const disc = addShape(g, layer(g, "Artwork"), "ellipse", ellipseParams(480, 200, 60, 60, { fill: "#f59e0b" }), { x: 60, y: 60 });
      return makeCompound(disc.graph, [rectOf(disc.graph), disc.id], "minus")!.graph;
    });
    // A Rust file that never called `.op(…)` gets `.attr("op", …)`, which compiles either way.
    assert.match(
      compounded.replace(/\s+/g, " "),
      lang === "py"
        ? /compound\( rect\(x=60, y=60, w=420, h=140, rx=12, fill="#0f172a"\), ellipse\(cx=480, cy=200, rx=60, ry=60, fill="#f59e0b"\), op="minus", ?\)/
        : /compound\(\[ rect\(\)\.x\(60\)\.y\(60\)\.w\(420\)\.h\(140\)\.rx\(12\)\.fill\("#0f172a"\), ellipse\(\)\.cx\(480\)\.cy\(200\)\.rx\(60\)\.ry\(60\)\.fill\("#f59e0b"\), \]\) ?\.attr\("op", "minus"\)/,
    );
    const expanded = await written(compounded, (g) => {
      const id = layerChildIds(g, layer(g, "Artwork")).find((c) => g.nodes[c]!.type === "compound")!;
      return expandCompound(g, evaluateDrawGraph(g), id, roundSubpath)!.graph;
    });
    assert.doesNotMatch(expanded, /compound\(|ellipse\(cx=480|cx\(480\)/);
    assert.match(expanded, /path\(/);
  });

  test(`${file}: an added artboard is written after the drawing's layers; resize and delete rewrite it`, { skip }, async () => {
    const added = await written(POSTER, (g) => addPage(g, { name: "Back", width: 400, height: 300 }).graph);
    const flat = added.replace(/\s+/g, " ");
    assert.match(flat, lang === "py" ? /name="Artwork", \), artboard\(name="Back", width=400, height=300, background="#ffffff"\), name="Poster"/ : /\.name\("Artwork"\), artboard\(\[\]\)\.name\("Back"\)\.width\(400\)\.height\(300\)\.background\("#ffffff"\), \]\)/);
    const back = (g: OpGraph) => listPages(g)[1]!.compositeId;
    const resized = await written(added, (g) => resizePage(g, back(g), 500, 300));
    assert.equal(resized, replaced(added, lang === "py" ? "width=400" : ".width(400)", lang === "py" ? "width=500" : ".width(500)"));
    // Python keeps the name it imported.
    const removed = await written(resized, (g) => removePage(g, listPages(g)[1]!.id));
    assert.equal(removed.replace("import artboard, ", "import "), POSTER);
  });

  test(`${file}: a link to another drawing is one new element that names the file, its values as data`, { skip }, async () => {
    const linked = await written(POSTER, (g) => {
      const made = linkNode("badge-link", `parts/Badge.draw.${lang}`, { x: 40, y: 60 });
      const node = { ...made, inputs: { ...made.inputs, inputs: { size: 44 } } };
      return appendChannel({ ...g, nodes: { ...g.nodes, [node.id]: node } }, node.id, "out", layer(g, "Artwork"), "children");
    });
    assert.match(linked.replace(/\s+/g, " "), lang === "py" ? /link\(label="Badge", src="parts\/Badge\.draw\.py", x=40, y=60, inputs=\{"size": 44\}\)/ : /link\(\) ?\.attr\("label", "Badge"\) ?\.attr\("src", "parts\/Badge\.draw\.rs"\) ?\.x\(40\) ?\.y\(60\) ?\.attr\("inputs", json\(r#"\{"size":44\}"#\)\)/);
  });

  test(`${file}: a constrained sketch runs to the same sketch, and an edit to a point rewrites its own data`, { skip }, async () => {
    const sketchOf = (g: OpGraph) => Object.values(g.nodes).find((n) => n.type === "sketch")!;
    const added = await written(POSTER, (g) =>
      editSketchNode(g, { create: { x: 40, y: 60, unit: "mm" }, edit: { add: [{ kind: "rect", x: 0, y: 0, w: 40, h: 20 }] } }).graph);
    assert.match(added, lang === "py" ? /sketch\(\n\s+sketch=\{"points"/ : /sketch\(\)\n\s+\.attr\("sketch", json\(r#"/);
    const moved = await written(added, (g) => {
      const id = sketchOf(g).id;
      const point = Object.keys((g.nodes[id]!.inputs.sketch as { points: Record<string, unknown> }).points)[0]!;
      return editSketchNode(g, { nodeId: id, edit: { set: [{ id: point, x: 12.5 }] } }).graph;
    });
    assert.match(moved, /12\.5/);
    const lines = (t: string) => t.split("\n").length;
    assert.equal(lines(moved), lines(added), "one attribute's text changes; no line comes or goes");
  });

  test(`${file}: a computed position is refused by name`, { skip }, async () => {
    const computed = replaced(POSTER, x(60), lang === "py" ? "x=30 * 2" : ".x(30 * 2)");
    const before = await run(computed);
    const r = writeBackDrawing(computed, before, move(rectOf, 5, 0)(before), "Poster", { language: lang });
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /x is computed by `30 \* 2` in line \d+; change it in the code/);
  });

  // A file may call the vocabulary through another name (`from … import rect as r`): its edits go through that name,
  // and the file imports nothing more. Rust's `use …::rect as r;` is the same engine path but has no test here yet.
  if (lang === "py")
    test(`${file}: a file that imports the vocabulary under other names is edited through them`, { skip }, async () => {
      const alias = (name: string) => `z_${name}`;
      const line = POSTER.split("\n").find((l) => l.startsWith("from commandagi.design.twod import "))!;
      const names = line.slice("from commandagi.design.twod import ".length).split(",").map((n) => n.trim());
      const imports = `from commandagi.design.twod import ${names.map((n) => `${n} as ${alias(n)}`).join(", ")}`;
      const body = POSTER.slice(POSTER.indexOf(line) + line.length).replace(new RegExp(`(?<![\\w.])(${names.join("|")})\\(`, "g"), (_all, n: string) => `${alias(n)}(`);
      const ALIASED = `${POSTER.slice(0, POSTER.indexOf(line))}${imports}${body}`;
      const before = await run(ALIASED);
      const next = addShape(before, layer(before, "Artwork"), "rect", rectParams(100, 300, 50, 40, { fill: "#cccccc" }), { x: 60, y: 60 }).graph;
      const r = writeBackDrawing(ALIASED, before, next, "Poster", { language: lang });
      if (r.kind !== "ok") assert.fail(r.reason);
      assert.match(r.text.replace(/\s+/g, " "), /z_rect\(x=100, y=300, w=50, h=40/, "the new shape is a call of the name the file uses");
      assert.equal(r.text.split(imports).length, 2, "the file's import line is as it was");
      assert.equal(drawingMeaning(await run(r.text)), drawingMeaning(next), "the written file declares the edited drawing");
    });
}
