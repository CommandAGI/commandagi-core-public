/**
 * **Geo as a stage graph** — the economic ladder, described with the same structure the body's physical
 * one is.
 *
 * A geo trial is a SELECTION OF PLACES, described at some rung, with dynamics running over them. The
 * version this replaces said that and did not show it: one `stage.group` held every country and every
 * chokepoint in one flat member list, N resolution nodes hung off it, at most three solver stages chained
 * behind those, and every one of them was pinned to a SINGLE rung chosen in TypeScript. A reader could see
 * "Entities · 63" and learn nothing — not what kinds of thing were in there, not which of them the trial's
 * own data actually names, not why one rung computed and the others only drew.
 *
 * ```
 *  [ 7 world-region groups ]─┐
 *  [ ports · chokepoints ]───┼─▶[ Entities ]─┬─▶[ Bloc aggregate ]─┐
 *  [ facilities · mines ]────┤               │                     ├─▶[ World ]─▶[ res: rung ]…
 *  [ project-declared ]──────┘               └─────────────────────┘                    │
 *                                                                                       ▼
 *   [ In the structure (code) ]─▶[ Census (code) ]─(signals)─▶[ Router ]─▶ per-rung stage chains ─▶[ Map ]
 * ```
 *
 * ## The structure this graph is made of, and why it is geo's real structure
 *
 * 1. **Entities are not one lump.** A country, a maritime chokepoint, a container port, a semiconductor
 *    fab and a cobalt mine are five KINDS of thing, and the bundled world already says which is which.
 *    Countries group by the world region they declare; points group by their kind. A fab and a mine are
 *    ESTABLISHMENTS and sit at `firm`, not at `region` — see {@link GEO_POINT_LEVELS}, which is now the one
 *    table three modules read.
 * 2. **`bloc` is derived, not declared.** `@commandagi/app-geoeconomics` declares which world region each country
 *    is in; an `aggregate` node turns that declaration into a coarser POPULATION whose members record
 *    their parts as {@link MemberLineage}. That is the one genuine coarse↔fine correspondence geo has, and
 *    it was being thrown away into a display label.
 * 3. **Dynamics run at EVERY rung the trial's structure names**, one stage per family per rung, each
 *    governing that rung alone. A stage spanning two rungs compiles to `level: "mixed"` and `StageRuntime`
 *    drops every coupling touching it, so the fix is more stages, not a wider one. Each stage's payload is
 *    the trial's network RESTRICTED to its rung ({@link geoNetworkAtLevel}): the nodes at that rung, and
 *    every flow to somewhere else booked to the boundary ledger, which is what keeps each rung's
 *    accounting identity exact instead of quietly deleting the cross-rung flows.
 * 4. **The engagement decision is two nodes, not seven `if`s.** A `code` node counts what is on the wire
 *    and what the trial's structure names, and a `router` reads that census to decide which stages engage.
 *    A stage the trial did not engage is present and switched off, with the reason in `StagePlan.routing`.
 * 5. **Couplings name the quantity one family PUBLISHES and another READS** ({@link GEO_STAGE_CHANNELS}),
 *    so the graph no longer draws exchanges neither side speaks.
 *
 * ## What this refuses to model, and why
 *
 * • **No `expand`.** Nothing in geo declares that a coarse place CONTAINS a finer population. The bundled
 *   points carry no country; a project's firm-rung table declares its rung and not its parent. An `expand`
 *   node putting ports "inside" the nearest country, or firms "inside" a nation by id prefix, would be
 *   inventing containment — the same class of mistake as inventing a trade figure. The one real
 *   correspondence geo has runs the other way and is expressed by `aggregate`.
 * • **No temporal container.** A geo trial genuinely iterates — a shock propagates over rounds through the
 *   coupling bus — but that loop is the SOLVER SCHEDULE, and a `container` with `maxSteps` folds GRAPH
 *   VALUES (see the "THE FOLD" section of `../model/stage-graph`, which says so explicitly). Its only
 *   effect on a solver stage is to multiply its compiled `substeps`, and geo's step IS one rate period
 *   (`simulation.ts`), so a fold around these stages would silently redefine what a period means. The
 *   trial's iteration lives in `GeoTrialSimulation.advance`, where the clock is real.
 * • **No `game` at `bloc`.** See {@link GEO_BLOC_FAMILIES}: summing a flow rate over a declared partition
 *   is an identity, summing a dimensionless index is not.
 *
 * The three families have real solver factories in `./solvers` — imported below FOR ITS SIDE EFFECT, so
 * anything that builds a geo stage graph has, by construction, also registered the solvers that graph
 * names. Read that module's header before reading any number they emit: `flow` is a conserved accounting
 * ledger, `impact` is the open static Leontief model, `game` is a linear-quadratic network game solved for
 * its Nash equilibrium, and NONE of them is a forecast or a measurement.
 */
import {
  ECONOMIC_SCALES,
  EXPR_LANGUAGE,
  inGroup,
  stage,
  stageGraph,
  type BundleMember,
  type CombineLaw,
  type Representation,
  type RouterCase,
} from "@commandagi/document/stage";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { COUNTRIES, POINTS, type CountryGeo, type PointGeo } from "./world";
import { GEO_LEVELS, GEO_POINT_LEVELS, geoRungOfMemberId, type GeoLevel } from "./rungs";
// The families this graph names are the systems the one simulation engine runs (`./simulation` compiles a trial's
// plan into one `.sim.json` scene): `flow` a `ledger`, `impact` a `leontief`, `game` a `game`.
import {
  GEO_SOLVER_KINDS,
  type GeoFlowEdge,
  type GeoFlowNetwork,
  type GeoFlowNode,
  type GeoSolverParams,
} from "./flowNetwork";

export {
  GEO_LEVELS,
  GEO_POINT_LEVELS,
  GEO_ENTITY_LEVELS,
  geoRungOfMemberId,
  isGeoLevel,
} from "./rungs";
export type { GeoLevel } from "./rungs";

/** The dynamics a geo trial can engage. Each adds one solver stage per rung the trial's structure names. */
export type GeoDynamics =
  /** Propagate a scenario's declared shock through the trade/flow structure. */
  | "impact"
  /** Settle a strategic equilibrium between agents holding their own objectives. */
  | "game"
  /** Move stocks along flows over the timeline (trade, migration, capital). */
  | "flow";

/**
 * The dynamics families this studio OFFERS, in the order a control lists them.
 *
 * VALUES ONLY, exactly as `GEO_VIEW_MODES` in `./studio` is: these are the values a trial's `dynamics`
 * parameter holds and the router's `when` expressions name, not words. The WORDS live at the render site
 * (`app.geo.stageGraph.dynamics.*`) and reach this module as {@link GeoGraphCopy.dynamics} — including the
 * hint that NAMES THE MODEL, because the label alone does not: "Shock propagation" describes an ambition;
 * "the open static Leontief model" describes what will run, what it assumes, and what a reader can look up.
 */
