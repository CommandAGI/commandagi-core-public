/**
 * THE TILE CACHE — correctness first, then the saving.
 *
 * `renderPlanTiled` had a cache whose key was the WHOLE plan's digest, so every edit changed every
 * tile's key and the cache only ever paid for re-renders where the document had not changed at all.
 * Keying on `planDigestForRegion` — the plan pruned to what can reach one tile — is what makes a
 * 40x40 brush stroke cost one tile in a 20000x20000 document. It is also, obviously, the kind of
 * change that can serve a stale picture if the pruning is wrong by one pixel.
 *
 * So every test here is anchored on something that is NOT this code path:
 *
 *   - the WHOLE render of the same plan (`executePlan`), which shares no tiling and no key logic;
 *   - a premise assertion, so an invariant cannot pass because nothing happened. "All tiles reused"
 *     is trivially true of an empty cache, and "the picture is unchanged" is trivially true of an
 *     edit that did nothing.
 *
 * And every fixture puts its effect ACROSS A TILE BOUNDARY. A stroke entirely inside one tile proves
 * nothing: the halo logic can be deleted and the test still passes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createSurface,
  defaultDescriptor,
  getSample,
  setSample,
  type Sample,
  type Surface2D,
} from "../image/surface.js";
import { blurSupport } from "../image/ops.js";
import { rectOfSize, type PixelRect } from "../image/region.js";
import {
  effect,
  layer,
  planDigestForRegion,
  planNodeBounds,
  stack,
  surfaceNode,
  type CompositionPlan2D,
  type PlanNode,
} from "./composition.js";
import {
  DRAFT_POLICY,
  SurfaceCache,
  executePlan,
  planLocalityHooks,
  renderPlanTiled,
  type ExecuteContext,
  type RenderRequest,
  type ResourceResolver,
} from "./runtime.js";
import { DocumentRenderCache } from "./doccache.js";
import { renderSceneToSurface } from "./backends/reference.js";

const N = 256;
const TILE = 64;

// ── a STAMP operator: the smallest honest stand-in for a brush stroke ─────────────────────────────
//
// Document-space parameters (so it needs `OperatorRunContext`), zero read support (a deposit brush
// composites, it does not sample), and a DECLARED write rect. Those three facts are exactly what a
// real `paint.stroke` has, which is why this stands in for it here.

interface StampParams {
  x: number;
  y: number;
  size: number;
  color: [number, number, number, number];
}

const stampBounds = (p: StampParams): PixelRect => ({
  x0: Math.floor(p.x),
  y0: Math.floor(p.y),
  x1: Math.ceil(p.x + p.size),
  y1: Math.ceil(p.y + p.size),
});

function runStamp(input: Surface2D, p: StampParams, origin: { x: number; y: number }): Surface2D {
  const out = input;
  const { width, height } = out.descriptor.extent;
  for (let dy = 0; dy < p.size; dy++)
    for (let dx = 0; dx < p.size; dx++) {
      const x = Math.floor(p.x) + dx - origin.x;
      const y = Math.floor(p.y) + dy - origin.y;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      setSample(out, x, y, p.color);
    }
  return out;
}

/** `declareBounds: false` is the CONTROL — the same operator that has not thought about its footprint. */
function stampResolver(declareBounds = true): ResourceResolver {
  return {
    image: () => null,
    resolveOperator: (operator, params) => {
      if (operator !== "test.stamp") {
        return { kind: "refuse", code: "operator-undefined", detail: operator };
      }
      const p = params as unknown as StampParams;
      return {
        kind: "execute-derived",
        identity: "test/stamp@1#none",
        implementation: "test/stamp",
        deterministic: true,
        support: 0,
        ...(declareBounds ? { bounds: stampBounds(p) } : {}),
        run: (input, context) => runStamp(input, p, context.origin),
      };
    },
  };
}

function ctxFor(resolver: ResourceResolver): ExecuteContext {
  return { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) };
}

function baseSurface(): Surface2D {
  const s = createSurface(defaultDescriptor(N, N));
  // A hard vertical edge ON a tile boundary (x = 128, a multiple of 64) plus a diagonal ramp. A
  // constant field would let a broken halo pass: a blur of a constant is that constant.
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      setSample(s, x, y, x < 128 ? [0.9, 0.8, 0.2, 1] : [0.1, 0.2, 0.7, 1]);
  return s;
}

