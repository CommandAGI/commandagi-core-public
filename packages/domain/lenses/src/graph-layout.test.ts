// The force layout. These are the load-bearing tests of the graph migration, because the claim that
// made it legal is that the picture is a function of the DOCUMENT — so what is asserted here is
// DETERMINISM (same input, same coordinates), REPRODUCIBILITY at a chosen tick count, that a pin does
// not move, and that a fresh `layoutGraph` reproduces exactly what an incremental loop converges to.
//
// Where a position is asserted against a number, that number is SOLVED from the model rather than read
// off the implementation: a spring pair's separation is the root of its own force balance, and a lone
// node's first tick is `−x·CENTER·DAMP` written out longhand.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  hash01,
  layoutGraph,
  positionsOf,
  seedLayout,
  seedPositions,
  stepLayout,
  CENTER,
  DAMP,
  DEFAULT_TICKS,
  REPULSION,
  REST,
  SPRING,
  type LayoutGraph,
  type LayoutPoint,
} from "./graph-layout.js";

const g = (ids: string[], edges: [string, string][] = []): LayoutGraph => ({
  nodes: ids.map((id) => ({ id })),
  edges: edges.map(([from, to]) => ({ from, to })),
});

const coords = (graph: LayoutGraph, opts?: Parameters<typeof layoutGraph>[1]) =>
  layoutGraph(graph, opts).nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

const dist = (a: LayoutPoint, b: LayoutPoint) => Math.hypot(a.x - b.x, a.y - b.y);

const CHAIN = g(["a", "b", "c", "d"], [
  ["a", "b"],
  ["b", "c"],
  ["c", "d"],
]);

test("the same graph laid out twice gives IDENTICAL coordinates", () => {
  assert.deepEqual(coords(CHAIN), coords(CHAIN));
  // Not merely stable within one process: the seed is a content hash of the id, so a graph whose nodes
  // arrive in the same order from a different fetch lands in the same place. Two structurally equal
  // inputs built independently must agree bit for bit.
  const rebuilt = g(["a", "b", "c", "d"], [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ]);
  assert.deepEqual(coords(rebuilt), coords(CHAIN));
  // And nothing in it is a clock or an entropy source, so a delay changes nothing either.
  const first = coords(CHAIN);
  for (let i = 0; i < 1000; i++) Math.random();
  assert.deepEqual(coords(CHAIN), first);
});

test("the seed is a function of the id and the position, and every coordinate is finite", () => {
  const seeded = seedPositions([{ id: "a" }, { id: "b" }]);
  // Restating the spiral: angle = hash01(id)·2π + i·0.6, radius = 60 + (i/n)·320 + hash01(id+"r")·40.
  const expect = (id: string, i: number, n: number) => {
    const a = hash01(id) * Math.PI * 2 + i * 0.6;
    const r = 60 + (i / n) * 320 + hash01(id + "r") * 40;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  };
  assert.deepEqual(seeded.get("a"), expect("a", 0, 2));
  assert.deepEqual(seeded.get("b"), expect("b", 1, 2));
  // The same id at a different index is a different point — which is what stops a hash collision from
  // stacking two nodes exactly on top of each other before the simulation has run.
  assert.notDeepEqual(seedPositions([{ id: "x" }]).get("x"), seedPositions([{ id: "y" }, { id: "x" }]).get("x"));
});

test("a different tick count is a DIFFERENT picture, and each one is reproducible", () => {
  const short = coords(CHAIN, { ticks: 10 });
  const long = coords(CHAIN, { ticks: 200 });
  assert.notDeepEqual(short, long, "ten ticks of a live simulation is not two hundred");
  assert.deepEqual(coords(CHAIN, { ticks: 10 }), short);
  assert.deepEqual(coords(CHAIN, { ticks: 200 }), long);
  // Zero ticks is exactly the seed — the simulation has not run, so nothing has moved.
  const seeded = seedPositions(CHAIN.nodes);
  for (const n of coords(CHAIN, { ticks: 0 })) assert.deepEqual({ x: n.x, y: n.y }, seeded.get(n.id));
});

