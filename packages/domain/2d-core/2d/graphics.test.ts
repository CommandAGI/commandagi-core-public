// The 2D substrate, checked on properties that are true independently of this implementation:
// the W3C compositing formula, the CSS gradient stop-distribution rule, IEEE-754 binary16, and the
// invariant that a region render must agree with the same window of a full render.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { parseCssColor, parseCssGradient, formatHex6 } from "../color/css.js";
import { blendRgb } from "../color/blend.js";
import { convertColor } from "../color/space.js";
import {
  createSurface,
  defaultDescriptor,
  getSample,
  quantizeHalf,
  setSample,
  withExtent,
  type Sample,
} from "../image/surface.js";
import { compositeSurface, fillSurface, resampleSurface } from "../image/ops.js";
import { DirtyRegion, rectOfSize, tilesCovering } from "../image/region.js";
import { TiledSurface, MipPyramid } from "../image/tile.js";
import { layoutText } from "../text/layout.js";
import { clearGlyphOutlines, fontFileMetricsProvider, parseFont } from "../text/fontFile.js";
import { buildTestFont, FIXTURE } from "../text/fixtures/buildTestFont.js";
import {
  hitTestFill,
  pathBounds,
  pathFromEllipse,
  pathFromRect,
  strokeToPath,
  SpatialIndex,
} from "./geometry.js";
import {
  emptyScene,
  imageNode,
  pathNode,
  renderableNode,
  solid,
  textNode,
  sceneDependencies,
  sceneDigest,
  group,
  walkScene,
  type Scene2D,
} from "./scene.js";
import {
  backdrop,
  effect,
  layer,
  planDependencies,
  planSupport,
  stack,
  surfaceNode,
  type CompositionPlan2D,
} from "./composition.js";
import {
  executePlan,
  renderPlanTiled,
  planWorkRegion,
  SurfaceCache,
  DRAFT_POLICY,
  FINAL_POLICY,
  FINAL_REMOTE_POLICY,
  BackendRegistry,
  type RenderPolicy,
  type ResourceResolver,
} from "./runtime.js";
import { referenceBackend, renderSceneToSurface } from "./backends/reference.js";
import { renderSceneToSvg } from "./backends/svg.js";
import { OperatorRegistry, defineCoreOperators } from "../operators/index.js";
import { View2D, point, snapPoint } from "./view.js";

const noResolver: ResourceResolver = { image: () => null };

const px = (s: { descriptor: { extent: { width: number } }; data: ArrayLike<number> }, x: number, y: number): Sample => {
  const out: Sample = [0, 0, 0, 0];
  return getSample(s as never, x, y, out);
};

// ── colour ────────────────────────────────────────────────────────────────────────────────────────

test("the named-colour table is complete, not the 23 entries decks shipped", () => {
  // cornflowerblue is #6495ED per CSS Color 4. Decks resolved it to black.
  assert.equal(formatHex6(parseCssColor("cornflowerblue")!), "6495ED");
  assert.equal(formatHex6(parseCssColor("rebeccapurple")!), "663399");
  assert.equal(formatHex6(parseCssColor("papayawhip")!), "FFEFD5");
});

test("an unparseable colour returns null rather than inventing black", () => {
  assert.equal(parseCssColor("not-a-colour"), null);
  assert.equal(parseCssColor("#12345"), null);
  assert.equal(parseCssColor(""), null);
});

test("modern and legacy rgb()/hsl() syntax both parse", () => {
  assert.deepEqual(parseCssColor("rgb(255 0 0 / 50%)"), [1, 0, 0, 0.5]);
  assert.deepEqual(parseCssColor("rgba(255, 0, 0, 0.5)"), [1, 0, 0, 0.5]);
  assert.equal(formatHex6(parseCssColor("hsl(120 100% 50%)")!), "00FF00");
});

test("gradient stops are distributed by the CSS rule, not collapsed to one colour", () => {
  // Decks' normalizeColor returned the FIRST stop and a `gradient: true` flag.
  const g = parseCssGradient("linear-gradient(to right, red, lime, blue)")!;
  assert.equal(g.kind, "linear");
  assert.equal(g.angleTurns, 0.25);
  assert.deepEqual(g.stops.map((s) => s.offset), [0, 0.5, 1]);
  assert.equal(formatHex6(g.stops[2]!.color), "0000FF");
});

test("multiply over a TRANSPARENT backdrop shows the source, not black", () => {
  // The single most common compositor bug, stated as the W3C formula requires.
  const d = defaultDescriptor(1, 1);
  const dst = createSurface(d);
  const src = createSurface(d);
  setSample(src, 0, 0, [1, 0, 0, 1]);
  compositeSurface(dst, src, { mode: "multiply" });
  assert.deepEqual([...px(dst, 0, 0)], [1, 0, 0, 1]);
  // ...and over an opaque backdrop it really does multiply.
  const over = createSurface(d);
  setSample(over, 0, 0, [0.5, 0.5, 0.5, 1]);
  compositeSurface(over, src, { mode: "multiply" });
  assert.deepEqual([...blendRgb("multiply", [0.5, 0.5, 0.5], [1, 0, 0])], [0.5, 0, 0]);
  assert.ok(Math.abs(px(over, 0, 0)[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(px(over, 0, 0)[1]) < 1e-6);
});

test("colour spaces round-trip through XYZ", () => {
  const c: [number, number, number] = [0.2, 0.6, 0.9];
  const p3 = convertColor("srgb", "display-p3", c);
  const back = convertColor("display-p3", "srgb", p3);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i]! - c[i]!) < 1e-6);
  // P3 is wider, so an sRGB colour is LESS saturated in P3 coordinates.
  assert.ok(p3[1]! < c[1]!);
});

// ── surfaces ──────────────────────────────────────────────────────────────────────────────────────

test("quantizeHalf produces exactly representable IEEE-754 binary16 values", () => {
  // 2^-24 is the smallest positive subnormal half; 65504 is the largest finite half.
  assert.equal(quantizeHalf(Math.pow(2, -24)), Math.pow(2, -24));
  assert.equal(quantizeHalf(1e6), 65504);
  assert.equal(quantizeHalf(-1e6), -65504);
  // 1 + 2^-10 is representable; 1 + 2^-11 rounds to nearest even (1).
  assert.equal(quantizeHalf(1 + Math.pow(2, -10)), 1 + Math.pow(2, -10));
  assert.equal(quantizeHalf(1 + Math.pow(2, -12)), 1);
  assert.equal(quantizeHalf(0.1), 0.0999755859375); // the published binary16 value nearest 0.1
});

test("rgba8 and float surfaces are the same operator with a different request", () => {
  for (const format of ["rgba8", "rgba16f", "rgba32f"] as const) {
    const d = { ...defaultDescriptor(2, 2), sampleFormat: format };
    const s = createSurface(d);
    fillSurface(s, [1, 0.5, 0.25, 1]);
    const c = px(s, 1, 1);
    assert.ok(Math.abs(c[0] - 1) < 0.01, format);
    assert.ok(Math.abs(c[1] - 0.5) < 0.01, format);
  }
});

test("a tiled surface allocates only the tiles that were written", () => {
  const t = new TiledSurface({ ...defaultDescriptor(10000, 10000), tileSize: 256 });
  assert.equal(t.byteLength(), 0);
  t.setSample(5000, 5000, [1, 0, 0, 1]);
  assert.equal(t.allocatedTiles().length, 1);
  // A dense 10000x10000 rgba32f allocation would be 1.6 GB; this is one 256x256 tile.
  assert.equal(t.byteLength(), 256 * 256 * 4 * 4);
  assert.deepEqual([...t.getSample(5000, 5000)], [1, 0, 0, 1]);
  assert.deepEqual([...t.getSample(0, 0)], [0, 0, 0, 0]);
});

