/**
 * Network / connectome file-format parsers → {@link GraphFeature} objects.
 *
 * PURE + SYNCHRONOUS: no DOM, no async, no external deps. A GraphFeature is a kernel-free "reality"
 * primitive — nodes at 3D positions joined by edges (a connectome: nodes = cells/neurons, edges =
 * synapses/contacts; or a protein-interaction net, a pipe/circuit graph). See {@link ../model/types}.
 *
 * Supported inputs:
 *   - D3 / NetworkX node-link JSON  → {@link parseNodeLinkJson}
 *   - Plain edge lists + CSV adjacency matrices → {@link parseEdgeList}
 *   - GraphML XML                   → {@link parseGraphml}
 *   - Multi-cell SWC bundles (somas as nodes) → {@link parseSwcForest}
 *   - Extension dispatch            → {@link importGraphFile}
 *
 * A recurring problem: many connectome formats give edges but NO node coordinates. In that case we
 * compute a DETERMINISTIC 3D force-directed layout (Fibonacci-sphere seed + Fruchterman-Reingold
 * relaxation, no Math.random) so the graph always renders, then scale so the bounding box's max
 * dimension ≈ 120 mm. Malformed lines are skipped; a source with zero nodes throws a clear Error.
 */

import { parseCssColor } from "@commandagi/2d-core/color";
import { newId } from "@commandagi/3d-core/ids";
import type { Feature, GraphFeature } from "@commandagi/3d-core/types";

// ============================================================================
// Caps
// ============================================================================

/** Hard cap on node count (drop lowest-degree nodes beyond this). */
const MAX_NODES = 100000;
/** Hard cap on edge count (drop excess edges). */
const MAX_EDGES = 2000000;
/** Target bounding-box max dimension after layout (mm). */
const TARGET_SPAN_MM = 120;

// ============================================================================
// Shared helpers
// ============================================================================

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Is a token a finite number? (empty / non-numeric → false) */
function isNumeric(tok: string): boolean {
  if (tok.length === 0) return false;
  const n = Number(tok);
  return Number.isFinite(n);
}

/**
 * Parse a color spec into 0..1 RGB, or null.
 *
 * Strings go to the graphics substrate's CSS parser, so a graph file may now say `red`, `rgb(…)` or
 * `hsl(…)` as well as hex — and alpha, which a node colour has no channel for, is dropped rather
 * than folded into the RGB. The one thing it does not accept is a hash-less `rrggbb`, which exported
 * graph files do write, so that is restored before asking; no CSS colour name is all-hex, and the
 * parser rejects the lengths (5, 7) this admits but hex does not.
 *
 * The numeric-array form has no CSS equivalent — it is how a graph file that thinks in channels
 * rather than in text writes a colour — so it stays here.
 */
function parseColor(c: unknown): [number, number, number] | null {
  if (typeof c === "string") {
    const s = c.trim();
    const css = parseCssColor(/^[0-9a-fA-F]+$/.test(s) ? `#${s}` : s);
    return css ? [css[0], css[1], css[2]] : null;
  }
  if (Array.isArray(c) && c.length >= 3) {
    const r = Number(c[0]);
    const g = Number(c[1]);
    const b = Number(c[2]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      // Heuristic: values >1 are 0..255.
      const scale = r > 1 || g > 1 || b > 1 ? 1 / 255 : 1;
      return [clamp(r * scale, 0, 1), clamp(g * scale, 0, 1), clamp(b * scale, 0, 1)];
    }
  }
  return null;
}

/**
 * Cap node count by keeping the highest-degree nodes. Returns a remap old→new (or -1 if dropped) plus
 * the kept count. Degree is computed from the flat edge list.
 */
