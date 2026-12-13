/**
 * **The declared structure a geo trial runs on** — one {@link GeoFlowNetwork} per trial, and the bridge that builds
 * it from the observations geo's data already has.
 *
 * The three families that run on it — `flow` (a conserved stock-and-flow ledger), `impact` (the open static Leontief
 * model) and `game` (the linear-quadratic network game's interior Nash equilibrium) — are not here any more: they are
 * the `ledger`, `leontief` and `game` systems of the one simulation format (docs/formats.md § simulations, entities;
 * `packages/domain/world/sim-entities.js`), and `./simulation` compiles a trial into one `.sim.json` scene the one
 * engine steps. What they are, still, and what none of them may be used for: all three are STRUCTURAL — an
 * accounting identity, a requirements calculation, an equilibrium of DECLARED payoffs — never a forecast, an
 * estimate or a measurement, and every number they emit is `simulated`, never `observed`.
 *
 * One shared network: declared nodes carrying a stock / final demand / total output / stake / restriction, and
 * declared directed edges carrying a rate. That is deliberately the shape geo's data ALREADY has — a `route`-kind
 * dataset keys its observations `"ORIGIN>DEST"`, which is exactly a directed edge, and every other dataset is
 * per-entity, which is exactly a node attribute. Nothing here invents an economy: there is no default network and no
 * default payoff. Node ids are bundle member ids on the ECONOMIC ladder (`nation:US`, `region:cp-hormuz`).
 *
 * Pure and deterministic.
 */
import { geoMemberIdOf } from "./rungs";


// ── The declared structure every geo stage runs on ───────────────────────────────────────────────────

/** One entity in the network, addressed by its BUNDLE MEMBER id so publications land on the right member. */
export interface GeoFlowNode {
  /** Bundle member id — `nation:US`, `region:cp-hormuz`. */
  id: string;
  /** Stock held at t₀, in the network's `unit`. Absent = 0. Read by `flow`. */
  stock?: number;
  /**
   * Final demand for this node's output, in `unit` per `rateUnitSeconds`. Read by `impact` as the `f`
   * vector. Deliveries along edges to a declared BOUNDARY id are added to it (exports are final demand).
   */
  finalDemand?: number;
  /**
   * Total gross output `xⱼ`, when the source table publishes it. Read by `impact` to normalize the
   * technical coefficients. ABSENT ⇒ derived from the row balance `xᵢ = Σⱼ zᵢⱼ + fᵢ`, which is the
   * identity a consistent input-output table satisfies exactly; the solver reports the residual between
   * a declared `totalOutput` and that derivation rather than silently preferring one.
   */
  totalOutput?: number;
  /** Standalone marginal return `aᵢ`. Read by `game`. Absent = 0 — a player with no declared stake. */
  stake?: number;
  /**
   * An EXOGENOUS withheld fraction in [0,1] this node applies to its own outbound flows / final demand —
   * the scenario's declared shock (what a `.shock.tsx` compiles to). Compounded with anything the
   * coupling bus delivers: total withheld = 1 − (1 − declared)·(1 − coupled).
   */
  restriction?: number;
}

/** A directed flow between two entities. `rate` is a NON-NEGATIVE quantity per `rateUnitSeconds`. */
export interface GeoFlowEdge {
  from: string;
  to: string;
  rate: number;
}

/**
 * The one structure all three stages read, each in its own way:
 *   • `flow`   reads `stock` + `edges` as a stock-and-flow ledger;
 *   • `impact` reads `edges` as the interindustry matrix `Z` and `finalDemand` as `f`;
 *   • `game`   reads `edges` as the interaction matrix `G` and `stake` as `a`.
 */
export interface GeoFlowNetwork {
  /** The unit every stock and rate is denominated in. Carried and reported, never converted. */
  unit: string;
  /**
   * Seconds in the rate's own time denominator (86400 for a per-day rate, 31_557_600 for per-year).
   * Default 1 — i.e. rates are per solver-second. This is the ONE place solver time meets calendar time;
   * getting it wrong scales every integrated stock and nothing else.
   */
  rateUnitSeconds?: number;
  nodes: GeoFlowNode[];
  edges: GeoFlowEdge[];
  /**
   * Ids that are explicitly OUTSIDE the modelled set — the rest of the world, an unmodelled sector.
   * An edge endpoint that is neither a declared node nor a declared boundary is a TOPOLOGY ERROR naming
   * the id, never a silent boundary: a typo'd member id would otherwise become "exports", and the ledger
   * would balance perfectly around a country that does not exist.
   */
  boundary?: string[];
}

/** Per-family settings, carried on the stage's own `params`. */
export interface GeoSolverParams {
  network?: GeoFlowNetwork;
  impact?: GeoImpactParams;
  game?: GeoGameParams;
}

export interface GeoImpactParams {
  /** Relative L1 tolerance on a Neumann round's contribution. Default the format's, 1e-10. */
  tolerance?: number;
  /** Rounds after which the solve is reported unconverged (a diverging series is refused). Default 10,000. */
  maxRounds?: number;
}

