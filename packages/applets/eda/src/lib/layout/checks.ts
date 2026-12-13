/**
 * THE LAYOUT CHECKS AND THE LAYOUT SCORE — one set of measurements of a board against its constraint model
 * (docs/eda-layout.md § checks, § the score).
 *
 * `layoutChecks` returns each named check's verdict: what it found, where, and on which part or net. `layoutScore`
 * returns every term of the objective, its value, its weight (the board's `<objective>`, else the defaults) and the
 * weighted sum. The placer, the router, the layout loop and an agent read the same numbers, so a decision is
 * auditable: the score says which term a change moved.
 *
 * The design rule check is `drc.ts`'s, run with the model's net classes; a DRC error is a term of the score.
 *
 * PURE.
 */
import type { OpGraph } from "@commandagi/document/graph";
import type { Pt } from "../core/geometry";
import { isNeckDown, runDrc } from "../engine/drc";
import { computeRatsnest } from "../engine/ratsnest";
import type { BoardView } from "../model/board-view";
import { DesignRules, KICAD_MIN_ANNULAR_RING } from "../model/design-rules";
import type { RuleViolation, ViaView } from "../model/types";
import { constraintModel, parseNear, ruleOf, VIA_GROUP_MM, type ConstraintModel, type ScoreTerm } from "./constraints";
import { emiExposure } from "./emi";
import { IMPEDANCE_TOLERANCE, impedanceFindings } from "./impedance";
import { heatRises, temperatureFindings, THERMAL_RISE_LIMIT, type PartRise } from "./temperature";
import { courtyardAt, EDGE_OUT, edgeTurn, inPolygon, layoutParts, outlineOf, overlapArea, padDistance, padsAt, segmentDistance, sidesOf, type LayoutPart } from "./geometry";
import { netClassProject } from "./kicad";
import { busFindings } from "./bus";
import { drawingFaults, textFaults } from "./silk";

import type { Finding } from "./finding";
export type { Finding } from "./finding";
/** A net necked down near one pad: the width, and how long it is that narrow (mm) on each layer, summed. */
export interface Neck {
  net: string;
  width: number;
  /** Its full width. */
  of: number;
  length: number;
  /** The pad nearest the necked copper (`U2.23`). */
  near: string;
  layers: string[];
}
export interface CheckVerdict {
  check: string;
  /** What the check holds the board to. */
  rule: string;
  severity: "error" | "warning";
  pass: boolean;
  findings: Finding[];
}
export interface ScoreTermValue {
  term: ScoreTerm;
  value: number;
  weight: number;
  weighted: number;
}
export interface LayoutScore {
  total: number;
  terms: ScoreTermValue[];
}

/** The design rules of the model, as the DRC reads net classes. */
export function modelDesignRules(model: ConstraintModel): DesignRules {
  const rules = DesignRules.fromProjectText(JSON.stringify(netClassProject(model)), "constraints");
  // What a KiCad project's classes cannot say (KiCad's custom rules, `netClassRules`): each class's own.
  for (const rule of rules.classes) {
    const c = model.netClasses.find((x) => x.name === rule.name);
    if (!c) continue;
    if (c.minWidth !== undefined) rule.minTrackWidth = c.minWidth;
    if (c.edgeClearance !== undefined) rule.edgeClearance = c.edgeClearance;
    if (c.holeClearance !== undefined) rule.holeClearance = c.holeClearance;
    if (c.minSpokes !== undefined) rule.minSpokes = c.minSpokes;
    if (c.inner) rule.inner = { ...(c.inner.clearance !== undefined ? { clearance: c.inner.clearance } : {}), ...(c.inner.width !== undefined ? { trackWidth: c.inner.width } : {}), ...(c.inner.minWidth !== undefined ? { minTrackWidth: c.inner.minWidth } : {}) };
  }
  return rules;
}

