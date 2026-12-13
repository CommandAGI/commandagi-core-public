/**
 * **BINDING AN EXTERNAL ID SPACE TO OURS IS A DOCUMENTED TABLE, NOT A LOOKUP BURIED IN A FETCH.**
 *
 * That sentence is `docs/architecture/platform/GEO_PARITY.md` row 21, written about the four code-scheme
 * crosswalks in `packages/applets/geoeconomics/src/world.ts` — `A3_TO_A2`, `COMTRADE_TO_A2`,
 * `CENSUS_TO_A2`, `USGS_NAME_TO_A2` — which are the reason the row concludes `adapt` rather than
 * `already present`. Every one of them is a bare `Record<string, string>`: no asserter, no inverse,
 * no statement of which id space it binds, and no way to tell a code we deliberately drop from a
 * code we have never heard of.
 *
 * ## The failure this module exists to remove
 *
 * The call sites all look like this, five times over in one file:
 *
 * ```ts
 * const iso2 = COMTRADE_TO_A2[String(r.reporterCode ?? "")];
 * if (!iso2 || !KNOWN.has(iso2)) continue;          // "drop aggregates + countries we can't place"
 * ```
 *
 * The comment names TWO different things and the code cannot tell them apart. `490` is Comtrade's
 * stand-in for Taiwan and must map; `899` is "Areas, nes" and must not; a reporter code added
 * upstream last quarter is neither — it is a **gap in our table**, and it disappears down the same
 * `continue`. A source that starts publishing under a new code loses its rows silently, the totals
 * move, and nothing anywhere says why. This is the `unknown`-is-a-third-answer discipline of
 * `source.ts` applied to identity: *not mapped* and *deliberately excluded* are different facts, and
 * a function that returns `undefined` for both destroys the difference at the first call site.
 *
 * So {@link resolveCrosswalk} has three answers, {@link crosswalkBatch} returns the unmapped set
 * rather than swallowing it, and a caller that wants to drop unmapped codes has to do so in a line
 * that says it is doing that.
 *
 * ## Why the table validates against a UNIVERSE once, instead of at every lookup
 *
 * `!KNOWN.has(iso2)` in the loop is a per-row re-check of a property of the TABLE. If the table maps
 * a code to an entity id that does not exist, that is a defect in the table, discoverable when it is
 * declared — and paying for it once per row both costs more and makes the row-level answer ambiguous
 * again. {@link assertCrosswalkTargets} is the one-time form.
 *
 * ## Aliases, not strings
 *
 * A resolution produces an {@link EntityAlias} — `entity.ts`'s existing record, with `assertedBy` and
 * `assertedAt` — rather than a bare id, because *"an alias with no asserter is an identity claim
 * nobody signed"* (`entity.ts`). A crosswalk is a bulk assertion by whoever compiled it, and
 * {@link crosswalkAliases} is what lets several id spaces be resolved into one entity's alias list:
 * ISO numeric `158`, Comtrade `490` and US Census `5830` all name Taiwan, and today nothing in the
 * tree records that they are the same thing.
 *
 * ## Zero dependencies, no clock
 *
 * `assertedAt` is declared on the table, never read from a clock — the same rule as everywhere else
 * in this package. A crosswalk is a document; documents have dates, not timestamps taken at import.
 */

import type { GeoEntityKind } from "./entity.js";
import type { EntityAlias } from "./entity.js";

/**
 * A CROSSWALK DECLARATION: one external id space, bound to canonical entity ids.
 *
 * `excluded` is not a convenience. It is the field that makes {@link CrosswalkResolution}'s third
 * answer possible: a code listed here is one we KNOW about and deliberately do not map (an
 * aggregate, a "rest of world" bucket, a nes/other line), with the reason recorded. A code in
 * neither map is a gap in the table, which is a different problem with a different fix.
 */
export interface CrosswalkDecl {
  /** Stable id naming both ends: `"comtrade-reporter->iso3166-a2"`. */
  readonly id: string;
  /** The source whose id space this is — the `GeoSource.id` its observations carry. */
  readonly sourceId: string;
  readonly label: string;
  /** What kind of entity the canonical ids on the right-hand side name. */
  readonly entityKind: GeoEntityKind;
  /** Who compiled this table. Required — see this module's header. */
  readonly assertedBy: string;
  /** When, as a declared number. Never a clock read. */
  readonly assertedAt: number;
  /** `externalId -> canonical entity id`. */
  readonly entries: Readonly<Record<string, string>>;
  /** `externalId -> why it deliberately has no canonical entity`. */
  readonly excluded?: Readonly<Record<string, string>>;
}

