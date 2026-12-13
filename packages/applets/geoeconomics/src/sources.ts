// THE FIVE UPSTREAMS THIS STUDIO READS, DECLARED ONCE — who they are, what their data travels under,
// which key they need, and how to tell when they have stopped being trustworthy.
//
// Before this file there was no source registry at all. `./ingest.ts` held five hand-rolled
// fetch/normalize/build triples; the licence was a free string retyped at each of the four
// `provenance` sites; `retrievedAt` was written as the literal `undefined` at every one of them, so
// no dataset in the system could answer "when was this read"; and the fact that three of the five are
// KEYED lived in `runGeoTool`'s switch as three hand-written error messages with the env-var names
// spelled into them. Nothing anywhere carried a TTL, so nothing could say a figure was old.
//
// Every one of those is a general geo fact, and `@commandagi/geo-core` owns the shapes:
// `GeoSource` + `SourceLicence` (source.ts), and `SourceReadiness` + `assessSource` +
// `ingestReport` (availability.ts, added for `docs/architecture/platform/GEO_PARITY.md` row 60 and §3.3
// obligations 2 and 4). This file is the geoeconomics DATA for those shapes — which five upstreams,
// which codes, which terms — and nothing else. The mechanism is the substrate's.
//
// ── The crosswalks ────────────────────────────────────────────────────────────────────────────────
//
// `./world.ts` carries four bare `Record<string, string>` tables binding four external code spaces to
// our ISO alpha-2 country ids, and `./ingest.ts` reads them five times as
// `if (!iso2 || !KNOWN.has(iso2)) continue;`. That line's own comment names TWO different things —
// "drop aggregates + countries we can't place" — and the code cannot tell them apart, so a reporter
// code the upstream added last quarter disappears exactly like an aggregate we meant to drop, the
// totals move, and nothing says why. `geo-core/crosswalk.ts` is the three-answer form; the tables stay
// here because WHICH codes exist is geoeconomics' business and the asserter is ours.

import {
  buildCrosswalk,
  sourceStreamPaths,
  type Crosswalk,
  type GeoSource,
  type IngestReport,
  type SourceLicence,
  type SourceReadiness,
  type SourceReport,
  type SourceRuntime,
  assessSource,
  ingestReport,
} from "@commandagi/geo-core";

import { A3_TO_A2, CENSUS_TO_A2, COMTRADE_TO_A2, COUNTRIES, USGS_NAME_TO_A2 } from "./world";

/** The five upstreams. A string union rather than an enum so a report can be keyed by it. */
export type GeoSourceId = "world-bank" | "eia" | "un-comtrade" | "us-census" | "usgs-mcs" | "imf-portwatch" | "census-cenpop" | "wri-gppd";

export const GEO_SOURCE_IDS: readonly GeoSourceId[] = [
  "world-bank",
  "eia",
  "un-comtrade",
  "us-census",
  "usgs-mcs",
  "imf-portwatch",
  "census-cenpop",
  "wri-gppd",
];

/**
 * The day this registry was compiled, as a declared constant.
 *
 * Not `Date.now()`: `assertedAt` and `readAt` describe when a PERSON did something, and a clock read
 * at import time would restamp both on every process start — which would make a two-year-old
 * clearance look like it happened this morning.
 */
const COMPILED_AT = Date.UTC(2026, 7, 29);

/**
 * Annual statistical series go stale on the RELEASE cycle, not on the wire.
 *
 * 45 days is the shortest interval over which any of these five publishes something new (the World
 * Bank's indicator refreshes and EIA's international updates are the fastest of them), so a figure
 * older than that may have been superseded and the studio should say so rather than draw it as
 * current. It is deliberately not a round number pulled from nowhere: a TTL is a promise about how
 * long the datum is good for, and `geo-core` grades a source that declares none as `unknown` — which
 * cannot back a live claim — precisely so nobody invents one at the call site.
 */
const ANNUAL_RELEASE_TTL_MS = 45 * 24 * 3_600_000;

/**
 * Past its TTL a figure is still worth drawing — an annual GDP number four months old is the best
 * available answer and hiding it deletes real information — but it is drawn WITH its age, and after a
 * year it is withdrawn. That pairing is `GEO_PARITY.md` row 60: *"degraded states stay visible in the
 * chip even while cached vessels are still drawn."*
 */
