// A LINK TO ANOTHER DRAWING, FROM THE CODE TO THE PICTURE. Each case is code files in a folder: the drawing shown
// names others with `<link>`; the files run through the sandbox's runner (the SDK reads the `<link>`), the links are
// loaded (`prepareLinks`) and the page is rendered by the reference backend and exported as SVG, as the editor, the api
// Worker and the rasterizer do. Checked on the pixels and the SVG: the linked artboard is placed at the link's x and y
// and clipped to its page, a link gives values to the linked drawing's parameters, a link inside a linked drawing
// names its file from that drawing's folder, a file that is not there draws nothing and is named, two drawings that
// link each other stop, and the picture stays vector.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/graph/link.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSample, type Surface2D } from "@commandagi/2d-core/image";
import type { OpGraph } from "@commandagi/document/graph";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { runCodeSource } from "@commandagi/document/code/runner";
import { writeBackDrawing, drawingMeaning } from "../code-source.js";
import { snapshotParams, transformSubtree, translateAff } from "../ui/graphdoc.js";
import { renderPageSurface, renderPageSvg } from "../ui/render.js";
import { createDrawCtx } from "./context.js";
import { compositeId, drawMeta, evaluateDrawGraph } from "./document.js";
import { fromFolderOf, isLink, linkOf, loaderOf, prepareLinks, type LinkLoader, type LinkedFile } from "./link.js";
import { drawRegistry } from "./ops.js";

const BADGE = `export const params = { size: { default: 20, min: 4, max: 200, unit: "px" } };

export default ({ size }) => (
  <drawing name="Badge" width={60} height={60} background="#ffffff">
    <layer name="Mark">
      <rect x={10} y={10} w={size} h={size} fill="#ff0000" />
      <link src="../shared/Dot.draw.tsx" x={45} y={45} />
    </layer>
  </drawing>
);
`;
const DOT = `export default () => (
  <drawing name="Dot" width={10} height={10}>
    <layer name="Dot">
      <rect x={0} y={0} w={10} h={10} fill="#0000ff" />
    </layer>
  </drawing>
);
`;
const POSTER = `export default () => (
  <drawing name="Poster" width={300} height={200} background="#00ff00">
    <layer name="Badges">
      <link label="Badge" src="parts/Badge.draw.tsx" x={40} y={30} inputs={{ size: 30 }} />
      <link src="parts/Badge.draw.tsx" x={200} y={30} />
    </layer>
  </drawing>
);
`;
const FILES: Record<string, string> = { "Poster.draw.tsx": POSTER, "parts/Badge.draw.tsx": BADGE, "shared/Dot.draw.tsx": DOT };

/** A loader over a folder of code files, as the editor's is over the drive: each file run with its link's values. */
function folder(files: Record<string, string>, read: LinkedFile[] = []): LinkLoader {
  return async (ref, inputs, links) => {
    const text = ref.path ? files[ref.path] : undefined;
    if (text === undefined) return undefined;
    const ran = runCodeSource({ path: ref.path!, source: text, inputs });
    const graph = ran.graph as OpGraph;
    read.push({ path: ref.path!, inputs, graph });
    const m = drawMeta(graph);
    return { graph, ctx: createDrawCtx({ width: m.width, height: m.height, resolver: links, registry: drawRegistry }), params: ran.params as never };
  };
}
const shown = (files: Record<string, string>, name = "Poster.draw.tsx") => runCodeSource({ path: name, source: files[name]!, inputs: {} }).graph as OpGraph;
const px = (s: Surface2D, x: number, y: number) => {
  const out: [number, number, number, number] = [0, 0, 0, 0];
  getSample(s, x, y, out);
  return out.map((v) => Math.round(v * 255));
};
const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], WHITE = [255, 255, 255, 255];
const linkIds = (g: OpGraph) => Object.values(g.nodes).filter(isLink).map((n) => n.id);

