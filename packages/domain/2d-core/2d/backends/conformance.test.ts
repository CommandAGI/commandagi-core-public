// CROSS-BACKEND CONFORMANCE — one scene, three backends, and the parts that MUST agree.
//
// Each backend had its own tests; nothing rendered the same scene through all of them and compared.
// That is the gap where a capability table becomes decorative: a backend can declare `blendModes: all
// sixteen` and quietly drop one, and a per-backend test written against that backend's own output will
// never notice.
//
// What is asserted is what a scene GUARANTEES, not pixels. Three backends with three rasterizers will
// never be bit-identical and claiming they should is the lie this whole substrate refuses to tell. So:
// geometry lands in the same place, declared capabilities are honoured or reported, and anything a
// backend cannot do appears in its report by name.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { BLEND_MODES } from "../../color/blend.js";
import { rectOfSize } from "../../image/region.js";
import {
  createSurface,
  defaultDescriptor,
  getSample,
  surfaceToBytes,
  withExtent,
  type Sample,
  type Surface2D,
} from "../../image/surface.js";
import { fillSurface } from "../../image/ops.js";
import { layoutText } from "../../text/layout.js";
import { pathFromEllipse, pathFromRect } from "../geometry.js";
import { emptyScene, group, imageNode, pathNode, solid, textNode, type Scene2D } from "../scene.js";
import { DRAFT_POLICY, type RenderRequest, type ResourceResolver } from "../runtime.js";
import { referenceBackend, renderSceneToSurface } from "./reference.js";
import { canvas2dBackend, renderSceneToCanvas, type Canvas2DContext } from "./canvas2d.js";
import { svgBackend, renderSceneToSvg } from "./svg.js";
import { renderScenesToPdf } from "./pdf.js";

const W = 120;
const H = 80;

/** A scene using every primitive, so a backend cannot pass by ignoring one. */
function everyPrimitive(): Scene2D {
  const scene = emptyScene({ x: 0, y: 0, width: W, height: H });
  scene.unit = "px";
  scene.background = solid([1, 1, 1, 1]);
  const layout = layoutText({
    runs: [
      {
        text: "Ag",
        style: {
          font: { family: "Helvetica", weight: 400, style: "normal" },
          sizePx: 20,
          color: [0, 0, 0, 1],
        },
      },
    ],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  scene.nodes.push(
    group("g", [
      pathNode("rect", pathFromRect({ x: 10, y: 10, width: 40, height: 20 }), {
        fill: solid([1, 0, 0, 1]),
      }),
      pathNode("ellipse", pathFromEllipse(80, 20, 15, 10), {
        fill: solid([0, 0.5, 1, 1]),
        stroke: { paint: solid([0, 0, 0, 1]), width: 2 },
      }),
      imageNode("img", { id: "asset:swatch" }, { x: 10, y: 45, width: 30, height: 25 }),
      textNode("label", layout, { x: 55, y: 45 }, { fill: solid([0, 0, 0, 1]) }),
    ]),
  );
  return scene;
}

const swatch = (): Surface2D => {
  const s = createSurface(defaultDescriptor(4, 4));
  fillSurface(s, [0, 0.8, 0, 1]);
  return s;
};

const resolver: ResourceResolver = { image: (ref) => (ref.id === "asset:swatch" ? swatch() : null) };

const request = (): RenderRequest => ({
  region: rectOfSize(W, H),
  scale: 1,
  target: withExtent(defaultDescriptor(0, 0), 0, 0),
  policy: DRAFT_POLICY,
});

/**
 * A recording Canvas2D context.
 *
 * There is no DOM here, and the point is not to rasterize — it is to see WHICH calls the backend makes
 * and with what coordinates. A backend that never calls `fillText` has not drawn the text, whatever its
 * capability table says.
 */
function recordingContext(): { ctx: Canvas2DContext; calls: string[] } {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      calls.push(`${name}(${args.map((a) => (typeof a === "number" ? Math.round(a * 100) / 100 : String(a))).join(",")})`);
    };
  const gradient = { addColorStop: record("addColorStop") };
  const ctx = {
    canvas: { width: W, height: H },
    save: record("save"),
    restore: record("restore"),
    setTransform: record("setTransform"),
    transform: record("transform"),
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    bezierCurveTo: record("bezierCurveTo"),
    closePath: record("closePath"),
    clip: record("clip"),
    fill: record("fill"),
    stroke: record("stroke"),
    fillRect: record("fillRect"),
    clearRect: record("clearRect"),
    fillText: record("fillText"),
    strokeText: record("strokeText"),
    drawImage: record("drawImage"),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => ({}),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
    }),
    measureText: (t: string) => ({ width: t.length * 10 }),
    setLineDash: record("setLineDash"),
    fillStyle: "" as unknown,
    strokeStyle: "" as unknown,
    lineWidth: 0,
    lineCap: "",
    lineJoin: "",
    miterLimit: 4,
    globalAlpha: 1,
    globalCompositeOperation: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    lineDashOffset: 0,
  } as unknown as Canvas2DContext;
  return { ctx, calls };
}