/** The board's own net classes (`<netclass>`) as design rules, or undefined when it states none. */
export function boardDesignRules(graph: OpGraph): DesignRules | undefined {
  const model = constraintModel(graph);
  // A board's rules are its classes and its fab's minima; a board that states neither keeps the DRC's defaults.
  return model.netClasses.length || model.annularRing !== KICAD_MIN_ANNULAR_RING || Object.keys(model.minima).length ? modelDesignRules(model) : undefined;
}

/** The edge clearance the layout keeps (KiCad's default board setup). */
export const LAYOUT_EDGE_CLEARANCE = 0.5;

/** The edge clearance the router and the layout's DRC keep: the board's `<fab minEdgeClearance>`, else KiCad's default. */
export const layoutEdgeClearance = (model: ConstraintModel) => model.minima.edgeClearance ?? LAYOUT_EDGE_CLEARANCE;

/** Every measurement the checks and the score read. */
export interface Measurements {
  parts: LayoutPart[];
  drc: RuleViolation[];
  unrouted: { net: string; length: number }[];
  overlaps: { a: string; b: string; area: number }[];
  offBoard: { ref: string; area: number }[];
  unplaced: string[];
  keepout: Finding[];
  region: Finding[];
  near: Finding[];
  thermal: Finding[];
  /** The noisy pins' field at the sensitive pins (emi.ts). */
  emi: number;
  netLength: Map<string, number>;
  netVias: Map<string, number>;
  detour: Finding[];
  length: Finding[];
  vias: Finding[];
  skew: Finding[];
  nonOctolinear: Finding[];
  width: Finding[];
  /** Where a net is narrower than its width, as its class allows (`minWidth`) or a pad's narrow side asks. */
  necks: Neck[];
  returnPath: Finding[];
  /** Copper of a net with a stated impedance that does not meet it (impedance.ts). */
  impedance: Finding[];
  /** Each heat source's rise over the air (temperature.ts), or why the board does not say it. */
  rises: PartRise[] | string;
  temperature: Finding[];
  /** Each part of a group with an `edge` that is not against it, its mating side out. */
  edge: Finding[];
  /** Where the nets of a `<bus>` run together and are not parallel at its pitch, and each that runs apart (`bus.ts`). */
  bus: Finding[];
  /** Where a reference or value text is over a pad, over silkscreen, over another text, or off the board, and where two parts' drawings are over each other (`silk.ts`). */
  silk: Finding[];
  /** Where a net's track turns: two legs of one net on one layer meeting at an angle (a junction of three is no bend). */
  bends: number;
  /** Where the vias at a poured net's pads carry less than its current, and how much less (`viasForCurrent`). */
  viaCurrent: Finding[];
  totalLength: number;
  viaCount: number;
}