export interface GeoGameParams {
  /**
   * The complementarity λ multiplying the interaction matrix. REQUIRED and deliberately undefaulted: a
   * default λ would be an invented behavioural parameter wearing a solver's authority. The interior Nash
   * equilibrium exists and is unique iff λ·ρ(G) < 1; the solver refuses (loudly) when the series diverges.
   */
  complementarity: number;
  /** Relative L1 tolerance on a best-response round. Default the format's, 1e-10. */
  tolerance?: number;
  /** Rounds after which the solve is reported unconverged (a diverging series is refused). Default 10,000. */
  maxRounds?: number;
}

/** Every family a trial can engage — the list a studio's `executes` declaration names (each a system kind of the one format). */
export const GEO_SOLVER_KINDS = ["flow", "impact", "game"] as const;

export type GeoSolverKind = (typeof GEO_SOLVER_KINDS)[number];


function clamp01(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ── Building a network from the data the studio actually has ─────────────────────────────────────────

/**
 * The entity ↔ member id mapping, re-exported from `./rungs`.
 *
 * It lives there rather than here because THREE modules have to agree on which rung an entity sits at —
 * this one (so a publication lands on the member a stage governs), `./stageGraph` (so that member exists)
 * and `./network` (so a project's own table is read at the rung it declares). They used to be three tables
 * and they had drifted: a fab was a `firm` to one and a `region` to another, which is a member no
 * publication ever reaches and nothing anywhere reports.
 */
export { geoEntityIdOf, geoMemberIdOf } from "./rungs";

export interface GeoNetworkFromObservations {
  unit: string;
  rateUnitSeconds?: number;
  /** `route`-kind observations: `entity` is `"ORIGIN>DEST"` over the studio's entity id vocabulary. */
  flows: readonly { entity: string; value: number | null }[];
  /** Per-entity observations feeding each node attribute. */
  stocks?: readonly { entity: string; value: number | null }[];
  finalDemand?: readonly { entity: string; value: number | null }[];
  totalOutput?: readonly { entity: string; value: number | null }[];
  stakes?: readonly { entity: string; value: number | null }[];
  restrictions?: readonly { entity: string; value: number | null }[];
  /** Entity ids to treat as outside the modelled set rather than as nodes. */
  boundary?: readonly string[];
  /** Override the entity → member id mapping (a project with its own id scheme). */
  memberOf?: (entity: string) => string | null;
}

/**
 * Build a {@link GeoFlowNetwork} from the observation rows geo datasets already carry.
 *
 * This is the bridge and it does no modelling: a `"US>CN"` row becomes one directed edge, a per-entity row
 * becomes one node attribute, and an entity that resolves to no known location is DROPPED (the same thing
 * the World Bank / Comtrade normalizers do with an aggregate row). Nothing is imputed, interpolated or
 * estimated — a missing value stays missing rather than becoming a zero that reads like a measurement.
 */
export function geoFlowNetworkFromObservations(input: GeoNetworkFromObservations): GeoFlowNetwork {
  const memberOf = input.memberOf ?? geoMemberIdOf;
  const boundary = new Set<string>();
  for (const b of input.boundary ?? []) boundary.add(b);

  const nodes = new Map<string, GeoFlowNode>();
  const nodeFor = (entity: string): GeoFlowNode | null => {
    if (boundary.has(entity)) return null;
    const id = memberOf(entity);
    if (!id) return null;
    let node = nodes.get(id);
    if (!node) nodes.set(id, (node = { id }));
    return node;
  };
  const attribute = (
    rows: readonly { entity: string; value: number | null }[] | undefined,
    set: (node: GeoFlowNode, value: number) => void,
  ): void => {
    for (const row of rows ?? []) {
      if (row.value === null || !Number.isFinite(row.value)) continue;
      const node = nodeFor(row.entity);
      if (node) set(node, row.value);
    }
  };

  const edges: GeoFlowEdge[] = [];
  for (const row of input.flows) {
    if (row.value === null || !Number.isFinite(row.value) || row.value < 0) continue;
    const [origin, dest] = row.entity.split(">");
    if (!origin || !dest) continue;
    const from = boundary.has(origin) ? origin : memberOf(origin);
    const to = boundary.has(dest) ? dest : memberOf(dest);
    if (!from || !to) continue;
    if (!boundary.has(origin)) nodeFor(origin);
    if (!boundary.has(dest)) nodeFor(dest);
    edges.push({ from, to, rate: row.value });
  }

  attribute(input.stocks, (n, v) => (n.stock = v));
  attribute(input.finalDemand, (n, v) => (n.finalDemand = v));
  attribute(input.totalOutput, (n, v) => (n.totalOutput = v));
  attribute(input.stakes, (n, v) => (n.stake = v));
  attribute(input.restrictions, (n, v) => (n.restriction = clamp01(v)));

  return {
    unit: input.unit,
    ...(input.rateUnitSeconds !== undefined ? { rateUnitSeconds: input.rateUnitSeconds } : {}),
    nodes: [...nodes.values()],
    edges,
    ...(boundary.size ? { boundary: [...boundary] } : {}),
  };
}