const stampNode = (id: string, input: PlanNode, p: StampParams): PlanNode =>
  effect(id, input, { op: "operator", operator: "test.stamp", params: p as unknown as Record<string, unknown> });

function planWith(base: Surface2D, stamps: Array<[string, StampParams]>, blurRadius: number | null): CompositionPlan2D {
  let node: PlanNode = surfaceNode("base", { surface: base, contentDigest: "base@1" });
  for (const [id, p] of stamps) node = stampNode(id, node, p);
  if (blurRadius !== null) node = effect("blur", node, { op: "blur", radius: blurRadius });
  return {
    id: "doc",
    extent: { width: N, height: N },
    target: { ...defaultDescriptor(N, N), tileSize: TILE },
    root: stack("root", [layer("l", node)]),
  };
}

function request(region: PixelRect, scale = 1): RenderRequest {
  return { region, scale, target: { ...defaultDescriptor(0, 0), tileSize: TILE }, policy: DRAFT_POLICY };
}

function worstDiff(a: Surface2D, b: Surface2D): number {
  assert.deepEqual(a.descriptor.extent, b.descriptor.extent, "compared surfaces must have one extent");
  const p: Sample = [0, 0, 0, 0];
  const q: Sample = [0, 0, 0, 0];
  let worst = 0;
  const { width, height } = a.descriptor.extent;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      getSample(a, x, y, p);
      getSample(b, x, y, q);
      for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(p[c]! - q[c]!));
    }
  return worst;
}

// ── 1. tiled == whole, with the effect ACROSS a boundary ──────────────────────────────────────────

test("a tiled render equals the whole render EXACTLY, with a stamp straddling a tile boundary", () => {
  // x = 120..136 crosses the boundary at 128; y = 60..76 crosses the one at 64. Both axes, so a halo
  // dropped on either one shows up. A stamp inside a single tile would prove nothing.
  const p: StampParams = { x: 120, y: 60, size: 16, color: [1, 0, 0, 1] };
  assert.ok(p.x < 128 && p.x + p.size > 128, "PREMISE: the stamp must cross the x tile boundary");
  assert.ok(p.y < 64 && p.y + p.size > 64, "PREMISE: the stamp must cross the y tile boundary");

  const plan = planWith(baseSurface(), [["s1", p]], 6);
  const ctx = ctxFor(stampResolver());
  const req = request(rectOfSize(N, N));

  const whole = executePlan(plan, req, ctx).surface!;
  const tiled = renderPlanTiled(plan, req, ctx, { tileSize: TILE }).surface!;
  assert.equal(worstDiff(whole, tiled), 0, "tiled and whole must be identical to the last bit");
});