/** Measure a board against its model. `graph` is the circuit the board view projects. */
export function measureLayout(graph: OpGraph, board: BoardView, model: ConstraintModel): Measurements {
  const parts = layoutParts(graph);
  const outline = outlineOf(graph);
  const drc = runDrc(board, { edgeClearance: layoutEdgeClearance(model) }, modelDesignRules(model)).filter((v) => v.rule !== "unconnected");
  const ratsnest = computeRatsnest(board);
  const nameOf = (code: number) => board.netName(code);
  const unrouted = ratsnest.map((w) => ({ net: w.netName ?? nameOf(w.net), length: Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y) }));
  const placed = parts.filter((p) => p.placed);
  const unplaced = parts.filter((p) => !p.placed).map((p) => p.ref);
  const boxes = new Map(placed.map((p) => [p.ref, courtyardAt(p)]));

  const overlaps: Measurements["overlaps"] = [];
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      if (!(sidesOf(placed[i]!) & sidesOf(placed[j]!))) continue;
      const a = overlapArea(boxes.get(placed[i]!.ref)!, boxes.get(placed[j]!.ref)!);
      if (a > 1e-6) overlaps.push({ a: placed[i]!.ref, b: placed[j]!.ref, area: round(a) });
    }
  const offBoard: Measurements["offBoard"] = [];
  if (outline)
    for (const p of placed) {
      const b = boxes.get(p.ref)!;
      const total = (b.maxX - b.minX) * (b.maxY - b.minY);
      const inside = overlapArea(b, outline);
      if (total - inside > 1e-6) offBoard.push({ ref: p.ref, area: round(total - inside) });
    }

  // Keep-outs: what each forbids, found inside it.
  const keepout: Finding[] = [];
  for (const k of model.keepouts) {
    const no = new Set(k.no ?? ["track", "via", "component", "pour"]);
    const name = k.name ?? "a keep-out";
    const onLayer = (l: string) => !k.layers || k.layers.includes(l);
    if (no.has("component"))
      for (const p of placed) {
        const b = boxes.get(p.ref)!;
        const corners = [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }, { x: p.x, y: p.y }];
        const edgeHit = k.points.some(([x, y]) => x > b.minX && x < b.maxX && y > b.minY && y < b.maxY);
        if (corners.some((c) => inPolygon(c, k.points)) || edgeHit) keepout.push({ message: `${p.ref}'s courtyard is in ${name}`, ref: p.ref, at: { x: p.x, y: p.y } });
      }
    if (no.has("track"))
      for (const t of board.tracks()) {
        if (!onLayer(t.layer)) continue;
        const [a, b] = t.points;
        if (segmentPolygonDistance(a, b, k.points) < t.widthMm / 2) keepout.push({ message: `a track of ${nameOf(t.net) || "no net"} on ${t.layer} is in ${name}`, net: nameOf(t.net), at: a });
      }
    if (no.has("via"))
      for (const v of board.vias()) if (polygonDistance(v.at, k.points) < v.size / 2) keepout.push({ message: `a via of ${nameOf(v.net) || "no net"} is in ${name}`, net: nameOf(v.net), at: v.at });
    if (no.has("pour"))
      for (const z of board.zones()) if (z.outline.some((p) => inPolygon(p, k.points)) && (!k.layers || z.layers.some(onLayer))) keepout.push({ message: `a pour of ${z.netName || "no net"} is in ${name}`, net: z.netName, at: z.outline[0] });
  }

  // Groups: regions and nearness.
  const region: Finding[] = [];
  const near: Finding[] = [];
  const byRef = new Map(parts.map((p) => [p.ref, p]));
  for (const g of model.groups) {
    for (const ref of g.parts) {
      const p = byRef.get(ref);
      if (!p?.placed) continue;
      const b = boxes.get(ref)!;
      if (g.region) {
        const [x0, y0, x1, y1] = g.region;
        const miss = Math.max(0, x0 - b.minX) + Math.max(0, b.maxX - x1) + Math.max(0, y0 - b.minY) + Math.max(0, b.maxY - y1);
        if (miss > 1e-6) region.push({ message: `${ref} is ${round(miss)} mm outside the region of <group ${g.name}>`, ref, at: { x: p.x, y: p.y }, value: round(miss) });
      }
      if (g.near && g.maxDistance !== undefined) {
        const t = parseNear(g.near);
        const target = t ? byRef.get(t.ref) : undefined;
        if (!t || !target?.placed) continue;
        const point = t.pin ? padsAt(target).find((q) => q.number === t.pin)?.at : { x: target.x, y: target.y };
        if (!point) continue;
        // The distance from the nearest pad of the part to the point: a decoupling capacitor's pad, not its centre.
        const d = Math.min(...padsAt(p).map((q) => Math.hypot(q.at.x - point.x, q.at.y - point.y)));
        if (d > g.maxDistance + 1e-6) near.push({ message: `${ref} is ${round(d)} mm from ${g.near}; <group ${g.name}> allows ${g.maxDistance}`, ref, at: { x: p.x, y: p.y }, value: round(d - g.maxDistance) });
      }
    }
  }
  // Edge parts: the courtyard's edge side on the edge gap, the mating side out.
  const edge: Finding[] = [];
  if (outline)
    for (const g of model.groups) {
      if (!g.edge) continue;
      for (const ref of g.parts) {
        const p = byRef.get(ref);
        if (!p?.placed) continue;
        const b = boxes.get(ref)!;
        const gap = g.edge === "left" ? b.minX - outline.minX : g.edge === "right" ? outline.maxX - b.maxX : g.edge === "top" ? b.minY - outline.minY : outline.maxY - b.maxY;
        const turn = edgeTurn(p, g.edge, g.mating);
        const facing = (((p.rot - turn) % 360) + 360) % 360 === 0;
        const off = Math.max(0, gap - LAYOUT_EDGE_CLEARANCE - EDGE_SLACK);
        if (off > 1e-6) edge.push({ message: `${ref} is ${round(gap)} mm from the ${g.edge} edge; <group ${g.name}> holds it against it`, ref, at: { x: p.x, y: p.y }, value: round(off) });
        if (!facing) edge.push({ message: `${ref} does not mate out of the ${g.edge} edge: turned ${p.rot}°, it needs ${turn}°`, ref, at: { x: p.x, y: p.y }, value: 1 });
      }
    }
  // Heat.
  const thermal: Finding[] = [];
  for (const t of model.thermals) {
    const ps = t.parts.map((r) => byRef.get(r)).filter((p): p is LayoutPart => !!p?.placed);
    if (t.spacing)
      for (let i = 0; i < ps.length; i++)
        for (let j = i + 1; j < ps.length; j++) {
          const d = Math.hypot(ps[i]!.x - ps[j]!.x, ps[i]!.y - ps[j]!.y);
          if (d < t.spacing - 1e-6) thermal.push({ message: `${ps[i]!.ref} and ${ps[j]!.ref} are ${round(d)} mm apart; <thermal ${t.name}> asks for ${t.spacing}`, ref: ps[i]!.ref, value: round(t.spacing - d) });
        }
    if (t.awayFrom && t.distance)
      for (const a of ps)
        for (const r of t.awayFrom) {
          const b = byRef.get(r);
          if (!b?.placed) continue;
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < t.distance - 1e-6) thermal.push({ message: `${a.ref} is ${round(d)} mm from ${r}; <thermal ${t.name}> keeps ${t.distance}`, ref: a.ref, value: round(t.distance - d) });
        }
  }

  // Copper per net.
  const netLength = new Map<string, number>();
  const netVias = new Map<string, number>();
  let totalLength = 0;
  const pads = board.footprints().flatMap((f) => f.pads);
  const nonOctolinear: Finding[] = [];
  const width: Finding[] = [];
  const neckAt = new Map<string, Neck>();
  const padRefs = board.footprints().flatMap((f) => f.pads.map((p) => ({ p, name: `${f.ref}.${p.number}` })));
  const returnPath: Finding[] = [];
  const reference = board.zones().filter((z) => ["ground", "power"].includes(ruleOf(model, z.netName).kind));
  // An inner layer needs about twice the copper of an outer one for the same rise (IPC-2221), so a current's width
  // there is the inner curve's (`currentWidthInner`).
  const innerLayers = new Set(board.copperLayers().slice(1, -1));
  for (const t of board.tracks()) {
    const [a, b] = t.points;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const name = nameOf(t.net);
    netLength.set(name, (netLength.get(name) ?? 0) + len);
    totalLength += len;
    // A leg inside a pad (the stub from a pad's centre to the grid) says nothing about the routing's angles.
    const inPad = (p: Pt) => pads.some((q) => q.net === t.net && padDistance({ at: q.at, rot: q.rot, w: q.size.w, h: q.size.h, shape: q.shape, roundrectRatio: q.roundrectRatio ?? 0.25 }, p) <= 1e-6);
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const off = Math.abs(angle / 45 - Math.round(angle / 45)) * 45;
    if (len > 1e-6 && off > 0.5 && !(inPad(a) || inPad(b))) nonOctolinear.push({ message: `a ${round(len)} mm leg of ${name} on ${t.layer} runs at ${round(angle)}°`, net: name, at: a, value: round(len) });
    const rule = ruleOf(model, name);
    const inner = innerLayers.has(t.layer);
    const need = inner ? Math.max(rule.width, rule.currentWidthInner ?? 0) : Math.max(rule.width, rule.currentWidth ?? 0);
    // A track at its class's least width (or a pad's narrow side) is a neck-down: legal, and named where it is.
    const necked = t.widthMm < rule.width - 1e-6 && ((rule.minWidth !== undefined && t.widthMm >= rule.minWidth - 1e-6) || isNeckDown(t, pads, need, rule.clearance));
    if (necked && len > 1e-6) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let near = "", best = Infinity;
      for (const q of padRefs) {
        const d = Math.hypot(q.p.at.x - mid.x, q.p.at.y - mid.y) - (q.p.net === t.net ? 1 : 0);
        if (d < best) (best = d), (near = q.name);
      }
      const key = `${name}|${t.widthMm}|${near}`;
      const n = neckAt.get(key) ?? { net: name, width: t.widthMm, of: need, length: 0, near, layers: [] };
      n.length += len;
      if (!n.layers.includes(t.layer)) n.layers.push(t.layer);
      neckAt.set(key, n);
    }
    if (t.widthMm < need - 1e-6 && !necked)
      width.push({ message: `a track of ${name}${inner ? ` on ${t.layer}` : ""} is ${t.widthMm} mm wide; its rule asks for ${round(need)} mm${rule.current !== undefined ? ` (${rule.current} A${inner ? " on an inner layer" : ""})` : ""}`, net: name, at: a, value: round(need - t.widthMm) });
    if (rule.kind === "highspeed" || rule.kind === "sensitive") {
      const other = reference.filter((z) => !z.layers.includes(t.layer));
      const covered = [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }].every((p) => other.some((z) => inPolygon(p, z.outline.map((q) => [q.x, q.y] as [number, number]))));
      if (!covered) returnPath.push({ message: `a leg of ${name} on ${t.layer} has no reference plane under it`, net: name, at: a, value: round(len) });
    }
  }
  const bends = countBends(board);
  let viaCount = 0;
  for (const v of board.vias()) {
    viaCount++;
    const name = nameOf(v.net);
    netVias.set(name, (netVias.get(name) ?? 0) + 1);
  }
  // The vias a current needs: one barrel carries what IPC-2221 gives π × drill × plating (`viaAmpacity`), so the whole
  // current goes through vias in parallel at each connection — into a plane at each pad that is not on its layer, and
  // at each layer change of a routed net, where the net's own tracks meet on two layers.
  const viaCurrent: Finding[] = [];
  // The layers a via's copper meets: the net's tracks that end on it.
  const viasAt = new Map<string, ViaView[]>();
  const key = (p: Pt) => `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)}`;
  for (const v of board.vias()) viasAt.set(key(v.at), [...(viasAt.get(key(v.at)) ?? []), v]);
  const spans = new Map<ViaView, Set<string>>();
  for (const t of board.tracks())
    for (const p of t.points)
      for (const v of viasAt.get(key(p)) ?? []) if (v.net === t.net) spans.set(v, (spans.get(v) ?? new Set()).add(t.layer));
  for (const [net, rule] of model.rules) {
    if (rule.viasForCurrent === undefined || rule.current === undefined) continue;
    const mine = board.vias().filter((v) => nameOf(v.net) === net);
    for (const v of mine) {
      if ((spans.get(v)?.size ?? 0) < 2) continue;
      const group = mine.filter((o) => Math.hypot(o.at.x - v.at.x, o.at.y - v.at.y) <= VIA_GROUP_MM).length;
      if (group >= rule.viasForCurrent) continue;
      if (viaCurrent.some((f) => f.net === net && f.at && Math.hypot(f.at.x - v.at.x, f.at.y - v.at.y) <= VIA_GROUP_MM)) continue;
      viaCurrent.push({ message: `${net} changes layer at ${Math.round(v.at.x * 100) / 100}, ${Math.round(v.at.y * 100) / 100} through ${group} via${group === 1 ? "" : "s"}; its ${rule.current} A current needs ${rule.viasForCurrent} in parallel`, net, at: v.at, value: rule.viasForCurrent - group });
    }
    const planes = board.zones().filter((z) => nameOf(z.net) === net && z.layers.some((l) => innerLayers.has(l)));
    if (!planes.length) continue;
    const planeLayers = new Set(planes.flatMap((z) => z.layers));
    // A pad on the plane's own layer reaches it as drawn (a through-hole one does), so it needs no via.
    const padsAt = pads.filter((p) => nameOf(p.net) === net && !p.layers.some((l) => planeLayers.has(l) || l === "*.Cu" || l === "F&B.Cu"));
    const need = padsAt.length * rule.viasForCurrent;
    const have = netVias.get(net) ?? 0;
    if (need > have) viaCurrent.push({ message: `${net} has ${have} vias; its ${rule.current} A current needs ${rule.viasForCurrent} at each of its ${padsAt.length} pads (${need})`, net, value: need - have });
  }

  // Detour: the copper of a net against the shortest tree of its pads (Euclidean minimum spanning tree).
  const detour: Finding[] = [];
  const padsOfNet = new Map<string, Pt[]>();
  for (const p of pads) if (p.net) padsOfNet.set(nameOf(p.net), [...(padsOfNet.get(nameOf(p.net)) ?? []), p.at]);
  const lengthF: Finding[] = [];
  const viasF: Finding[] = [];
  for (const [net, pts] of padsOfNet) {
    if (pts.length < 2) continue;
    const routed = netLength.get(net) ?? 0;
    const mst = minimumSpanningLength(pts);
    if (routed > 0 && mst > 0 && routed > 2 * mst + 2) detour.push({ message: `${net} has ${round(routed)} mm of copper for a ${round(mst)} mm spanning tree`, net, value: round(routed - 2 * mst) });
    const rule = ruleOf(model, net);
    if (rule.maxLength !== undefined && routed > rule.maxLength) lengthF.push({ message: `${net} is ${round(routed)} mm long; its class allows ${rule.maxLength}`, net, value: round(routed - rule.maxLength) });
    const nv = netVias.get(net) ?? 0;
    if (rule.maxVias !== undefined && nv > rule.maxVias) viasF.push({ message: `${net} has ${nv} vias; its class allows ${rule.maxVias}`, net, value: nv - rule.maxVias });
  }
  const skew: Finding[] = [];
  for (const d of model.diffPairs) {
    if (d.maxSkew === undefined) continue;
    const a = netLength.get(d.positive) ?? 0, b = netLength.get(d.negative) ?? 0;
    if (Math.abs(a - b) > d.maxSkew) skew.push({ message: `<diffpair ${d.name}>: ${d.positive} is ${round(a)} mm, ${d.negative} ${round(b)} mm; the pair allows ${d.maxSkew} mm`, net: d.positive, value: round(Math.abs(a - b) - d.maxSkew) });
  }
  const emi = emiExposure(placed.flatMap((p) => padsAt(p).map((pad) => ({ ref: p.ref, at: pad.at, net: pad.net }))), model);
  const rises = heatRises(graph, board, model);
  const silk: Finding[] = [
    ...textFaults(graph).map((f) => ({ message: `${f.ref}'s ${f.field} text is ${SILK_OVER[f.over]}`, ref: f.ref, at: f.at })),
    ...drawingFaults(graph).map((f) => ({ message: `${f.ref}'s silkscreen is over ${f.over}'s`, ref: f.ref, at: f.at })),
  ];
  return { parts, drc, unrouted, overlaps, offBoard, unplaced, keepout, region, near, thermal, emi, netLength, netVias, detour, length: lengthF, vias: viasF, skew, nonOctolinear, width, necks: [...neckAt.values()].map((n) => ({ ...n, length: round(n.length) })), returnPath, impedance: impedanceFindings(graph, board, model), rises, temperature: temperatureFindings(rises, model), edge, bus: busFindings(board, model), silk, bends, viaCurrent, totalLength: round(totalLength), viaCount };
}

