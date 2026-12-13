/**
 * `offset` — the 1D→2D rung, and the class-A/class-C boundary.
 *
 * The areas asserted here come from elementary geometry, not from this code: a straight run of length
 * L stroked to width w with butt caps is an L×w rectangle; a right-angled L stroked with a miter join
 * is the union of two such rectangles plus the w×w square they share, i.e. (L1+L2−w)·w. Both are
 * measured with the shoelace formula, which shares no code with `strokeToPath`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chainToPath,
  externalOffsetImplementation,
  offsetChainToRegion,
  offsetImplementation,
} from "./offset.js";
import { GeometryOperatorRegistry, evaluateGeometry } from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { arcSweep, chainValue, polylineChain, type ChainSegment, type Region, type Ring } from "./values.js";
import { routePoints } from "./route.js";
import { treatCorners } from "./corner.js";

const near = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (within ${eps})`);

/** Shoelace. An independent measurement of what the offset produced. */
function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j]!.x + r[i]!.x) * (r[j]!.y - r[i]!.y);
  return Math.abs(a / 2);
}
const regionArea = (g: Region): number => g.rings.reduce((t, r) => t + ringArea(r), 0);

test("a straight run offset by w is a rectangle of exactly L x w", () => {
  const chain = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);
  const region = offsetChainToRegion(chain, { width: 2, cap: "butt" });
  assert.equal(region.rings.length, 1);
  near(regionArea(region), 10 * 2, 1e-9);
});

/**
 * THE CLOSED FORM, and it is sharper than the one this test first asserted.
 *
 * A symmetric MITRE puts the outer offset lines' intersection exactly as far outside the corner as the
 * inner ones' is inside it, so the excess on one side cancels the deficit on the other and
 *
 *     area of a mitred, butt-capped, constant-width stroke  =  width × centreline length,   exactly
 *
 * for any simple chain whose corners are inside the miter limit. The first version of this test
 * claimed `(L1 + L2 − w)·w` for a right angle — "two rectangles minus their shared square", which is
 * the area of the UNION of two axis-aligned rectangles and forgets the mitre entirely. It reported 32
 * against a measured 36. Working out where the limit actually is gave the identity above, which is
 * both simpler and true for every turn angle rather than just for 90°. `36 = 2 × (10 + 8)` confirms it.
 */
test("a mitred stroke's area is EXACTLY width x centreline length, at a right angle", () => {
  const chain = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 8 },
  ]);
  const region = offsetChainToRegion(chain, { width: 2, join: "miter", cap: "butt" });
  near(regionArea(region), 2 * (10 + 8), 1e-7);
});

test("and at the 45 route's shallower turn, where a right-angle-only formula would not hold", () => {
  // 45° route from (0,0) to (10,4): legs of 6 and 4√2. The miter ratio at a 45° turn is
  // 1/cos(22.5°) = 1.082, well inside the default limit of 4, so the identity applies unchanged.
  const chain = routePoints([{ x: 0, y: 0 }, { x: 10, y: 4 }], { rule: "45" });
  const region = offsetChainToRegion(chain, { width: 1, join: "miter", cap: "butt" });
  assert.equal(region.rings.length, 1);
  near(regionArea(region), 1 * (6 + 4 * Math.SQRT2), 1e-7);
  // The CENTRELINE is still its own value, unchanged by having been offset — that is the whole point
  // of separating the rungs.
  assert.equal(chain.segments.length, 2);
});