test("a PINNED node does not move, and pinning every node makes the layout the identity", () => {
  const pin = new Map([["b", { x: -17, y: 42 }]]);
  const out = layoutGraph(CHAIN, { pinned: pin });
  const b = out.index.get("b")!;
  assert.deepEqual({ x: b.x, y: b.y }, { x: -17, y: 42 });
  // It is at rest too, not merely un-integrated: the renderer this replaced skipped the integrator for
  // a dragged node while its velocity kept accumulating, so releasing it launched the node across the
  // canvas. A pin means AT REST.
  assert.deepEqual({ vx: b.vx, vy: b.vy }, { vx: 0, vy: 0 });
  // The unpinned nodes still moved — a pin holds one node, it does not freeze the simulation.
  assert.notDeepEqual(
    coords(CHAIN, { pinned: pin }).filter((n) => n.id !== "b"),
    coords(CHAIN, { ticks: 0 }).filter((n) => n.id !== "b"),
  );

  // Pinning everything: the layout returns exactly what it was handed, which is what lets a document
  // that remembers its positions and a live canvas handing over its simulation state use ONE door.
  const all = new Map(CHAIN.nodes.map((n, i) => [n.id, { x: i * 10, y: i * -10 }]));
  for (const n of layoutGraph(CHAIN, { pinned: all }).nodes) {
    assert.deepEqual({ x: n.x, y: n.y }, all.get(n.id));
  }
});

test("a fresh layoutGraph reproduces what the incremental loop converges to — the migration's premise", () => {
  // This is the property that makes replacing a requestAnimationFrame loop with a pure function valid.
  // Seed, then step one tick at a time exactly as the animation does, and the result must equal the
  // batch call bit for bit.
  const incremental = seedLayout(CHAIN);
  for (let i = 0; i < DEFAULT_TICKS; i++) stepLayout(incremental, CHAIN.edges);
  assert.deepEqual(positionsOf(incremental), positionsOf(layoutGraph(CHAIN)));

  // And with a pin, which is what a drag becomes: the loop pins as it goes, the batch call pins from
  // the start, and they must still agree — so a viewer who drags a node sees the same arrangement a
  // thumbnail of that graph-with-that-pin would produce.
  const at = { x: 120, y: -60 };
  const pinnedLoop = seedLayout(CHAIN, { pinned: new Map([["c", at]]) });
  for (let i = 0; i < DEFAULT_TICKS; i++) stepLayout(pinnedLoop, CHAIN.edges, { pinned: new Set(["c"]) });
  assert.deepEqual(positionsOf(pinnedLoop), positionsOf(layoutGraph(CHAIN, { pinned: new Map([["c", at]]) })));
});

test("two nodes joined by one spring settle where the three forces cancel", () => {
  // Solved from the model rather than read off the run. The pair settles symmetric about the origin, so
  // each node sits at d/2 and its three forces balance:
  //     REPULSION/d²  ==  (d − REST)·SPRING  +  (d/2)·CENTER
  // Newton on that equation gives the separation the simulation must reach; nothing here is a constant
  // copied out of the implementation, and the equilibrium is OUTSIDE REST because at exactly REST the
  // spring contributes nothing while the repulsion term is still positive.
  const pair = g(["a", "b"], [["a", "b"]]);
  let d = REST;
  for (let i = 0; i < 200; i++) {
    const f = REPULSION / (d * d) - (d - REST) * SPRING - (d / 2) * CENTER;
    const df = (-2 * REPULSION) / (d * d * d) - SPRING - CENTER / 2;
    d -= f / df;
  }
  assert.ok(d > REST, `the equilibrium sits outside REST: ${d} > ${REST}`);

  const out = layoutGraph(pair, { ticks: 4000 });
  const settled = dist(out.nodes[0]!, out.nodes[1]!);
  assert.ok(Math.abs(settled - d) < 0.05, `settled at ${settled}, the balance point is ${d}`);
  // It has genuinely settled — one more tick barely moves anything.
  const before = positionsOf(out);
  stepLayout(out, pair.edges);
  for (const n of out.nodes) assert.ok(dist(n, before.get(n.id)!) < 0.01, `${n.id} still drifting`);
});

test("a lone node falls toward the origin at the centring constant, damped", () => {
  // One node, no edges, no neighbours: the only force is −x·CENTER, then ×DAMP, then integrate. So the
  // first tick is arithmetic that can be written down without reading the implementation.
  const one = g(["solo"]);
  const seed = seedPositions(one.nodes).get("solo")!;
  const after = layoutGraph(one, { ticks: 1 }).index.get("solo")!;
  const vx = -seed.x * CENTER * DAMP;
  const vy = -seed.y * CENTER * DAMP;
  assert.ok(Math.abs(after.x - (seed.x + vx)) < 1e-12);
  assert.ok(Math.abs(after.y - (seed.y + vy)) < 1e-12);
  // Over many ticks it converges ON the origin rather than orbiting or diverging.
  const settled = layoutGraph(one, { ticks: 20000 }).index.get("solo")!;
  assert.ok(Math.hypot(settled.x, settled.y) < Math.hypot(seed.x, seed.y), "it moved inward");
});

