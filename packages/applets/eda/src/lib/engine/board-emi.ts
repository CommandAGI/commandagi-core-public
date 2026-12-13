/**
 * A BOARD'S EMI STUDY — the near-field scan and the cross-section solve, on a board's own copper.
 *
 * The two solvers (`./near-field.ts`, `./cross-section.ts`) take plain geometry. This reads it off a board: the
 * current loop a caller names (copper legs between pads, found by `copperPath`, and part bodies between pads), the
 * layer heights and slabs from a stack, and the conductors a cut crosses.
 *
 * Every number that does not come from the board is an ASSUMPTION and is returned as one: the stack when the board
 * names none, the loop's current, the frequency the quasi-static claim is made at.
 *
 * PURE: reads a board view. No DOM, no IO.
 */

import type { BoardView } from "../model/board-view";
import { copperPath, piecesAlong, scanNearField, fieldAlong, type CopperTrack, type CopperVia, type CurrentPiece, type NearFieldScan, type Vec3 } from "./near-field";
import { solveCrossSection, type CrossSectionResult, type SectionConductor, type SectionSlab } from "./cross-section";
import { C0, ELECTRICALLY_SHORT } from "./parasitics";
import { requirePrecondition, type Precondition } from "@commandagi/3d-core/precondition";

/** What has to hold before either solve answers: the copper is short against the wavelength (quasi-static). */
export const EMI_PRECONDITION: Precondition = [ELECTRICALLY_SHORT];
export const EMI_METHOD = "board EMI study: magnetostatic near field and 2-D electrostatic cross-section";

/** One ply of a stack, top to bottom, as a board's `<stack>` lists it. */
export interface StackPly {
  name: string;
  role: "conductor" | "dielectric" | string;
  thickness: number;
  dk?: number;
}

export interface StackHeights {
  /** Each copper layer's [bottom, top] height above the board's bottom face, mm. */
  copper: Record<string, [number, number]>;
  /** Each copper layer's mid height (the plane a current piece runs in), mm. */
  mid: Record<string, number>;
  slabs: SectionSlab[];
  thickness: number;
}

/** Heights from a top-to-bottom ply list (the board's bottom face is z = 0). */
export function stackHeights(plies: readonly StackPly[]): StackHeights {
  const used = plies.filter((p) => p.role === "conductor" || p.role === "dielectric");
  const thickness = used.reduce((s, p) => s + p.thickness, 0);
  let top = thickness;
  const copper: Record<string, [number, number]> = {}, mid: Record<string, number> = {}, slabs: SectionSlab[] = [];
  for (const p of used) {
    const bottom = top - p.thickness;
    if (p.role === "conductor") {
      copper[p.name] = [bottom, top];
      mid[p.name] = (bottom + top) / 2;
    } else {
      if (!(p.dk && p.dk >= 1)) throw new Error(`stack: dielectric ${p.name} states no dk`);
      slabs.push({ y0: bottom, y1: top, epsR: p.dk, name: p.name });
    }
    top = bottom;
  }
  // The copper between dielectrics is laminate too (its gaps are filled with resin): a slab under each inner layer.
  for (const [name, [b, t]] of Object.entries(copper)) {
    const above = slabs.find((s) => Math.abs(s.y0 - t) < 1e-9), below = slabs.find((s) => Math.abs(s.y1 - b) < 1e-9);
    if (above && below) slabs.push({ y0: b, y1: t, epsR: below.epsR, name: `${name} resin` });
  }
  return { copper, mid, slabs, thickness };
}

/** A pad by part reference and pad number. */
export interface PadRef {
  ref: string;
  pin: string;
}

/** A leg of the loop: the copper of one net between two pads, or a part's body between two of its pads. */
export type LoopLeg =
  | { kind: "copper"; net: string; from: PadRef; to: PadRef }
  | { kind: "body"; from: PadRef; to: PadRef; heightMm: number; label: string };

export interface EmiStudyOptions {
  stack: StackHeights;
  /** The loop, in order; each leg starts where the last ended. */
  loop: readonly LoopLeg[];
  /** The loop's current (A); an assumption the caller states. */
  amps: number;
  /**
   * The frequency the answer is claimed at (Hz). Both solves are quasi-static, so a board longer than a tenth of a
   * wavelength in the laminate at this frequency is REFUSED (`electrically-short`), never answered.
   */
  frequencyHz: number;
  scan: { heightMm: number; stepMm: number; marginMm?: number };
  /** The cut: perpendicular to the aggressor's segment nearest `near`, `halfWidthMm` each side. */
  cut?: { net: string; near: { x: number; y: number }; halfWidthMm: number; airMm?: number; fineMm?: number; coarseMm?: number };
  /** Nets whose copper the report gives the field at (the victims). */
  victims?: readonly string[];
}