/** What a reference text is over, said as the finding's sentence (`silk.ts`). */
const SILK_OVER = { pad: "over a pad", silkscreen: "over silkscreen", reference: "over another reference", edge: "off the board", body: "on a part's body" } as const;

/** Each named check's verdict. */
export function layoutChecks(m: Measurements): CheckVerdict[] {
  const v = (check: string, rule: string, severity: "error" | "warning", findings: Finding[]): CheckVerdict => ({ check, rule, severity, pass: findings.length === 0, findings });
  return [
    v("placed", "every part with a footprint has a place", "error", m.unplaced.map((ref) => ({ message: `${ref} has no place on the board`, ref }))),
    v("routed", "every connection of every net is copper", "error", m.unrouted.map((u) => ({ message: `a connection of ${u.net} is not routed (${round(u.length)} mm)`, net: u.net, value: round(u.length) }))),
    v("drc", "the design rules (clearance, width, via, hole, edge) with the net classes", "error", m.drc.map((d) => ({ message: d.message, ...(d.at ? { at: d.at } : {}) }))),
    v("courtyard", "no two courtyards overlap; every courtyard is on the board", "error", [
      ...m.overlaps.map((o) => ({ message: `${o.a} and ${o.b} overlap by ${o.area} mm²`, ref: o.a, value: o.area })),
      ...m.offBoard.map((o) => ({ message: `${o.ref} is ${o.area} mm² off the board`, ref: o.ref, value: o.area })),
    ]),
    v("keepout", "nothing a keep-out forbids is in it", "error", m.keepout),
    v("region", "each part of a group with a region is inside it", "error", m.region),
    v("near", "each part of a group with `near` is within its distance", "error", m.near),
    v("width", "each track is as wide as its net's rule and its current (IPC-2221, 10 °C)", "error", m.width),
    v("length", "each net is no longer than its class's maxLength", "error", m.length),
    v("vias", "each net has no more vias than its class's maxVias", "error", m.vias),
    v("via-current", "the vias that carry a net's current — into a plane at each pad, and at each layer change — are as many as one barrel's share (IPC-2221, 10 °C)", "warning", m.viaCurrent),
    v("skew", "each differential pair's two nets differ by no more than its maxSkew", "error", m.skew),
    v("thermal", "heat sources keep their spacing and their distance", "warning", m.thermal),
    v("temperature", `each heat source rises no more than ${THERMAL_RISE_LIMIT} K over the air (a plate model of the board's laminate and copper)`, "warning", m.temperature),
    v("impedance", `copper of a net with a stated impedance meets it within ${IMPEDANCE_TOLERANCE * 100} % (the stack's closed forms)`, "error", m.impedance),
    v("octolinear", "every leg runs at a multiple of 45° (the legs inside a pad left out)", "warning", m.nonOctolinear),
    v("detour", "no net has more than twice its spanning tree's length (plus 2 mm)", "warning", m.detour),
    v("return-path", "each high-speed or sensitive leg has a ground or power plane on another layer under it", "warning", m.returnPath),
    v("edge", "each part of a group with an edge is against it, its mating side out", "error", m.edge),
    v("bus", "the nets of each bus run together: parallel, at one pitch, each beside the bus for half its length or more", "warning", m.bus),
    v("silkscreen", "each reference text, and each value text on a silkscreen layer, is off a pad, off silkscreen, off another text and on the board, and no two parts' silkscreen drawings are over each other", "warning", m.silk),
  ];
}

