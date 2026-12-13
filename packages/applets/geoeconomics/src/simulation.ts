/**
 * **A geo trial ADVANCES — on the one simulation engine.**
 *
 * Geo is a simulator of PLACES: a trial selects a set of them at some scale, engages dynamics over them (a conserved
 * flow ledger, a Leontief requirements solve, a network game), advances them in time, and the signals that fall out
 * — throughput, output requirements, equilibrium effort — are what you came to look at.
 *
 * ## One format, one engine (docs/wave-g.md, owner decision 4 at the wave-G finish)
 *
 * The trial's stage plan (`geoStageGraph` → `stagePlan`) is compiled here into ONE `.sim.json` scene of the one
 * simulation format (docs/formats.md § simulations, entities) and stepped by the one engine
 * (`packages/runtime/adapters/sim-engine.js`). Geo's own stage runtime and its solver classes are gone; their
 * arithmetic is the format's `ledger`, `leontief` and `game` systems (`packages/domain/world/sim-entities.js`):
 *
 *   • every executing STAGE is one system over its own entities — `s<i>_<j>` is node `j` of stage `i`'s network
 *     (labelled with its member id, `nation:US`), `s<i>_b<k>` its boundary accounts — and its network's edges are
 *     relations of kind `s<i>`. A stage keeps its own entities because two stages over the same members read
 *     different things: the plan can deliver a restriction to `flow@nation` and not to `impact@nation`.
 *   • THE COUPLING BUS is gone too: an exchange the plan declared is an equation of the reading stage's entity over
 *     what that entity SEES — the publishing stage's value for the paired member, times the link's gain, combined
 *     under the link's law (`estimate`: a precision-weighted mean, `transfer`: a sum). A ledger's or a Leontief
 *     stage's `restriction` is the declared one compounded with the delivered one, `1 − (1 − d)(1 − c)`; a game's
 *     `stake` is the declared stake times `1 − supply loss`. Which links deliver, and between which stages, is
 *     decided from the plan exactly as the old runtime did (ends by rung, lineage fan-in refused).
 *   • ONE STEP IS ONE RATE PERIOD: the engine runs at 1 Hz and each ledger's `period` is its network's
 *     `rateUnitSeconds` over the trial's step, so one step moves one period's worth of flow whatever the denominator.
 *
 * Timing is the old bus's: a stage reads what the others published on the previous step. One difference, stated:
 * the engine solves a `leontief` and a `game` at step 0 too, so the first exchange already carries an equilibrium
 * where the old runtime delivered nothing on step 1.
 *
 * ## What comes out
 *
 * {@link GeoSimFrame}: the per-member value of every quantity the live stages computed, each carrying the stage that
 * produced it and that system's own `semantics` string. Everything downstream — the readouts, Compare, the tile's
 * map, its chart, its table — is a projection of this one frame. A stage that is DECLARED AND NOT EXECUTING is a
 * first-class part of the frame, never an absence.
 *
 * Pure and deterministic: no clock, no `Math.random`, no DOM, no I/O.
 */
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { SEMANTICS } from "@commandagi/world/sim-entities.js";
import type { SimScene } from "@commandagi/world/sim.js";
import {
  commonChain,
  indexOfScale,
  stagePlan,
  type CouplingLink,
  type ScaleLevel,
  type SolverStage,
  type StagePlan,
} from "@commandagi/document/stage";
import { GEO_STAGE_CHANNELS, geoStageGraph, type GeoGraphOptions } from "./stageGraph";
import type { GeoFlowNetwork, GeoSolverKind, GeoSolverParams } from "./flowNetwork";

/**
 * The `periodLabel` a trial carries when its project declared NO rate denominator — a sentinel, not a
 * unit symbol, and the one value surfaces are allowed to recognise and suppress.
 */
const UNNAMED_PERIOD = "period";

/**
 * WHY a stage is in the state it is in, as a CODE plus arguments — never as a sentence.
 *
 * This module is pure and has no translator, and the sentence a reader sees is a catalog message
 * (`app.geo.simulation.stage.*`) worded at the one render site that has one. It is the shape
 * `app/cloud/lib/plan.ts` uses for exactly the same reason: prose built in a library is invisible to
 * the extractor, so it is English forever and nothing reports that it is.
 *
 * `solver` arrives as the family ID (`flow`), not its word — the render site looks the word up in the
 * same table the stage graph's own nodes are named from, so a stage cannot be called two things.
 */
