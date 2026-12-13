// The drawing's operations that the editor's panels, the palette and the agent's tools all run (operate.ts), each on a
// drawing in code and written back into it: the result is read from the code, as a person and an agent read it.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/operate.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { decodePng, encodePng, encodeWebp, getSample, surfaceFromBytes } from "@commandagi/2d-core/image";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { NODE_ASSET_PARAM } from "@commandagi/document/package";
import { checkParams, initialParams } from "@commandagi/appkit-ui/operations/define";
import { compositeId, decodeRasters, drawDescriptor, evaluateDrawGraph, linksOf } from "./graph/index.js";
import { drawingMeaning, emptyDrawing, writeBackDrawing } from "./code-source.js";
import { drawOperation, type DrawOperationContext } from "./operations.js";
import { addShape, listLayers } from "./ui/graphdoc.js";
import { renderPageSvg } from "./ui/render.js";

const POSTER = readFileSync(new URL("../../../../working/home+user-commandagi+examples/2d/code/Poster.draw.tsx", import.meta.url), "utf8");
const run = (text: string, path = "Poster.draw.tsx"): OpGraph => (text.trim() ? runCodeSource({ path, source: text, inputs: {} }).graph : emptyDrawing("Poster"));

/** Run one operation on the drawing `text` declares, as its panel would (defaults, then `values`); → the new text. */
async function applied(text: string, id: string, values: (g: OpGraph) => Record<string, unknown>, others: Record<string, string> = {}): Promise<string> {
  const before = run(text);
  let after = before;
  const ctx: DrawOperationContext = {
    graph: () => after,
    evaluate: (comp) => evaluateDrawGraph(after, { compositeId: comp }),
    geometry: {} as never,
    commit: (g) => void (after = g),
    selection: () => [],
    activePage: () => 0,
    exportPages: () => assert.fail("no export here"),
    openDrawing: async (ref) => {
      if (!ref.path || !(ref.path in others)) throw new Error(`no file ${ref.path}`);
      return { graph: run(others[ref.path]!, ref.path) };
    },
  };
  const op = drawOperation(id)!;
  const { params, issues } = checkParams(op, { ...initialParams(op, ctx), ...values(before) });
  assert.deepEqual(issues, []);
  await op.run(params, ctx);
  const r = writeBackDrawing(text, before, after, "Poster");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(drawingMeaning(run(r.text)), drawingMeaning(after), "the written file declares the edited drawing");
  return r.text;
}
const idOf = (g: OpGraph, type: string, where: (inputs: Record<string, unknown>) => boolean = () => true) => Object.values(g.nodes).find((n) => n.type === type && where(n.inputs))!.id;

test("Align: to the box around the objects, or to the artboard; one object alone aligns to its artboard", async () => {
  const two = (g: OpGraph) => [idOf(g, "rect", (i) => i.w === 420), idOf(g, "ellipse")];
  // The title block (x 60..480) and the sun (x 530..710): right edges meet at 710.
  const right = await applied(POSTER, "align", (g) => ({ nodes: two(g), edge: "right" }));
  assert.match(right, /<rect x=\{290\} y=\{60\} w=\{420\}/);
  assert.match(right, /<ellipse cx=\{620\} cy=\{180\}/, "the sun was already there");
  const board = await applied(POSTER, "align", (g) => ({ nodes: two(g), edge: "left", to: "artboard" }));
  assert.match(board, /<rect x=\{0\} y=\{60\} w=\{420\}/);
  assert.match(board, /<ellipse cx=\{90\} cy=\{180\}/);
  const alone = await applied(POSTER, "align", (g) => ({ nodes: [idOf(g, "ellipse")], edge: "top" }));
  assert.match(alone, /<ellipse cx=\{620\} cy=\{90\}/, "its own box is no target: the artboard is");
});

