/**
 * **GEOSPATIAL MARKETS — a location is a market TERM, not a UI filter.**
 *
 * ## The bug this module exists to make unspellable
 *
 * "Show me offers within 50 km" is trivially implemented as a filter in the browsing UI: the buyer
 * types a radius, the client narrows the list, the buyer submits an order. What lands on the tape is
 * an ordinary order with no geography on it at all. Two things follow, and both are real:
 *
 *  1. **The matcher never saw the constraint.** It matches that order against a distant offer, the
 *     fill is valid by the tape's own rules, and the buyer has bought something that cannot be
 *     delivered. Nobody can point at the moment the promise was broken, because the promise was never
 *     recorded.
 *  2. **The history cannot be audited.** Replaying the tape reproduces the fill exactly, because the
 *     constraint that would have prevented it exists only in a UI state that was never persisted. The
 *     tape is supposed to be the one authoritative artefact (`market-event.ts`), and here it is
 *     authoritative about a bargain nobody made.
 *
 * So: a location-aware order carries a {@link GeoMarketTerm}, that term is part of the event payload,
 * it hashes into the event's chain like every other term, and {@link geoAdmits} is the predicate the
 * MATCHER evaluates. The UI may still filter — but the filter is a view of a term that exists, not
 * the only place the term exists.
 *
 * ## `geoAdmits` throws rather than guessing
 *
 * A jurisdiction constraint evaluated without a jurisdiction for the counterparty cannot be decided.
 * Returning `false` would silently reject valid counterparties; returning `true` would admit ones the
 * term excludes. Both are wrong in a way that shows up as a fill, so it throws — the matcher must
 * supply the context or refuse the match explicitly. This is the repo's "no fallbacks — fail loudly"
 * rule applied where a quiet default costs money.
 *
 * The SAME argument governs an absent LOCATION, which is why `p` is `GeoPoint | undefined` rather
 * than required: a `withinDistance` term against a counterparty who published no pin is undecided,
 * not unconstrained, and the permissive reading is the exact bug in the paragraph above — the buyer
 * paid for a fence and the matcher filled outside it. And it governs an unknown DATUM: coordinates
 * quoted on a grid this package does not implement are refused by {@link assertGeoMarketDatum}
 * rather than read as WGS84, because the failure is a fence in the wrong place rather than an error
 * anybody sees.
 *
 * ## Canonical form
 *
 * {@link canonicalGeoTerm} produces the exact string a term hashes over: keys sorted, `undefined`
 * omitted, numbers as-is. Same construction as `canonicalMarketEvent`, so a term embedded in a
 * `market_event` payload participates in that event's hash chain and a rewritten constraint is
 * detectable rather than merely discouraged.
 */

import type { GeoEntityRef } from "./entity.js";
import type { GeoFootprint } from "./entity.js";
import { footprintContains } from "./entity.js";
import type { Datum, GeoPoint } from "./wgs84.js";
import { DATUM, greatCircleDistanceM } from "./wgs84.js";

// ─── Areas ───────────────────────────────────────────────────────────────────

/**
 * An area a market term can be written against.
 *
 * The geometric variants ARE {@link GeoFootprint} — the same shapes, the same containment function —
 * rather than a parallel vocabulary, because a market term written over "the Port of Rotterdam" and
 * an entity's footprint for the Port of Rotterdam must be the same polygon or the two disagree at the
 * boundary. `jurisdiction` is the one variant a footprint cannot express: it is a legal fact, not a
 * shape, and deciding it needs a counterparty's declared jurisdiction rather than a point.
 */
export type GeoArea =
  | GeoFootprint
  | { readonly kind: "jurisdiction"; readonly code: string };

/** Roles a geo reference can play on a market artefact. Each names a different question. */
export type GeoRole =
  /** Where the goods start. */
  | "origin"
  /** Where they must end up. */
  | "destination"
  /** Where the handover happens, when it differs from destination. */
  | "delivery"
  /** Where the thing physically is right now. */
  | "custody"
  /** Whose law governs. */
  | "jurisdiction"
  /** Where a service can be performed — a robot's reach, a courier's coverage. */
  | "serviceArea"
  /** Where a measurement was taken, for an instrument-backed instrument. */
  | "observedAt";