export type GeoStageReason =
  /** The plan itself could not satisfy this stage. `error` is the compiler's own text. */
  | { code: "unsatisfiable"; error: string }
  | { code: "executing"; steps: number; period: string }
  | { code: "noStageParams"; solver: string }
  | { code: "nothingToDo"; solver: string }
  | { code: "noMembers" }
  | { code: "noFactory"; solver: string }
  | { code: "noInstance" }
  | { code: "phaseDisabled" }
  | { code: "drivenNatively" }
  /** Declared, and the scheduler reported no reason at all. */
  | { code: "declared" };

/** Every sentence a stage's state can be. The catalog mirrors it under `app.geo.simulation.stage`. */
export type GeoStageReasonCode = GeoStageReason["code"];

/** Whether a stage is running, and — when it is not — the code that says why. */
export interface GeoStageStatus {
  /** The stage node's id — `<dynamic>@<rung>`, because a family now runs once per rung it names. */
  id: string;
  solver: string;
  /** Already worded: the plan carries the label `geoStageGraph` was handed for this node. */
  label: string;
  /** The rung this stage governs, or `"mixed"` if one ever spanned two (which the graph prevents). */
  level: string;
  executing: boolean;
  /** Never absent. One statement, in the user's terms, not the scheduler's. */
  reason: GeoStageReason;
}

/**
 * Whether a DECLARED exchange is actually moving anything — the other half of an honest account.
 *
 * A stage that is declared and not executing is already reported; a coupling that is declared and not
 * DELIVERING was not, and it is exactly as silent: the graph draws a link between two stages, both stages
 * run, and the only visible difference between "the exchange happened" and "the link was unresolvable" is
 * a number that never moved. The cross-rung `bloc → nation` link is in this state by construction — see
 * the doc comment on `geoStageGraph` — so it has to be visible rather than inferred from an absence.
 */
/**
 * WHY an exchange is or is not delivering — a CODE plus arguments, for the reason
 * {@link GeoStageReason} is one.
 *
 * `quantity` is the quantity ID (`supply-loss`), worded at the render site from the same table the
 * graph's own `couple` nodes are named from. `across` is a COUNT and reaches an ICU plural there.
 */
export type GeoCouplingReason =
  | { code: "exchanging"; quantity: string; members: number }
  | { code: "ambiguousLineage"; quantity: string; across: number }
  | { code: "tooFewGoverningAcross"; quantity: string; across: number }
  | { code: "tooFewGoverning" }
  | { code: "mixedScale" }
  | { code: "crossLadder" }
  | { code: "endsNotLive" }
  /** A drop the runtime named and this module has no sentence for. `reason` is the machine token. */
  | { code: "dropped"; reason: string };

/** Every sentence a coupling's state can be — mirrored under `app.geo.simulation.coupling`. */
export type GeoCouplingReasonCode = GeoCouplingReason["code"];

export interface GeoCouplingStatus {
  id: string;
  quantity: string;
  delivering: boolean;
  /** Never absent. What is exchanged, or why nothing is. */
  reason: GeoCouplingReason;
}

/**
 * One quantity, for every member the stage that produced it governs.
 *
 * `semantics` rides on the signal rather than being looked up later because it is the sentence that keeps
 * the number honest — `structural-leontief-requirements` is not a forecast, and a surface that has the
 * value but not that string will eventually present it as one.
 */
export interface GeoSimSignal {
  /** Stable across steps: `<stageId>:<quantity>`. */
  id: string;
  stageId: string;
  solver: string;
  /**
   * WHICH quantity this is — an id, not a word. The word is `app.geo.series.quantities.<quantity>`,
   * resolved by the render site and handed to `lib/series.ts` in its copy bag, so the readout, the
   * chart column and the table heading cannot call one number three things.
   */
  quantity: GeoSignalQuantity;
  unit: string;
  semantics: string;
  /**
   * The one quantity of this stage worth putting on a map.
   *
   * A stage publishes several quantities and a choropleth can draw one; stacking four full-world fills on
   * one globe shows the last one and hides the rest, which is worse than choosing. Every signal still
   * reaches the chart, the table, the readouts and Compare — this only decides what the MAP encodes.
   */
  headline: boolean;
  /** Bundle member id (`nation:US`) → value. Use `geoEntityIdOf` to reach the map's entity id. */
  values: Record<string, number>;
}

/** Everything one trial's simulation says at one instant. */
export interface GeoSimFrame {
  /** Steps advanced since the trial was built. */
  step: number;
  /** Elapsed model time, in rate periods. */
  periods: number;
  /** What one period is called ("d", "yr", or "period" when the project declared none). */
  periodLabel: string;
  /** Every stage the plan compiled, running or not. */
  stages: GeoStageStatus[];
  /** Every exchange the plan compiled, delivering or not. */
  couplings: GeoCouplingStatus[];
  signals: GeoSimSignal[];
}

