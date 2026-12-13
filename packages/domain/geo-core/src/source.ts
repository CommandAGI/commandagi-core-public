/**
 * **A SOURCE, and how healthy it is.** Where geo data came from, addressed as a stream, licensed
 * explicitly, and answering "is this still good" with three answers rather than two.
 *
 * ## Every source is a stream
 *
 * A source is not a fetch. It is a channel whose own file is an append-only log (`<channel>.jsonl` —
 * the tailable history) with a current value beside it (`<channel>.latest.json`), exactly as
 * `channelPayload(kind) === "structured"` defines it in `packages/domain/core/src/ontology.ts` and
 * docs/architecture/platform/STREAMS.md §2 describes it. Geo observations are JSON-per-frame, so they are
 * `structured` channels and their addresses are derivable rather than typed twice —
 * {@link sourceStreamPaths} is the one place that spelling lives.
 *
 * That matters beyond tidiness. A source addressed as a stream can be replayed, so a layer built
 * from it is reproducible (see `layer.ts`); a source addressed as "the result of calling this API"
 * cannot be, and every question about what a map showed last Tuesday becomes unanswerable.
 *
 * ## Freshness has three answers, and the third is not a rounding of the other two
 *
 * `fresh` · `stale` · `unknown`. {@link observationFreshness} used to be "deliberately the same shape
 * and the same argument order as `catalogFreshness` in `packages/domain/core/src/supplier.ts`" — the same
 * three lines in two packages, kept in step by this sentence. **It CALLS the shared rule now**
 * (`validityAt` in `@commandagi/time`), which is where the third instance of it — a QUOTE'S EXPIRY —
 * also lives: `docs/records/decisions/2026-09-02-the-earth-document-materializes-lazily-and-the-matrix-is-
 * reseedable.md` says "a refresh interval IS a quote expiry", and if they are built twice they will
 * disagree about staleness. The reason for three answers is unchanged and is stated there: "we could
 * not check" and "there are 40 in stock" must never render the same. The geo version of that failure
 * is a ship icon sitting where a vessel was eleven hours ago, indistinguishable from one reporting
 * now.
 *
 * `unknown` arises from a real, common situation — an observation with no `expiresAt`, from a source
 * that declared no TTL. Nothing about that combination licenses a guess: the source never said how
 * long its data is good for, so neither does this module.
 *
 * ## Attribution and licence are NOT optional
 *
 * {@link SourceLicence} is a required field of {@link GeoSource} and it is copied onto every
 * observation's provenance rather than looked up later. A licence that lives only in a registry is a
 * licence that is lost the moment an observation is forwarded, cached, aggregated into a layer, or
 * handed to a renderer — and every one of those is a redistribution. Carrying it costs a few bytes
 * per record and is the only mechanism that survives every transform.
 */

import { validityAt, type Freshness as TimeFreshness } from "@commandagi/time";

// ─── Licence ─────────────────────────────────────────────────────────────────

/**
 * The terms a source's data travels under. Every field except `url` is required, and
 * `requiresAttribution` has no default: a source whose licence terms are unknown declares
 * `{ id: "unknown", attribution: "<who>", requiresAttribution: true }`, which is the conservative
 * answer, rather than omitting the field and having a consumer decide the answer is "no".
 */
export interface SourceLicence {
  /** An SPDX id where one applies (`CC-BY-4.0`, `ODbL-1.0`), otherwise the licence's own name. */
  readonly id: string;
  /** Where the terms can be read. */
  readonly url?: string;
  /** The exact credit string that must appear wherever this data is shown. */
  readonly attribution: string;
  /** Whether that credit is a condition of use. No default — see this interface's doc. */
  readonly requiresAttribution: boolean;
}

/** Did the upstream authorize this ingest? Mirrors `CatalogObservation.authorization`. */
export type SourceAuthorization = "authorized" | "public_data" | "unknown";

// ─── Stream addressing ───────────────────────────────────────────────────────

/**
 * A source's two addresses. `integral` is the append-only `.jsonl` history; `tail` is the
 * `.latest.json` latest-frame unit. Both are DERIVED by {@link sourceStreamPaths}, never typed.
 */
export interface SourceStreams {
  readonly integral: string;
  readonly tail: string;
}

/** The `.jsonl` suffix a structured channel's integral carries. */
export const STREAM_INTEGRAL_SUFFIX = ".jsonl";
/** The `.latest.json` suffix a structured channel's live unit carries. */
export const STREAM_TAIL_SUFFIX = ".latest.json";