const ANNUAL_STALE_SERVING = { serveStaleMs: 180 * 24 * 3_600_000, hardStaleMs: 365 * 24 * 3_600_000 };

const PUBLIC_DOMAIN_US: SourceLicence = {
  id: "US-Gov-Work",
  url: "https://www.usa.gov/government-works",
  attribution: "Public domain (U.S. Government work)",
  requiresAttribution: false,
};

/** Where a source's `.jsonl` integral and `.jsonl.stream` tail live in a project's Drive tree. */
const STREAM_ROOT = ".commandagi/geo/sources";

export const GEO_SOURCES: Readonly<Record<GeoSourceId, GeoSource>> = {
  "world-bank": {
    id: "world-bank",
    label: "World Bank Open Data",
    venue: "api.worldbank.org",
    kind: "statistical",
    licence: {
      id: "CC-BY-4.0",
      url: "https://datacatalog.worldbank.org/public-licenses",
      attribution: "World Bank Open Data — CC BY 4.0",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/world-bank`, "indicators"),
    normalizationVersion: "wb-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: ANNUAL_RELEASE_TTL_MS,
  },
  eia: {
    id: "eia",
    label: "U.S. EIA — International Energy Statistics",
    venue: "api.eia.gov",
    kind: "statistical",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/eia`, "international"),
    normalizationVersion: "eia-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: ANNUAL_RELEASE_TTL_MS,
  },
  "un-comtrade": {
    id: "un-comtrade",
    label: "UN Comtrade",
    venue: "comtradeapi.un.org",
    kind: "statistical",
    licence: {
      // NOT a licence id: it is the NAME OF A DOCUMENT, which is the exact shape `GEO_PARITY.md` §3.3
      // obligation 4 calls out. The clearance below says so out loud rather than letting this string
      // read as permission.
      id: "unknown",
      url: "https://comtradeplus.un.org/",
      attribution: "UN Comtrade",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/un-comtrade`, "merchandise"),
    normalizationVersion: "comtrade-adapter@1.0.0",
    authorization: "unknown",
    defaultTtlMs: ANNUAL_RELEASE_TTL_MS,
  },
  "us-census": {
    id: "us-census",
    label: "U.S. Census Bureau — International Trade",
    venue: "api.census.gov",
    kind: "statistical",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/us-census`, "intltrade"),
    normalizationVersion: "census-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: ANNUAL_RELEASE_TTL_MS,
  },
  "usgs-mcs": {
    id: "usgs-mcs",
    label: "U.S. Geological Survey — Mineral Commodity Summaries 2025",
    venue: "sciencebase.gov",
    kind: "statistical",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/usgs-mcs`, "mineral-production"),
    normalizationVersion: "usgs-mcs-adapter@1.0.0",
    authorization: "public_data",
    // One stable annual CSV release. A year is the release cycle, not a guess.
    defaultTtlMs: 365 * 24 * 3_600_000,
  },
  // The planning models' sources (planning/ingest.ts).
  "imf-portwatch": {
    id: "imf-portwatch",
    label: "IMF PortWatch — daily chokepoint transits",
    venue: "services9.arcgis.com",
    kind: "statistical",
    licence: {
      id: "IMF-Copyright-and-Usage",
      url: "https://www.imf.org/en/About/copyright-and-terms",
      attribution: "IMF PortWatch (portwatch.imf.org); commercial reuse needs the IMF's permission (asked 2026-10-15)",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/imf-portwatch`, "chokepoint-transits"),
    normalizationVersion: "portwatch-planning@1.0.0",
    authorization: "public_data",
    // PortWatch publishes once a week, about two days behind (docs/providers/imf-portwatch.md).
    defaultTtlMs: 7 * 24 * 3_600_000,
  },
  "census-cenpop": {
    id: "census-cenpop",
    label: "U.S. Census Bureau — 2020 Centers of Population by tract",
    venue: "www2.census.gov",
    kind: "statistical",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/census-cenpop`, "tracts"),
    normalizationVersion: "cenpop-planning@1.0.0",
    authorization: "public_data",
    // A decennial release: the next is the 2030 census.
    defaultTtlMs: 10 * 365 * 24 * 3_600_000,
  },
  "wri-gppd": {
    id: "wri-gppd",
    label: "WRI — Global Power Plant Database v1.3.0",
    venue: "raw.githubusercontent.com/wri",
    kind: "statistical",
    licence: {
      id: "CC-BY-4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
      attribution: "World Resources Institute, Global Power Plant Database — CC BY 4.0",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/wri-gppd`, "plants"),
    normalizationVersion: "gppd-planning@1.0.0",
    authorization: "public_data",
    // The last release is v1.3.0 (2021); nothing newer is published.
    defaultTtlMs: 365 * 24 * 3_600_000,
  },
};