/** What each scheduler skip reason means for a geo trial, as a code the render site words. */
function stageReason(reason: StageSkipReason, solver: string): GeoStageReason {
  switch (reason) {
    case "no-stage-params":
      return { code: "noStageParams", solver };
    case "nothing-to-do":
      return { code: "nothingToDo", solver };
    case "no-members":
      return { code: "noMembers" };
    case "no-factory":
      return { code: "noFactory", solver };
  }
}

/**
 * What a DROPPED coupling means for a geo trial.
 *
 * A CROSS-RUNG link no longer lands here: `StageRuntime` resolves ends over the union of `members` and
 * both halves of every `across` pair, so a bloc↔nation exchange matched only by the aggregate's lineage
 * now resolves and fans out. What remains is the case this was always for — two stages with genuinely
 * nothing in common — plus `ambiguous-lineage`, which is a REFUSAL rather than a shortfall and must read
 * as one: the runtime can order the two rungs, and is declining to invent the arithmetic that would
 * combine many members into one.
 *
 * `too-few-governing` splits into two codes rather than one message with a zero branch, because the two
 * say different things: lineage matched and neither end governs anything, versus nothing matched at all.
 */
function couplingReason(reason: string, quantity: string, across: number): GeoCouplingReason {
  switch (reason) {
    case "ambiguous-lineage":
      return { code: "ambiguousLineage", quantity, across };
    case "too-few-governing":
      return across > 0
        ? { code: "tooFewGoverningAcross", quantity, across }
        : { code: "tooFewGoverning" };
    case "mixed-scale":
      return { code: "mixedScale" };
    case "cross-ladder":
      return { code: "crossLadder" };
    case "ends-not-live":
      return { code: "endsNotLive" };
    default:
      return { code: "dropped", reason };
  }
}

/**
 * Every quantity a geo solver publishes.
 *
 * A closed union rather than `string`, so {@link GeoSeriesCopy.quantities} in `lib/series.ts` is keyed
 * by exactly these and a quantity added to {@link SIGNALS} without a word does not compile.
 */
export type GeoSignalQuantity =
  | "inflow"
  | "outflow"
  | "stock"
  | "withheld"
  | "output"
  | "finalDemand"
  | "effort"
  | "stake";

/** How each solver's observation payload becomes signals — the ONE place a number gets a unit. */
interface SignalSpec {
  quantity: GeoSignalQuantity;
  /**
   * How this quantity is denominated.
   *
   *   • `"unit"` — the network's own unit, VERBATIM. A route dataset's `units` string already carries the
   *     rate's denominator ("mb/d"), so appending another one produces "mb/d/d".
   *   • `"accumulated"` — the unit integrated over time, so its denominator cancels: `unit·period`.
   *   • anything else — a literal, for the dimensionless quantities.
   */
  unit: "unit" | "accumulated" | string;
  /** Exactly one per family: the quantity a map of this stage encodes. */
  headline?: true;
}

const SIGNALS: Record<GeoSolverKind, { collection: string; specs: SignalSpec[] }> = {
  flow: {
    collection: "nodes",
    // Inflow is the headline: it is the throughput a place is receiving under the trial's restrictions,
    // which is what a stock-and-flow ledger over a real trade table is asked. `stock` is the integrated
    // net balance, and on a project that declared no opening stocks it reads as a cumulative surplus.
    specs: [
      { quantity: "inflow", unit: "unit", headline: true },
      { quantity: "outflow", unit: "unit" },
      { quantity: "stock", unit: "accumulated" },
      { quantity: "withheld", unit: "fraction" },
    ],
  },
  impact: {
    collection: "nodes",
    specs: [
      { quantity: "output", unit: "unit", headline: true },
      { quantity: "finalDemand", unit: "unit" },
    ],
  },
  game: {
    collection: "players",
    specs: [
      { quantity: "effort", unit: "index", headline: true },
      { quantity: "stake", unit: "index" },
    ],
  },
};

function isGeoSolverKind(kind: string): kind is GeoSolverKind {
  return kind === "flow" || kind === "impact" || kind === "game";
}


// ── Compiling a plan into one scene ──────────────────────────────────────────────────────────────────

/** Why a stage is not stepped (the tokens the old scheduler used, worded by {@link stageReason}). */
export type StageSkipReason = "no-factory" | "nothing-to-do" | "no-stage-params" | "no-members";
/** Why a coupling the plan declared moves no values. */
export type DroppedCouplingReason =
  | "ends-not-live"
  | "cross-ladder"
  | "mixed-scale"
  | "ambiguous-lineage"
  | "too-few-governing";