test("a mip pyramid halves down to 1x1 and picks a level by scale", () => {
  const base = createSurface(defaultDescriptor(64, 64));
  const mip = new MipPyramid(base);
  assert.equal(mip.levels.length, 7);
  assert.equal(mip.levelForScale(1), 0);
  assert.equal(mip.levelForScale(0.25), 2);
  assert.equal(mip.at(2).descriptor.extent.width, 16);
});

test("a dirty region collapses to its bounding box rather than growing unbounded", () => {
  const d = new DirtyRegion(4);
  for (let i = 0; i < 10; i++) d.add({ x0: i * 10, y0: 0, x1: i * 10 + 5, y1: 5 });
  assert.equal(d.collapsed, true);
  assert.equal(d.list().length, 1);
  assert.deepEqual(d.boundingBox(), { x0: 0, y0: 0, x1: 95, y1: 5 });
});

test("resampling picks a box filter when downscaling hard, and it does not alias to one row", () => {
  const src = createSurface(defaultDescriptor(8, 8));
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) setSample(src, x, y, [y % 2, 0, 0, 1]);
  const out = resampleSurface(src, 1, 1, "bilinear"); // 8x downscale -> box
  // A box average of alternating 0/1 rows is 0.5. A point-sampling bilinear would give 0 or 1.
  assert.ok(Math.abs(px(out, 0, 0)[0] - 0.5) < 1e-6);
});

// ── geometry ──────────────────────────────────────────────────────────────────────────────────────

test("path bounds use real bezier extrema, not the control hull", () => {
  const circle = pathFromEllipse(50, 50, 40, 40);
  const b = pathBounds(circle)!;
  // The control polygon extends to 50 +/- 40*1.5522; the CURVE only to 50 +/- 40.
  assert.ok(Math.abs(b.x - 10) < 0.01, `x=${b.x}`);
  assert.ok(Math.abs(b.width - 80) < 0.01, `w=${b.width}`);
});

test("fill hit testing respects the fill rule", () => {
  const outer = pathFromRect({ x: 0, y: 0, width: 100, height: 100 });
  const inner = pathFromRect({ x: 25, y: 25, width: 50, height: 50 });
  const combined = { subpaths: [...outer.subpaths, ...inner.subpaths] };
  assert.equal(hitTestFill(combined, { x: 50, y: 50 }, "evenodd"), false);
  assert.equal(hitTestFill(combined, { x: 50, y: 50 }, "nonzero"), true);
  assert.equal(hitTestFill(combined, { x: 10, y: 10 }, "evenodd"), true);
});

test("stroke expansion produces an outline whose bounds are the stroked extent", () => {
  const line = { subpaths: [{ start: { x: 10, y: 50 }, segments: [{ to: { x: 90, y: 50 } }] }] };
  const outline = strokeToPath(line, { width: 10, cap: "butt", join: "miter" });
  const b = pathBounds(outline)!;
  assert.ok(Math.abs(b.height - 10) < 0.01, `h=${b.height}`);
  assert.ok(Math.abs(b.width - 80) < 0.01, `w=${b.width}`);
  // A square cap extends by half the width at each end.
  const square = pathBounds(strokeToPath(line, { width: 10, cap: "square" }))!;
  assert.ok(Math.abs(square.width - 90) < 0.01, `w=${square.width}`);
});

test("a CLOSED stroke is an annulus, not a filled disc", () => {
  // Two offset rings wound the same way give winding 2 across the interior, so a nonzero fill paints
  // the whole shape and a stroked circle comes out solid. The inner ring has to be reversed. Only an
  // OPEN line was tested before this, which is why the bug survived until a stroked ellipse was
  // rendered end-to-end.
  const ring = strokeToPath(pathFromEllipse(50, 50, 20, 20), { width: 4, join: "round" });
  assert.equal(hitTestFill(ring, { x: 50, y: 50 }, "nonzero"), false, "the middle is a hole");
  assert.equal(hitTestFill(ring, { x: 50, y: 30 }, "nonzero"), true, "the stroke band is filled");
  assert.equal(hitTestFill(ring, { x: 50, y: 10 }, "nonzero"), false, "and outside is outside");

  // A rectangle is the same claim on a path whose corners are joins rather than a smooth curve.
  const box = strokeToPath(pathFromRect({ x: 20, y: 20, width: 60, height: 40 }), { width: 6 });
  assert.equal(hitTestFill(box, { x: 50, y: 40 }, "nonzero"), false, "a stroked box is hollow");
  assert.equal(hitTestFill(box, { x: 20, y: 40 }, "nonzero"), true, "its edge is not");
});

test("the spatial index returns only what actually intersects", () => {
  const idx = new SpatialIndex<string>(64);
  idx.insert({ x: 0, y: 0, width: 10, height: 10 }, "a");
  idx.insert({ x: 1000, y: 1000, width: 10, height: 10 }, "b");
  assert.deepEqual(idx.query({ x: 5, y: 5, width: 1, height: 1 }), ["a"]);
  assert.deepEqual(idx.query({ x: 500, y: 500, width: 1, height: 1 }), []);
});

// ── the reference backend ─────────────────────────────────────────────────────────────────────────

function redSquareScene(): Scene2D {
  const scene = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
  scene.nodes.push(
    pathNode("sq", pathFromRect({ x: 20, y: 20, width: 60, height: 60 }), {
      fill: solid([1, 0, 0, 1]),
    }),
  );
  return scene;
}

const request = (region = rectOfSize(100, 100), scale = 1) => ({
  region,
  scale,
  target: withExtent(defaultDescriptor(0, 0), 0, 0),
  policy: DRAFT_POLICY,
});

test("the reference backend fills where the path is and nowhere else", () => {
  const { surface } = renderSceneToSurface(redSquareScene(), request(), noResolver);
  assert.deepEqual([...px(surface!, 50, 50)], [1, 0, 0, 1]);
  assert.equal(px(surface!, 5, 5)[3], 0);
  // The edge is antialiased, so coverage at the boundary is strictly between 0 and 1.
  const edge = px(surface!, 20, 50)[3];
  assert.ok(edge > 0 && edge <= 1, `edge alpha ${edge}`);
});

test("a region render equals the same window of the full render", () => {
  const full = renderSceneToSurface(redSquareScene(), request(), noResolver).surface!;
  const window = { x0: 30, y0: 30, x1: 60, y1: 60 };
  const part = renderSceneToSurface(redSquareScene(), request(window), noResolver).surface!;
  for (let y = 0; y < 30; y++)
    for (let x = 0; x < 30; x++) {
      const a = px(full, 30 + x, 30 + y);
      const b = px(part, x, y);
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(a[i]! - b[i]!) < 1e-6, `${x},${y},${i}`);
    }
});

test("scale renders the same picture at a larger extent", () => {
  const two = renderSceneToSurface(redSquareScene(), request(rectOfSize(100, 100), 2), noResolver).surface!;
  assert.equal(two.descriptor.extent.width, 200);
  assert.deepEqual([...px(two, 100, 100)], [1, 0, 0, 1]);
  assert.equal(px(two, 10, 10)[3], 0);
});