test("a link shows the linked artboard at its x and y, run with the values the link gives; a link inside it is read from its folder", async () => {
  const g = shown(FILES);
  const links = await prepareLinks(g, folder(FILES));
  assert.deepEqual(links.unread, []);
  const [first, second] = linkIds(g);
  assert.deepEqual(Object.keys(links.loaded).sort(), [first, second].sort());
  assert.deepEqual(links.loaded[first!]!.params, { size: { default: 20, min: 4, max: 200, unit: "px" } }, "the parameters the linked drawing declares");
  const { surface } = renderPageSurface(g, compositeId(g), {}, links.resolver);
  // The first badge at (40, 30), its mark 30 px: red from 10 to 40 of the badge, the badge's own white page around it.
  assert.deepEqual(px(surface, 40 + 25, 30 + 25), RED);
  assert.deepEqual(px(surface, 40 + 35, 30 + 35), RED, "size 30 reaches 40");
  assert.deepEqual(px(surface, 40 + 5, 30 + 5), WHITE, "the linked artboard's own background");
  // The second badge at (200, 30), the default size 20: red from 10 to 30.
  assert.deepEqual(px(surface, 200 + 25, 30 + 25), RED);
  assert.deepEqual(px(surface, 200 + 35, 30 + 35), WHITE, "the default size 20 stops at 30");
  // The dot the badge links (`../shared/Dot.draw.tsx`, from the badge's folder), at (45, 45) of each badge.
  assert.deepEqual(px(surface, 40 + 50, 30 + 50), BLUE);
  assert.deepEqual(px(surface, 200 + 50, 30 + 50), BLUE);
  // Around the badges, the poster.
  assert.deepEqual(px(surface, 120, 100), GREEN);
  assert.deepEqual(px(surface, 40 + 62, 30 + 30), GREEN, "nothing of the badge past its 60 px page");

  // Selection, hit-testing and Move read the frame: the linked artboard's box on this page.
  const bounds = evaluateDrawGraph(g, { resolver: links.resolver }).nodeBounds;
  assert.deepEqual(bounds[first!], { x: 40, y: 30, w: 60, h: 60 });
});

test("the linked artboard is clipped to its page; a link under a <transform> is placed with it", async () => {
  const big = { ...FILES, "Poster.draw.tsx": POSTER.replace("inputs={{ size: 30 }}", "inputs={{ size: 190 }}") };
  const g = shown(big);
  const { surface } = renderPageSurface(g, compositeId(g), {}, (await prepareLinks(g, folder(big))).resolver);
  assert.deepEqual(px(surface, 40 + 58, 30 + 58), RED);
  assert.deepEqual(px(surface, 40 + 63, 30 + 63), GREEN, "the mark is larger than the badge's page: the page cuts it");

  const moved = { ...FILES, "Poster.draw.tsx": POSTER.replace('<link src="parts/Badge.draw.tsx" x={200} y={30} />', '<transform x={-100} y={100}><link src="parts/Badge.draw.tsx" x={200} y={30} /></transform>') };
  const m = shown(moved);
  const out = renderPageSurface(m, compositeId(m), {}, (await prepareLinks(m, folder(moved))).resolver).surface;
  assert.deepEqual(px(out, 100 + 25, 130 + 25), RED, "the badge is drawn where the transform puts it");
  assert.deepEqual(px(out, 200 + 25, 30 + 25), GREEN);
});

