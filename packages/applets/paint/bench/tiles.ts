/**
 * WHAT A BRUSH STROKE COSTS, MEASURED ON THE PATH THE EDITOR ACTUALLY TAKES.
 *
 * Not a substrate fixture: this builds a real `.paint.tsx` graph with `createDocument` + `addLayer` +
 * `addStroke`, and renders it through `renderDocumentWithReport` — the same function
 * `ui/PaintEditor.tsx`'s static path calls, with the same `DocumentRenderCache` and the same
 * `rasterDigests` the editor supplies. A benchmark that measured `renderPlanTiled` on a hand-built
 * plan would be measuring the claim rather than the product.
 *
 * The claim under test: committing one stroke costs the tiles that stroke's declared footprint can
 * reach, not the document.
 *
 * Run: `node --import tsx bench/tiles.ts`
 * Exits non-zero if a claim regresses, so it can be a gate rather than a curiosity.
 */

import { performance } from "node:perf_hooks";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { fillSurface, rectOfSize } from "@commandagi/2d-core/image";
import { addLayer, addStroke, createDocument } from "../src/document";
import { renderDocumentWithReport, type RasterStore } from "../src/plan";
import { paintSurface } from "../src/surface";
import type { StrokeParams } from "../src/brush";

const W = 2048;
const TILE = 256;
const TILES = (W / TILE) * (W / TILE);

const brush = { kind: "round" as const, size: 18, opacity: 1, flow: 1, spacing: 0.15, jitter: 0 };

/** A short stroke — roughly 40x40 of ink, the motivating case. */
/**
 * Deterministic digit grouping, NOT `toLocaleString`. A benchmark's output is compared across runs
 * and across machines, so reading the ambient locale is wrong twice over: it is banned by
 * `i18n/no-bare-tolocale` because it silently renders differently per environment, and a number
 * that groups with a space on one developer's box and a comma on another is not a measurement you
 * can diff. Fixed separator, no Intl.
 */
