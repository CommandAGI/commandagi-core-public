// A VIDEO TRACK ANIMATING A LIVE DRAWING ARTBOARD — the third consumer of `RenderableRef`, after a
// deck slide and a 3D decal.
//
// These assertions are about IDENTITY, STALENESS and TIME, not about pixel fidelity. A video clip
// holds a reference; the artboard stays editable; editing it changes what every frame renders with the
// clip untouched; and the clip's placement moves over time on video's OWN keyframe tracks — the same
// `evaluateTrack` and the same easings that move a title. If any of that stopped being true the
// feature would have quietly become an import with extra steps, which is the one thing it exists to
// avoid.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { defaultDescriptor, getSample, rectOfSize, type Sample } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import type { RenderableRef, SceneRenderable } from "@commandagi/2d-core/2d/scene";
import { appendLayer, createDrawGraph, rectParams } from "@commandagi/app-draw/graph";
import type { OpGraph } from "@commandagi/document/graph";
import { drawRenderableDigest } from "@commandagi/app-draw/renderable";

import { compileRenderableClip, fullFramePlacement } from "./overlay";
import { runCodeSource } from "@commandagi/document/code/runner";
import {
  drawingRenderableResolver,
  renderableCacheKey,
  renderablePlacementAt,
  type RenderableResolver,
} from "./renderableClip";
import { videoArtboardResolver } from "./ui/core/instances";
import { clipOn } from "./artboards";
import { buildRenderPlan } from "./render-plan";
import { graphToProject, projectToGraph } from "./graph";
import { createProject, createRenderableClip, createTrack } from "./project";
import { upsertKeyframe } from "./keyframes";
import type { Clip, Project, RenderableOptions } from "./types";

const W = 400;
const H = 200;

/** A one-page drawing: a square of `color` filling most of a 100×100 artboard. `bytes` stand for its file's bytes,
 *  which the digest is taken of. */
interface Artboard {
  graph: OpGraph;
  bytes: Uint8Array;
}
function makeArtboard(color = "#ff0000"): Artboard {
  let g = createDrawGraph({ width: 100, height: 100, background: "#00000000" });
  g = appendLayer(g, "rect", rectParams(0, 0, 100, 100, { fill: color })).graph;
  return { graph: g, bytes: new TextEncoder().encode(JSON.stringify(g)) };
}

function optionsFor(
  art: Artboard | null,
  locator = "drive://alice/logo.draw.tsx",
): RenderableOptions {
  return {
    ref: {
      locator,
      ...(art ? { digest: drawRenderableDigest(art.bytes) } : {}),
      fileKind: "drawing",
      representation: "auto",
    },
    fit: "fill",
  };
}

/** Render a compiled overlay frame with the deterministic reference backend, and read one pixel. */
function frame(
  opts: RenderableOptions,
  art: Artboard | null,
  placement = fullFramePlacement(W, H),
): { px: (x: number, y: number) => Sample; codes: string[] } {
  const compiled = compileRenderableClip(opts, W, H, placement);
  const { surface, report } = renderSceneToSurface(
    compiled.scene,
    {
      region: rectOfSize(W, H),
      scale: 1,
      target: { ...defaultDescriptor(W, H), sampleFormat: "rgba32f", alphaMode: "straight" },
      policy: DRAFT_POLICY,
    },
    // The INJECTED resolver. Video reads no drawing itself; it is handed a loader of the drawing's graph and
    // `@commandagi/app-draw`'s one resolver turns it into the scene the backend draws inline.
    { image: () => null, renderable: drawingRenderableResolver(() => art?.graph ?? null) },
  );
  const codes = [
    ...report.degradations.map((d) => d.code),
    ...compiled.degradations.map((d) => d.code),
  ];
  return { px: (x, y) => getSample(surface!, x, y), codes };
}

test("a video frame containing the clip renders the SOURCE artboard's content", () => {
  const bytes = makeArtboard("#ff0000");
  const { px, codes } = frame(optionsFor(bytes), bytes);
  const c = px(W / 2, H / 2);
  assert.ok(
    c[0] > 0.9 && c[1] < 0.1,
    `expected the artboard's red on the frame, got ${JSON.stringify(c)}`,
  );
  assert.ok(!codes.includes("renderable-unresolved"), "nothing was unresolved");
});

test("editing the SOURCE changes what the frame renders, with the CLIP unchanged", () => {
  // ONE clip value, rendered against two versions of the source document. The clip is not rewritten
  // between them — that is the whole claim of a reference over an import.
  const opts = optionsFor(null);
  const before = frame(opts, makeArtboard("#ff0000")).px(W / 2, H / 2);
  const after = frame(opts, makeArtboard("#00ff00")).px(W / 2, H / 2);
  assert.ok(before[0] > 0.9 && before[1] < 0.1, "red before");
  assert.ok(after[1] > 0.9 && after[0] < 0.1, "green after — same clip, new source");
});