/**
 * A GEO REFERENCE carried on a market artefact — an instrument, offer, order, trade, supplier
 * record, or fulfilment event.
 *
 * Exactly one of `point` / `area` / `entity` should be set; {@link assertGeoRef} enforces it. A
 * reference that sets several is ambiguous about which one binds, and a matcher would have to pick.
 */
export interface GeoRef {
  readonly role: GeoRole;
  readonly point?: GeoPoint;
  readonly area?: GeoArea;
  /** The entity this refers to. Resolved by the caller against `entity.ts`; not resolved here. */
  readonly entity?: GeoEntityRef;
  /** ISO 3166-1 alpha-2, when the role is jurisdictional. */
  readonly jurisdiction?: string;
}

/** THROW unless the reference binds exactly one thing. */
export function assertGeoRef(r: GeoRef): void {
  const set = [r.point, r.area, r.entity].filter((v) => v !== undefined).length;
  if (set !== 1) {
    throw new Error(
      `GeoRef(${r.role}): exactly one of point/area/entity must be set, got ${set}; ` +
        `a reference that binds several is ambiguous about which one a matcher enforces`,
    );
  }
}

// ─── Constraints ─────────────────────────────────────────────────────────────

/**
 * A DECLARED MARKET TERM about location.
 *
 * Closed union, no expression language — for the reason `LayerTransform` gives, and one more: a term
 * that lands on a hash-chained tape must have exactly one meaning forever, and an expression string
 * means whatever the evaluator that happens to be deployed says it means.
 */
export type GeoConstraint =
  | { readonly kind: "within"; readonly area: GeoArea }
  | { readonly kind: "outside"; readonly area: GeoArea }
  | { readonly kind: "withinDistance"; readonly of: GeoPoint; readonly radiusM: number }
  | { readonly kind: "jurisdictionIn"; readonly codes: readonly string[] }
  | { readonly kind: "jurisdictionNotIn"; readonly codes: readonly string[] }
  | { readonly kind: "all"; readonly of: readonly GeoConstraint[] }
  | { readonly kind: "any"; readonly of: readonly GeoConstraint[] };

/**
 * What a matcher knows about the counterparty when it evaluates a constraint.
 *
 * `jurisdiction` is optional in the TYPE and required in PRACTICE for any jurisdictional constraint —
 * {@link geoAdmits} throws when it is needed and absent, rather than the type forcing every caller to
 * supply one for the many constraints that do not need it.
 */
export interface GeoMatchContext {
  /** ISO 3166-1 alpha-2 for the counterparty. */
  readonly jurisdiction?: string;
}

/** Thrown when a constraint cannot be decided from what the matcher supplied. */
export class GeoUndecidableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeoUndecidableError";
  }
}

function areaContains(area: GeoArea, p: GeoPoint | undefined, ctx: GeoMatchContext | undefined, why: string): boolean {
  if (area.kind === "jurisdiction") {
    const j = ctx?.jurisdiction;
    if (j === undefined) {
      throw new GeoUndecidableError(
        `${why}: constraint names jurisdiction ${area.code} but the match context carries none; ` +
          `supply one or refuse the match — admitting or rejecting by default is a silent breach of a declared term`,
      );
    }
    return j === area.code;
  }
  return footprintContains(area, requirePoint(p, why));
}

/**
 * THE POINT A CONSTRAINT NEEDS, or a loud refusal.
 *
 * Absent is not "anywhere". A `withinDistance` term evaluated against a counterparty who declared no
 * location has not been satisfied and has not been violated — it has not been DECIDED, and the two
 * ways of pretending otherwise both end in a fill: `true` sells the buyer something outside the fence
 * it paid for, `false` quietly blackholes every counterparty that simply has not published a pin.
 */