/** Every term of the objective with its weight, and the weighted sum. */
export function layoutScore(m: Measurements, model: ConstraintModel): LayoutScore {
  const sum = (f: Finding[]) => f.reduce((a, x) => a + (x.value ?? 1), 0);
  const values: Record<ScoreTerm, number> = {
    unrouted: m.unrouted.length + m.unplaced.length,
    drc: m.drc.filter((d) => d.severity === "error").length,
    overlap: m.overlaps.reduce((a, o) => a + o.area, 0),
    offBoard: m.offBoard.reduce((a, o) => a + o.area, 0),
    keepout: m.keepout.length,
    region: sum(m.region),
    near: sum(m.near),
    thermal: sum(m.thermal),
    emi: m.emi,
    wirelength: m.totalLength + m.unrouted.reduce((a, u) => a + u.length, 0),
    vias: m.viaCount,
    detour: sum(m.detour),
    length: sum(m.length),
    skew: sum(m.skew),
    nonOctolinear: sum(m.nonOctolinear),
    width: m.width.length,
    edge: sum(m.edge),
    bends: m.bends,
  };
  const terms = (Object.keys(values) as ScoreTerm[]).map((term) => {
    const value = round(values[term]);
    const weight = model.weights[term];
    return { term, value, weight, weighted: round(value * weight) };
  });
  return { total: round(terms.reduce((a, t) => a + t.weighted, 0)), terms };
}