/** Each geo family is one system kind of the format. */
const KIND: Record<GeoSolverKind, "ledger" | "leontief" | "game"> = {
  flow: "ledger",
  impact: "leontief",
  game: "game",
};
/** What each family's system records per member, by the frame's quantity names. */
const QUANTITY_OF: Record<GeoSignalQuantity, string> = {
  inflow: "inflow",
  outflow: "outflow",
  stock: "stock",
  withheld: "withheld",
  output: "output",
  finalDemand: "demand",
  effort: "effort",
  stake: "stake",
};
/** The entity type a rung's member is. */
const TYPE_OF_LEVEL: Record<string, string> = {
  bloc: "bloc",
  nation: "state",
  region: "region",
  agency: "agency",
  firm: "firm",
  household: "household",
  individual: "person",
};

const clamp01 = (v: number | undefined): number =>
  v === undefined || !Number.isFinite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v;
const num = (v: number): string => (Number.isFinite(v) ? String(v) : "0");

interface LiveStage {
  index: number;
  stage: SolverStage;
  family: GeoSolverKind;
  network: GeoFlowNetwork;
  params: GeoSolverParams;
  /** Member (network node) id → entity id, and boundary id → entity id. */
  entity: Map<string, string>;
}

/**
 * Whether a family has anything to compute on this stage's payload — the old factories' refusals, kept: a ledger with
 * no flows moves nothing; a Leontief solve for zero final demand is the zero vector; a game with no declared payoff
 * or all-zero stakes has the zero equilibrium on any network. Each would otherwise EXECUTE and emit a full set of
 * exactly-zero numbers that read like a finding.
 */
function declines(family: GeoSolverKind, params: GeoSolverParams): boolean {
  const net = params.network;
  if (!net || net.nodes.length === 0) return true;
  if (family === "flow") return net.edges.length === 0;
  if (family === "impact") {
    const ids = new Set(net.nodes.map((n) => n.id));
    const exports = new Set(
      net.edges.filter((e) => ids.has(e.from) && !ids.has(e.to) && e.rate !== 0).map((e) => e.from),
    );
    return !net.nodes.some((n) => (n.finalDemand ?? 0) !== 0 || exports.has(n.id));
  }
  return !params.game || !net.nodes.some((n) => (n.stake ?? 0) !== 0);
}

/**
 * The two stages a coupling connects: every stage governing one of its members (identity or lineage), ranked by
 * scale on ONE ladder, coarsest and finest taken. Refused when fewer than two govern, when an end spans scales, or
 * when the ends sit on no common chain of rungs. (The plan records members, never endpoints; three stages tied on
 * one rung connect the first and the last in plan order.)
 */
function couplingEndsOf(
  plan: StagePlan,
  link: CouplingLink,
): { ok: true; coarse: string; fine: string } | { ok: false; reason: DroppedCouplingReason } {
  const linkMembers = new Set(link.members);
  for (const p of link.across ?? []) {
    linkMembers.add(p.coarse);
    linkMembers.add(p.fine);
  }
  const governing = plan.stages.filter((s) => s.members.some((m) => linkMembers.has(m.id)));
  if (governing.length < 2) return { ok: false, reason: "too-few-governing" };
  if (governing.some((s) => s.level === "mixed")) return { ok: false, reason: "mixed-scale" };
  const levels = governing.map((s) => s.level as ScaleLevel);
  if (!commonChain(levels)) return { ok: false, reason: "cross-ladder" };
  const sorted = [...governing].sort(
    (a, b) => indexOfScale(a.level as ScaleLevel) - indexOfScale(b.level as ScaleLevel),
  );
  return { ok: true, coarse: sorted[0]!.id, fine: sorted[sorted.length - 1]!.id };
}

function lineageFansIn(link: CouplingLink): boolean {
  const seen = new Set<string>();
  for (const p of link.across ?? []) {
    if (seen.has(p.coarse)) return true;
    seen.add(p.coarse);
  }
  return false;
}

/** One value a reading entity receives: the publishing system's name for it, and the link's gain. */
interface Delivery {
  name: string;
  gain: number;
}

/** Deliveries combined under the link's law, as an equation over what the reader sees. */
function combined(deliveries: readonly Delivery[], law: string): string {
  if (law === "transfer") return deliveries.map((d) => `${num(d.gain)} * ${d.name}`).join(" + ");
  // `estimate`: the precision-weighted mean of the deliveries (a publisher's precision is 1, a gain g divides it by
  // g²). The only law geo's read quantities use; `residual` (the latest) and `prescribe` (the first) are not read.
  const live = deliveries.filter((d) => d.gain !== 0);
  if (!live.length) return "0";
  const w = live.map((d) => 1 / (d.gain * d.gain)),
    total = w.reduce((a, b) => a + b, 0);
  return live.map((d, i) => `${num(w[i]! / total)} * ${num(d.gain)} * ${d.name}`).join(" + ");
}

