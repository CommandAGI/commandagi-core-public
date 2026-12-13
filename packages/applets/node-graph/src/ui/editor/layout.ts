// Shared geometry + auto-layout for the Blender-style node editor.
//
// The whole editor agrees on ONE set of geometry constants so noodle endpoints can be computed
// ANALYTICALLY (no DOM measurement race): a socket's world position is a pure function of the node's
// (x, y) and the socket's row index. Data flows left→right — inputs down the LEFT edge, outputs down
// the RIGHT edge.

import type { NGGraph, NGNode, NGSocket, NGWidget, NodeGraphBinding, SocketDirection } from "../types";

/** Fixed node body width in world units (Blender-ish; keeps geometry analytic). */
export const NODE_WIDTH = 216;
/** Header band height (title + mute + collapse). */
export const HEADER_H = 34;
/** Height of one socket row. */
export const ROW_H = 26;
/** Height of one body widget CONTROL (`h-7` = 28px) plus the `gap-1.5` under it. */
export const WIDGET_H = 34;
/** Extra height a widget's uppercase label line adds above its control (`LabeledRow`). */
export const WIDGET_LABEL_H = 16;
/** The widget block's own vertical padding (`py-2`). */
export const WIDGET_BLOCK_PAD = 16;
/** Approx height of an inline viewer/preview body. */
export const VIEWER_H = 96;
/** One row of a case table (`h-7` control + the `gap-1` under it). */
export const CASE_ROW_H = 32;
/** The empty-state sentence a case table shows before anything is wired to it. */
export const CASE_EMPTY_H = 46;
/** The ENTER block on a node that holds a graph — a 44px target plus its block padding. */
export const ENTER_BLOCK_H = 60;
/** One ordered set's PORT-COUNT block — a 32px control row plus its `py-1.5` block padding. */
export const VARIADIC_BLOCK_H = 44;

/**
 * How tall one body widget renders. Widgets are NOT uniform and pretending they are is how the marquee
 * and the minimap end up disagreeing with what is on screen: a labelled widget stacks an uppercase
 * caption above its control, and a case table is as tall as it has alternatives.
 */
export function widgetHeight(w: NGWidget): number {
  const label = w.label ? WIDGET_LABEL_H : 0;
  if (w.kind === "cases")
    return label + (w.rows.length ? w.rows.length * CASE_ROW_H : CASE_EMPTY_H);
  return label + WIDGET_H;
}

/** Number of socket rows a node reserves (max of its two columns). */
export function socketRows(node: NGNode): number {
  if (node.collapsed) return 0;
  return Math.max(node.inputs.length, node.outputs.length);
}

/** Approximate rendered node height — for marquee hit-tests, bounds, and the minimap. */
export function nodeHeight(node: NGNode): number {
  if (node.collapsed) return HEADER_H;
  let h = HEADER_H + socketRows(node) * ROW_H + 6;
  // The port-count control is ON the node (one block per ordered set), so it is part of the node's
  // height — a marquee or a minimap that disagreed with that would be selecting a box the reader
  // cannot see the bottom of.
  if (node.variadic?.length) h += node.variadic.length * VARIADIC_BLOCK_H;
  if (node.widgets?.length) {
    h += WIDGET_BLOCK_PAD;
    for (const w of node.widgets) h += widgetHeight(w);
  }
  if (node.inner) h += ENTER_BLOCK_H;
  if (node.isViewer) h += VIEWER_H;
  return h;
}

/** World-space center of a socket glyph — the anchor every noodle endpoint uses. */
export function socketCenter(
  node: NGNode,
  socketId: string,
  dir: SocketDirection,
): { x: number; y: number } | null {
  const x = dir === "in" ? node.x : node.x + NODE_WIDTH;
  if (node.collapsed) return { x, y: node.y + HEADER_H / 2 };
  const list = dir === "in" ? node.inputs : node.outputs;
  const i = list.findIndex((s) => s.id === socketId);
  if (i < 0) return null;
  return { x, y: node.y + HEADER_H + (i + 0.5) * ROW_H };
}

/** Axis-aligned world bounds of a set of positioned nodes. */
export function graphBounds(nodes: NGNode[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (!nodes.length) return { minX: 0, minY: 0, maxX: NODE_WIDTH, maxY: 200 };
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_WIDTH);
    maxY = Math.max(maxY, n.y + nodeHeight(n));
  }
  return { minX, minY, maxX, maxY };
}

/** Does this graph lack stored positions (so it should be auto-laid-out for display)? */
export function needsLayout(graph: NGGraph): boolean {
  if (!graph.nodes.length) return false;
  return graph.nodes.every((n) => nearZero(n.x) && nearZero(n.y));
}
/**
 * A graph with no stored positions (a Python or Rust document declares none) is laid out by the view only: opening
 * it writes nothing to the document and adds no undo step. The first edit that places a node writes the layout the
 * person saw together with it, so the other nodes stay where they were drawn.
 */
export function placeOnFirstEdit(binding: NodeGraphBinding): NodeGraphBinding {
  return {
    ...binding,
    moveNodes: (moves) => {
      const graph = binding.getGraph();
      if (!needsLayout(graph)) return binding.moveNodes(moves);
      const all = computeLayout(graph);
      for (const [id, at] of moves) all.set(id, at);
      binding.moveNodes(all);
    },
    addNode: (type, x, y) => {
      const graph = binding.getGraph();
      if (needsLayout(graph)) binding.moveNodes(computeLayout(graph));
      binding.addNode(type, x, y);
    },
  };
}
function nearZero(v: number | undefined): boolean {
  return v == null || Math.abs(v) < 0.5;
}