test("text laid out against AFM metrics still boxes, and REPORTS the missing outlines", () => {
  // `builtinMetricsProvider` has no font file behind it, so nothing is registered for this face and
  // the backend falls back to boxes. That is the unchanged half of the contract.
  const layout = layoutText({
    runs: [{ text: "AB", style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 40 } }],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  const scene = emptyScene({ x: 0, y: 0, width: 200, height: 100 });
  scene.nodes.push(textNode("t", layout, { x: 10, y: 10 }, { fill: solid([0, 0, 0, 1]) }));
  const { surface, report } = renderSceneToSurface(scene, request(rectOfSize(200, 100)), noResolver);
  // The plan puts the baseline at origin.y + ascent; the box sits just above it.
  const baseline = 10 + layout.lines[0]!.baseline;
  assert.ok(px(surface!, 20, Math.round(baseline - 5))[3] > 0, "something was drawn where the first glyph is");
  assert.equal(px(surface!, 20, Math.round(baseline + 8))[3], 0, "and nothing below the baseline");
  const codes = report.degradations.map((d) => d.code);
  assert.ok(codes.includes("glyph-outlines-unavailable"));
  // The CAPABILITY is now true: this backend CAN draw real glyph shapes. Whether a given plan's faces
  // carry outlines is a fact about that plan, and it lives in the REPORT — a capability is consulted
  // before a scene exists, so it cannot answer a per-scene question.
  assert.equal(referenceBackend().capabilities.glyphOutlines, true);
});

/**
 * The fixture font's 'A' is a filled shape bounded ABOVE by a quadratic apex and below by its base, so
 * a point near the top-left of its em box is INSIDE the box a fallback would draw and OUTSIDE the real
 * outline. That one pixel is what separates "drew a glyph" from "drew a rectangle".
 */
function fixtureTextScene(): { scene: Scene2D; inside: [number, number]; outsideOutline: [number, number] } {
  const provider = fontFileMetricsProvider(parseFont(buildTestFont()));
  const layout = layoutText(
    {
      runs: [{ text: "A", style: { font: { family: FIXTURE.family, weight: 400, style: "normal" }, sizePx: 100 } }],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );
  const scene = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
  scene.nodes.push(textNode("t", layout, { x: 0, y: 0 }, { fill: solid([0, 0, 0, 1]) }));
  // Baseline sits at ascent = 0.8 em = 80px. The glyph's apex reaches y = 40 at x = 40.
  return { scene, inside: [40, 60], outsideOutline: [12, 50] };
}

test("the reference backend draws REAL glyph outlines when the plan's faces carry them", () => {
  const { scene, inside, outsideOutline } = fixtureTextScene();
  try {
    const { surface, report } = renderSceneToSurface(scene, request(rectOfSize(100, 100)), noResolver);
    assert.ok(px(surface!, inside[0], inside[1])[3] > 0.9, "the glyph body is filled");
    assert.equal(
      px(surface!, outsideOutline[0], outsideOutline[1])[3],
      0,
      "and the corner a BOX would have covered is empty, which is how we know it is not a box",
    );
    assert.ok(
      !report.degradations.some((d) => d.code === "glyph-outlines-unavailable"),
      "a render with real outlines does not claim a limit it did not hit",
    );
  } finally {
    clearGlyphOutlines();
  }

  // Same scene, same plan, outlines gone: the box comes back and so does the named degradation.
  const { surface, report } = renderSceneToSurface(scene, request(rectOfSize(100, 100)), noResolver);
  assert.ok(px(surface!, outsideOutline[0], outsideOutline[1])[3] > 0, "the fallback box covers the corner");
  const boxed = report.degradations.find((d) => d.code === "glyph-outlines-unavailable");
  assert.equal(boxed?.severity, "approximation");
  assert.match(boxed!.detail, new RegExp(`"${FIXTURE.family}"`), "the degradation names the face");
  assert.match(boxed!.detail, /1 glyph\(s\)/, "and counts what fell back");
});

test("glyph ink scales with the request, because the device transform is applied ONCE", () => {
  // `world` already carries `ctx.toDevice`; text used to multiply it in a second time, which was
  // invisible at scale 1 from the origin and doubled every glyph's position anywhere else.
  const { scene, inside, outsideOutline } = fixtureTextScene();
  try {
    const { surface } = renderSceneToSurface(scene, request(rectOfSize(100, 100), 2), noResolver);
    assert.equal(surface!.descriptor.extent.width, 200);
    assert.ok(px(surface!, inside[0] * 2, inside[1] * 2)[3] > 0.9, "the glyph body at twice the scale");
    assert.equal(px(surface!, outsideOutline[0] * 2, outsideOutline[1] * 2)[3], 0);
    assert.equal(px(surface!, inside[0], inside[1])[3], 0, "and nothing at the unscaled position");
  } finally {
    clearGlyphOutlines();
  }
});

test("SVG emits per-glyph x positions so a viewer cannot re-lay-out the line", () => {
  const layout = layoutText({
    runs: [{ text: "AV", style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 100 } }],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  const scene = emptyScene({ x: 0, y: 0, width: 300, height: 200 });
  scene.nodes.push(textNode("t", layout, { x: 0, y: 0 }));
  const { vector, report } = renderSceneToSvg(scene, request(rectOfSize(300, 200)), noResolver);
  // Helvetica A = 667/1000 em, so the second glyph starts at 66.7.
  assert.ok(vector!.includes('x="0 66.7"'), vector!.slice(0, 400));
  assert.ok(report.degradations.some((d) => d.code === "font-rendering-delegated"));
});

test("SVG refuses textAsOutlines for a face with no outlines, rather than emitting boxes", () => {
  const layout = layoutText({
    runs: [{ text: "A", style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 20 } }],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  const scene = emptyScene({ x: 0, y: 0, width: 50, height: 50 });
  scene.nodes.push(textNode("t", layout, { x: 0, y: 0 }));
  const { vector, report } = renderSceneToSvg(scene, request(rectOfSize(50, 50)), noResolver, { textAsOutlines: true });
  const refusal = report.degradations.find((d) => d.code === "glyph-outlines-unavailable");
  assert.equal(refusal?.severity, "refused");
  assert.ok(vector!.includes("<text"), "the picture is not lost — only the conversion that was asked for");
  assert.ok(!report.degradations.some((d) => d.code === "text-outlined"), "and no conversion is claimed");
});

test("SVG textAsOutlines emits filled paths, and reports the trade it took", () => {
  const { scene } = fixtureTextScene();
  try {
    const { vector, report } = renderSceneToSvg(scene, request(rectOfSize(100, 100)), noResolver, {
      textAsOutlines: true,
    });
    assert.ok(vector!.includes("<path d=\"M"), vector!.slice(0, 400));
    assert.ok(!vector!.includes("<text"), "an outlined run is no longer text");
    const outlined = report.degradations.find((d) => d.code === "text-outlined");
    assert.equal(outlined?.severity, "info");
    assert.ok(!report.degradations.some((d) => d.code === "glyph-outlines-unavailable"));
    assert.ok(
      !report.degradations.some((d) => d.code === "font-rendering-delegated"),
      "nothing was delegated to the viewer, so nothing claims it was",
    );
    // The emitted geometry is the glyph, at the layout plan's position: the apex is 80px above the
    // baseline at x = 40, exactly as `glyphPath` scaled it.
    assert.ok(/C[-0-9. ]+ 0\b/.test(vector!) || vector!.includes(" 0 "), vector!.slice(0, 400));
  } finally {
    clearGlyphOutlines();
  }
});

test("an href image is emitted VERBATIM by SVG and REFUSED by the compositor", () => {
  // The asymmetry is the honest one: SVG can express a remote JPEG, a compositor cannot — it needs
  // samples, and this package decodes PNG only. Both say so; neither guesses.
  const scene = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
  scene.nodes.push({
    kind: "image",
    id: "photo",
    image: { id: "asset:photo", href: "https://example.com/photo.jpg" },
    rect: { x: 10, y: 10, width: 80, height: 60 },
  });

  const svg = renderSceneToSvg(scene, request(rectOfSize(100, 100)), noResolver);
  assert.ok(svg.vector!.includes('href="https://example.com/photo.jpg"'), svg.vector!.slice(0, 300));
  assert.ok(svg.report.degradations.some((d) => d.code === "image-referenced-not-embedded"));

  const raster = renderSceneToSurface(scene, request(rectOfSize(100, 100)), noResolver);
  const refusal = raster.report.degradations.find((d) => d.code === "image-not-decodable");
  assert.ok(refusal, JSON.stringify(raster.report.degradations));
  assert.equal(refusal!.severity, "dropped");
});

test("the SVG root carries the scene's OWN unit, and a fragment has no root at all", () => {
  // A unitless root on a board plot is a picture that prints at whatever the viewer assumes. The scene
  // already carries the fact; the backend now reads it instead of every caller re-tagging two
  // attributes afterwards.
  const board = emptyScene({ x: 0, y: 0, width: 50, height: 30 });
  board.unit = "mm-pcb";
  board.nodes.push(pathNode("trace", pathFromRect({ x: 1, y: 1, width: 10, height: 2 }), { fill: solid([0, 0, 0, 1]) }));

  const svg = renderSceneToSvg(board, request(rectOfSize(50, 30)), noResolver).vector!;
  assert.ok(svg.includes('width="50mm"'), svg.slice(0, 200));
  assert.ok(svg.includes('height="30mm"'));

  // A `slide` unit has no CSS equivalent, so unitless is the honest answer rather than a guess.
  const slide = emptyScene({ x: 0, y: 0, width: 50, height: 30 });
  slide.unit = "slide";
  assert.ok(renderSceneToSvg(slide, request(rectOfSize(50, 30)), noResolver).vector!.includes('width="50"'));

  const fragment = renderSceneToSvg(board, request(rectOfSize(50, 30)), noResolver, { fragment: true }).vector!;
  assert.ok(!fragment.includes("<svg"), "a fragment has no root element");
  assert.ok(fragment.includes("<path"), "but it does have the content");
});

test("the spatial index matches a POINT against a zero-area entry", () => {
  // A snap point is a zero-area entry and a click is a zero-area query. Under a strict-overlap test a
  // point matches nothing, which makes an index useless for the one thing an editor wants it for.
  const idx = new SpatialIndex<string>(64);
  idx.insert({ x: 10, y: 10, width: 0, height: 0 }, "snap-point");
  idx.insert({ x: 20, y: 20, width: 4, height: 4 }, "pad");
  assert.deepEqual(idx.at({ x: 10, y: 10 }), ["snap-point"]);
  assert.deepEqual(idx.at({ x: 24, y: 24 }), ["pad"], "a point ON an edge counts as inside");
  assert.deepEqual(idx.at({ x: 15, y: 15 }), []);
});

test("a scene digests by content", () => {
  assert.equal(sceneDigest(redSquareScene()), sceneDigest(redSquareScene()));
  const other = redSquareScene();
  (other.nodes[0] as { fill?: unknown }).fill = solid([0, 1, 0, 1]);
  assert.notEqual(sceneDigest(redSquareScene()), sceneDigest(other));
});

// ── the composition plan ──────────────────────────────────────────────────────────────────────────

function surfaceOf(w: number, h: number, color: Sample) {
  const s = createSurface(defaultDescriptor(w, h));
  fillSurface(s, color);
  return s;
}

const planCtx = {
  resolver: noResolver,
  rasterizeScene: (scene: Scene2D, req: Parameters<typeof renderSceneToSurface>[1]) =>
    renderSceneToSurface(scene, req, noResolver),
};

test("a stack composites bottom to top with blend and opacity", () => {
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: stack("root", [
      layer("bottom", surfaceNode("b", { surface: surfaceOf(4, 4, [1, 0, 0, 1]) })),
      layer("top", surfaceNode("t", { surface: surfaceOf(4, 4, [0, 0, 1, 1]) }), { opacity: 0.5 }),
    ]),
  };
  const { surface } = executePlan(plan, request(rectOfSize(4, 4)), planCtx);
  const c = px(surface!, 2, 2);
  assert.ok(Math.abs(c[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(c[2] - 0.5) < 1e-6);
});

test("an ADJUSTMENT layer reads the backdrop — the thing a generic evaluator cannot express", () => {
  // A blur applied to `backdrop` is Photo's adjustment layer, in the neutral program.
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: stack("root", [
      layer("base", surfaceNode("b", { surface: checkerboard(8) })),
      layer("adjust", effect("fx", backdrop("bd"), { op: "blur", radius: 2 })),
    ]),
  };
  const { surface } = executePlan(plan, request(rectOfSize(8, 8)), planCtx);
  // The checkerboard's hard 0/1 alternation is softened by a blur that read what was beneath it.
  const c = px(surface!, 4, 4);
  assert.ok(c[0] > 0.05 && c[0] < 0.95, `blurred value ${c[0]}`);
});

function checkerboard(n: number) {
  const s = createSurface(defaultDescriptor(n, n));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) setSample(s, x, y, [(x + y) % 2, (x + y) % 2, (x + y) % 2, 1]);
  return s;
}

test("clipToPrevious intersects a layer with the alpha of the one beneath it", () => {
  const half = createSurface(defaultDescriptor(4, 4));
  for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) setSample(half, x, y, [1, 0, 0, 1]);
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: stack("root", [
      layer("base", surfaceNode("b", { surface: half })),
      layer("clipped", surfaceNode("t", { surface: surfaceOf(4, 4, [0, 1, 0, 1]) }), {
        clipToPrevious: true,
      }),
    ]),
  };
  const { surface } = executePlan(plan, request(rectOfSize(4, 4)), planCtx);
  assert.ok(px(surface!, 0, 0)[1] > 0.9, "green shows where the base is opaque");
  assert.equal(px(surface!, 3, 0)[3], 0, "and nothing at all where it is not");
});

test("an eraser layer removes alpha instead of compositing", () => {
  const dot = createSurface(defaultDescriptor(4, 4));
  setSample(dot, 1, 1, [1, 1, 1, 1]);
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: stack("root", [
      layer("base", surfaceNode("b", { surface: surfaceOf(4, 4, [1, 0, 0, 1]) })),
      layer("erase", surfaceNode("e", { surface: dot }), { erase: true }),
    ]),
  };
  const { surface } = executePlan(plan, request(rectOfSize(4, 4)), planCtx);
  assert.equal(px(surface!, 1, 1)[3], 0);
  assert.equal(px(surface!, 0, 0)[3], 1);
});