/**
 * WHO READ THE TERMS, WHICH KEY EACH NEEDS, AND HOW LONG A STALE FIGURE MAY STILL BE DRAWN.
 *
 * Four of the five clear. The fifth does not, and the asymmetry is the point rather than an oversight:
 *
 *   • **USGS** is cleared by `docs/architecture/platform/GEO_PARITY.md` §3.2, which read it against the provider and
 *     recorded the verdict ("US Government work, public domain").
 *   • **EIA** and **US Census** are US federal agencies publishing their own statistics; a US
 *     Government work carries no copyright under 17 U.S.C. §105, which is a statutory fact about the
 *     publisher rather than a claim on a terms page that could quietly change.
 *   • **World Bank** publishes its Open Data catalogue under CC BY 4.0 at a stable public-licences
 *     page, which is a named, unambiguous licence with a URL.
 *   • **UN Comtrade** does not clear, because what the applet has always asserted for it is the string
 *     `"UN Comtrade terms of use"` — the NAME of a document, with nothing said about what it permits.
 *     That is not a weaker licence; it is the absence of a reading, and §3.3 obligation 4 is explicit
 *     that "a source with an unread licence is blocked, not pending" and that "a licence nobody read is
 *     a `limits` field nobody wrote". It stays `not-checked` until somebody reads it and records that
 *     they did, and every dataset built from it now carries that fact into its own provenance.
 */
export const GEO_SOURCE_READINESS: Readonly<Record<GeoSourceId, SourceReadiness>> = {
  "world-bank": {
    sourceId: "world-bank",
    clearance: {
      state: "cleared",
      readBy: "datacatalog.worldbank.org/public-licenses — CC BY 4.0",
      readAt: COMPILED_AT,
    },
    staleServing: ANNUAL_STALE_SERVING,
    // No credential: the World Bank API is keyless and CORS-open, which is why `fetchWorldBank` can
    // fall back to calling it directly from a test.
  },
  eia: {
    sourceId: "eia",
    clearance: {
      state: "cleared",
      readBy: "17 U.S.C. §105 — a U.S. Government work carries no copyright",
      readAt: COMPILED_AT,
    },
    credential: { envVar: "SVC__DATA_GOV__MAIN__API_KEY", obtainedFrom: "https://api.data.gov/signup/" },
    staleServing: ANNUAL_STALE_SERVING,
  },
  "un-comtrade": {
    sourceId: "un-comtrade",
    clearance: {
      state: "not-checked",
      detail:
        'the applet asserts "UN Comtrade terms of use", which names a document without saying what it ' +
        "permits; nobody has read comtradeplus.un.org's terms for a commercial platform and recorded it",
    },
    credential: { envVar: "SVC__COMTRADE__MAIN__API_KEY", obtainedFrom: "https://comtradedeveloper.un.org/" },
    staleServing: ANNUAL_STALE_SERVING,
  },
  "us-census": {
    sourceId: "us-census",
    clearance: {
      state: "cleared",
      readBy: "17 U.S.C. §105 — a U.S. Government work carries no copyright",
      readAt: COMPILED_AT,
    },
    credential: { envVar: "SVC__CENSUS__MAIN__API_KEY", obtainedFrom: "https://api.census.gov/data/key_signup.html" },
    staleServing: ANNUAL_STALE_SERVING,
  },
  "usgs-mcs": {
    sourceId: "usgs-mcs",
    clearance: {
      state: "cleared",
      readBy: "docs/architecture/platform/GEO_PARITY.md §3.2 — read against the provider and recorded",
      readAt: COMPILED_AT,
    },
    staleServing: { serveStaleMs: 365 * 24 * 3_600_000, hardStaleMs: 3 * 365 * 24 * 3_600_000 },
  },
  "imf-portwatch": {
    sourceId: "imf-portwatch",
    clearance: {
      state: "cleared",
      readBy: "imf.org/en/About/copyright-and-terms, read 2026-10-13 (docs/providers/imf-portwatch.md): download, publish and distribute with attribution; commercial reuse asked of copyright@imf.org",
      readAt: Date.UTC(2026, 9, 13),
    },
    staleServing: { serveStaleMs: 60 * 24 * 3_600_000, hardStaleMs: 365 * 24 * 3_600_000 },
  },
  "census-cenpop": {
    sourceId: "census-cenpop",
    clearance: { state: "cleared", readBy: "17 U.S.C. §105 — a U.S. Government work carries no copyright", readAt: Date.UTC(2026, 10, 26) },
    staleServing: { serveStaleMs: 10 * 365 * 24 * 3_600_000, hardStaleMs: 12 * 365 * 24 * 3_600_000 },
  },
  "wri-gppd": {
    sourceId: "wri-gppd",
    clearance: {
      state: "cleared",
      readBy: "github.com/wri/global-power-plant-database README, read 2026-11-26: the database is CC BY 4.0, the code MIT",
      readAt: Date.UTC(2026, 10, 26),
    },
    staleServing: { serveStaleMs: 5 * 365 * 24 * 3_600_000, hardStaleMs: 10 * 365 * 24 * 3_600_000 },
  },
};