test("every backend draws every primitive the scene contains", () => {
  const scene = everyPrimitive();

  // Reference: real pixels, so assert the picture.
  const { surface } = renderSceneToSurface(scene, request(), resolver);
  const px = (x: number, y: number): Sample => getSample(surface!, x, y, [0, 0, 0, 0]);
  assert.ok(px(30, 20)[0]! > 0.9 && px(30, 20)[1]! < 0.1, "reference drew the red rect");
  assert.ok(px(80, 20)[2]! > 0.9, "reference drew the blue ellipse");
  assert.ok(px(20, 55)[1]! > 0.7, "reference drew the image");

  // Canvas2D: no DOM, so assert the CALLS. A backend that never calls fillText has not drawn text.
  const { ctx, calls } = recordingContext();
  const canvas = renderSceneToCanvas(scene, request(), resolver, {
    ctx,
    images: { drawable: () => ({}) },
  });
  assert.ok(calls.some((c) => c.startsWith("fill(")), "canvas2d filled the paths");
  assert.ok(calls.some((c) => c.startsWith("stroke(")), "canvas2d stroked the ellipse");
  assert.ok(calls.some((c) => c.startsWith("drawImage(")), "canvas2d drew the image");
  assert.ok(calls.some((c) => c.startsWith("fillText(")), "canvas2d drew the text");
  assert.ok(canvas.surface, "canvas2d read the frame back by default");

  // SVG: assert the emitted elements.
  const { vector } = renderSceneToSvg(scene, request(), resolver);
  assert.ok(vector!.includes("<path"), "svg emitted the paths");
  assert.ok(vector!.includes("<image"), "svg emitted the image");
  assert.ok(vector!.includes("<text"), "svg emitted the text");
});

test("geometry lands in the SAME PLACE in all three, whatever the rasterizer", () => {
  // Bit-parity across three rasterizers is not achievable and claiming it would be the lie. Geometric
  // parity is, and it is the property that actually matters: a rect at x=10 is at x=10 everywhere.
  const scene = everyPrimitive();

  const { ctx, calls } = recordingContext();
  renderSceneToCanvas(scene, request(), resolver, { ctx, images: { drawable: () => ({}) } });
  assert.ok(
    calls.includes("moveTo(10,10)"),
    `canvas2d placed the rect somewhere else: ${calls.filter((c) => c.startsWith("moveTo")).join(" ")}`,
  );
  assert.ok(calls.some((c) => c.startsWith("drawImage(") && c.includes(",10,45,30,25")), "canvas2d placed the image");

  const { vector } = renderSceneToSvg(scene, request(), resolver);
  assert.ok(vector!.includes("M10 10"), "svg placed the rect at the same point");
  assert.ok(vector!.includes('x="10" y="45" width="30" height="25"'), "svg placed the image identically");

  // And the reference backend's ink starts there too: transparent just outside, covered just inside.
  const { surface } = renderSceneToSurface(scene, request(), resolver);
  const alpha = (x: number, y: number): number => getSample(surface!, x, y, [0, 0, 0, 0])[3]!;
  assert.ok(alpha(12, 12) > 0.9, "inside the rect");
  assert.equal(Math.round(getSample(surface!, 5, 5, [0, 0, 0, 0])[0]! * 10) / 10, 1, "background outside it");
});