/**
 * The two addresses of one structured channel, from the directory it lives in and the channel id.
 *
 * `root` is a directory path with no trailing slash; `channel` is a bare channel id with no
 * extension. Both are checked, because the failure mode of getting this wrong is a path that
 * resolves to nothing and reads downstream as an empty source — which is indistinguishable from a
 * source that is genuinely quiet, and that is the exact conflation `unknown` freshness exists to
 * prevent.
 */
export function sourceStreamPaths(root: string, channel: string): SourceStreams {
  if (!root || root.endsWith("/")) {
    throw new Error(
      `sourceStreamPaths: root must be a non-empty path with no trailing slash (got ${JSON.stringify(root)})`,
    );
  }
  if (!channel || channel.includes("/") || channel.includes(".")) {
    throw new Error(
      `sourceStreamPaths: channel must be a bare id with no "/" or "." (got ${JSON.stringify(channel)})`,
    );
  }
  return {
    integral: `${root}/${channel}${STREAM_INTEGRAL_SUFFIX}`,
    tail: `${root}/${channel}${STREAM_TAIL_SUFFIX}`,
  };
}

// ─── The descriptor ──────────────────────────────────────────────────────────

/**
 * What KIND of thing a source is. Open at the wire — the same discipline `ResourceKind` uses — so a
 * source the platform has not met yet is addressable rather than rejected. {@link KNOWN_SOURCE_KINDS}
 * is what is known, not what is legal.
 */
export type SourceKind = string;

/** The source kinds this substrate knows how to reason about. */
export const KNOWN_SOURCE_KINDS = [
  "ais", //          vessel transponders
  "adsb", //         aircraft transponders
  "gnss", //         a device reporting its own fix (proprioceptive)
  "satellite", //    imagery-derived detections
  "sensor", //       a fixed emplaced instrument
  "camera", //       a platform camera's derived detections
  "robot", //        an embodiment's own location channel
  "simulation", //   a sim run's emitted state
  "survey", //       measured field data
  "statistical", //  an agency table (World Bank, EIA, Comtrade, Census, USGS)
  "model", //        a model's output, which is never an observation of the world
  "human", //        a person's report
  "derived", //      the output of a transform over other sources
] as const;

/**
 * A SOURCE DESCRIPTOR. Everything needed to read a source, credit it, and judge it.
 *
 * `normalizationVersion` is required and is the same field, for the same reason, as
 * `EventSource.normalizationVersion` in `packages/domain/core/src/market-event.ts`: without it a
 * re-normalized history is indistinguishable from the original.
 */
export interface GeoSource {
  readonly id: string;
  readonly label: string;
  /** The upstream's own identity — `"marinetraffic"`, `"api.eia.gov"`, `"the-matrix"`. */
  readonly venue: string;
  readonly kind: SourceKind;
  /** Required. See this module's header. */
  readonly licence: SourceLicence;
  /** The `.jsonl` integral and `.latest.json` tail this source publishes on. */
  readonly streams: SourceStreams;
  /** Which adapter version normalizes this source's frames. Required. */
  readonly normalizationVersion: string;
  /** Whether the upstream authorized this ingest. */
  readonly authorization: SourceAuthorization;
  /**
   * How often this source is EXPECTED to publish, if it makes a promise. Distinct from
   * {@link defaultTtlMs}: a source may publish every 10 s and still be good for an hour (a berth
   * occupancy), or publish daily and be worthless after two (a spot price).
   */
  readonly expectedPeriodMs?: number;
  /**
   * How long an observation from this source stays trustworthy when it declares no `expiresAt` of
   * its own. ABSENT means the source has made no such promise, and freshness of its observations is
   * `unknown` rather than assumed.
   */
  readonly defaultTtlMs?: number;
}

// ─── Freshness ───────────────────────────────────────────────────────────────

/** `fresh` · `stale` · `unknown`. Three answers. See this module's header. */
export type Freshness = TimeFreshness;

/**
 * IS THIS OBSERVATION STILL GOOD?
 *
 * Same shape, same argument order and same three answers as `catalogFreshness`
 * (`packages/domain/core/src/supplier.ts`) — deliberately, so the two cannot drift into disagreeing about
 * what staleness means on two surfaces of one product.
 *
 * The precedence is explicit: an observation's own `expiresAt` WINS over the source's TTL, because
 * the producer knows something the consumer's default does not (a forecast valid until 06:00Z; a
 * berth reservation until the ship sails).
 */
export function observationFreshness(
  o: { readonly occurredAt: number; readonly expiresAt?: number },
  now: number,
  defaultTtlMs?: number,
): Freshness {
  return validityAt(
    {
      from: o.occurredAt,
      ...(o.expiresAt === undefined ? {} : { until: o.expiresAt }),
      ...(defaultTtlMs === undefined ? {} : { ttl: defaultTtlMs }),
    },
    now,
  );
}

