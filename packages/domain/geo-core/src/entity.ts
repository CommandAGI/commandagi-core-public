/**
 * **A GEO ENTITY — the durable thing sources make claims about.**
 *
 * ## The field this type does not have
 *
 * A {@link GeoEntity} has no `position`, no `lat`, no `lon`, and no `lastSeen`. That absence is the
 * single most load-bearing decision in this package.
 *
 * The shape everybody reaches for first is `{ id, name, lat, lon, updatedAt }` — one row per thing,
 * overwritten by whichever source spoke last. It is compact, it renders immediately, and it is a
 * lie: two sources that disagree produce a row that shows one of them with no indication the other
 * exists, "when was this true" is unanswerable, and an entity's history is destroyed on every
 * update. By the time anyone asks "why does this vessel show as being in two places", the evidence
 * has been overwritten several thousand times.
 *
 * So: **an entity's position is a FUNCTION of its observations** (`track.ts`), and this type carries
 * only what is true of the thing regardless of who is looking — its identity, what kind of thing it
 * is, the ids other sources know it by, and its structural footprint where it has one.
 *
 * ## A footprint is not a position
 *
 * {@link GeoFootprint} is the extent of something that does not move: a country's polygon, a port's
 * berth circle, a sensor's coverage area. It belongs on the entity because it is a property of the
 * thing rather than a claim about where it currently is. A vessel has no footprint; a country has
 * nothing else.
 *
 * ## Identity is claimed by sources, and the claims can conflict
 *
 * {@link EntityAlias} is `(sourceId, externalId)` — the id ONE source uses. An entity carries the
 * set. That is what makes {@link "./observation"}'s `correlate()` able to say "these two
 * observations are about the same thing, and here is who asserted the link", and what makes an
 * unresolved link representable instead of arbitrated by whoever wrote first.
 */

import type { BoundingBox, GeoPoint, LinearRing } from "./wgs84.js";
import { assertGeoPoint, assertRing, bboxContains, ringContains, greatCircleDistanceM } from "./wgs84.js";

// ─── Kinds ───────────────────────────────────────────────────────────────────

/**
 * What kind of thing an entity is. OPEN at the wire — the same discipline as `ResourceKind` in
 * `packages/domain/core/src/resource-ref.ts`, and for the same reason: a kind the platform has not
 * registered yet must be addressable rather than rejected. {@link KNOWN_GEO_ENTITY_KINDS} is what is
 * known, not what is legal, and an unknown kind is INERT (no declared footprint semantics) rather
 * than permissive.
 */
export type GeoEntityKind = string;

/** The entity kinds this substrate knows how to reason about. */
export const KNOWN_GEO_ENTITY_KINDS = [
  // fixed places
  "country",
  "region",
  "city",
  "port",
  "chokepoint",
  "facility",
  "mine",
  "berth",
  "airspace",
  // movers
  "vessel",
  "aircraft",
  "satellite",
  "vehicle",
  "robot",
  "person",
  "embodiment",
  // abstractions carried on the map
  "route",
  "commodity",
  "area",
  "sensor",
  "camera",
] as const;
export type KnownGeoEntityKind = (typeof KNOWN_GEO_ENTITY_KINDS)[number];

/** True when the platform has declared semantics for this kind. Unknown is inert, never permissive. */
export function isKnownGeoEntityKind(kind: GeoEntityKind): kind is KnownGeoEntityKind {
  return (KNOWN_GEO_ENTITY_KINDS as readonly string[]).includes(kind);
}

// ─── The durable id ──────────────────────────────────────────────────────────

/**
 * WHICH REVISION of an entity a reference names. `live` follows it; `pinned` names a content digest
 * and never moves. Mirrors `ResourceRevision` exactly, so an entity ref embedded in a signed market
 * term behaves the way every other subject in a contract does.
 */
export type GeoEntityRevision = { readonly kind: "live" } | { readonly kind: "pinned"; readonly digest: string };

/** A durable reference to an entity. Canonical string form: `geo:<kind>:<id>`, `…@<digest>` pinned. */
export interface GeoEntityRef {
  readonly kind: GeoEntityKind;
  readonly id: string;
  /**
   * Absent means LIVE. Optional rather than defaulted, for the reason `ResourceRef.revision` gives:
   * this type is embedded in signed market terms, and materializing a default would move the pin of
   * every already-signed document.
   */
  readonly revision?: GeoEntityRevision;
}

/** `geo:<kind>:<id>`, or `geo:<kind>:<id>@<digest>` when pinned. */
export function formatGeoEntityRef(ref: GeoEntityRef): string {
  const base = `geo:${ref.kind}:${ref.id}`;
  return ref.revision?.kind === "pinned" ? `${base}@${ref.revision.digest}` : base;
}

/**
 * Parse the canonical form, or `null` when it is not one.
 *
 * Ids may contain colons — only the first two segments are structural — matching
 * `parseResourceRef`'s tolerance, and for the same reason: ids are opaque and this package does not
 * get to decide what is in them.
 */
export function parseGeoEntityRef(s: string | null | undefined): GeoEntityRef | null {
  if (!s) return null;
  const m = /^geo:([a-z0-9_-]+):(.+)$/i.exec(s);
  if (!m) return null;
  const kind = m[1]!;
  const rest = m[2]!;
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    const digest = rest.slice(at + 1);
    if (digest.length > 0 && !digest.includes(":")) {
      return { kind, id: rest.slice(0, at), revision: { kind: "pinned", digest } };
    }
  }
  return { kind, id: rest };
}

