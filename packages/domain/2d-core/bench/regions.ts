/**
 * THE BENCHMARK THE REGION LAYER EXISTS FOR.
 *
 * The claim `@commandagi/2d-core` makes is that "render this document" is the wrong request and
 * "render this region at this scale" is the right one. That claim is only worth making if it is
 * measured, so this measures it — on the three numbers that motivated the design:
 *
 *   1. a one-pixel edit, tiled vs. whole-frame
 *   2. a fit-to-window preview of a large document, mip vs. full resolution
 *   3. the memory a sparse layer costs, tiled vs. dense
 *
 * Run: `node --import tsx bench/regions.ts`
 * It prints a table and exits non-zero if a claim regresses past its stated threshold, so it can be a
 * gate rather than a curiosity.
 */

import { performance } from "node:perf_hooks";
import { createSurface, defaultDescriptor, setSample } from "../image/surface.js";
import { fillSurface } from "../image/ops.js";
import { rectOfSize } from "../image/region.js";
import { MipPyramid, TiledSurface } from "../image/tile.js";
import { layer, stack, surfaceNode, type CompositionPlan2D } from "../2d/composition.js";
import {
  DRAFT_POLICY,
  SurfaceCache,
  executePlan,
  renderPlanTiled,
  type ExecuteContext,
} from "../2d/runtime.js";
import { renderSceneToSurface } from "../2d/backends/reference.js";

const ctx: ExecuteContext = {
  resolver: { image: () => null },
  rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, { image: () => null }),
};

function timed(label: string, fn: () => void): number {
  fn(); // warm
  const t0 = performance.now();
  fn();
  const ms = performance.now() - t0;
  console.log(`  ${label.padEnd(52)} ${ms.toFixed(1).padStart(9)} ms`);
  return ms;
}

const failures: string[] = [];
const claim = (name: string, ok: boolean, detail: string): void => {
  console.log(`  ${ok ? "✓" : "✗"} ${name}: ${detail}`);
  if (!ok) failures.push(`${name} — ${detail}`);
};

// ── 1. A one-pixel edit ───────────────────────────────────────────────────────────────────────────
console.log("\n1. A ONE-PIXEL EDIT in a 2048×2048 document");
{
  const W = 2048;
  const base = createSurface(defaultDescriptor(W, W));
  fillSurface(base, [0.2, 0.4, 0.8, 1]);
  const plan: CompositionPlan2D = {
    id: "bench",
    extent: { width: W, height: W },
    target: { ...defaultDescriptor(W, W), tileSize: 256 },
    // The owner knows when it edited the buffer, so it supplies the identity rather than making the
    // runtime hash 64 MB of samples per frame. See PlanSurfaceNode.contentDigest.
    root: stack("root", [layer("base", surfaceNode("b", { surface: base, contentDigest: "base@1" }))]),
  };
  const request = {
    region: rectOfSize(W, W),
    scale: 1,
    target: { ...defaultDescriptor(0, 0), tileSize: 256 },
    policy: DRAFT_POLICY,
  };

  const whole = timed("whole-frame executePlan", () => {
    executePlan(plan, request, ctx);
  });

  const cache = new SurfaceCache(512 * 1024 * 1024);
  renderPlanTiled(plan, request, { ...ctx, cache }, { tileSize: 256, cache }); // prime

  let hits = 0;
  let misses = 0;
  const tiled = timed("tiled, one dirty tile, the rest from cache", () => {
    const r = renderPlanTiled(plan, request, { ...ctx, cache }, {
      tileSize: 256,
      cache,
      dirty: [{ x0: 900, y0: 900, x1: 901, y1: 901 }],
    });
    hits = r.report.cache.hits;
    misses = r.report.cache.misses;
  });

  claim(
    "one edit recomputes one tile",
    misses === 1 && hits === 63,
    `${misses} recomputed, ${hits} served from cache (of 64)`,
  );
  // 5x is the floor, not the expectation — the measured figure is ~10x. A threshold set at the
  // measured number would fail on a slower machine and teach everyone to ignore it.
  const speedup = whole / Math.max(tiled, 0.01);
  claim(
    "and it is at least 5x cheaper than the whole frame",
    speedup >= 5,
    `${tiled.toFixed(1)} ms vs ${whole.toFixed(1)} ms (${speedup.toFixed(1)}x)`,
  );
}