/**
 * THE ROUND CAP, AND THE DEFECT IT FOUND IN `strokeToPath`.
 *
 * Written to say "a round cap adds πr²", this test measured a difference of −3.6e−15: the end cap
 * added NOTHING. `capPoints` reversed its sweep for `which === "end"` even though the direction is
 * already encoded in which neighbour it takes as `other`, so the end semicircle was turned inside out
 * — the outline of a round-capped 10-unit stroke reached only x = 10.000 and took a concave bite back
 * to x = 9.617, where it must bulge to x = 11. The START cap took the other branch and was correct, so
 * the two ends of every round-capped stroke disagreed and only one was right. Fixed in
 * `2d/geometry.ts`; the assertion below is what caught it and is what keeps it caught.
 *
 * The claim is stated as the EXACT area of the polygon the cap actually is — a half-disc as `n = 8`
 * isoceles sectors is `n·r²·sin(π/n)/2` each, so two caps are `8·sin(π/8) = 3.0614675`, 2.5% under π.
 * Asserting π with a tolerance would have been asserting a number this code never computes.
 */
test("a round cap adds exactly the polygonal half-disc at each end, not a square and not nothing", () => {
  const chain = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);
  const butt = regionArea(offsetChainToRegion(chain, { width: 2, cap: "butt" }));
  const round = regionArea(offsetChainToRegion(chain, { width: 2, cap: "round" }));
  const square = regionArea(offsetChainToRegion(chain, { width: 2, cap: "square" }));
  near(butt, 20, 1e-9);
  // A half-disc of radius r as n isoceles sectors has area n·r²·sin(π/n)/2, so two caps are
  // n·sin(π/n). `n` is NOT a constant: the cap is discretised to meet `tolerance`, so it is
  //     n = max(8, ceil(π / min(π/8, 2·acos(1 − tol/r))))
  // which at r = 1 and the default tol = 0.01 is ceil(π / 0.28379) = 12. The number 8 was hardcoded
  // here and in the code; asserting it was asserting a constant against itself.
  const sectors = (r: number, tol: number): number =>
    Math.max(8, Math.ceil(Math.PI / Math.min(Math.PI / 8, 2 * Math.acos(1 - tol / r))));
  const n = sectors(1, 0.01);
  assert.equal(n, 12, "the default tolerance asks for 12 sectors on a radius-1 cap, not 8");
  near(round - butt, n * Math.sin(Math.PI / n), 1e-9);
  // And it really is a CIRCLE and not a square. A square cap is a w × r rectangle — 2r² per end, so 4
  // for the pair at r = 1. This line used to assert 2 under the comment "a square cap adds r² per end":
  // the START square cap was a bow-tie whose lobes cancelled (fixed in `2d/geometry.ts` `capPoints`),
  // so the pair measured 2, and a wrong closed form was written down to match it. It is the lesson in
  // ENGINEERING_LESSONS.md — a test written from current output locks the bug in — caught by app-eda's
  // trace-outline harness, which compares every cap against 2r(L + 2r) and not against this file.
  near(square - butt, 2 * (2 * 1 * 1), 1e-9);
  assert.ok(round - butt < Math.PI, "a flattened half-disc is under the true circle, never over");
});

/**
 * `chainToPath` used to emit arcs as CUBICS and this test asserted that it did, on the reasoning that
 * carrying a curve beats pre-flattening one. Measured, that reasoning does not survive contact with
 * where the Path goes: `strokeToPath` flattens whatever it is handed as its first act, so the cubic
 * bought nothing and cost a second approximation — `arcSegments` splits at 90° per cubic WHATEVER the
 * tolerance, and a 90° cubic circle approximation deviates by ~2.7e-4·r, so it silently exceeds a
 * declared 0.01 bound from r = 37 upward. The arc is flattened once now, by the package's ONE
 * flattening routine, at a step that solves the sagitta exactly.
 */
