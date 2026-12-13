/**
 * A NET CLASS'S IMPEDANCE AS A WIDTH (docs/eda-layout.md § impedance). `<netclass impedance>` and `<diffpair
 * impedance>` state a target in ohms; the width that meets it comes from the board's own cross-section (`<stack>`: each
 * dielectric's thickness and Dk, each copper's thickness) and the closed forms of the extraction stack
 * (`engine/parasitics.ts`): Hammerstad–Jensen microstrip on an outer layer, the narrow stripline between two planes on
 * an inner one. A pair is its odd mode: each line's own L and C with the coupling a neighbour at the gap adds
 * (`couplingCapacitancePerM`, `mutualInductanceOverPlane`), and twice that line's impedance.
 *
 * A stack that does not state what a form reads (a Dk, a thickness) is refused by name; nothing is assumed. These are
 * closed forms with their own windows (a width outside a form's fit is refused, not extrapolated): a design figure,
 * not a field solution and not a fab house's stack-up table.
 *
 * PURE.
 */
import type { LayerStack, StackLayer } from "../../model/layer-stack";
import { UNIT_MM } from "../../model/layer-stack";
import type { OpGraph } from "@commandagi/document/graph";
import { stackOf } from "../../model/circuit";
import type { BoardView } from "../model/board-view";
import { couplingCapacitancePerM, microstrip, mutualInductanceOverPlane, stripline } from "../engine/parasitics";
import type { Finding } from "./finding";
import type { ConstraintModel } from "./constraints";

/** The cross-section one track sees on its layer, as the closed forms read it (mm). */
export interface LineGeometry {
  layer: string;
  form: "microstrip" | "stripline";
  /** Microstrip: the dielectric between the track and its plane. Stripline: the distance between its two planes. */
  heightMm: number;
  epsR: number;
  thicknessMm: number;
}

/** The impedance a width is held to: within this fraction of the target (the fab houses' usual ±10 %). */
export const IMPEDANCE_TOLERANCE = 0.1;

/** The dielectric between a conductor layer and the next conductor toward `step` (+1 down, −1 up), or why not. */
function dielectricBeside(stack: LayerStack, at: number, step: 1 | -1): { mm: number; epsR: number } | string {
  const unit = UNIT_MM[stack.units] ?? 1;
  let mm = 0, weighted = 0;
  for (let i = at + step; i >= 0 && i < stack.layers.length; i += step) {
    const l = stack.layers[i]!;
    if (l.role === "conductor") {
      if (!(mm > 0)) return `the stack has no dielectric between ${stack.layers[at]!.name} and ${l.name}`;
      return { mm, epsR: weighted / mm };
    }
    if (l.role !== "dielectric" && l.role !== "substrate") continue;
    if (!(l.thickness! > 0)) return `the stack's ${l.name} states no thickness`;
    if (!(l.material?.dk! >= 1)) return `the stack's ${l.name} states no dielectric constant (dk)`;
    mm += l.thickness! * unit;
    weighted += l.thickness! * unit * l.material!.dk!;
  }
  return `${stack.layers[at]!.name} has no plane ${step > 0 ? "below" : "above"} it in the stack`;
}

/** The cross-section a track on `layer` sees, or why the stack does not say it. */
export function lineGeometry(stack: LayerStack | null | undefined, layer: string): LineGeometry | string {
  if (!stack) return "the board states no <stack> (a dielectric's thickness and Dk), so no width comes from an impedance";
  const at = stack.layers.findIndex((l) => l.name === layer && l.role === "conductor");
  if (at < 0) return `the stack has no copper layer ${layer}`;
  const copper: StackLayer = stack.layers[at]!;
  if (!(copper.thickness! > 0)) return `the stack's ${layer} states no thickness`;
  const thicknessMm = copper.thickness! * (UNIT_MM[stack.units] ?? 1);
  const conductors = stack.layers.map((l, i) => (l.role === "conductor" ? i : -1)).filter((i) => i >= 0);
  const outer = at === conductors[0] || at === conductors[conductors.length - 1];
  if (outer) {
    const d = dielectricBeside(stack, at, at === conductors[0] ? 1 : -1);
    return typeof d === "string" ? d : { layer, form: "microstrip", heightMm: d.mm, epsR: d.epsR, thicknessMm };
  }
  const up = dielectricBeside(stack, at, -1), down = dielectricBeside(stack, at, 1);
  if (typeof up === "string") return up;
  if (typeof down === "string") return down;
  const b = up.mm + down.mm + thicknessMm;
  return { layer, form: "stripline", heightMm: b, epsR: (up.epsR * up.mm + down.epsR * down.mm) / (up.mm + down.mm), thicknessMm };
}

/** One line's L and C per metre and its impedance at a width (mm); throws outside the form's window. */
function line(g: LineGeometry, widthMm: number) {
  return g.form === "microstrip" ? microstrip(widthMm / 1000, g.heightMm / 1000, g.epsR) : stripline(widthMm / 1000, g.heightMm / 1000, g.thicknessMm / 1000, g.epsR);
}