function requirePoint(p: GeoPoint | undefined, why: string): GeoPoint {
  if (p === undefined) {
    throw new GeoUndecidableError(
      `${why}: the constraint is about a location and none was supplied for the counterparty; ` +
        `an absent location is undecidable, not unconstrained`,
    );
  }
  return p;
}

/**
 * DOES THIS POINT SATISFY THE TERM?
 *
 * The predicate a matcher evaluates before it fills. Pure, total over decidable inputs, and
 * THROWS — never guesses — on an undecidable one. See this module's header.
 *
 * `all` over an empty list is `true` and `any` over an empty list is `false`, the standard identities.
 * That is stated rather than left implicit because an empty `all` is what a term-builder produces when
 * it has no constraints, and it must mean "unconstrained" rather than "impossible".
 */
export function geoAdmits(c: GeoConstraint, p: GeoPoint | undefined, ctx?: GeoMatchContext): boolean {
  switch (c.kind) {
    case "within":
      return areaContains(c.area, requirePoint(p, "geoAdmits(within)"), ctx, "geoAdmits(within)");
    case "outside":
      return !areaContains(c.area, requirePoint(p, "geoAdmits(outside)"), ctx, "geoAdmits(outside)");
    case "withinDistance":
      if (!(c.radiusM > 0)) throw new Error(`geoAdmits(withinDistance): radiusM must be > 0 (got ${c.radiusM})`);
      return greatCircleDistanceM(c.of, requirePoint(p, "geoAdmits(withinDistance)")) <= c.radiusM;
    case "jurisdictionIn":
    case "jurisdictionNotIn": {
      const j = ctx?.jurisdiction;
      if (j === undefined) {
        throw new GeoUndecidableError(
          `geoAdmits(${c.kind}): the term names jurisdictions [${c.codes.join(", ")}] but the match ` +
            `context carries none; supply one or refuse the match`,
        );
      }
      const inSet = c.codes.includes(j);
      return c.kind === "jurisdictionIn" ? inSet : !inSet;
    }
    case "all":
      return c.of.every((q) => geoAdmits(q, p, ctx));
    case "any":
      return c.of.some((q) => geoAdmits(q, p, ctx));
  }
}

/**
 * Does this constraint tree need a POINT to be decided? Ask before you match.
 *
 * The dual of {@link constraintNeedsJurisdiction}, and it exists because the two questions have
 * different answers for the same term: `jurisdictionIn ["DE"]` needs a jurisdiction and no point,
 * `within` a polygon needs a point and no jurisdiction, and `within` a `jurisdiction` area needs a
 * jurisdiction despite being spelled like a shape. A caller that assumed one implied the other would
 * demand coordinates from a counterparty whose term is purely legal.
 */
export function constraintNeedsPoint(c: GeoConstraint): boolean {
  switch (c.kind) {
    case "within":
    case "outside":
      return c.area.kind !== "jurisdiction";
    case "withinDistance":
      return true;
    case "jurisdictionIn":
    case "jurisdictionNotIn":
      return false;
    case "all":
    case "any":
      return c.of.some(constraintNeedsPoint);
  }
}

/** Does this constraint tree need a jurisdiction in the match context? Ask before you match. */
export function constraintNeedsJurisdiction(c: GeoConstraint): boolean {
  switch (c.kind) {
    case "jurisdictionIn":
    case "jurisdictionNotIn":
      return true;
    case "within":
    case "outside":
      return c.area.kind === "jurisdiction";
    case "withinDistance":
      return false;
    case "all":
    case "any":
      return c.of.some(constraintNeedsJurisdiction);
  }
}

// ─── The term, and the tape ──────────────────────────────────────────────────

/**
 * A GEO CONSTRAINT AS A MARKET TERM.
 *
 * `role` says which of the artefact's geographies the constraint binds — an order can constrain
 * `origin` and `delivery` differently, and a single unlabelled constraint could not express that.
 *
 * `declaredAt` is when the participant stated it, which is not the same as when the event carrying it
 * was sequenced. Same discipline as `occurredAt` vs `receivedAt` on the tape.
 */