function capNodesByDegree(nodeCount: number, edges: number[]): { remap: number[]; kept: number } {
  if (nodeCount <= MAX_NODES) {
    const remap = new Array<number>(nodeCount);
    for (let i = 0; i < nodeCount; i++) remap[i] = i;
    return { remap, kept: nodeCount };
  }
  const degree = new Array<number>(nodeCount).fill(0);
  for (let e = 0; e + 1 < edges.length; e += 2) {
    const a = edges[e]!;
    const b = edges[e + 1]!;
    if (a >= 0 && a < nodeCount) degree[a]!++;
    if (b >= 0 && b < nodeCount) degree[b]!++;
  }
  const order = Array.from({ length: nodeCount }, (_, i) => i);
  order.sort((x, y) => degree[y]! - degree[x]! || x - y);
  const keep = new Set<number>();
  for (let i = 0; i < MAX_NODES; i++) keep.add(order[i]!);
  const remap = new Array<number>(nodeCount).fill(-1);
  let next = 0;
  // Preserve original index order among kept nodes for stable output.
  for (let i = 0; i < nodeCount; i++) {
    if (keep.has(i)) remap[i] = next++;
  }
  return { remap, kept: next };
}

/**
 * Assemble a GraphFeature from raw parsed pieces: remap+cap nodes, drop dangling/excess edges, run a
 * layout if any position is missing, scale to the target span, and attach a `source` record. Throws if
 * zero nodes survive.
 */
function buildGraph(input: {
  format: string;
  name?: string;
  nodeCount: number;
  /** Sparse positions: `pos[i]` is [x,y,z] in mm, or undefined if unknown. */
  pos: Array<[number, number, number] | undefined>;
  edges: number[];
  edgeWeights?: number[];
  nodeGroups?: Array<number | undefined>;
  nodeColors?: Array<[number, number, number] | undefined>;
  nodeSizes?: Array<number | undefined>;
  directed?: boolean;
}): GraphFeature {
  const { format, name } = input;
  let { nodeCount, edges, edgeWeights } = input;

  if (nodeCount <= 0) {
    throw new Error(`graph import (${format}): no nodes found`);
  }

  // Cap nodes by degree, remap edges.
  const { remap, kept } = capNodesByDegree(nodeCount, edges);
  if (kept <= 0) throw new Error(`graph import (${format}): no nodes survived capping`);

  const remappedEdges: number[] = [];
  const remappedWeights: number[] | undefined = edgeWeights ? [] : undefined;
  for (let e = 0; e + 1 < edges.length; e += 2) {
    const a = remap[edges[e]!] ?? -1;
    const b = remap[edges[e + 1]!] ?? -1;
    if (a < 0 || b < 0 || a === b) continue;
    if (remappedEdges.length >= MAX_EDGES * 2) break;
    remappedEdges.push(a, b);
    if (remappedWeights && edgeWeights) remappedWeights.push(edgeWeights[e / 2] ?? 1);
  }

  // Rebuild per-node arrays under the remap.
  const kNode = kept;
  const pos = new Array<[number, number, number] | undefined>(kNode);
  const groups = input.nodeGroups ? new Array<number | undefined>(kNode) : undefined;
  const colors = input.nodeColors
    ? new Array<[number, number, number] | undefined>(kNode)
    : undefined;
  const sizes = input.nodeSizes ? new Array<number | undefined>(kNode) : undefined;
  for (let i = 0; i < nodeCount; i++) {
    const j = remap[i]!;
    if (j < 0) continue;
    pos[j] = input.pos[i];
    if (groups && input.nodeGroups) groups[j] = input.nodeGroups[i];
    if (colors && input.nodeColors) colors[j] = input.nodeColors[i];
    if (sizes && input.nodeSizes) sizes[j] = input.nodeSizes[i];
  }

  // Determine whether every node has a real coordinate.
  let allHavePos = true;
  for (let i = 0; i < kNode; i++) {
    if (!pos[i]) {
      allHavePos = false;
      break;
    }
  }

  // Explicit coordinates are preserved as-is; only a computed layout is rescaled to the target span.
  let nodePositions: number[];
  if (allHavePos) {
    nodePositions = flattenPositions(pos, kNode);
  } else {
    nodePositions = layout3d(kNode, remappedEdges);
    scaleToSpan(nodePositions, TARGET_SPAN_MM);
  }

  // Build optional arrays only if any meaningful data present.
  const nodeGroups = buildIntArray(groups, kNode);
  const nodeColors = buildColorArray(colors, kNode);
  const nodeSizes = buildSizeArray(sizes, kNode);

  const feature: GraphFeature = {
    id: newId("feat"),
    name: name ? stripExt(name) : "Graph",
    type: "graph",
    nodePositions,
    edges: remappedEdges,
    source: {
      format,
      fileName: name,
      title: name ? stripExt(name) : "Graph",
      nodeCount: kNode,
      edgeCount: remappedEdges.length / 2,
    },
  };
  if (remappedWeights && remappedWeights.length === remappedEdges.length / 2) {
    feature.edgeWeights = remappedWeights;
  }
  if (input.directed) feature.directed = true;
  if (nodeGroups) feature.nodeGroups = nodeGroups;
  if (nodeColors) feature.nodeColors = nodeColors;
  if (nodeSizes) feature.nodeSizes = nodeSizes;
  return feature;
}