/** A family's declared solve bounds, in the format's words (absent: the format's defaults, 1e-10 within 10,000 rounds). */
function solveBounds(p: { tolerance?: number; maxRounds?: number } | undefined): Record<string, number> {
  return {
    ...(p?.tolerance !== undefined ? { tolerance: p.tolerance } : {}),
    ...(p?.maxRounds !== undefined ? { max_rounds: Math.max(1, Math.floor(p.maxRounds)) } : {}),
  };
}

export interface CompiledTrial {
  scene: SimScene;
  live: LiveStage[];
  skipped: { stageId: string; solver: string; reason: StageSkipReason }[];
  dropped: { id: string; reason: DroppedCouplingReason }[];
}

/**
 * The trial's plan as one `.sim.json` scene: every stage that has something to compute becomes a system over its own
 * entities, every exchange that can be delivered becomes an entity's equation over what it sees. `dt` is one trial step
 * in the networks' rate seconds.
 */
export function geoSimScene(plan: StagePlan, dt: number): CompiledTrial {
  const skipped: CompiledTrial["skipped"] = [],
    live: LiveStage[] = [];
  plan.stages.forEach((stage, index) => {
    if (plan.errors[stage.id]) return;
    if (stage.members.length === 0 && stage.sources.length === 0) {
      skipped.push({ stageId: stage.id, solver: stage.solver, reason: "no-members" });
      return;
    }
    if (!isGeoSolverKind(stage.solver)) {
      skipped.push({ stageId: stage.id, solver: stage.solver, reason: "no-factory" });
      return;
    }
    const params = (stage.params ?? {}) as GeoSolverParams;
    if (declines(stage.solver, params)) {
      const hasParams = !!stage.params && Object.keys(stage.params).length > 0;
      skipped.push({
        stageId: stage.id,
        solver: stage.solver,
        reason: hasParams ? "nothing-to-do" : "no-stage-params",
      });
      return;
    }
    const network = params.network!,
      entity = new Map<string, string>();
    network.nodes.forEach((n, j) => {
      if (entity.has(n.id)) throw new Error(`geo network: duplicate node id "${n.id}"`);
      entity.set(n.id, `s${index}_${j}`);
    });
    (network.boundary ?? []).forEach((b, k) => {
      if (entity.has(b)) throw new Error(`geo network: "${b}" is declared both as a node and as a boundary`);
      entity.set(b, `s${index}_b${k}`);
    });
    for (const e of network.edges)
      for (const [id, side] of [
        [e.from, "from"],
        [e.to, "to"],
      ] as const)
        if (!entity.has(id))
          throw new Error(
            `geo network: edge ${e.from}>${e.to} names "${id}" as its \`${side}\`, which is neither a declared node nor a ` +
              `declared boundary id — add it to \`nodes\` (it is inside the model) or to \`boundary\` (it is outside it). ` +
              `It is not treated as the rest of the world by default, because a mistyped member id would then balance ` +
              `the ledger around a country that does not exist.`,
          );
    live.push({ index, stage, family: stage.solver, network, params, entity });
  });

  // The exchanges: which live stage publishes a quantity to which, for which member pairs.
  const byId = new Map(live.map((l) => [l.stage.id, l]));
  const dropped: CompiledTrial["dropped"] = [];
  const inbox = new Map<string, Map<string, { law: string; deliveries: Delivery[] }>>(); // entity → quantity → deliveries
  for (const link of plan.couplings) {
    const ends = couplingEndsOf(plan, link);
    if (!ends.ok) {
      dropped.push({ id: link.id, reason: ends.reason });
      continue;
    }
    const coarse = byId.get(ends.coarse),
      fine = byId.get(ends.fine);
    if (!coarse || !fine) {
      dropped.push({ id: link.id, reason: "ends-not-live" });
      continue;
    }
    if ((link.direction === "fine-to-coarse" || link.direction === "two-way") && lineageFansIn(link)) {
      dropped.push({ id: link.id, reason: "ambiguous-lineage" });
      continue;
    }
    const identity = link.members.map((m) => [m, m] as const),
      across = link.across ?? [];
    const moves: [LiveStage, LiveStage, (readonly [string, string])[]][] = [];
    if (link.direction === "coarse-to-fine" || link.direction === "two-way")
      moves.push([coarse, fine, [...identity, ...across.map((p) => [p.coarse, p.fine] as const)]]);
    if (link.direction === "fine-to-coarse" || link.direction === "two-way")
      moves.push([fine, coarse, [...identity, ...across.map((p) => [p.fine, p.coarse] as const)]]);
    for (const [pub, reader, pairs] of moves) {
      if (!(GEO_STAGE_CHANNELS[pub.family].publishes as readonly string[]).includes(link.quantity)) continue;
      if (!(GEO_STAGE_CHANNELS[reader.family].reads as readonly string[]).includes(link.quantity)) continue;
      for (const [readId, writeId] of pairs) {
        // Boundary accounts publish nothing and read nothing: only the networks' nodes exchange.
        if (!pub.network.nodes.some((n) => n.id === readId) || !reader.network.nodes.some((n) => n.id === writeId)) continue;
        const p = pub.entity.get(readId)!,
          w = reader.entity.get(writeId)!;
        // What the publisher puts on the link for this quantity: a game's restriction is its effort clamped to [0, 1].
        const name =
          link.quantity === "restriction"
            ? `clamp(y${pub.index}.${p}.effort, 0, 1)`
            : `y${pub.index}.${p}.supply_loss`;
        const box = inbox.get(w) ?? new Map();
        inbox.set(w, box);
        const q = box.get(link.quantity) ?? { law: link.combine, deliveries: [] };
        box.set(link.quantity, q);
        q.deliveries.push({ name, gain: link.gain });
      }
    }
  }

  const entities: Record<string, unknown>[] = [],
    relations: Record<string, unknown>[] = [],
    systems: Record<string, unknown>[] = [];
  for (const l of live) {
    const { index, network, family } = l;
    for (const n of network.nodes) {
      const id = l.entity.get(n.id)!,
        state: Record<string, number> = {},
        update: Record<string, string> = {},
        sees = new Set<string>();
      if (n.stock !== undefined) state.stock = n.stock;
      if (n.finalDemand !== undefined) state.final_demand = n.finalDemand;
      if (n.totalOutput !== undefined) state.total_output = n.totalOutput;
      const box = inbox.get(id);
      if (family !== "game") {
        const declared = clamp01(n.restriction);
        state.restriction = declared;
        const r = box?.get("restriction");
        if (r) {
          update.restriction = `1 - (1 - ${num(declared)}) * (1 - clamp(${combined(r.deliveries, r.law)}, 0, 1))`;
          for (const d of r.deliveries) sees.add(d.name.replace(/^clamp\((\S+), 0, 1\)$/, "$1"));
        }
      } else {
        state.stake = n.stake ?? 0;
        const s = box?.get("supply-loss");
        if (s) {
          update.stake = `${num(n.stake ?? 0)} * (1 - clamp(${combined(s.deliveries, s.law)}, 0, 1))`;
          for (const d of s.deliveries) sees.add(d.name);
        }
      }
      const level = String(l.stage.level);
      entities.push({
        id,
        type: TYPE_OF_LEVEL[level] ?? "entity",
        label: n.id,
        state,
        ...(Object.keys(update).length ? { update, sees: [...sees] } : {}),
      });
    }
    (network.boundary ?? []).forEach((b) =>
      entities.push({ id: l.entity.get(b)!, type: "region", label: b, boundary: true }),
    );
    for (const e of network.edges)
      relations.push({ kind: `s${index}`, from: l.entity.get(e.from), to: l.entity.get(e.to), rate: e.rate });
    const members = network.nodes.map((n) => l.entity.get(n.id)!);
    const rateSeconds = network.rateUnitSeconds ?? 1;
    if (!(rateSeconds > 0))
      throw new Error(`geo network: rateUnitSeconds must be positive, got ${rateSeconds}`);
    systems.push({
      id: `y${index}`,
      kind: KIND[family],
      relations: `s${index}`,
      entities: members,
      unit: network.unit,
      ...(family === "flow" ? { period: rateSeconds / dt } : {}),
      ...(family === "game" ? { complementarity: l.params.game!.complementarity } : {}),
      ...solveBounds(family === "impact" ? l.params.impact : family === "game" ? l.params.game : undefined),
    });
  }
  // A plan with nothing executing still has to be a valid scene: it records only time.
  const scene: SimScene = { name: "geo trial", hz: 1, record_hz: 1, entities, relations, systems } as SimScene;
  return { scene, live, skipped, dropped };
}