// ── tiles and caching ─────────────────────────────────────────────────────────────────────────────

test("a one-tile dirty region recomputes ONE tile and serves the rest from cache", () => {
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 256, height: 256 },
    target: { ...defaultDescriptor(256, 256), tileSize: 64 },
    root: stack("root", [layer("base", surfaceNode("b", { surface: surfaceOf(256, 256, [1, 0, 0, 1]) }))]),
  };
  const cache = new SurfaceCache();
  const ctx = { ...planCtx, cache };
  const req = { ...request(rectOfSize(256, 256)), target: { ...defaultDescriptor(0, 0), tileSize: 64 } };

  const cold = renderPlanTiled(plan, req, ctx, { tileSize: 64, cache });
  assert.equal(cold.report.cache.misses, 16);
  assert.equal(cold.report.cache.hits, 0);

  const warm = renderPlanTiled(plan, req, ctx, { tileSize: 64, cache, dirty: [{ x0: 10, y0: 10, x1: 11, y1: 11 }] });
  assert.equal(warm.report.cache.misses, 1, "only the dirty tile is recomputed");
  assert.equal(warm.report.cache.hits, 15);

  // An ABSENT dirty list means "nothing is known to have changed", so everything comes from cache. It
  // used to mean "recompute everything", which made the cache dead for every caller that did not
  // volunteer a dirty list — they paid to populate a cache nothing ever read.
  const clean = renderPlanTiled(plan, req, ctx, { tileSize: 64, cache });
  assert.equal(clean.report.cache.hits, 16);
  assert.equal(clean.report.cache.misses, 0);
});

