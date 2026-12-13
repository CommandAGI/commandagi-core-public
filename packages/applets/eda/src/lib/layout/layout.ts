/**
 * THE LAYOUT LOOP — place, route, check, repair, score; again with another seed, another routing channel or a finer
 * grid, until the board is clean or the budget is spent (docs/eda-layout.md § the loop).
 *
 * Each attempt is one step of the record the result returns: its seed, channel and grid, what it placed, what it
 * could not route, its DRC errors and its score, and how long each phase took. The best attempt (fewest unrouted
 * connections, then fewest DRC errors, then the lowest score) is the result. A step never claims more than its
 * measurements: `complete` is the router's answer, the DRC count is `drc.ts`'s with the model's net classes.
 *
 * An agent drives the same parts one at a time through the board's operations (`pcb_place_group`, `pcb_route_nets`,
 * `pcb_rip_up`, `pcb_layout_score`, `pcb_check_layout`, `pcb_constrain`); this loop is those steps in a fixed order.
 *
 * PURE: a circuit in, a circuit and its record out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { DocumentBoard } from "../model/board-view";
import { constraintModel, ruleOf, type ConstraintModel } from "./constraints";
import { layoutChecks, layoutEdgeClearance, layoutScore, measureLayout, type CheckVerdict, type LayoutScore, type Neck, LAYOUT_EDGE_CLEARANCE } from "./checks";
import { layoutParts, outlineOf } from "./geometry";
import type { LayoutOptions } from "./options";
import { placeParts, type PlaceResult } from "./place";
import { placeReferences } from "./silk";
import { planeLayers, routeBytesPerCell, routeGridSize, routeLayout, type UnroutedLink } from "./route";

export type { LayoutOptions };

export interface LayoutStep {
  /** An attempt places and routes; a polish routes each net again around the others (`improve`). */
  kind: "attempt" | "polish";
  attempt: number;
  /** A polish: the routes it kept. */
  accepted?: number;
  seed: number;
  channel: number;
  grid: number;
  placed: number;
  /** Parts the placer could not put in a free place. */
  illegal: string[];
  /** The parts placed only without their routing channel (`PlaceResult.cramped`). */
  cramped?: string[];
  /** Parts outside their group's `near` distance or region. */
  astray: string[];
  routed: number;
  unrouted: number;
  vias: number;
  length: number;
  drcErrors: number;
  /** Errors of the layout checks (DRC, courtyards, keep-outs, regions, near, width, length, vias, skew). */
  checkErrors: number;
  score: number;
  placeMs: number;
  routeMs: number;
}

/** The silkscreen pass's outcome (`silk.ts`): the reference texts it moved, and those it could not place. */
export interface SilkOutcome {
  moved: string[];
  /** The references left at fault: no free place for the text within 6 mm of its part, upright or turned. */
  stuck: string[];
}

export interface LayoutResult {
  graph: OpGraph;
  steps: LayoutStep[];
  /** The index of the step the result is. */
  best: number;
  complete: boolean;
  unrouted: UnroutedLink[];
  drcErrors: number;
  score: LayoutScore;
  checks: CheckVerdict[];
  /** Where a wide net is narrower than its width (its class's `minWidth`, or a pad's narrow side). */
  necks: Neck[];
  /** What the constraint model names that the circuit does not have. */
  problems: string[];
  /** The pours the loop made (`pour`, `pourNets`), each with its layer and whether that layer is a plane only. */
  poured?: PourPlan[];
  /** The best attempt's silkscreen pass; absent when it placed no part. */
  silk?: SilkOutcome;
}

interface Attempt {
  graph: OpGraph;
  step: LayoutStep;
  unrouted: UnroutedLink[];
  score: LayoutScore;
  checks: CheckVerdict[];
  necks: Neck[];
  silk?: SilkOutcome;
}

/** What a layout of this board will hold, read before it runs (a place with a memory limit decides by it). */
export interface LayoutSize {
  parts: number;
  pads: number;
  nets: number;
  /** The outline's box (mm²). */
  areaMm2: number;
  /** The finest grid the loop routes on (mm): half the pitch asked, where an attempt fails (the refine). */
  grid: number;
  /** The router's cells at that grid, its layers and its routing classes. */
  cells: number;
  layers: number;
  classes: number;
  /** The bytes of the router's typed arrays for one pass at that grid (`routeBytesPerCell` × cells). */
  routerBytes: number;
}