test("a chain to a Path is flattened ONCE, at a step that meets the tolerance it was given", () => {
  const chain = {
    segments: [
      { kind: "arc" as const, from: { x: 1, y: 0 }, to: { x: 0, y: 1 }, center: { x: 0, y: 0 }, radius: 1, ccw: true },
    ],
    closed: false,
  };
  for (const tol of [0.1, 0.01, 1e-4]) {
    const path = chainToPath(chain, tol);
    assert.equal(path.subpaths.length, 1);
    const pts = [path.subpaths[0]!.start, ...path.subpaths[0]!.segments.map((sg) => sg.to)];
    // No handles: every segment is a chord.
    assert.ok(path.subpaths[0]!.segments.every((sg) => !sg.c1 && !sg.c2));
    // The count is the closed form ceil(sweep / 2·acos(1 − tol/r)), floored at 2 by `flattenChain`.
    const expected = Math.max(2, Math.ceil(Math.PI / 2 / (2 * Math.acos(1 - tol / 1))));
    assert.equal(pts.length - 1, expected, `tolerance ${tol}`);
    // And every emitted point is ON the circle, so the only error is the chord sagitta.
    for (const p of pts) near(Math.hypot(p.x, p.y), 1, 1e-12);
    // The sagitta itself, against the closed form r(1 − cos(t/2)) with t the ACTUAL step used.
    const sagitta = 1 - Math.cos(Math.PI / 2 / expected / 2);
    assert.ok(sagitta <= tol + 1e-15, `sagitta ${sagitta} exceeds the tolerance ${tol} it was given`);
  }
});

/* ── the precondition, and the class-A/class-C line ────────────────────────────────────────────── */

test("a SELF-INTERSECTING centreline is refused by the portable path, naming why", () => {
  const crossing = polylineChain([
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 10, y: 0 },
    { x: 0, y: 10 },
  ]);
  const out = offsetImplementation.run(chainValue(crossing), { width: 1 });
  assert.equal(out.kind, "refuse");
  const r = out as { code: string; detail: string };
  assert.equal(r.code, "chain-crosses-itself");
  assert.match(r.detail, /polygon boolean/);
  assert.match(r.detail, /class-C/);
});

test("the registry refuses the same input BEFORE running anything, and says what would be needed", () => {
  const registry = builtinGeometryOperators();
  const out = evaluateGeometry(
    registry,
    "offset",
    { width: 1 },
    chainValue(polylineChain([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])),
    { dim: "1D", vertexCount: 4, closed: false, simple: false },
    PORTABLE_ONLY,
  );
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "no-admissible-implementation");
  assert.match((out as { detail: string }).detail, /crosses itself/);
});

test("an injected class-C kernel handles the case the portable one refuses — and only under a policy that allows it", () => {
  // The adapter is a plain object. Nothing in packages/domain/2d-core imports a polygon library to get one;
  // app-eda's clipper-lib wrapper is what really provides this, and it stays in app-eda.
  let called = 0;
  const impl = externalOffsetImplementation({
    id: "test/stroke-kernel",
    version: "1",
    requires: ["a polygon boolean"],
    strokeToRegion(polyline, width) {
      called++;
      return [[
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: polyline.length },
      ]];
    },
  });
  const registry = builtinGeometryOperators();
  registry.register(impl);
  const value = chainValue(polylineChain([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]));
  const descriptor = { dim: "1D" as const, vertexCount: 4, closed: false, simple: false };

  // Portable-only policy: still refused, and the refusal now NAMES the kernel it declined to use.
  const refused = evaluateGeometry(registry, "offset", { width: 1 }, value, descriptor, PORTABLE_ONLY);
  assert.equal(refused.kind, "refuse");
  assert.match((refused as { detail: string }).detail, /class C \(requires a polygon boolean\)/);
  assert.equal(called, 0, "a refused implementation must not have run");

  // Allowing non-portable implementations selects it.
  const ok = evaluateGeometry(registry, "offset", { width: 1 }, value, descriptor, {
    ...PORTABLE_ONLY,
    allowNonPortable: true,
  });
  assert.equal(ok.kind, "value", JSON.stringify(ok));
  assert.equal(called, 1);
});

