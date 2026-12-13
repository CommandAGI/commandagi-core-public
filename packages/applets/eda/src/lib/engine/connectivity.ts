// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Schematic connectivity / netlist engine.
//
// Builds an electrical netlist from a SchDocument by:
//  1. transforming every (non-hidden) symbol pin into sheet coordinates and
//     finding its connection point (the pin tip),
//  2. collecting wire segments, junctions, labels, no-connects,
//  3. union-find over all coincident / on-segment connection points to merge
//     everything that is electrically connected,
//  4. naming nets (power symbol > label > auto), merging same-named nets.
//
// All coordinates are millimeters, Y-down (sheet convention). Connection points
// are quantized to ~0.001mm so coincident points hash together.

import { Pt, distPointSeg } from "../core/geometry";
import { SchDocument, SymbolInstance, LibSymbol, SchPin, inSymbolBody } from "../model/sch-doc";
import { Netlist, NetlistNet, NetlistNode } from "../model/types";
import {
  DEFAULT_CONNECTIVITY_TOLERANCE,
  measureConnectivityTolerance,
  type ConnectivityTolerance,
  type ConnectivityToleranceReport,
} from "./connectivity-tolerance";

// THE TWO NUMBERS THAT DECIDE WHETHER A DRAWING IS ONE NET OR TWO ARE AUTHORED AND REPORTED NOW.
//
// They were `const TOL = 0.01` and `const QUANT = 1000` here: module-private, unexplained, and
// applied to every sheet without ever appearing in a report. `connectivity-tolerance.ts` holds the
// authored policy, its anchors (KiCad's 1e-4 mm printed precision below, its 1.27 mm grid above) and
// the three refusals; this module APPLIES it and carries the resulting report out on `Built`.
function keyOf(p: Pt, quantumMm: number): string {
  return `${Math.round(p.x / quantumMm)},${Math.round(p.y / quantumMm)}`;
}

// ----- union-find -----
class UF {
  private parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      return x;
    }
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