export function layoutSize(graph: OpGraph, opts: Pick<LayoutOptions, "grid" | "layers"> = {}): LayoutSize {
  // The refine pass routes on a grid of half the pitch, and that grid is the largest the loop holds.
  return routeSize(graph, { ...opts, grid: round((opts.grid ?? 0.25) / 2) });
}

/**
 * The size of one routing pass at exactly `grid` mm (the pitch `pcb_route_nets` routes on, 0.25 mm unless it is given).
 * The router's memory is its cells times its layers and classes (`routeBytesPerCell`): the number of nets sets its time.
 */
export function routeSize(graph: OpGraph, opts: { grid?: number; layers?: string[] } = {}): LayoutSize {
  const doc = new DocumentBoard(graph);
  const model = constraintModel(graph);
  const grid = opts.grid ?? 0.25;
  const size = routeGridSize(doc, model, { grid, ...(opts.layers?.length ? { layers: opts.layers } : {}) });
  const fps = doc.footprints();
  return {
    parts: fps.length,
    pads: fps.reduce((n, fp) => n + fp.pads.length, 0),
    nets: doc.nets().size,
    areaMm2: Math.round((size.box.maxX - size.box.minX) * (size.box.maxY - size.box.minY)),
    grid,
    cells: size.cells,
    layers: size.layers,
    classes: size.classes,
    routerBytes: size.cells * routeBytesPerCell(size.classes, size.layers),
  };
}

/** Lay out a circuit's board by its constraint model. */
export function layoutBoard(graph: OpGraph, opts: LayoutOptions = {}): LayoutResult {
  const run = layoutRun(graph, opts);
  let next = run.next();
  while (!next.done) next = run.next();
  return next.value;
}

/**
 * The same loop one step at a time: it yields after each attempt and each polish sweep, and stops with the best
 * board when the caller answers `true` (`run.next(true)`). A place whose clock stands still while code runs (a
 * Cloudflare Worker's, until it awaits) drives it with an await between steps, so the budget is measured there too.
 */
export function* layoutRun(graph: OpGraph, opts: LayoutOptions = {}): Generator<LayoutStep, LayoutResult, boolean | undefined> {
  const model = constraintModel(graph);
  const outline = outlineOf(graph);
  if (!outline) throw new Error("the board has no outline: give it width and height, or Edge.Cuts drawings");
  const attempts = opts.attempts ?? 8;
  const deadline = Date.now() + (opts.budgetMinutes ?? 10) * 60_000;
  const seed0 = opts.seed ?? 1;
  const channel0 = opts.channel ?? 0.6;
  const grid0 = opts.grid ?? 0.25;
  const mode = opts.place ?? "unplaced";
  const { plans: pours, problems: pourProblems } = pourPlans(graph, model, opts);
  // A plane on an inner layer (a pour the loop made, or a pour of the board's own over the whole outline) is a
  // plane, not a routing layer: no track cuts it, and the router's plane fan-out joins its pads through it.
  const planes = planeLayers(new DocumentBoard(graph), outline);
  const layers = opts.layers?.length ? opts.layers : new DocumentBoard(graph).copperLayers().filter((l) => !pours.some((p) => p.plane && p.layer === l) && !planes.includes(l));
  let best: Attempt | null = null;
  const steps: LayoutStep[] = [];
  // How many 0.25 mm steps the routing channel is wider than `channel0` (see `widenAfter`).
  let widen = 0;
  let stopped = false;
  // A placement whose routing fails on the grid is routed again on a grid of half the pitch: that keeps a fine-pitch
  // row on the grid (a 0.5 mm-pitch QFN's pads at 0.25 and 0.125 mm; at 0.2, every other pad falls between cells), and
  // it is the grid the microfab axis node's QFN escapes need (EDA-20).
  let refine: Attempt | null = null;
  for (let a = 0; a < attempts && !stopped; a++) {
    if (a > 0 && Date.now() > deadline) break;
    let attempt: Attempt;
    if (refine) {
      const placed = refine.step;
      attempt = runAttempt(refine.graph, model, outline, { pours, mode: "none", seed: placed.seed, channel: placed.channel, grid: round(grid0 / 2), layers, deadline, index: a });
      attempt.step = { ...attempt.step, placed: placed.placed, illegal: placed.illegal, ...(placed.cramped ? { cramped: placed.cramped } : {}) };
      // The graph it routes again is the placed one: its silkscreen pass stays the placing attempt's.
      if (refine.silk) attempt.silk = refine.silk;
      refine = null;
    } else {
      // With no part to place, the seed and the channel change nothing: the two grids are all there is to try.
      if (mode === "none" && a > 0) break;
      attempt = runAttempt(graph, model, outline, { pours, mode, seed: seed0 + a, channel: round(channel0 + 0.25 * widen), grid: grid0, layers, deadline, index: a });
      if (!isClean(attempt)) widen = widenAfter(widen, attempt);
      if (attempt.step.unrouted || attempt.step.drcErrors) refine = attempt;
    }
    steps.push(attempt.step);
    if (!best || better(attempt, best)) best = attempt;
    if (isClean(attempt) && !opts.improve) break;
    stopped = (yield attempt.step) === true;
  }
  let chosen = best!;
  // Keep improving a clean board: each net routed again around all the others, kept when the score falls.
  if (opts.improve && !stopped && isClean(chosen) && Date.now() < deadline) {
    chosen = yield* polish(chosen, model, { grid: chosen.step.grid, layers, deadline, index: steps.length });
    if (chosen.step.attempt === steps.length) steps.push(chosen.step);
  }
  return {
    graph: chosen.graph,
    steps,
    best: steps.indexOf(chosen.step),
    complete: chosen.step.unrouted === 0,
    unrouted: chosen.unrouted,
    drcErrors: chosen.step.drcErrors,
    score: chosen.score,
    checks: chosen.checks,
    necks: chosen.necks,
    problems: [...model.problems, ...pourProblems],
    ...(pours.length ? { poured: pours } : {}),
    ...(chosen.silk ? { silk: chosen.silk } : {}),
  };
}

