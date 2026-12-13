/**
 * THE HEAT SOURCES' TEMPERATURE (docs/eda-layout.md § the checks: `temperature`). Each part of a `<thermal>` dissipates
 * its `watts`; the board is solved as a plate (`model/plate-thermal.ts`, the solver the board's thermal view uses):
 * the laminate and each copper layer conduct in the board's plane (thermal conductivity × thickness, from the
 * board's `<stack>`), both faces lose heat to still air, and a part's watts go into the laminate under its courtyard.
 * So the copper under and around a part (its pads, its tracks, a pour) spreads its heat, and a part on bare laminate
 * is hotter than the same part on a plane.
 *
 * The answer is a RISE over the air around the board (K): the plate equation is linear in T − T_ambient, and the
 * board states no ambient. It is a design figure, not a junction temperature: no package's own resistance, no
 * gradient through the thickness, no air flow, and copper narrower than the plate's cell may fall between its cells.
 * A stack that does not state a thermal conductivity is refused by name; nothing is assumed.
 *
 * PURE (the plate solve is arithmetic).
 */
import type { OpGraph } from "@commandagi/document/graph";
import { stackOf } from "../../model/circuit";
import { UNIT_MM } from "../../model/layer-stack";
import { PlateThermalSolver, type PlateBody } from "../../model/plate-thermal";
import type { BoardView } from "../model/board-view";
import type { Pt } from "../core/geometry";
import type { Finding } from "./finding";
import type { ConstraintModel } from "./constraints";
import { courtyardAt, layoutParts, outlineOf } from "./geometry";

/**
 * The rise a heat source may have over the air around the board (K): a commercial part's 85 °C less a 45 °C
 * enclosure. A board in a hotter place, or a part rated lower, needs less.
 */
export const THERMAL_RISE_LIMIT = 40;

export interface PartRise {
  ref: string;
  /** Its `<thermal>`'s watts. */
  watts: number;
  /** The hottest point of the plate under its courtyard, over the air (K). */
  rise: number;
}

/** A plate body from triangles (mm); `thickness` (mm) is the body's z extent, which the plate reads. */
class Mesh {
  readonly positions: number[] = [];
  readonly indices: number[] = [];
  constructor(private readonly thickness: number) {}
  triangle(a: Pt, b: Pt, c: Pt) {
    const n = this.positions.length / 3;
    // One vertex at the top face, so the body's z extent is its thickness.
    this.positions.push(a.x, a.y, this.thickness, b.x, b.y, 0, c.x, c.y, 0);
    this.indices.push(n, n + 1, n + 2);
  }
  quad(p: Pt[]) {
    this.triangle(p[0]!, p[1]!, p[2]!);
    this.triangle(p[0]!, p[2]!, p[3]!);
  }
  /** A simple polygon by ear clipping. */
  polygon(pts: Pt[]) {
    const idx = pts.map((_, i) => i);
    const area = pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * p.y, 0);
    const cross = (a: Pt, b: Pt, c: Pt) => ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * Math.sign(area);
    const inside = (p: Pt, a: Pt, b: Pt, c: Pt) => cross(a, b, p) > 0 && cross(b, c, p) > 0 && cross(c, a, p) > 0;
    let guard = idx.length * idx.length;
    while (idx.length > 3 && guard-- > 0) {
      for (let i = 0; i < idx.length; i++) {
        const [a, b, c] = [pts[idx[(i + idx.length - 1) % idx.length]!]!, pts[idx[i]!]!, pts[idx[(i + 1) % idx.length]!]!];
        if (cross(a, b, c) <= 0 || idx.some((k) => ![a, b, c].includes(pts[k]!) && inside(pts[k]!, a, b, c))) continue;
        this.triangle(a, b, c);
        idx.splice(i, 1);
        break;
      }
    }
    if (idx.length === 3) this.triangle(pts[idx[0]!]!, pts[idx[1]!]!, pts[idx[2]!]!);
  }
}

const rectAt = (at: Pt, w: number, h: number, rotDeg: number): Pt[] => {
  const r = (rotDeg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => ({ x: at.x + x! * c - y! * s, y: at.y + x! * s + y! * c }));
};

