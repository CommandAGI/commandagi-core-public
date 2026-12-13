// @ts-nocheck — the grid engine does not yet pass noUncheckedIndexedAccess.
// Ratsnest engine — computes "airwires": the unrouted connections of each net.
//
// THE ONE CONNECTIVITY INPUT is `copperTopology(doc)`: the board's declared bindings, its copper joined where it is
// drawn, and what its pours' fills cover (`./copper-topology.ts`).
//
// For each net (net code > 0) we gather the topology's points plus its declared JOINS, union-find
// the joins into electrically-joined islands, and — when a net has more than one island — emit a
// minimum spanning tree over the islands' representative points. Those MST edges are the airwires
// still to route. The one distance in this file is that drawing length; no electrical question reads
// it.
import { Pt, dist } from "../core/geometry";
import type { BoardView, BoardContact } from "../model/board-view";
import { copperTopology } from "./copper-topology";

export interface Airwire {
  a: Pt;
  b: Pt;
  net: number;
  netName: string;
  /** Copper faces available at these exact presentation endpoints. */
  aContact?: BoardContact;
  bContact?: BoardContact;
  aLayers: string[];
  bLayers: string[];
}

// Simple union-find over integer indices.
class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r];
    // path compression
    while (this.parent[i] !== r) {
      const next = this.parent[i];
      this.parent[i] = r;
      i = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  }
}

interface LayerPoint extends Pt {
  contact?: BoardContact;
  layers: string[];
}
interface NetPoints {
  pts: LayerPoint[];
  segs: { a: number; b: number }[];
}

export function computeRatsnest(doc: BoardView, routingLayer?: string): Airwire[] {
  const netNames = doc.nets();
  const byNet = new Map<number, NetPoints>();
  const ensure = (net: number): NetPoints => {
    let e = byNet.get(net);
    if (!e) {
      e = { pts: [], segs: [] };
      byNet.set(net, e);
    }
    return e;
  };

  const topology = copperTopology(doc);
  const indices = new Map<number, number>();
  topology.points.forEach((point, i) => {
    if (point.net <= 0) return;
    const e = ensure(point.net);
    indices.set(i, e.pts.length);
    e.pts.push({ ...point.at, layers: point.layers, contact: point.contact });
  });
  for (const [a, b] of topology.joins) {
    const net = topology.points[a].net;
    if (net <= 0 || topology.points[b].net !== net) continue;
    ensure(net).segs.push({ a: indices.get(a), b: indices.get(b) });
  }

  const airwires: Airwire[] = [];

  for (const [net, e] of byNet) {
    if (e.pts.length <= 1) continue;
    const n = e.pts.length;
    const uf = new UnionFind(n);

    // Every join the topology declared (a declared binding, or an admitted coincidence) merges its
    // two points' clusters.
    for (const s of e.segs) {
      uf.union(s.a, s.b);
    }

    // Preserve all exact contact choices; distance selects a route to AUTHOR, never identity.
    const members = new Map<number, LayerPoint[]>();
    for (let i = 0; i < n; i++) {
      const r = uf.find(i);
      const list = members.get(r) ?? [];
      list.push(e.pts[i]);
      members.set(r, list);
    }
    const groups = [...members.values()];
    const pair = (u: number, v: number): [LayerPoint, LayerPoint, number] => {
      let selected: [LayerPoint, LayerPoint, number] | undefined;
      for (const a of groups[u])
        for (const b of groups[v]) {
          const penalty =
            routingLayer && (!a.layers.includes(routingLayer) || !b.layers.includes(routingLayer))
              ? 1e20
              : 0;
          const d = dist(a, b) + penalty;
          if (!selected || d < selected[2]) selected = [a, b, d];
        }
      return selected!;
    };
    // Collapse to clusters; pick one representative point per cluster.
    const reps = new Map<number, LayerPoint>();
    for (let i = 0; i < n; i++) {
      const r = uf.find(i);
      const prior = reps.get(r);
      if (
        !prior ||
        (routingLayer &&
          !prior.layers.includes(routingLayer) &&
          e.pts[i].layers.includes(routingLayer))
      )
        reps.set(r, e.pts[i]);
    }
    const clusterPts = [...reps.values()];
    if (clusterPts.length <= 1) continue; // fully routed (or single node)

    // Prim's MST over cluster representatives — emit edges as airwires.
    const m = clusterPts.length;
    const inTree = new Array<boolean>(m).fill(false);
    const best = new Array<number>(m).fill(Infinity);
    const from = new Array<number>(m).fill(-1);
    best[0] = 0;
    const netName = netNames.get(net) || "";
    for (let it = 0; it < m; it++) {
      let u = -1;
      let bd = Infinity;
      for (let i = 0; i < m; i++) {
        if (!inTree[i] && best[i] < bd) {
          bd = best[i];
          u = i;
        }
      }
      if (u === -1) break;
      inTree[u] = true;
      if (from[u] !== -1) {
        const [a, b] = pair(from[u], u);
        airwires.push({
          a: { x: a.x, y: a.y },
          b: { x: b.x, y: b.y },
          net,
          netName,
          ...(a.contact ? { aContact: a.contact } : {}),
          ...(b.contact ? { bContact: b.contact } : {}),
          aLayers: [...a.layers],
          bLayers: [...b.layers],
        });
      }
      for (let v = 0; v < m; v++) {
        if (!inTree[v]) {
          const d = pair(u, v)[2];
          if (d < best[v]) {
            best[v] = d;
            from[v] = u;
          }
        }
      }
    }
  }

  return airwires;
}

export function ratsnestStats(doc: BoardView): {
  totalAirwires: number;
  unroutedNets: number;
} {
  const wires = computeRatsnest(doc);
  const nets = new Set<number>();
  for (const w of wires) nets.add(w.net);
  return { totalAirwires: wires.length, unroutedNets: nets.size };
}