export interface GeoTrialSimulationInput {
  /** Everything the trial's stage graph needs — its rungs, its engaged dynamics, its solver payload. */
  graph: GeoGraphOptions;
  /** One step's span, and its unit symbol. Absent = one unnamed rate period (dt = the network's own). */
  period?: { seconds: number; symbol: string } | null;
}

/**
 * One step of a trial, in the network's rate seconds: dt = the network's own rate denominator, so the denominator
 * cancels. The live cohort and the world a trial is saved as read it here, so a saved trial steps at the period it
 * was stepped at.
 */
export function trialStep(input: GeoTrialSimulationInput): number {
  const dt = input.period?.seconds ?? input.graph.solver?.network?.rateUnitSeconds ?? 1;
  return dt > 0 ? dt : 1;
}

/**
 * ONE trial, advancing on the one engine.
 *
 * Built once per (trial parameters × structure) and then stepped; it is never rebuilt to advance, which is what would
 * reset the trial's clock on every tick.
 */
export class GeoTrialSimulation {
  readonly plan: StagePlan;
  /** The trial as one `.sim.json` scene (docs/formats.md § simulations): what the engine steps. */
  readonly scene: SimScene;
  private readonly engine: SimEngine;
  private readonly compiled: CompiledTrial;
  private readonly periodLabel: string;
  private steps = 0;