/** The most the channel widens: 0.75 mm over the first attempt's. */
const MAX_WIDEN = 3;

/**
 * The channel's next width after a failed attempt (in 0.25 mm steps over the first). A wider channel is room for
 * copper, bought with room for parts. So it widens only when the parts fitted (no part without a free place, no
 * courtyard overlap) and the copper did not; when the parts did not fit, it narrows again. On the 38 × 28 mm hand
 * board a channel that widened after every failed attempt made every attempt after the third worse (more overlaps,
 * up to 96 open connections).
 */
function widenAfter(widen: number, a: { step: Pick<LayoutStep, "illegal" | "cramped" | "unrouted" | "drcErrors">; checks: CheckVerdict[] }): number {
  const crowded = a.step.illegal.length > 0 || (a.step.cramped?.length ?? 0) > 0 || a.checks.some((c) => c.check === "courtyard" && !c.pass);
  if (crowded) return Math.max(0, widen - 1);
  if (a.step.unrouted > 0 || a.step.drcErrors > 0) return Math.min(MAX_WIDEN, widen + 1);
  return widen;
}

const isClean = (a: Attempt) => a.step.unrouted === 0 && a.step.checkErrors === 0 && a.step.drcErrors === 0;
const errorsOf = (checks: CheckVerdict[]) => checks.filter((c) => c.severity === "error" && c.check !== "routed" && c.check !== "placed").reduce((n, c) => n + c.findings.length, 0);

/**
 * POLISH a clean board: route each net again with every other net's copper an obstacle (the longest nets first),
 * and keep the new copper when the board stays clean and its score falls; sweep again while a sweep improved it,
 * until the deadline. The result is a step of its own (`kind: "polish"`, `accepted` the routes kept).
 */