function flattenPositions(pos: Array<[number, number, number] | undefined>, n: number): number[] {
  const out = new Array<number>(n * 3);
  for (let i = 0; i < n; i++) {
    const p = pos[i];
    out[i * 3] = p ? p[0] : 0;
    out[i * 3 + 1] = p ? p[1] : 0;
    out[i * 3 + 2] = p ? p[2] : 0;
  }
  return out;
}

function buildIntArray(
  src: Array<number | undefined> | undefined,
  n: number,
): number[] | undefined {
  if (!src) return undefined;
  let any = false;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (v !== undefined && Number.isFinite(v)) {
      out[i] = Math.trunc(v);
      any = true;
    } else {
      out[i] = 0;
    }
  }
  return any ? out : undefined;
}

function buildColorArray(
  src: Array<[number, number, number] | undefined> | undefined,
  n: number,
): number[] | undefined {
  if (!src) return undefined;
  let any = false;
  const out = new Array<number>(n * 3);
  for (let i = 0; i < n; i++) {
    const c = src[i];
    if (c) {
      out[i * 3] = c[0];
      out[i * 3 + 1] = c[1];
      out[i * 3 + 2] = c[2];
      any = true;
    } else {
      out[i * 3] = 0.6;
      out[i * 3 + 1] = 0.6;
      out[i * 3 + 2] = 0.6;
    }
  }
  return any ? out : undefined;
}

function buildSizeArray(
  src: Array<number | undefined> | undefined,
  n: number,
): number[] | undefined {
  if (!src) return undefined;
  let any = false;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (v !== undefined && Number.isFinite(v) && v > 0) {
      out[i] = v;
      any = true;
    } else {
      out[i] = 1;
    }
  }
  return any ? out : undefined;
}