test("a declared capability is honoured, and an undeclared one is REPORTED", () => {
  // The point of a capability table is that it can be checked against behaviour. These three make
  // different promises, and each is held to its own.
  const backends = [referenceBackend(), canvas2dBackend({ ctx: recordingContext().ctx, images: { drawable: () => ({}) } }), svgBackend()];

  for (const b of backends) {
    const c = b.capabilities;
    assert.ok(c.id && c.version, "a backend names itself");
    assert.ok(c.primitives.length > 0, `${c.id} declares what it can draw`);
    // Every backend here claims the full W3C blend set; if one stops, this is where it has to say so.
    assert.equal(c.blendModes.length, BLEND_MODES.length, `${c.id} declares all sixteen blend modes`);
    // A backend that cannot produce a raster surface must not claim a sample format, and vice versa.
    if (c.preservesVector) assert.equal(c.sampleFormats.length, 0, `${c.id} is vector-only`);
    else assert.ok(c.sampleFormats.length > 0, `${c.id} is raster and names its formats`);
  }

  // `everyPrimitive` lays its text out against the built-in AFM metrics, which have no font file
  // behind them and therefore no registered outlines — so the reference backend falls back to boxes
  // and must say so BY NAME. The capability itself is `true`: the backend can draw real glyph shapes
  // when the plan's faces carry them, and which faces a plan uses is a per-render fact that only the
  // report can carry (a capability is consulted before any scene exists).
  const scene = everyPrimitive();
  const ref = renderSceneToSurface(scene, request(), resolver);
  assert.ok(
    ref.report.degradations.some((d) => d.code === "glyph-outlines-unavailable"),
    "the reference backend declares its text limit when it actually hits it",
  );
  assert.equal(referenceBackend().capabilities.glyphOutlines, true);

  // The SVG backend delegates glyph rendering to the viewer, and says that too.
  const svg = renderSceneToSvg(scene, request(), resolver);
  assert.ok(svg.report.degradations.some((d) => d.code === "font-rendering-delegated"));
});

test("every backend reports an unresolvable asset rather than drawing nothing quietly", () => {
  const scene = emptyScene({ x: 0, y: 0, width: 40, height: 40 });
  scene.nodes.push(imageNode("missing", { id: "asset:gone" }, { x: 0, y: 0, width: 40, height: 40 }));
  const none: ResourceResolver = { image: () => null };

  const ref = renderSceneToSurface(scene, request(), none);
  const { ctx } = recordingContext();
  const canvas = renderSceneToCanvas(scene, request(), none, { ctx, images: { drawable: () => ({}) } });
  const svg = renderSceneToSvg(scene, request(), none);

  for (const [name, report] of [
    ["reference", ref.report],
    ["canvas2d", canvas.report],
    ["svg", svg.report],
  ] as const) {
    assert.ok(
      report.degradations.some((d) => d.code === "asset-unresolved" && d.severity === "dropped"),
      `${name} silently dropped a missing asset: ${JSON.stringify(report.degradations)}`,
    );
  }
});

test("every report names its backend, its input digest and whether it is deterministic", () => {
  const scene = everyPrimitive();
  const { ctx } = recordingContext();
  const reports = [
    renderSceneToSurface(scene, request(), resolver).report,
    renderSceneToCanvas(scene, request(), resolver, { ctx, images: { drawable: () => ({}) } }).report,
    renderSceneToSvg(scene, request(), resolver).report,
  ];
  for (const r of reports) {
    assert.ok(r.backend && r.backendVersion, "a report names its backend");
    assert.ok(r.inputDigest.length > 0, "and the digest of what went in");
    assert.ok(r.fonts.length > 0, "and the faces it used");
    assert.equal(typeof r.deterministic, "boolean");
  }
  // Canvas2D depends on installed fonts and platform AA, so it must NOT claim determinism.
  assert.equal(reports[1]!.deterministic, false);
  assert.equal(reports[0]!.deterministic, true, "the reference backend is the deterministic one");
});

test("readback can be turned off, and the report says it was", () => {
  const { ctx } = recordingContext();
  const out = renderSceneToCanvas(everyPrimitive(), request(), resolver, {
    ctx,
    images: { drawable: () => ({}) },
    readback: false,
  });
  assert.equal(out.surface, undefined);
  assert.ok(out.report.degradations.some((d) => d.code === "readback-skipped"));
  void surfaceToBytes;
});