test("Insert drawing: a copy of the other drawing's first artboard as one new layer, a group per layer, images named from this folder", async () => {
  const BADGE = `export default () => (
  <drawing name="Badge" width={200} height={100} background="#ffffff">
    <layer name="Mark">
      <rect x={10} y={10} w={80} h={80} fill="#ef4444" />
      <image src="logo.png" x={100} y={10} w={80} h={80} />
    </layer>
    <layer name="Rule">
      <path d="M 0 95 L 200 95" strokeColor="#111827" strokeWidth={2} />
    </layer>
    <artboard name="Back" width={200} height={100}>
      <layer name="Other side">
        <ellipse cx={100} cy={50} rx={40} ry={40} fill="#22c55e" />
      </layer>
    </artboard>
  </drawing>
);
`;
  const text = await applied(POSTER, "insertDrawing", () => ({ drawing: "parts/Badge.draw.tsx" }), { "parts/Badge.draw.tsx": BADGE });
  const g = run(text);
  assert.deepEqual(listLayers(g).map((l) => l.inputs.name), ["Badge", "Artwork", "Background"], "on top, named after the file");
  const layer = text.slice(text.indexOf('<layer name="Badge"'));
  assert.deepEqual([...layer.matchAll(/<group name="(\w+)">/g)].map((m) => m[1]), ["Mark", "Rule"], "one group per layer of the badge, bottom first");
  assert.match(layer, /<rect x=\{10\} y=\{10\} w=\{80\} h=\{80\} fill="#ef4444" \/>/);
  assert.match(layer, /<image src="parts\/logo\.png" /, "the image is named from this drawing's folder");
  assert.doesNotMatch(text, /22c55e|Other side|#ffffff/, "neither the badge's other artboard nor its page");
  assert.equal(text.match(/<drawing /g)?.length, 1);

  await assert.rejects(applied(POSTER, "insertDrawing", () => ({ drawing: "Missing.draw.tsx" })), /no file Missing\.draw\.tsx/);
});

test("Insert drawing as a link: one <link> that names the file in a new layer; nothing of the file is copied; a missing file is refused", async () => {
  const BADGE = `export default () => (
  <drawing name="Badge" width={200} height={100}>
    <layer name="Mark">
      <rect x={10} y={10} w={80} h={80} fill="#ef4444" />
    </layer>
  </drawing>
);
`;
  const op = drawOperation("insertDrawing")!;
  assert.deepEqual((op.params.properties!.mode as { enum: string[]; default: string }).enum, ["copy", "link"]);
  assert.equal((op.params.properties!.mode as { default: string }).default, "copy");
  const text = await applied(POSTER, "insertDrawing", () => ({ drawing: "parts/Badge.draw.tsx", mode: "link" }), { "parts/Badge.draw.tsx": BADGE });
  assert.match(text, /<layer name="Badge"[^>]*>\n\s+<link label="Badge" src="parts\/Badge\.draw\.tsx" \/>\n\s+<\/layer>/);
  assert.doesNotMatch(text, /ef4444|name="Mark"/, "the badge's shapes stay in its own file");
  const g = run(text);
  assert.deepEqual(listLayers(g).map((l) => l.inputs.name), ["Badge", "Artwork", "Background"]);
  assert.deepEqual(linksOf(g).map((l) => [l.src, l.ref]), [["parts/Badge.draw.tsx", { path: "parts/Badge.draw.tsx" }]]);
  await assert.rejects(applied(POSTER, "insertDrawing", () => ({ drawing: "Missing.draw.tsx", mode: "link" })), /no file Missing\.draw\.tsx/);
});

test("the pixels of a drawing's images, decoded without a canvas, are in its SVG as the editor's export has them", () => {
  // Red, green / blue, half-transparent white.
  const png = encodePng(surfaceFromBytes(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]), 2, 2, drawDescriptor(2, 2)));
  const base = run(POSTER);
  const layer = listLayers(base).find((l) => l.inputs.name === "Artwork")!.id;
  const file = (name: string) => ({ [NODE_ASSET_PARAM]: { kind: "file", $file: name, mime: "image/png" } });
  const a = addShape(base, layer, "image", { x: 10, y: 20, w: 40, h: 40, ...file("dots.png") }, { x: 60, y: 60 });
  const b = addShape(a.graph, layer, "image", { x: 100, y: 20, w: 40, h: 40, ...file("broken.png") }, { x: 60, y: 60 });
  const { rasters, undecoded } = decodeRasters(b.graph, { [a.id]: { bytes: png }, [b.id]: { bytes: new Uint8Array([1, 2, 3]), mime: "image/webp" } });
  assert.deepEqual(undecoded, [{ node: b.id, reason: "image/webp is not decoded here (PNG, baseline JPEG, lossless WebP and GIF (its first frame) are)" }]);

  const without = renderPageSvg(b.graph, compositeId(b.graph)).svg;
  assert.doesNotMatch(without, /<image/, "with no pixels given, the SVG has no image");
  const { svg, report } = renderPageSvg(b.graph, compositeId(b.graph), rasters);
  const uri = /<image[^>]* href="data:image\/png;base64,([^"]+)"/.exec(svg);
  assert.ok(uri, "the image is embedded");
  const back = decodePng(new Uint8Array(Buffer.from(uri[1]!, "base64")), drawDescriptor(2, 2));
  assert.deepEqual([getSample(back, 0, 0), getSample(back, 1, 0), getSample(back, 0, 1)].map((s) => s.map((v) => Math.round(v * 255))), [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
  assert.equal(Math.round(getSample(back, 1, 1)[3]! * 255), 128, "alpha is kept");
  assert.ok(report.degradations.some((d) => d.code === "asset-unresolved"), "the image that did not decode is named, not drawn");
});