const H_GAP = 96; // horizontal gap between layers
const V_GAP = 28; // vertical gap between nodes in a layer

/**
 * HOW TALL ONE COLUMN MAY GET BEFORE THE LAYOUT SPREADS SIDEWAYS.
 *
 * Pure longest-path layering puts every node with the same dependency depth in ONE column, which is
 * correct and unreadable: a video project's twelve sources all have depth 0, so they stacked into a
 * ~2400px vertical rope that no dock is tall enough to show, and the reader met the graph zoomed out to
 * nothing. The graph is drawn left→right, so the axis with room in it is the horizontal one.
 *
 * So a layer that would exceed this budget SPILLS into further sub-columns beside itself, in the order
 * the nodes appear in the document — which is the order the person who built it added them, and the
 * order they expect to read them in. Nothing about the layering changes: a spilled node keeps its
 * depth, its wires, and its position in the sequence; it is only drawn one column over.
 *
 * ~2.4 nodes of typical height, which is about what a bottom pane at its default 240px shows at a
 * comfortable zoom. Layers narrower than this are untouched, so an ordinary DAG lays out exactly as it
 * always did.
 */
export const MAX_COLUMN_H = 760;

/**
 * Break one layer's nodes into columns of at most {@link MAX_COLUMN_H}, preserving order.
 *
 * A node taller than the whole budget still gets its own column rather than being dropped or shrunk —
 * the budget is a target for STACKING, never a constraint on a node.
 */
export function spillColumns(nodes: readonly NGNode[], budget = MAX_COLUMN_H): NGNode[][] {
  const cols: NGNode[][] = [];
  let current: NGNode[] = [];
  let height = 0;
  for (const n of nodes) {
    const h = nodeHeight(n) + V_GAP;
    if (current.length && height + h > budget) {
      cols.push(current);
      current = [];
      height = 0;
    }
    current.push(n);
    height += h;
  }
  if (current.length) cols.push(current);
  return cols;
}

/**
 * Layered left→right layout via LONGEST-PATH layering. Layer(node) = longest path from any source;
 * within a layer, nodes stack top-to-bottom in document order and SPILL into extra columns once the
 * stack would pass {@link MAX_COLUMN_H} (see there for why). Cycles are broken by the visited guard (a
 * back-edge simply doesn't deepen the layer). Deterministic and dependency-free.
 */
export function computeLayout(graph: NGGraph): Map<string, { x: number; y: number }> {
  const nodes = graph.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outAdj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) {
    outAdj.set(n.id, []);
    indeg.set(n.id, 0);
  }
  for (const e of graph.edges) {
    if (!byId.has(e.from.node) || !byId.has(e.to.node)) continue;
    if (e.from.node === e.to.node) continue;
    outAdj.get(e.from.node)!.push(e.to.node);
    indeg.set(e.to.node, (indeg.get(e.to.node) ?? 0) + 1);
  }

  // Longest-path layer via memoized DFS (guards against cycles).
  const layer = new Map<string, number>();
  const stack = new Set<string>();
  const depth = (id: string): number => {
    if (layer.has(id)) return layer.get(id)!;
    if (stack.has(id)) return 0; // cycle: treat back-edge as no-deepen
    stack.add(id);
    let d = 0;
    for (const n of nodes) {
      if (outAdj.get(n.id)!.includes(id)) d = Math.max(d, depth(n.id) + 1);
    }
    stack.delete(id);
    layer.set(id, d);
    return d;
  };
  for (const n of nodes) depth(n.id);

  // Group by layer, preserving a stable order, then stack vertically.
  const byLayer = new Map<number, NGNode[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) ?? 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l)!.push(n);
  }
  const pos = new Map<string, { x: number; y: number }>();
  const layers = [...byLayer.keys()].sort((a, b) => a - b);

  // Each layer is one or more columns wide, so x advances by however many this layer took rather than
  // by the layer index — otherwise a spilled column would be drawn straight through the next layer.
  const columns: NGNode[][] = [];
  let cursor = 0;
  const columnX: number[] = [];
  for (const l of layers) {
    for (const col of spillColumns(byLayer.get(l)!)) {
      columns.push(col);
      columnX.push(cursor);
      cursor += NODE_WIDTH + H_GAP;
    }
  }

  const columnHeight = (col: readonly NGNode[]) =>
    col.reduce((s, n) => s + nodeHeight(n) + V_GAP, 0);
  // Vertically center each column around the tallest one so the DAG reads balanced.
  let tallest = 0;
  for (const col of columns) tallest = Math.max(tallest, columnHeight(col));
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i]!;
    let y = (tallest - columnHeight(col)) / 2;
    for (const n of col) {
      pos.set(n.id, { x: columnX[i]!, y });
      y += nodeHeight(n) + V_GAP;
    }
  }
  return pos;
}

/** A socket is "connected" when some edge lands on it (input side) — drives widget vs. plain row. */
export function connectedInputs(graph: NGGraph, nodeId: string): Set<string> {
  const s = new Set<string>();
  for (const e of graph.edges) if (e.to.node === nodeId) s.add(e.to.socket);
  return s;
}

export function socketById(node: NGNode, id: string): NGSocket | undefined {
  return node.inputs.find((s) => s.id === id) ?? node.outputs.find((s) => s.id === id);
}