  constructor(input: GeoTrialSimulationInput) {
    this.plan = stagePlan(geoStageGraph(input.graph), {});
    this.compiled = geoSimScene(this.plan, trialStep(input));
    this.scene = this.compiled.scene;
    this.engine = new SimEngine(this.scene);
    this.periodLabel = input.period?.symbol ?? UNNAMED_PERIOD;
  }

  /** Stage ids that are actually stepping, in execution order. */
  order(): string[] {
    return this.compiled.live.map((l) => l.stage.id);
  }

  /** The stages the plan declared and this trial is not stepping, with why. */
  declaredNotExecuting(): { stageId: string; solver: string; reason: StageSkipReason }[] {
    return [...this.compiled.skipped];
  }

  /** The couplings the plan declared that deliver nothing, with why. */
  get droppedCouplings(): { id: string; reason: DroppedCouplingReason }[] {
    return [...this.compiled.dropped];
  }

  /**
   * What a live stage's system holds now for a member (`stock`, `inflow`, `outflow`, `withheld`, `supply_loss`,
   * `ledger` for a boundary; `output`, `demand`, `share`; `effort`, `stake`), or a system total (`total`, `residual`,
   * `rounds`, `converged`) with no member. Undefined when the stage is not live or has no such value.
   */
  read(stageId: string, quantity: string, memberId?: string): number | undefined {
    const l = this.compiled.live.find((x) => x.stage.id === stageId);
    if (!l) return undefined;
    if (memberId === undefined) return this.engine.read(`y${l.index}.${quantity}`);
    const id = l.entity.get(memberId);
    return id === undefined ? undefined : this.engine.read(`y${l.index}.${id}.${quantity}`);
  }

  /** Advance `steps` rate periods. Zero or negative advances nothing rather than stepping backwards. */
  advance(steps = 1): void {
    const n = Math.max(0, Math.min(10_000, Math.floor(steps)));
    for (let i = 0; i < n; i += 1) this.engine.step();
    this.steps += n;
  }

  /**
   * Advance `steps` rate periods and hand back the frames the engine recorded on the way, each a row of the scene's
   * layout (`world/sim.js` `simLayout`): what a run of the saved world holds in its `data.bin`. The cohort advances
   * through `advance`, which asks for no frames.
   */
  record(steps = 1): Float64Array[] {
    const n = Math.max(0, Math.min(10_000, Math.floor(steps)));
    if (n === 0) return [];
    const frames = this.engine.run(n, { record: true });
    this.steps += n;
    return frames;
  }