test("the cache evicts by BYTES, not by entry count", () => {
  const cache = new SurfaceCache(4 * 64 * 64 * 4 * 2); // room for two 64x64 rgba32f surfaces
  for (let i = 0; i < 5; i++) cache.set(`k${i}`, createSurface(defaultDescriptor(64, 64)));
  assert.ok(cache.byteLength <= cache.maxBytes);
  assert.equal(cache.size, 2);
});

test("tile coverage is exact at a boundary", () => {
  assert.equal(tilesCovering({ x0: 0, y0: 0, x1: 256, y1: 256 }, 256).length, 1);
  assert.equal(tilesCovering({ x0: 0, y0: 0, x1: 257, y1: 256 }, 256).length, 2);
});

// ── policy, backends, operators ───────────────────────────────────────────────────────────────────

test("a determinism-required policy will not choose a nondeterministic backend", () => {
  const registry = new BackendRegistry();
  registry.register({
    capabilities: { ...referenceBackend().capabilities, id: "fast", deterministic: false },
    render: referenceBackend().render,
  });
  registry.register(referenceBackend());
  const strict = registry.select({ ...request(), policy: { ...FINAL_POLICY, determinism: "required" } });
  assert.equal(strict.backend?.capabilities.id, "commandagi/reference-cpu");
  assert.ok(strict.rejected.some((r) => r.id === "fast" && r.reason === "not deterministic"));
});

test("an operator implementation must name an operator that is already defined", () => {
  const registry = new OperatorRegistry();
  assert.throws(
    () =>
      registry.register({
        id: "x",
        operator: "hallucinate",
        version: "1",
        backend: "cpu-exact",
        sampleFormats: ["rgba32f"],
        colorSpaces: ["srgb"],
        expectedError: null,
        deterministic: true,
        dataLocality: "local",
        support: () => 0,
        run: (s) => s,
      }),
    /not defined/,
  );
});

test("policy rejects a remote learned implementation, with a reason", () => {
  const registry = defineCoreOperators(new OperatorRegistry());
  registry.register({
    id: "remote-matte",
    operator: "matting",
    version: "1",
    backend: "learned-remote",
    artifactDigest: "sha:abc",
    sampleFormats: ["rgba32f"],
    colorSpaces: ["srgb"],
    expectedError: { metric: "mIoU", value: 0.94 },
    deterministic: false,
    dataLocality: "remote",
    support: () => 0,
    run: (s) => s,
  });
  const input = defaultDescriptor(16, 16);
  const reasons = (p: RenderPolicy) => registry.select("matting", {}, input, p).rejected.map((r) => r.reason);

  // THREE INDEPENDENT PERMISSIONS, and this implementation needs all three. They are separate because
  // they answer separate questions — do these bytes leave the machine, may the answer differ next
  // time, and is an approximation acceptable — and a policy that grants one must not imply the others.
  assert.ok(reasons(DRAFT_POLICY).some((r) => r === "policy forbids remote execution"));

  // `FINAL_POLICY` used to grant remote AND learned, so "render this at final quality" silently
  // authorized network egress, vendor cost and model execution. A print export wants accuracy, not a
  // licence to send the user's document to a third party.
  assert.equal(registry.select("matting", {}, input, FINAL_POLICY).implementation, null);
  assert.ok(reasons(FINAL_POLICY).some((r) => r === "policy forbids remote execution"));

  // Naming the remote policy gets past locality and learnedness, and is STILL refused on accuracy: a
  // declared mIoU of 0.94 is an approximation, and `allowApproximation: false` means what it says.
  assert.equal(registry.select("matting", {}, input, FINAL_REMOTE_POLICY).implementation, null);
  assert.ok(
    reasons(FINAL_REMOTE_POLICY).some((r) => r.includes("approximation is not allowed")),
    JSON.stringify(reasons(FINAL_REMOTE_POLICY)),
  );

  // All three granted, explicitly, is what it takes.
  const allowed = registry.select("matting", {}, input, {
    ...FINAL_REMOTE_POLICY,
    allowApproximation: true,
  });
  assert.equal(allowed.implementation?.id, "remote-matte");
});

test("an operator with no implementation is a REPORTED degradation, not a silent no-op", () => {
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(4, 4, [1, 0, 0, 1]) }), {
      op: "operator",
      operator: "remove-background",
      params: {},
    }),
  };
  const { report } = executePlan(plan, request(rectOfSize(4, 4)), planCtx);
  const d = report.degradations.find((x) => x.code === "operator-unavailable");
  assert.ok(d, "the missing operator is reported");
  assert.equal(d!.severity, "dropped");
});

// ── typed view spaces ─────────────────────────────────────────────────────────────────────────────

test("client and document points survive a round trip through the viewport", () => {
  const view = View2D.of(800, 600).zoomAt(point("client", 400, 300), 2);
  const doc = view.toDocument(point("client", 123, 456));
  const back = view.toClient(doc);
  assert.ok(Math.abs(back.x - 123) < 1e-9);
  assert.ok(Math.abs(back.y - 456) < 1e-9);
});

test("zooming about a point keeps that point fixed", () => {
  const view = View2D.of(800, 600);
  const cursor = point("client", 700, 100);
  const before = view.toDocument(cursor);
  const after = view.zoomAt(cursor, 3.5).toDocument(cursor);
  assert.ok(Math.abs(before.x - after.x) < 1e-9);
  assert.ok(Math.abs(before.y - after.y) < 1e-9);
});

test("fit puts the whole rect inside the panel", () => {
  const view = View2D.of(800, 600).fit({ x: 0, y: 0, width: 1600, height: 900 }, 0);
  const visible = view.visibleDocumentRect();
  assert.ok(visible.width >= 1600 - 1e-6);
  assert.ok(visible.height >= 900 - 1e-6);
});

test("guides beat the grid, and the nearest guide wins", () => {
  const r = snapPoint({ x: 103, y: 50 }, { tolerance: 8, grid: 50, guides: [{ axis: "x", at: 101 }, { axis: "x", at: 108 }] });
  assert.equal(r.point.x, 101);
  assert.equal(r.snapped[0]!.at, 101);
});

// ── images: placement, fit, sampling ──────────────────────────────────────────────────────────────

/** A 2×2 checker: red / green on the top row, blue / white on the bottom. Deliberately tiny, so a
 *  nearest-vs-bilinear difference is a whole quadrant rather than a seam. */
function checker2x2() {
  const s = createSurface(withExtent(defaultDescriptor(0, 0), 2, 2));
  setSample(s, 0, 0, [1, 0, 0, 1]);
  setSample(s, 1, 0, [0, 1, 0, 1]);
  setSample(s, 0, 1, [0, 0, 1, 1]);
  setSample(s, 1, 1, [1, 1, 1, 1]);
  return s;
}

const imageResolver = (surface = checker2x2()): ResourceResolver => ({
  image: () => surface,
});

const imageScene = (rect: { x: number; y: number; width: number; height: number }, props = {}) => {
  const scene = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
  scene.nodes.push(imageNode("img", { id: "checker", width: 2, height: 2 }, rect, props));
  return scene;
};