export const GEO_DYNAMICS_OPTIONS: { value: GeoDynamics }[] = [
  { value: "impact" },
  { value: "flow" },
  { value: "game" },
];

/** The order stages are chained in within one rung. Reversing it is a different model — see the chain. */
export const GEO_DYNAMICS_ORDER: readonly GeoDynamics[] = ["flow", "impact", "game"];

/**
 * WHICH NAMED QUANTITY each family puts on the coupling bus, and which it reads off it.
 *
 * Read straight off the three solver classes in `./solvers`, and the reason it is a table here is that a
 * `couple` node the graph draws between two stages neither of which speaks its quantity is a picture of an
 * exchange that cannot happen. The graph now declares a link for a quantity exactly when one engaged family
 * publishes it and another reads it — so `flow` beside `impact` (which exchange nothing: both READ
 * `restriction` and neither publishes it) draws no link at all, where the version this replaces drew two.
 */
export const GEO_QUANTITIES = [
  "stock",
  "inflow",
  "supply-loss",
  "output-requirement",
  "output-share",
  "effort",
  "restriction",
] as const;

/**
 * A quantity the coupling bus can carry. A closed union rather than `string`, so the render site's word
 * table ({@link GeoGraphCopy.quantities}) is TOTAL by construction — a family that starts publishing an
 * eighth quantity fails to compile until it has a word, instead of drawing a node labelled `undefined`.
 */
export type GeoQuantity = (typeof GEO_QUANTITIES)[number];

export const GEO_STAGE_CHANNELS: Readonly<
  Record<GeoDynamics, { publishes: readonly GeoQuantity[]; reads: readonly GeoQuantity[] }>
> = Object.freeze({
  flow: { publishes: ["stock", "inflow", "supply-loss"], reads: ["restriction"] },
  impact: { publishes: ["output-requirement", "output-share"], reads: ["restriction"] },
  game: { publishes: ["effort", "restriction"], reads: ["supply-loss"] },
});

/**
 * HOW TWO SIMULTANEOUS DELIVERIES OF EACH QUANTITY COMBINE. See `CoupleParams.combine`.
 *
 * Total over {@link GeoQuantity} rather than a lookup with a default, for the same reason the word
 * table above is total: a family that starts publishing an eighth quantity must fail to compile until
 * somebody has decided what two of them mean together, rather than inheriting whichever law happens to
 * be least surprising.
 *
 * The four choices, each argued from what the quantity IS:
 *
 *   • `stock`, `inflow`, `output-requirement` are EXTENSIVE and in the network's own units — a
 *     commodity stock in mb, a flow rate in mb/d, a gross-output requirement in USD bn/yr. Two of them
 *     for one node ADD; `GeoFlowSolver` maintains an exact conservation invariant over the first two,
 *     and an averaging channel would break it.
 *   • `supply-loss`, `restriction`, `output-share` are INTENSIVE fractions in [0,1] — a loss against a
 *     baseline, a withheld share, a normalised share of output. Two rungs reporting a loss for one
 *     nation are two RESOLUTIONS of one fact, not two contributions to it. This is also the only live
 *     double delivery in the tree (`couple_supply-loss_nation` and `couple_supply-loss_bloc_nation`
 *     both target `game@nation`), and adding them would saturate `clamp01` toward 1 and drive every
 *     player's stake to zero.
 *   • `effort` is the ITERATE of a simultaneous best-response fixed point `x = seed + M·x`. Handing a
 *     partner "your effort" is not a transfer of a conserved thing and not a rival estimate — the pair
 *     either agrees at convergence or it has not converged, so the channel carries the latest iterate
 *     and keeps the disagreement.
 */
/**
 * THE UNIT EACH QUANTITY IS DENOMINATED IN, symbolically.
 *
 * Symbolic rather than resolved, and that is the honest shape rather than a shortcut: a geo network's
 * unit is a per-TRIAL string (`"mb"`, `"USD bn"`) declared by whichever dataset the project loaded, and
 * the stage graph is built before any network exists. What every geo stage in one plan DOES share is
 * the network, so `"unit"` means the same thing on both ends of every link.
 *
 * The vocabulary is the one `simulation.ts` already uses for its signals — `"unit"` is the network's own
 * unit verbatim, and an accumulated quantity carries `unit·period` because integrating a rate cancels
 * its denominator. This table adds `"unit/rate"` for a quantity that crosses the bus as a RATE.
 *
 * That distinction is the error this actually catches, and it is the one that has bitten: `flow`'s own
 * comment records that its internal arrays are per-second while a published rate must carry the
 * denominator its unit string names, *"otherwise a reader labels a per-second number 'mb/d' and is out
 * by five orders of magnitude with no warning."*
 */
export const GEO_QUANTITY_UNIT: Readonly<Record<GeoQuantity, string>> = Object.freeze({
  /** A stock is the network's unit, undenominated. */
  stock: "unit",
  /** A rate: the network's unit per its declared rate period. */
  inflow: "unit/rate",
  /** A gross-output requirement is a rate in the network's currency unit. */
  "output-requirement": "unit/rate",
  /** Fractions and indices are dimensionless, and `"1"` is a real answer rather than an absent one. */
  "supply-loss": "1",
  restriction: "1",
  "output-share": "1",
  effort: "1",
});

export const GEO_QUANTITY_COMBINE: Readonly<Record<GeoQuantity, CombineLaw>> = Object.freeze({
  stock: "transfer",
  inflow: "transfer",
  "output-requirement": "transfer",
  "supply-loss": "estimate",
  restriction: "estimate",
  "output-share": "estimate",
  effort: "residual",
});

/**
 * The families that may run at the DERIVED `bloc` rung, and the reason the third one may not.
 *
 * A bloc's network is its nations' network summed over the declared partition ({@link geoBlocNetwork}).
 * That sum is an identity for an EXTENSIVE quantity in one unit — a stock, a flow rate, a final demand, a
 * gross output — and every one of those is what `flow` and `impact` read.
 *
 * `game` reads `stake`, a DIMENSIONLESS standalone marginal return. Adding one country's index to another's
 * is not an aggregation of anything; it is arithmetic on a scale that has no zero and no addition. So there
 * is no bloc-level payoff to find a fixed point of, and rather than hand the solver a summed index and let
 * it emit an equilibrium of a quantity nobody declared, the stage is not built. (`impact` at this rung
 * inherits the standard aggregation bias of a coarsened input-output table — the coefficients of the summed
 * table are not the average of the fine ones. That is a known property of IO aggregation, stated here so it
 * is not mistaken for an error.)
 */