// Files written by other tools (libwebp, ImageMagick, PIL: packages/domain/2d-core/image/codec/fixtures), read here as
// the api Worker's SVG export reads the images a drawing names.
test("an interlaced PNG, a GIF and a lossless WebP a drawing names are decoded into its SVG; a lossy WebP is named, not drawn", () => {
  const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../domain/2d-core/image/codec/fixtures/${name}`, import.meta.url)));
  const base = run(POSTER);
  const layer = listLayers(base).find((l) => l.inputs.name === "Artwork")!.id;
  let g = base;
  const ids: Record<string, string> = {};
  for (const name of ["adam7-rgba8.png", "plain.gif", "photo.webp", "lossy.webp"]) {
    const added = addShape(g, layer, "image", { x: 10, y: 20, w: 40, h: 40, [NODE_ASSET_PARAM]: { kind: "file", $file: name } }, { x: 60, y: 60 });
    g = added.graph;
    ids[name] = added.id;
  }
  const { rasters, undecoded } = decodeRasters(g, Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, { bytes: fixture(name) }])));
  assert.deepEqual(undecoded, [{ node: ids["lossy.webp"], reason: "lossy WebP (VP8) is not decoded here" }]);
  for (const name of ["adam7-rgba8.png", "plain.gif", "photo.webp"]) {
    const expected = fixture(`${name}.rgba`);
    const { width, height } = rasters[ids[name]!]!.surface.descriptor.extent;
    assert.equal(width * height * 4, expected.length, name);
    // Opaque pixels are the other tool's exactly (a GIF's transparent pixels keep no colour here).
    const at = [0, Math.floor((width * height) / 2), width * height - 1].filter((i) => expected[i * 4 + 3] === 255);
    for (const i of at) assert.deepEqual(getSample(rasters[ids[name]!]!.surface, i % width, Math.floor(i / width)).map((v) => Math.round(v * 255)), Array.from(expected.slice(i * 4, i * 4 + 4)), `${name} pixel ${i}`);
  }
  const { svg } = renderPageSvg(g, compositeId(g), rasters);
  assert.equal(svg.match(/<image/g)?.length, 3, "the three decoded images are in the SVG");
  // What the Worker's WebP export writes is what it reads.
  const again = decodeRasters(g, { [ids["photo.webp"]!]: { bytes: encodeWebp(rasters[ids["photo.webp"]!]!.surface) } }).rasters[ids["photo.webp"]!]!;
  assert.deepEqual(Array.from(again.surface.data as Float32Array), Array.from(rasters[ids["photo.webp"]!]!.surface.data as Float32Array));
});
