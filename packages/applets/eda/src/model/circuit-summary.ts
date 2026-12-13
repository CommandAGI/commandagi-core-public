/**
 * WHAT ONE VERSION OF A CIRCUIT IS, FOR A SEMANTIC DIFF (docs/eda-authoring.md § what changed between two versions).
 *
 * Plain data, read straight off the circuit's graph by the readers every other consumer uses (`readParts`,
 * `documentNetlist`, `readConductors`, `conductorNets`): each part with its fields and, on a board, where it is; each
 * net with its pins (`R1.1`); and the board's copper per net (runs and arcs with their length, vias, pours). Two
 * summaries are compared by `@commandagi/world/design-diff.js`. Pure: no files, no kernel.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { boardParams, conductorNets, documentNetlist, readConductors, readParts } from "./circuit";
import { fieldsOf } from "../lib/model/kicad-forms";

export interface PartSummary {
  ref: string;
  value?: string;
  footprint?: string;
  symbol?: string;
  /** Its fields (part number, maker, MPN, rating …), by name. */
  fields: Record<string, string>;
  pins: number;
  /** Where it is on the board, when the circuit has one. @unit mm, degrees */
  at?: { x: number; y: number; rot: number; side: "top" | "bottom" };
}

export interface CopperSummary {
  runs: number;
  arcs: number;
  vias: number;
  pours: number;
  /** The centreline length of the runs and arcs. @unit mm */
  lengthMm: number;
  layers: string[];
}

export interface CircuitSummary {
  kind: "circuit";
  name?: string;
  board: boolean;
  parts: PartSummary[];
  /** Each net by its name: its pins as `<ref>.<pin number>`, sorted. */
  nets: Record<string, string[]>;
  /** The board's copper per net; copper on no net is under "". */
  copper: Record<string, CopperSummary>;
}

type P = { x: number; y: number };
const dist = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
const round = (n: number, digits = 4) => Number(n.toFixed(digits));

/** The length of a circular arc through three points (start, a point on it, end); a straight line when they are collinear. */
function arcLength([a, m, b]: readonly [P, P, P]): number {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-12) return dist(a, b);
  const sq = (p: P) => p.x * p.x + p.y * p.y;
  const c = { x: (sq(a) * (m.y - b.y) + sq(m) * (b.y - a.y) + sq(b) * (a.y - m.y)) / d, y: (sq(a) * (b.x - m.x) + sq(m) * (a.x - b.x) + sq(b) * (m.x - a.x)) / d };
  const r = dist(c, a);
  const ang = (p: P) => Math.atan2(p.y - c.y, p.x - c.x);
  // The sweep from a to b that passes through m.
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ab = norm(ang(b) - ang(a)), am = norm(ang(m) - ang(a));
  return r * (am <= ab ? ab : 2 * Math.PI - ab);
}

/** The summary of the circuit `graph` declares. */
export function circuitSummary(graph: OpGraph): CircuitSummary {
  const parts: PartSummary[] = readParts(graph).map(({ params: p }) => ({
    ref: p.ref,
    ...(p.value ? { value: p.value } : {}),
    ...(p.footprint ? { footprint: p.footprint } : {}),
    ...(p.symbol ? { symbol: p.symbol } : {}),
    fields: Object.fromEntries(fieldsOf(p.foreign ?? [])),
    pins: p.pins.length,
    ...(p.placement ? { at: { x: round(p.placement.x), y: round(p.placement.y), rot: round(p.placement.rot, 3), side: p.placement.side } } : {}),
  }));
  const nets: Record<string, string[]> = {};
  for (const n of documentNetlist(graph).nets) nets[n.name] = n.nodes.map((x) => `${x.ref}.${x.pin}`).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const copper: Record<string, CopperSummary> = {};
  const board = !!boardParams(graph);
  if (board) {
    const netOf = conductorNets(graph);
    for (const { node, params: c } of readConductors(graph)) {
      const s = (copper[netOf.get(node.id) ?? ""] ??= { runs: 0, arcs: 0, vias: 0, pours: 0, lengthMm: 0, layers: [] });
      const layers = c.kind === "via" || c.kind === "pour" ? c.layers : [c.layer];
      for (const l of layers) if (!s.layers.includes(l)) s.layers.push(l);
      if (c.kind === "run") {
        s.runs++;
        for (let i = 1; i < c.points.length; i++) s.lengthMm += dist(c.points[i - 1]!, c.points[i]!);
      } else if (c.kind === "arc") {
        s.arcs++;
        s.lengthMm += arcLength(c.points);
      } else if (c.kind === "via") s.vias++;
      else s.pours++;
    }
    for (const s of Object.values(copper)) {
      s.lengthMm = round(s.lengthMm);
      s.layers.sort();
    }
  }
  const name = (graph.meta as { name?: unknown } | undefined)?.name;
  return { kind: "circuit", ...(typeof name === "string" ? { name } : {}), board, parts, nets, copper };
}
