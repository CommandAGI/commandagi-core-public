// A drawing's artboard referenced LIVE from another domain — the property that makes cross-app
// composition real rather than a copy-paste with extra steps.
//
// The assertions are about IDENTITY and STALENESS, not about pixels: a consumer holds a reference, the
// source stays editable, and editing the source changes what every consumer renders without any
// consumer being rewritten.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { rectOfSize } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import { emptyScene, renderableNode, type RenderableRef } from "@commandagi/2d-core/2d/scene";
import { getSample, type Sample } from "@commandagi/2d-core/image";

import { addPage, appendLayer, createDrawGraph, rectParams } from "./graph/document.js";
import type { OpGraph } from "@commandagi/document/graph/types";
import { drawDescriptor } from "./graph/values.js";
import {
  drawRenderableDigest,
  listRenderableViews,
  resolveDrawRenderable,
} from "./renderable.js";

/** A two-page drawing, as its code declares it to the consumer: page 1 a red square, page 2 a blue square. */
function makeSource(color = "#ff0000"): OpGraph {
  let g = createDrawGraph({ width: 100, height: 100, background: "#00000000" });
  g = appendLayer(g, "rect", rectParams(10, 10, 80, 80, { fill: color })).graph;
  const second = addPage(g, { name: "Page 2", width: 100, height: 100, background: "#0000ff" });
  g = second.graph;
  return g;
}
/** A drawing's code, as the file holds it (what the digest is of). */
const code = (color: string) =>
  new TextEncoder().encode(`export default () => (<drawing width={100} height={100}><layer><rect x={10} y={10} w={80} h={80} fill="${color}" /></layer></drawing>);`);

const px = (s: Parameters<typeof getSample>[0], x: number, y: number): Sample => {
  const out: Sample = [0, 0, 0, 0];
  return getSample(s, x, y, out);
};

/** Render a CONSUMER's scene that merely REFERENCES the source, and read a pixel out of it. */
function renderConsumer(ref: RenderableRef, bytes: OpGraph | null): Sample {
  const consumer = emptyScene({ x: 0, y: 0, width: 200, height: 200 });
  // The consumer places the artboard at half size in a corner — its own layout decision, made without
  // knowing anything about the source's contents.
  consumer.nodes.push(renderableNode("instance", ref, { x: 0, y: 0, width: 100, height: 100 }));
  const { surface } = renderSceneToSurface(
    consumer,
    {
      region: rectOfSize(200, 200),
      scale: 1,
      target: drawDescriptor(0, 0),
      policy: DRAFT_POLICY,
    },
    {
      image: () => null,
      renderable: (r) => resolveDrawRenderable(r, () => bytes),
    },
  );
  return px(surface!, 50, 50);
}

test("a consumer renders a referenced artboard INLINE, without flattening it", () => {
  const bytes = makeSource("#ff0000");
  const ref: RenderableRef = {
    locator: "drive://alice/logo.draw.tsx",
    digest: drawRenderableDigest(code("#ff0000")),
    fileKind: "draw",
  };
  const c = renderConsumer(ref, bytes);
  assert.ok(c[0] > 0.9 && c[1] < 0.1, `expected the source's red, got ${JSON.stringify(c)}`);
  // The consumer's scene holds a REF and nothing else — no shapes were copied into it.
  const consumer = emptyScene({ x: 0, y: 0, width: 200, height: 200 });
  consumer.nodes.push(renderableNode("instance", ref, { x: 0, y: 0, width: 100, height: 100 }));
  assert.equal(consumer.nodes.length, 1);
  assert.equal(consumer.nodes[0]!.kind, "renderable");
});

test("editing the SOURCE changes what the consumer renders, with the consumer unchanged", () => {
  const ref: RenderableRef = { locator: "drive://alice/logo.draw.tsx", fileKind: "draw" };
  const before = renderConsumer(ref, makeSource("#ff0000"));
  const after = renderConsumer(ref, makeSource("#00ff00"));
  assert.ok(before[0] > 0.9, "red before");
  assert.ok(after[1] > 0.9 && after[0] < 0.1, "green after — the same reference, a new source");
});

