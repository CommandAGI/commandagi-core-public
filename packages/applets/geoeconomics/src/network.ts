/**
 * **The structure a geo trial simulates over** — how a project's real datasets become the one
 * {@link GeoFlowNetwork} the `flow` / `impact` / `game` stages run on.
 *
 * ## Why this is its own module, and why it refuses so much
 *
 * A trial simulates a SELECTION OF PLACES. What "simulate" can mean for that selection is decided entirely
 * by which quantities the project actually carries for those places, and that decision is a modelling
 * statement — it is not something a builder may infer from a filename or from the shape of a table. The
 * version of this that shipped before treated EVERY non-route dataset in the stack as a node `stock`:
 * inflation in % YoY, an exposure index on 0–100 and a GDP figure in USD bn were summed into one ledger
 * denominated in barrels per day. Nothing failed; the numbers were simply meaningless, and they carried a
 * solver's authority.
 *
 * So this module builds a network only out of things a project has DECLARED:
 *
 *   • **Flows** come from a dataset whose `entityKind` is `route`. That is not a guess: a route dataset
 *     keys its observations `"ORIGIN>DEST"`, which is a directed edge and cannot be read as anything else.
 *   • **Node attributes** come from a dataset that names its role in the file envelope's
 *     `metadata.networkRole` ({@link GEO_NETWORK_ROLES}). An undeclared per-entity dataset contributes
 *     NOTHING — it is drawn on the map, and it takes no part in the simulation.
 *   • **Units must agree.** A stock, a final demand and a total output are denominated in the network's
 *     unit or they are rejected with a note. `stake` and `restriction` are dimensionless by definition and
 *     are the only exemptions.
 *
 * Every rejection produces a NOTE rather than silence, because "this dynamic is not running" and "this
 * dynamic is running on the wrong table" are indistinguishable from the map, and only one of them is
 * recoverable by the user.
 *
 * ## Time
 *
 * A flow rate has a denominator ("mb/d", "USD bn per year") and the solver needs it to integrate. Parsing
 * it out of a free-text unit string is exactly the kind of guess this module exists to refuse, so it is
 * DECLARED in `metadata.ratePeriod` ({@link GEO_RATE_PERIODS}). When a project declares none, the network
 * carries no `rateUnitSeconds` and the transport advances it one rate period per step — see
 * `simulation.ts`, where that choice is made once and stated.
 *
 * Pure: no React, no store, no I/O.
 */
import { geoFlowNetworkFromObservations, type GeoFlowNetwork } from "./flowNetwork";
import type { EntityValue } from "./layers";
import type { DatasetData } from "./schemas";
import {
  GEO_ENTITY_LEVELS,
  GEO_LEVELS,
  geoMemberIdOf,
  geoRungOfMemberId,
  isGeoLevel,
  type GeoLevel,
} from "./rungs";
import type { GeoDeclaredMember } from "./stageGraph";

/**
 * The roles a dataset may claim in a trial's network, declared as `metadata.networkRole` on the `.dataset`
 * file. Each names exactly one field of {@link GeoFlowNetwork}; there is no "misc" role, because a role
 * nobody reads is a dataset the user believes is in the model and is not.
 */
export const GEO_NETWORK_ROLES = [
  "flow",
  "stock",
  "final-demand",
  "total-output",
  "stake",
  "restriction",
] as const;

export type GeoNetworkRole = (typeof GEO_NETWORK_ROLES)[number];

/**
 * Every note the network builder can emit, and its arguments.
 *
 * A closed union rather than a free string, so the catalog table under `app.geo.network` is total by
 * construction: adding a note without a word for it fails to compile at the render site.
 */
export type GeoNetworkNote =
  | { code: "noFlows" }
  | { code: "unitMismatch"; args: { source: string; units: string; unit: string } }
  | { code: "flowsFrom"; args: { sources: string; unit: string } }
  | { code: "noRatePeriod" }
  | {
      code: "roleUnitMismatch";
      args: { source: string; role: string; units: string; unit: string };
    }
  | { code: "roleAccepted"; args: { source: string; role: string } }
  | { code: "noEdges" }
  | { code: "noFinalDemand" }
  | { code: "noStakes" }
  | { code: "multipleRungs"; args: { count: number; rungs: string } }
  | { code: "placesDeclared"; args: { count: number; level: string } };

/** The note codes, as a value — so a renderer can build a total lookup and the compiler checks it. */
export type GeoNetworkNoteCode = GeoNetworkNote["code"];