/** How far past the edge gap an edge part may sit (mm): the placer's snap. */
const EDGE_SLACK = 0.05;

/** The bends of the board's tracks: each point where exactly two legs of one net on one layer meet at an angle. */
function countBends(board: BoardView): number {
  const at = new Map<string, Pt[]>();
  const key = (net: number, layer: string, p: Pt) => `${net}|${layer}|${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
  for (const t of board.tracks()) {
    const [a, b] = t.points;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const k = key(t.net, t.layer, p);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      at.set(k, [...(at.get(k) ?? []), { x: (q.x - p.x) / d, y: (q.y - p.y) / d }]);
    }
  }
  let n = 0;
  // Two legs leaving one point in opposite directions run straight on.
  for (const legs of at.values()) if (legs.length === 2 && legs[0]!.x * legs[1]!.x + legs[0]!.y * legs[1]!.y > -0.9998) n++;
  return n;
}

function minimumSpanningLength(pts: Pt[]): number {
  const n = pts.length;
  const inTree = new Array<boolean>(n).fill(false);
  const best = new Array<number>(n).fill(Infinity);
  best[0] = 0;
  let total = 0;
  for (let k = 0; k < n; k++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!inTree[i] && (u < 0 || best[i]! < best[u]!)) u = i;
    inTree[u] = true;
    total += best[u]!;
    for (let i = 0; i < n; i++) if (!inTree[i]) best[i] = Math.min(best[i]!, Math.hypot(pts[i]!.x - pts[u]!.x, pts[i]!.y - pts[u]!.y));
  }
  return total;
}
function polygonDistance(p: Pt, poly: readonly (readonly [number, number])[]): number {
  if (inPolygon(p, poly)) return 0;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, segmentDistance(p, { x: poly[j]![0], y: poly[j]![1] }, { x: poly[i]![0], y: poly[i]![1] }));
  return d;
}
function segmentPolygonDistance(a: Pt, b: Pt, poly: readonly (readonly [number, number])[]): number {
  if (inPolygon(a, poly) || inPolygon(b, poly)) return 0;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p = { x: poly[j]![0], y: poly[j]![1] }, q = { x: poly[i]![0], y: poly[i]![1] };
    d = Math.min(d, segmentDistance(p, a, b), segmentDistance(q, a, b), segmentDistance(a, p, q), segmentDistance(b, p, q));
    if (segmentsCross(a, b, p, q)) return 0;
  }
  return d;
}
function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
const round = (v: number) => Math.round(v * 1000) / 1000;
