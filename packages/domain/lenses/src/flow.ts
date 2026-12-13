/**
 * The FLOW lens as a `Scene2D` — a Sankey: nodes layered left-to-right by longest path, links drawn as
 * cubic ribbons whose thickness is their value.
 *
 * This one was SVG rather than canvas, which made it look like it already had a portable description.
 * It did not: React elements are a browser API too, so a saved `.vizx` still had no thumbnail, no
 * export and nothing an eval could look at. The layout was already pure — it just lived in a `useMemo`
 * in the web app, where nothing outside `deployments/platform/cloudflare/web-app-worker` could reach it.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathFromRoundRect } from "@commandagi/2d-core/2d/geometry";
import { clipChars, label, markedIndices, paint } from "./internal.js";
import type { LensCompileInput } from "./contract.js";

export interface FlowNode {
  id: string;
  label: string;
}
export interface FlowLink {
  s: number;
  t: number;
  v: number;
}
export interface FlowData {
  nodes: FlowNode[];
  links: FlowLink[];
}

/** The column assignment, which both the height and the placement depend on. */
export interface FlowLayers {
  /** Column index per node. */
  layer: number[];
  /** Node indices per column. */
  cols: number[][];
  /** Each node's magnitude: the larger of what flows in and what flows out. */
  val: number[];
  maxLayer: number;
}

export interface FlowBox {
  x: number;
  y: number;
  h: number;
}

export interface FlowRibbon {
  li: number;
  s: number;
  t: number;
  /** Stroke thickness in px — the ribbon is a stroked centre line, not a filled band. */
  th: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const NODE_W = 12;
const PAD_T = 10;
const PAD_B = 10;
const PAD_L = 4;
const PAD_R = 4;
const GAP = 12;
const LABEL = { sizePx: 11 } as const;

/**
 * Read the several shapes callers actually send.
 *
 * Verbatim from the renderer this replaces: links come from `links`/`edges`/`flows`, endpoints from
 * `source`/`from`/`s` and `target`/`to`/`t`, value from `value`/`weight`/`v`, and an endpoint may be a
 * node ID **or** a 0-based index into `nodes`. Node objects may carry `label` or `name`. A node named
 * by a link but absent from `nodes` is created on the spot, which is what makes `nodes` optional.
 */
export function parseFlow(data: unknown): FlowData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const rawNodes = d.nodes as unknown;
  const rawLinks = (d.links ?? d.edges ?? d.flows) as unknown;
  if (!Array.isArray(rawLinks)) return null;

  const nodes: FlowNode[] = [];
  const idIndex = new Map<string, number>();
  const ensure = (id: string, labelText?: string): number => {
    let i = idIndex.get(id);
    if (i == null) {
      i = nodes.length;
      nodes.push({ id, label: labelText ?? id });
      idIndex.set(id, i);
    } else {
      const ni = nodes[i];
      if (ni && labelText && ni.label === ni.id) ni.label = labelText;
    }
    return i;
  };
  if (Array.isArray(rawNodes)) {
    rawNodes.forEach((n, i) => {
      if (typeof n === "string") ensure(n);
      else if (n && typeof n === "object") {
        const o = n as Record<string, unknown>;
        const id = o.id != null ? String(o.id) : String(i);
        ensure(id, o.label != null ? String(o.label) : o.name != null ? String(o.name) : undefined);
      }
    });
  }
  const resolve = (ref: unknown): number | null => {
    if (ref == null) return null;
    if (typeof ref === "number" && Array.isArray(rawNodes) && ref >= 0 && ref < rawNodes.length) {
      const nn = rawNodes[ref];
      const id = typeof nn === "string" ? nn : String((nn as { id?: unknown })?.id ?? ref);
      return ensure(id);
    }
    return ensure(String(ref));
  };
  const links: FlowLink[] = [];
  for (const l of rawLinks as unknown[]) {
    if (!l || typeof l !== "object") continue;
    const o = l as Record<string, unknown>;
    const s = resolve(o.source ?? o.from ?? o.s);
    const t = resolve(o.target ?? o.to ?? o.t);
    if (s == null || t == null || s === t) continue;
    const v = Number(o.value ?? o.weight ?? o.v ?? 1);
    links.push({ s, t, v: Number.isFinite(v) && v > 0 ? v : 1 });
  }
  if (nodes.length === 0 || links.length === 0) return null;
  return { nodes, links };
}