function stripExt(name: string): string {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

// ============================================================================
// Deterministic 3D force-directed layout
// ============================================================================

/**
 * Deterministic 3D layout for a graph given only edges. Seeds node `i` on a Fibonacci sphere (radius
 * scaled by node count) then runs a Fruchterman-Reingold-style relaxation: all-pairs repulsion +
 * per-edge attraction with a cooling schedule. No Math.random — seeds are index-derived, so the same
 * graph always lays out the same way. O(N²) per iteration; iterations are capped for large N.
 *
 * Returns a flat 3N position array (arbitrary scale — caller rescales to the target span).
 */
export function layout3d(n: number, edges: number[]): number[] {
  const pos = new Array<number>(n * 3);

  if (n === 1) {
    pos[0] = 0;
    pos[1] = 0;
    pos[2] = 0;
    return pos;
  }

  // --- Fibonacci-sphere seeding (deterministic) ---
  const radius = Math.cbrt(n) * 1.5 + 1;
  const golden = Math.PI * (3 - Math.sqrt(5)); // ~2.399963
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2; // 1 → -1
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    // Small index-derived jitter so degenerate (all-collinear) seeds separate deterministically.
    const jitter = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.02;
    pos[i * 3] = (Math.cos(theta) * r + jitter) * radius;
    pos[i * 3 + 1] = y * radius;
    pos[i * 3 + 2] = (Math.sin(theta) * r - jitter) * radius;
  }

  const edgeCount = Math.floor(edges.length / 2);
  if (edgeCount === 0) return pos; // no forces to apply; the sphere is already a fine layout

  // --- Fruchterman-Reingold relaxation ---
  // Ideal edge length k; iterations shrink for large graphs to bound cost.
  const area = radius * radius * 4;
  const k = Math.sqrt(area / n) + 0.5;
  const k2 = k * k;
  const iterations = n > 4000 ? 60 : n > 1000 ? 120 : 200;
  let temp = radius * 0.4;
  const cool = temp / (iterations + 1);

  const disp = new Array<number>(n * 3);

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n * 3; i++) disp[i] = 0;

    // Repulsion (all pairs).
    for (let i = 0; i < n; i++) {
      const ix = pos[i * 3]!;
      const iy = pos[i * 3 + 1]!;
      const iz = pos[i * 3 + 2]!;
      for (let j = i + 1; j < n; j++) {
        let dx = ix - pos[j * 3]!;
        let dy = iy - pos[j * 3 + 1]!;
        let dz = iz - pos[j * 3 + 2]!;
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-6) {
          // Coincident: nudge apart deterministically using indices.
          dx = ((i * 7 + 1) % 13) / 13 - 0.5;
          dy = ((j * 5 + 1) % 11) / 11 - 0.5;
          dz = ((i + j) % 7) / 7 - 0.5;
          d2 = dx * dx + dy * dy + dz * dz + 1e-4;
        }
        const dist = Math.sqrt(d2);
        const force = k2 / d2; // repulsive magnitude / dist, folded below
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        const fz = (dz / dist) * force;
        disp[i * 3] = disp[i * 3]! + fx;
        disp[i * 3 + 1] = disp[i * 3 + 1]! + fy;
        disp[i * 3 + 2] = disp[i * 3 + 2]! + fz;
        disp[j * 3] = disp[j * 3]! - fx;
        disp[j * 3 + 1] = disp[j * 3 + 1]! - fy;
        disp[j * 3 + 2] = disp[j * 3 + 2]! - fz;
      }
    }

    // Attraction (per edge).
    for (let e = 0; e < edgeCount; e++) {
      const a = edges[e * 2]!;
      const b = edges[e * 2 + 1]!;
      if (a === b) continue;
      const dx = pos[a * 3]! - pos[b * 3]!;
      const dy = pos[a * 3 + 1]! - pos[b * 3 + 1]!;
      const dz = pos[a * 3 + 2]! - pos[b * 3 + 2]!;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6;
      const force = (dist * dist) / k; // attractive magnitude / dist folded below
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      const fz = (dz / dist) * force;
      disp[a * 3] = disp[a * 3]! - fx;
      disp[a * 3 + 1] = disp[a * 3 + 1]! - fy;
      disp[a * 3 + 2] = disp[a * 3 + 2]! - fz;
      disp[b * 3] = disp[b * 3]! + fx;
      disp[b * 3 + 1] = disp[b * 3 + 1]! + fy;
      disp[b * 3 + 2] = disp[b * 3 + 2]! + fz;
    }

    // Apply displacement, capped by temperature.
    for (let i = 0; i < n; i++) {
      const dx = disp[i * 3]!;
      const dy = disp[i * 3 + 1]!;
      const dz = disp[i * 3 + 2]!;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
      const capped = Math.min(len, temp);
      pos[i * 3] = pos[i * 3]! + (dx / len) * capped;
      pos[i * 3 + 1] = pos[i * 3 + 1]! + (dy / len) * capped;
      pos[i * 3 + 2] = pos[i * 3 + 2]! + (dz / len) * capped;
    }

    temp = Math.max(temp - cool, cool * 0.5);
  }

  return pos;
}

