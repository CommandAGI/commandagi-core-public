/**
 * "ALL EDGES" NAMES EACH EDGE ONCE. The kernel's explorer lists an edge once for each face it bounds, so a box comes
 * back with twenty-four handles for its twelve edges. A fillet or a chamfer written from that list carries every edge
 * twice: the file says more than the part has. The kernel is WASM and this test does not run it — it stands in at the
 * one edge that gives the explorer's own answer (as `externalPart.test.ts` does), and the real kernel's answer is
 * held through the local 3D design service (`tests/workbench/operation-tools-mcp.test.mjs`, "Fillet all edges").
 *
 * Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/topology.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { allEdgeRefs } from "./topology";

type P3 = [number, number, number];
/** A box's corners: 40 × 30 × 10 at the origin. */
const C: P3[] = [
  [0, 0, 0], [40, 0, 0], [40, 30, 0], [0, 30, 0],
  [0, 0, 10], [40, 0, 10], [40, 30, 10], [0, 30, 10],
];
/** Its twelve edges, each by its two corners. */
const EDGES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

interface FakeEdge { id: string; a: number; b: number }

/**
 * The explorer's answer for a box: every edge once per face it bounds, as two handles of one geometry. The two
 * handles carry the same signature — the identity a pick is matched by (`rank`, above) — so the vertices come in
 * one order, as the kernel gives them.
 */
const explorer = (body: string): FakeEdge[] =>
  body === "box" ? EDGES.flatMap(([a, b], i) => [0, 1].map((n) => ({ id: `${i}.${n}`, a, b }))) : [];

const occ = {
  getEdges: (shape: ShapeHandle) => explorer(String(shape)),
  edgeMidpoint: (e: FakeEdge): P3 => [
    (C[e.a]![0] + C[e.b]![0]) / 2,
    (C[e.a]![1] + C[e.b]![1]) / 2,
    (C[e.a]![2] + C[e.b]![2]) / 2,
  ],
  edgeLength: (e: FakeEdge) => Math.hypot(C[e.b]![0] - C[e.a]![0], C[e.b]![1] - C[e.a]![1], C[e.b]![2] - C[e.a]![2]),
  getVertices: (e: FakeEdge) => [e.a, e.b],
  vertexPosition: (v: number): P3 => C[v]!,
} as unknown as OccApi;

const keys = (refs: ReturnType<typeof allEdgeRefs>) => refs.map((r) => JSON.stringify(r.signature));

test("a box's twelve edges are named once each, though the explorer lists each twice", () => {
  const refs = allEdgeRefs({ occ, bodies: [{ shape: "box" as unknown as ShapeHandle }] });
  assert.equal(refs.length, 12, `a box has twelve edges; ${refs.length} refs were written`);
  assert.equal(new Set(keys(refs)).size, 12, "no two refs are the same edge");
  assert.ok(refs.every((r) => r.kind === "edge" && r.signature.length !== undefined), "each ref is an edge's signature");
});

test("two bodies keep their own edges, even where the geometry matches", () => {
  const two = allEdgeRefs({ occ, bodies: [{ shape: "box" as unknown as ShapeHandle }, { shape: "box" as unknown as ShapeHandle }] });
  assert.equal(two.length, 24, "each body's twelve edges, once each");
  assert.equal(new Set(keys(two)).size, 12, "the two bodies' edges are the same twelve places, each named per body");
});