  frame(): GeoSimFrame {
    const live = new Map(this.compiled.live.map((l) => [l.stage.id, l]));
    const skipped = new Map(this.compiled.skipped.map((s) => [s.stageId, s]));
    const stages: GeoStageStatus[] = this.plan.stages.map((stage) => {
      const label = stage.label ?? stage.solver;
      const base = { id: stage.id, solver: stage.solver, label, level: stage.level };
      const error = this.plan.errors[stage.id];
      if (error) return { ...base, executing: false, reason: { code: "unsatisfiable", error } };
      if (live.has(stage.id))
        return { ...base, executing: true, reason: { code: "executing", steps: this.steps, period: this.periodLabel } };
      const skip = skipped.get(stage.id);
      return { ...base, executing: false, reason: skip ? stageReason(skip.reason, stage.solver) : { code: "declared" } };
    });

    const dropped = new Map(this.compiled.dropped.map((d) => [d.id, d.reason]));
    const couplings: GeoCouplingStatus[] = this.plan.couplings.map((link) => {
      const reason = dropped.get(link.id);
      if (!reason)
        return {
          id: link.id,
          quantity: link.quantity,
          delivering: true,
          reason: { code: "exchanging", quantity: link.quantity, members: link.members.length },
        };
      return {
        id: link.id,
        quantity: link.quantity,
        delivering: false,
        reason: couplingReason(reason, link.quantity, (link.across ?? []).length),
      };
    });

    const signals: GeoSimSignal[] = [];
    for (const l of this.compiled.live) {
      const shape = SIGNALS[l.family],
        unit = l.network.unit;
      for (const spec of shape.specs) {
        const values: Record<string, number> = {};
        for (const n of l.network.nodes) {
          const v = this.engine.read(`y${l.index}.${l.entity.get(n.id)}.${QUANTITY_OF[spec.quantity]}`);
          if (typeof v === "number" && Number.isFinite(v)) values[n.id] = v;
        }
        if (Object.keys(values).length === 0) continue;
        signals.push({
          id: `${l.stage.id}:${spec.quantity}`,
          stageId: l.stage.id,
          solver: l.family,
          quantity: spec.quantity,
          unit: spec.unit === "unit" ? unit : spec.unit === "accumulated" ? `${unit}·${this.periodLabel}` : spec.unit,
          semantics: SEMANTICS[KIND[l.family]],
          headline: spec.headline === true,
          values,
        });
      }
    }
    return { step: this.steps, periods: this.steps, periodLabel: this.periodLabel, stages, couplings, signals };
  }

  dispose(): void {
    this.engine.dispose();
  }
}

// ── The cohort ───────────────────────────────────────────────────────────────────────────────────────

/** One trial's entry in the cohort: its identity, what it computes, and when that changed. */
export interface GeoCohortEntry {
  trialId: string;
  input: GeoTrialSimulationInput;
}

/**
 * A stable fingerprint of what a trial COMPUTES.
 *
 * The cohort rebuilds a trial's simulation when and only when this changes, which is the whole of the
 * "re-sync on a parameter change, never on a state advance" rule: a trial whose dynamics or whose
 * structure moved is a different computation and must restart from t₀; a trial the user merely renamed,
 * hid or recoloured keeps its clock.
 */
export function geoTrialSignature(input: GeoTrialSimulationInput): string {
  return hash(
    JSON.stringify({
      levels: input.graph.levels ?? null,
      dynamics: input.graph.dynamics ?? null,
      countries: input.graph.countries ?? null,
      members: input.graph.members ?? null,
      dynamicsLevel: input.graph.dynamicsLevel ?? null,
      solver: input.graph.solver ?? null,
      period: input.period ?? null,
    }),
  );
}

function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return `${s.length.toString(36)}_${(h >>> 0).toString(36)}`;
}

/**
 * Every trial in the grid, advancing together on ONE transport.
 *
 * Cohort-wide rather than per-tile because a hidden trial keeps advancing and stays in Compare
 * (docs/product/EXPERIMENT_STUDIOS.md §3), so the thing that steps cannot be something a tile owns.
 */
export class GeoCohortSimulation {
  private readonly sims = new Map<string, { signature: string; sim: GeoTrialSimulation }>();

  /**
   * Bring the cohort in line with the trials on the bench: build the new ones, rebuild the ones whose
   * computation changed, drop the ones that are gone, and leave everything else running.
   */
  sync(entries: readonly GeoCohortEntry[]): void {
    const seen = new Set<string>();
    for (const entry of entries) {
      seen.add(entry.trialId);
      const signature = geoTrialSignature(entry.input);
      const existing = this.sims.get(entry.trialId);
      if (existing?.signature === signature) continue;
      existing?.sim.dispose();
      this.sims.set(entry.trialId, { signature, sim: new GeoTrialSimulation(entry.input) });
    }
    for (const [id, held] of this.sims) {
      if (seen.has(id)) continue;
      held.sim.dispose();
      this.sims.delete(id);
    }
  }

  advance(steps = 1): void {
    for (const held of this.sims.values()) held.sim.advance(steps);
  }

  frames(): Record<string, GeoSimFrame> {
    const out: Record<string, GeoSimFrame> = {};
    for (const [id, held] of this.sims) out[id] = held.sim.frame();
    return out;
  }

  simulationOf(trialId: string): GeoTrialSimulation | undefined {
    return this.sims.get(trialId)?.sim;
  }

  dispose(): void {
    for (const held of this.sims.values()) held.sim.dispose();
    this.sims.clear();
  }
}