/**
 * THE LICENCE STRING A `.dataset`'s provenance carries — with the unread state travelling WITH it.
 *
 * This is where `not-checked` gets its force. `SourceLicence.attribution` alone would put
 * `"UN Comtrade"` in the file and read as clearance; appending the unread marker means every dataset
 * built from an uncleared source says so in its own bytes, which survives being copied, forwarded and
 * re-imported in a way that a registry entry does not.
 */
export function geoSourceLicenceLine(id: GeoSourceId): string {
  const clearance = GEO_SOURCE_READINESS[id].clearance;
  const licence = GEO_SOURCES[id].licence;
  switch (clearance.state) {
    case "cleared":
      return licence.attribution;
    case "not-checked":
      return `${licence.attribution} — LICENCE NOT CHECKED (${clearance.detail})`;
    case "no-terms-published":
      // Its own line, not `NOT CHECKED`. The two are opposite claims about who is missing: one says
      // WE have not done the reading, this says the PUBLISHER grants nothing. A dataset copied out of
      // here carries the difference in its own bytes, which is the whole point of writing the state
      // into the file rather than leaving it in a registry.
      return `${licence.attribution} — NO LICENCE PUBLISHED (${clearance.detail})`;
    case "blocked":
      return `${licence.attribution} — LICENCE BLOCKS THIS USE (${clearance.detail})`;
    default: {
      // A clearance state nobody has written a line for must not fall through to the attribution
      // alone — that is the bare provider name, which reads exactly like a clearance. The `never`
      // binding makes that a build failure rather than a runtime discovery.
      const unhandled: never = clearance;
      throw new Error(
        `geoSourceLicenceLine: no licence line for clearance state ` +
          `${JSON.stringify((unhandled as { state: string }).state)} on ${id}`,
      );
    }
  }
}

/** Assess one source. A thin bind of the substrate's `assessSource` to this registry. */
export function geoSourceReport(id: GeoSourceId, runtime: SourceRuntime, now: number): SourceReport {
  return assessSource(GEO_SOURCES[id], GEO_SOURCE_READINESS[id], runtime, now);
}

/**
 * Assess the whole studio's ingest.
 *
 * `runtime` is partial because a caller legitimately knows about some sources and not others; a source
 * with no entry is assessed with an EMPTY runtime rather than skipped, so it appears in the report as
 * `unknown` ("no data yet") instead of vanishing. A source missing from a report reads as a source with
 * nothing wrong.
 */
export function geoIngestReport(
  runtime: Partial<Record<GeoSourceId, SourceRuntime>>,
  now: number,
): IngestReport {
  return ingestReport(GEO_SOURCE_IDS.map((id) => geoSourceReport(id, runtime[id] ?? {}, now)));
}