/** A validated crosswalk, with the inverse index built once. */
export interface Crosswalk extends CrosswalkDecl {
  /**
   * `canonical entity id -> every external id that names it`, sorted lexicographically.
   *
   * Several external codes legitimately name one entity (a source that reports a territory under two
   * codes across a boundary change), so this is a list. The reverse — one external code naming two
   * entities — is not representable and {@link buildCrosswalk} could not accept it if it were.
   *
   * SORTED, not "in declaration order", and the difference is not pedantry: every table this module
   * was written for is keyed by NUMERIC STRINGS (`"842"`, `"5830"`), and JavaScript enumerates
   * integer-like own keys in ascending numeric order regardless of how the literal was written. So
   * "declaration order" is unobtainable from a `Record` for exactly these inputs — a guarantee that
   * held for `USGS_NAME_TO_A2` and silently did not for `COMTRADE_TO_A2` would be the worse outcome.
   * An explicit sort is reproducible for every table, which is the property that matters.
   */
  readonly inverse: ReadonlyMap<string, readonly string[]>;
}

/**
 * VALIDATE and index a crosswalk.
 *
 * Refuses, loudly: a missing id/source/asserter, an empty table, an empty key or value, and a code
 * that is both mapped and excluded. That last one is the interesting refusal — it is a table that
 * contradicts itself about whether a code is known, and every reading of it is wrong.
 */
export function buildCrosswalk(decl: CrosswalkDecl): Crosswalk {
  for (const [field, value] of [
    ["id", decl.id],
    ["sourceId", decl.sourceId],
    ["label", decl.label],
    ["entityKind", decl.entityKind],
    ["assertedBy", decl.assertedBy],
  ] as const) {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`buildCrosswalk: ${field} must be a non-empty string (got ${JSON.stringify(value)})`);
    }
  }
  if (!Number.isFinite(decl.assertedAt)) {
    throw new Error(`buildCrosswalk(${decl.id}): assertedAt must be a finite number (got ${decl.assertedAt})`);
  }
  const keys = Object.keys(decl.entries);
  if (keys.length === 0) {
    throw new Error(`buildCrosswalk(${decl.id}): entries is empty — an empty crosswalk maps nothing and hides that it does`);
  }
  const inverse = new Map<string, string[]>();
  for (const external of keys) {
    const entityId = decl.entries[external];
    if (external.length === 0) {
      throw new Error(`buildCrosswalk(${decl.id}): an empty external id cannot name anything`);
    }
    if (typeof entityId !== "string" || entityId.length === 0) {
      throw new Error(
        `buildCrosswalk(${decl.id}): ${JSON.stringify(external)} maps to ${JSON.stringify(entityId)} — ` +
          `a code that maps to nothing belongs in \`excluded\` with a reason, not in \`entries\``,
      );
    }
    if (decl.excluded && external in decl.excluded) {
      throw new Error(
        `buildCrosswalk(${decl.id}): ${JSON.stringify(external)} is both mapped to ${JSON.stringify(entityId)} ` +
          `and excluded (${JSON.stringify(decl.excluded[external])}) — the table contradicts itself about ` +
          `whether that code is known`,
      );
    }
    const list = inverse.get(entityId);
    if (list) list.push(external);
    else inverse.set(entityId, [external]);
  }
  for (const [external, reason] of Object.entries(decl.excluded ?? {})) {
    if (typeof reason !== "string" || reason.length === 0) {
      throw new Error(
        `buildCrosswalk(${decl.id}): ${JSON.stringify(external)} is excluded with no reason — an exclusion ` +
          `nobody justified is indistinguishable from a gap in the table, which is the distinction this ` +
          `module exists to keep`,
      );
    }
  }
  for (const list of inverse.values()) list.sort();
  return { ...decl, inverse };
}

/**
 * ASSERT every target names an entity that exists.
 *
 * Called ONCE where a crosswalk meets its universe, replacing a per-row `universe.has(id)` that costs
 * more and turns a table defect into an ambiguous row-level miss. The error names every offender, so
 * a table with six bad rows is fixed in one pass rather than six.
 */
export function assertCrosswalkTargets(x: Crosswalk, universe: ReadonlySet<string>): void {
  const missing = [...new Set(Object.values(x.entries))].filter((id) => !universe.has(id)).sort();
  if (missing.length > 0) {
    throw new Error(
      `assertCrosswalkTargets(${x.id}): ${missing.length} target(s) name no entity in the universe — ` +
        `${missing.join(", ")}. A crosswalk row pointing at an entity that does not exist is a defect in ` +
        `the table, not a row to skip at lookup time.`,
    );
  }
}