test("the source's DIGEST is what invalidates a consumer's cached frame", () => {
  const red = makeArtboard("#ff0000");
  const green = makeArtboard("#00ff00");
  const place = fullFramePlacement(W, H);
  const key = (b: Artboard): string => renderableCacheKey(optionsFor(b).ref, "fill", place, W, H);
  assert.equal(key(red), key({ ...red, bytes: red.bytes.slice() }), "the same source bytes are the same cache entry");
  assert.notEqual(key(red), key(green), "a changed source is a different cache entry");
});

test("the clip holds a REF, not a copy — no source content lands in the video document", () => {
  const bytes = makeArtboard("#ff0000");
  const opts = optionsFor(bytes);

  // The compiled frame is ONE node and it is a reference.
  const compiled = compileRenderableClip(opts, W, H);
  assert.equal(compiled.scene.nodes.length, 1);
  assert.equal(compiled.scene.nodes[0]!.kind, "renderable");
  assert.deepEqual(
    (compiled.scene.nodes[0] as SceneRenderable).ref.locator,
    "drive://alice/logo.draw.tsx",
  );

  // And the DOCUMENT holds a locator, a digest and a view — nothing the source could be rebuilt from.
  const project: Project = createProject("ref test");
  const track = createTrack("video", "V1");
  const clip = createRenderableClip(track.id, 0, opts);
  track.clips.push(clip);
  project.tracks.push(track);

  const serialized = JSON.stringify(project);
  assert.ok(serialized.includes("drive://alice/logo.draw.tsx"), "the reference is stored");
  assert.ok(!serialized.includes("#ff0000"), "the artboard's fill is NOT in the video document");
  assert.ok(!serialized.includes('"rect"'), "no shape from the source was copied in");
  assert.deepEqual(Object.keys(clip.renderable!).sort(), ["fit", "ref"]);
  assert.deepEqual(
    Object.keys(clip.renderable!.ref).sort(),
    ["digest", "fileKind", "locator", "representation"],
  );
});

test("the reference survives the OP-GRAPH round trip, and still carries no content", () => {
  // The `.vid.tsx` is the graph, not the flat Project — so "the document stores a ref, not a copy" has to
  // be true of the canonical representation and not only of a JSON snapshot of the projection.
  const project = createProject("round trip");
  const track = createTrack("video", "V1");
  track.clips.push(createRenderableClip(track.id, 0, optionsFor(makeArtboard("#ff0000"))));
  project.tracks.push(track);

  const back = graphToProject(projectToGraph(project, {})).project;
  const clip = back.tracks.find((t) => t.id === track.id)!.clips[0]!;
  assert.equal(clip.kind, "renderable");
  assert.equal(clip.renderable!.ref.locator, "drive://alice/logo.draw.tsx");
  assert.equal(clip.renderable!.fit, "fill");
  assert.ok(!JSON.stringify(back).includes("#ff0000"), "and still no artboard content anywhere");
});

test("a KEYFRAMED placement moves the artboard between frames", () => {
  const bytes = makeArtboard("#ff0000");
  const opts = optionsFor(bytes);
  const clip: Clip = createRenderableClip("trk", 0, opts, 4);
  // Video's OWN timeline: a track on `transform.x`, the same property, easing and evaluator a title
  // uses. Nothing about time is re-implemented for renderables.
  clip.transform.scaleX = 0.25;
  clip.transform.scaleY = 0.5;
  upsertKeyframe(clip, "transform.x", 0, -150, "linear");
  upsertKeyframe(clip, "transform.x", 4, 150, "linear");

  const at0 = renderablePlacementAt(clip, 0, W, H);
  const at2 = renderablePlacementAt(clip, 2, W, H);
  const at4 = renderablePlacementAt(clip, 4, W, H);
  assert.equal(at0.rect.x, 0, "starts at the left");
  assert.equal(at2.rect.x, 150, "the linear midpoint");
  assert.equal(at4.rect.x, 300, "and ends at the right");
  assert.equal(at0.rect.width, W * 0.25, "scaleX sizes the box");
  assert.equal(at0.rect.height, H * 0.5, "scaleY too");

  // The compiled scene carries the moved rect, and the rendered frame actually moves.
  const nodeRect = (t: number): number =>
    (compileRenderableClip(opts, W, H, renderablePlacementAt(clip, t, W, H))
      .scene.nodes[0] as SceneRenderable).rect.x;
  assert.notEqual(nodeRect(0), nodeRect(4));

  const early = frame(opts, bytes, at0);
  const late = frame(opts, bytes, at4);
  assert.ok(early.px(50, H / 2)[0] > 0.9, "the artboard is on the left early on");
  assert.equal(early.px(350, H / 2)[3], 0, "and not on the right");
  assert.ok(late.px(350, H / 2)[0] > 0.9, "on the right by the end");
  assert.equal(late.px(50, H / 2)[3], 0, "and no longer on the left");
});