test("`fit` puts the image in the SAME box in all three backends", () => {
  // A 4x4 (square) swatch into a 60x20 (wide) rect. Under `contain` every backend must land it in a
  // 20x20 square centred at x = 30..50 — the flanks empty — and none of them may reach the placement
  // rect's edges. This is the property that was silently false: `fit` was declared on the node and
  // read by nobody, so all three stretched, agreed with each other, and were all wrong together.
  const rect = { x: 20, y: 30, width: 60, height: 20 };
  const scene = emptyScene({ x: 0, y: 0, width: W, height: H });
  scene.nodes.push(
    imageNode("fitted", { id: "asset:swatch", width: 4, height: 4 }, rect, { fit: "contain" }),
  );

  // 4x4 into 60x20 -> scale 5 -> 20x20 at x = 20 + (60-20)/2 = 40.
  const { ctx, calls } = recordingContext();
  renderSceneToCanvas(scene, request(), resolver, { ctx, images: { drawable: () => ({}) } });
  assert.ok(
    calls.some((c) => c.startsWith("drawImage(") && c.includes(",40,30,20,20")),
    `canvas2d ignored fit: ${calls.filter((c) => c.startsWith("drawImage")).join(" ")}`,
  );

  const { vector } = renderSceneToSvg(scene, request(), resolver);
  assert.ok(
    vector!.includes('x="40" y="30" width="20" height="20"'),
    `svg ignored fit: ${vector!.slice(0, 400)}`,
  );

  const { surface } = renderSceneToSurface(scene, request(), resolver);
  const alpha = (x: number, y: number): number => getSample(surface!, x, y, [0, 0, 0, 0])[3]!;
  assert.ok(alpha(50, 40) > 0.9, "reference drew the square in the middle of the rect");
  assert.equal(alpha(25, 40), 0, "and left the left flank empty");
  assert.equal(alpha(75, 40), 0, "and the right flank");
});

test("`cover` is clipped to the placement rect in all three, not left to bleed", () => {
  // A 4x1 (wide) source into a 20x20 (square) rect: `cover` scales to 80x20 and must be cut back to
  // the rect. A backend that draws the placement without clipping paints over its neighbours — which
  // on a slide is a picture spilling across the body text.
  const rect = { x: 40, y: 30, width: 20, height: 20 };
  const wide = createSurface(defaultDescriptor(4, 1));
  fillSurface(wide, [0, 0, 1, 1]);
  const wideResolver: ResourceResolver = { image: () => wide };
  const scene = emptyScene({ x: 0, y: 0, width: W, height: H });
  scene.nodes.push(
    imageNode("covered", { id: "asset:wide", width: 4, height: 1 }, rect, { fit: "cover" }),
  );

  const { surface } = renderSceneToSurface(scene, request(), wideResolver);
  const alpha = (x: number, y: number): number => getSample(surface!, x, y, [0, 0, 0, 0])[3]!;
  assert.ok(alpha(50, 40) > 0.9, "the rect is covered");
  assert.equal(alpha(20, 40), 0, "and nothing spilled to the left of it");
  assert.equal(alpha(75, 40), 0, "or to the right");

  // The other two express the clip rather than rasterizing it, so assert that they EMIT one.
  const { vector } = renderSceneToSvg(scene, request(), wideResolver);
  assert.match(vector!, /<clipPath id="fit\d+"/, "svg emitted a clip for the overflow");
  assert.match(vector!, /clip-path="url\(#fit\d+\)"/, "and referenced it from the image");

  const { ctx, calls } = recordingContext();
  renderSceneToCanvas(scene, request(), wideResolver, { ctx, images: { drawable: () => ({}) } });
  assert.ok(calls.includes("clip()"), `canvas2d drew cover with no clip: ${calls.join(" ")}`);
});

// ── ONE SHAPED PLAN, THREE TARGETS ───────────────────────────────────────────────────────────────
//
// "Browser, headless and export consume the same TextLayoutPlan" is the typography law, and until this
// test it was ASSERTED IN PROSE and false in fact. The deterministic backend draws `PositionedGlyph.
// glyphId` — the shaped glyph. The canvas and SVG backends drew `String.fromCodePoint(glyph.codepoint)`
// one glyph at a time, and a glyph's codepoint is the FIRST codepoint of its cluster: the instant
// shaping fused anything, every other character of that cluster was never drawn. A ligature was a
// missing letter in the browser and in every SVG export, and matched in the eval renderer.

import { buildTestFont, FIXTURE } from "../../text/fixtures/buildTestFont.js";
import { clearGlyphOutlines, fontFileMetricsProvider, parseFont } from "../../text/fontFile.js";
import { planClusterSpans } from "../../text/clusters.js";