// ── The crosswalks ───────────────────────────────────────────────────────────────────────────────

/** The country ids every crosswalk here must land in. `world.ts`'s gazetteer is the universe. */
export const GEO_COUNTRY_UNIVERSE: ReadonlySet<string> = new Set(COUNTRIES.map((c) => c.iso));

const ASSERTER = "packages/applets/geoeconomics/src/world.ts";

/**
 * ISO 3166-1 alpha-3 → alpha-2. EIA's `countryRegionId` space, and the only one of the four that is a
 * published standard rather than an agency's private numbering.
 */
export const EIA_CROSSWALK: Crosswalk = buildCrosswalk({
  id: "iso3166-a3->iso3166-a2",
  sourceId: "eia",
  label: "ISO 3166-1 alpha-3",
  entityKind: "country",
  assertedBy: ASSERTER,
  assertedAt: COMPILED_AT,
  entries: A3_TO_A2,
  // EIA's country dimension carries aggregate pseudo-codes alongside real alpha-3s. Declaring them
  // here is what makes `crosswalkBatch` able to say "deliberately dropped" instead of returning them
  // in `unmapped` beside a country whose row we are genuinely missing.
  excluded: {
    WORL: "World total — an aggregate of the very rows this dataset already holds",
    OECD: "OECD — an organisational grouping, not a place",
  },
});

/**
 * UN Comtrade reporter codes. M49-BASED AND DIVERGING — USA is 842 and not 840, France 251 and not
 * 250, Norway 579, India 699 — and `490` ("Other Asia, nes") is Comtrade's stand-in for Taiwan. That
 * divergence is why this cannot be derived from `iso.ts`'s `A2_TO_NUM` and has to be a table somebody
 * signed.
 */
export const COMTRADE_CROSSWALK: Crosswalk = buildCrosswalk({
  id: "comtrade-reporter->iso3166-a2",
  sourceId: "un-comtrade",
  label: "UN Comtrade reporter code",
  entityKind: "country",
  assertedBy: ASSERTER,
  assertedAt: COMPILED_AT,
  entries: COMTRADE_TO_A2,
  excluded: {
    "0": "World — Comtrade's partner aggregate; it is never a reporter and never a place",
    "899": "Areas, nes — Comtrade's residual bucket for trade it cannot attribute",
  },
});

/** US Census Schedule-C country codes. An agency numbering with no relation to ISO's. */
export const CENSUS_CROSSWALK: Crosswalk = buildCrosswalk({
  id: "census-schedule-c->iso3166-a2",
  sourceId: "us-census",
  label: "US Census Schedule C country code",
  entityKind: "country",
  assertedBy: ASSERTER,
  assertedAt: COMPILED_AT,
  entries: CENSUS_TO_A2,
  excluded: {
    "-": "TOTAL FOR ALL COUNTRIES — the response's own total row",
    "0003": "EUROPEAN UNION — a regional aggregate, not a partner country",
  },
});

/**
 * USGS country NAMES, lowercased. A name space rather than a code space, which is why `./ingest.ts`
 * normalizes punctuation before resolving — and why an unmapped answer here is far more likely to be a
 * spelling this table has not met than a country nobody meant to include.
 */
export const USGS_CROSSWALK: Crosswalk = buildCrosswalk({
  id: "usgs-country-name->iso3166-a2",
  sourceId: "usgs-mcs",
  label: "USGS country name",
  entityKind: "country",
  assertedBy: ASSERTER,
  assertedAt: COMPILED_AT,
  entries: USGS_NAME_TO_A2,
  excluded: {
    "world total": "an aggregate of the country rows in the same table",
    "world total (rounded)": "the MCS's own rounded world aggregate",
    "other countries": "the MCS residual bucket — real production, attributable to nobody",
  },
});

/** Every crosswalk, so `crosswalkAliases` can gather one country's ids across all four id spaces. */
export const GEO_CROSSWALKS: readonly Crosswalk[] = [
  EIA_CROSSWALK,
  COMTRADE_CROSSWALK,
  CENSUS_CROSSWALK,
  USGS_CROSSWALK,
];

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Live geophysical & atmospheric upstreams (Seismic catalogs + Global Weather feeds)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export type GeophysicalSourceId =
  | "usgs-earthquake"
  | "emsc-seismic"
  | "open-meteo"
  | "noaa-gfs";