test("the portable implementation is still preferred when BOTH are admissible", () => {
  const registry = builtinGeometryOperators();
  registry.register(
    externalOffsetImplementation({
      id: "test/stroke-kernel",
      version: "1",
      requires: ["a polygon boolean"],
      strokeToRegion: () => [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]],
    }),
  );
  const { implementation } = registry.select(
    "offset",
    { width: 1 },
    { dim: "1D", vertexCount: 2, closed: false, simple: true },
    { ...PORTABLE_ONLY, allowNonPortable: true },
  );
  assert.equal(implementation!.id, "graphics/offset-constant-width");
});

test("offset refuses a bad width, a bad join and an empty chain, naming each", () => {
  const chain = chainValue(polylineChain([{ x: 0, y: 0 }, { x: 1, y: 0 }]));
  for (const [params, pattern] of [
    [{ width: 0 }, /positive finite/],
    [{ width: -1 }, /positive finite/],
    [{ width: 1, join: "chamfer" }, /miter, round or bevel/],
    [{ width: 1, cap: "flat" }, /butt, round or square/],
    [{ width: 1, miterLimit: 0.5 }, /at least 1/],
  ] as Array<[Record<string, unknown>, RegExp]>) {
    const out = offsetImplementation.run(chain, params);
    assert.equal(out.kind, "refuse", JSON.stringify(params));
    assert.match((out as { detail: string }).detail, pattern);
  }
  const empty = offsetImplementation.run(chainValue({ segments: [], closed: false }), { width: 1 });
  assert.equal((empty as { code: string }).code, "empty-chain");
});

test("an implementation that returns the wrong RUNG is caught by the registry, not passed on", () => {
  const registry = new GeometryOperatorRegistry();
  registry.defineOperator({
    id: "offset",
    summary: "x",
    consumes: "1D",
    produces: "2D",
    params: {},
    intrinsicallyDeterministic: true,
  });
  registry.register({
    id: "test/liar",
    operator: "offset",
    version: "1",
    class: "A",
    requires: [],
    deterministic: true,
    dataLocality: "local",
    expectedError: null,
    run: () => ({ kind: "value", value: { dim: "scalar", value: 7 } }),
  });
  const out = evaluateGeometry(
    registry,
    "offset",
    {},
    chainValue(polylineChain([{ x: 0, y: 0 }, { x: 1, y: 0 }])),
    { dim: "1D", vertexCount: 2, simple: true },
    { ...PORTABLE_ONLY, allowApproximation: true } as never,
  );
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "implementation-changed-the-rung");
});

/* ── THE DECLARED BOUND, MEASURED ──────────────────────────────────────────────────────────────── */

/** Exact distance from a point to one chain segment. Closed form; shares no code with the offset. */
function distanceToSegment(p: { x: number; y: number }, s: ChainSegment): number {
  if (s.kind === "line") {
    const dx = s.to.x - s.from.x;
    const dy = s.to.y - s.from.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.from.x) * dx + (p.y - s.from.y) * dy) / len2));
    return Math.hypot(p.x - (s.from.x + t * dx), p.y - (s.from.y + t * dy));
  }
  const d = Math.hypot(p.x - s.center.x, p.y - s.center.y);
  const a = Math.atan2(p.y - s.center.y, p.x - s.center.x);
  const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
  const dir = s.ccw ? 1 : -1;
  let t = dir * (a - a0);
  t = ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (t <= arcSweep(s)) return Math.abs(d - s.radius);
  return Math.min(Math.hypot(p.x - s.from.x, p.y - s.from.y), Math.hypot(p.x - s.to.x, p.y - s.to.y));
}

const distanceToChain = (p: { x: number; y: number }, chain: { segments: readonly ChainSegment[] }): number =>
  chain.segments.reduce((m, s) => Math.min(m, distanceToSegment(p, s)), Number.POSITIVE_INFINITY);

/** Nonzero winding of the emitted rings at `p` — how `strokeToPath` says its output must be filled. */
function insideNonzero(region: Region, p: { x: number; y: number }): boolean {
  let w = 0;
  for (const ring of region.rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) w++;
      } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) w--;
    }
  }
  return w !== 0;
}