/**
 * Longest-path layering: a node sits one column right of its deepest source.
 *
 * The relaxation is capped at `n + 1` passes so a CYCLIC input terminates instead of running forever.
 * A cycle is not rejected — a Sankey of a cyclic graph is still readable, it just stops being a
 * statement about depth — but it is bounded.
 */
export function flowLayers(parsed: FlowData): FlowLayers {
  const { nodes, links } = parsed;
  const n = nodes.length;
  const layer = new Array<number>(n).fill(0);
  for (let pass = 0; pass < n + 1; pass++) {
    let changed = false;
    for (const l of links) {
      if (layer[l.t]! < layer[l.s]! + 1) {
        layer[l.t] = layer[l.s]! + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxLayer = Math.max(0, ...layer);
  const inSum = new Array<number>(n).fill(0);
  const outSum = new Array<number>(n).fill(0);
  for (const l of links) {
    outSum[l.s]! += l.v;
    inSum[l.t]! += l.v;
  }
  // A node with no flow at all still needs a box, so its magnitude is floored rather than zeroed.
  const val = nodes.map((_, i) => Math.max(inSum[i]!, outSum[i]!, 0.0001));
  const cols: number[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (let i = 0; i < n; i++) cols[layer[i]!]!.push(i);
  return { layer, cols, val, maxLayer };
}

/** The height the diagram wants: enough for the busiest column, bounded so it never runs off a phone. */
export function flowNaturalHeight(layers: FlowLayers): number {
  const busiest = Math.max(...layers.cols.map((c) => c.length));
  return Math.max(200, Math.min(80 + busiest * 46, 460));
}

/**
 * Place the nodes and route the links.
 *
 * The vertical scale is chosen so the FULLEST column fits: every column is drawn at the same
 * px-per-unit, which is what makes two nodes' heights comparable across columns.
 */
export function flowLayout(
  parsed: FlowData,
  layers: FlowLayers,
  width: number,
  height: number,
): { boxes: (FlowBox | null)[]; ribbons: FlowRibbon[] } | null {
  const { nodes, links } = parsed;
  const { cols, val, maxLayer } = layers;
  const plotH = height - PAD_T - PAD_B;
  if (!(plotH > 0) || !(width > PAD_L + PAD_R + NODE_W)) return null;

  const gapsIn = (count: number) => Math.max(0, count - 1) * GAP;
  const perColumn = cols.map((c) => {
    const sum = c.reduce((a, i) => a + (val[i] ?? 0), 0);
    return sum > 0 ? (plotH - gapsIn(c.length)) / sum : Infinity;
  });
  const tightest = Math.min(...perColumn);
  const maxColSum = Math.max(...cols.map((c) => c.reduce((a, i) => a + (val[i] ?? 0), 0)), 0.0001);
  // Every column empty of value is a real input; fall back to a scale that still fills most of the box.
  const vScale = Number.isFinite(tightest) ? tightest : (plotH / maxColSum) * 0.8;

  const colX =
    maxLayer > 0
      ? (li: number) => PAD_L + (li / maxLayer) * (width - PAD_L - PAD_R - NODE_W)
      : () => (width - NODE_W) / 2;

  const boxes: (FlowBox | null)[] = new Array(nodes.length).fill(null);
  cols.forEach((c, ci) => {
    const totalH = c.reduce((a, i) => a + (val[i] ?? 0) * vScale, 0) + gapsIn(c.length);
    let y = PAD_T + (plotH - totalH) / 2;
    for (const i of c) {
      const hh = Math.max(2, (val[i] ?? 0) * vScale);
      boxes[i] = { x: colX(ci), y, h: hh };
      y += hh + GAP;
    }
  });

  const outOff = new Array<number>(nodes.length).fill(0);
  const inOff = new Array<number>(nodes.length).fill(0);
  const ribbons: FlowRibbon[] = links.map((l, li) => {
    const sb = boxes[l.s]!;
    const tb = boxes[l.t]!;
    const th = l.v * vScale;
    const y1 = sb.y + outOff[l.s]! + th / 2;
    const y2 = tb.y + inOff[l.t]! + th / 2;
    outOff[l.s]! += th;
    inOff[l.t]! += th;
    return { li, s: l.s, t: l.t, th: Math.max(1, th), x1: sb.x + NODE_W, y1, x2: tb.x, y2 };
  });

  return { boxes, ribbons };
}

export function compileFlowScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseFlow(input.data);
  if (!parsed) return null;
  const { width: w, height: h } = input.extent;
  if (!(w > 0) || !(h > 0)) return null;
  const layers = flowLayers(parsed);
  const placed = flowLayout(parsed, layers, w, h);
  if (!placed) return null;

  const pal = input.palette;
  const { hover, highlighted } = markedIndices(input.interaction);
  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  const nodes: SceneNode[] = [];

  // ── ribbons ──────────────────────────────────────────────────────────────────────────────────────
  const ribbons: SceneNode[] = [];
  for (const r of placed.ribbons) {
    const active = hover != null ? hover === r.s || hover === r.t : true;
    const emph = highlighted.has(r.s) || highlighted.has(r.t);
    const mx = (r.x1 + r.x2) / 2;
    ribbons.push(
      pathNode(
        `ribbon-${r.li}`,
        {
          subpaths: [
            {
              start: { x: r.x1, y: r.y1 },
              segments: [{ c1: { x: mx, y: r.y1 }, c2: { x: mx, y: r.y2 }, to: { x: r.x2, y: r.y2 } }],
            },
          ],
        },
        {
          stroke: { paint: paint(pal, "accent", emph ? 0.45 : active ? 0.18 : 0.05), width: r.th },
          label: `${parsed.nodes[r.s]?.label ?? r.s} → ${parsed.nodes[r.t]?.label ?? r.t}`,
        },
      ),
    );
  }
  nodes.push(group("ribbons", ribbons, { label: "flows" }));

  // ── nodes ────────────────────────────────────────────────────────────────────────────────────────
  const bars: SceneNode[] = [];
  for (let i = 0; i < parsed.nodes.length; i++) {
    const b = placed.boxes[i];
    const node = parsed.nodes[i];
    if (!b || !node) continue;
    const active = hover == null || hover === i;
    const emph = highlighted.has(i);
    const on = emph || hover === i;
    // A node in the left half labels to its right and vice versa, so a name never leaves the box.
    const rightSide = b.x < w / 2;
    bars.push(
      group(
        `node-${i}`,
        [
          pathNode(
            `bar-${i}`,
            pathFromRoundRect({ x: b.x, y: b.y, width: NODE_W, height: b.h }, 2),
            { fill: paint(pal, on ? "accent" : "textSoft") },
          ),
          label(
            `name-${i}`,
            clipChars(node.label, 18),
            { x: rightSide ? b.x + NODE_W + 4 : b.x - 4, y: b.y + b.h / 2 },
            rightSide ? "left" : "right",
            "middle",
            paint(pal, on ? "text" : "textSoft"),
            LABEL,
          ),
        ],
        { opacity: active || emph ? 1 : 0.4, label: node.label },
      ),
    );
  }
  nodes.push(group("nodes", bars, { label: "nodes" }));

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "flow" };
  return scene;
}
