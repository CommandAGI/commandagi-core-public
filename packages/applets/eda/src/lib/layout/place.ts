/**
 * THE LAYOUT PLACER — places the parts a board has not fixed, by the constraint model (docs/eda-layout.md §
 * placement).
 *
 * A part with conviction 1 (a `<group conviction={1}>` holds it) stays where it is. Every other part is placed by
 * simulated annealing over one cost: the length of each net's connections (each pin to the nearest other pin of its
 * net, weighted by the net's criticality), courtyard overlaps (each courtyard grown by half the routing channel), a
 * part off the board or in a component keep-out, a part outside its group's region or farther from its group's `near`
 * than the group allows, the members of a group apart from each other, heat sources nearer each other or the parts
 * they keep away from than the thermal rule says, a sensitive pin in the field of the noisy pins of other parts
 * (`emi.ts`), and a part of conviction between 0 and 1 away from where it was. Moves shift a part, turn it by 90°, or
 * swap two parts of one footprint. Then a legalizer moves each part that still overlaps to the nearest free place,
 * spiralling out from where it is. The placer never returns a placement that costs more than the one it started from.
 *
 * A part the caller names (`parts`) that has a place starts where it is; with no names, a free part starts at its
 * group's region, its `near` point or the board's centre.
 *
 * Deterministic for a seed. PURE: the parts and the model in, placements out.
 */
import type { Box, Pt } from "../core/geometry";
import { parseNear, type ConstraintModel, type EdgeName } from "./constraints";
import { emitterStrength, FIELD_R0, hasEmi } from "./emi";
import { courtyardAt, edgeTurn, flippedPart, inPolygon, overlapArea, padsAt, sidesOf, silkAt, type LayoutPart } from "./geometry";

/** A net of more pins than this is weighed by the moved part's pins only (see `partNetCost`). */
const BIG_NET = 16;
/** What a part free to sit on either side pays on the bottom (mm of wire). */
const BOTTOM_COST = 1;
/** Pads nearer than this (centre to centre, mm) make a part fine pitch (as the router's pin escapes, `route.ts`). */
const FINE_PITCH = 0.8;
/**
 * The room kept clear around a fine-pitch part (mm), past its routing channel, for its pins' escapes: each pin's track
 * leaves along its pad, and a wide net's via or a passive set against the row closes it (microfab EDA-20: R3 placed
 * 2 mm above the TMC2209's top row left BRB no way out).
 */
const ESCAPE_ROOM = 1;

export interface PlaceOptions {
  /** The random seed. @default 1 */
  seed?: number;
  /** Annealing moves per movable part. @default 1500 */
  movesPerPart?: number;
  /** The routing channel kept around each courtyard (mm). @default 0.6 */
  channel?: number;
  /** Positions snap to this grid (mm). @default 0.05 */
  snap?: number;
  /** The least gap between a courtyard and the board edge (mm). @default 0.5 */
  edgeGap?: number;
  /** Place only these parts (default: every part that is not fixed). */
  parts?: string[];
  /** Moves that shift a whole group of parts at once. @default true */
  groupMoves?: boolean;
}

export interface Placement {
  ref: string;
  x: number;
  y: number;
  rot: number;
  /** The side it sits on; another side than it had means the placer turned it over. */
  side: "top" | "bottom";
}

/**
 * The placer's cost and the measures it weighs: overlap and off-board area (mm²), net length (mm, by criticality), EMI
 * field, and the area of two parts' silkscreen over each other (mm²).
 */
export interface PlaceCost {
  total: number;
  wirelength: number;
  overlap: number;
  offBoard: number;
  emi: number;
  silk: number;
}

export interface PlaceResult {
  placements: Placement[];
  /** The parts that still overlap another part, or the edge, after the legalizer. */
  illegal: string[];
  /** The parts the legalizer placed only without their routing channel: legal, and a sign the channel is too wide. */
  cramped: string[];
  /** The cost where annealing started, and where it ended. */
  before: PlaceCost;
  after: PlaceCost;
  ms: number;
}