/**
 * The WORST of a set of freshness answers, for a consumer summarizing several sources.
 *
 * The order is `stale` < `unknown` < `fresh`, and `stale` losing to `unknown` is deliberate: a layer
 * fed by one known-stale source and one unmeasurable one is stale, because there is a definite
 * reason not to trust it and definite beats indefinite. An empty set is `unknown` — no evidence is
 * not freshness.
 */
export function worstFreshness(all: readonly Freshness[]): Freshness {
  if (all.length === 0) return "unknown";
  if (all.includes("stale")) return "stale";
  if (all.includes("unknown")) return "unknown";
  return "fresh";
}

/**
 * A source's HEALTH — what we know about whether it is currently working.
 *
 * `lastObservedAt` and `lastAttemptAt` are separate fields because they answer different questions:
 * a poller that ran two seconds ago and got nothing is a live poller over a quiet source, while a
 * poller that last ran nine hours ago is a broken poller, and both show "no recent data".
 */
export interface SourceHealth {
  readonly sourceId: string;
  readonly freshness: Freshness;
  readonly lastObservedAt?: number;
  readonly lastAttemptAt?: number;
  /** The last error the reader saw, verbatim. Present means the source is failing, not merely quiet. */
  readonly lastError?: string;
}

/** What a caller knows about a source right now, before this module grades it. */
export interface SourceObservationState {
  readonly lastObservedAt?: number;
  readonly lastAttemptAt?: number;
  readonly lastError?: string;
}

/**
 * Grade a source.
 *
 * A source that has never produced an observation is `unknown`, not `stale` — there is no age to
 * measure. A source with a `lastError` is `stale` regardless of age, because a failing reader's most
 * recent datum is by definition not current even if it arrived a second ago.
 */
export function sourceHealth(
  source: Pick<GeoSource, "id" | "defaultTtlMs">,
  state: SourceObservationState,
  now: number,
): SourceHealth {
  const base: Omit<SourceHealth, "freshness"> = {
    sourceId: source.id,
    ...(state.lastObservedAt !== undefined ? { lastObservedAt: state.lastObservedAt } : {}),
    ...(state.lastAttemptAt !== undefined ? { lastAttemptAt: state.lastAttemptAt } : {}),
    ...(state.lastError !== undefined ? { lastError: state.lastError } : {}),
  };
  if (state.lastError !== undefined) return { ...base, freshness: "stale" };
  if (state.lastObservedAt === undefined) return { ...base, freshness: "unknown" };
  return {
    ...base,
    freshness: observationFreshness({ occurredAt: state.lastObservedAt }, now, source.defaultTtlMs),
  };
}

/**
 * MAY this source back something that claims to be LIVE?
 *
 * Only `fresh` does. `unknown` does not, and that is the interesting half: a source that never said
 * how long its data is good for has not earned a live badge, and the honest remedy is for it to
 * declare a `defaultTtlMs` — not for a consumer to assume one. `layer.ts` calls this for every
 * stream a layer with `currency: "live"` reads.
 */
export function sourceMayBackLive(health: SourceHealth): boolean {
  return health.freshness === "fresh";
}

/** The credit line a source requires, or `null` when its licence asks for none. */
export function sourceAttribution(source: Pick<GeoSource, "licence">): string | null {
  return source.licence.requiresAttribution ? source.licence.attribution : null;
}

/**
 * The DISTINCT credit lines a set of sources requires, in first-seen order.
 *
 * Order is stable and deduplication is by exact string, so an attribution block is reproducible from
 * the same inputs — the same property `layer.ts` needs of everything else it computes.
 */
export function collectAttribution(sources: readonly Pick<GeoSource, "licence">[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of sources) {
    const credit = sourceAttribution(s);
    if (credit && !seen.has(credit)) {
      seen.add(credit);
      out.push(credit);
    }
  }
  return out;
}

// ─── The daily budget of an upstream ─────────────────────────────────────────

/**
 * The hook every upstream fetch asks first: may one more request to `sourceId` be made on `day` (UTC, YYYY-MM-DD)? A
 * cache hit or a recorded tail does not ask. The streamed ground's tiles ask it, and so does each live-track reader
 * of the Matrix. Each source's limit, and the budget that holds a host or an isolate to it, are in ./ground-sources.ts
 * (`DAILY_LIMITS`, `limitedSourceBudget`); the worker counts in one object per source (data/source-budget.ts).
 */
export interface SourceBudget {
  take(sourceId: string, day: string): boolean | Promise<boolean>;
}

/** The UTC day of an instant, the key a daily budget counts under. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