/** The impedance (Ω) of a track of `widthMm` on this cross-section: one line, or a pair at `gapMm` (differential). */
export function impedanceOf(g: LineGeometry, widthMm: number, gapMm?: number): number {
  const self = line(g, widthMm);
  if (gapMm === undefined) return self.z0;
  // The odd mode: the neighbour at the gap adds its coupling capacitance twice and takes its mutual inductance away.
  const cm = couplingCapacitancePerM(widthMm / 1000, gapMm / 1000, self.epsEff);
  const plane = g.form === "microstrip" ? g.heightMm : g.heightMm / 2;
  const lm = mutualInductanceOverPlane(1, (widthMm + gapMm) / 1000, plane / 1000);
  return 2 * Math.sqrt((self.lPerM - lm) / (self.cPerM + 2 * cm));
}

/**
 * The width (mm, to 0.001 mm) whose impedance is `target` on this cross-section, by bisection (impedance falls as
 * the width grows), or why there is none: the target is outside what the form's window reaches.
 */
export function widthForImpedance(g: LineGeometry, target: number, gapMm?: number): number | string {
  const z = (w: number) => {
    try {
      return impedanceOf(g, w, gapMm);
    } catch {
      return null;
    }
  };
  // The widths the form's window admits, scanned for the narrowest and widest it answers at.
  const tries = Array.from({ length: 400 }, (_, i) => 0.01 * 1.02 ** i).filter((w) => z(w) !== null);
  if (!tries.length) return `no width on ${g.layer} is inside the ${g.form} form's window`;
  let lo = tries[0]!, hi = tries[tries.length - 1]!;
  const zLo = z(lo)!, zHi = z(hi)!;
  if (target > zLo || target < zHi) return `${target} Ω is outside what the ${g.form} form gives on ${g.layer} (${round(zHi, 1)} to ${round(zLo, 1)} Ω)`;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2, zm = z(mid);
    if (zm === null) return `the ${g.form} form has no answer at ${round(mid, 3)} mm on ${g.layer}`;
    if (zm > target) lo = mid;
    else hi = mid;
  }
  return round((lo + hi) / 2, 3);
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * The `impedance` check: each net whose class (or pair) states an impedance, measured on the copper it has. A run of
 * one width on one layer is a finding when its impedance is more than `IMPEDANCE_TOLERANCE` off the target, or when
 * the stack cannot say it. A track narrower than its rule is the `width` check's (a neck at a pad is short and
 * legal), so only copper at its rule's width or wider is measured here.
 */
export function impedanceFindings(graph: OpGraph, board: BoardView, model: ConstraintModel): Finding[] {
  const stack = stackOf(graph);
  const pairOf = new Map<string, { target: number; gap: number; name: string }>();
  for (const d of model.diffPairs)
    if (d.impedance !== undefined && d.gap !== undefined) for (const n of [d.positive, d.negative]) pairOf.set(n, { target: d.impedance, gap: d.gap, name: d.name });
  const runs = new Map<string, { net: string; layer: string; width: number; length: number; at: { x: number; y: number } }>();
  for (const t of board.tracks()) {
    const net = board.netName(t.net), rule = model.rules.get(net);
    if (!rule || (rule.impedance === undefined && !pairOf.has(net)) || t.widthMm < rule.width - 1e-6) continue;
    const key = `${net}|${t.layer}|${t.widthMm}`;
    const r = runs.get(key) ?? { net, layer: t.layer, width: t.widthMm, length: 0, at: t.points[0] };
    r.length += Math.hypot(t.points[1].x - t.points[0].x, t.points[1].y - t.points[0].y);
    runs.set(key, r);
  }
  const findings: Finding[] = [];
  const geometry = new Map<string, LineGeometry | string>();
  for (const r of runs.values()) {
    const pair = pairOf.get(r.net), target = pair?.target ?? model.rules.get(r.net)!.impedance!;
    if (!geometry.has(r.layer)) geometry.set(r.layer, lineGeometry(stack, r.layer));
    const g = geometry.get(r.layer)!;
    let z: number | string;
    try {
      z = typeof g === "string" ? g : impedanceOf(g, r.width, pair?.gap);
    } catch (e) {
      z = (e as Error).message;
    }
    const what = pair ? `<diffpair ${pair.name}> (${pair.gap} mm gap)` : r.net;
    if (typeof z === "string") findings.push({ message: `${round(r.length, 2)} mm of ${r.net} at ${r.width} mm on ${r.layer}: no impedance (${z}); ${what} asks for ${target} Ω`, net: r.net, at: r.at });
    else if (Math.abs(z - target) > IMPEDANCE_TOLERANCE * target)
      findings.push({ message: `${round(r.length, 2)} mm of ${r.net} at ${r.width} mm on ${r.layer} is ${round(z, 1)} Ω; ${what} asks for ${target} Ω ± ${IMPEDANCE_TOLERANCE * 100} %`, net: r.net, at: r.at, value: round(z, 1) });
  }
  return findings;
}
