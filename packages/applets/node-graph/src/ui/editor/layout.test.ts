import { describe, expect, it } from "vitest";
import { MAX_COLUMN_H, NODE_WIDTH, computeLayout, nodeHeight, spillColumns } from "./layout";
import type { NGGraph, NGNode } from "../types";

// The layout's failure mode was never "wrong", it was "unreadable": longest-path layering puts every
// node of equal depth in ONE column, and a video project's dozen sources are all depth 0. So what is
// asserted here is the READING of the result — that a wide, shallow graph spreads along the axis the
// editor actually draws (left→right), that it does so in document order, and that an ordinary DAG is
// left exactly as it was. Each block carries a control that fails if the bias became unconditional.

const node = (id: string, over: Partial<NGNode> = {}): NGNode => ({
  id,
  type: "src",
  title: id,
  x: 0,
  y: 0,
  inputs: [],
  outputs: [{ id: "out", name: "Out", type: "raster2d", direction: "out" }],
  ...over,
});

const graph = (nodes: NGNode[], edges: NGGraph["edges"] = []): NGGraph => ({ nodes, edges });

const distinctX = (pos: Map<string, { x: number; y: number }>) =>
  new Set([...pos.values()].map((p) => p.x));

describe("spillColumns — the stacking budget", () => {
  it("keeps a short layer in one column", () => {
    const nodes = [node("a"), node("b")];
    expect(spillColumns(nodes)).toHaveLength(1);
  });

  it("breaks a layer that would out-grow the budget, in order", () => {
    const nodes = Array.from({ length: 12 }, (_, i) => node(`n${i}`));
    const cols = spillColumns(nodes);
    expect(cols.length).toBeGreaterThan(1);
    // Order is preserved ACROSS the break — reading the columns left to right, then top to bottom, is
    // reading the document.
    expect(cols.flat().map((n) => n.id)).toEqual(nodes.map((n) => n.id));
    for (const col of cols) {
      const h = col.reduce((s, n) => s + nodeHeight(n), 0);
      expect(h).toBeLessThanOrEqual(MAX_COLUMN_H);
    }
  });

  it("never drops a node taller than the whole budget — it gets its own column", () => {
    const tall = node("tall", {
      inputs: Array.from({ length: 60 }, (_, i) => ({
        id: `i${i}`,
        name: `In ${i}`,
        type: "any",
        direction: "in" as const,
      })),
    });
    expect(nodeHeight(tall)).toBeGreaterThan(MAX_COLUMN_H);
    const cols = spillColumns([node("a"), tall, node("b")]);
    expect(cols.flat().map((n) => n.id)).toEqual(["a", "tall", "b"]);
  });

  // Must-fail control: the budget has to be what decides. A spiller that always broke every N nodes
  // would pass everything above and fail this.
  it("does not break a layer that fits, however many nodes it has", () => {
    const flat = Array.from({ length: 40 }, (_, i) => node(`n${i}`, { collapsed: true }));
    expect(spillColumns(flat, 100_000)).toHaveLength(1);
  });
});

describe("computeLayout — a wide, shallow graph stretches horizontally", () => {
  it("spreads a dozen unconnected sources across columns instead of one tall rope", () => {
    const nodes = Array.from({ length: 12 }, (_, i) => node(`n${i}`));
    const pos = computeLayout(graph(nodes));
    expect(distinctX(pos).size).toBeGreaterThan(1);
    const heights = [...pos.values()].map((p) => p.y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(MAX_COLUMN_H);
  });

  it("lays the spilled columns out in appearance order, left to right", () => {
    const nodes = Array.from({ length: 12 }, (_, i) => node(`n${i}`));
    const pos = computeLayout(graph(nodes));
    const xs = nodes.map((n) => pos.get(n.id)!.x);
    // x is non-decreasing down the document: node 0 is never to the right of node 11.
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!);
    expect(xs[xs.length - 1]!).toBeGreaterThan(xs[0]!);
  });

  it("leaves an ordinary chain exactly where layering put it", () => {
    const nodes = [node("a"), node("b"), node("c")];
    const pos = computeLayout(
      graph(nodes, [
        { id: "e1", from: { node: "a", socket: "out" }, to: { node: "b", socket: "in" } },
        { id: "e2", from: { node: "b", socket: "out" }, to: { node: "c", socket: "in" } },
      ]),
    );
    expect(pos.get("a")!.x).toBe(0);
    expect(pos.get("b")!.x).toBe(NODE_WIDTH + 96);
    expect(pos.get("c")!.x).toBe(2 * (NODE_WIDTH + 96));
  });

  it("never draws a spilled column through the layer after it", () => {
    // Twelve depth-0 sources all feeding one sink: the sources spill into several columns, and the sink
    // must land to the right of ALL of them.
    const sources = Array.from({ length: 12 }, (_, i) => node(`s${i}`));
    const sink = node("sink", {
      inputs: [{ id: "in", name: "In", type: "any", direction: "in" }],
      outputs: [],
    });
    const edges = sources.map((s, i) => ({
      id: `e${i}`,
      from: { node: s.id, socket: "out" },
      to: { node: "sink", socket: "in" },
    }));
    const pos = computeLayout(graph([...sources, sink], edges));
    const sinkX = pos.get("sink")!.x;
    for (const s of sources) expect(sinkX).toBeGreaterThan(pos.get(s.id)!.x);
  });

  // Must-fail control: the bias must not manufacture columns out of a graph that is already deep and
  // narrow — that would turn a legible chain into a staircase.
  it("gives a deep narrow chain exactly one column per layer", () => {
    const nodes = Array.from({ length: 6 }, (_, i) => node(`n${i}`));
    const edges = nodes.slice(1).map((n, i) => ({
      id: `e${i}`,
      from: { node: `n${i}`, socket: "out" },
      to: { node: n.id, socket: "in" },
    }));
    const pos = computeLayout(graph(nodes, edges));
    expect(distinctX(pos).size).toBe(nodes.length);
  });
});