/** Do two refs name the same entity, ignoring revision? */
export function sameEntity(a: GeoEntityRef, b: GeoEntityRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

// ─── Footprint ───────────────────────────────────────────────────────────────

/**
 * The extent of something that does not move. Not a position — see this module's header.
 *
 * `polygon` carries only an exterior ring. Holes are a rendering and an area-computation concern,
 * and this substrate's containment question ("is the ship in the port") has never needed one; when
 * something does need holes it gets an explicit `multipolygon` variant with the winding rule stated,
 * not an optional `holes` field that half the call sites forget.
 */
export type GeoFootprint =
  | { readonly kind: "point"; readonly point: GeoPoint }
  | { readonly kind: "circle"; readonly center: GeoPoint; readonly radiusM: number }
  | { readonly kind: "bbox"; readonly bbox: BoundingBox }
  | { readonly kind: "polygon"; readonly ring: LinearRing };

/** THROW unless the footprint is well-formed. */
export function assertFootprint(f: GeoFootprint): void {
  switch (f.kind) {
    case "point":
      assertGeoPoint(f.point, "footprint point");
      return;
    case "circle":
      assertGeoPoint(f.center, "footprint center");
      if (!(f.radiusM > 0)) throw new Error(`footprint circle: radiusM must be > 0 (got ${f.radiusM})`);
      return;
    case "bbox":
      assertGeoPoint({ lon: f.bbox.west, lat: f.bbox.south }, "footprint bbox sw");
      assertGeoPoint({ lon: f.bbox.east, lat: f.bbox.north }, "footprint bbox ne");
      return;
    case "polygon":
      assertRing(f.ring, "footprint ring");
      return;
  }
}

/** Is a point inside this footprint? A `point` footprint contains only itself, exactly. */
export function footprintContains(f: GeoFootprint, p: GeoPoint): boolean {
  assertFootprint(f);
  assertGeoPoint(p);
  switch (f.kind) {
    case "point":
      return f.point.lon === p.lon && f.point.lat === p.lat;
    case "circle":
      return greatCircleDistanceM(f.center, p) <= f.radiusM;
    case "bbox":
      return bboxContains(f.bbox, p);
    case "polygon":
      return ringContains(f.ring, p);
  }
}

// ─── The entity ──────────────────────────────────────────────────────────────

/**
 * ONE SOURCE'S NAME FOR AN ENTITY.
 *
 * `assertedBy` is who claims the link, and it is required. An alias with no asserter is an identity
 * claim nobody signed — which is precisely the state that lets a bad merge propagate with no way to
 * find out where it came from.
 */
export interface EntityAlias {
  /** The source that uses this id. */
  readonly sourceId: string;
  /** That source's own id for the entity. */
  readonly externalId: string;
  /** Who asserted that this alias names THIS entity: a source id, an operator, or a matcher's id. */
  readonly assertedBy: string;
  readonly assertedAt: number;
}

/**
 * A durable geo thing.
 *
 * Note again what is NOT here: no position, no velocity, no last-seen timestamp, no "current" value
 * of anything. Those are observations, and they live in `observation.ts` / `track.ts`.
 */
export interface GeoEntity {
  readonly ref: GeoEntityRef;
  /** A display name, when one is agreed. Not authoritative — sources disagree about names too. */
  readonly label?: string;
  /** The ids other sources know this entity by. See {@link EntityAlias}. */
  readonly aliases: readonly EntityAlias[];
  /** Structural extent, for things that have one. Absent for movers. */
  readonly footprint?: GeoFootprint;
  /**
   * The canonical `res:<kind>:<id>` string of the platform resource this entity IS, when it is one
   * (an embodiment, a world, a drive file).
   *
   * Kept as an opaque STRING rather than a `ResourceRef`, deliberately: `geo-core` is a peer
   * foundation and importing `@commandagi/core` would drag billing, capacity and the escrow ABIs
   * under every consumer of a map. A consumer that needs the parsed form already has `core` and can
   * call `parseResourceRef` on it.
   */
  readonly resource?: string;
}

/** Does this entity carry the given source's id for it? */
export function entityHasAlias(e: GeoEntity, sourceId: string, externalId: string): boolean {
  return e.aliases.some((a) => a.sourceId === sourceId && a.externalId === externalId);
}

/** Every source that has asserted an id for this entity, deduplicated, in first-seen order. */
export function entityAliasSources(e: GeoEntity): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of e.aliases) {
    if (!seen.has(a.sourceId)) {
      seen.add(a.sourceId);
      out.push(a.sourceId);
    }
  }
  return out;
}

/**
 * Add an alias, refusing a CONFLICTING one loudly.
 *
 * A source that already gave this entity a different id, and now gives another, is either reporting
 * two things as one or renaming — and this package cannot tell which. Silently keeping both would
 * make one entity match two future observations that are genuinely different things, and silently
 * replacing would lose the older link that existing observations still reference. So it throws, and
 * the caller decides. There is no `force` parameter; splitting or merging an entity is a modelling
 * act with its own record, not a flag on an append.
 */
export function addEntityAlias(e: GeoEntity, alias: EntityAlias): GeoEntity {
  const conflicting = e.aliases.find(
    (a) => a.sourceId === alias.sourceId && a.externalId !== alias.externalId,
  );
  if (conflicting) {
    throw new Error(
      `addEntityAlias: source ${alias.sourceId} already identifies ${formatGeoEntityRef(e.ref)} as ` +
        `${JSON.stringify(conflicting.externalId)}; refusing to also accept ` +
        `${JSON.stringify(alias.externalId)} — split or merge the entity explicitly`,
    );
  }
  if (entityHasAlias(e, alias.sourceId, alias.externalId)) return e;
  return { ...e, aliases: [...e.aliases, alias] };
}