test("the picture stays vector: the SVG export holds the linked drawing's shapes, not an image of them", async () => {
  const g = shown(FILES);
  const { svg } = renderPageSvg(g, compositeId(g), {}, (await prepareLinks(g, folder(FILES))).resolver);
  assert.doesNotMatch(svg, /<image/);
  assert.equal(svg.match(/#ff0000|rgb\(255, ?0, ?0\)/gi)?.length, 2, "each badge's mark is a path of the SVG");
  assert.equal(svg.match(/#0000ff|rgb\(0, ?0, ?255\)/gi)?.length, 2, "and the dot each badge links");
});

test("a link whose file is not there draws nothing and is named; two drawings that link each other stop", async () => {
  const files = {
    "Poster.draw.tsx": POSTER.replace("parts/Badge.draw.tsx\" x={200}", "parts/Gone.draw.tsx\" x={200}"),
    "parts/Badge.draw.tsx": BADGE.replace("../shared/Dot.draw.tsx", "../Poster.draw.tsx"),
  };
  const g = shown(files);
  const links = await prepareLinks(g, folder(files));
  const gone = linkIds(g).find((id) => linkOf(g.nodes[id]!).ref?.path === "parts/Gone.draw.tsx")!;
  assert.deepEqual(links.missing, { [gone]: "parts/Gone.draw.tsx" });
  assert.deepEqual(links.unread, ["parts/Gone.draw.tsx"]);
  const { surface } = renderPageSurface(g, compositeId(g), {}, links.resolver);
  assert.deepEqual(px(surface, 40 + 25, 30 + 25), RED, "the badge that is there is drawn");
  assert.deepEqual(px(surface, 200 + 25, 30 + 25), GREEN, "the missing one draws nothing");
  // Without the loaded drawings (a reader that did not load them) every link draws nothing, and nothing throws.
  assert.deepEqual(px(renderPageSurface(g, compositeId(g)).surface, 40 + 25, 30 + 25), GREEN);
});

test("drawings read beforehand give the same picture: what the api Worker sends the rasterizer", async () => {
  const g = shown(FILES);
  const read: LinkedFile[] = [];
  const live = renderPageSurface(g, compositeId(g), {}, (await prepareLinks(g, folder(FILES, read))).resolver).surface;
  assert.deepEqual(read.map((f) => [f.path, f.inputs]), [["parts/Badge.draw.tsx", { size: 30 }], ["shared/Dot.draw.tsx", {}], ["parts/Badge.draw.tsx", {}]]);
  // As JSON, the way they travel.
  const sent = JSON.parse(JSON.stringify(read)) as LinkedFile[];
  const links = await prepareLinks(g, loaderOf(sent, (file, resolver) => createDrawCtx({ width: drawMeta(file.graph).width, height: drawMeta(file.graph).height, resolver, registry: drawRegistry })));
  assert.deepEqual(links.unread, []);
  const again = renderPageSurface(g, compositeId(g), {}, links.resolver).surface;
  assert.deepEqual(Array.from(again.data as Float32Array), Array.from(live.data as Float32Array));
  assert.equal(fromFolderOf("parts/Badge.draw.tsx", "../shared/Dot.draw.tsx"), "shared/Dot.draw.tsx");
  assert.equal(fromFolderOf("parts/Badge.draw.tsx", "logo.png"), "parts/logo.png");
  assert.equal(fromFolderOf("Badge.draw.tsx", "../up/Dot.draw.tsx"), "../up/Dot.draw.tsx");
  assert.equal(fromFolderOf("parts/Badge.draw.tsx", "cloud://home/user-commandagi/global/Dot.draw.tsx"), "cloud://home/user-commandagi/global/Dot.draw.tsx");
});

test("moving a link rewrites its x and y; a parameter's value is its inputs attribute; nothing of the linked drawing is written", () => {
  const before = shown(FILES);
  const [first, second] = linkIds(before);
  const moved = transformSubtree(before, second!, translateAff(-20, 12.5), snapshotParams(before, second!));
  const tuned = setLiterals(moved, first!, { inputs: { size: 44 } });
  const r = writeBackDrawing(POSTER, before, tuned, "Poster");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(
    r.text,
    POSTER.replace("x={200} y={30}", "x={180} y={42.5}").replace("inputs={{ size: 30 }}", "inputs={{ size: 44 }}"),
  );
  assert.equal(drawingMeaning(runCodeSource({ path: "Poster.draw.tsx", source: r.text, inputs: {} }).graph as OpGraph), drawingMeaning(tuned));
});