/** Points at radius `half ± delta` around a dense sample of the chain — i.e. astride the true edge. */
function probesAround(
  chain: { segments: readonly ChainSegment[] },
  half: number,
  delta: number,
): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  const bases: Array<{ x: number; y: number }> = [];
  for (const s of chain.segments) {
    const n = 40;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      if (s.kind === "line") {
        bases.push({ x: s.from.x + (s.to.x - s.from.x) * t, y: s.from.y + (s.to.y - s.from.y) * t });
      } else {
        const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
        const a = a0 + (s.ccw ? 1 : -1) * arcSweep(s) * t;
        bases.push({ x: s.center.x + s.radius * Math.cos(a), y: s.center.y + s.radius * Math.sin(a) });
      }
    }
  }
  for (const b of bases) {
    for (let k = 0; k < 32; k++) {
      // The 0.37 offset is deliberate: on-axis probes land exactly on a ring vertex's scanline, where
      // a winding test is degenerate and answers a question about tie-breaking rather than about the
      // outline. Nudging off the axes keeps the measurement about the geometry.
      const a = (2 * Math.PI * (k + 0.37)) / 32;
      for (const r of [half - delta, half + delta]) {
        out.push({ x: b.x + r * Math.cos(a), y: b.y + r * Math.sin(a) });
      }
    }
  }
  return out;
}

/**
 * THE ONE NUMBER IN THIS PACKAGE THAT IS A CLAIM ABOUT ACCURACY, AND IT WAS UNTESTED.
 *
 * `offsetImplementation.expectedError` declares `max-deviation-from-true-outline-at-tolerance-0.01 =
 * 0.01`, and `GeometryOperatorRegistry.select()` RANKS ON IT — calibrated before uncalibrated, then by
 * value within a metric — so it decides which implementation runs against an injected class-C kernel.
 * It was FALSE when it shipped, and by a margin that grows with the width: measured 0.0192 at width 2
 * (1.9x the bound), 0.192 at width 20, and 1.921 at width 200 (192x), IDENTICALLY at tolerance 0.01,
 * 1e-4 and 1e-8. The cause was a `const steps = 8` round cap and a 0.4-radian round join, neither of
 * which reads the tolerance or the radius.
 *
 * The ANCHOR here is not this code: the true constant-width outline of a chain is the locus at
 * distance exactly w/2 from it, so `distanceToChain` — a closed form written from the definition —
 * says what every emitted boundary point SHOULD be, and the deviation is the difference. Ring vertices
 * alone would miss the chord sagitta entirely (the vertices of an inscribed polygon are ON the
 * circle), so each ring EDGE is sampled too; that is where the error actually lives.
 *
 * Miter joins and square caps are excluded by construction, not by convenience: a mitred corner and a
 * square cap are deliberately OUTSIDE the round-offset locus, so the distance-to-centreline reference
 * does not describe them. They carry no discretisation of their own — the area identities above test
 * them exactly.
 */