/** Rescale a flat 3N position array in place so its bounding-box max dimension ≈ span (mm), centered. */
function scaleToSpan(positions: number[], span: number): void {
  const n = Math.floor(positions.length / 3);
  if (n === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    if (Number.isFinite(x)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    if (Number.isFinite(y)) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (Number.isFinite(z)) {
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const dim = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const scale = dim > 1e-9 ? span / dim : 1;
  for (let i = 0; i < n; i++) {
    positions[i * 3] = (positions[i * 3]! - cx) * scale;
    positions[i * 3 + 1] = (positions[i * 3 + 1]! - cy) * scale;
    positions[i * 3 + 2] = (positions[i * 3 + 2]! - cz) * scale;
  }
}

// ============================================================================
// 1. D3 / NetworkX node-link JSON
// ============================================================================

/**
 * Parse a D3 node-link / NetworkX `json_graph.node_link_data` document:
 * `{ nodes:[{id, x?,y?,z?, group?, color?, size?}], links:[{source, target, weight?}] }`.
 * Node ids (any scalar) map to dense indices in first-seen order. When every node has x/y/z those are
 * used; otherwise a layout is computed. `group`→nodeGroups, `color`→nodeColors, `size`→nodeSizes.
 */
export function parseNodeLinkJson(text: string, name?: string): GraphFeature {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`node-link JSON: invalid JSON (${(err as Error).message})`);
  }
  if (!doc || typeof doc !== "object") throw new Error("node-link JSON: not an object");
  const obj = doc as Record<string, unknown>;
  const rawNodes = Array.isArray(obj.nodes) ? (obj.nodes as unknown[]) : [];
  const rawLinks = Array.isArray(obj.links)
    ? (obj.links as unknown[])
    : Array.isArray(obj.edges)
      ? (obj.edges as unknown[])
      : [];

  const directed = obj.directed === true;

  const idToIndex = new Map<string, number>();
  const pos: Array<[number, number, number] | undefined> = [];
  const groups: Array<number | undefined> = [];
  const colors: Array<[number, number, number] | undefined> = [];
  const sizes: Array<number | undefined> = [];

  const idKey = (v: unknown): string => (typeof v === "object" ? JSON.stringify(v) : String(v));

  const ensureNode = (rawId: unknown): number => {
    const key = idKey(rawId);
    let idx = idToIndex.get(key);
    if (idx === undefined) {
      idx = idToIndex.size;
      idToIndex.set(key, idx);
      pos[idx] = undefined;
      groups[idx] = undefined;
      colors[idx] = undefined;
      sizes[idx] = undefined;
    }
    return idx;
  };

  for (const raw of rawNodes) {
    if (!raw || typeof raw !== "object") continue;
    const node = raw as Record<string, unknown>;
    const id = "id" in node ? node.id : undefined;
    if (id === undefined || id === null) continue;
    const idx = ensureNode(id);
    const x = Number(node.x);
    const y = Number(node.y);
    const z = Number(node.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      pos[idx] = [x, y, z];
    }
    if (node.group !== undefined) {
      const g = Number(node.group);
      if (Number.isFinite(g)) groups[idx] = Math.trunc(g);
    }
    const col = parseColor(node.color);
    if (col) colors[idx] = col;
    if (node.size !== undefined) {
      const s = Number(node.size);
      if (Number.isFinite(s)) sizes[idx] = s;
    }
  }

  const edges: number[] = [];
  const weights: number[] = [];
  let sawWeight = false;
  for (const raw of rawLinks) {
    if (!raw || typeof raw !== "object") continue;
    const link = raw as Record<string, unknown>;
    const s = "source" in link ? link.source : undefined;
    const t = "target" in link ? link.target : undefined;
    if (s === undefined || s === null || t === undefined || t === null) continue;
    const a = ensureNode(s);
    const b = ensureNode(t);
    edges.push(a, b);
    const w = Number(link.weight ?? link.value);
    if (Number.isFinite(w)) {
      weights.push(w);
      sawWeight = true;
    } else {
      weights.push(1);
    }
  }

  return buildGraph({
    format: "node-link-json",
    name,
    nodeCount: idToIndex.size,
    pos,
    edges,
    edgeWeights: sawWeight ? weights : undefined,
    nodeGroups: groups,
    nodeColors: colors,
    nodeSizes: sizes,
    directed,
  });
}

// ============================================================================
// 2. Edge list / CSV adjacency matrix
// ============================================================================

/**
 * Parse a plain-text edge list (each non-comment line `a b [weight]`, whitespace or comma separated;
 * string node ids mapped to indices in first-seen order) OR a CSV/whitespace **adjacency matrix**
 * (N rows × N numeric columns → entry[i][j] > 0 is an edge i→j with that weight). The adjacency form
 * is detected when row count equals the column count of the first row and every cell is numeric.
 */
export function parseEdgeList(text: string, name?: string): GraphFeature {
  const lines = text.split(/\r?\n/);

  // Collect non-empty, non-comment rows split into tokens.
  const rows: string[][] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("#") || trimmed.startsWith("%") || trimmed.startsWith("//")) continue;
    const toks = trimmed.split(/[\s,;]+/).filter((t) => t.length > 0);
    if (toks.length > 0) rows.push(toks);
  }

  if (rows.length === 0) throw new Error("edge list: no data rows");

  // --- Adjacency-matrix detection ---
  const firstCols = rows[0]!.length;
  const isSquare = rows.length === firstCols && firstCols >= 2;
  let allNumeric = isSquare;
  if (allNumeric) {
    for (const row of rows) {
      if (row.length !== firstCols) {
        allNumeric = false;
        break;
      }
      for (const cell of row) {
        if (!isNumeric(cell)) {
          allNumeric = false;
          break;
        }
      }
      if (!allNumeric) break;
    }
  }

  if (allNumeric) {
    // Adjacency matrix: N = row count.
    const n = rows.length;
    const edges: number[] = [];
    const weights: number[] = [];
    let directed = false;
    for (let i = 0; i < n; i++) {
      const row = rows[i]!;
      for (let j = 0; j < n; j++) {
        const w = Number(row[j]);
        if (Number.isFinite(w) && w > 0) {
          if (i < j) {
            edges.push(i, j);
            weights.push(w);
          } else if (i > j) {
            // Lower triangle: only add if the symmetric upper entry is absent/zero (→ directed).
            const upper = Number(rows[j]![i]);
            if (!(Number.isFinite(upper) && upper > 0)) {
              edges.push(i, j);
              weights.push(w);
              directed = true;
            }
          }
          // Ignore diagonal (self-loops).
        }
      }
    }
    return buildGraph({
      format: "adjacency-matrix",
      name,
      nodeCount: n,
      pos: new Array<[number, number, number] | undefined>(n).fill(undefined),
      edges,
      edgeWeights: weights,
      directed,
    });
  }

  // --- Edge list ---
  const idToIndex = new Map<string, number>();
  const ensureNode = (id: string): number => {
    let idx = idToIndex.get(id);
    if (idx === undefined) {
      idx = idToIndex.size;
      idToIndex.set(id, idx);
    }
    return idx;
  };

  const edges: number[] = [];
  const weights: number[] = [];
  let sawWeight = false;
  for (const toks of rows) {
    if (toks.length < 2) continue; // need at least a→b
    const a = ensureNode(toks[0]!);
    const b = ensureNode(toks[1]!);
    edges.push(a, b);
    if (toks.length >= 3 && isNumeric(toks[2]!)) {
      weights.push(Number(toks[2]));
      sawWeight = true;
    } else {
      weights.push(1);
    }
  }

  return buildGraph({
    format: "edge-list",
    name,
    nodeCount: idToIndex.size,
    pos: new Array<[number, number, number] | undefined>(idToIndex.size).fill(undefined),
    edges,
    edgeWeights: sawWeight ? weights : undefined,
  });
}