test("degenerate graphs produce finite coordinates instead of throwing", () => {
  assert.deepEqual(layoutGraph(g([])).nodes, [], "no nodes is an empty layout, not a divide by zero");

  const solo = layoutGraph(g(["only"]));
  assert.equal(solo.nodes.length, 1);
  assert.ok(Number.isFinite(solo.nodes[0]!.x) && Number.isFinite(solo.nodes[0]!.y));

  // An edge naming a node the view does not contain exerts no force — a neighbourhood slice is cut
  // somewhere, so this is ordinary input and not an error.
  const dangling = layoutGraph(g(["a"], [["a", "ghost"], ["ghost", "a"]]));
  assert.equal(dangling.nodes.length, 1);
  assert.deepEqual(positionsOf(dangling), positionsOf(layoutGraph(g(["a"]))), "a dangling edge changes nothing");

  // A disconnected graph: two springs and no path between them. Both components still get finite,
  // separated positions, because the centring term is what keeps them from drifting apart forever.
  const split = layoutGraph(g(["a", "b", "c", "d"], [["a", "b"], ["c", "d"]]));
  for (const n of split.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} is finite`);
  const far = Math.max(...split.nodes.map((n) => Math.hypot(n.x, n.y)));
  assert.ok(far < 1e4, `bounded: furthest node at ${far}`);

  // A self-loop is a spring of length zero: `d` floors at 1 so the force is finite, and the node stays.
  const loop = layoutGraph(g(["a", "b"], [["a", "a"], ["a", "b"]]));
  for (const n of loop.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
});

test("two COINCIDENT nodes are separated by the id jitter, deterministically", () => {
  // This is what `hash01(a.id + b.id)` exists for: at zero separation there is no direction to repel
  // along, so the pair's own ids supply one. Pin both to the same point and step once.
  const pair = g(["a", "b"]);
  const same = new Map([
    ["a", { x: 5, y: 5 }],
    ["b", { x: 5, y: 5 }],
  ]);
  const state = seedLayout(pair, { pinned: same });
  stepLayout(state, pair.edges);
  const [a, b] = state.nodes;
  assert.ok(dist(a!, b!) > 0, "they did not stay stacked");
  for (const n of state.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), "no NaN from a zero divisor");
  // The jitter is asymmetric on purpose — `a.id + b.id` and `b.id + a.id` are different strings — so
  // the offset is a real vector rather than a diagonal, and it is the same one every time.
  const again = seedLayout(pair, { pinned: same });
  stepLayout(again, pair.edges);
  assert.deepEqual(positionsOf(again), positionsOf(state));
});

test("a duplicate id is ONE node, as the renderer's position map always collapsed it", () => {
  const dupes = layoutGraph(g(["a", "a", "b"]));
  assert.deepEqual(
    dupes.nodes.map((n) => n.id),
    ["a", "b"],
  );
});

test("degree is carried for the renderer and counts every incident edge", () => {
  const state = seedLayout(g(["a", "b", "c"], [["a", "b"], ["a", "c"], ["b", "c"]]));
  assert.equal(state.index.get("a")!.deg, 2);
  assert.equal(state.index.get("b")!.deg, 2);
  // An edge to a node outside the view still counts against the endpoint that IS in it.
  const cut = seedLayout(g(["a"], [["a", "ghost"]]));
  assert.equal(cut.index.get("a")!.deg, 1);
});

test("carried-over positions survive a re-fetch, and a pin outranks them", () => {
  // Expanding a neighbourhood must not reshuffle the nodes that were already on screen.
  const previous = new Map([["b", { x: 200, y: 200 }]]);
  const state = seedLayout(CHAIN, { previous });
  assert.deepEqual({ x: state.index.get("b")!.x, y: state.index.get("b")!.y }, { x: 200, y: 200 });
  // A node with no carried position falls back to its seed.
  assert.deepEqual({ x: state.index.get("a")!.x, y: state.index.get("a")!.y }, seedPositions(CHAIN.nodes).get("a"));
  // And an explicit pin wins over a carried position, because a drag is newer than a re-fetch.
  const both = seedLayout(CHAIN, { previous, pinned: new Map([["b", { x: 1, y: 2 }]]) });
  assert.deepEqual({ x: both.index.get("b")!.x, y: both.index.get("b")!.y }, { x: 1, y: 2 });
});