test("the digest is the SOURCE's identity, so a change invalidates every consumer's cache", () => {
  // Digest the CODE: two saves of the same drawing agree, and a drawing whose code changed does not.
  const red = code("#ff0000");
  assert.equal(drawRenderableDigest(red), drawRenderableDigest(red.slice()));
  assert.notEqual(drawRenderableDigest(red), drawRenderableDigest(code("#00ff00")));
});

test("a broken reference resolves to NULL, not to an empty artboard", () => {
  // A consumer must be able to tell "this link is broken" from "this artboard is blank" — the backend
  // turns the null into a `renderable-unresolved` degradation.
  assert.equal(resolveDrawRenderable({ locator: "drive://missing.draw.tsx" }, () => null), null);
  assert.equal(
    resolveDrawRenderable({ locator: "x", view: "no-such-page" }, () => makeSource()),
    null,
  );
  const consumer = emptyScene({ x: 0, y: 0, width: 200, height: 200 });
  consumer.nodes.push(
    renderableNode("instance", { locator: "drive://missing.draw.tsx" }, { x: 0, y: 0, width: 100, height: 100 }),
  );
  const { report } = renderSceneToSurface(
    consumer,
    { region: rectOfSize(200, 200), scale: 1, target: drawDescriptor(0, 0), policy: DRAFT_POLICY },
    { image: () => null, renderable: () => null },
  );
  assert.ok(report.degradations.some((d) => d.code === "renderable-unresolved"));
});

test("a reference names WHICH artboard, and the picker can list them", () => {
  const bytes = makeSource("#ff0000");
  const views = listRenderableViews(bytes);
  assert.equal(views.length, 2);
  assert.equal(views[1]!.name, "Page 2");

  const second = renderConsumer({ locator: "x", view: views[1]!.id }, bytes);
  // Page 2 is the blue background with no shapes on it.
  assert.ok(second[2] > 0.9 && second[0] < 0.1, `expected page 2's blue, got ${JSON.stringify(second)}`);
});

test("TWO different consumers reference ONE source and each place it their own way", () => {
  // Gate 17: a drawing's artboard referenced live from more than one domain without flattening. The
  // domains differ only in what they do with the ref, which is exactly the claim.
  const bytes = makeSource("#ff0000");
  const ref: RenderableRef = { locator: "drive://alice/logo.draw.tsx", digest: drawRenderableDigest(code("#ff0000")) };
  const resolver = { image: () => null, renderable: (r: RenderableRef) => resolveDrawRenderable(r, () => bytes) };

  // "A deck slide": the artboard as a 60x60 badge in a corner.
  const slide = emptyScene({ x: 0, y: 0, width: 300, height: 200 });
  slide.nodes.push(renderableNode("badge", ref, { x: 10, y: 10, width: 60, height: 60 }));

  // "A video overlay": the same artboard, full-bleed, at a different aspect.
  const overlay = emptyScene({ x: 0, y: 0, width: 300, height: 200 });
  overlay.nodes.push(renderableNode("lower-third", ref, { x: 0, y: 0, width: 300, height: 200 }));

  const req = {
    region: rectOfSize(300, 200),
    scale: 1,
    target: drawDescriptor(0, 0),
    policy: DRAFT_POLICY,
  };
  const a = renderSceneToSurface(slide, req, resolver).surface!;
  const b = renderSceneToSurface(overlay, req, resolver).surface!;

  // The badge occupies its corner and nothing else; the overlay covers the frame.
  assert.ok(px(a, 40, 40)[0] > 0.9, "the badge drew in its corner");
  assert.equal(px(a, 200, 150)[3], 0, "and nowhere else");
  assert.ok(px(b, 200, 150)[0] > 0.9, "the overlay covers the frame");

  // Neither consumer copied a single shape: both hold one node, and it is a reference.
  assert.deepEqual([slide.nodes.length, overlay.nodes.length], [1, 1]);
  assert.deepEqual(
    [slide.nodes[0]!.kind, overlay.nodes[0]!.kind],
    ["renderable", "renderable"],
  );
});