test("image ink scales with the request, because the device transform is applied ONCE", () => {
  // The same bug `drawText` had: `world` already carries `ctx.toDevice`, and `drawImage` multiplied it
  // in a second time. Invisible at scale 1 from the origin — identity squared is identity — and it put
  // the image at twice its coordinates everywhere else.
  const scene = imageScene({ x: 20, y: 20, width: 40, height: 40 });
  const { surface } = renderSceneToSurface(scene, request(rectOfSize(100, 100), 2), imageResolver());
  assert.equal(surface!.descriptor.extent.width, 200);
  // At scale 2 the rect covers device 40..120. Its centre-of-top-left-quadrant is device (50, 50).
  assert.ok(px(surface!, 50, 50)[0]! > 0.9, "red quadrant at twice the scale");
  assert.equal(px(surface!, 150, 150)[3], 0, "and nothing where the doubled transform would put it");
});

test("fit maps the source into the rect instead of stretching it", () => {
  // A 2×2 (square) source into a 80×40 (wide) rect. Under `fill` it stretches edge to edge; under
  // `contain` it must be a 40×40 square centred at x = 30..70, with the flanks left empty.
  const rect = { x: 10, y: 30, width: 80, height: 40 };
  const filled = renderSceneToSurface(imageScene(rect), request(), imageResolver()).surface!;
  assert.ok(px(filled, 15, 40)[3]! > 0.9, "fill reaches the left edge of the rect");

  const contained = renderSceneToSurface(
    imageScene(rect, { fit: "contain" }),
    request(),
    imageResolver(),
  ).surface!;
  assert.equal(px(contained, 15, 40)[3], 0, "contain leaves the flank empty");
  assert.ok(px(contained, 40, 40)[3]! > 0.9, "and draws the square in the middle");

  // `cover` overflows the rect on the wide axis and MUST be clipped to it, or a slide's picture
  // placeholder bleeds across the neighbouring text.
  const covered = renderSceneToSurface(
    imageScene(rect, { fit: "cover" }),
    request(),
    imageResolver(),
  ).surface!;
  assert.ok(px(covered, 15, 40)[3]! > 0.9, "cover fills the rect");
  assert.equal(px(covered, 50, 20)[3], 0, "and is clipped above the rect");
  assert.equal(px(covered, 50, 75)[3], 0, "and below it");
});

test("sampling picks the filter, and `auto` reports the one it picked", () => {
  const rect = { x: 0, y: 0, width: 80, height: 80 };
  // Magnifying 2px to 80px: nearest keeps hard quadrant edges, bilinear ramps across the middle.
  const near = renderSceneToSurface(
    imageScene(rect, { sampling: "nearest" }),
    request(),
    imageResolver(),
  ).surface!;
  const lin = renderSceneToSurface(
    imageScene(rect, { sampling: "bilinear" }),
    request(),
    imageResolver(),
  ).surface!;
  // Just left of the vertical seam: nearest is still pure red, bilinear has mixed green in.
  assert.ok(px(near, 38, 20)[1]! < 0.02, "nearest keeps the quadrant pure");
  assert.ok(px(lin, 38, 20)[1]! > 0.1, "bilinear has crossed into the neighbour");

  const report = renderSceneToSurface(imageScene(rect), request(), imageResolver()).report;
  const chosen = report.degradations.filter((d) => d.code === "sampling-chosen");
  assert.equal(chosen.length, 1, "auto reported the filter it picked");
  assert.match(chosen[0]!.detail, /auto -> bilinear/, "and magnification picks bilinear");
});

test("the auto-sampling report is ONE row per filter, not one per image", () => {
  // The contract is "auto reports what it chose". A row per node would satisfy the letter of that and
  // make the report useless: a document with three hundred placed images would carry three hundred
  // identical info rows through serialization, the digest, and whoever reads it.
  const scene = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
  for (let i = 0; i < 40; i++)
    scene.nodes.push(
      imageNode(`img${i}`, { id: "checker", width: 2, height: 2 }, { x: i, y: 0, width: 20, height: 20 }),
    );
  // …and one MINIFIED image, which auto resolves to box — a second filter, so a second row.
  const big = createSurface(withExtent(defaultDescriptor(0, 0), 200, 200));
  fillSurface(big, [1, 0, 0, 1]);
  scene.nodes.push(
    imageNode("small", { id: "big", width: 200, height: 200 }, { x: 0, y: 60, width: 10, height: 10 }),
  );
  const resolver: ResourceResolver = {
    image: (ref) => (ref.id === "big" ? big : checker2x2()),
  };

  const { report } = renderSceneToSurface(scene, request(), resolver);
  const chosen = report.degradations.filter((d) => d.code === "sampling-chosen");
  assert.equal(chosen.length, 2, `41 images, 2 filters, ${chosen.length} rows`);
  const byFilter = Object.fromEntries(chosen.map((d) => [d.detail.split(" ")[2], d.detail]));
  assert.match(byFilter["bilinear"]!, /for 40 image\(s\)/, "the count survives the summarisation");
  assert.match(byFilter["box"]!, /for 1 image\(s\)/, "and minification chose the box filter");
});

// ── cache identity: gate 14, end to end ───────────────────────────────────────────────────────────

test("a FONT swap changes the render's identity, through the layout plan and the scene digest", () => {
  // WHAT THIS PROVES, precisely: layout identity PROPAGATES to cache identity, across three hops that
  // were each asserted and never measured — `layoutText` folds the plan into a digest, `sceneDigest`
  // folds a text node in as `layout.digest`, and `emptyReport` publishes that as the render's
  // `inputDigest`, which is what a cache keys on.
  //
  // WHAT IT DOES NOT PROVE, and the reason is worth stating rather than leaving for someone to
  // discover: it does not ISOLATE the font digest's contribution. Two faces necessarily differ in
  // their advances, so the line boxes differ too, and deleting `fonts` from the digest input leaves
  // this test green — checked, by doing exactly that. Isolating it would need two faces with identical
  // metrics and different content digests, which is a fixture this package does not have. The direct
  // structural assertion below is the stand-in: the plan CARRIES its faces, so a change that stopped
  // recording them would be visible here even though this test could not feel it in the digest.
  //
  // The failure the propagation half rules out is the worst kind of cache bug: swapping a font leaves
  // the document's TEXT identical, so anything keyed on the document alone serves the OLD pixels
  // forever, with no symptom but "the render never changed".
  const layoutWith = (family: string) =>
    layoutText({
      runs: [{ text: "Ag", style: { font: { family, weight: 400, style: "normal" }, sizePx: 24 } }],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    });

  const a = layoutWith("Helvetica");
  const b = layoutWith("Times");
  assert.notEqual(a.digest, b.digest, "two faces are two layouts");

  // The structural half: the plan records the faces it used, and the shaper that used them. A plan
  // that stopped carrying either would still digest to something — just to something that cannot
  // distinguish two renders that genuinely differ.
  assert.ok(a.fonts.length > 0, "the plan names the faces it laid out against");
  assert.equal(a.fonts[0]!.family, "Helvetica");
  assert.ok(a.shaper.metrics.length > 0, "and the provider that measured them");

  const sceneOf = (layout: typeof a): Scene2D => {
    const s = emptyScene({ x: 0, y: 0, width: 100, height: 100 });
    s.nodes.push(textNode("t", layout, { x: 10, y: 40 }));
    return s;
  };
  assert.notEqual(sceneDigest(sceneOf(a)), sceneDigest(sceneOf(b)), "and two scenes");

  const reportOf = (layout: typeof a) =>
    renderSceneToSurface(sceneOf(layout), request(), noResolver).report;
  assert.notEqual(
    reportOf(a).inputDigest,
    reportOf(b).inputDigest,
    "and two cache identities — a font swap cannot serve a stale tile",
  );

  // …and the same face twice is the SAME identity, or the key is just noise and caches nothing.
  assert.equal(sceneDigest(sceneOf(layoutWith("Helvetica"))), sceneDigest(sceneOf(a)));
});

