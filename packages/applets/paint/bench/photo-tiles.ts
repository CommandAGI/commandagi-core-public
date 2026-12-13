/**
 * WHAT A PHOTO EDIT COSTS, MEASURED ON THE PATH THE EDITOR ACTUALLY TAKES.
 *
 * Real `.img.tsx` graphs built with `createDocument` + `addRasterLayer` + `addFilter` + `setAdjustment`,
 * rendered through `renderDocumentWithReport` with the same `DocumentRenderCache` and the same
 * `rasterDigests` that `ui/PhotoEditor.tsx` supplies. Not a substrate fixture.
 *
 * Photo's saving comes from a different half of the mechanism than Paint's. Paint wins on OPERATOR
 * bounds — a stroke declares a 40x40 footprint. Photo wins on LAYER bounds: a placed layer occupies a
 * rect, its filters and adjustments declare `"input"` (they change colour, not coverage), so the whole
 * subtree's reach is that rect and every tile outside it drops the layer from its key entirely.
 *
 * And it measures the case that must NOT get cheaper: an adjustment layer over `backdrop()` genuinely
 * reads everything below it, so retuning one is a whole-document render. Reporting that honestly is
 * the point — a cache that claimed a saving there would be serving a stale picture.
 *
 * Run: `node --import tsx bench/photo-tiles.ts`
 */

import { performance } from "node:perf_hooks";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { fillSurface, rectOfSize } from "@commandagi/2d-core/image";
import {
  addAdjustmentLayer,
  addFilter,
  addRasterLayer,
  createDocument,
  patchLayer,
  setAdjustment,
} from "../src/document";
import { renderDocumentWithReport, type RasterStore } from "../src/photo/plan";
import { photoSurface } from "../src/photo/surface";

const W = 2048;
const TILE = 256;
const TILES = (W / TILE) * (W / TILE);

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

function filled(w: number, h: number, c: [number, number, number, number]) {
  const s = photoSurface(w, h);
  fillSurface(s, c);
  return s;
}

let graph = createDocument({ width: W, height: W });
const rasters: RasterStore = {};
const rasterDigests: Record<string, string> = {};

// A full-canvas base, then three PLACED layers of 512x512 — the ordinary Photo document shape, and the
// one where layer bounds mean something.
const base = addRasterLayer(graph, { name: "base", width: W, height: W });
graph = base.graph;
rasters[base.id] = filled(W, W, [0.5, 0.55, 0.6, 1]);
rasterDigests[base.id] = "base@1";

const placed: string[] = [];
const spots: Array<[number, number]> = [
  [128, 128],
  [1024, 256],
  [640, 1280],
];
for (const [x, y] of spots) {
  const r = addRasterLayer(graph, { name: `placed@${x},${y}`, x, y, width: 512, height: 512 });
  graph = r.graph;
  rasters[r.id] = filled(512, 512, [0.9, 0.3, 0.2, 1]);
  rasterDigests[r.id] = `${r.id}@1`;
  // Each placed layer carries a filter chain, so this measures a real chain and not a bare surface.
  const f = addFilter(graph, r.id, { type: "gaussianBlur", radius: 6 });
  graph = f.graph;
  placed.push(f.id);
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
function run(label: string): Row {
  const t = performance.now();
  const r = renderDocumentWithReport(graph, rasters, { ...options, tiles: { cache } });
  const row: Row = {
    label,
    ms: performance.now() - t,
    recomputed: r.report.tiles!.recomputed,
    reused: r.report.tiles!.reused,
    pixels: r.report.tiles!.pixelsEvaluated,
    bytes: cache.stats().tileBytes,
  };
  rows.push(row);
  return row;
}

const t0 = performance.now();
renderDocumentWithReport(graph, rasters, options);
const wholeMs = performance.now() - t0;
rows.push({
  label: "whole render (no tiles)",
  ms: wholeMs,
  recomputed: TILES,
  reused: 0,
  pixels: W * W,
  bytes: 0,
});

const cold = run("cold tiled render");

// EDIT 1: retune the filter on ONE placed layer.
graph = {
  ...graph,
  nodes: {
    ...graph.nodes,
    [placed[0]!]: {
      ...graph.nodes[placed[0]!]!,
      params: { ...graph.nodes[placed[0]!]!.params, filter: { type: "gaussianBlur", radius: 11 } },
    },
  },
};
const filterEdit = run("retune a filter on one placed layer");

// EDIT 2: hide a placed layer.
graph = patchLayer(graph, placed[1]!, { visible: false });
const hideEdit = run("hide one placed layer");

// EDIT 3: an adjustment layer over the BACKDROP. It reads everything below it, everywhere, so this one
// must NOT get cheaper — and the number below is the check that it did not.
const adj = addAdjustmentLayer(graph, "exposure", {
  name: "exposure",
  adjustment: { type: "exposure", ev: 0.3, offset: 0, gamma: 1 },
});
graph = adj.graph;
const addAdjust = run("add a whole-document adjustment layer");
graph = setAdjustment(graph, adj.id, { type: "exposure", ev: 0.8, offset: 0, gamma: 1 });
const adjustEdit = run("retune that adjustment layer");

console.log(
  `\nPHOTO — ${W}x${W}, ${TILE}px tiles (${TILES}), 1 base + 3 placed 512x512 layers with blur chains\n`,
);
console.log(
  "  " +
    "case".padEnd(38) +
    "px evaluated".padStart(14) +
    "recomp".padStart(8) +
    "reused".padStart(8) +
    "cache MB".padStart(10) +
    "ms".padStart(10),
);
for (const r of rows)
  console.log(
    "  " +
      r.label.padEnd(38) +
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
// A 512x512 layer at (128,128) covers 4 tiles; a blur(6) halo can reach into the neighbouring ring.
claim(
  "a filter edit costs the layer's tiles, not the document",
  filterEdit.recomputed <= 16,
  `${filterEdit.recomputed} recomputed, ${filterEdit.reused} reused (of ${TILES})`,
);
claim(
  "hiding a layer costs the layer's tiles",
  hideEdit.recomputed <= 16,
  `${hideEdit.recomputed} recomputed, ${hideEdit.reused} reused (of ${TILES})`,
);
// BOTH of these, and the first is the premise. An earlier draft of this bench passed an Adjustment
// object where `addAdjustmentLayer` wanted an AdjustmentType, so the layer compiled to `empty`, got
// pruned out of every tile, and reported 0 recomputed — a spectacular saving on a layer that was not
// there. The check that the layer EXISTS is what caught it.
claim(
  "adding a whole-document adjustment invalidates every tile",
  addAdjust.recomputed === TILES,
  `${addAdjust.recomputed} recomputed (of ${TILES}) — if this is 0 the layer compiled to nothing`,
);
claim(
  "a WHOLE-DOCUMENT adjustment costs the whole document, and says so",
  adjustEdit.recomputed === TILES,
  `${adjustEdit.recomputed} recomputed (of ${TILES}) — an adjustment layer reads everything below it`,
);
if (failures.length) {
  console.error(`\n${failures.length} claim(s) regressed:\n  ${failures.join("\n  ")}\n`);
  process.exit(1);
}
console.log("");