// ─── Resolution ──────────────────────────────────────────────────────────────

/**
 * THREE ANSWERS, and the third is the point. See this module's header: a code we deliberately drop
 * and a code we have never heard of are different facts about the world.
 */
export type CrosswalkResolution =
  | { readonly state: "mapped"; readonly externalId: string; readonly entityId: string; readonly alias: EntityAlias }
  | { readonly state: "excluded"; readonly externalId: string; readonly reason: string }
  | { readonly state: "unmapped"; readonly externalId: string };

/** Resolve one external id. Pure; no clock. */
export function resolveCrosswalk(x: Crosswalk, externalId: string): CrosswalkResolution {
  const entityId = x.entries[externalId];
  if (entityId !== undefined) {
    return {
      state: "mapped",
      externalId,
      entityId,
      alias: { sourceId: x.sourceId, externalId, assertedBy: x.assertedBy, assertedAt: x.assertedAt },
    };
  }
  const reason = x.excluded?.[externalId];
  if (reason !== undefined) return { state: "excluded", externalId, reason };
  return { state: "unmapped", externalId };
}

/** What a batch resolution found. `unmapped` is a RESULT, not a silence. */
export interface CrosswalkBatch {
  /** `externalId -> entityId`, in first-seen order. */
  readonly mapped: ReadonlyMap<string, string>;
  /** `externalId -> the declared reason`, in first-seen order. */
  readonly excluded: ReadonlyMap<string, string>;
  /** Every external id the table has no row for, deduplicated, in first-seen order. */
  readonly unmapped: readonly string[];
}

/**
 * Resolve many external ids at once.
 *
 * The whole reason this exists rather than a `map(resolveCrosswalk)` at each call site: it makes the
 * unmapped set a value the caller now HOLDS. Dropping it is then a visible line of code — usually a
 * `LayerDegradation` or a `SourceDegradation` — instead of the absence of one.
 */
export function crosswalkBatch(x: Crosswalk, externalIds: Iterable<string>): CrosswalkBatch {
  const mapped = new Map<string, string>();
  const excluded = new Map<string, string>();
  const unmapped: string[] = [];
  const seenUnmapped = new Set<string>();
  for (const id of externalIds) {
    if (mapped.has(id) || excluded.has(id) || seenUnmapped.has(id)) continue;
    const r = resolveCrosswalk(x, id);
    switch (r.state) {
      case "mapped":
        mapped.set(r.externalId, r.entityId);
        break;
      case "excluded":
        excluded.set(r.externalId, r.reason);
        break;
      case "unmapped":
        seenUnmapped.add(r.externalId);
        unmapped.push(r.externalId);
        break;
    }
  }
  return { mapped, excluded, unmapped };
}

/**
 * WHICH ENTITIES CAN THIS SOURCE EVEN TALK ABOUT?
 *
 * The coverage hole is the silent half of a crosswalk: a source that publishes 40 countries bound to
 * a universe of 200 is not wrong, but a consumer treating its totals as global is. `uncovered` is
 * what nobody can currently ask for.
 */
export function crosswalkCoverage(
  x: Crosswalk,
  universe: Iterable<string>,
): { readonly covered: readonly string[]; readonly uncovered: readonly string[] } {
  const covered: string[] = [];
  const uncovered: string[] = [];
  for (const id of universe) (x.inverse.has(id) ? covered : uncovered).push(id);
  return { covered: covered.sort(), uncovered: uncovered.sort() };
}

/**
 * EVERY EXTERNAL ID THAT NAMES ONE ENTITY, across several id spaces, as provenance-bearing aliases.
 *
 * This is the record that does not exist anywhere in the tree today: ISO numeric `158`, UN Comtrade
 * `490` and US Census `5830` all name Taiwan, and the knowledge that they do lives only in prose in
 * three different files. Feed the result to `addEntityAlias` and the entity carries it, with each
 * table's asserter attached to the row it asserted.
 *
 * Order is the order the crosswalks are given, then each table's sorted external ids — stable, so an
 * entity's alias list is reproducible. See {@link Crosswalk.inverse} for why sorted and not declared.
 */
export function crosswalkAliases(crosswalks: readonly Crosswalk[], entityId: string): EntityAlias[] {
  const out: EntityAlias[] = [];
  for (const x of crosswalks) {
    for (const externalId of x.inverse.get(entityId) ?? []) {
      out.push({ sourceId: x.sourceId, externalId, assertedBy: x.assertedBy, assertedAt: x.assertedAt });
    }
  }
  return out;
}