test("a tiled render with a WARM cache still equals the whole render after an edit", () => {
  // The dangerous case: the cache is populated from one document state and then asked about another.
  // A pruning bug does not show on a cold cache — it shows here, as a tile nobody recomputed.
  const base = baseSurface();
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const ctx = ctxFor(stampResolver());
  const req = request(rectOfSize(N, N));

  const before = planWith(base, [["s1", { x: 120, y: 60, size: 16, color: [1, 0, 0, 1] }]], 6);
  const first = renderPlanTiled(before, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.ok(first.report.tiles!.recomputed > 0, "PREMISE: the first render must have populated the cache");
  assert.ok(cache.size > 0, "PREMISE: the cache must be non-empty before the edit");

  const after = planWith(
    base,
    [
      ["s1", { x: 120, y: 60, size: 16, color: [1, 0, 0, 1] }],
      ["s2", { x: 20, y: 200, size: 12, color: [0, 1, 0, 1] }],
    ],
    6,
  );
  const tiled = renderPlanTiled(after, req, { ...ctx, cache }, { tileSize: TILE, cache }).surface!;
  const whole = executePlan(after, req, ctx).surface!;
  assert.equal(worstDiff(whole, tiled), 0, "a warm cache must not change the picture");
});

// ── 2. THE HALO, in the KEY rather than in the render ─────────────────────────────────────────────

/**
 * The render-path halo has its own test (`graphics.test.ts`: "a tiled blur agrees EXACTLY..."). This
 * is the SECOND halo, and it is the one this change introduces: a tile's KEY must be inflated by the
 * plan's reach too, or a stroke landing just outside a tile leaves that tile in cache while the
 * correct picture for it has changed.
 *
 * Deleting the `inflateRect(roi, support)` in `regionDigestInput`'s effect arm turns this red, because
 * the second render then serves the first render's tile 0.
 */
test("an edit OUTSIDE a tile but within the plan's reach still invalidates that tile", () => {
  const base = baseSurface();
  const reach = blurSupport(6, 3);
  assert.ok(reach > 2, `PREMISE: blur(6) must reach further than the gap being tested (reach ${reach})`);

  // The stamp sits entirely in tile column 1 (x >= 64), two pixels past the boundary — so it never
  // touches tile 0, and only the blur above it carries its ink across.
  const inner: StampParams = { x: 66, y: 30, size: 8, color: [1, 0, 1, 1] };
  assert.ok(inner.x > TILE, "PREMISE: the stamp must be OUTSIDE tile 0");
  assert.ok(inner.x - TILE < reach, "PREMISE: the stamp must be INSIDE the blur's reach from tile 0");

  const tile0 = { x0: 0, y0: 0, x1: TILE, y1: TILE };
  const req = request(tile0);
  const ctx = ctxFor(stampResolver());

  const without = planWith(base, [], 6);
  const withStamp = planWith(base, [["s", inner]], 6);

  // PREMISE: the stamp really does change tile 0's pixels. Without this the test could pass because
  // the two pictures were identical all along, which is the classic way a cache test proves nothing.
  const wholeWithout = executePlan(without, req, ctx).surface!;
  const wholeWith = executePlan(withStamp, req, ctx).surface!;
  assert.ok(
    worstDiff(wholeWithout, wholeWith) > 0.01,
    "PREMISE: an out-of-tile stamp within blur reach must visibly change tile 0",
  );

  // And the keys must differ, which is what the cache actually consults.
  const hooks = planLocalityHooks(ctx.resolver, DRAFT_POLICY);
  assert.notEqual(
    planDigestForRegion(without, tile0, hooks),
    planDigestForRegion(withStamp, tile0, hooks),
    "the tile's key must notice a change that reaches it through the halo",
  );

  // End to end: warm the cache on one document, render the other, and demand the whole render.
  const cache = new SurfaceCache(64 * 1024 * 1024);
  renderPlanTiled(without, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.ok(cache.size > 0, "PREMISE: the cache must hold tile 0 before the edit");
  const served = renderPlanTiled(withStamp, req, { ...ctx, cache }, { tileSize: TILE, cache }).surface!;
  assert.equal(worstDiff(wholeWith, served), 0, "the cache must not serve the pre-edit tile");
});

test("a change FAR outside a tile is pruned out of its key", () => {
  // The other half of the same claim, and the one that makes the mechanism worth having: past the
  // reach, the key must be IDENTICAL, or nothing is ever reused.
  const base = baseSurface();
  const tile0 = { x0: 0, y0: 0, x1: TILE, y1: TILE };
  const hooks = planLocalityHooks(stampResolver(), DRAFT_POLICY);
  const far: StampParams = { x: 200, y: 200, size: 12, color: [0, 1, 1, 1] };
  assert.ok(far.x - TILE > blurSupport(6, 3), "PREMISE: the stamp must be beyond the blur's reach");

  assert.equal(
    planDigestForRegion(planWith(base, [], 6), tile0, hooks),
    planDigestForRegion(planWith(base, [["s", far]], 6), tile0, hooks),
    "a stamp beyond the plan's reach must not appear in a tile's key at all",
  );
});

// ── 3. THE MOTIVATING CASE: one stroke, one tile ──────────────────────────────────────────────────

test("adding one small stroke recomputes only the tiles it can reach", () => {
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const req = request(rectOfSize(N, N));
  const tilesAcross = N / TILE;
  const total = tilesAcross * tilesAcross;

  const before = planWith(base, [], null);
  const cold = renderPlanTiled(before, req, { ...ctx, cache }, { tileSize: TILE, cache });
  // PREMISE: the cold render really did fill every tile, so "reused" below means something.
  assert.equal(cold.report.tiles!.total, total, `PREMISE: ${total} tiles`);
  assert.equal(cold.report.tiles!.recomputed, total, "PREMISE: a cold render recomputes everything");
  assert.equal(cache.size, total, "PREMISE: the cache must hold every tile before the edit");

  // A 12x12 stroke inside ONE tile, in a 256x256 document. 144 of 65536 pixels.
  const stroke: StampParams = { x: 140, y: 76, size: 12, color: [1, 1, 1, 1] };
  const b = stampBounds(stroke);
  assert.ok(
    (b.x1 - b.x0) * (b.y1 - b.y0) * 40 < N * N,
    "PREMISE: the mutation must be small relative to the document, or 'few tiles' is meaningless",
  );

  const after = planWith(base, [["s", stroke]], null);
  const warm = renderPlanTiled(after, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.equal(warm.report.tiles!.recomputed, 1, "one stroke inside one tile must cost one tile");
  assert.equal(warm.report.tiles!.reused, total - 1);
  assert.equal(
    worstDiff(executePlan(after, req, ctx).surface!, warm.surface!),
    0,
    "and the cheap answer must be the same answer",
  );
});

test("an operator that does NOT declare its footprint recomputes everything — safely", () => {
  // The control. `bounds` is optional and absent means "global", so an operator nobody has thought
  // about degrades to the old behaviour: expensive, never wrong. A test that only exercised the
  // declared path would not notice this arm being deleted.
  const base = baseSurface();
  const ctx = ctxFor(stampResolver(false));
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const req = request(rectOfSize(N, N));
  const total = (N / TILE) * (N / TILE);

  renderPlanTiled(planWith(base, [], null), req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.equal(cache.size, total, "PREMISE: cache warm");

  const after = planWith(base, [["s", { x: 140, y: 76, size: 12, color: [1, 1, 1, 1] }]], null);
  const warm = renderPlanTiled(after, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.equal(warm.report.tiles!.recomputed, total, "an undeclared footprint must invalidate everything");
  assert.equal(
    worstDiff(executePlan(after, req, ctx).surface!, warm.surface!),
    0,
    "and it must still be the right picture",
  );
});

// ── 4. bounds themselves ──────────────────────────────────────────────────────────────────────────

test("a layer's bounds are its content narrowed by its mask, and an invisible layer has none", () => {
  const extent = { width: N, height: N };
  const small = createSurface(defaultDescriptor(32, 32));
  const content = surfaceNode("c", { surface: small, offset: { x: 100, y: 100 } });
  assert.deepEqual(planNodeBounds(content, extent), { x0: 100, y0: 100, x1: 132, y1: 132 });

  const masked = stack("s", [
    layer("l", content, { mask: surfaceNode("m", { surface: createSurface(defaultDescriptor(16, 16)), offset: { x: 110, y: 110 } }) }),
  ]);
  assert.deepEqual(planNodeBounds(masked, extent), { x0: 110, y0: 110, x1: 126, y1: 126 });

  const hidden = stack("s", [layer("l", content, { visible: false })]);
  assert.deepEqual(planNodeBounds(hidden, extent), { x0: 0, y0: 0, x1: 0, y1: 0 });
});

test("a mask that evaluates to NOTHING means no mask, so it must not narrow anything", () => {
  // `evalStack` treats a mask that produces no surface as ABSENT, and an unmasked layer composites at
  // full coverage — the exact opposite of masked to zero. Reading an empty mask bound as "this layer
  // is invisible" prunes a fully visible layer out of every tile's key, which is a blank picture that
  // never repaints. Found by reading `evalStack`, not by a failing test, so here is the test.
  const extent = { width: N, height: N };
  const filled = (c: Sample): Surface2D => {
    const s = createSurface(defaultDescriptor(32, 32));
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setSample(s, x, y, c);
    return s;
  };
  const nodeOf = (c: Sample): PlanNode =>
    surfaceNode("c", { surface: filled(c), offset: { x: 100, y: 100 } });
  const stackOf = (c: Sample): PlanNode =>
    stack("s", [layer("l", nodeOf(c), { mask: { kind: "empty", id: "m" } })]);

  assert.deepEqual(
    planNodeBounds(stackOf([1, 0, 0, 1]), extent),
    { x0: 100, y0: 100, x1: 132, y1: 132 },
    "an empty mask node must leave the layer's own reach untouched",
  );

  // End to end, and against the failure that actually bites: a layer pruned out of the key is a layer
  // whose CHANGES cannot invalidate anything. The render path never consults bounds, so tiled-equals-
  // whole on a cold cache would pass with the bug in place. Warm the cache, then change the layer.
  const planOf = (c: Sample): CompositionPlan2D => ({
    id: "doc",
    extent,
    target: { ...defaultDescriptor(N, N), tileSize: TILE },
    root: stackOf(c),
  });
  const ctx = ctxFor(stampResolver());
  const req = request(rectOfSize(N, N));
  const red = planOf([1, 0, 0, 1]);
  const blue = planOf([0, 0, 1, 1]);
  const wholeRed = executePlan(red, req, ctx).surface!;
  const wholeBlue = executePlan(blue, req, ctx).surface!;
  assert.ok(worstDiff(wholeRed, wholeBlue) > 0.5, "PREMISE: the two documents must look different");

  const cache = new SurfaceCache(64 * 1024 * 1024);
  renderPlanTiled(red, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.ok(cache.size > 0, "PREMISE: the cache must be warm");
  const served = renderPlanTiled(blue, req, { ...ctx, cache }, { tileSize: TILE, cache }).surface!;
  assert.equal(worstDiff(wholeBlue, served), 0, "an unmasked layer's edit must invalidate its tiles");
});

test("a blur's bounds grow its input by its reach, not by nothing", () => {
  const extent = { width: N, height: N };
  const small = surfaceNode("c", { surface: createSurface(defaultDescriptor(32, 32)), offset: { x: 100, y: 100 } });
  const blurred = effect("b", small, { op: "blur", radius: 6 });
  const reach = Math.ceil(blurSupport(6, 3));
  assert.ok(reach > 0, "PREMISE: blur(6) must have a reach");
  assert.deepEqual(planNodeBounds(blurred, extent), {
    x0: 100 - reach,
    y0: 100 - reach,
    x1: 132 + reach,
    y1: 132 + reach,
  });
});

test("a geometric remap has no honest rect, so it claims the whole extent", () => {
  const extent = { width: N, height: N };
  const small = surfaceNode("c", { surface: createSurface(defaultDescriptor(32, 32)), offset: { x: 100, y: 100 } });
  for (const op of [
    { op: "transform", matrix: [1, 0, 0, 1, 3, 0] } as const,
    { op: "resample", width: 64, height: 64 } as const,
  ]) {
    assert.deepEqual(planNodeBounds(effect("e", small, op), extent), { x0: 0, y0: 0, x1: N, y1: N }, op.op);
  }
});

// ── 5. things the OLD key could not see ───────────────────────────────────────────────────────────

test("a document's background colour is part of every tile's key", () => {
  // `planNodeDigest(plan.root)` — what the tile cache keyed on — does not carry `plan.background`, so
  // changing a document's background served the old colour straight back out of the cache.
  const base = createSurface(defaultDescriptor(N, N));
  const ctx = ctxFor(stampResolver());
  const req = request(rectOfSize(N, N));
  const make = (bg: [number, number, number, number]): CompositionPlan2D => ({
    ...planWith(base, [], null),
    background: bg,
  });
  const white = make([1, 1, 1, 1]);
  const black = make([0, 0, 0, 1]);

  const cache = new SurfaceCache(64 * 1024 * 1024);
  renderPlanTiled(white, req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.ok(cache.size > 0, "PREMISE: cache warm");
  const served = renderPlanTiled(black, req, { ...ctx, cache }, { tileSize: TILE, cache }).surface!;
  assert.equal(worstDiff(executePlan(black, req, ctx).surface!, served), 0);
});

// ── 6. the cache as STATE: dirty, cancellation, eviction ──────────────────────────────────────────

test("a dirty rect is halo-expanded, so a mutation beside a tile still invalidates it", () => {
  // A caller marks the DOCUMENT rect it changed. Under a blur that statement is about a larger part
  // of the PICTURE, and testing the rect as given leaves the neighbouring tiles stale.
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const req = request(rectOfSize(N, N));
  const plan = planWith(base, [], 6);

  renderPlanTiled(plan, req, { ...ctx, cache }, { tileSize: TILE, cache });
  const reach = blurSupport(6, 3);
  // Two pixels inside tile column 1, touching NO part of tile column 0.
  const edit: PixelRect = { x0: 66, y0: 10, x1: 70, y1: 14 };
  assert.ok(edit.x0 > TILE, "PREMISE: the dirty rect must not touch tile 0");
  assert.ok(edit.x0 - TILE < reach, "PREMISE: it must be within the blur's reach of tile 0");

  const warm = renderPlanTiled(plan, req, { ...ctx, cache }, { tileSize: TILE, cache, dirty: [edit] });
  // Tile 0 (0,0) and tile (64,0) both, because the halo crosses the boundary.
  assert.ok(warm.report.tiles!.recomputed >= 2, `a haloed dirty rect must reach both sides of the boundary, got ${warm.report.tiles!.recomputed}`);
  assert.ok(warm.report.tiles!.reused > 0, "PREMISE: and it must NOT invalidate the whole document");
});

test("a cancelled render says so, and keeps the tiles it finished", () => {
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const controller = new AbortController();
  const req = { ...request(rectOfSize(N, N)), signal: controller.signal };
  controller.abort();

  const r = renderPlanTiled(planWith(base, [], null), req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.ok(
    r.report.degradations.some((d) => d.code === "render-cancelled"),
    "an incomplete surface returned as if complete is exactly the lie the report exists to prevent",
  );
  assert.equal(r.report.tiles!.recomputed, 0, "aborted before the first tile means no work");
});

test("the tile cache is bounded by BYTES and evicts to stay inside the budget", () => {
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const req = request(rectOfSize(N, N));
  const oneTile = TILE * TILE * 4 * 4; // rgba32f
  const budget = oneTile * 4;
  const cache = new SurfaceCache(budget);
  const r = renderPlanTiled(planWith(base, [], null), req, { ...ctx, cache }, { tileSize: TILE, cache });
  assert.equal(r.report.tiles!.total, 16, "PREMISE: 16 tiles, four times the budget");
  assert.ok(cache.byteLength <= budget, `cache held ${cache.byteLength} against a budget of ${budget}`);
  assert.ok(cache.size > 0 && cache.size < 16, `eviction must keep SOME tiles, held ${cache.size}`);
});

test("DocumentRenderCache consumes its dirty region exactly once, and not at all when cancelled", () => {
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const doc = new DocumentRenderCache({ tileSize: TILE, maxBytes: 64 * 1024 * 1024 });
  const plan = planWith(base, [], null);

  doc.render(plan, request(rectOfSize(N, N)), ctx);
  doc.markDirty({ x0: 10, y0: 10, x1: 20, y1: 20 });
  assert.equal(doc.stats().dirtyPixels, 100, "PREMISE: the mark must be pending");

  const a = doc.render(plan, request(rectOfSize(N, N)), ctx);
  assert.equal(a.report.tiles!.recomputed, 1, "the dirty tile, and only it");
  assert.equal(doc.stats().dirtyPixels, 0, "a delivered frame consumes the dirty set");

  doc.markDirty({ x0: 10, y0: 10, x1: 20, y1: 20 });
  const controller = new AbortController();
  controller.abort();
  doc.render(plan, { ...request(rectOfSize(N, N)), signal: controller.signal }, ctx);
  assert.equal(
    doc.stats().dirtyPixels,
    100,
    "a cancelled render did NOT repaint those tiles, so the mark must survive",
  );
});

// ── 7. the region request itself ──────────────────────────────────────────────────────────────────

test("rendering a viewport costs the viewport, not the document", () => {
  const base = baseSurface();
  const ctx = ctxFor(stampResolver());
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const viewport: PixelRect = { x0: 64, y0: 64, x1: 192, y1: 192 };
  const plan = planWith(base, [["s", { x: 120, y: 60, size: 16, color: [1, 0, 0, 1] }]], 6);

  const r = renderPlanTiled(plan, request(viewport), { ...ctx, cache }, { tileSize: TILE, cache });
  assert.equal(r.report.tiles!.total, 4, "a 128x128 viewport on a 64px grid is four tiles");
  assert.ok(
    r.report.tiles!.pixelsEvaluated < N * N,
    `a viewport render must cost less than the document (${r.report.tiles!.pixelsEvaluated} vs ${N * N})`,
  );
  // The anchor is the whole render CROPPED to the same viewport — a different code path entirely.
  assert.equal(worstDiff(executePlan(plan, request(viewport), ctx).surface!, r.surface!), 0);
});
