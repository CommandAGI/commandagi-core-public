/**
 * **Which rung of the economic ladder a geo entity sits on** — one vocabulary, read by three modules.
 *
 * `stageGraph.ts` declares bundle members at a rung, `solvers.ts` maps a dataset entity id to the member
 * id a publication lands on, and `network.ts` decides which rung a project's own table describes. Those
 * three answers have to be THE SAME answer: a facility staged at `firm` whose network node is keyed
 * `region:fab-…` is a member no publication ever reaches, and nothing anywhere reports it — the stage runs,
 * the solver publishes, and the numbers simply never appear on the map.
 *
 * They used to be three tables in three files and they had already drifted: `network.ts` said a facility or
 * a mine is an establishment (a `firm`) while `stageGraph.ts` staged every bundled point at `region` and
 * `solvers.ts` keyed every non-country `region:`. This module is the one table, so the drift is not
 * expressible.
 *
 * Pure: no React, no store, no graph. It imports the bundled world's TYPES and its `entityLocation`, and
 * nothing else.
 */
import { entityLocation, type PointGeo } from "./world";
import type { ScaleLevel } from "@commandagi/document/stage";

/**
 * The economic rungs this studio offers, coarsest first — the WHOLE ladder, because a geo trial is a
 * selection of places at some scale and every one of these is a scale places come at: the globe as blocs,
 * a map as nations or regions, several buildings as firms, one person as an individual.
 *
 * Offering a rung is not claiming to have data for it — `stagedLevels()` in `./stageGraph` answers that
 * separately, and the Layers tab marks each one.
 */
export const GEO_LEVELS = [
  "bloc",
  "nation",
  "region",
  "agency",
  "firm",
  "household",
  "individual",
] as const satisfies readonly ScaleLevel[];

export type GeoLevel = (typeof GEO_LEVELS)[number];

const GEO_LEVEL_SET: ReadonlySet<string> = new Set<string>(GEO_LEVELS);

/** Whether a string is one of the economic rungs this studio offers. */
export function isGeoLevel(value: string | undefined | null): value is GeoLevel {
  return !!value && GEO_LEVEL_SET.has(value);
}

/**
 * What each BUNDLED point entity IS, and therefore which rung it sits on.
 *
 * Each row is a modelling claim and is written down rather than inferred. A port or a maritime chokepoint
 * is a piece of sub-national infrastructure — a `region`. A semiconductor fab or a mine is an
 * ESTABLISHMENT: one site, one operator, one production decision, which is exactly what the ladder calls a
 * `firm`. Collapsing the two (every point at `region`, which is what shipped) is not a small
 * simplification: it puts a fab and the Strait of Hormuz in one population, so a trial that wanted its
 * dynamics over establishments got a strait in the set.
 */
export const GEO_POINT_LEVELS: Readonly<Record<PointGeo["kind"], GeoLevel>> = Object.freeze({
  port: "region",
  chokepoint: "region",
  facility: "firm",
  mine: "firm",
});

/**
 * Which rung a DATASET's entities sit on, by the `entityKind` it already declares.
 *
 * This is the fallback, not the statement: a dataset says its rung outright in `metadata.entityLevel`, and
 * this table is what an ordinary geo dataset means when it does not.
 *
 * `route` is absent on purpose. A route dataset's entities are `"ORIGIN>DEST"` pairs, and the pair says
 * nothing about what its ENDPOINTS are — so a route table over entities the bundled world does not know
 * must declare `metadata.entityLevel` or its rows are dropped. Guessing the rung of a strait from the fact
 * that something ships through it is exactly the invention this applet refuses everywhere else.
 */
export const GEO_ENTITY_LEVELS: Readonly<Record<string, GeoLevel | undefined>> = Object.freeze({
  country: "nation",
  region: "region",
  city: "region",
  port: GEO_POINT_LEVELS.port,
  chokepoint: GEO_POINT_LEVELS.chokepoint,
  facility: GEO_POINT_LEVELS.facility,
  mine: GEO_POINT_LEVELS.mine,
});

/**
 * The rung a BUNDLE MEMBER id names — the prefix, checked against the ladder.
 *
 * `null` for an id whose prefix is not a rung (a member some other domain declared), never a guess. Every
 * caller that ranks or partitions by rung goes through this, so "what rung is this member on?" has one
 * answer and a member nobody can place is visibly unplaceable rather than silently national.
 */
export function geoRungOfMemberId(memberId: string): GeoLevel | null {
  const colon = memberId.indexOf(":");
  if (colon <= 0) return null;
  const prefix = memberId.slice(0, colon);
  return isGeoLevel(prefix) ? prefix : null;
}

/**
 * Map a dataset entity id to its bundle member id, matching what `geoStageGraph` declares.
 *
 * `null` for an entity the bundled world cannot place — the caller then asks the project's own datasets
 * what rung it declared (`network.ts`), and drops it if they declared none.
 */
export function geoMemberIdOf(entity: string): string | null {
  const resolved = entityLocation(entity);
  if (!resolved) return null;
  if (resolved.kind === "country") return `nation:${entity}`;
  // A point named by its coordinates (a geo: URI) is no member of the bundled world's graph.
  if (resolved.kind === "place") return null;
  return `${GEO_POINT_LEVELS[resolved.kind]}:${entity}`;
}

/**
 * The DATASET entity id a bundle member id refers to.
 *
 * Solvers publish onto members (`nation:US`) because that is what a stage governs; every map renderer,
 * legend and table in this applet is keyed on the entity id (`US`) because that is what a dataset carries.
 * One function, beside its inverse, so a simulated value and a measured one can be drawn on the same
 * polygon without either surface inventing its own translation.
 */
export function geoEntityIdOf(memberId: string): string {
  const colon = memberId.indexOf(":");
  return colon >= 0 ? memberId.slice(colon + 1) : memberId;
}
