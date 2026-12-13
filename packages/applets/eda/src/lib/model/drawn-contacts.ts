/**
 * WHAT COPPER JOINS WHERE IT IS DRAWN, by KiCad's rule: a track's point (an end or a corner) that lies in a pad, on a
 * via or on another track of its net, on a copper layer both reach, joins them; a via whose barrel is in a pad of
 * its net joins it; and two pads of one net whose copper lies on each other's centre join (a pour's fill: `lib/engine/copper-topology.ts`). A board that another
 * tool routed states no binding (`from`, `to`, `terminals`), so this is what its copper connects (docs/formats.md § a
 * board in code). A declared binding is an assertion beside it: it still joins what it names.
 *
 * Copper of two nets that touches joins nothing here: it is a short, and the clearance check reports it.
 *
 * PURE: shapes in, pairs of topology points out.
 */
import { distPointSeg, type Pt } from "../core/geometry";
import type { PadView } from "./types";

/** A pad face in the topology: its point, the layers it reaches, its shape. */
export interface PadFace {
  index: number;
  layers: readonly string[];
  net: number;
  pad: PadView;
}
/** A via in the topology. */
export interface ViaFace {
  index: number;
  layers: readonly string[];
  net: number;
  at: Pt;
  radius: number;
}
/** A run in the topology: its points' indices (in order), its layer, its half width, the segments it covers. */
export interface RunFace {
  indices: readonly number[];
  /** The points a track's anchors are: every point of a run, the two ends of an arc. */
  anchors: readonly number[];
  layer: string;
  net: number;
  halfWidth: number;
  /** The copper's centre line: a run's points, an arc as a chain of short chords. */
  line: readonly Pt[];
}
/** KiCad's coincidence tolerance (`model/conductor-bindings.ts` CONTACT_TOLERANCE_MM). */
const EPS = 0.01;

/** Whether `p` lies in the copper of `pad` (its shape, turned by its angle), within KiCad's tolerance. */
export function inPad(pad: PadView, p: Pt): boolean {
  const t = (pad.rot * Math.PI) / 180;
  const dx = p.x - pad.at.x, dy = p.y - pad.at.y;
  const x = Math.abs(dx * Math.cos(t) - dy * Math.sin(t)), y = Math.abs(dx * Math.sin(t) + dy * Math.cos(t));
  const hw = pad.size.w / 2 + EPS, hh = pad.size.h / 2 + EPS;
  switch (pad.shape) {
    case "circle":
      return Math.hypot(x, y) <= Math.max(pad.size.w, pad.size.h) / 2 + EPS;
    case "oval": {
      const r = Math.min(pad.size.w, pad.size.h) / 2;
      return Math.hypot(Math.max(x - (pad.size.w / 2 - r), 0), Math.max(y - (pad.size.h / 2 - r), 0)) <= r + EPS;
    }
    case "roundrect": {
      const r = Math.min(Math.min(pad.size.w, pad.size.h) * (pad.roundrectRatio ?? 0.25), Math.min(pad.size.w, pad.size.h) / 2);
      return x <= hw && y <= hh && Math.hypot(Math.max(x - (pad.size.w / 2 - r), 0), Math.max(y - (pad.size.h / 2 - r), 0)) <= r + EPS;
    }
    default:
      return x <= hw && y <= hh;
  }
}

const shares = (a: readonly string[], b: readonly string[]) => a.some((l) => b.includes(l));

/** The joins drawn copper makes, as pairs of topology point indices (`BoardView.routingTopology`). */
export function drawnJoins(at: (index: number) => Pt, pads: readonly PadFace[], vias: readonly ViaFace[], runs: readonly RunFace[]): [number, number][] {
  const joins: [number, number][] = [];
  const byNet = <T extends { net: number }>(list: readonly T[]) => {
    const m = new Map<number, T[]>();
    for (const x of list) if (x.net > 0) (m.get(x.net) ?? m.set(x.net, []).get(x.net)!).push(x);
    return m;
  };
  const padsOf = byNet(pads), viasOf = byNet(vias), runsOf = byNet(runs);
  for (const [net, list] of runsOf) {
    for (const run of list) {
      for (const i of run.anchors) {
        const p = at(i);
        for (const pad of padsOf.get(net) ?? []) if (pad.layers.includes(run.layer) && inPad(pad.pad, p)) joins.push([i, pad.index]);
        for (const via of viasOf.get(net) ?? []) if (via.layers.includes(run.layer) && Math.hypot(p.x - via.at.x, p.y - via.at.y) <= via.radius + EPS) joins.push([i, via.index]);
        for (const other of list) {
          if (other === run || other.layer !== run.layer) continue;
          for (let k = 0; k + 1 < other.line.length; k++)
            if (distPointSeg(p, other.line[k]!, other.line[k + 1]!) <= other.halfWidth + EPS) {
              joins.push([i, other.indices[0]!]);
              break;
            }
        }
      }
    }
  }
  // Two pads of one net whose copper lies on each other's (a USB-C receptacle's A4 and B9, one land in KiCad's
  // footprint with two numbers) join on every layer both reach: KiCad's connectivity has them joined, and no track can
  // be laid between two pads in one place.
  for (const [, list] of padsOf)
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!, b = list[j]!;
        if (a.pad !== b.pad && shares(a.layers, b.layers) && (inPad(a.pad, b.pad.at) || inPad(b.pad, a.pad.at))) joins.push([a.index, b.index]);
      }
  // A via in a pad: its barrel is plated into the pad's copper on every layer both reach.
  for (const [net, list] of viasOf)
    for (const via of list)
      for (const pad of padsOf.get(net) ?? []) if (shares(via.layers, pad.layers) && inPad(pad.pad, via.at)) joins.push([via.index, pad.index]);
  return joins;
}
