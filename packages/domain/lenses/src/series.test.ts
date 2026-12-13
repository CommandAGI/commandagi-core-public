// The series lens as a scene. Asserted against the CHART'S OWN definition — a value's y is where the
// linear map from [min,max] onto the plot box puts it — rather than against what the compiler emitted,
// and then rendered through two backends to show the description is genuinely backend-independent.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { rectOfSize } from "@commandagi/2d-core/image";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { defaultDescriptor, withExtent, getSample } from "@commandagi/2d-core/image";
import { renderSceneToSurface } from "@commandagi/2d-core/2d/backends/reference";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { compileSeriesScene, parseSeries, seriesBounds, fmtNum, shortT } from "./series.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const EXTENT = { width: 400, height: 240 };
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: EXTENT,
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const VALUES = [10, 12, 9, 15, 11];

test("the aliases saved documents actually use are all still read", () => {
  // This compiler REPLACES the renderer that accepted these, so narrowing what it reads would break
  // stored `.vizx` files rather than refactor them. Each alias below appears in the shape the lens
  // registry's own docblock documents.
  const viaClose = parseSeries({ points: [{ date: "2026-01-01", open: 1, high: 3, low: 0, close: 2 }] })!;
  assert.equal(viaClose[0]!.t, "2026-01-01");
  assert.deepEqual([viaClose[0]!.o, viaClose[0]!.h, viaClose[0]!.l, viaClose[0]!.c], [1, 3, 0, 2]);

  const viaCi = parseSeries({ series: [{ x: 5, mean: 2, p10: 1, p90: 3 }] })!;
  assert.deepEqual([viaCi[0]!.t, viaCi[0]!.value, viaCi[0]!.lo, viaCi[0]!.hi], ["5", 2, 1, 3]);

  // A bare array of numbers is a series too, indexed by position.
  assert.deepEqual(parseSeries([4, 5])!.map((p) => [p.t, p.value]), [["0", 4], ["1", 5]]);

  // And unreadable data is NULL, not an empty chart — a caller shows its own "no data" state.
  assert.equal(parseSeries({}), null);
  assert.equal(parseSeries({ points: [] }), null);
});

test("a flat series still has a range, instead of dividing by zero", () => {
  const b = seriesBounds([{ t: "a", value: 7 }, { t: "b", value: 7 }])!;
  assert.ok(b.max > b.min, `${b.min}..${b.max}`);
  assert.ok(b.min < 7 && b.max > 7, "and 7 is inside it");
});

test("a point lands where the chart's own linear map puts it", () => {
  const scene = compileSeriesScene(input({ points: VALUES }))!;
  const b = seriesBounds(parseSeries({ points: VALUES })!)!;

  // The definition, restated here from the axes rather than from the compiler: 40px left gutter, 8px
  // top/right, 20px bottom; value maps linearly onto the plot box, inverted because y grows downward.
  const plotW = EXTENT.width - 40 - 8;
  const plotH = EXTENT.height - 8 - 20;
  const yOf = (v: number) => 8 + plotH * (1 - (v - b.min) / (b.max - b.min));
  const xOf = (i: number) => 40 + (i / (VALUES.length - 1)) * plotW;

  const line = scene.nodes.find((n) => n.id === "line")!;
  assert.equal(line.kind, "path");
  const pts = line.kind === "path" ? line.path.subpaths[0]! : null!;
  assert.equal(pts.segments.length, VALUES.length - 1);
  const got = [pts.start, ...pts.segments.map((s) => s.to)];
  VALUES.forEach((v, i) => {
    assert.ok(Math.abs(got[i]!.x - xOf(i)) < 1e-9, `x${i}: ${got[i]!.x} != ${xOf(i)}`);
    assert.ok(Math.abs(got[i]!.y - yOf(v)) < 1e-9, `y${i}: ${got[i]!.y} != ${yOf(v)}`);
  });
  // The highest value is nearest the top, which is the assertion that catches a flipped axis.
  assert.ok(yOf(15) < yOf(9));
});

test("OHLC produces candles whose body spans open..close and whose colour is the direction", () => {
  const scene = compileSeriesScene(
    input({ points: [{ t: "a", o: 10, h: 12, l: 9, c: 11 }, { t: "b", o: 11, h: 11.5, l: 8, c: 9 }] }),
  )!;
  const candles = scene.nodes.find((n) => n.id === "candles")!;
  assert.equal(candles.kind, "group");
  const children = candles.kind === "group" ? candles.children : [];
  // Two candles, each a wick and a body.
  assert.deepEqual(children.map((c) => c.id), ["wick-0", "body-0", "wick-1", "body-1"]);

  const strokeOf = (id: string) => {
    const n = children.find((c) => c.id === id)!;
    return n.kind === "path" && n.stroke?.paint.kind === "solid" ? n.stroke.paint.color : null;
  };
  const up = strokeOf("body-0")!;
  const down = strokeOf("body-1")!;
  assert.notDeepEqual(up, down, "an up candle and a down candle are not the same colour");
  assert.ok(up[1] > up[0], "up is the green token (more green than red)");
  assert.ok(down[0] > down[1], "down is the red token");
});