test("an un-keyframed clip is static, and OPACITY animates the same way", () => {
  const clip: Clip = createRenderableClip("trk", 0, optionsFor(null), 4);
  assert.deepEqual(
    renderablePlacementAt(clip, 0, W, H).rect,
    renderablePlacementAt(clip, 3, W, H).rect,
  );
  upsertKeyframe(clip, "opacity", 0, 0, "linear");
  upsertKeyframe(clip, "opacity", 4, 1, "linear");
  assert.equal(renderablePlacementAt(clip, 0, W, H).opacity, 0);
  assert.equal(renderablePlacementAt(clip, 2, W, H).opacity, 0.5);
  const node = compileRenderableClip(
    optionsFor(null),
    W,
    H,
    renderablePlacementAt(clip, 2, W, H),
  ).scene.nodes[0] as SceneRenderable;
  assert.equal(node.opacity, 0.5);
});

test("a BROKEN reference is reported, not a blank frame", () => {
  // The loader answers null: the link is broken. The backend must say so by name, because a consumer
  // has to be able to tell "this link is broken" from "this artboard is empty".
  const { codes } = frame(optionsFor(null, "drive://missing.draw.tsx"), null);
  assert.ok(
    codes.includes("renderable-unresolved"),
    `expected renderable-unresolved, got ${codes}`,
  );

  // MUST-FAIL CONTROL. The red frame in the first test is red BECAUSE a resolver was injected: with no
  // `renderable` member on the resolver at all, the identical scene reports the identical degradation.
  // Without this the first test could be passing for a reason that has nothing to do with the feature.
  const bytes = makeArtboard("#ff0000");
  const { report } = renderSceneToSurface(
    compileRenderableClip(optionsFor(bytes), W, H).scene,
    {
      region: rectOfSize(W, H),
      scale: 1,
      target: { ...defaultDescriptor(W, H), sampleFormat: "rgba32f", alphaMode: "straight" },
      policy: DRAFT_POLICY,
    },
    { image: () => null },
  );
  assert.ok(report.degradations.some((d) => d.code === "renderable-unresolved"));

  // A clip that names no source at all never reaches the backend, and is reported by the compiler.
  const empty = compileRenderableClip({ ref: { locator: "" }, fit: "contain" }, W, H);
  assert.equal(empty.scene.nodes.length, 0);
  assert.deepEqual(
    empty.degradations.map((d) => d.code),
    ["renderable-locator-missing"],
  );
});

test("the ffmpeg-subset render plan admits it cannot resolve a reference", () => {
  const project = createProject("plan");
  const track = createTrack("video", "V1");
  track.clips.push(createRenderableClip(track.id, 0, optionsFor(makeArtboard())));
  project.tracks.push(track);
  const plan = buildRenderPlan(project);
  const item = plan.unsupported.find((u) => u.feature === "renderableClip");
  assert.ok(item, "the reduced plan names the clip it cannot render");
  assert.ok(item!.detail.includes("drive://alice/logo.draw.tsx"));
});

test("a reference names WHICH artboard, and the view travels with the ref", () => {
  const ref: RenderableRef = { locator: "x.draw.tsx", view: "page-2" };
  const node = compileRenderableClip({ ref, fit: "contain" }, W, H).scene
    .nodes[0] as SceneRenderable;
  assert.equal(node.ref.view, "page-2");
  assert.equal(node.label, "x.draw.tsx#page-2");
  assert.notEqual(
    renderableCacheKey(ref, "contain", fullFramePlacement(W, H), W, H),
    renderableCacheKey({ ...ref, view: "page-3" }, "contain", fullFramePlacement(W, H), W, H),
  );
});

// ── An artboard's inputs and its crop, drawn ─────────────────────────────────────────────────────────────────────────

/** A drawing in code with one parameter: the left half is `left`, the right half blue. */
const SWATCH = `export const params = { left: { default: "#ff0000" } };
export default ({ left }) => (
  <drawing name="Swatch" width={100} height={100}>
    <layer name="Fill">
      <rect x={0} y={0} w={50} h={100} fill={left} />
      <rect x={50} y={0} w={50} h={100} fill="#0000ff" />
    </layer>
  </drawing>
);
`;

/** The editor's artboard resolver over `Swatch.draw.tsx` for these artboards, each drawing run by the SDK as the
 *  sandbox runs it. */