export interface GeoMarketTerm {
  readonly role: GeoRole;
  readonly constraint: GeoConstraint;
  readonly declaredAt: number;
}

/**
 * WHAT A `market_event` PAYLOAD CARRIES.
 *
 * Both fields are optional because most market events have no geography — but when they do, this is
 * the shape, and it goes in the payload where the event's hash covers it. A geo term that rode
 * alongside the tape in a side table would be exactly the "loose columns" failure `ResourceRef`'s
 * header describes.
 */
export interface GeoMarketPayload {
  /**
   * WHICH DATUM EVERY COORDINATE IN THIS PAYLOAD IS EXPRESSED IN. Absent means {@link DATUM}.
   *
   * This substrate implements exactly one datum, and the field exists so that fact is CHECKED rather
   * than assumed. An order relayed from an external venue (`EventSource` on the tape is the shape
   * that carries one) can perfectly well quote a national grid, and a payload whose coordinates are
   * NAD27 or ETRS89 read as WGS84 is not an error anybody sees — it is a fence that lands tens to
   * hundreds of metres from where the participant drew it, on a hash-chained tape that will attest to
   * the wrong one forever. {@link assertGeoMarketDatum} refuses an unknown datum; it does not convert,
   * because a conversion this package cannot perform must not be silently skipped.
   */
  readonly datum?: string;
  /** Where the artefact IS / comes from / goes. Descriptive. */
  readonly geo?: readonly GeoRef[];
  /** What the participant REQUIRES. Enforced by the matcher via {@link geoAdmits}. */
  readonly geoTerms?: readonly GeoMarketTerm[];
}

/** Thrown when a payload names a datum this substrate does not implement. */
export class GeoDatumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeoDatumError";
  }
}

/**
 * THROW unless every coordinate in this payload is on a datum this substrate can evaluate.
 *
 * Absent is {@link DATUM} — the only value {@link Datum} admits — so an omitted field is a
 * declaration, not a gap.
 */
export function assertGeoMarketDatum(p: Pick<GeoMarketPayload, "datum">): void {
  if (p.datum !== undefined && p.datum !== DATUM) {
    throw new GeoDatumError(
      `geo payload declares datum ${JSON.stringify(p.datum)}; this substrate implements ${DATUM} only. ` +
        `Reproject before you declare the term — reading it as ${DATUM} moves the fence by up to hundreds of metres`,
    );
  }
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) {
      if (src[k] !== undefined) out[k] = sortKeys(src[k]);
    }
    return out;
  }
  return v;
}

/**
 * The exact bytes a term hashes over. Keys sorted, `undefined` omitted.
 *
 * Same construction as `canonicalMarketEvent` so that a term inside a payload contributes to the
 * event's hash deterministically — two structurally identical terms written with keys in different
 * orders must not produce two different event hashes.
 */
export function canonicalGeoTerm(t: GeoMarketTerm): string {
  return JSON.stringify(sortKeys(t));
}

/** The canonical form of a whole payload's terms, in declared order. */
export function canonicalGeoPayload(p: GeoMarketPayload): string {
  return JSON.stringify(sortKeys({ datum: p.datum, geo: p.geo, geoTerms: p.geoTerms }));
}

/**
 * Read the terms back off a payload, THROWING on anything malformed.
 *
 * The round trip `canonicalGeoPayload(p) === canonicalGeoPayload(decodeGeoPayload(JSON.parse(...)))`
 * is what "a geo constraint survives onto the tape unchanged" means operationally, and it is what
 * `market-geo.test.ts` asserts.
 */