/** "AB" through the fixture face's `liga`: two characters, ONE glyph. */
function ligaturePlan() {
  const font = parseFont(buildTestFont({ gsub: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: true });
  const layout = layoutText(
    {
      runs: [
        {
          text: "AB",
          style: {
            font: { family: FIXTURE.family, weight: 400, style: "normal" },
            sizePx: 40,
            color: [0, 0, 0, 1],
          },
        },
      ],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );
  return { font, layout };
}

test("a shaped cluster keeps every character in all three targets", () => {
  const { layout } = ligaturePlan();
  try {
    assert.equal(
      layout.lines[0]!.runs[0]!.glyphs.length,
      1,
      "the fixture face must actually ligate, or this test proves nothing",
    );
    const spans = planClusterSpans(layout);
    assert.equal(spans.length, 1);
    assert.equal(spans[0]!.text, "AB", "the cluster covers BOTH characters");

    const scene = emptyScene({ x: 0, y: 0, width: 200, height: 80 });
    scene.background = solid([1, 1, 1, 1]);
    scene.nodes.push(textNode("t", layout, { x: 10, y: 50 }, { fill: solid([0, 0, 0, 1]) }));
    const req = (): RenderRequest => ({
      region: rectOfSize(200, 80),
      scale: 1,
      target: defaultDescriptor(200, 80),
      policy: DRAFT_POLICY,
    });

    // CANVAS2D — the browser and the Lambda. Every character must reach the platform.
    const { ctx, calls } = recordingContext();
    const canvas = renderSceneToCanvas(scene, req(), resolver, { ctx, images: { drawable: () => ({}) } });
    const drawn = calls
      .filter((c) => c.startsWith("fillText("))
      .map((c) => c.slice("fillText(".length).split(",")[0]!);
    assert.equal(drawn.join(""), "AB", `canvas2d must draw both characters, drew ${drawn.join("")}`);

    // SVG — the export. Same characters, and the cluster pinned at the plan's x.
    const svg = renderSceneToSvg(scene, req(), resolver);
    assert.ok(svg.vector!.includes(">AB<"), `svg must carry both characters: ${svg.vector}`);
    assert.ok(
      svg.vector!.includes(`x="${10 + spans[0]!.x}"`),
      `svg must pin the cluster at the plan's x (${10 + spans[0]!.x}): ${svg.vector}`,
    );

    // REFERENCE — the deterministic path. It draws the plan's GLYPH ID, so it needs no reshaping and
    // must not claim any.
    const ref = renderSceneToSurface(scene, req(), resolver);
    assert.ok(
      !ref.report.degradations.some((d) => d.code === "glyph-outlines-unavailable"),
      "the fixture face has outlines, so the deterministic backend draws real glyphs",
    );
    assert.ok(
      !ref.report.degradations.some((d) => d.code === "text-reshaped-by-platform"),
      "the deterministic backend addresses glyphs by id and hands nothing to a platform",
    );

    // …and BOTH character-drawing backends say so BY NAME, because from there a platform shaper is
    // deciding something the plan already decided.
    for (const [name, report] of [
      ["canvas2d", canvas.report],
      ["svg", svg.report],
    ] as const) {
      assert.ok(
        report.degradations.some((d) => d.code === "text-reshaped-by-platform"),
        `${name} must report that it handed a fused cluster to the platform`,
      );
    }
  } finally {
    clearGlyphOutlines();
  }
});

test("no backend may lay text out for itself", () => {
  // The structural half of the same law. A backend that could call `layoutText` could choose its own
  // line breaks and its own fallback face, and the three targets would diverge in a way no output
  // comparison on one string would ever catch.
  const sources = ["reference.ts", "canvas2d.ts", "svg.ts", "webgpu.ts"];
  for (const file of sources) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(
      !/\blayoutText\b/.test(src),
      `${file} must not lay text out — it consumes the plan the caller already produced`,
    );
  }
});

test("the PDF backend writes every primitive as a file a reader can open: paths, text, the image's pixels", () => {
  const scene = everyPrimitive();
  const { bytes, report } = renderScenesToPdf([scene, scene], resolver, { title: "Two" });
  const text = Buffer.from(bytes).toString("latin1");
  assert.match(text, /^%PDF-1\.4\n/);
  // Every object the cross-reference table names starts where it says: a reader seeks there.
  const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  const rows = text.slice(xref).split("\n").slice(3).filter((r) => / 00000 n $/.test(r));
  rows.forEach((row, i) => assert.ok(text.startsWith(`${i + 1} 0 obj\n`, Number(row.slice(0, 10))), `object ${i + 1} is where the table says`));
  assert.match(text, /\/Count 2 >>/, "a page per scene");
  // 120 × 80 px at 96 dpi is 90 × 60 pt.
  assert.match(text, /\/MediaBox \[0 0 90 60\]/);
  assert.match(text, / re f| m .* l .* h f/, "the background and the rectangle are filled paths");
  assert.match(text, /BT \/F1 20 Tf 1 0 0 -1 [\d.]+ [\d.]+ Tm \(A\) Tj/, "the text is set in a standard face, selectable");
  assert.match(text, /\/BaseFont \/Helvetica /);
  assert.match(text, /\/Subtype \/Image \/Width 4 \/Height 4/, "the image is its pixels");
  assert.deepEqual(report.degradations.filter((d) => d.severity === "dropped"), []);
});
