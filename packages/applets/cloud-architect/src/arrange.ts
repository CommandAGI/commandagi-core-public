// Diagram arrangement — turn a CloudSystem into positioned nodes + provider swimlanes. (Named
// `arrange`, not `layout`, because `layout.ts` under an app/ segment is a reserved Next.js route file.)
// The arrangement reads holistic→detailed LEFT→RIGHT: foundational resources (a VPC, an IAM role —
// things nothing depends *on* but everything hangs *off*) sit on the left; the resources that depend
// on them march rightward by dependency depth. Providers are horizontal swimlanes so a multi-cloud
// project reads as stacked bands. Pure geometry, no React.

import {
  type CloudProvider,
  type CloudSystem,
  type Resource,
  formatResourceRef,
  providerOf,
} from "./model";

export const NODE_W = 176;
export const NODE_H = 60;
const COL_GAP = 72;
const ROW_GAP = 20;
const LANE_PAD = 18;
const LANE_HEADER = 26;
const CANVAS_PAD = 40;

/** Preferred swimlane order (major clouds first, then the rest). */
const PROVIDER_ORDER: CloudProvider[] = [
  "aws",
  "gcp",
  "azure",
  "kubernetes",
  "cloudflare",
  "github",
  "datadog",
  "other",
];

export interface PlacedNode extends Resource {
  key: string;
  provider: CloudProvider;
  x: number;
  y: number;
  col: number;
}

export interface Lane {
  provider: CloudProvider;
  y: number;
  height: number;
}

export interface PlacedEdge {
  fromKey: string;
  toKey: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Layout {
  nodes: PlacedNode[];
  lanes: Lane[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

/** Longest-dependency-chain depth per node (memoized, cycle-safe). depth 0 = depends on nothing. */
function computeDepths(system: CloudSystem): Map<string, number> {
  const out = new Map<string, string[]>();
  for (const r of system.resources) out.set(formatResourceRef(r.ref), []);
  for (const rel of system.relations) {
    out.get(formatResourceRef(rel.from))?.push(formatResourceRef(rel.to));
  }

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const walk = (key: string): number => {
    const cached = depth.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0; // cycle guard
    visiting.add(key);
    let d = 0;
    for (const dep of out.get(key) ?? []) {
      if (dep === key) continue;
      d = Math.max(d, walk(dep) + 1);
    }
    visiting.delete(key);
    depth.set(key, d);
    return d;
  };
  for (const key of out.keys()) walk(key);
  return depth;
}

export function layoutGraph(system: CloudSystem): Layout {
  const depth = computeDepths(system);

  // Group by provider, then by column (=depth) within each provider.
  const byProvider = new Map<CloudProvider, Resource[]>();
  for (const r of system.resources) {
    const provider = providerOf(r.ref.kind);
    const list = byProvider.get(provider) ?? [];
    list.push(r);
    byProvider.set(provider, list);
  }

  const providers = PROVIDER_ORDER.filter((p) => byProvider.has(p));
  const placed = new Map<string, PlacedNode>();
  const lanes: Lane[] = [];

  let laneY = CANVAS_PAD;
  let maxCol = 0;

  for (const provider of providers) {
    const members = byProvider.get(provider)!;
    // Stack per column.
    const columns = new Map<number, Resource[]>();
    for (const r of members) {
      const key = formatResourceRef(r.ref);
      const col = depth.get(key) ?? 0;
      maxCol = Math.max(maxCol, col);
      const list = columns.get(col) ?? [];
      list.push(r);
      columns.set(col, list);
    }
    const maxStack = Math.max(1, ...[...columns.values()].map((c) => c.length));
    const laneBodyH = maxStack * NODE_H + (maxStack - 1) * ROW_GAP;
    const laneHeight = LANE_HEADER + LANE_PAD * 2 + laneBodyH;
    const bodyTop = laneY + LANE_HEADER + LANE_PAD;

    for (const [col, list] of columns) {
      list.forEach((r, idx) => {
        const x = CANVAS_PAD + col * (NODE_W + COL_GAP);
        const y = bodyTop + idx * (NODE_H + ROW_GAP);
        const key = formatResourceRef(r.ref);
        placed.set(key, { ...r, key, provider, x, y, col });
      });
    }

    lanes.push({ provider, y: laneY, height: laneHeight });
    laneY += laneHeight + 24;
  }

  const nodes = [...placed.values()];
  const width = CANVAS_PAD * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP;
  const height = laneY + CANVAS_PAD - 24;

  const edges: PlacedEdge[] = [];
  for (const rel of system.relations) {
    const a = placed.get(formatResourceRef(rel.from));
    const b = placed.get(formatResourceRef(rel.to));
    if (!a || !b) continue;
    edges.push({
      fromKey: a.key,
      toKey: b.key,
      // from's left edge ← to's right edge (dependency points leftward to what it needs)
      x1: a.x,
      y1: a.y + NODE_H / 2,
      x2: b.x + NODE_W,
      y2: b.y + NODE_H / 2,
    });
  }

  return { nodes, lanes, edges, width: Math.max(width, 480), height: Math.max(height, 320) };
}