export interface EmiStudy {
  pieces: CurrentPiece[];
  scan: NearFieldScan;
  /** |H| along each victim net's copper (A/m), strongest first. */
  victims: { net: string; meanAperM: number; maxAperM: number }[];
  cut: null | {
    /** The cut's line in the board plane: origin, its across direction, and the aggressor segment it is normal to. */
    origin: { x: number; y: number };
    across: { x: number; y: number };
    aggressor: { a: { x: number; y: number }; b: { x: number; y: number }; layer: string };
    /** The conductors it crossed: id `<net>@<layer>#k`, `net`, `layer`, across-offset (mm). */
    conductors: { id: string; net: string; layer: string; offsetMm: number; widthMm: number }[];
    section: CrossSectionResult;
    /** The victim most coupled to the aggressor, by mutual capacitance per metre. */
    strongest: null | { id: string; net: string; mutualPfPerM: number; selfPfPerM: number };
  };
}

const padOf = (board: BoardView, r: PadRef) => {
  const fp = board.footprints().find((f) => f.ref === r.ref);
  const pad = fp?.pads.find((p) => p.number === r.pin);
  if (!pad) throw new Error(`emi: no pad ${r.ref}.${r.pin}`);
  return pad;
};

/** A routed conductor: a centreline with a width, on one layer of one net. */
export interface EmiConductor {
  points: { x: number; y: number }[];
  widthMm: number;
  layer: string;
  net: string;
}

/** A conductor's straight pieces, in order. */
const pieces2d = (c: EmiConductor) => c.points.slice(1).map((b, i) => ({ a: c.points[i]!, b }));

/** The conductors as the path finder reads them: straight pieces of one net on one layer. */
const pathTracks = (conductors: readonly EmiConductor[]): CopperTrack[] =>
  conductors.flatMap((c) => pieces2d(c).map((p) => ({ ...p, layer: c.layer, net: c.net })));

/** The board's copper as the solvers read it. */
export function boardCopper(board: BoardView): { tracks: EmiConductor[]; vias: CopperVia[] } {
  const nets = board.nets(), copperLayers = board.copperLayers();
  const tracks: EmiConductor[] = board.tracks().map((t) => ({ points: t.points.map((p) => ({ x: p.x, y: p.y })), widthMm: t.widthMm, layer: t.layer, net: nets.get(t.net) ?? "" }));
  const vias: CopperVia[] = board.vias().map((v) => ({ at: { x: v.at.x, y: v.at.y }, net: nets.get(v.net) ?? "", layers: v.layers.length >= 2 && v.layers.includes("F.Cu") && v.layers.includes("B.Cu") ? copperLayers : v.layers }));
  // A plated through-hole pad is a barrel: it carries current between every copper layer, as a via does.
  for (const fp of board.footprints()) for (const p of fp.pads) if (p.netName && p.layers.includes("*.Cu")) vias.push({ at: { x: p.at.x, y: p.at.y }, net: p.netName, layers: copperLayers });
  return { tracks, vias };
}

const inside = (pt: { x: number; y: number }, ring: readonly { x: number; y: number }[]) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};

/**
 * A pour carries current between the vias (and through-hole pads) of its net that sit inside it. The path finder reads
 * the plane as straight chords between those joints on the pour's layer: the shortest path through the copper of an
 * unbroken plane, which is a first-order stand-in for the spread return current.
 */
function planeChords(board: BoardView, vias: readonly CopperVia[]): CopperTrack[] {
  const out: CopperTrack[] = [];
  for (const zone of board.zones()) {
    const ring = zone.outline.map((q) => ({ x: q.x, y: q.y }));
    const joints = vias.filter((v) => v.net === zone.netName && inside(v.at, ring));
    for (const layer of zone.layers) {
      const on = joints.filter((v) => v.layers.includes(layer));
      for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) out.push({ a: on[i]!.at, b: on[j]!.at, layer, net: zone.netName });
    }
  }
  return out;
}