function* polish(start: Attempt, model: ConstraintModel, o: { grid: number; layers: string[]; deadline: number; index: number }): Generator<LayoutStep, Attempt, boolean | undefined> {
  const t0 = Date.now();
  let current = start;
  let accepted = 0;
  for (let sweep = true; sweep && Date.now() < o.deadline; ) {
    if (accepted && (yield current.step) === true) break;
    sweep = false;
    const doc0 = new DocumentBoard(current.graph);
    const lengths = measureLayout(current.graph, doc0, model).netLength;
    for (const [net] of [...lengths].sort((a, b) => b[1] - a[1])) {
      if (Date.now() > o.deadline) break;
      const doc = new DocumentBoard(current.graph);
      const routed = routeLayout(doc, model, { grid: o.grid, layers: o.layers, edgeClearance: layoutEdgeClearance(model), nets: [net], ripUp: true, rounds: 0 });
      if (!routed.complete) continue;
      const m = measureLayout(doc.graph, doc, model);
      const score = layoutScore(m, model);
      const checks = layoutChecks(m);
      const drcErrors = m.drc.filter((d) => d.severity === "error").length;
      if (m.unrouted.length || drcErrors || errorsOf(checks) || score.total >= current.score.total - 1e-6) continue;
      current = { ...current, graph: doc.graph, unrouted: [], score, checks, necks: m.necks, step: { ...current.step, vias: m.viaCount, length: m.totalLength, score: score.total } };
      accepted++;
      sweep = true;
    }
  }
  if (!accepted) return start;
  return { ...current, step: { ...current.step, kind: "polish", attempt: o.index, accepted, placeMs: 0, routeMs: Date.now() - t0 } };
}

/** The place constraints a layout may not trade for routing: parts outside their group's `near` distance or region. */
const placeErrors = (a: Attempt) => a.checks.filter((c) => c.severity === "error" && (c.check === "near" || c.check === "region")).reduce((n, c) => n + c.findings.length, 0);

/**
 * The better attempt: fewer parts out of their place constraints first (they are hard: microfab EDA-20, the best-routed
 * axis node broke `near` 11 times), then fewer open connections, check errors and DRC errors, then the lower score.
 */