export const GEOPHYSICAL_SOURCE_IDS: readonly GeophysicalSourceId[] = [
  "usgs-earthquake",
  "emsc-seismic",
  "open-meteo",
  "noaa-gfs",
];

const GEOPHYSICAL_COMPILED_AT = Date.UTC(2026, 10, 29);

export const GEOPHYSICAL_SOURCES: Readonly<Record<GeophysicalSourceId, GeoSource>> = {
  "usgs-earthquake": {
    id: "usgs-earthquake",
    label: "USGS Earthquake Hazards Program (M4.5+ GeoJSON)",
    venue: "earthquake.usgs.gov",
    kind: "feed",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/usgs-earthquake`, "events"),
    normalizationVersion: "usgs-eq-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: 5 * 60_000,
  },
  "emsc-seismic": {
    id: "emsc-seismic",
    label: "EMSC SeismicPortal FDSN Event Feed",
    venue: "www.seismicportal.eu",
    kind: "feed",
    licence: {
      id: "CC-BY-4.0",
      url: "https://www.seismicportal.eu/fdsn-wsevent.html",
      attribution: "European-Mediterranean Seismological Centre (EMSC) — CC BY 4.0",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/emsc-seismic`, "events"),
    normalizationVersion: "emsc-eq-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: 5 * 60_000,
  },
  "open-meteo": {
    id: "open-meteo",
    label: "Open-Meteo Global Atmospheric Forecast API",
    venue: "api.open-meteo.com",
    kind: "feed",
    licence: {
      id: "CC-BY-4.0",
      url: "https://open-meteo.com/en/terms",
      attribution: "Weather data by Open-Meteo.com — CC BY 4.0",
      requiresAttribution: true,
    },
    streams: sourceStreamPaths(`${STREAM_ROOT}/open-meteo`, "weather"),
    normalizationVersion: "open-meteo-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: 60 * 60_000,
  },
  "noaa-gfs": {
    id: "noaa-gfs",
    label: "NOAA NCEP Global Forecast System (GFS 0.25°)",
    venue: "nomads.ncep.noaa.gov",
    kind: "feed",
    licence: PUBLIC_DOMAIN_US,
    streams: sourceStreamPaths(`${STREAM_ROOT}/noaa-gfs`, "atmosphere"),
    normalizationVersion: "noaa-gfs-adapter@1.0.0",
    authorization: "public_data",
    defaultTtlMs: 3 * 3_600_000,
  },
};

export const GEOPHYSICAL_SOURCE_READINESS: Readonly<Record<GeophysicalSourceId, SourceReadiness>> = {
  "usgs-earthquake": {
    sourceId: "usgs-earthquake",
    clearance: {
      state: "cleared",
      readBy: "17 U.S.C. §105 — U.S. Geological Survey public domain feed",
      readAt: GEOPHYSICAL_COMPILED_AT,
    },
    staleServing: { serveStaleMs: 60 * 60_000, hardStaleMs: 24 * 3_600_000 },
  },
  "emsc-seismic": {
    sourceId: "emsc-seismic",
    clearance: {
      state: "cleared",
      readBy: "seismicportal.eu/fdsn-wsevent.html — open FDSN event web service with EMSC attribution",
      readAt: GEOPHYSICAL_COMPILED_AT,
    },
    staleServing: { serveStaleMs: 60 * 60_000, hardStaleMs: 24 * 3_600_000 },
  },
  "open-meteo": {
    sourceId: "open-meteo",
    clearance: {
      state: "cleared",
      readBy: "open-meteo.com/en/terms — CC BY 4.0 open weather API",
      readAt: GEOPHYSICAL_COMPILED_AT,
    },
    staleServing: { serveStaleMs: 6 * 3_600_000, hardStaleMs: 24 * 3_600_000 },
  },
  "noaa-gfs": {
    sourceId: "noaa-gfs",
    clearance: {
      state: "cleared",
      readBy: "17 U.S.C. §105 — NOAA National Weather Service public domain model output",
      readAt: GEOPHYSICAL_COMPILED_AT,
    },
    staleServing: { serveStaleMs: 12 * 3_600_000, hardStaleMs: 48 * 3_600_000 },
  },
};