export function boardEmiStudy(board: BoardView, o: EmiStudyOptions): EmiStudy {
  const { tracks: conductors, vias } = boardCopper(board);
  const tracks = pathTracks(conductors);
  const joined = [...tracks, ...planeChords(board, vias)];
  {
    const xs = tracks.flatMap((t) => [t.a.x, t.b.x]), ys = tracks.flatMap((t) => [t.a.y, t.b.y]);
    const extentM = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1e-3;
    const epsMax = Math.max(1, ...o.stack.slabs.map((s) => s.epsR));
    requirePrecondition(EMI_METHOD, EMI_PRECONDITION, { electricalLength: (extentM * o.frequencyHz * Math.sqrt(epsMax)) / C0 });
  }
  const z = o.stack.mid;
  const pieces: CurrentPiece[] = [];
  for (const leg of o.loop) {
    const pa = padOf(board, leg.from), pb = padOf(board, leg.to);
    if (leg.kind === "body") {
      const za = z[pa.layers.find((l) => z[l] !== undefined) ?? "F.Cu"]!, zb = z[pb.layers.find((l) => z[l] !== undefined) ?? "F.Cu"]!;
      const up = Math.sign(o.stack.thickness / 2 - za) * -1 || 1;
      const h = leg.heightMm * up;
      pieces.push(...piecesAlong([[pa.at.x, pa.at.y, za], [pa.at.x, pa.at.y, za + h], [pb.at.x, pb.at.y, zb + h], [pb.at.x, pb.at.y, zb]], o.amps, leg.label));
      continue;
    }
    const reach = (p: typeof pa) => Math.max(p.size.w, p.size.h) / 2 + 1e-3;
    const path = copperPath(joined, vias, leg.net, { at: pa.at, layers: pa.layers.filter((l) => z[l] !== undefined), reachMm: reach(pa) }, { at: pb.at, layers: pb.layers.filter((l) => z[l] !== undefined), reachMm: reach(pb) }, z);
    if (!path) throw new Error(`emi: the copper of ${leg.net} does not join ${leg.from.ref}.${leg.from.pin} to ${leg.to.ref}.${leg.to.pin}`);
    pieces.push(...piecesAlong(path, o.amps, leg.net));
  }
  // Close the loop exactly: the last piece ends where the first began (a part body joins pads, so it already does).
  const margin = o.scan.marginMm ?? 2;
  const xsAll = tracks.flatMap((t) => [t.a.x, t.b.x]), ysAll = tracks.flatMap((t) => [t.a.y, t.b.y]);
  const x0 = Math.min(...xsAll) - margin, x1 = Math.max(...xsAll) + margin, y0 = Math.min(...ysAll) - margin, y1 = Math.max(...ysAll) + margin;
  const nx = Math.round((x1 - x0) / o.scan.stepMm) + 1, ny = Math.round((y1 - y0) / o.scan.stepMm) + 1;
  const scan = scanNearField(pieces, { x0, y0, x1: x0 + (nx - 1) * o.scan.stepMm, y1: y0 + (ny - 1) * o.scan.stepMm, z: o.stack.thickness + o.scan.heightMm, nx, ny });
  const victims = (o.victims ?? []).map((net) => {
    let sum = 0, len = 0, max = 0;
    for (const t of tracks) {
      if (t.net !== net) continue;
      const l = Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y);
      if (!(l > 0)) continue;
      const f = fieldAlong(pieces, [t.a.x, t.a.y, z[t.layer]!], [t.b.x, t.b.y, z[t.layer]!], Math.max(2, Math.ceil(l / 0.25)));
      sum += f.mean * l;
      len += l;
      max = Math.max(max, f.max);
    }
    return { net, meanAperM: len > 0 ? sum / len : 0, maxAperM: max };
  }).sort((a, b) => b.maxAperM - a.maxAperM || a.net.localeCompare(b.net));
  return { pieces, scan, victims, cut: o.cut ? cutStudy(conductors, o.stack, o.cut, o.victims ?? []) : null };
}