export const GEO_BLOC_FAMILIES: readonly GeoDynamics[] = ["flow", "impact"];

// ── The members: what kinds of thing a geo trial is made of ─────────────────────────────────────────

/**
 * A place a PROJECT declares, at any rung of the ladder — a firm, a building, a household, a person.
 *
 * This is the seam that makes "several buildings" or "one person" a DATA question rather than a code one.
 * The bundled first-party world carries nations and a handful of point entities and nothing else; a
 * project whose datasets name its own entities and say what rung they sit on (`lib/network.ts` reads that
 * off `metadata.entityLevel`, or takes it from the dataset's `entityKind`) gets bundle members at that
 * rung, a resolution node routing to it, and its dynamics governed there — with nothing here changing.
 *
 * What it does NOT get is geometry. A member with no location draws no mark, and the map simply does not
 * show it; the chart, the table, the readouts and Compare all do. Inventing a coordinate for a building
 * because a simulation would look better with one is the same class of mistake as inventing its output.
 *
 * There is deliberately no `parent` field. A dataset that declares a rung has not declared what CONTAINS
 * its entities, and a containment this module inferred would be an `expand` lineage nobody stated — see
 * the header.
 */
export interface GeoDeclaredMember {
  /** The project's own entity id, exactly as its datasets key it (`bldg-a3`, `firm-0042`). */
  entity: string;
  name: string;
  level: GeoLevel;
  /** Grouping for the bundle's layer field — a site, a portfolio, a cohort. */
  layer?: string;
}

function nationMember(c: CountryGeo): BundleMember {
  return {
    id: `nation:${c.iso}`,
    name: c.name,
    // The world region the bundled data DECLARES this country to be in. It is the member's layer because it
    // is what a user groups countries by — and, since it is a declaration and not a label, it is also what
    // the bloc aggregate keys on.
    layer: c.region,
    representations: [
      // The rung essentially all macro data is published at: one state vector per country.
      { level: "nation", kind: "state", source: `worldbank:${c.iso}` },
      // The same country as geometry — a different LADDER, carried on the same member, which is exactly
      // the case `sameLadder` exists to keep an economic resolution policy from accidentally selecting.
      { level: "organ", kind: "mesh", source: `naturalearth:${c.iso}` },
    ] satisfies Representation[],
  };
}

function pointMember(p: PointGeo): BundleMember {
  const level = GEO_POINT_LEVELS[p.kind];
  return {
    id: `${level}:${p.id}`,
    name: p.name,
    layer: p.kind,
    representations: [{ level, kind: "state", source: `geo-core:${p.id}` }],
  };
}

function declaredMember(m: GeoDeclaredMember): BundleMember {
  return {
    id: `${m.level}:${m.entity}`,
    name: m.name,
    layer: m.layer ?? m.level,
    representations: [{ level: m.level, kind: "state", source: `project:${m.entity}` }],
  };
}

/** The world regions the bundled countries declare, in first-seen order. */
export function geoWorldRegions(): string[] {
  return [...new Set(COUNTRIES.map((c) => c.region))];
}

/**
 * The bloc KEY a world region aggregates into — `"Middle East"` → `"middle-east"`.
 *
 * Slugged rather than used verbatim because the key becomes part of a member id (`bloc:middle-east`) that
 * other nodes, exports and saved selections have to be able to write down; the substrate refuses a key with
 * a space in it for exactly that reason. The human label rides alongside as the member's `name`.
 */