// ============================================================================
// 3. GraphML XML
// ============================================================================

/**
 * Parse a GraphML document with a small regex tokenizer (no DOM). Reads `<node id="…">` (with optional
 * child `<data key="x|y|z|group|color|size">…</data>`) and `<edge source="…" target="…">` (optional
 * `<data key="weight">`). `directed` comes from `<graph edgedefault="directed">`. Data keys are matched
 * on their raw name and on any `<key>` declaration's `attr.name`. Layout is computed when coords are
 * missing.
 */
export function parseGraphml(text: string, name?: string): GraphFeature {
  // Map GraphML <key id="dN" attr.name="x"/> declarations → semantic name.
  const keyName = new Map<string, string>();
  const keyDeclRe = /<key\b([^>]*)\/?>/g;
  let km: RegExpExecArray | null;
  while ((km = keyDeclRe.exec(text)) !== null) {
    const attrs = km[1]!;
    const id = attr(attrs, "id");
    const nm = attr(attrs, "attr.name") ?? attr(attrs, "attr.type");
    if (id && nm) keyName.set(id, nm.toLowerCase());
  }

  const directed = /<graph\b[^>]*edgedefault\s*=\s*["']directed["']/i.test(text);

  const idToIndex = new Map<string, number>();
  const pos: Array<[number, number, number] | undefined> = [];
  const groups: Array<number | undefined> = [];
  const colors: Array<[number, number, number] | undefined> = [];
  const sizes: Array<number | undefined> = [];

  const ensureNode = (id: string): number => {
    let idx = idToIndex.get(id);
    if (idx === undefined) {
      idx = idToIndex.size;
      idToIndex.set(id, idx);
      pos[idx] = undefined;
      groups[idx] = undefined;
      colors[idx] = undefined;
      sizes[idx] = undefined;
    }
    return idx;
  };

  // Nodes: match <node ...>...</node> or self-closing <node .../>.
  const nodeRe = /<node\b([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g;
  let nm2: RegExpExecArray | null;
  while ((nm2 = nodeRe.exec(text)) !== null) {
    const attrs = nm2[1]!;
    const inner = nm2[3] ?? "";
    const id = attr(attrs, "id");
    if (!id) continue;
    const idx = ensureNode(id);
    const data = readDataMap(inner, keyName);
    const x = Number(data.get("x") ?? data.get("x0") ?? attr(attrs, "x"));
    const y = Number(data.get("y") ?? data.get("y0") ?? attr(attrs, "y"));
    const z = Number(data.get("z") ?? data.get("z0") ?? attr(attrs, "z") ?? "0");
    if (Number.isFinite(x) && Number.isFinite(y)) {
      pos[idx] = [x, y, Number.isFinite(z) ? z : 0];
    }
    const g = data.get("group") ?? data.get("community") ?? data.get("module");
    if (g !== undefined && isNumeric(g)) groups[idx] = Math.trunc(Number(g));
    const col = data.get("color") ?? data.get("colour");
    if (col) {
      const c = parseColor(col);
      if (c) colors[idx] = c;
    }
    const sz = data.get("size") ?? data.get("radius");
    if (sz !== undefined && isNumeric(sz)) sizes[idx] = Number(sz);
  }

  // Edges.
  const edges: number[] = [];
  const weights: number[] = [];
  let sawWeight = false;
  const edgeRe = /<edge\b([^>]*?)(\/>|>([\s\S]*?)<\/edge>)/g;
  let em: RegExpExecArray | null;
  while ((em = edgeRe.exec(text)) !== null) {
    const attrs = em[1]!;
    const inner = em[3] ?? "";
    const s = attr(attrs, "source");
    const t = attr(attrs, "target");
    if (!s || !t) continue;
    const a = ensureNode(s);
    const b = ensureNode(t);
    edges.push(a, b);
    const data = readDataMap(inner, keyName);
    const w = data.get("weight") ?? data.get("value");
    if (w !== undefined && isNumeric(w)) {
      weights.push(Number(w));
      sawWeight = true;
    } else {
      weights.push(1);
    }
  }

  if (idToIndex.size === 0) throw new Error("graphml: no <node> elements found");

  return buildGraph({
    format: "graphml",
    name,
    nodeCount: idToIndex.size,
    pos,
    edges,
    edgeWeights: sawWeight ? weights : undefined,
    nodeGroups: groups,
    nodeColors: colors,
    nodeSizes: sizes,
    directed,
  });
}

/** Read an XML attribute value from an attribute-string blob. */
function attr(attrs: string, key: string): string | undefined {
  const re = new RegExp(
    `\\b${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*["']([^"']*)["']`,
    "i",
  );
  const m = re.exec(attrs);
  return m ? m[1] : undefined;
}

/** Read `<data key="…">value</data>` children into a name→value map (key resolved via keyName). */
function readDataMap(inner: string, keyName: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  const dataRe = /<data\b([^>]*)>([\s\S]*?)<\/data>/g;
  let dm: RegExpExecArray | null;
  while ((dm = dataRe.exec(inner)) !== null) {
    const rawKey = attr(dm[1]!, "key");
    if (!rawKey) continue;
    const semantic = (keyName.get(rawKey) ?? rawKey).toLowerCase();
    out.set(semantic, dm[2]!.trim());
  }
  return out;
}

// ============================================================================
// 4. SWC forest (somas as graph nodes)
// ============================================================================

/**
 * Parse a multi-cell SWC bundle as a CELL graph: each SWC tree's root/soma becomes one graph NODE at
 * its position. A single SWC carries no inter-cell links, so this fallback emits nodes with NO edges —
 * useful mainly when several somas are stacked in one file and you want them placed as points. Because
 * real positions exist, no layout is run.
 */
export function parseSwcForest(text: string, name?: string): GraphFeature {
  const lines = text.split(/\r?\n/);
  const pos: Array<[number, number, number] | undefined> = [];
  // We treat every root (parent -1) as a node; prefer type-1 (soma) rows as the anchor per tree, but a
  // single SWC usually has one root, so this collects all roots across a concatenated bundle.
  let sawRootThisBlock = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.length === 0 || t.startsWith("#")) continue;
    const toks = t.split(/[\s,]+/).filter((x) => x.length > 0);
    if (toks.length < 7) continue;
    const type = Number(toks[1]);
    const x = Number(toks[2]);
    const y = Number(toks[3]);
    const z = Number(toks[4]);
    const parent = Number(toks[6]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    // A root (parent -1) or an explicit soma (type 1) starts/anchors a cell node.
    if (parent === -1) {
      pos.push([x, y, z]);
      sawRootThisBlock = true;
    } else if (type === 1 && !sawRootThisBlock) {
      // Soma sample without having seen a root — still register it as a cell anchor.
      pos.push([x, y, z]);
    }
  }

  if (pos.length === 0) throw new Error("swc forest: no root/soma nodes found");

  return buildGraph({
    format: "swc-forest",
    name,
    nodeCount: pos.length,
    pos,
    edges: [],
  });
}

// ============================================================================
// 5. Extension dispatch
// ============================================================================

/**
 * Dispatch a graph/network file to the right parser by filename extension. Returns null for unknown
 * extensions (the caller decides ordering — `.csv` in particular is ambiguous and only claimed here).
 */
export function importGraphFile(name: string, text: string): Feature | null {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "json":
      return parseNodeLinkJson(text, name);
    case "graphml":
      return parseGraphml(text, name);
    case "gml":
      // GML has its own syntax; try GraphML-ish parsing first, fall back to an edge list.
      try {
        return parseGraphml(text, name);
      } catch {
        return parseEdgeList(text, name);
      }
    case "edges":
    case "edgelist":
    case "csv":
    case "tsv":
    case "adj":
      return parseEdgeList(text, name);
    case "swc":
      return parseSwcForest(text, name);
    default:
      return null;
  }
}