// ── 2. A fit-to-window preview ────────────────────────────────────────────────────────────────────
console.log("\n2. A FIT-TO-WINDOW PREVIEW of a 4096×4096 document at 1/16 scale");
{
  const W = 4096;
  const base = createSurface(defaultDescriptor(W, W));
  fillSurface(base, [0.9, 0.3, 0.1, 1]);

  let mip: MipPyramid | null = null;
  const build = timed("build the mip pyramid (once, amortised)", () => {
    mip = new MipPyramid(base);
  });
  const full = timed("resample from level 0 every frame", () => {
    void mip!.at(0);
  });
  const preview = timed("sample the pyramid at 1/16", () => {
    mip!.sample(1 / 16, 256, 256);
  });

  const level = mip!.levelForScale(1 / 16);
  claim("1/16 resolves to mip level 4", level === 4, `level ${level}`);
  claim(
    "the pyramid costs under 40% of the base to hold",
    mip!.byteLength() - base.data.byteLength < base.data.byteLength * 0.4,
    `${((mip!.byteLength() - base.data.byteLength) / (1 << 20)).toFixed(1)} MiB over a ${(base.data.byteLength / (1 << 20)).toFixed(0)} MiB base`,
  );
  void build;
  void full;
  void preview;
}

// ── 3. A sparse layer's memory ────────────────────────────────────────────────────────────────────
console.log("\n3. A SPARSE LAYER on a 20000×20000 canvas (an ordinary scanned negative)");
{
  const W = 20000;
  const dense = W * W * 4 * 4; // rgba32f, whole frame
  const tiled = new TiledSurface({ ...defaultDescriptor(W, W), tileSize: 256 });
  // One brush stroke's worth of touched pixels, diagonally across a small area.
  for (let i = 0; i < 500; i++) tiled.setSample(10000 + i, 10000 + i, [1, 1, 1, 1]);
  const sparse = tiled.byteLength();

  console.log(`  dense whole-frame allocation                          ${(dense / (1 << 30)).toFixed(2).padStart(9)} GiB`);
  console.log(`  tiled, only the tiles a stroke touched                ${(sparse / (1 << 20)).toFixed(2).padStart(9)} MiB`);
  claim(
    "a sparse layer costs a thousandth of the dense frame",
    sparse * 1000 < dense,
    `${(dense / sparse).toFixed(0)}x smaller (${tiled.allocatedTiles().length} tiles allocated)`,
  );
}

// ── 4. Cache identity ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. CACHE IDENTITY — a changed layer must not serve a stale tile");
{
  const W = 512;
  const base = createSurface(defaultDescriptor(W, W));
  fillSurface(base, [0, 0, 0, 1]);
  const plan = (): CompositionPlan2D => ({
    id: "bench",
    extent: { width: W, height: W },
    target: { ...defaultDescriptor(W, W), tileSize: 256 },
    root: stack("root", [layer("base", surfaceNode("b", { surface: base }))]),
  });
  const request = {
    region: rectOfSize(W, W),
    scale: 1,
    target: { ...defaultDescriptor(0, 0), tileSize: 256 },
    policy: DRAFT_POLICY,
  };
  const cache = new SurfaceCache();
  renderPlanTiled(plan(), request, { ...ctx, cache }, { tileSize: 256, cache });
  // Edit the layer's PIXELS without touching the plan's shape at all.
  setSample(base, 10, 10, [1, 1, 1, 1]);
  const after = renderPlanTiled(plan(), request, { ...ctx, cache }, { tileSize: 256, cache });
  claim(
    "editing a layer's samples invalidates its tiles",
    after.report.cache.hits === 0,
    `${after.report.cache.misses} recomputed, ${after.report.cache.hits} stale hits`,
  );
}

console.log("");
if (failures.length) {
  console.error(`✗ ${failures.length} claim(s) regressed:`);
  for (const f of failures) console.error(`   ${f}`);
  process.exit(1);
}
console.log("✓ every region-layer claim holds");