function better(a: Attempt, b: Attempt): boolean {
  const key = (x: Attempt) => [placeErrors(x), x.step.unrouted, x.step.checkErrors, x.step.drcErrors, x.score.total];
  const ka = key(a), kb = key(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! < kb[i]!;
  return false;
}

function runAttempt(
  graph: OpGraph,
  model: ConstraintModel,
  outline: NonNullable<ReturnType<typeof outlineOf>>,
  o: { pours: PourPlan[]; mode: "unplaced" | "all" | "none"; seed: number; channel: number; grid: number; layers: string[]; deadline: number; index: number },
): Attempt {
  let g = graph;
  let placed: PlaceResult | null = null;
  let silk: SilkOutcome | null = null;
  const t0 = Date.now();
  if (o.mode !== "none") {
    const parts = layoutParts(g);
    const free = o.mode === "all" ? undefined : parts.filter((p) => !p.placed).map((p) => p.ref);
    if (!free || free.length) {
      placed = placeParts(parts, outline, model, { seed: o.seed, channel: o.channel, edgeGap: LAYOUT_EDGE_CLEARANCE, ...(free ? { parts: free } : {}) });
      g = applyPlacements(g, parts, placed);
      // The reference texts off copper, off each other and on the board (silk.ts): a fixed part's too, since its
      // neighbours have moved.
      const references = placeReferences(g);
      g = references.graph;
      silk = { moved: [...new Set(references.moved.map((m) => m.ref))], stuck: references.stuck };
    }
  }
  const t1 = Date.now();
  let doc = new DocumentBoard(g);
  for (const plan of o.pours) pourOne(doc, model, outline, plan);
  const routed = routeLayout(doc, model, { grid: o.grid, layers: o.layers, edgeClearance: layoutEdgeClearance(model), ripUp: true, deadline: o.deadline });
  // Local repair: an open connection is usually one pin boxed in by its neighbours' copper (a fine-pitch part's
  // fan-out). The open nets and every net with copper near their ends are ripped up and negotiate again, with all
  // other copper fixed; the result is kept only when fewer connections stay open.
  let open = routed.unrouted;
  for (let pass = 0; pass < 4 && open.length && Date.now() < o.deadline; pass++) {
    const nets = netsNear(doc, open, 1.5);
    const trial = new DocumentBoard(doc.graph);
    const again = routeLayout(trial, model, { grid: o.grid, layers: o.layers, edgeClearance: layoutEdgeClearance(model), nets, ripUp: true, deadline: o.deadline });
    const left = [...open.filter((u) => !nets.includes(u.net)), ...again.unrouted];
    if (left.length >= open.length) break;
    doc = trial;
    open = left;
  }
  // Repair: a net the design rule check finds a fault on is routed again, strictly, around everything else.
  let m = measureLayout(doc.graph, doc, model);
  const faulty = faultyNets(doc, m.drc);
  let unrouted = open;
  if (faulty.length) {
    const again = routeLayout(doc, model, { grid: o.grid, layers: o.layers, edgeClearance: layoutEdgeClearance(model), nets: faulty, ripUp: true, rounds: 0 });
    unrouted = [...unrouted.filter((u) => !faulty.includes(u.net)), ...again.unrouted];
    m = measureLayout(doc.graph, doc, model);
  }
  const t2 = Date.now();
  const score = layoutScore(m, model);
  const checks = layoutChecks(m);
  const checkErrors = errorsOf(checks);
  return {
    graph: doc.graph,
    unrouted,
    score,
    checks,
    necks: m.necks,
    ...(silk ? { silk } : {}),
    step: {
      kind: "attempt",
      attempt: o.index,
      seed: o.seed,
      channel: o.channel,
      grid: o.grid,
      placed: placed?.placements.length ?? 0,
      illegal: placed?.illegal ?? [],
      ...(placed?.cramped?.length ? { cramped: placed.cramped } : {}),
      astray: [...new Set(checks.filter((c) => c.check === "near" || c.check === "region").flatMap((c) => c.findings.map((f) => f.ref!)))],
      routed: routed.routed.length,
      unrouted: m.unrouted.length,
      vias: m.viaCount,
      length: m.totalLength,
      drcErrors: m.drc.filter((d) => d.severity === "error").length,
      checkErrors,
      score: score.total,
      placeMs: t1 - t0,
      routeMs: t2 - t1,
    },
  };
}

/** A pour the loop makes: its net, its layer, and whether that layer is a plane only (not routed on). */
export interface PourPlan {
  net: string;
  layer: string;
  plane: boolean;
  /** The vias in parallel each pad joins it by, when the net's class states a `current` (`viasForCurrent`). */
  vias?: number;
}

/** A plan's vias per pad: the net's current over what one barrel carries, and one when it states none. */
const planVias = (model: ConstraintModel, net: string) => ruleOf(model, net).viasForCurrent;

/**
 * WHAT THE LOOP POURS (`pour`, `pourNets`), each pour on a layer no other pour is on. The ground plane: the net of a
 * `kind: "ground"` class with the most pads, when no pour of it is on the board. Then each net the caller names, when
 * no pour of it is on the board and it has two pads or more. On a board of four or more copper layers a pour is on
 * the first inner layer no pour is on, and that layer is not routed on (the router's plane fan-out gives each pad of
 * the net a via into it); on two layers it is the layer no pour is on, routed on too (a track there cuts the pour, and
 * the router joins what it cut). A net with no free layer, no such net, or fewer than two pads is a sentence in
 * `problems`.
 */
export function pourPlans(graph: OpGraph, model: ConstraintModel, opts: Pick<LayoutOptions, "pour" | "pourNets">): { plans: PourPlan[]; problems: string[] } {
  const doc = new DocumentBoard(graph);
  const copper = doc.copperLayers();
  const zones = doc.zones();
  const taken = new Set(zones.flatMap((z) => z.layers));
  const plane = copper.length >= 4;
  const free = () => (plane ? copper.slice(1, -1).find((l) => !taken.has(l)) : copper.slice(1).find((l) => !taken.has(l)));
  const plans: PourPlan[] = [];
  const problems: string[] = [];
  const pads = new Map<number, number>();
  for (const fp of doc.footprints()) for (const p of fp.pads) if (p.net) pads.set(p.net, (pads.get(p.net) ?? 0) + 1);
  if ((opts.pour ?? "ground") === "ground") {
    const ground = groundPlan(doc, model, pads, taken);
    if (ground) {
      plans.push(ground);
      taken.add(ground.layer);
    }
  }
  for (const net of opts.pourNets ?? []) {
    const code = [...doc.nets()].find(([, n]) => n === net)?.[0];
    if (code === undefined) {
      problems.push(`<pour> of ${net}: the circuit has no such net`);
      continue;
    }
    if (zones.some((z) => z.net === code)) continue;
    const n = pads.get(code) ?? 0;
    if (n < 2) {
      problems.push(`<pour> of ${net}: it has ${n === 1 ? "one pad" : "no pads"}, and a pour joins two pads or more`);
      continue;
    }
    const layer = free();
    if (!layer) {
      problems.push(`<pour> of ${net}: every copper layer that could hold it holds a pour already`);
      continue;
    }
    const vias = planVias(model, net);
    plans.push({ net, layer, plane, ...(vias !== undefined ? { vias } : {}) });
    taken.add(layer);
  }
  return { plans, problems };
}

/**
 * THE GROUND PLANE A LAYOUT POURS, when the board has none: the net of a `kind: "ground"` class with the most pads.
 * Null: no ground net, one pour of it already, or no free layer.
 */
function groundPlan(doc: DocumentBoard, model: ConstraintModel, pads: ReadonlyMap<number, number>, taken: ReadonlySet<string>): PourPlan | null {
  const copper = doc.copperLayers();
  if (copper.length < 2) return null;
  let best: { net: string; code: number; pads: number } | null = null;
  for (const [code, net] of doc.nets()) {
    const n = pads.get(code) ?? 0;
    if (net && n >= 2 && ruleOf(model, net).kind === "ground" && (!best || n > best.pads)) best = { net, code, pads: n };
  }
  if (!best) return null;
  if (doc.zones().some((z) => z.net === best!.code)) return null;
  const plane = copper.length >= 4;
  const layer = plane ? copper.slice(1, -1).find((l) => !taken.has(l)) : copper.slice(1).find((l) => !taken.has(l));
  const vias = planVias(model, best.net);
  return layer ? { net: best.net, layer, plane, ...(vias !== undefined ? { vias } : {}) } : null;
}

/** Pour the plan's net over the outline, unless the board has a pour of the net already. */
function pourOne(doc: DocumentBoard, model: ConstraintModel, outline: NonNullable<ReturnType<typeof outlineOf>>, plan: PourPlan): void {
  const code = [...doc.nets()].find(([, n]) => n === plan.net)?.[0];
  if (!code || doc.zones().some((z) => z.net === code)) return;
  const { minX, minY, maxX, maxY } = outline;
  const corners = [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
  doc.addPour(corners, [plan.layer], code, { clearance: ruleOf(model, plan.net).clearance });
}

/** The placements written onto the circuit's parts (their node ids). */
export function applyPlacements(graph: OpGraph, parts: { ref: string; id: string; side?: "top" | "bottom" }[], placed: PlaceResult): OpGraph {
  const doc = new DocumentBoard(graph);
  const byRef = new Map(parts.map((p) => [p.ref, p]));
  for (const p of placed.placements) {
    const part = byRef.get(p.ref)!;
    // A part the placer turned over is flipped as KiCad flips one (its angle negated): placed at the negated angle
    // first, it lands at the placer's.
    if (p.side !== (part.side ?? "top")) {
      doc.setFootprintPlacement(part.id, p.x, p.y, (360 - p.rot) % 360);
      doc.flipFootprint(part.id);
    } else doc.setFootprintPlacement(part.id, p.x, p.y, p.rot);
  }
  return doc.graph;
}

/** The open connections' nets, and the nets with a pad, a track or a via within `r` (mm) of an open connection's end. */
function netsNear(doc: DocumentBoard, open: UnroutedLink[], r: number): string[] {
  const pads = doc.footprints().flatMap((f) => f.pads.map((p) => ({ key: `${f.ref}.${p.number}`, p })));
  const ends = open.flatMap((u) => [u.from, u.to]).flatMap((k) => pads.filter((x) => x.key === k).map((x) => x.p.at));
  const near = (q: { x: number; y: number }) => ends.some((e) => Math.hypot(e.x - q.x, e.y - q.y) < r);
  const out = new Set(open.map((u) => u.net));
  for (const { p } of pads) if (p.net && near(p.at)) out.add(doc.netName(p.net));
  for (const t of doc.tracks()) if (t.net && t.points.some(near)) out.add(doc.netName(t.net));
  for (const v of doc.vias()) if (v.net && near(v.at)) out.add(doc.netName(v.net));
  return [...out].filter(Boolean);
}

/** The nets the copper of a DRC violation is on. */
function faultyNets(doc: DocumentBoard, drc: { nodes?: string[] }[]): string[] {
  const netOfNode = new Map<string, string>();
  for (const t of doc.tracks()) netOfNode.set(t.node, doc.netName(t.net));
  for (const v of doc.vias()) netOfNode.set(v.node, doc.netName(v.net));
  const out = new Set<string>();
  for (const d of drc) for (const n of d.nodes ?? []) {
    const net = netOfNode.get(n);
    if (net) out.add(net);
  }
  return [...out];
}

const round = (v: number) => Math.round(v * 1000) / 1000;