test("the declared expectedError is a BOUND that holds, at every width and every tolerance", () => {
  const straight = polylineChain([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ]);
  const corner = polylineChain([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 80 },
  ]);
  const route45 = routePoints([{ x: 0, y: 0 }, { x: 100, y: 40 }], { rule: "45" });
  const filleted = (
    treatCorners(routePoints([{ x: 0, y: 0 }, { x: 100, y: 100 }], { rule: "90" }), {
      mode: "fillet",
      size: 20,
    }) as { kind: "chain"; chain: { segments: readonly ChainSegment[]; closed: boolean } }
  ).chain;

  const cases: Array<[string, { segments: readonly ChainSegment[]; closed: boolean }, number]> = [
    ["straight, w=2", straight, 2],
    ["straight, w=20", straight, 20],
    ["straight, w=200", straight, 200],
    ["corner, w=2", corner, 2],
    ["corner, w=20", corner, 20],
    ["45 route, w=2", route45, 2],
    ["fillet r=20, w=2", filleted, 2],
    ["fillet r=20, w=20", filleted, 20],
  ];

  let checked = 0;
  for (const [name, chain, width] of cases) {
    for (const tolerance of [0.01, 1e-3, 1e-5]) {
      const region = offsetChainToRegion(chain, { width, join: "round", cap: "round" }, tolerance);
      const half = width / 2;
      for (const p of probesAround(chain, half, 1.5 * tolerance)) {
        const d = distanceToChain(p, chain);
        if (d < half - tolerance) {
          assert.ok(
            insideNonzero(region, p),
            `${name} at tolerance ${tolerance}: (${p.x}, ${p.y}) is ${half - d} INSIDE the true outline and the emitted region excludes it`,
          );
          checked++;
        } else if (d > half + tolerance) {
          assert.ok(
            !insideNonzero(region, p),
            `${name} at tolerance ${tolerance}: (${p.x}, ${p.y}) is ${d - half} OUTSIDE the true outline and the emitted region includes it`,
          );
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 20000, `only ${checked} probes actually constrained anything`);

  // The declared figure is the one `select()` compares on, so name it here rather than only measuring
  // against a literal that could drift away from it.
  assert.equal(offsetImplementation.expectedError?.value, 0.01);
  assert.equal(offsetImplementation.expectedError?.metric, "max-deviation-from-true-outline-at-tolerance-0.01");

  // And the tolerance is LOAD-BEARING rather than decorative: a hundred times tighter really does buy
  // a finer polygon. Under the shipped `const steps = 8` cap and 0.4-radian join these counts were
  // IDENTICAL at every tolerance, which is the whole defect in one line.
  const coarse = offsetChainToRegion(straight, { width: 200, join: "round", cap: "round" }, 0.01);
  const fine = offsetChainToRegion(straight, { width: 200, join: "round", cap: "round" }, 1e-4);
  const count = (r: Region): number => r.rings.reduce((t, ring) => t + ring.length, 0);
  assert.ok(count(fine) > 8 * count(coarse), `${count(coarse)} → ${count(fine)} vertices is not a response to tolerance`);
});

/* ── THE TOLERANCE IS A PARAMETER, AND THE CASES app-eda's TRACES FOUND ─────────────────────────── */

/** The bound test's probe rule, for one region: inside everything closer than half − tol, outside past half + tol. */
function assertWithinTolerance(name: string, region: Region, chain: { segments: readonly ChainSegment[] }, half: number, tol: number): number {
  let checked = 0;
  for (const p of probesAround(chain, half, 1.5 * tol)) {
    const d = distanceToChain(p, chain);
    if (d < half - tol) {
      assert.ok(insideNonzero(region, p), `${name}: (${p.x}, ${p.y}) is ${half - d} INSIDE the true outline and the region excludes it`);
      checked++;
    } else if (d > half + tol) {
      assert.ok(!insideNonzero(region, p), `${name}: (${p.x}, ${p.y}) is ${d - half} OUTSIDE the true outline and the region includes it`);
      checked++;
    }
  }
  return checked;
}

/**
 * app-eda holds copper to KiCad's 0.005 mm `maxError`. The op answered only at 0.01 — the class-A path
 * took no tolerance through the registry and the class-C adapter was HANDED a hardcoded 0.01 — so EDA
 * could not ask it for its own number, and kept a second chain offset of its own instead.
 */
test("the tolerance is a PARAMETER of the op, honoured through the registry and refused when nonsense", () => {
  const registry = builtinGeometryOperators();
  const filleted = (
    treatCorners(routePoints([{ x: 0, y: 0 }, { x: 4, y: 4 }], { rule: "90" }), { mode: "fillet", size: 0.5 }) as {
      kind: "chain";
      chain: { segments: readonly ChainSegment[]; closed: boolean };
    }
  ).chain;
  let checked = 0;
  for (const tolerance of [0.005, 0.0005]) {
    const out = evaluateGeometry(
      registry,
      "offset",
      { width: 0.25, join: "round", cap: "round", tolerance },
      chainValue(filleted),
      { dim: "1D", vertexCount: filleted.segments.length + 1, closed: false, simple: true },
      PORTABLE_ONLY,
    );
    assert.equal(out.kind, "value", JSON.stringify(out));
    checked += assertWithinTolerance(`fillet w 0.25 at ${tolerance}`, (out as { value: { region: Region } }).value.region, filleted, 0.125, tolerance);
  }
  assert.ok(checked > 1000, `only ${checked} probes constrained anything`);
  for (const tolerance of [0, -1, Number.NaN, "fine"]) {
    const out = offsetImplementation.run(chainValue(filleted), { width: 1, tolerance });
    assert.equal((out as { code: string }).code, "invalid-parameter", String(tolerance));
  }
});

/**
 * A trace that doubles back on itself. `offsetPolyline`'s reversal branch emitted no round join at all,
 * so the stroke stopped FLAT at the turning point: measured in app-eda's trace-outline harness, 150 µm
 * inside the true outline at w = 0.3 (a half-disc, πr²/2, missing). The fix sweeps the half-turn on
 * one side and pivots the other through the vertex.
 */
test("a round join at an EXACT reversal is the half-disc beyond the turn, not a flat end", () => {
  const back = polylineChain([
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 2, y: 0 },
  ]);
  for (const tol of [0.01, 1e-4]) {
    const region = offsetChainToRegion(back, { width: 2, join: "round", cap: "round" }, tol);
    assertWithinTolerance(`reversal at ${tol}`, region, back, 1, tol);
  }
  // And the point the old flat end excluded, stated directly: half a width past the turn, on the axis.
  assert.ok(insideNonzero(offsetChainToRegion(back, { width: 2, join: "round", cap: "round" }), { x: 5.9, y: 0.01 }));
});

/**
 * A chain with no length. KiCad boards carry zero-length segments as copper DOTS, and the op returned
 * an EMPTY region for one: no copper, no refusal. A round cap is a disc inscribed within the tolerance
 * (never coarser than the 32-gon app-eda drew a dot with), a square cap a square, a butt cap nothing.
 */
test("a chain with no length is a DOT under a round or square cap, and nothing under a butt cap", () => {
  const dot = polylineChain([
    { x: 3, y: 4 },
    { x: 3, y: 4 },
  ]);
  // Small radius: the 32-gon floor governs — area n·r²·sin(2π/n)/2 at n = 32, exactly.
  const small = offsetChainToRegion(dot, { width: 2, cap: "round" }, 0.01);
  near(regionArea(small), 16 * Math.sin(Math.PI / 16), 1e-12);
  // Large radius: the tolerance governs, and every edge stays within it of the true circle.
  const big = offsetChainToRegion(dot, { width: 200, cap: "round" }, 0.01);
  const ring = big.rings[0]!;
  assert.ok(ring.length > 200, `${ring.length} vertices cannot meet 0.01 on a radius-100 circle`);
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const mid = Math.hypot((a.x + b.x) / 2 - 3, (a.y + b.y) / 2 - 4);
    assert.ok(Math.abs(Math.hypot(a.x - 3, a.y - 4) - 100) < 1e-9 && 100 - mid <= 0.01, `edge ${i}: sagitta ${100 - mid}`);
  }
  near(regionArea(offsetChainToRegion(dot, { width: 2, cap: "square" })), 4, 1e-12);
  assert.deepEqual(offsetChainToRegion(dot, { width: 2, cap: "butt" }).rings, []);
  // Through the op, too: a value, not a refusal and not an empty region.
  const out = offsetImplementation.run(chainValue(dot), { width: 2, cap: "round" });
  assert.equal(out.kind, "value");
  assert.equal((out as { value: { region: Region } }).value.region.rings.length, 1);
});