function cutStudy(
  routed: readonly EmiConductor[],
  stack: StackHeights,
  cut: NonNullable<EmiStudyOptions["cut"]>,
  victims: readonly string[],
): NonNullable<EmiStudy["cut"]> {
  // The aggressor's segment nearest the point named.
  const segDist = (t: CopperTrack, p: { x: number; y: number }) => {
    const dx = t.b.x - t.a.x, dy = t.b.y - t.a.y, l2 = dx * dx + dy * dy;
    const s = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - t.a.x) * dx + (p.y - t.a.y) * dy) / l2)) : 0;
    return Math.hypot(t.a.x + s * dx - p.x, t.a.y + s * dy - p.y);
  };
  const tracks = routed.flatMap((c) => pieces2d(c).map((p) => ({ ...p, layer: c.layer, net: c.net, widthMm: c.widthMm })));
  const own = tracks.filter((t) => t.net === cut.net && Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y) > 0);
  if (!own.length) throw new Error(`emi cut: no copper of ${cut.net}`);
  const agg = [...own].sort((a, b) => segDist(a, cut.near) - segDist(b, cut.near))[0]!;
  const len = Math.hypot(agg.b.x - agg.a.x, agg.b.y - agg.a.y);
  const along = { x: (agg.b.x - agg.a.x) / len, y: (agg.b.y - agg.a.y) / len };
  const across = { x: -along.y, y: along.x };
  const origin = { x: (agg.a.x + agg.b.x) / 2, y: (agg.a.y + agg.b.y) / 2 };
  // Every track the cut line crosses within the half width, at the offset it crosses at.
  const found: { net: string; layer: string; offsetMm: number; widthMm: number }[] = [];
  for (const t of tracks) {
    if (stack.copper[t.layer] === undefined) continue;
    const da = (t.a.x - origin.x) * along.x + (t.a.y - origin.y) * along.y, db = (t.b.x - origin.x) * along.x + (t.b.y - origin.y) * along.y;
    if (da === db || Math.sign(da) === Math.sign(db) && da !== 0 && db !== 0) continue;
    const s = da / (da - db);
    const px = t.a.x + s * (t.b.x - t.a.x), py = t.a.y + s * (t.b.y - t.a.y);
    const off = (px - origin.x) * across.x + (py - origin.y) * across.y;
    if (Math.abs(off) > cut.halfWidthMm) continue;
    // A track crossing the cut at an angle is wider in the cut by 1/|cos|.
    const tl = Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y), cos = Math.abs(((t.b.x - t.a.x) * along.x + (t.b.y - t.a.y) * along.y) / tl);
    found.push({ net: t.net, layer: t.layer, offsetMm: off, widthMm: t.widthMm / Math.max(cos, 0.2) });
  }
  // One conductor per (net, layer, place): pieces of one run meet at a vertex the cut may cross twice.
  found.sort((a, b) => a.layer.localeCompare(b.layer) || a.offsetMm - b.offsetMm || a.net.localeCompare(b.net));
  const merged: typeof found = [];
  for (const f of found) {
    const last = merged.at(-1);
    if (last && last.layer === f.layer && last.net === f.net && Math.abs(last.offsetMm - f.offsetMm) < 1e-3) continue;
    merged.push(f);
  }
  const named = merged.map((f, k) => ({ ...f, id: `${f.net}@${f.layer}#${k}` }));
  const aggId = named.find((c) => c.net === cut.net && c.layer === agg.layer && Math.abs(c.offsetMm) < 1e-6)?.id;
  if (!aggId) throw new Error("emi cut: the aggressor is not in its own cut");
  const conductors: SectionConductor[] = named.map((c) => {
    const [b, t] = stack.copper[c.layer]!;
    return { id: c.id, rect: [c.offsetMm - c.widthMm / 2, b, c.offsetMm + c.widthMm / 2, t] as const, volts: c.id === aggId ? 1 : 0 };
  });
  const air = cut.airMm ?? 1.5;
  const box = [-cut.halfWidthMm - air, -air, cut.halfWidthMm + air, stack.thickness + air] as const;
  const slabs = stack.slabs.map((s) => ({ ...s }));
  const victimIds = named.filter((c) => victims.includes(c.net)).map((c) => c.id);
  const section = solveCrossSection({ box, slabs, conductors, fineMm: cut.fineMm ?? 0.004, coarseMm: cut.coarseMm ?? 0.12 }, { matrixFor: [aggId, ...victimIds] });
  let strongest: NonNullable<EmiStudy["cut"]>["strongest"] = null;
  section.ids.forEach((id, k) => {
    if (k === 0) return;
    const mutual = -section.capacitancePerM[0]![k]! * 1e12;
    if (!strongest || mutual > strongest.mutualPfPerM) strongest = { id, net: named.find((c) => c.id === id)!.net, mutualPfPerM: mutual, selfPfPerM: section.capacitancePerM[k]![k]! * 1e12 };
  });
  return { origin, across, aggressor: { a: agg.a, b: agg.b, layer: agg.layer }, conductors: named, section, strongest };
}

export type { Vec3 };