test("a confidence band is one closed envelope, out along hi and back along lo", () => {
  const scene = compileSeriesScene(
    input({ points: [{ t: "a", value: 5, lo: 4, hi: 6 }, { t: "b", value: 6, lo: 5, hi: 7 }] }),
  )!;
  const band = scene.nodes.find((n) => n.id === "band")!;
  assert.equal(band.kind, "path");
  const sp = band.kind === "path" ? band.path.subpaths[0]! : null!;
  assert.equal(sp.closed, true);
  assert.equal(sp.segments.length + 1, 4, "two hi points out, two lo points back");
  // It is drawn UNDER the line, so it cannot hide it.
  assert.ok(scene.nodes.findIndex((n) => n.id === "band") < scene.nodes.findIndex((n) => n.id === "line"));
  // `band: false` turns it off, and the rest of the chart is unaffected.
  const off = compileSeriesScene(
    input({ points: [{ t: "a", value: 5, lo: 4, hi: 6 }] }, { spec: { band: false } }),
  )!;
  assert.equal(off.nodes.some((n) => n.id === "band"), false);
});

test("hover is an INPUT to the scene, so a thumbnail and a hovered chart differ by a value", () => {
  const plain = compileSeriesScene(input({ points: VALUES }))!;
  assert.equal(plain.nodes.some((n) => n.id === "markers"), false);

  const hovered = compileSeriesScene(input({ points: VALUES }, { interaction: { hover: 2 } }))!;
  const markers = hovered.nodes.find((n) => n.id === "markers")!;
  assert.equal(markers.kind, "group");
  assert.deepEqual(
    markers.kind === "group" ? markers.children.map((c) => c.id) : [],
    ["crosshair-2", "dot-2"],
  );

  // An annotation highlight and a hover are the same mechanism, and they merge rather than stack.
  const both = compileSeriesScene(
    input({ points: VALUES }, { interaction: { hover: 2, highlighted: [2, 4] } }),
  )!;
  const ids = both.nodes.find((n) => n.id === "markers")!;
  assert.deepEqual(
    ids.kind === "group" ? ids.children.map((c) => c.id) : [],
    ["crosshair-2", "dot-2", "crosshair-4", "dot-4"],
  );
});

test("axis text goes through the ONE layout engine, not through ctx.textAlign", () => {
  const scene = compileSeriesScene(input({ points: VALUES }))!;
  const grid = scene.nodes.find((n) => n.id === "grid")!;
  const labels = (grid.kind === "group" ? grid.children : []).filter((n) => n.kind === "text");
  assert.equal(labels.length, 4, "four gridlines, four value labels");
  for (const n of labels) {
    assert.equal(n.kind, "text");
    if (n.kind !== "text") continue;
    assert.ok(n.layout.digest.length > 0, "a real TextLayoutPlan, with an identity");
    assert.ok(n.layout.lines.length === 1);
    // Right-aligned into the 40px gutter: the label's box ends at x = 35 and never crosses the axis.
    assert.ok(n.origin.x + n.layout.width <= 35 + 1e-9, `${n.origin.x} + ${n.layout.width} > 35`);
  }
});

test("the formatters are the ones the gutter can hold", () => {
  assert.equal(fmtNum(1_500_000_000), "1.5B");
  assert.equal(fmtNum(2_400_000), "2.4M");
  assert.equal(fmtNum(1234), "1.2k");
  assert.equal(fmtNum(101), "101");
  assert.equal(fmtNum(1.5), "1.50");
  assert.equal(fmtNum(0.125), "0.125");
  assert.equal(shortT("2026-01-02T03:04:05Z"), "2026-01-02");
  assert.equal(shortT("a-very-long-category-name"), "a-very-long-");
});

test("ONE description, two backends — which is the entire point of compiling a chart", () => {
  const scene = compileSeriesScene(input({ points: VALUES }))!;

  // Rasterized deterministically: this is the thumbnail path, and it exists at all only because the
  // chart stopped being a sequence of canvas calls.
  const { surface, report } = renderSceneToSurface(
    scene,
    { region: rectOfSize(EXTENT.width, EXTENT.height), scale: 1, target: withExtent(defaultDescriptor(0, 0), 0, 0), policy: DRAFT_POLICY },
    { image: () => null },
  );
  assert.equal(surface!.descriptor.extent.width, EXTENT.width);
  assert.ok(report.deterministic, "a thumbnail that differs between runs is not a thumbnail");
  // Ink somewhere along the value line rather than an empty frame.
  let inked = 0;
  for (let x = 40; x < EXTENT.width - 8; x++)
    for (let y = 8; y < EXTENT.height - 20; y++) if (getSample(surface!, x, y, [0, 0, 0, 0])[3]! > 0.5) inked++;
  assert.ok(inked > 200, `the chart drew something (${inked} covered pixels)`);

  // And as vector, from the same scene, for an export.
  const { vector } = renderSceneToSvg(
    scene,
    { region: rectOfSize(EXTENT.width, EXTENT.height), scale: 1, target: withExtent(defaultDescriptor(0, 0), 0, 0), policy: DRAFT_POLICY },
    { image: () => null },
  );
  assert.match(vector!, /<svg/);
  assert.match(vector!, /<path/, "the geometry is vector, not a rasterized image");
  assert.match(vector!, /<text/, "and the labels are real text an export can select");
});

test("a box too small to plot in returns null rather than a scene with negative extents", () => {
  assert.equal(compileSeriesScene(input({ points: VALUES }, { extent: { width: 20, height: 240 } })), null);
  assert.equal(compileSeriesScene(input({ points: VALUES }, { extent: { width: 400, height: 10 } })), null);
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  // A palette is a small closed set of design tokens supplied by the caller, so an unreadable one is a
  // caller bug. Silently substituting would put a chart on screen in a colour nobody chose.
  assert.throws(
    () => compileSeriesScene(input({ points: VALUES }, { palette: { ...DEFAULT_LENS_PALETTE, accent: "var(--nope)" } })),
    /accent/,
  );
});