function grouped(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function strokeAt(x: number, y: number): StrokeParams {
  return {
    points: [
      { x, y, pressure: 1, t: 0 },
      { x: x + 14, y: y + 8, pressure: 1, t: 16 },
      { x: x + 22, y: y + 22, pressure: 1, t: 32 },
    ],
    brush,
    color: [0.1, 0.1, 0.1, 1],
  };
}

// A document that already has a history: 40 committed strokes scattered over the canvas, each a live
// `effect` node. This is what makes the measurement honest — on an empty document there is nothing for
// a whole-plan digest to be wrong about.
let graph = createDocument({ width: W, height: W });
const added = addLayer(graph, { name: "base" });
graph = added.graph;
const base = paintSurface(W, W);
fillSurface(base, [0.93, 0.92, 0.9, 1]);
const rasters: RasterStore = { [added.id]: base };
const rasterDigests = { [added.id]: "base@1" };

let chain = added.id;
for (let i = 0; i < 40; i++) {
  const r = addStroke(graph, chain, strokeAt(80 + (i % 8) * 240, 80 + Math.floor(i / 8) * 240), {});
  graph = r.graph;
  chain = r.id;
}

const options = { scale: 1, rasterDigests, region: rectOfSize(W, W) };
const cache = new DocumentRenderCache({ tileSize: TILE, maxBytes: 512 * 1024 * 1024 });

interface Row {
  label: string;
  ms: number;
  recomputed: number;
  reused: number;
  pixels: number;
  bytes: number;
}
const rows: Row[] = [];

function timed(
  label: string,
  fn: () => { ms: number; recomputed: number; reused: number; pixels: number },
): Row {
  const r = fn();
  const row: Row = { label, ...r, bytes: cache.stats().tileBytes };
  rows.push(row);
  return row;
}

// ── the whole-render baseline ─────────────────────────────────────────────────────────────────────
const t0 = performance.now();
const whole = renderDocumentWithReport(graph, rasters, options);
const wholeMs = performance.now() - t0;
rows.push({
  label: "whole render (no tiles)",
  ms: wholeMs,
  recomputed: TILES,
  reused: 0,
  pixels: W * W,
  bytes: 0,
});
void whole;

// ── cold, through the cache ───────────────────────────────────────────────────────────────────────
const cold = timed("cold tiled render", () => {
  const t = performance.now();
  const r = renderDocumentWithReport(graph, rasters, { ...options, tiles: { cache } });
  return {
    ms: performance.now() - t,
    recomputed: r.report.tiles!.recomputed,
    reused: r.report.tiles!.reused,
    pixels: r.report.tiles!.pixelsEvaluated,
  };
});

// ── ONE more stroke, committed exactly as the editor commits it ───────────────────────────────────
const newStroke = strokeAt(1100, 700);
const committed = addStroke(graph, chain, newStroke, {});
graph = committed.graph;

const edit = timed("+1 stroke (the motivating case)", () => {
  const t = performance.now();
  const r = renderDocumentWithReport(graph, rasters, { ...options, tiles: { cache } });
  return {
    ms: performance.now() - t,
    recomputed: r.report.tiles!.recomputed,
    reused: r.report.tiles!.reused,
    pixels: r.report.tiles!.pixelsEvaluated,
  };
});

// ── a viewport request after the edit ─────────────────────────────────────────────────────────────
const viewport = timed("512x512 viewport, unchanged document", () => {
  const t = performance.now();
  const r = renderDocumentWithReport(graph, rasters, {
    ...options,
    region: { x0: 512, y0: 512, x1: 1024, y1: 1024 },
    tiles: { cache },
  });
  return {
    ms: performance.now() - t,
    recomputed: r.report.tiles!.recomputed,
    reused: r.report.tiles!.reused,
    pixels: r.report.tiles!.pixelsEvaluated,
  };
});

// ── report ────────────────────────────────────────────────────────────────────────────────────────
console.log(`\nPAINT — ${W}x${W}, ${TILE}px tiles (${TILES}), 41 live stroke nodes\n`);
console.log(
  "  " +
    "case".padEnd(34) +
    "px evaluated".padStart(14) +
    "recomp".padStart(8) +
    "reused".padStart(8) +
    "cache MB".padStart(10) +
    "ms".padStart(10),
);
for (const r of rows)
  console.log(
    "  " +
      r.label.padEnd(34) +
      grouped(r.pixels).padStart(14) +
      String(r.recomputed).padStart(8) +
      String(r.reused).padStart(8) +
      (r.bytes / 1048576).toFixed(1).padStart(10) +
      r.ms.toFixed(1).padStart(10),
  );

const failures: string[] = [];
const claim = (name: string, ok: boolean, detail: string): void => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
  if (!ok) failures.push(`${name} — ${detail}`);
};

console.log("");
claim("cold render fills every tile", cold.recomputed === TILES, `${cold.recomputed} of ${TILES}`);
claim(
  "one stroke costs a handful of tiles",
  edit.recomputed <= 2,
  `${edit.recomputed} recomputed, ${edit.reused} reused (of ${TILES})`,
);
claim(
  "one stroke costs a fraction of the document's pixels",
  edit.pixels * 20 < W * W,
  `${grouped(edit.pixels)} of ${grouped(W * W)} (${((100 * edit.pixels) / (W * W)).toFixed(2)}%)`,
);
claim(
  "an unchanged viewport recomputes nothing",
  viewport.recomputed === 0,
  `${viewport.recomputed} recomputed, ${viewport.reused} reused`,
);
// 5x is the floor, not the expectation. A threshold set at the measured number fails on a slower
// machine and teaches everyone to ignore it.
claim(
  "the edit is much cheaper than a whole render",
  wholeMs / Math.max(edit.ms, 0.01) > 5,
  `${(wholeMs / Math.max(edit.ms, 0.01)).toFixed(1)}x (${wholeMs.toFixed(1)}ms -> ${edit.ms.toFixed(1)}ms)`,
);

if (failures.length) {
  console.error(`\n${failures.length} claim(s) regressed:\n  ${failures.join("\n  ")}\n`);
  process.exit(1);
}
console.log("");