/**
 * What each role means and which solver reads it.
 *
 * DOCUMENTATION, not copy — and it was an exported `Record<GeoNetworkRole, string>` until 2026-08-13,
 * whose doc comment claimed it was "the text the Data tab and the trial pane state". Nothing in the
 * repository read it: not the Data tab, not the trial pane, not a test. So it was six English
 * sentences shaped exactly like shippable UI strings, which the i18n sweep duly flagged for
 * translation into three locales — a cost with no reader on any of them.
 *
 * A runtime constant nobody renders is not copy; it is a comment that compiles. It is spelled as one
 * now, so it stays useful to whoever adds a role and cannot be mistaken for a surface again. If the
 * Data tab ever does want to state these, it should key them like every other rendered string.
 *
 *   flow          A directed rate between two entities (`ORIGIN>DEST`). Read by stock-and-flow,
 *                 shock propagation and strategic response.
 *   stock         The quantity an entity holds at t₀, in the network's unit. Read by stock and flow.
 *   final-demand  Demand for an entity's own output, in the network's unit. Read by shock
 *                 propagation as the `f` vector.
 *   total-output  An entity's declared gross output, in the network's unit. Normalises the
 *                 technical coefficients.
 *   stake         A dimensionless standalone marginal return. Read by strategic response as the
 *                 `a` vector.
 *   restriction   A withheld fraction in [0,1] the entity applies to its own outbound flows. The
 *                 declared shock.
 */

/**
 * Which rung of the ECONOMIC ladder a dataset's entities sit on, by the `entityKind` it already declares.
 *
 * Re-exported from `./rungs`, which is the ONE place that table lives — this module, `./stageGraph` and
 * `./solvers` all have to give the same answer, and when they each kept their own they had already drifted.
 */
export { GEO_ENTITY_LEVELS } from "./rungs";

/**
 * Rate denominators a dataset may declare in `metadata.ratePeriod`, in seconds.
 *
 * `symbol` is a UNIT SYMBOL, not a word: it is the denominator of the network's own unit string
 * ("mb/d", "USD bn per year"), and it composes with it — an accumulated quantity is reported in
 * `unit·symbol`. It travels with the number exactly as `unit` does, and like `unit` it is data the
 * project declared rather than copy this app authored.
 */
export const GEO_RATE_PERIODS: Record<string, { seconds: number; symbol: string }> = {
  second: { seconds: 1, symbol: "s" },
  hour: { seconds: 3_600, symbol: "h" },
  day: { seconds: 86_400, symbol: "d" },
  week: { seconds: 604_800, symbol: "wk" },
  month: { seconds: 2_629_800, symbol: "mo" },
  quarter: { seconds: 7_889_400, symbol: "q" },
  year: { seconds: 31_557_600, symbol: "yr" },
};

/**
 * One resolved data source, in the shape this builder needs.
 *
 * Structural rather than an import of `ResolvedLayer`, so the builder stays pure and testable without a
 * React hook, a zustand store or a file cache anywhere in the graph.
 */
export interface GeoNetworkSource {
  path: string;
  name: string;
  units: string;
  values: Map<string, EntityValue>;
  dataset: DatasetData | null;
  /** `metadata.networkRole` on the SOURCE DATASET file, when it declares one. */
  role?: string;
  /** `metadata.ratePeriod` on the source dataset file — the rate's own time denominator. */
  ratePeriod?: string;
  /**
   * `metadata.entityLevel` on the source dataset file — which rung of the economic ladder ITS entities sit
   * on. This is what lets a project bring places the bundled world has never heard of: a table of buildings
   * declaring `firm`, a survey declaring `individual`. Absent falls back to {@link GEO_ENTITY_LEVELS}.
   */
  entityLevel?: string;
  loading: boolean;
}