async function swatchResolver(clips: RenderableOptions[]) {
  const project = createProject("artboards");
  const track = createTrack("video", "V1");
  for (const opts of clips) track.clips.push(createRenderableClip(track.id, 0, opts));
  project.tracks.push(track);
  const read = async (p: string) => (p === "Swatch.draw.tsx" ? new TextEncoder().encode(SWATCH) : null);
  const run = async (path: string, source: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path, source, inputs });
  return videoArtboardResolver([projectToGraph(project, {})], read, { run });
}

/** One artboard drawn over the whole frame by the reference backend; a reader of its pixels. */
function drawn(opts: RenderableOptions, resolve: RenderableResolver): (x: number, y: number) => Sample {
  const compiled = compileRenderableClip(opts, W, H);
  const { surface } = renderSceneToSurface(
    compiled.scene,
    { region: rectOfSize(W, H), scale: 1, target: { ...defaultDescriptor(W, H), sampleFormat: "rgba32f", alphaMode: "straight" }, policy: DRAFT_POLICY },
    { image: () => null, renderable: resolve },
  );
  return (x, y) => getSample(surface!, x, y);
}

const swatch = (overrides?: Record<string, unknown>, extra: Partial<RenderableOptions> = {}): RenderableOptions => ({
  ref: { locator: "Swatch.draw.tsx", fileKind: "drawing", representation: "auto", ...(overrides ? { overrides } : {}) },
  fit: "fill",
  ...extra,
});

test("two artboards of one drawing, each with its own inputs, draw two pictures", async () => {
  const own = swatch();
  const green = swatch({ left: "#00ff00" });
  const resolve = await swatchResolver([own, green]);
  assert.deepEqual(resolve.params("Swatch.draw.tsx"), { left: { default: "#ff0000" } }, "the drawing's parameters, for the inspector's fields");
  const a = drawn(own, resolve)(W / 4, H / 2);
  const b = drawn(green, resolve)(W / 4, H / 2);
  assert.ok(a[0] > 0.9 && a[1] < 0.1, `the artboard with no inputs draws the drawing's own red, got ${JSON.stringify(a)}`);
  assert.ok(b[1] > 0.9 && b[0] < 0.1, `the artboard with left="#00ff00" draws green, got ${JSON.stringify(b)}`);
  const p = fullFramePlacement(W, H);
  assert.notEqual(renderableCacheKey(own.ref, "fill", p, W, H), renderableCacheKey(green.ref, "fill", p, W, H), "other inputs are another cached frame");
});

test("an artboard's crop draws only that part of the page, fitted to the clip", async () => {
  // The right half of the page (blue), filled over the whole frame: no red is left anywhere.
  const right = swatch(undefined, { crop: { x: 50, y: 0, width: 50, height: 100 } });
  const px = drawn(right, await swatchResolver([right]));
  for (const x of [2, W / 4, W / 2, W - 2]) {
    const c = px(x, H / 2);
    assert.ok(c[2] > 0.9 && c[0] < 0.1, `the cropped page is blue across the frame at x=${x}, got ${JSON.stringify(c)}`);
  }
  // Contained, the 50×100 crop lands in a 100×200 box in the middle of the 400×200 frame; beside it is empty.
  const kept = swatch(undefined, { fit: "contain", crop: { x: 50, y: 0, width: 50, height: 100 } });
  const contained = drawn(kept, await swatchResolver([kept]));
  assert.ok(contained(W / 2, H / 2)[2] > 0.9, "inside the fitted crop: blue");
  assert.ok(contained(W / 2 - 60, H / 2)[3] < 0.1, "left of the fitted crop: nothing of the page");
  assert.ok(contained(W / 2 + 60, H / 2)[3] < 0.1, "right of the fitted crop: nothing of the page");
});

test("an artboard clip's inputs on one of the video's own artboards draw that artboard's picture there only", async () => {
  const project = createProject("artboards");
  project.artboards = [{ name: "Square", width: 100, height: 100 }];
  const track = createTrack("video", "V1");
  const clip = createRenderableClip(track.id, 0, swatch());
  clip.overrides = { Square: { inputs: { left: "#00ff00" } } };
  track.clips.push(clip);
  project.tracks.push(track);
  const read = async (p: string) => (p === "Swatch.draw.tsx" ? new TextEncoder().encode(SWATCH) : null);
  const run = async (path: string, source: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path, source, inputs });
  // The editor's resolver runs the drawing for the video's own frame and for each artboard's values.
  const resolve = await videoArtboardResolver([projectToGraph(project, {})], read, { run });
  const own = drawn(clipOn(clip, null).renderable!, resolve)(W / 4, H / 2);
  const square = drawn(clipOn(clip, "Square").renderable!, resolve)(W / 4, H / 2);
  assert.ok(own[0] > 0.9 && own[1] < 0.1, `the video's own frame draws the drawing's red, got ${JSON.stringify(own)}`);
  assert.ok(square[1] > 0.9 && square[0] < 0.1, `the Square artboard draws its green, got ${JSON.stringify(square)}`);
});