export function decodeGeoPayload(u: unknown): GeoMarketPayload {
  if (typeof u !== "object" || u === null) {
    throw new Error(`decodeGeoPayload: expected an object, got ${u === null ? "null" : typeof u}`);
  }
  const p = u as Record<string, unknown>;
  const out: { datum?: string; geo?: GeoRef[]; geoTerms?: GeoMarketTerm[] } = {};
  if (p.datum !== undefined) {
    if (typeof p.datum !== "string") throw new Error("decodeGeoPayload: datum must be a string");
    assertGeoMarketDatum({ datum: p.datum });
    out.datum = p.datum;
  }
  if (p.geo !== undefined) {
    if (!Array.isArray(p.geo)) throw new Error("decodeGeoPayload: geo must be an array");
    for (const r of p.geo) assertGeoRef(r as GeoRef);
    out.geo = p.geo as GeoRef[];
  }
  if (p.geoTerms !== undefined) {
    if (!Array.isArray(p.geoTerms)) throw new Error("decodeGeoPayload: geoTerms must be an array");
    for (const t of p.geoTerms as GeoMarketTerm[]) {
      if (typeof t !== "object" || t === null) throw new Error("decodeGeoPayload: a term must be an object");
      if (typeof t.role !== "string") throw new Error("decodeGeoPayload: term.role must be a string");
      if (typeof t.declaredAt !== "number" || !Number.isFinite(t.declaredAt)) {
        throw new Error("decodeGeoPayload: term.declaredAt must be a finite number");
      }
      assertGeoConstraint(t.constraint);
    }
    out.geoTerms = p.geoTerms as GeoMarketTerm[];
  }
  return out;
}

/** THROW unless the constraint is a well-formed member of the closed union. */
export function assertGeoConstraint(c: unknown): asserts c is GeoConstraint {
  if (typeof c !== "object" || c === null) throw new Error("constraint must be an object");
  const k = (c as { kind?: unknown }).kind;
  switch (k) {
    case "within":
    case "outside": {
      const area = (c as { area?: GeoArea }).area;
      if (!area || typeof area !== "object") throw new Error(`constraint ${k}: area is required`);
      return;
    }
    case "withinDistance": {
      const q = c as { of?: GeoPoint; radiusM?: number };
      if (!q.of || typeof q.radiusM !== "number") {
        throw new Error("constraint withinDistance: of + radiusM are required");
      }
      return;
    }
    case "jurisdictionIn":
    case "jurisdictionNotIn": {
      const codes = (c as { codes?: unknown }).codes;
      if (!Array.isArray(codes) || codes.length === 0) {
        throw new Error(`constraint ${k}: codes must be a non-empty array`);
      }
      return;
    }
    case "all":
    case "any": {
      const of = (c as { of?: unknown }).of;
      if (!Array.isArray(of)) throw new Error(`constraint ${k}: of must be an array`);
      for (const q of of) assertGeoConstraint(q);
      return;
    }
    default:
      throw new Error(`constraint: unknown kind ${JSON.stringify(k)}`);
  }
}

/**
 * A market's OWN geo constraint — the venue-level term every order in it inherits.
 *
 * Distinct from an order's term: a market for "cargo delivered inside the EU" constrains everything
 * on it, and an order may narrow that further but may never widen it. {@link marketAdmits} is that
 * conjunction, stated once so no matcher has to remember to apply both.
 */
export interface GeoMarketRule {
  readonly marketId: string;
  readonly role: GeoRole;
  readonly constraint: GeoConstraint;
}

/**
 * Does a point satisfy BOTH the market's rule and an order's term?
 *
 * Conjunction, always — an order's term can only narrow. There is no mode in which an order's term
 * overrides the market's, because a venue that lets an order opt out of the venue's own rule does not
 * have a rule.
 */
export function marketAdmits(
  rule: GeoMarketRule | undefined,
  term: GeoMarketTerm | undefined,
  p: GeoPoint,
  ctx?: GeoMatchContext,
): boolean {
  if (rule && !geoAdmits(rule.constraint, p, ctx)) return false;
  if (term && !geoAdmits(term.constraint, p, ctx)) return false;
  return true;
}