export interface GeoNetworkBuild {
  /** The structure the stages run on, or `null` when the project declares no flows for this trial. */
  network: GeoFlowNetwork | null;
  /** How long one solver step is, and the unit symbol for it. `null` when no source declared a rate period. */
  period: { seconds: number; symbol: string } | null;
  /**
   * Places this project declared that the bundled first-party world does not carry — buildings, firms,
   * households, people. Handed to `geoStageGraph` as `members`, which is what stages them.
   */
  members: GeoDeclaredMember[];
  /**
   * The rung MOST of the network's entities sit on — the fallback a trial with no network is built at,
   * and the one a note names. `null` when the network has no placeable node at all.
   *
   * This is deliberately not "the rung the dynamics govern": see {@link GeoNetworkBuild.levels}.
   */
  level: GeoLevel | null;
  /**
   * EVERY rung the network's entities sit on, coarsest first — which is what the dynamics actually run at,
   * one stage per family per rung. A trial whose crude flows run from countries through chokepoints is a
   * structure at two rungs, and computing only the modal one leaves the other governed by nothing.
   */
  levels: GeoLevel[];
  /**
   * One sentence per decision: which source became which part of the network, and why a source that
   * looked usable was not used. Never empty when a source was rejected.
   */
  /**
   * Why the build did what it did — as CODES plus arguments, never assembled prose.
   *
   * They were English sentences until 2026-08-13, built inside this pure library and rendered
   * verbatim by `TrialExtras` in `GeoStudio.tsx`. A library with no viewer cannot translate them, and
   * `check-app-copy` could not see them either: a string argument to `notes.push(...)` is the
   * extractor's documented blind spot. `GeoStudio.tsx` words them from `app.geo.network.<code>`.
   */
  notes: GeoNetworkNote[];
}

function rowsOf(values: Map<string, EntityValue>): { entity: string; value: number | null }[] {
  return [...values].map(([entity, v]) => ({ entity, value: v.value }));
}

function isRole(value: string | undefined): value is GeoNetworkRole {
  return !!value && (GEO_NETWORK_ROLES as readonly string[]).includes(value);
}

/** The rung a source's entities sit on: what it declares, else what its `entityKind` means. */
function levelOfSource(source: GeoNetworkSource): GeoLevel | null {
  if (isGeoLevel(source.entityLevel)) return source.entityLevel;
  const kind = source.dataset?.entityKind;
  return (kind && GEO_ENTITY_LEVELS[kind]) ?? null;
}

/** Roles carrying a quantity in the NETWORK'S unit — the ones a unit mismatch invalidates. */
const UNIT_BOUND_ROLES = new Set<GeoNetworkRole>(["stock", "final-demand", "total-output"]);

/**
 * The field of {@link GeoFlowNetwork} each declared role fills.
 *
 * A table rather than a ternary chain because both sides are IDENTIFIERS — a role a dataset declares
 * and a field the solver payload carries — and a lookup says that, where a five-deep conditional made
 * the same mapping read like a series of decisions.
 */
const NETWORK_FIELD_OF_ROLE: Record<GeoNetworkRole, string> = {
  flow: "flows",
  stock: "stocks",
  "final-demand": "finalDemand",
  "total-output": "totalOutput",
  stake: "stakes",
  restriction: "restrictions",
};

/**
 * Build the flow network a trial's stages run on out of its resolved data sources.
 *
 * Returns a `null` network — with a note saying so — whenever the sources carry no bilateral flows. That
 * is the ordinary case for most geo projects and it is not an error: it means the trial has a map and no
 * structure, so every dynamic it engages compiles into the plan and reports as declared-not-executing.
 */