/** A small, fast, seeded generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Place the parts of `parts` that are free, inside `outline`, by `model`. */
export function placeParts(parts: LayoutPart[], outline: Box, model: ConstraintModel, opts: PlaceOptions = {}): PlaceResult {
  const t0 = Date.now();
  const random = rng(opts.seed ?? 1);
  const channel = opts.channel ?? 0.6;
  const snap = opts.snap ?? 0.05;
  const edgeGap = opts.edgeGap ?? 0.5;
  const area = { minX: outline.minX + edgeGap, minY: outline.minY + edgeGap, maxX: outline.maxX - edgeGap, maxY: outline.maxY - edgeGap };
  const only = opts.parts ? new Set(opts.parts) : null;
  const n = parts.length;
  const index = new Map(parts.map((p, i) => [p.ref, i]));
  const fixed = parts.map((p) => (only ? !only.has(p.ref) && p.placed : (model.conviction.get(p.ref) ?? 0) >= 1 && p.placed));
  const anchor = parts.map((p) => (p.placed ? { x: p.x, y: p.y, w: model.conviction.get(p.ref) ?? 0 } : null));
  const X = new Float64Array(n), Y = new Float64Array(n), R = new Float64Array(n);
  parts.forEach((p, i) => ((X[i] = p.x), (Y[i] = p.y), (R[i] = p.rot)));
  // Each part as it sits now: a part the placer turns over is its `flippedPart`.
  const cur = parts.slice();

  // ── nets: each pin by its part and pad ──
  const netPins = new Map<string, { part: number; pad: number }[]>();
  parts.forEach((p, i) => p.pads.forEach((pad, j) => pad.net && netPins.set(pad.net, [...(netPins.get(pad.net) ?? []), { part: i, pad: j }])));
  const netList = [...netPins.entries()].filter(([, pins]) => pins.length > 1);
  const netWeight = netList.map(([name, pins]) => {
    const rule = model.rules.get(name);
    const crit = rule?.criticality ?? 0.5;
    // A big net (ground, a supply) is reached from everywhere: it pulls less on each part.
    return (0.5 + crit) * (pins.length > 8 ? 4 / pins.length : 1);
  });
  const netsOfPart: number[][] = parts.map(() => []);
  netList.forEach(([, pins], ni) => new Set(pins.map((q) => q.part)).forEach((pi) => netsOfPart[pi]!.push(ni)));
  // A big net's cost is quadratic in its pins; a move changes it mostly through the moved part's own pins, so a move
  // weighs only those (each to the nearest pin of another part). A ground of 240 pins otherwise costs 58,000 distances
  // per move.
  const big = netList.map(([, pins]) => pins.length > BIG_NET);
  const pinsOfPartInNet = netList.map(([, pins]) => {
    const m = new Map<number, number[]>();
    pins.forEach((q, k) => m.set(q.part, [...(m.get(q.part) ?? []), k]));
    return m;
  });
  // Two courtyards collide only when they share a side of the board.
  const sides = parts.map((p) => sidesOf(p));
  const turnOver = (i: number) => ((cur[i] = flippedPart(cur[i]!)), (sides[i] = sidesOf(cur[i]!)));

  // ── groups, nearness, regions, heat, keep-outs ──
  const regionOf: (Box | null)[] = parts.map(() => null);
  const nearOf: ({ ref: number; pad: number | null; max: number } | null)[] = parts.map(() => null);
  const cohesive: number[][] = [];
  const sideOf: ("top" | "bottom" | "any" | null)[] = parts.map(() => null);
  const edgeRule: ({ edge: EdgeName; mating?: EdgeName } | null)[] = parts.map(() => null);
  const moveGroups: number[][] = [];
  for (const grp of model.groups) {
    const members = grp.parts.map((r) => index.get(r)).filter((i): i is number => i !== undefined);
    if (grp.region) for (const i of members) regionOf[i] = { minX: grp.region[0], minY: grp.region[1], maxX: grp.region[2], maxY: grp.region[3] };
    if (grp.near) {
      const t = parseNear(grp.near);
      const ti = t ? index.get(t.ref) : undefined;
      if (t && ti !== undefined) {
        const pad = t.pin ? parts[ti]!.pads.findIndex((p) => p.number === t.pin) : -1;
        for (const i of members) nearOf[i] = { ref: ti, pad: pad >= 0 ? pad : null, max: grp.maxDistance ?? 5 };
      }
    }
    if (!grp.region && !(grp.conviction && grp.conviction >= 1) && members.length > 1) cohesive.push(members);
    if (grp.side) for (const i of members) sideOf[i] = grp.side;
    if (grp.edge) for (const i of members) edgeRule[i] = { edge: grp.edge, ...(grp.mating ? { mating: grp.mating } : {}) };
    if (members.length > 1) moveGroups.push(members);
  }
  const groupsOf: number[][] = parts.map(() => []);
  cohesive.forEach((m, gi) => m.forEach((i) => groupsOf[i]!.push(gi)));
  const heat: { a: number; b: number; d: number }[] = [];
  for (const t of model.thermals) {
    const ps = t.parts.map((r) => index.get(r)).filter((i): i is number => i !== undefined);
    if (t.spacing) for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) heat.push({ a: ps[i]!, b: ps[j]!, d: t.spacing });
    if (t.awayFrom && t.distance) for (const a of ps) for (const r of t.awayFrom) { const b = index.get(r); if (b !== undefined) heat.push({ a, b, d: t.distance }); }
  }
  const heatOf: number[][] = parts.map(() => []);
  heat.forEach((h, hi) => (heatOf[h.a]!.push(hi), heatOf[h.b]!.push(hi)));
  const componentKeepouts = model.keepouts.filter((k) => !k.no || k.no.includes("component"));
  // EMI: each pair of a sensitive pin and a noisy pin of another part.
  const emiPairs: { s: { part: number; pad: number }; n: { part: number; pad: number }; strength: number }[] = [];
  if (hasEmi(model)) {
    const noisy: { part: number; pad: number; strength: number }[] = [];
    const sensitive: { part: number; pad: number }[] = [];
    parts.forEach((p, i) =>
      p.pads.forEach((pad, j) => {
        const rule = pad.net ? model.rules.get(pad.net) : undefined;
        if (rule?.kind === "noisy") noisy.push({ part: i, pad: j, strength: emitterStrength(rule) });
        else if (rule?.kind === "sensitive") sensitive.push({ part: i, pad: j });
      }),
    );
    for (const sp of sensitive) for (const np of noisy) if (np.part !== sp.part) emiPairs.push({ s: sp, n: np, strength: np.strength });
  }
  const emiOf: number[][] = parts.map(() => []);
  emiPairs.forEach((e, k) => {
    emiOf[e.s.part]!.push(k);
    emiOf[e.n.part]!.push(k);
  });

  // ── cost ──
  const w = model.weights;
  // The escape room is part of the routing channel: with no channel (the 3D view's autoplacement, whose courtyards carry
  // their own clearance) a part set close to a fine-pitch part, as a decoupling capacitor is, overlaps nothing.
  const room = parts.map((p) => (channel > 0 && p.pads.some((a, k) => p.pads.some((b, j) => j !== k && Math.hypot(a.local.x - b.local.x, a.local.y - b.local.y) < FINE_PITCH)) ? ESCAPE_ROOM : 0));
  // An edge part's box is not grown on its edge's side: its courtyard sits on the edge gap, its mating side out.
  const grown = (i: number, b: Box, h: number): Box => {
    const e = edgeRule[i]?.edge;
    return { minX: e === "left" ? b.minX : b.minX - h, minY: e === "top" ? b.minY : b.minY - h, maxX: e === "right" ? b.maxX : b.maxX + h, maxY: e === "bottom" ? b.maxY : b.maxY + h };
  };
  const boxOf = (i: number) => grown(i, courtyardAt(cur[i]!, X[i]!, Y[i]!, R[i]!), channel / 2 + room[i]!);
  const padPos = (i: number) => padsAt(cur[i]!, X[i]!, Y[i]!, R[i]!).map((p) => p.at);
  // An edge part's turn points its mating side out of the board (`edgeTurn`).
  /** Holds an edge part on its edge: its turn, and its courtyard's edge side on the edge gap. */
  const pin = (i: number) => {
    const rule = edgeRule[i];
    if (!rule || fixed[i]) return;
    R[i] = edgeTurn(cur[i]!, rule.edge, rule.mating);
    const b = courtyardAt(cur[i]!, 0, 0, R[i]!);
    if (rule.edge === "left") X[i] = round6(area.minX - b.minX);
    else if (rule.edge === "right") X[i] = round6(area.maxX - b.maxX);
    else if (rule.edge === "top") Y[i] = round6(area.minY - b.minY);
    else Y[i] = round6(area.maxY - b.maxY);
  };
  // A part whose group names its side is put on it; a part on the edge is held there.
  parts.forEach((p, i) => {
    const want = sideOf[i];
    if (!fixed[i] && (want === "top" || want === "bottom") && p.side !== want) turnOver(i);
    pin(i);
  });
  const pinCache: Pt[][] = parts.map((_, i) => padPos(i));
  const netCost = (ni: number) => {
    const pins = netList[ni]![1];
    let s = 0;
    for (let a = 0; a < pins.length; a++) {
      const pa = pinCache[pins[a]!.part]![pins[a]!.pad]!;
      let best = Infinity;
      for (let b = 0; b < pins.length; b++) {
        if (a === b || pins[a]!.part === pins[b]!.part) continue;
        const pb = pinCache[pins[b]!.part]![pins[b]!.pad]!;
        const d = Math.abs(pa.x - pb.x) + Math.abs(pa.y - pb.y);
        if (d < best) best = d;
      }
      if (best < Infinity) s += best;
    }
    return (s / 2) * netWeight[ni]! * w.wirelength;
  };
  /** A big net's cost as one part's pins see it: each to the nearest pin of another part. */
  const partNetCost = (ni: number, i: number) => {
    const pins = netList[ni]![1];
    let s = 0;
    for (const a of pinsOfPartInNet[ni]!.get(i) ?? []) {
      const pa = pinCache[i]![pins[a]!.pad]!;
      let best = Infinity;
      for (const q of pins) {
        if (q.part === i) continue;
        const pb = pinCache[q.part]![q.pad]!;
        const d = Math.abs(pa.x - pb.x) + Math.abs(pa.y - pb.y);
        if (d < best) best = d;
      }
      if (best < Infinity) s += best;
    }
    return s * netWeight[ni]! * w.wirelength;
  };
  const outside = (b: Box) =>
    Math.max(0, area.minX - b.minX) * (b.maxY - b.minY) + Math.max(0, b.maxX - area.maxX) * (b.maxY - b.minY) + Math.max(0, area.minY - b.minY) * (b.maxX - b.minX) + Math.max(0, b.maxY - area.maxY) * (b.maxX - b.minX);
  const regionMiss = (b: Box, r: Box) => Math.max(0, r.minX - b.minX) + Math.max(0, b.maxX - r.maxX) + Math.max(0, r.minY - b.minY) + Math.max(0, b.maxY - r.maxY);
  const centre = (i: number) => ({ x: X[i]!, y: Y[i]! });
  const nearPoint = (t: { ref: number; pad: number | null }) => (t.pad === null ? centre(t.ref) : pinCache[t.ref]![t.pad]!);
  /** How much farther than its group allows a part is from its `near` point: from its nearest pad, as the check measures. */
  const nearMissAt = (i: number, pins: Pt[]) => {
    const nr = nearOf[i];
    if (!nr) return 0;
    const p = nearPoint(nr);
    let d = Infinity;
    for (const q of pins) d = Math.min(d, Math.hypot(q.x - p.x, q.y - p.y));
    return d === Infinity ? 0 : Math.max(0, d - nr.max);
  };
  const keepoutHit = (b: Box) => {
    let s = 0;
    for (const k of componentKeepouts) {
      const xs = k.points.map((p) => p[0]), ys = k.points.map((p) => p[1]);
      const kb = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
      const a = overlapArea(b, kb);
      if (a > 0) s += a * (inPolygon({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, k.points) ? 2 : 1);
    }
    return s;
  };
  const emiTerm = (k: number) => {
    const e = emiPairs[k]!;
    const a = pinCache[e.s.part]![e.s.pad]!, b = pinCache[e.n.part]![e.n.pad]!;
    return e.strength / ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + FIELD_R0 * FIELD_R0);
  };
  const boxes: Box[] = parts.map((_, i) => boxOf(i));
  // A footprint's silkscreen may reach past its courtyard, so the courtyard's gap does not keep two drawings apart: KiCad
  // reports them over each other (`silk_overlap`), and so does the `silkscreen` check. The placer weighs them as it
  // weighs two courtyards, on the same side of the board; a drawing's box is coarse, so a part keeps the place its nets
  // and `near` want when the board is full, and the check names what is left.
  const silkBoxes: (Box | null)[] = parts.map((_, i) => silkAt(cur[i]!, X[i]!, Y[i]!, R[i]!));
  const silkOverlap = (i: number, j: number) => {
    const a = silkBoxes[i], b = silkBoxes[j];
    return a && b ? overlapArea(a, b) : 0;
  };
  /** Everything one part adds to the cost, apart from its nets. */
  const partCost = (i: number) => {
    const b = boxes[i]!;
    let s = 0;
    for (let j = 0; j < n; j++) if (j !== i && sides[i]! & sides[j]!) s += overlapArea(b, boxes[j]!) * w.overlap;
    // The silk term reads only the silk boxes, so a legal move's delta needs its own pairs: `localCost` counts a touched
    // part's whole share. Each pair is counted twice, as the courtyards' is.
    for (let j = 0; j < n; j++) if (j !== i && sides[i]! & sides[j]!) s += silkOverlap(i, j) * w.overlap;
    if (fixed[i]) return s;
    s += outside(b) * w.offBoard + keepoutHit(b) * w.keepout;
    if (regionOf[i]) s += regionMiss(b, regionOf[i]!) * w.region;
    s += nearMissAt(i, pinCache[i]!) * w.near;
    for (const gi of groupsOf[i]!) {
      const m = cohesive[gi]!;
      let mx = 0, my = 0;
      for (const j of m) (mx += X[j]!), (my += Y[j]!);
      mx /= m.length, my /= m.length;
      s += Math.hypot(X[i]! - mx, Y[i]! - my) * 0.3 * w.wirelength;
    }
    for (const hi of heatOf[i]!) {
      const h = heat[hi]!;
      const d = Math.hypot(X[h.a]! - X[h.b]!, Y[h.a]! - Y[h.b]!);
      if (d < h.d) s += (h.d - d) * w.thermal;
    }
    const a = anchor[i];
    if (a && a.w > 0) s += a.w * Math.hypot(X[i]! - a.x, Y[i]! - a.y) * 10;
    // A part free to sit on either side costs a little on the bottom (a second side to assemble): it turns over only
    // for a gain.
    if (sideOf[i] === "any" && cur[i]!.side === "bottom") s += BOTTOM_COST * w.wirelength;
    return s;
  };
  const totalCost = () => {
    let s = 0;
    for (let ni = 0; ni < netList.length; ni++) s += netCost(ni);
    for (let i = 0; i < n; i++) s += partCost(i);
    for (let k = 0; k < emiPairs.length; k++) s += emiTerm(k) * w.emi;
    return s;
  };
  const costNow = (): PlaceCost => {
    let wirelength = 0, overlap = 0, offBoard = 0, emi = 0, silk = 0;
    for (let ni = 0; ni < netList.length; ni++) wirelength += netCost(ni) / (w.wirelength || 1);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) if (sides[i]! & sides[j]!) (overlap += overlapArea(boxes[i]!, boxes[j]!)), (silk += silkOverlap(i, j));
      if (!fixed[i]) offBoard += outside(boxes[i]!);
    }
    for (let k = 0; k < emiPairs.length; k++) emi += emiTerm(k);
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return { total: r(totalCost()), wirelength: r(wirelength), overlap: r(overlap), offBoard: r(offBoard), emi: r(emi), silk: r(silk) };
  };

  // ── start: each free part at its region's centre, its near point, or the board's centre, with a little jitter ──
  const movable = parts.map((_, i) => i).filter((i) => !fixed[i]);
  for (const i of movable) {
    if (parts[i]!.placed && (anchor[i]?.w ?? 0) > 0) continue;
    if (parts[i]!.placed && only) continue;
    const r = regionOf[i];
    const nr = nearOf[i];
    const base = r ? { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 } : nr ? nearPoint(nr) : { x: (area.minX + area.maxX) / 2, y: (area.minY + area.maxY) / 2 };
    // Near its point, a part starts within its distance.
    const sx = r ? (r.maxX - r.minX) / 2 : nr ? Math.min(5, nr.max) : 5, sy = r ? (r.maxY - r.minY) / 2 : nr ? Math.min(5, nr.max) : 5;
    X[i] = base.x + (random() - 0.5) * sx;
    Y[i] = base.y + (random() - 0.5) * sy;
    R[i] = 0;
    pin(i);
    pinCache[i] = padPos(i);
    boxes[i] = boxOf(i);
    silkBoxes[i] = silkAt(cur[i]!, X[i]!, Y[i]!, R[i]!);
  }

  // ── anneal ──
  const start = { X: X.slice(), Y: Y.slice(), R: R.slice(), cur: cur.slice() };
  const before = costNow();
  const movesPerPart = opts.movesPerPart ?? 1500;
  const total = movable.length * movesPerPart;
  let cost = totalCost();
  const span = Math.max(area.maxX - area.minX, area.maxY - area.minY);
  let temp = Math.max(1, cost / Math.max(1, movable.length) / 4);
  const tEnd = 0.01;
  const alpha = total > 0 ? Math.pow(tEnd / temp, 1 / total) : 1;
  const sameShape = new Map<string, number[]>();
  for (const i of movable) {
    const key = parts[i]!.pads.map((p) => `${p.number}:${p.local.x},${p.local.y}`).join(";");
    sameShape.set(key, [...(sameShape.get(key) ?? []), i]);
  }
  const shapeOf = movable.map((i) => [...sameShape.values()].find((l) => l.includes(i))!);
  const localCost = (touched: number[]) => {
    const nets = new Set<number>();
    for (const i of touched) for (const ni of netsOfPart[i]!) nets.add(ni);
    let s = 0;
    for (const ni of nets) {
      if (!big[ni]) s += netCost(ni);
      else for (const i of touched) s += partNetCost(ni, i);
    }
    const pairs = new Set<number>();
    for (const i of touched) for (const k of emiOf[i]!) pairs.add(k);
    for (const k of pairs) s += emiTerm(k) * w.emi;
    // A part's overlaps count from both sides: count each touched part's once.
    for (const i of touched) s += partCost(i);
    // Cohesion and heat terms read the other members' places too; they move only with them, so the delta is exact
    // enough for annealing.
    return s;
  };
  // `near` is hard (microfab EDA-20): a move that takes a part out of its distance, or moves a part's `near` point so
  // that a part of its group leaves it, is never taken. A part out of its distance may move nearer by the cost.
  const nearDeps: number[][] = parts.map(() => []);
  nearOf.forEach((nr, j) => nr && nearDeps[nr.ref]!.push(j));
  const nearAffected = (touched: number[]) => [...new Set(touched.flatMap((i) => [i, ...nearDeps[i]!]))].filter((j) => nearOf[j]);
  const save = (i: number) => ({ i, x: X[i]!, y: Y[i]!, r: R[i]!, part: cur[i]!, side: sides[i]!, pins: pinCache[i]!, box: boxes[i]!, silk: silkBoxes[i]! });
  const restore = (s: ReturnType<typeof save>) => ((X[s.i] = s.x), (Y[s.i] = s.y), (R[s.i] = s.r), (cur[s.i] = s.part), (sides[s.i] = s.side), (pinCache[s.i] = s.pins), (boxes[s.i] = s.box), (silkBoxes[s.i] = s.silk));
  const apply = (i: number) => ((pinCache[i] = padPos(i)), (boxes[i] = boxOf(i)), (silkBoxes[i] = silkAt(cur[i]!, X[i]!, Y[i]!, R[i]!)));
  // A whole group shifts at once: a group of parts tied to each other moves toward its nets without first pulling
  // itself apart. Only the groups with two movable members or more; a group held on an edge slides only along it.
  const shiftable = (opts.groupMoves ?? true) ? moveGroups.map((m) => m.filter((i) => !fixed[i])).filter((m) => m.length > 1) : [];
  for (let m = 0; m < total && movable.length; m++) {
    const step = Math.max(0.25, span * Math.min(1, temp / (temp + 20)));
    if (shiftable.length && random() < 0.1) {
      const touched = shiftable[Math.floor(random() * shiftable.length)]!;
      const near = nearAffected(touched);
      const inside = near.map((q) => nearMissAt(q, pinCache[q]!) <= 1e-9);
      const before = localCost(touched);
      const saved = touched.map(save);
      const dx = (random() - 0.5) * 2 * step, dy = (random() - 0.5) * 2 * step;
      for (const t of touched) (X[t] = X[t]! + dx), (Y[t] = Y[t]! + dy), pin(t), apply(t);
      const leaves = near.some((q, k) => inside[k] && nearMissAt(q, pinCache[q]!) > 1e-9);
      const delta = leaves ? Infinity : localCost(touched) - before;
      if (!leaves && (delta <= 0 || random() < Math.exp(-delta / temp))) cost += delta;
      else for (const s of saved) restore(s);
      temp *= alpha;
      continue;
    }
    const k = Math.floor(random() * movable.length);
    const i = movable[k]!;
    const kind = random();
    // An edge part keeps its turn and its edge: it only slides along the edge, and swaps with no part.
    const peers = edgeRule[i] ? [] : shapeOf[k]!.filter((j) => j !== i && !edgeRule[j]);
    const j = kind < 0.1 && peers.length ? peers[Math.floor(random() * peers.length)]! : -1;
    const touched = j >= 0 ? [i, j] : [i];
    const near = nearAffected(touched);
    const inside = near.map((q) => nearMissAt(q, pinCache[q]!) <= 1e-9);
    const before = localCost(touched);
    const saved = touched.map(save);
    if (j >= 0) {
      [X[i], X[j]] = [X[j]!, X[i]!];
      [Y[i], Y[j]] = [Y[j]!, Y[i]!];
      [R[i], R[j]] = [R[j]!, R[i]!];
    } else if (kind < 0.25 && !edgeRule[i]) {
      // A part free to sit on either side turns over in some of its turns.
      if (sideOf[i] === "any" && random() < 0.4) turnOver(i);
      else R[i] = (R[i]! + (random() < 0.5 ? 90 : 270)) % 360;
    } else {
      X[i] = X[i]! + (random() - 0.5) * 2 * step;
      Y[i] = Y[i]! + (random() - 0.5) * 2 * step;
      pin(i);
    }
    for (const t of touched) apply(t);
    const leaves = near.some((q, k) => inside[k] && nearMissAt(q, pinCache[q]!) > 1e-9);
    const after = leaves ? Infinity : localCost(touched);
    const delta = after - before;
    if (!leaves && (delta <= 0 || random() < Math.exp(-delta / temp))) cost += delta;
    else for (const s of saved) restore(s);
    temp *= alpha;
  }

  // ── legalize: snap, then move each part that overlaps, or leaves the board, to the nearest free place ──
  const snapTo = (v: number) => Math.round(v / snap) * snap;
  for (const i of movable) {
    X[i] = round6(snapTo(X[i]!));
    Y[i] = round6(snapTo(Y[i]!));
    pin(i);
    apply(i);
  }
  /** Whether box `b` of part `i` clashes: off the board, in a keep-out, or over another part's box (`shrink`: less its channel). */
  const clashAt = (i: number, b: Box, shrink = 0) => {
    if (outside(b) > 1e-9 || keepoutHit(b) > 1e-9) return true;
    for (let j = 0; j < n; j++) {
      if (j === i || !(sides[i]! & sides[j]!)) continue;
      const o = boxes[j]!;
      if (overlapArea(b, shrink ? { minX: o.minX + shrink, minY: o.minY + shrink, maxX: o.maxX - shrink, maxY: o.maxY - shrink } : o) > 1e-9) return true;
    }
    return false;
  };
  const clash = (i: number) => clashAt(i, boxes[i]!);
  const illegal: string[] = [];
  const cramped: string[] = [];
  const bySize = [...movable].sort((a, b) => area2(boxes[b]!) - area2(boxes[a]!));
  const step = Math.max(snap, 0.25);
  // The spiral ends where every place it would try is off the board: a part that fits nowhere costs one sweep of the
  // board, not 400 rings of places off it.
  const rings = Math.min(400, Math.ceil((span + 10) / step));
  // A part whose courtyard is outside its group's region after annealing is moved into it too, when the region has a
  // free place (the region is a check, an error, not only a cost).
  // So is a part farther from its group's `near` point than the group allows (a hard constraint, microfab EDA-20): it
  // is moved to the nearest free place within the distance, searched from the point; where none is free it stays, and
  // the layout check names it.
  const astray = (i: number) => (!!regionOf[i] && regionMiss(courtyardAt(cur[i]!, X[i]!, Y[i]!, R[i]!), regionOf[i]!) > 1e-9) || nearMissAt(i, pinCache[i]!) > 1e-9;
  for (const i of bySize) {
    const clashing = clash(i);
    if (!clashing && !astray(i)) continue;
    const x0 = X[i]!, y0 = Y[i]!, r0 = R[i]!;
    const nr = nearOf[i];
    const from = nr && nearMissAt(i, pinCache[i]!) > 1e-9 ? nearPoint(nr) : { x: x0, y: y0 };
    // The rings that can hold a place within the distance: past them, a part that clashes takes any legal place.
    const cy = cur[i]!.courtyard;
    const nearRings = nr ? Math.min(120, Math.ceil((nr.max + Math.hypot(cy.maxX - cy.minX, cy.maxY - cy.minY)) / step) + 1) : 120;
    let found = false;
    // Only the courtyard is needed to try a place; the pads move once, to the place found.
    const tried = { x: x0, y: y0, r: r0 };
    /** The nearest free place out to ring `last`, its courtyard grown by `h`; within the part's distance while `keepNear`. */
    const search = (last: number, h: number, keepNear: boolean, shrink = 0) => {
      // An edge part keeps its turn and slides along its edge only.
      const e = edgeRule[i]?.edge;
      for (let ring = 1; ring < last; ring++)
        for (const rot of e ? [r0] : [r0, (r0 + 90) % 360, (r0 + 180) % 360, (r0 + 270) % 360])
          for (let k = -ring; k <= ring; k++)
            for (const [dx, dy] of (e ? (e === "left" || e === "right" ? [[0, -ring], [0, ring]] : [[-ring, 0], [ring, 0]]) : [[k, -ring], [k, ring], [-ring, k], [ring, k]]) as [number, number][]) {
              if (e && k !== 0) continue;
              const across = e === "left" || e === "right";
              const x = e && across ? X[i]! : round6(snapTo(from.x + dx * step)), y = e && !across ? Y[i]! : round6(snapTo(from.y + dy * step));
              const c = courtyardAt(cur[i]!, x, y, rot);
              const b = grown(i, c, h);
              const r = regionOf[i];
              // Inside its region when the region has room; anywhere legal after a wide search.
              if (r && ring < 120 && regionMiss(c, r) > 1e-9) continue;
              if (keepNear && nearMissAt(i, padsAt(cur[i]!, x, y, rot).map((p) => p.at)) > 1e-9) continue;
              if (!clashAt(i, b, shrink)) {
                Object.assign(tried, { x, y, r: rot });
                return true;
              }
            }
      return false;
    };
    // A part with a `near` takes a place within its distance first, with its routing channel and then without it (the
    // channel is room for copper; the distance is the designer's rule); only a part that clashes and has no place
    // within its distance takes any legal place. A legal part outside its region or its distance moves only into it.
    const within = Math.min(rings, nearRings);
    const h = channel / 2 + room[i]!;
    if (nr) found = search(within, h, true) || search(within, room[i]!, true, channel / 2) || (clashing && search(rings, h, false));
    else {
      found = search(clashing ? rings : within, h, false);
      // A part that clashes and has no place with its routing channel takes one without it (its escape room kept):
      // the channel is room for copper the router may not need, and a courtyard over another's is an error (the
      // Waterer board of 2026-11-08 kept C12 over Q1 on every attempt). It is `cramped`, so the loop narrows its channel.
      if (!found && clashing && search(rings, room[i]!, false, channel / 2)) {
        found = true;
        cramped.push(parts[i]!.ref);
      }
    }
    if (found) {
      X[i] = tried.x, Y[i] = tried.y, R[i] = tried.r;
      apply(i);
    }
    if (!found) {
      X[i] = x0, Y[i] = y0, R[i] = r0;
      apply(i);
      if (clashing) illegal.push(parts[i]!.ref);
    }
  }
  let after = costNow();
  // Nothing better than the start: the start stands.
  if (after.total > before.total) {
    for (const i of movable) (X[i] = start.X[i]!), (Y[i] = start.Y[i]!), (R[i] = start.R[i]!), (cur[i] = start.cur[i]!), (sides[i] = sidesOf(cur[i]!)), apply(i);
    after = before;
    illegal.splice(0, illegal.length, ...movable.filter(clash).map((i) => parts[i]!.ref));
    cramped.splice(0, cramped.length);
  }
  const placements = movable.map((i) => ({ ref: parts[i]!.ref, x: X[i]!, y: Y[i]!, rot: R[i]!, side: cur[i]!.side }));
  return { placements, illegal, cramped: cramped.filter((r) => !illegal.includes(r)), before, after, ms: Date.now() - t0 };
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const area2 = (b: Box) => (b.maxX - b.minX) * (b.maxY - b.minY);