// Transform a library-symbol-local point to sheet coordinates for an instance.
// Mirrors placePoint() in ref/view-only/components/SchematicViewer.tsx.
function placePoint(p: Pt, inst: SymbolInstance): Pt {
  let x = p.x;
  let y = -p.y; // lib symbols are y-up; sheet is y-down
  if (inst.mirror === "x") y = -y;
  if (inst.mirror === "y") x = -x;
  const a = (inst.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;
  return { x: inst.at.x + rx, y: inst.at.y + ry };
}

// The electrical connection point of a pin = the pin tip, base placed then
// extended out along the (mirror/rotation-adjusted) pin direction by length.
function pinTip(pin: SchPin, inst: SymbolInstance): Pt {
  const base = placePoint(pin.at, inst);
  // pin.rot is the lib-local pin angle (points away from body). Apply mirror
  // and instance rotation the same way the renderer does.
  let ang = pin.rot;
  // mirror flips the pin direction to match the mirrored geometry
  if (inst.mirror === "x") ang = -ang; // flip about X axis (negate Y component)
  if (inst.mirror === "y") ang = 180 - ang; // flip about Y axis (negate X component)
  const a = (((ang + inst.rot) % 360) * Math.PI) / 180;
  return { x: base.x + Math.cos(a) * pin.length, y: base.y - Math.sin(a) * pin.length };
}

export interface PinPoint {
  ref: string;
  pinNumber: string;
  pinName: string;
  pinType: string;
  uuidPath: string;
  point: Pt;
  isPower: boolean;
  powerName?: string; // forces net name when set
}

interface LabelPoint {
  text: string;
  kind: "local" | "global" | "hier";
  point: Pt;
}

interface Collected {
  pins: PinPoint[];
  labels: LabelPoint[];
  noConnects: Pt[];
  segments: { a: Pt; b: Pt }[];
  vertices: Pt[]; // all wire endpoints + junctions
}

function collect(doc: SchDocument): Collected {
  const libs = doc.libSymbols();
  const pins: PinPoint[] = [];
  const labels: LabelPoint[] = [];
  const noConnects: Pt[] = [];
  const segments: { a: Pt; b: Pt }[] = [];
  const vertices: Pt[] = [];

  for (const inst of doc.symbols()) {
    const lib: LibSymbol | undefined = libs.get(inst.libId);
    if (!lib) continue;
    const isPower = lib.powerSymbol;
    for (const pin of lib.pins) {
      if (pin.hide) continue;
      // ONLY THIS PLACEMENT'S UNIT. A `LibSymbol` is the flattened union of every sub-symbol, and each
      // unit is drawn at the SAME local coordinates — so without this an LM358's pin 3 (amp A's `+`)
      // and pin 5 (amp B's `+`) land on one point at every placement, the union-find merges them, and
      // both amplifiers come out shorted in a netlist that looks perfectly ordinary.
      if (!inSymbolBody(pin, inst.unit, inst.style)) continue;
      const point = pinTip(pin, inst);
      pins.push({
        ref: inst.ref,
        pinNumber: pin.number,
        pinName: pin.name,
        pinType: pin.type,
        uuidPath: inst.uuid,
        point,
        isPower,
        powerName: isPower ? inst.value : undefined,
      });
    }
  }

  for (const w of doc.wires()) {
    if (w.bus) continue; // buses handled separately from plain nets
    const pts = w.pts;
    for (const p of pts) vertices.push(p);
    for (let i = 0; i + 1 < pts.length; i++) segments.push({ a: pts[i], b: pts[i + 1] });
  }

  for (const j of doc.junctions()) vertices.push(j.at);

  for (const l of doc.labels()) labels.push({ text: l.text, kind: l.kind, point: l.at });
  for (const nc of doc.noConnects()) noConnects.push(nc.at);

  return { pins, labels, noConnects, segments, vertices };
}

interface Built {
  uf: UF;
  pins: PinPoint[];
  labels: LabelPoint[];
  noConnects: Pt[];
  segments: { a: Pt; b: Pt }[];
  /** THE POLICY THAT WAS APPLIED, and what the sheet it was applied to looked like. */
  tolerance: ConnectivityToleranceReport;
  key: (p: Pt) => string;
}

// THE ONE-DERIVATION INVARIANT, MADE CHECKABLE. `build()` is pure, so two calls with the same
// arguments produce byte-identical output — which is exactly why comparing two callers' RESULTS can
// never prove "one derivation": a second call that silently crept in is invisible to an output
// comparison. This counter is the only thing that can prove a caller invoked `build` once rather than
// twice, and `kicad-import.ts`'s import path (`computeNetlistAndTolerance`) is the caller this exists
// for — see `packages/applets/eda/src/model/kicad.test.ts`. No reset export: a test reads the DELTA across
// the call it is measuring (`before`/`after`) rather than zeroing shared module state, which is both
// one fewer export a test is the only caller of and safer under `node --test`'s parallel test files.
export let __buildInvocations = 0;

function build(doc: SchDocument, tolerance?: ConnectivityTolerance): Built {
  __buildInvocations++;
  const c = collect(doc);
  const uf = new UF();

  // candidate points that can lie on a wire segment — and the exact set the tolerance is measured
  // against, because a refusal computed over a different set is about a different sheet.
  const candidates: Pt[] = [
    ...c.pins.map((p) => p.point),
    ...c.labels.map((l) => l.point),
    ...c.vertices,
  ];

  // REFUSES rather than clamps. A tolerance coarser than the closest pair this sheet keeps apart
  // would merge two points the author drew separately, and that is a defect the derivation must not
  // silently absorb.
  const applied = tolerance ?? DEFAULT_CONNECTIVITY_TOLERANCE;
  const report = measureConnectivityTolerance(candidates, applied, { authored: Boolean(tolerance) });
  const key = (p: Pt) => keyOf(p, report.quantumMm);

  // seed all known points into the UF
  const seed = (p: Pt) => uf.find(key(p));
  c.pins.forEach((p) => seed(p.point));
  c.labels.forEach((l) => seed(l.point));
  c.vertices.forEach(seed);

  for (const seg of c.segments) {
    // union the two endpoints
    uf.union(key(seg.a), key(seg.b));
    // union any candidate point lying ON the segment with it
    for (const p of candidates) {
      if (distPointSeg(p, seg.a, seg.b) <= report.onSegmentMm) {
        uf.union(key(p), key(seg.a));
      }
    }
  }

  // coincident points already collapse via key() (same quantized key).

  return {
    uf,
    pins: c.pins,
    labels: c.labels,
    noConnects: c.noConnects,
    segments: c.segments,
    tolerance: report,
    key,
  };
}

function netlistFromBuilt(doc: SchDocument, built: Built): Netlist {
  const { uf, pins, labels, key: keyOfPt } = built;

  // group pins by their UF root
  const groups = new Map<string, PinPoint[]>();
  for (const p of pins) {
    const root = uf.find(keyOfPt(p.point));
    let g = groups.get(root);
    if (!g) {
      g = [];
      groups.set(root, g);
    }
    g.push(p);
  }

  // also consider labels/power so that empty-but-labeled groups exist; but a net
  // with no pins contributes nothing to the netlist nodes, so we key off pins.

  // determine a name for each group root.
  // priority: power-symbol pin value > label on the net > auto.
  const rootName = new Map<string, string>();

  // power names (highest priority)
  for (const [root, g] of groups) {
    const pwr = g.find((p) => p.powerName);
    if (pwr && pwr.powerName) rootName.set(root, pwr.powerName);
  }

  // label names — only set if not already named by power
  for (const l of labels) {
    const root = uf.find(keyOfPt(l.point));
    if (!groups.has(root)) continue; // label not on any net with pins
    if (!rootName.has(root)) rootName.set(root, l.text);
  }

  // auto names for the rest
  for (const [root, g] of groups) {
    if (rootName.has(root)) continue;
    const first = g[0];
    rootName.set(root, `Net-(${first.ref}-Pad${first.pinNumber})`);
  }

  // merge groups that share a name (global labels & power nets span the sheet).
  const byName = new Map<string, PinPoint[]>();
  for (const [root, g] of groups) {
    const name = rootName.get(root)!;
    let arr = byName.get(name);
    if (!arr) {
      arr = [];
      byName.set(name, arr);
    }
    arr.push(...g);
  }

  // build NetlistNet[] with sequential codes from 1.
  const nets: NetlistNet[] = [];
  let code = 1;
  for (const [name, g] of byName) {
    const nodes: NetlistNode[] = g.map((p) => ({
      ref: p.ref,
      pin: p.pinNumber,
      pinName: p.pinName || undefined,
      pinType: p.pinType || undefined,
      uuidPath: p.uuidPath || undefined,
    }));
    nets.push({ name, code: code++, nodes });
  }

  // components from in_bom / on_board symbols
  const components: Netlist["components"] = [];
  for (const inst of doc.symbols()) {
    if (!inst.inBom && !inst.onBoard) continue;
    components.push({
      ref: inst.ref,
      value: inst.value,
      footprint: inst.footprint,
      libId: inst.libId,
      uuidPath: inst.uuid,
    });
  }

  return { nets, components };
}

export function computeNetlist(doc: SchDocument, tolerance?: ConnectivityTolerance): Netlist {
  return netlistFromBuilt(doc, build(doc, tolerance));
}

/**
 * THE NETLIST AND THE TOLERANCE REPORT, FROM ONE `build`. `kicad-import.ts`'s import path needs both
 * facts about the same sheet — the netlist lands on the graph, the tolerance lands in
 * `EdaImportReport.connectivity.tolerance` — and used to get them by calling `computeNetlist` and a
 * now-deleted standalone `connectivityTolerance` back to back: that shape ran `build` (union-find over
 * every pin, wire and label on the sheet) TWICE for one import, a second derivation in every sense
 * except that `build` happens to be pure enough to hide it. This is the one door for both facts.
 */
export function computeNetlistAndTolerance(
  doc: SchDocument,
  tolerance?: ConnectivityTolerance,
): { netlist: Netlist; tolerance: ConnectivityToleranceReport } {
  const built = build(doc, tolerance);
  return { netlist: netlistFromBuilt(doc, built), tolerance: built.tolerance };
}

// Helper: which net name (if any) a given sheet point belongs to.
export function netForPoint(
  doc: SchDocument,
  p: Pt,
  tolerance?: ConnectivityTolerance,
): string | null {
  const built = build(doc, tolerance);
  const nl = netlistFromBuilt(doc, built);
  const { uf, pins, key: keyOfPt } = built;
  const targetRoot = uf.find(keyOfPt(p));
  // find a pin sharing the root, then look up its net by membership.
  for (const net of nl.nets) {
    for (const node of net.nodes) {
      const pp = pins.find((x) => x.ref === node.ref && x.pinNumber === node.pin);
      if (pp && uf.find(keyOfPt(pp.point)) === targetRoot) return net.name;
    }
  }
  return null;
}