export function geoNetworkFromSources(sources: readonly GeoNetworkSource[]): GeoNetworkBuild {
  const notes: GeoNetworkNote[] = [];
  const ready = sources.filter((s) => !s.loading && s.values.size > 0);

  const flows = ready.filter((s) => s.dataset?.entityKind === "route" || s.role === "flow");
  if (flows.length === 0) {
    notes.push({ code: "noFlows" });
    return { network: null, period: null, members: [], level: null, levels: [], notes };
  }

  const primary = flows[0]!;
  const unit = primary.units || "unit";
  const usable = flows.filter((s) => {
    if (s === primary) return true;
    if ((s.units || "unit") === unit) return true;
    notes.push({
      code: "unitMismatch",
      args: { source: s.name, units: s.units || "", unit },
    });
    return false;
  });
  notes.push({
    code: "flowsFrom",
    args: { sources: usable.map((s) => s.name).join(", "), unit },
  });

  const declaredPeriod = usable.map((s) => s.ratePeriod).find((p) => p && GEO_RATE_PERIODS[p]);
  const period = declaredPeriod ? GEO_RATE_PERIODS[declaredPeriod]! : null;
  if (!period) {
    notes.push({ code: "noRatePeriod" });
  }

  // Node attributes: DECLARED roles only, and only where the unit agrees.
  const attributes: Record<string, { entity: string; value: number | null }[]> = {};
  for (const source of ready) {
    if (usable.includes(source)) continue;
    if (source.dataset?.entityKind === "route") continue;
    if (!isRole(source.role)) {
      // Silent by design for the common case, loud enough to act on: a per-entity dataset is a LAYER, and
      // it is drawn. Saying "unused" of every layer in a rich project would bury the notes that matter.
      continue;
    }
    if (source.role === "flow") continue;
    if (UNIT_BOUND_ROLES.has(source.role) && (source.units || "unit") !== unit) {
      notes.push({
        code: "roleUnitMismatch",
        args: { source: source.name, role: source.role, units: source.units || "", unit },
      });
      continue;
    }
    const key = NETWORK_FIELD_OF_ROLE[source.role];
    attributes[key] = [...(attributes[key] ?? []), ...rowsOf(source.values)];
    notes.push({ code: "roleAccepted", args: { source: source.name, role: source.role } });
  }

  // PLACES THE PROJECT BRINGS. An entity the bundled first-party world can place resolves through
  // `geoMemberIdOf` exactly as before; one it cannot is staged at the rung its own dataset declares, which
  // is what makes a trial over several buildings or one person a data question. An entity that resolves
  // neither way is still dropped — a member with no rung has nowhere in the ladder to be.
  const declaredLevel = new Map<string, GeoLevel>();
  for (const s of ready) {
    const level = levelOfSource(s);
    if (!level || s.dataset?.entityKind === "route") continue;
    for (const entity of s.values.keys())
      if (!declaredLevel.has(entity)) declaredLevel.set(entity, level);
  }
  // A route table's endpoints have no `entityKind` of their own, so its rung must be declared outright.
  for (const s of usable) {
    const level = isGeoLevel(s.entityLevel) ? s.entityLevel : null;
    if (!level) continue;
    for (const row of s.values.keys()) {
      for (const endpoint of row.split(">"))
        if (endpoint && !declaredLevel.has(endpoint)) declaredLevel.set(endpoint, level);
    }
  }
  const projectMembers = new Map<string, GeoDeclaredMember>();
  const memberOf = (entity: string): string | null => {
    const bundled = geoMemberIdOf(entity);
    if (bundled) return bundled;
    const level = declaredLevel.get(entity);
    if (!level) return null;
    // The id IS the name until a project brings a table that says otherwise. Better a building called
    // `bldg-a3` than a building this module invented a label for.
    if (!projectMembers.has(entity)) projectMembers.set(entity, { entity, name: entity, level });
    return `${level}:${entity}`;
  };

  const network = geoFlowNetworkFromObservations({
    unit,
    memberOf,
    ...(period ? { rateUnitSeconds: period.seconds } : {}),
    flows: usable.flatMap((s) => rowsOf(s.values)),
    ...(attributes.stocks ? { stocks: attributes.stocks } : {}),
    ...(attributes.finalDemand ? { finalDemand: attributes.finalDemand } : {}),
    ...(attributes.totalOutput ? { totalOutput: attributes.totalOutput } : {}),
    ...(attributes.stakes ? { stakes: attributes.stakes } : {}),
    ...(attributes.restrictions ? { restrictions: attributes.restrictions } : {}),
  });

  const members = [...projectMembers.values()];

  if (network.edges.length === 0) {
    notes.push({ code: "noEdges" });
    return { network: null, period, members, level: null, levels: [], notes };
  }

  if (!attributes.finalDemand) {
    notes.push({ code: "noFinalDemand" });
  }
  if (!attributes.stakes) {
    notes.push({ code: "noStakes" });
  }

  // EVERY rung the network sits on, coarsest first. A route table that names both countries and
  // chokepoints describes a structure at two rungs, and the graph builds a stage per rung for each engaged
  // family (`geoStageGraph`) rather than picking one and leaving the other governed by nothing — a stage
  // spanning two rungs would compile as `mixed` and every coupling touching it would be dropped.
  const tally = new Map<GeoLevel, number>();
  for (const node of network.nodes) {
    const level = geoRungOfMemberId(node.id);
    if (level) tally.set(level, (tally.get(level) ?? 0) + 1);
  }
  const levels = GEO_LEVELS.filter((l) => tally.has(l));
  const level = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  if (levels.length > 1) {
    notes.push({
      code: "multipleRungs",
      args: {
        count: levels.length,
        rungs: levels.map((l) => `${l} · ${tally.get(l)}`).join(", "),
      },
    });
  }
  if (level && members.length) {
    notes.push({ code: "placesDeclared", args: { count: members.length, level } });
  }

  return { network, period, members, level, levels, notes };
}