export function geoBlocKey(region: string): string {
  return region
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Which rungs the BUNDLED first-party world can materialize on its own — DERIVED from that world rather
 * than listed, so it cannot disagree with what the graph actually builds.
 *
 * `nation` from the country table; `region` and `firm` from the point table (a port or a chokepoint is
 * sub-national infrastructure, a fab or a mine is an establishment); `bloc` because every country declares
 * the world region it belongs to and that declaration aggregates.
 *
 * The remaining rungs are declared by the ladder and have no first-party source, and saying so is the whole
 * point — the alternative is an agency layer that silently resolves to nothing and reads as "there are no
 * agencies". This is a statement about the BUNDLED data, not about the mechanism: a project whose own
 * datasets declare places at a rung stages them there ({@link GeoGraphOptions.members}).
 */
export function stagedLevels(): GeoLevel[] {
  const staged = new Set<GeoLevel>();
  if (COUNTRIES.length) {
    staged.add("nation");
    if (geoWorldRegions().length) staged.add("bloc");
  }
  for (const p of POINTS) staged.add(GEO_POINT_LEVELS[p.kind]);
  return GEO_LEVELS.filter((l) => staged.has(l));
}

/** Whether the bundled world backs a rung, for the Layers tab's availability marks. */
export function isStaged(level: GeoLevel): boolean {
  return stagedLevels().includes(level);
}

// ── Restricting the trial's structure to one rung ────────────────────────────────────────────────────

/**
 * The trial's flow network as seen FROM ONE RUNG: the nodes that sit there, every flow that touches one of
 * them, and everything on the other end of those flows booked to the BOUNDARY ledger.
 *
 * This is what makes "a stage per rung" honest rather than a relabelling. A route table that names both
 * countries and chokepoints describes flows that cross rungs, and there are exactly three things a builder
 * can do with them: govern both rungs from one stage (which compiles to `level: "mixed"` and makes
 * `StageRuntime` drop every coupling touching it), drop the cross-rung flows (which silently deletes
 * declared data and breaks the ledger), or book them to the boundary — which is what a boundary account is
 * FOR, and which keeps `Σ stocks + Σ boundary ledger` exact at every rung independently.
 *
 * An edge with NEITHER end at this rung is not this rung's business and is left out entirely; it appears in
 * the ledger of the rung(s) it does touch.
 *
 * Returns the network UNCHANGED (by identity) when every node already sits at the requested rung, so the
 * ordinary single-rung trial pays nothing for this.
 */
export function geoNetworkAtLevel(net: GeoFlowNetwork, level: GeoLevel): GeoFlowNetwork {
  const nodes = net.nodes.filter((n) => geoRungOfMemberId(n.id) === level);
  if (nodes.length === net.nodes.length) return net;
  const ids = new Set(nodes.map((n) => n.id));
  const edges: GeoFlowEdge[] = [];
  const boundary = new Set<string>();
  for (const e of net.edges) {
    const fromIn = ids.has(e.from);
    const toIn = ids.has(e.to);
    if (!fromIn && !toIn) continue;
    edges.push(e);
    if (!fromIn) boundary.add(e.from);
    if (!toIn) boundary.add(e.to);
  }
  // A boundary the FULL network declared stays declared here, so an id the author called "the rest of the
  // world" never silently becomes a node of a narrower model.
  for (const b of net.boundary ?? []) if (!ids.has(b)) boundary.add(b);
  return {
    ...net,
    nodes,
    edges,
    ...(boundary.size ? { boundary: [...boundary].sort() } : {}),
  };
}

/**
 * The same trade, described one rung coarser: the national network summed over the DECLARED partition of
 * countries into world regions.
 *
 * Every quantity that survives the sum is EXTENSIVE and denominated in the network's one unit (which
 * `network.ts` enforces): stocks add, flow rates add, final demands add, gross outputs add. Two quantities
 * do NOT survive and are therefore absent rather than approximated:
 *
 *   • `stake` — a dimensionless index. See {@link GEO_BLOC_FAMILIES}.
 *   • `restriction` — a withheld FRACTION in [0,1]. The fraction a bloc withholds is a share of the bloc's
 *     outbound flow, which is not the sum (nor the mean) of its members' shares unless they all withhold
 *     the same amount. A shock declared on a country stays declared on that country.
 *
 * Intra-bloc flows become self-loops, which is correct on both readings: the ledger debits and credits one
 * account (a bloc's internal trade changes nothing about its position) and Leontief reads `z_ii` as
 * intra-industry consumption.
 */
export function geoBlocNetwork(
  net: GeoFlowNetwork,
  blocOf: (memberId: string) => string | null,
): GeoFlowNetwork {
  const national = geoNetworkAtLevel(net, "nation");
  const nodes = new Map<string, GeoFlowNode>();
  const map = (id: string): string | null => blocOf(id);
  const add = (id: string, apply: (n: GeoFlowNode) => void): void => {
    let node = nodes.get(id);
    if (!node) nodes.set(id, (node = { id }));
    apply(node);
  };
  const sum = (a: number | undefined, b: number | undefined): number | undefined =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

  for (const n of national.nodes) {
    const bloc = map(n.id);
    if (!bloc) continue;
    add(bloc, (into) => {
      const stock = sum(into.stock, n.stock);
      if (stock !== undefined) into.stock = stock;
      const demand = sum(into.finalDemand, n.finalDemand);
      if (demand !== undefined) into.finalDemand = demand;
      const output = sum(into.totalOutput, n.totalOutput);
      if (output !== undefined) into.totalOutput = output;
    });
  }

  const declaredBoundary = new Set(national.boundary ?? []);
  const rates = new Map<string, number>();
  const boundary = new Set<string>();
  const endpoint = (id: string): string | null => {
    if (declaredBoundary.has(id)) return id;
    const bloc = map(id);
    if (bloc) return bloc;
    // An endpoint at another rung is outside THIS partition, exactly as it is at the nation rung.
    boundary.add(id);
    return id;
  };
  for (const e of national.edges) {
    const from = endpoint(e.from);
    const to = endpoint(e.to);
    if (!from || !to) continue;
    const key = `${from}\u0000${to}`;
    rates.set(key, (rates.get(key) ?? 0) + e.rate);
  }
  for (const b of declaredBoundary) boundary.add(b);

  const edges: GeoFlowEdge[] = [...rates].map(([key, rate]) => {
    const [from, to] = key.split("\u0000");
    return { from: from!, to: to!, rate };
  });
  return {
    ...national,
    nodes: [...nodes.values()],
    edges,
    ...(boundary.size ? { boundary: [...boundary].sort() } : {}),
  };
}

// ── The two programs the document carries ────────────────────────────────────────────────────────────

/**
 * WHICH MEMBERS THE TRIAL'S STRUCTURE ACTUALLY NAMES — stamped onto the members themselves.
 *
 * The `select` wire carries the answer: one `group` node per rung holding the members the trial's declared
 * network names there. This node turns that wiring into a per-member quantity so the census downstream can
 * count it, and so a reader inspecting any member can see whether it is in the model or only on the map.
 * A trial's bundle is 63 places and its network commonly names three of them; a graph that cannot say which
 * three is the graph this one replaces.
 */
export const GEO_COVERAGE_PROGRAM = `{ inNetwork: 1 }`;

/**
 * The NAME of the coverage code node's output — an identifier the graph is wired by, never a word a reader
 * sees. It is spelled once here because the census program below reads the quantity it stamps.
 */
const COVERAGE_NODE_NAME = "coverage";

/**
 * The NAME the census publishes its record under, and therefore the identifier every router case spells:
 * `signals.census.present_nation`. Changing it silently rewrites every `when` expression below.
 */
const CENSUS_NODE_NAME = "census";

/**
 * THE CENSUS — how many places sit at each rung, and how many of them the trial's structure names.
 *
 * Every clause here used to be a TypeScript filter over lists this module happened to be holding. Written
 * as an expression over the bundle it counts THE DOCUMENT: `present` is what a resolution node actually
 * routed to that rung, `named` is what the `In the structure` wire marked, and the router below decides
 * from those two numbers rather than from anything this builder remembers.
 *
 * The rungs are written out one per line rather than looped, because the record's KEYS are what the router
 * reads (`signals.census.present_nation`) and this language builds no record with a computed key. Seven
 * lines that say the ladder is seven rungs is a fair trade for a policy a reader can check.
 */
export const GEO_CENSUS_PROGRAM = `
let at = rung -> filter(members, m -> m.level == rung);
let present = rung -> count(at(rung));
let named = rung -> count(filter(at(rung), m -> get(m.quantities, 'inNetwork', 0) > 0));
{
  present_bloc:       present('bloc'),
  present_nation:     present('nation'),
  present_region:     present('region'),
  present_agency:     present('agency'),
  present_firm:       present('firm'),
  present_household:  present('household'),
  present_individual: present('individual'),
  named_bloc:       named('bloc'),
  named_nation:     named('nation'),
  named_region:     named('region'),
  named_agency:     named('agency'),
  named_firm:       named('firm'),
  named_household:  named('household'),
  named_individual: named('individual')
}`.trim();

/**
 * THE BLOC AGGREGATE — a coarser population, built from a declaration the data already carries.
 *
 * The program keys each country by the world region its own record names, through a table on this node's
 * constants: the region label is a human string (`"Middle East"`) and a member id has to be writable
 * (`bloc:middle-east`), so the mapping is DECLARED here rather than derived by a string transformation
 * hidden in TypeScript. A country whose region has no entry aggregates into nothing and passes through
 * unchanged, which is the honest outcome for a place the partition does not cover.
 */
export const GEO_BLOC_PROGRAM = `
let key = get(params, member.layer, null);
key == null ? null : { key: key, name: member.layer }`.trim();

// ── Options ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * EVERY WORD this builder puts on a node, resolved by the render site and handed in.
 *
 * This module is pure and has no translator, and it must never be given one: `useTranslations` returns a
 * function bound to a React render, and a `t` travelling into a library as a parameter is invisible to the
 * catalog's own freshness gate — every key it touches is reported as an orphan, which is how translated
 * copy quietly rots. So what crosses the boundary is RESOLVED STRINGS, plus closures for the messages that
 * take arguments (`{count}`, `{level}`), and the whole bag arrives as ONE field on the options object so
 * `geoStageGraph` and the runtime that steps the same options (`lib/simulation.ts`) cannot disagree about
 * what a stage is called.
 *
 * The ids stay ids. A rung (`nation`), a family (`impact`), a point kind (`port`) and a quantity
 * (`supply-loss`) are document values the router's expressions name; the tables below are how each is
 * SAID, and the library reads a word out of them rather than title-casing an identifier — which was
 * generating English at render time in a file no extractor could see.
 */
export interface GeoGraphCopy {
  /** What each dynamics family is called — `app.geo.stageGraph.dynamics.*.label`. */
  dynamics: Readonly<Record<GeoDynamics, string>>;
  /** The node dock's group labels, keyed by the group ids of {@link GEO_STAGE_GROUPS}. */
  groups: Readonly<Record<GeoStageGroupId, string>>;
  /** One entry per node the builder names. */
  nodes: {
    regionGroup: (a: { region: string; count: number }) => string;
    nations: (a: { count: number }) => string;
    pointKind: (a: { kind: string; count: number; level: string }) => string;
    projectLevel: (a: { level: string; count: number }) => string;
    entities: string;
    blocs: (a: { count: number }) => string;
    world: string;
    rungPlaces: (a: { level: string }) => string;
    inStructureAt: (a: { level: string; count: number }) => string;
    coverage: string;
    census: string;
    router: string;
    stage: (a: { dynamics: string; level: string }) => string;
    couple: (a: { quantity: string; level: string }) => string;
    coupleAcross: (a: { quantity: string; from: string; to: string }) => string;
    map: string;
  };
  /** One case of the engagement router — "{dynamics} at {level}". */
  routerCase: (a: { dynamics: string; level: string }) => string;
  /** The word for a rung of the ladder. */
  rungs: Readonly<Record<GeoLevel, string>>;
  /** The word for a bundled point kind (`port` → "Ports"). */
  pointKinds: Readonly<Record<PointGeo["kind"], string>>;
  /** The word for a quantity on the coupling bus. */
  quantities: Readonly<Record<GeoQuantity, string>>;
  /** The Layers-tab availability marks — see {@link geoLevelOptions}. */
  levels: {
    blocHint: string;
    stagedHint: string;
    unstagedHint: (a: { level: string }) => string;
  };
}

export interface GeoGraphOptions {
  /**
   * THE WORDS, resolved once by the render site. Required, and on the options object rather than a second
   * argument, so the diagram in the Graph pane and the cohort the transport is stepping are worded from
   * the same bag — `lib/simulation.ts` forwards its whole `graph` here and never learns that copy exists.
   */
  copy: GeoGraphCopy;
  /** Rungs to ROUTE to — what the map draws. Absent = national only. Not what the dynamics govern. */
  levels?: GeoLevel[];
  /** Dynamics to engage. Absent = none: a map with no scenario run is a map, not a simulation. */
  dynamics?: GeoDynamics[];
  /** Restrict to these ISO alpha-2 countries. Absent = every country the world data carries. */
  countries?: string[];
  /**
   * Places the PROJECT declares, staged alongside the bundled world at whatever rung each names.
   *
   * A trial over several buildings or one person is this list plus the datasets that key to it. Nothing
   * about the graph, the runtime or the solvers is national — the ladder is general, and it is only the
   * bundled first-party data that stops at nations, points and the blocs those aggregate into.
   */
  members?: GeoDeclaredMember[];
  /**
   * The rung stages are built at WHEN THE TRIAL DECLARES NO STRUCTURE.
   *
   * With a network, the rungs the dynamics run at are the rungs that network's own nodes sit on — one
   * stage per family per rung, so a trial whose flows run between countries and through chokepoints
   * computes at both instead of silently dropping one. Without a network there is nothing to read a rung
   * off, and an engaged dynamic still has to be VISIBLE and report why it is not executing, so it is built
   * here. Absent = the first routed rung.
   */
  dynamicsLevel?: GeoLevel;
  docId?: string;
  /**
   * The STRUCTURE the engaged stages run on — the flow network plus each family's declared settings. Each
   * stage receives it with the network narrowed to that stage's own rung ({@link geoNetworkAtLevel}).
   *
   * ABSENT is a real answer and the honest default: the stages still compile, and the runtime reports them
   * as declared-not-executing, because a shock-propagation stage that was given no flow structure has
   * nothing to propagate through. There is deliberately no fallback network synthesised from centroids or
   * land areas — that would be an invented economy wearing a solver's authority.
   */
  solver?: GeoSolverParams;
}

// ── The graph ────────────────────────────────────────────────────────────────────────────────────────

/** A stage node id — `flow@nation`. The rung is IN the id, because two stages now share a family. */
export function geoStageId(family: GeoDynamics, level: GeoLevel): string {
  return `${family}@${level}`;
}

/**
 * The display groups the node dock collapses — STRUCTURE ONLY (nesting and initial state), declared as
 * data so the view never guesses the grouping.
 *
 * The labels are not here. They are `app.geo.stageGraph.groups.*`, resolved at the render site and handed
 * in as {@link GeoGraphCopy.groups}, which is keyed by exactly these ids — so a group added here without a
 * word does not compile.
 */
export const GEO_STAGE_GROUPS = {
  entities: {},
  "entities/nations": { parent: "entities" },
  "entities/points": { parent: "entities" },
  "entities/project": { parent: "entities" },
  "entities/blocs": { parent: "entities" },
  resolution: {},
  structure: { collapsed: true },
  logic: {},
  dynamics: {},
  coupling: { parent: "dynamics" },
  output: {},
} as const satisfies Record<string, { parent?: string; collapsed?: boolean }>;

/** One of the node dock's groups. */
export type GeoStageGroupId = keyof typeof GEO_STAGE_GROUPS;

/** The dock's groups, worded. */
function stageGroups(
  copy: GeoGraphCopy,
): Record<string, { label: string; parent?: string; collapsed?: boolean }> {
  const out: Record<string, { label: string; parent?: string; collapsed?: boolean }> = {};
  for (const id of Object.keys(GEO_STAGE_GROUPS) as GeoStageGroupId[]) {
    const group: { parent?: string; collapsed?: boolean } = GEO_STAGE_GROUPS[id];
    out[id] = { ...group, label: copy.groups[id] };
  }
  return out;
}

/**
 * Build the graph for one geo trial.
 *
 * ## The exchanges, and the one the runtime cannot deliver
 *
 * WITHIN a rung, a link is declared for each quantity one engaged family publishes and another reads
 * ({@link GEO_STAGE_CHANNELS}). Both ends govern the same rung's members, so the link survives compilation
 * and the bus moves it.
 *
 * ACROSS rungs, `flow` at `bloc` and `game` at `nation` have a real correspondence — the bloc's members ARE
 * those nations, recorded as lineage by the aggregate — and a real quantity to exchange: the supply loss a
 * bloc suffers is what scales each of its members' stake. The graph declares it, and `stagePlan` compiles
 * it with that lineage in `CouplingLink.across`.
 *
 * AND IT ARRIVES. `StageRuntime` resolves a link's ends over the union of `members` and both halves of
 * every `across` pair, so a link whose only correspondence is lineage is no longer mistaken for two stages
 * with nothing in common; `CouplingBus.transfer` then FANS THE COARSE VALUE OUT, delivering the bloc's
 * supply loss to each member nation under that nation's own id. This link is `coarse-to-fine`, which is
 * the direction that needs no arithmetic — every part reads what its parent published.
 *
 * The other direction is refused, and the refusal is worth knowing about before anyone declares one:
 * many nations rolling up into one bloc would mean COMBINING their values, and the runtime cannot know
 * whether the quantity adds (a stock), does not (a fraction), or neither (an index). Such a link is
 * dropped as `ambiguous-lineage`, and the way to state the combination is an `aggregate` node — whose
 * output is then a member with an identity to couple on.
 *
 * A SECOND, SMALLER LIMIT of the plan format, unchanged: a `CouplingLink` records the members an exchange
 * applies to, never its two endpoints, so within a rung `StageRuntime` re-derives the ends by ranking the
 * governing stages by SCALE. Stages at one rung tie, and the stable sort resolves the ends to the FIRST and
 * LAST stage in plan order. With all three families engaged that is `flow` ↔ `game`; the middle stage
 * (`impact`) publishes onto the bus but nothing is delivered TO it. Engage exactly two and both are ends.
 */
export function geoStageGraph(opts: GeoGraphOptions): OpGraph {
  const copy = opts.copy;
  const levels = opts.levels?.length ? opts.levels : (["nation"] as GeoLevel[]);
  const wanted = new Set(opts.dynamics ?? []);
  const isoFilter = opts.countries?.length ? new Set(opts.countries) : null;

  const nodes: GraphNode[] = [];
  const push = <T extends GraphNode>(n: T, group: GeoStageGroupId): T => {
    nodes.push(inGroup(n, group));
    return n;
  };

  // ── The places, ONE GROUP PER KIND OF THING ────────────────────────────────────────────────────────
  //
  // The single biggest legibility change. "Entities · 63" is a lump; seven world regions and four kinds of
  // point, each with its own count and its own rung, is the same document saying what is in it — and it is
  // the grouping the bundled data already declares rather than one invented here.
  const countries = COUNTRIES.filter((c) => !isoFilter || isoFilter.has(c.iso));
  const regionNames = [...new Set(countries.map((c) => c.region))];
  const regionGroups = regionNames.map((region) => {
    const of = countries.filter((c) => c.region === region);
    return push(
      stage.group(
        { members: of.map(nationMember) },
        [],
        copy.nodes.regionGroup({ region, count: of.length }),
        `group_region_${geoBlocKey(region)}`,
      ),
      "entities/nations",
    );
  });
  const nationsGroup = push(
    stage.group(
      {},
      regionGroups.map((g) => g.id),
      copy.nodes.nations({ count: countries.length }),
      "group_nations",
    ),
    "entities/nations",
  );

  const pointKinds = [...new Set(POINTS.map((p) => p.kind))];
  const pointGroups = pointKinds.map((kind) => {
    const of = POINTS.filter((p) => p.kind === kind);
    return push(
      stage.group(
        { members: of.map(pointMember) },
        [],
        copy.nodes.pointKind({
          kind: copy.pointKinds[kind],
          count: of.length,
          level: copy.rungs[GEO_POINT_LEVELS[kind]],
        }),
        `group_${kind}`,
      ),
      "entities/points",
    );
  });

  // A project's own places, grouped by the rung THEY declare — so "three buildings" is a box that says
  // three buildings rather than three more rows in a national list.
  const declared = opts.members ?? [];
  const declaredLevels = GEO_LEVELS.filter((l) => declared.some((m) => m.level === l));
  const declaredGroups = declaredLevels.map((level) => {
    const of = declared.filter((m) => m.level === level);
    return push(
      stage.group(
        { members: of.map(declaredMember) },
        [],
        copy.nodes.projectLevel({ level: copy.rungs[level], count: of.length }),
        `group_declared_${level}`,
      ),
      "entities/project",
    );
  });

  const entities = push(
    stage.group(
      {},
      [nationsGroup.id, ...pointGroups.map((g) => g.id), ...declaredGroups.map((g) => g.id)],
      copy.nodes.entities,
      "entities",
    ),
    "entities",
  );

  // ── The bloc rung: a DEFINITION CLUSTER over a declaration the data already carries ────────────────
  //
  //   [ Nations · 40 ]──▶[ World regions (aggregate) ]──▶  bloc:americas, bloc:europe, … (with lineage)
  //
  // `aggregate` REPLACES its parts, which is what "the population changed" means — so this sits on a branch
  // of its own and the World node below merges both descriptions back together. That is not undoing the
  // replacement: a bloc and a nation are two rungs of one ladder and a geo trial legitimately draws both at
  // once (the Resolution control is a multi-select), unlike the body's rib cage and its ribs, which are one
  // subject described two ways and must never coexist.
  const blocKeys = new Map(regionNames.map((r) => [r, geoBlocKey(r)] as const));
  const blocIds = new Map([...blocKeys].map(([region, key]) => [region, `bloc:${key}`] as const));
  const blocs = push(
    stage.aggregate(
      {
        language: EXPR_LANGUAGE,
        level: "bloc",
        kind: "state",
        prefix: "bloc",
        code: GEO_BLOC_PROGRAM,
        constants: Object.fromEntries(blocKeys),
        limit: Math.max(1, regionNames.length),
      },
      [nationsGroup.id],
      {},
      copy.nodes.blocs({ count: regionNames.length }),
      "agg_blocs",
    ),
    "entities/blocs",
  );

  const world = push(
    stage.group({}, [entities.id, blocs.id], copy.nodes.world, "world"),
    "entities",
  );

  // ── One node per RUNG: the population that lives there ─────────────────────────────────────────────
  //
  // Every resolution node and every stage takes its subject from one of these as a WIRE, which is the
  // single most important fact about either and used to be a 40-element `members` array buried in params.
  // A rung with nothing on it still gets its node, EMPTY — and that emptiness is load-bearing: a `select`
  // port that is connected-but-empty selects nothing, while an UNCONNECTED one selects everything, so an
  // absent wire would hand the `agency` resolution node the whole bundle and make it report every
  // firm-rung establishment as unroutable.
  const rungNodes = new Map<GeoLevel, string>();
  const rungGroup = (level: GeoLevel): string => {
    const held = rungNodes.get(level);
    if (held) return held;
    const upstream: string[] = [];
    if (level === "bloc") upstream.push(blocs.id);
    if (level === "nation") upstream.push(nationsGroup.id);
    for (const kind of pointKinds)
      if (GEO_POINT_LEVELS[kind] === level) upstream.push(`group_${kind}`);
    for (const g of declaredGroups) if (g.id === `group_declared_${level}`) upstream.push(g.id);
    const id = push(
      stage.group(
        {},
        upstream,
        copy.nodes.rungPlaces({ level: copy.rungs[level] }),
        `rung_${level}`,
      ),
      "entities",
    ).id;
    rungNodes.set(level, id);
    return id;
  };

  // ── Resolution: what is DRAWN, per rung. Deliberately outside the router's domain ──────────────────
  //
  // A resolution node answers "how is this described", which is the Layers tab's question; the router
  // answers "what runs", which is the trial's. Gating the first on the second would make switching a
  // dynamic off change what the map shows.
  const routed = GEO_LEVELS.filter((l) => levels.includes(l));
  let head = world.id;
  for (const level of routed) {
    head = push(
      stage.resolution(
        { level, policy: "at-most", kind: "state" },
        [head],
        copy.rungs[level],
        `res_${level}`,
        {
          select: [rungGroup(level)],
        },
      ),
      "resolution",
    ).id;
  }

  // ── The structure: which of these places the trial's own data actually names ───────────────────────
  const network = opts.solver?.network ?? null;
  const networkIds = new Set(network?.nodes.map((n) => n.id) ?? []);
  const blocNet = network
    ? geoBlocNetwork(network, (id) => blocOfNation(id, countries, blocIds))
    : null;
  const blocNamed = !!blocNet && blocNet.edges.length > 0;

  /** The rungs the dynamics run at: the ones the trial's structure names, else the declared fallback. */
  const named = new Set<GeoLevel>();
  for (const id of networkIds) {
    const rung = geoRungOfMemberId(id);
    if (rung) named.add(rung);
  }
  // `bloc` is the ONE rung this studio derives rather than reads. Every other rung is in play because the
  // trial's own data names entities there — a fact. A bloc-level model is a second description of the same
  // trade that nobody's data asked for, so running it by default would be the studio inventing a model and
  // then charging the user two sets of readouts for it. It engages when the trial ROUTES to the rung, which
  // is the request "describe this at world-region resolution", made in the Resolution control.
  if (blocNamed && levels.includes("bloc")) named.add("bloc");
  if (named.size === 0) named.add(opts.dynamicsLevel ?? levels[0] ?? "nation");
  const dynamicsLevels = GEO_LEVELS.filter((l) => named.has(l));

  const allMembers: BundleMember[] = [
    ...countries.map(nationMember),
    ...POINTS.map(pointMember),
    ...declared.map(declaredMember),
  ];
  const structureWires: string[] = [];
  for (const level of dynamicsLevels) {
    if (level === "bloc") {
      // The bloc network's nodes ARE every bloc the aggregate produced, so the wire is the aggregate
      // itself rather than a second list of ids that could disagree with it.
      if (blocNamed) structureWires.push(blocs.id);
      continue;
    }
    const of = allMembers.filter((m) => networkIds.has(m.id) && geoRungOfMemberId(m.id) === level);
    structureWires.push(
      push(
        stage.group(
          { members: of },
          [],
          copy.nodes.inStructureAt({ level: copy.rungs[level], count: of.length }),
          `sel_net_${level}`,
        ),
        "structure",
      ).id,
    );
  }

  const coverage = push(
    stage.expr(
      {
        language: EXPR_LANGUAGE,
        scope: "member",
        name: COVERAGE_NODE_NAME,
        code: GEO_COVERAGE_PROGRAM,
      },
      [head],
      { select: structureWires },
      copy.nodes.coverage,
      "code_coverage",
    ),
    "logic",
  );
  const census = push(
    stage.expr(
      { language: EXPR_LANGUAGE, scope: "graph", name: CENSUS_NODE_NAME, code: GEO_CENSUS_PROGRAM },
      [coverage.id],
      {},
      copy.nodes.census,
      "code_census",
    ),
    "logic",
  );

  // ── The engagement decision, as ONE router over the census ─────────────────────────────────────────
  const cases: RouterCase[] = [];
  for (const level of dynamicsLevels) {
    const families = level === "bloc" ? GEO_BLOC_FAMILIES : GEO_DYNAMICS_ORDER;
    for (const family of families) {
      cases.push({
        label: copy.routerCase({ dynamics: copy.dynamics[family], level: copy.rungs[level] }),
        // Two tests, and both matter: the user asked for this family, AND this rung has places on the wire
        // for it to govern. A rung nothing routed to is a stage governing nothing, which the runtime would
        // report as `no-members` — true, and less useful than the document saying it never engaged.
        when: `params.${family} && signals.census.present_${level} > 0`,
        enable: [geoStageId(family, level)],
      });
    }
  }
  const router = push(
    stage.router(
      {
        language: EXPR_LANGUAGE,
        cases,
        constants: {
          flow: wanted.has("flow"),
          impact: wanted.has("impact"),
          game: wanted.has("game"),
        },
      },
      [coverage.id],
      { signals: [census.id] },
      copy.nodes.router,
      "router",
    ),
    "logic",
  );
  head = router.id;

  // ── The stages: one per family per rung, each governing that rung alone ────────────────────────────
  const engagedAt = new Map<GeoLevel, string[]>();
  for (const level of dynamicsLevels) {
    const families = level === "bloc" ? GEO_BLOC_FAMILIES : GEO_DYNAMICS_ORDER;
    const select = [rungGroup(level)];
    const at: string[] = [];
    for (const family of families) {
      const id = geoStageId(family, level);
      head = push(
        stage.solver(
          { solver: family, params: payloadAt(opts.solver, level, blocNet), members: [] },
          [head],
          { select },
          copy.nodes.stage({ dynamics: copy.dynamics[family], level: copy.rungs[level] }),
          id,
        ),
        "dynamics",
      ).id;
      if (wanted.has(family)) at.push(id);
    }
    if (at.length) engagedAt.set(level, at);
  }

  // ── The exchanges ─────────────────────────────────────────────────────────────────────────────────
  for (const [level, at] of engagedAt) {
    if (at.length < 2) continue;
    const families = at.map((id) => id.slice(0, id.indexOf("@")) as GeoDynamics);
    for (const quantity of exchangedQuantities(families)) {
      push(
        stage.couple(
          {
            quantity,
            combine: GEO_QUANTITY_COMBINE[quantity],
            unit: GEO_QUANTITY_UNIT[quantity],
            direction: "two-way",
          },
          [at[0]!],
          [at[at.length - 1]!],
          copy.nodes.couple({ quantity: copy.quantities[quantity], level: copy.rungs[level] }),
          `couple_${quantity}_${level}`,
        ),
        "coupling",
      );
    }
  }
  // The one CROSS-RUNG exchange geo can state: a bloc's supply loss scales its member nations' stakes. The
  // correspondence is the aggregate's lineage, it reaches the plan as `CouplingLink.across`, and the
  // runtime fans it out to each member nation — see the doc comment above, including why the OPPOSITE
  // direction would be refused rather than combined.
  const blocFlow = engagedAt.get("bloc")?.find((id) => id.startsWith("flow@"));
  const nationGame = engagedAt.get("nation")?.find((id) => id.startsWith("game@"));
  if (blocFlow && nationGame) {
    push(
      stage.couple(
        {
          quantity: "supply-loss",
          combine: GEO_QUANTITY_COMBINE["supply-loss"],
          unit: GEO_QUANTITY_UNIT["supply-loss"],
          direction: "coarse-to-fine",
        },
        [blocFlow],
        [nationGame],
        copy.nodes.coupleAcross({
          quantity: copy.quantities["supply-loss"],
          from: copy.rungs.bloc,
          to: copy.rungs.nation,
        }),
        "couple_supply-loss_bloc_nation",
      ),
      "coupling",
    );
  }

  push(stage.output({ role: "viewport" }, [head], copy.nodes.map, "map"), "output");
  return stageGraph(opts.docId ?? "geo", nodes, { groups: stageGroups(copy) });
}

/** Which bloc a national member id belongs to, from the world region its country record declares. */
function blocOfNation(
  memberId: string,
  countries: readonly CountryGeo[],
  blocIds: ReadonlyMap<string, string>,
): string | null {
  const iso = memberId.startsWith("nation:") ? memberId.slice("nation:".length) : null;
  if (!iso) return null;
  const region = countries.find((c) => c.iso === iso)?.region;
  return (region && blocIds.get(region)) ?? null;
}

/**
 * The payload ONE stage carries: the trial's declared settings with the network narrowed to that stage's
 * rung. An absent `solver` stays an EMPTY object, which is what makes the runtime say `no-stage-params`
 * ("this trial's data carries no structure") rather than `nothing-to-do` ("it holds nothing this dynamic
 * reads") — two different facts with two different fixes.
 *
 * `SolverParams.params` is the substrate's opaque payload bag (`Record<string, unknown>`); this is the one
 * place geo's typed shape crosses into it, exactly as `stageSpecFor` casts it back out on the way to a
 * solver factory.
 */
function payloadAt(
  solver: GeoSolverParams | undefined,
  level: GeoLevel,
  blocNet: GeoFlowNetwork | null,
): Record<string, unknown> {
  if (!solver) return {};
  const network = solver.network
    ? level === "bloc"
      ? blocNet
      : geoNetworkAtLevel(solver.network, level)
    : undefined;
  const out: GeoSolverParams = { ...solver };
  if (network) out.network = network;
  else delete out.network;
  return out as unknown as Record<string, unknown>;
}

/**
 * The quantities two or more engaged families actually exchange: one publishes it and another reads it.
 *
 * A `couple` node for a quantity neither side speaks is a drawn exchange that cannot happen, and the
 * version this replaces drew two of them between every pair of stages regardless. `flow` beside `impact`
 * now draws none, which is the truth: both READ `restriction` and neither publishes it.
 */
export function exchangedQuantities(families: readonly GeoDynamics[]): GeoQuantity[] {
  const out = new Set<GeoQuantity>();
  for (const publisher of families) {
    for (const quantity of GEO_STAGE_CHANNELS[publisher].publishes) {
      for (const reader of families) {
        if (reader === publisher) continue;
        if (GEO_STAGE_CHANNELS[reader].reads.includes(quantity)) out.add(quantity);
      }
    }
  }
  return [...out].sort();
}

/**
 * The economic ladder, for a Layers-tab control. Coarsest first, each marked with whether it is staged.
 *
 * The rung ids stay ids and the words are the caller's — the same contract as {@link GeoGraphCopy}, and
 * for the same reason: this used to title-case the identifier and assemble the availability sentence in
 * English, inside a library no translator can reach.
 */
export function geoLevelOptions(
  copy: Pick<GeoGraphCopy, "rungs" | "levels">,
): { value: string; label: string; hint: string }[] {
  return GEO_LEVELS.map((level) => ({
    value: level,
    label: copy.rungs[level],
    hint: isStaged(level)
      ? level === "bloc"
        ? copy.levels.blocHint
        : copy.levels.stagedHint
      : copy.levels.unstagedHint({ level }),
  }));
}

/** Sanity: the rungs this module offers must be real rungs of the shared economic ladder. */
export const GEO_LEVELS_ARE_ECONOMIC = GEO_LEVELS.every((l) =>
  (ECONOMIC_SCALES as readonly string[]).includes(l),
);

/**
 * The solver families this studio STEPS — the value a studio's `StudioStageGraph.executes` should name.
 *
 * Each is a system kind of the one simulation format (`flow` → `ledger`, `impact` → `leontief`, `game` → `game`),
 * so a studio spreading this list claims exactly the families the one engine runs.
 */
export { GEO_SOLVER_KINDS } from "./flowNetwork";
export type { GeoSolverParams } from "./flowNetwork";

/** Every dynamic the studio offers must have a registered solver family — a control that lies is a bug. */
export const GEO_DYNAMICS_ARE_SOLVED = GEO_DYNAMICS_OPTIONS.every((o) =>
  (GEO_SOLVER_KINDS as readonly string[]).includes(o.value),
);