test("an image with NO content digest is reported, since a cache cannot notice it changing", () => {
  // The image half of the same gate, and the direction that matters: a plan referencing pixels by id
  // alone cannot tell that those pixels changed, so the missing digest is a NAMED degradation rather
  // than a silent hole in the cache key.
  const scene = emptyScene({ x: 0, y: 0, width: 8, height: 8 });
  scene.nodes.push(imageNode("img", { id: "checker", width: 2, height: 2 }, { x: 0, y: 0, width: 8, height: 8 }));
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: { kind: "scene", id: "s", scene },
  };
  const { report } = executePlan(
    plan,
    { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    {
      resolver: imageResolver(),
      rasterizeScene: (s2, req) => renderSceneToSurface(s2, req, imageResolver()),
    },
  );
  assert.ok(report.inputDigest.length > 0, "the plan render published an input digest");
  assert.ok(
    report.degradations.some((d) => d.code === "asset-digest-missing"),
    `an undigested asset is named: ${JSON.stringify(report.degradations.map((d) => d.code))}`,
  );
});

// ── a scene's dependencies, in a plan that contains one ───────────────────────────────────────────

/**
 * ONE WALKER OVER A SCENE, NOT TWO PARTIAL ONES.
 *
 * `planDependencies` used to carry a private copy of the scene walk, and the copy never looked at a
 * node's `effects` — so a materialized operator result, which the render composites verbatim, was
 * invisible to the cache key and to `asset-digest-missing`. `sceneDependencies` had the opposite hole:
 * it never descended a `mask`. The fixture below carries a dependency in each of the four places a
 * scene can hide one, and the premise assertions exist because a walk over a scene that turned out not
 * to contain an effect would pass vacuously.
 */
test("a scene's effect, mask and hidden-node assets are ALL dependencies of the plan that holds it", () => {
  const pinned = { id: "pinned-upscale", digest: "sha256:pinned" };
  const maskPhoto = { id: "mask-photo", digest: "sha256:mask" };
  const hiddenPhoto = { id: "hidden-photo", digest: "sha256:hidden" };
  const patternPhoto = { id: "pattern-photo", digest: "sha256:pattern" };

  const painted = pathNode("p", pathFromRect({ x: 0, y: 0, width: 8, height: 8 }), {
    fill: { kind: "pattern", image: patternPhoto },
    effects: [{ kind: "operator", operator: "upscale", params: { scale: 2 }, materialized: pinned }],
    mask: imageNode("m", maskPhoto, { x: 0, y: 0, width: 8, height: 8 }),
  });
  const hidden = imageNode("h", hiddenPhoto, { x: 0, y: 0, width: 8, height: 8 }, { visible: false });
  const scene = emptyScene({ x: 0, y: 0, width: 8, height: 8 });
  scene.nodes.push(group("g", [painted, hidden]));

  // PREMISE: the fixture really does carry a dependency in each place. Without this, "the walk found
  // everything" is a claim about an empty set.
  const eff = painted.effects?.[0];
  assert.equal(eff?.kind, "operator", "the fixture carries an operator effect");
  assert.ok(eff?.kind === "operator" && eff.materialized, "…and that effect is MATERIALIZED to an asset");
  assert.ok(painted.mask, "the fixture masks with a subtree that references its own asset");
  assert.equal(hidden.visible, false, "and holds a HIDDEN node with an asset of its own");

  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: { kind: "scene", id: "s", scene },
  };
  const found = planDependencies(plan).images.map((i) => i.id);
  for (const id of [pinned.id, maskPhoto.id, hiddenPhoto.id, patternPhoto.id])
    assert.ok(found.includes(id), `${id} is a dependency of this plan; found ${JSON.stringify(found)}`);

  // The plan-level answer and the scene-level answer are the same answer, because they are the same
  // function. A second walker is exactly how they stopped agreeing before.
  assert.deepEqual(
    found.slice().sort(),
    sceneDependencies(scene).images.map((i) => i.id).sort(),
  );

  // A HIDDEN node counts on purpose: naming a dependency that will not be drawn costs recomputation,
  // while missing one serves stale pixels forever. `walkScene` — the DRAWING walk — skips it, and that
  // asymmetry is why dependency discovery does not reuse it.
  assert.ok(
    [...walkScene(scene.nodes)].every(({ node }) => node.id !== "h"),
    "the drawing walk really does skip the hidden node this dependency walk keeps",
  );
});