/** Each heat source's rise over the air, or why the board does not say it. */
export function heatRises(graph: OpGraph, board: BoardView, model: ConstraintModel): PartRise[] | string {
  const placed = new Map(layoutParts(graph).filter((p) => p.placed).map((p) => [p.ref, p]));
  const sources = model.thermals.flatMap((t) => (t.watts > 0 ? t.parts.filter((r) => placed.has(r)).map((ref) => ({ ref, watts: t.watts, name: t.name })) : []));
  if (!sources.length) return [];
  const stack = stackOf(graph);
  if (!stack) return "the board states no <stack> (each layer's thickness and thermal conductivity)";
  const unit = UNIT_MM[stack.units] ?? 1;
  const outline = outlineOf(graph);
  if (!outline) return "the board has no outline";
  let laminate = 0, conducts = 0;
  for (const l of stack.layers.filter((l) => l.role === "dielectric" || l.role === "substrate")) {
    if (!(l.thickness! > 0)) return `the stack's ${l.name} states no thickness`;
    if (!(l.material?.thermalConductivity! > 0)) return `the stack's ${l.name} states no thermal conductivity`;
    laminate += l.thickness! * unit;
    conducts += l.thickness! * unit * l.material!.thermalConductivity!;
  }
  if (!(laminate > 0)) return "the stack has no dielectric";
  const substrate = new Mesh(laminate);
  substrate.quad([{ x: outline.minX, y: outline.minY }, { x: outline.maxX, y: outline.minY }, { x: outline.maxX, y: outline.maxY }, { x: outline.minX, y: outline.maxY }]);
  const bodies: PlateBody[] = [{ id: "laminate", ...substrate, thermalConductivity: conducts / laminate }];
  const pads = board.footprints().flatMap((f) => f.pads);
  for (const l of stack.layers.filter((l) => l.role === "conductor")) {
    const k = l.material?.thermalConductivity;
    if (!(l.thickness! > 0)) return `the stack's ${l.name} states no thickness`;
    if (!(k! > 0)) return `the stack's ${l.name} states no thermal conductivity`;
    const copper = new Mesh(l.thickness! * unit);
    for (const t of board.tracks()) {
      if (t.layer !== l.name) continue;
      const [a, b] = t.points, len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len > 1e-9) copper.quad(rectAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, len + t.widthMm, t.widthMm, (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI));
    }
    for (const p of pads) if (p.layers.some((x) => x === l.name || x === "*.Cu" || x === "F&B.Cu")) copper.quad(rectAt(p.at, p.size.w, p.size.h, p.rot));
    for (const z of board.zones()) {
      if (!z.layers.includes(l.name)) continue;
      const fills = z.filledPolygons.filter((f) => f.layer === l.name);
      for (const pts of fills.length ? fills.map((f) => f.pts) : [z.outline]) if (pts.length >= 3) copper.polygon(pts);
    }
    if (copper.indices.length) bodies.push({ id: `copper:${l.name}`, ...copper, thermalConductivity: k! });
  }
  const size = Math.max(outline.maxX - outline.minX, outline.maxY - outline.minY);
  const solver = new PlateThermalSolver(bodies, { ambientK: 0, marginMm: 1, cellMm: Math.max(0.25, size / 160) });
  const regions = sources.map((s) => {
    const c = courtyardAt(placed.get(s.ref)!);
    return { ...s, at: [(c.minX + c.maxX) / 2, (c.minY + c.maxY) / 2, 0] as [number, number, number], radiusMm: Math.max(Math.hypot(c.maxX - c.minX, c.maxY - c.minY) / 2, 0.5) };
  });
  for (const s of regions)
    if (!solver.control({ kind: "device-dissipation", id: `${s.name}:${s.ref}`, bodyId: "laminate", watts: s.watts, region: { at: s.at, radiusMm: s.radiusMm } }))
      return `${s.ref}'s watts land on no cell of the board (is it on the board?)`;
  const { volume } = solver.solve();
  const [nx, ny] = volume.dims, [ox, oy] = volume.origin, [dx, dy] = volume.spacing;
  return regions.map((s) => {
    let rise = 0;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        if (Math.hypot(ox + i * dx - s.at[0], oy + j * dy - s.at[1]) <= s.radiusMm) rise = Math.max(rise, volume.data[j * nx + i]!);
    return { ref: s.ref, watts: s.watts, rise: Math.round(rise * 10) / 10 };
  });
}

/** The `temperature` check's findings: each source above `THERMAL_RISE_LIMIT`, or why the board does not say. */
export function temperatureFindings(rises: PartRise[] | string, model: ConstraintModel): Finding[] {
  if (typeof rises === "string") return model.thermals.some((t) => t.watts > 0) ? [{ message: `no temperature for the heat sources: ${rises}` }] : [];
  return rises
    .filter((r) => r.rise > THERMAL_RISE_LIMIT)
    .map((r) => ({ message: `${r.ref} (${r.watts} W) rises ${r.rise} K over the air around the board; a heat source may rise ${THERMAL_RISE_LIMIT} K`, ref: r.ref, value: r.rise }));
}
