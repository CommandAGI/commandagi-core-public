/**
 * WHAT THE COPPER JOINS, POURS INCLUDED: the board's routing topology (`BoardView.routingTopology`: declared bindings
 * and copper joined where it is drawn) with each pour's fill. A pour is filled as KiCad fills a zone (`fillZone`:
 * clearance from other nets, thermal reliefs, islands that join nothing removed); each island joins the pads, vias and
 * track points of its net that it covers, on its layer. A pour's terminal says what it reaches: one whose point does
 * not land on it and whose fill does not cover it is `unreached`, which the DRC names.
 *
 * The ratsnest, the DRC and the router read connectivity here, so a ground plane connects what it covers in all three.
 * The DRC also reads the fill's own copper (`fills`) as it reads a track's: a fill the board's clearance rule would not
 * allow is a violation, as KiCad's DRC reports one. The fill is made once per document (a board's edit makes a new graph).
 */
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import type { OpGraph } from "@commandagi/document/graph";
import { distPointSeg, pointInPoly, type Pt } from "../core/geometry";
import { fillPieceAt, fillPieces, fillZone, padJoin, piecesUnderPad } from "./zone-fill";
import type { BoardContact, BoardView, RoutingTopology } from "../model/board-view";
import type { PadView, ZoneView } from "../model/types";
import { readConductors, readParts, type EdaConductorTerminal } from "../../model/circuit";
import { routeContactTerminals } from "../../model/conductor-bindings";

export interface CopperTopology extends RoutingTopology {
  /** Each pour terminal its fill does not reach and its point does not land on. */
  unreached: { pour: string; terminal: EdaConductorTerminal }[];
  /**
   * The copper each pour's fill lays, by layer: every ring of it, an island and the holes in it alike (a hole's ring
   * is the fill's edge around another net's copper). The DRC measures this copper as it measures a track or a pad.
   */
  fills: { pour: string; net: number; layer: string; rings: Pt[][] }[];
}

const EPS = 0.01;
const memo = new WeakMap<object, { graph: OpGraph; topology: CopperTopology }>();

export function copperTopology(doc: BoardView): CopperTopology {
  const graph = (doc as { graph?: OpGraph }).graph;
  const kept = memo.get(doc);
  if (graph && kept?.graph === graph) return kept.topology;
  const base = doc.routingTopology();
  const joins = [...base.joins];
  let pads: Map<string, PadView> | undefined;
  const padOf = () => (pads ??= new Map(doc.footprints().flatMap((fp) => fp.pads.map((pad) => [pad.id, pad] as const))));
  const covers = new Map<string, { layer: string; islands: Pt[][] }[]>();
  const fills: CopperTopology["fills"] = [];
  const before: { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[] = [];
  for (const zone of [...doc.zones()].filter((z) => z.net > 0 && z.mount === "plane").sort((a, b) => b.priority - a.priority)) {
    const filled = fillZone(doc, zone, {}, before);
    before.push({ zone, filled });
    // The fill's copper as the DRC reads it: every ring, an island or a hole in one.
    for (const layer of zone.layers) {
      const rings = filled.filter((f) => f.layer === layer).map((f) => f.pts);
      if (rings.length) fills.push({ pour: zone.id, net: zone.net, layer, rings });
    }
    const layers = zone.layers.map((layer) => ({ layer, islands: filled.filter((f) => f.layer === layer && ringSignedArea(f.pts) > 0).map((f) => f.pts) }));
    covers.set(zone.id, layers);
    // Copper is joined to the pieces of the fill it lands on, as KiCad's connectivity reads a fill: a pad the zone
    // joins by its copper overlapping a piece (a pad in the fill's clearance hole is on none), a via or a track's
    // point by the piece under it.
    for (const layer of zone.layers) {
      const rings = filled.filter((f) => f.layer === layer).map((f) => f.pts);
      if (!rings.length) continue;
      const pieces = fillPieces(rings);
      const first = new Map<number, number>();
      base.points.forEach((p, i) => {
        if (p.net !== zone.net || !p.layers.includes(layer)) return;
        const pad = p.contact?.kind === "pad" ? padOf().get(p.contact.id) : undefined;
        if (pad && padJoin(pad, zone) === "none") return;
        const under = pad ? piecesUnderPad(pieces, pad) : [fillPieceAt(rings, p.at)].filter((k) => k >= 0);
        for (const piece of under) {
          if (first.has(piece)) joins.push([first.get(piece)!, i]);
          else first.set(piece, i);
        }
      });
    }
  }
  const unreached: CopperTopology["unreached"] = [];
  if (graph) {
    const zones = new Map(doc.zones().map((z) => [z.id, z]));
    const pointOf = (contact: BoardContact, layer: string) =>
      base.points.find((p) => p.contact?.kind === contact.kind && p.contact.id === contact.id && (contact.kind !== "run" || (p.contact.kind === "run" && p.contact.point === contact.point)) && p.layers.includes(layer));
    for (const conductor of readConductors(graph)) {
      const p = conductor.params;
      if (p.kind !== "pour") continue;
      const zone = zones.get(conductor.node.id);
      for (const t of p.terminals ?? []) {
        const contact: BoardContact =
          "run" in t ? { kind: "run", id: t.run, point: t.runPoint } : "via" in t ? { kind: "via", id: t.via } : { kind: "pad", id: `${readParts(graph).find((part) => part.params.ref === t.ref)?.node.id}/${t.pin}` };
        const reached = p.layers.some((layer) => {
          const at = pointOf(contact, layer)?.at;
          if (at && (covers.get(conductor.node.id) ?? []).some((f) => f.layer === layer && f.islands.some((island) => inIsland(at, island)))) return true;
          try {
            routeContactTerminals(graph, doc, p.points, layer, zone?.net ?? 0, [{ point: t.point, contact }]);
            return true;
          } catch {
            return false;
          }
        });
        if (!reached) unreached.push({ pour: conductor.node.id, terminal: t });
      }
    }
  }
  const topology = { points: base.points, joins, unreached, fills };
  if (graph) memo.set(doc, { graph, topology });
  return topology;
}

function inIsland(p: Pt, island: Pt[]): boolean {
  if (pointInPoly(p, island)) return true;
  for (let i = 0; i < island.length; i++) if (distPointSeg(p, island[i]!, island[(i + 1) % island.length]!) <= EPS) return true;
  return false;
}