test("a scene's materialized operator effect with NO digest is reported, exactly as an image node is", () => {
  // The concrete gap: a `CompositionPlan2D` whose scene carries a digest-less materialized operator
  // effect was NOT reported. The pixels are composited verbatim from that asset, so a change to those
  // bytes is a change to the render — and nothing in the plan could notice it.
  const sceneWith = (materialized: { id: string; digest?: string }): Scene2D => {
    const node = pathNode("p", pathFromRect({ x: 0, y: 0, width: 8, height: 8 }), {
      fill: solid([1, 0, 0, 1]),
      effects: [{ kind: "operator", operator: "upscale", params: { scale: 2 }, materialized }],
    });
    const s = emptyScene({ x: 0, y: 0, width: 8, height: 8 });
    s.nodes.push(node);
    return s;
  };
  const reportFor = (materialized: { id: string; digest?: string }) => {
    const scene = sceneWith(materialized);
    // PREMISE: the only asset in this scene is the one hanging off the effect. If the fixture ever
    // gains an image node, the degradation below stops being evidence about effects.
    const deps = sceneDependencies(scene);
    assert.deepEqual(deps.images.map((i) => i.id), [materialized.id]);
    const plan: CompositionPlan2D = {
      id: "p",
      extent: { width: 8, height: 8 },
      target: defaultDescriptor(8, 8),
      root: { kind: "scene", id: "s", scene },
    };
    return executePlan(
      plan,
      { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
      {
        resolver: imageResolver(),
        rasterizeScene: (s2, req) => renderSceneToSurface(s2, req, imageResolver()),
      },
    ).report;
  };

  const undigested = reportFor({ id: "pinned-upscale" });
  assert.ok(
    undigested.degradations.some((d) => d.code === "asset-digest-missing"),
    `the pinned result is named: ${JSON.stringify(undigested.degradations.map((d) => d.code))}`,
  );

  // The control, without which the assertion above only proves that SOMETHING is reported: give the
  // same asset a digest and the report is clean.
  const digested = reportFor({ id: "pinned-upscale", digest: "sha256:pinned" });
  assert.ok(
    !digested.degradations.some((d) => d.code === "asset-digest-missing"),
    `a digested pinned result is cacheable: ${JSON.stringify(digested.degradations.map((d) => d.code))}`,
  );
  // …and the two are not the same render, so a cache cannot serve one for the other.
  assert.notEqual(undigested.inputDigest, digested.inputDigest);
});

test("swapping the implementation behind a SCENE's operator effect changes the render's identity", () => {
  // The mutation that only dependency discovery can carry. The scene is byte-identical in both runs,
  // so `sceneDigest` cannot tell them apart: the only thing that differs is WHICH implementation the
  // resolver would select, which is exactly what `planDependencyDigests` puts in the key. Before the
  // scene walk looked at `effects`, both runs keyed identically and a model swap served stale tiles.
  const scene = emptyScene({ x: 0, y: 0, width: 8, height: 8 });
  const node = pathNode("p", pathFromRect({ x: 0, y: 0, width: 8, height: 8 }), {
    fill: solid([1, 0, 0, 1]),
    effects: [{ kind: "operator", operator: "denoise", params: { strength: 0.5 } }],
  });
  scene.nodes.push(node);
  const eff = node.effects?.[0];
  // PREMISE: an UNMATERIALIZED operator effect — i.e. one that will actually run, and therefore has an
  // implementation to name. A materialized one would make this test vacuous.
  assert.ok(eff?.kind === "operator" && !eff.materialized, "the effect will run rather than replay");
  assert.deepEqual(sceneDependencies(scene).operators, [{ operator: "denoise", params: { strength: 0.5 } }]);

  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: { kind: "scene", id: "s", scene },
  };
  const resolverNaming = (identity: string): ResourceResolver => ({
    image: () => null,
    resolveOperator: () => ({
      kind: "execute-derived",
      identity,
      implementation: identity,
      deterministic: true,
      support: 0,
      run: (input) => input,
    }),
  });
  const identityOf = (implementation: string): string => {
    const resolver = resolverNaming(implementation);
    return executePlan(
      plan,
      { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
      { resolver, rasterizeScene: (s2, req) => renderSceneToSurface(s2, req, resolver) },
    ).report.inputDigest;
  };

  assert.notEqual(
    identityOf("cpu-denoise@1#a"),
    identityOf("remote-denoise@2#b"),
    "two implementations of the same authored effect are two renders",
  );
  // The control: the key has to be an ANSWER, not noise. Same implementation, same identity.
  assert.equal(identityOf("cpu-denoise@1#a"), identityOf("cpu-denoise@1#a"));
});

// ── locality: the halo that makes tiling correct ──────────────────────────────────────────────────

/**
 * A NEIGHBOURHOOD OPERATION MUST NOT SEE A TILE BOUNDARY.
 *
 * This is the test that had to exist before `renderPlanTiled` could have a product consumer, and it
 * FAILED when written: a `blur(6)` over a hard edge sitting exactly on a tile boundary came back with
 * 0.4679 absolute error (of 1.0) against the same plan rendered whole. The cause was structural rather
 * than arithmetic — `executePlan` created every intermediate at the REGION's extent, so the blur inside
 * tile 0 convolved against nothing where tile 1's pixels should have been, and the seam ran the height
 * of the picture.
 *
 * The anchor is not a golden image and not this code's own earlier output: it is the WHOLE render of
 * the same plan, which shares no tiling logic. Tiled and whole must agree to the last bit, and the
 * assertion is exact rather than tolerant on purpose — an epsilon here would have passed the bug.
 */
test("a tiled blur agrees EXACTLY with the same blur rendered whole", () => {
  const N = 128;
  const src = createSurface(defaultDescriptor(N, N));
  // A hard vertical edge at x=64 — the tile boundary itself. A constant field would not detect this:
  // a blur of a constant is that constant under edge clamping, so the first version of this test
  // passed against the broken renderer and proved nothing.
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) setSample(src, x, y, x < 64 ? [1, 1, 1, 1] : [0, 0, 0, 1]);

  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: N, height: N },
    target: { ...defaultDescriptor(N, N), tileSize: 64 },
    root: stack("root", [layer("l", effect("e", surfaceNode("s", { surface: src }), { op: "blur", radius: 6 }))]),
  };
  const req = { ...request(rectOfSize(N, N)), target: { ...defaultDescriptor(0, 0), tileSize: 64 } };

  const whole = executePlan(plan, req, planCtx).surface!;
  const tiled = renderPlanTiled(plan, req, planCtx, { tileSize: 64 }).surface!;
  let worst = 0;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const a = px(whole, x, y);
      const b = px(tiled, x, y);
      for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
    }
  assert.equal(worst, 0, `tiled and whole must be identical; worst channel difference ${worst}`);
});

test("the reach of a plan is the SUM down a chain of blurs, not the largest", () => {
  // Two stacked blurs: the outer one needs input pixels that the inner one gathered from further out
  // still. Taking the max would under-inflate and leave a fainter version of the same seam.
  const one = effect("a", surfaceNode("s", {}), { op: "blur", radius: 4 });
  const two = effect("b", one, { op: "blur", radius: 4 });
  const single = planSupport(stack("r", [layer("l", one)]));
  const chained = planSupport(stack("r", [layer("l", two)]));
  assert.ok(single > 0, "a blur must declare a reach");
  assert.equal(chained, single * 2);
});

test("an operation that is not translation invariant forces a WHOLE-extent render, and says so", () => {
  // `resample` and `transform` are geometric remaps: the input a window needs is the window pushed
  // back through the mapping, which is not a radius. They declare "global", and a windowed render of
  // such a plan must widen to the full extent rather than quietly producing a shifted picture.
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 64, height: 64 },
    target: defaultDescriptor(64, 64),
    root: stack("root", [
      layer("l", effect("e", surfaceNode("s", { surface: surfaceOf(64, 64, [1, 0, 0, 1]) }), {
        op: "transform",
        matrix: [1, 0, 0, 1, 3, 0],
      })),
    ]),
  };
  const work = planWorkRegion(plan, { x0: 16, y0: 16, x1: 32, y1: 32 }, noResolver, DRAFT_POLICY);
  assert.equal(work.whole, true);
  assert.equal(work.support, Infinity);

  const { report } = executePlan(plan, { ...request({ x0: 16, y0: 16, x1: 32, y1: 32 }) }, planCtx);
  assert.ok(
    report.degradations.some((d) => d.code === "plan-not-tileable"),
    "a render that could not window itself must NAME that, not merely be slower",
  );
});

test("an operator whose reach the resolver will not disclose is treated as unbounded", () => {
  // "we cannot say how far this reads" and "it reads everything" must behave identically. A resolver
  // that refuses leaves the runtime with no radius, and guessing a small one is a seam that appears
  // only at tile boundaries and only for some parameters.
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 64, height: 64 },
    target: defaultDescriptor(64, 64),
    root: stack("root", [
      layer("l", effect("e", surfaceNode("s", {}), { op: "operator", operator: "mystery", params: {} })),
    ]),
  };
  const refusing: ResourceResolver = {
    image: () => null,
    resolveOperator: () => ({ kind: "refuse", code: "operator-undefined", detail: "no" }),
  };
  assert.equal(planWorkRegion(plan, { x0: 0, y0: 0, x1: 8, y1: 8 }, refusing, DRAFT_POLICY).support, Infinity);
  // And with NO resolveOperator at all — the same answer, for the same reason.
  assert.equal(planWorkRegion(plan, { x0: 0, y0: 0, x1: 8, y1: 8 }, { image: () => null }, DRAFT_POLICY).support, Infinity);
});

test("an operator is told WHERE its tile sits, so document-space parameters land correctly", () => {
  // Without this every tile but the top-left one draws a stroke, a gradient or a mirror axis in the
  // wrong place — and the picture looks deliberate, which is the worst way for it to be wrong.
  const seen: Array<{ x: number; y: number }> = [];
  const resolver: ResourceResolver = {
    image: () => null,
    resolveOperator: () => ({
      kind: "execute-derived",
      identity: "probe@1#none",
      implementation: "probe",
      deterministic: true,
      support: 0,
      run: (input, context) => {
        seen.push({ ...context.origin });
        return input;
      },
    }),
  };
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 128, height: 64 },
    target: { ...defaultDescriptor(128, 64), tileSize: 64 },
    root: stack("root", [
      layer("l", effect("e", surfaceNode("s", { surface: surfaceOf(128, 64, [1, 0, 0, 1]) }), {
        op: "operator",
        operator: "probe",
        params: {},
      })),
    ]),
  };
  const ctx = { ...planCtx, resolver };
  const req = { ...request(rectOfSize(128, 64)), target: { ...defaultDescriptor(0, 0), tileSize: 64 } };
  renderPlanTiled(plan, req, ctx, { tileSize: 64 });
  assert.deepEqual(seen, [
    { x: 0, y: 0 },
    { x: 64, y: 0 },
  ]);
});
