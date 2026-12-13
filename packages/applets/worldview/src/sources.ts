/**
 * **THE WORLDVIEW SOURCE REGISTRY — every provider the surface knows about, INCLUDING the ones it
 * refuses to fetch.**
 *
 * ## Why the refused ones are here
 *
 * `docs/architecture/platform/GEO_PARITY.md` §3 audits twenty-odd geospatial providers against terms this
 * platform can actually accept — CommandAGI is a commercial, paid product, so "non-commercial" is a
 * hard block rather than a caution. Five of the most obvious layers a world map wants are ⛔:
 * OpenSky (flights), TeleGeography (submarine cables), TomTom (traffic), Cesium Ion and Google
 * Photorealistic 3D Tiles (the basemap itself). A sixth, AISStream (vessels), has **no terms
 * document at all**, which §3.3 obligation 4 grades as *blocked*, not *pending*. The readings of the vessel and
 * satellite candidates (AISHub, MarineTraffic, NOAA's AIS archive, CelesTrak, Space-Track) are in
 * `docs/research/matrix-sources.md`.
 *
 * The tempting shape is to leave those out of the codebase entirely. That is worse, and this file is
 * the argument: a layer that is missing because nobody built it and a layer that is missing because
 * its licence forbids it look identical to a reader, so the second fact — the expensive one, the one
 * somebody had to read a contract to learn — evaporates and gets rediscovered by the next person who
 * "just adds ships". Declaring them with a `LicenceClearance` of `blocked` / `no-terms-published` /
 * `not-checked` puts the
 * finding in the type system: `assessSource` resolves them to `licence-blocked` / `licence-unread`,
 * `mayServe` is `false`, {@link upstreamUrl} returns `null` so there is no code path that could fetch
 * them, and the surface can *say* which parts of the world it is not showing and why.
 *
 * That is the same move `MatrixStream.limits` makes — "an empty one is a red flag" — one level up.
 *
 * ## What a registry entry is NOT
 *
 * It is not a fetch. `GeoSource.streams` addresses each provider as a structured channel with a
 * `.jsonl` integral and a `.jsonl.stream` tail (`geo-core/source.ts`), because a source addressed as
 * "the result of calling this API" cannot be replayed and every question about what the map showed
 * last Tuesday becomes unanswerable. The I/O half — the poller that turns a URL into frames on that
 * channel — lives in `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.ts` and imports {@link upstreamUrl} and the
 * normalizers in `./adapters.ts` from here. This module performs no I/O and reads no clock.
 */
import { PLATFORM_LICENCE, type PlatformReaderId } from "./economy.js";
import {
  metresPerPixel,
  sourceStreamPaths,
  type GeoPoint,
  type GeoSource,
  type SourceReadiness,
  type ViewState,
} from "@commandagi/geo-core";

/** Milliseconds, named so a cadence reads as an interval rather than as a number. */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The Drive directory every worldview channel publishes under. One directory, so a replay of the
 * whole surface is a listing rather than a join across per-provider conventions.
 */
export const WORLDVIEW_STREAM_ROOT = "worlds/worldview/sources";

/** The layers a worldview surface can offer. A layer is backed by exactly one source in this pass. */
export type WorldviewLayerId =
  | "earthquakes"
  | "fires"
  | "aircraft"
  | "weather"
  | "ships"
  | "ships-archive"
  | "satellites"
  | "traffic"
  | "cables"
  | "flights-opensky"
  // ── the economic layers: projections of platform data, never a second store ──
  | "activity"
  | "demand"
  | "fleet"
  | "compute"
  | "supply"
  | "suppliers"
  | "fulfilment";

/** What a poller needs in order to build one upstream URL. Pure input — no clock, no credentials bag. */
export interface UpstreamRequest {
  /** The centre of what the viewer is looking at. */
  readonly center: GeoPoint;
  /** The radius the viewer is asking about, kilometres. Adapters clamp to their own upstream limit. */
  readonly radiusKm: number;
  /** The credential value, when the source declares one. Absent means "no key" — never "".  */
  readonly key?: string;
  /**
   * EXTRA SAMPLE POINTS a caller needs beyond a source's own default set.
   *
   * This exists for exactly one reason and it is the reader-convergence bridge
   * (`docs/records/decisions/2026-08-31-a-planet-is-four-million-tangent-planes-…`): the Matrix's simulation
   * ingested weather from a provider this surface's weather layer also read, which
   * is TWO INDEPENDENT READERS OF ONE UPSTREAM — the defect this package's substrate half spent its
   * time removing, one level up. The Matrix's anchor is not one of {@link WEATHER_ANCHORS} (the
   * nearest is San Francisco, 24 km away, and serving that as Mt Tamalpais's weather would be a
   * substitution nobody asked for), so convergence needs the shared source to sample the caller's
   * point as well as its own.
   *
   * A source that does not sample points ignores this. `weatherPointsFor` is the ONE place the
   * combined set is computed, and both the URL builder and the normalizer read it — the response is
   * matched to the request BY INDEX, so a request set and a normalize set that were computed
   * separately would silently mislabel every point the moment either varied.
   */
  readonly extraPoints?: readonly WeatherPoint[];
}

/** A named sample point. `WEATHER_ANCHORS`' element type, promoted so a caller can supply one. */
export interface WeatherPoint {
  readonly id: string;
  readonly name: string;
  readonly at: GeoPoint;
  /**
   * The ICAO id of the surface station whose METAR stands for this point. Chosen by hand, once, as the
   * nearest station that reports routinely: the observation's position is the station's, and the
   * distance from `at` to it is the observation's horizontal uncertainty, so the choice is visible on
   * every record.
   */
  readonly station: string;
  /**
   * The point's own ground height, metres above mean sea level, when a caller knows it. The surface
   * pressure is then the station's altimeter setting carried to this height (the standard atmosphere,
   * which is how an altimeter setting is defined), not the pressure at the station: a world 780 m up
   * must not breathe sea-level air. Absent: the pressure is the station's own.
   */
  readonly elevationM?: number;
}

/**
 * ONE PROVIDER, fully declared.
 *
 * `limits` is mandatory and follows `MatrixStream.limits`' rule verbatim: *what this stream cannot
 * tell you*, and an empty one is a red flag. On a situational display it is the field that stops a
 * viewer reading receiver coverage as aircraft density.
 */
export interface WorldviewSourceEntry {
  readonly source: GeoSource;
  readonly readiness: SourceReadiness;
  readonly layerId: WorldviewLayerId;
  /** Human title for the layer this source backs. */
  readonly title: string;
  /** What this source cannot tell you. Mandatory; see this interface's doc. */
  readonly limits: string;
  /**
   * The shortest interval between two upstream requests, and WHY. A provider's fair-use policy is a
   * design constraint on the surface, not a footnote — Launch Library's 15 requests/hour is why a
   * per-viewer fetch is impossible for it, and adsb.lol's ~1 rps is why this surface polls a shared
   * cache rather than letting each viewer hit the upstream.
   */
  readonly minIntervalMs: number;
  readonly cadenceReason: string;
  /**
   * Does {@link upstreamUrl} depend on WHERE the viewer is looking?
   *
   * It decides how a shared tail may be keyed, and getting it wrong is silently dishonest rather than
   * broken: a view-scoped source cached under one global key would serve a viewer over Tokyo the
   * aircraft that were fetched for whoever last looked at London, and the map would look perfectly
   * plausible. A poller keys a view-scoped source's tail by a coarse cell and a global one by nothing.
   */
  readonly viewScoped: boolean;
  /** HOW this source is read. See {@link WorldviewFeed}. */
  readonly feed: WorldviewFeed;
}

/**
 * WHERE A SOURCE'S FRAMES COME FROM — an upstream, or a read path this platform already has.
 *
 * A discriminated union rather than an optional second field, because "how do I read this" must have
 * exactly one answer per source. The economic layers arrived with G2.2 and the temptation was to give
 * them their own registry beside this one; that would have been a second place a source's licence,
 * cadence and limits live, which is the failure `MATRIX_STREAMS` and this file were both written to
 * avoid. An economic layer is a source like any other: it declares its terms, its cadence, its limits
 * and its scope, and the poller records its frames onto the same `.jsonl` channel.
 */
export type WorldviewFeed =
  | {
      readonly kind: "http";
      /**
       * Build the upstream URL for one request, or `null` when this source must never be fetched.
       *
       * `null` is returned for every blocked/unread source, so the refusal is enforced by the absence
       * of a URL rather than by a caller remembering to check `clearance`. A missing key also returns
       * `null` — an unauthenticated call to a keyed upstream produces a 400 that reads like an outage
       * (NASA FIRMS answers `Invalid MAP_KEY.` with HTTP 400, verified 2026-08-30), while
       * `assessSource` already has the honest state for it: `key-required`.
       */
      readonly url: (req: UpstreamRequest) => string | null;
    }
  | {
      /**
       * A published archive of files, read by an import (`scripts/workbench/matrix-ais-archive.mjs`), never by the
       * poller: a day of the NOAA AIS archive is 278 MB. The import records the slice it reads on the source's
       * `.jsonl` channel, the same frames a poller records, and the Matrix replays that channel.
       */
      readonly kind: "archive";
      /** The archive's file for one UTC day (`2025-06-11`). */
      readonly fileUrl: (day: string) => string;
    }
  | {
      readonly kind: "platform";
      /** Which reader in `economy.ts` produces this source's observations. */
      readonly readerId: PlatformReaderId;
      /**
       * Whether this reader can only run for an account.
       *
       * `true` makes the source declare `SourceReadiness.accountScope`, which `assessSource` resolves
       * to `account-required` for a signed-out viewer — never to an empty layer. It also keys the
       * recorded channel by account, so one viewer's economy is never served to the next.
       */
      readonly requiresAccount: boolean;
    };

// ─── Licences, quoted from the provider ──────────────────────────────────────

/**
 * USGS output is a work of the US Government and carries no copyright. The credit is *requested*
 * rather than *required*, and `requiresAttribution` is nevertheless `true` here: `SourceLicence`
 * documents the conservative answer as the one to take when the distinction is not certain, and a
 * courtesy credit that is displayed costs nothing while one that is omitted cannot be un-omitted
 * from a shared view.
 */
const USGS_LICENCE = {
  id: "public-domain-usgov",
  url: "https://www.usgs.gov/information-policies-and-instructions/crediting-usgs",
  attribution: "Earthquake data courtesy of the U.S. Geological Survey",
  requiresAttribution: true,
} as const;

/** NASA FIRMS: CC0 / US public domain, citation requested. `GEO_PARITY.md` §3.2. */
const FIRMS_LICENCE = {
  id: "CC0-1.0",
  url: "https://firms.modaps.eosdis.nasa.gov/faq/#citation",
  attribution: "Fire detections: NASA FIRMS (LANCE/EOSDIS), MODIS & VIIRS near-real-time",
  requiresAttribution: true,
} as const;

/**
 * adsb.lol publishes its API and database under **ODbL 1.0** and its feeders CC0-dedicate the
 * inbound data. `GEO_PARITY.md` §3.2 records the consequence to design for: ODbL share-alike
 * propagates to a *published derived database*, so flight tracks landing in a PUBLIC world make that
 * world's derived database share-alike too. This surface renders and does not publish a derived
 * database, and the attribution travels on every observation.
 */
const ADSB_LOL_LICENCE = {
  id: "ODbL-1.0",
  url: "https://opendatacommons.org/licenses/odbl/1-0/",
  attribution: "Aircraft positions © adsb.lol contributors, ODbL 1.0",
  requiresAttribution: true,
} as const;

/**
 * NOAA's National Weather Service, Aviation Weather Center (aviationweather.gov): a work of the US
 * Government, in the public domain ("information on government servers are in the public domain,
 * unless specifically annotated otherwise", weather.gov/disclaimer, read 2026-11-13). A report from a
 * station outside the US is WMO Resolution 40 essential data, exchanged free and unrestricted, and NOAA
 * redistributes it on the same terms. Keyless, and commercial use is allowed. The credit is a
 * courtesy, carried for the same reason as {@link USGS_LICENCE}'s. Exported because the Matrix's weather
 * stream (`api-worker/src/data/matrix-streams.ts`) declares the same terms: one spelling of a
 * provider's terms, so the two cannot drift.
 */
export const NOAA_METAR_LICENCE = {
  id: "public-domain-usgov",
  url: "https://www.weather.gov/disclaimer",
  attribution: "Weather observations: NOAA National Weather Service, Aviation Weather Center (public domain)",
  requiresAttribution: true,
} as const;

// ─── The cleared sources ─────────────────────────────────────────────────────

/**
 * The horizontal uncertainty this adapter attributes to a USGS summary-feed epicentre.
 *
 * **The summary feed does not publish one.** `horizontalError` appears in the per-event *detail*
 * feed, not in `all_hour.geojson` (verified against a live response, 2026-08-30), while
 * `PositionUncertainty.horizontalM` is required whenever a position is present — deliberately, so
 * that the sources which bothered and the sources that matter are not silently different shapes.
 *
 * So this is a DECLARED FLOOR, not a measurement, and it is exported and named so that it greps as
 * one. 5 km is at the pessimistic end of USGS's own description of automatic (unreviewed) solutions;
 * an adapter that wants a real number must read the detail feed per event, which is one HTTP request
 * per earthquake and is why this pass does not.
 */
export const USGS_EPICENTRE_UNCERTAINTY_FLOOR_M = 5_000;

/**
 * The least horizontal uncertainty a station's report is given as the weather of an anchor, metres.
 *
 * A METAR is measured AT ITS STATION, and the response names where that is. The adapter takes the
 * station as the position and the distance from the anchor to it as the uncertainty of the value as
 * the anchor's weather; this declared floor covers a station that stands on its anchor (an airport is
 * kilometres across, and its sensors are not at its reference point).
 */
export const METAR_STATION_UNCERTAINTY_FLOOR_M = 1_000;

/**
 * The anchors the weather layer samples.
 *
 * A fixed list rather than a view-adaptive lattice, and the reason is the fair-use constraint rather
 * than laziness: a lattice regenerated per view makes the request count a function of how many
 * people are looking, which is exactly the shape `GEO_PARITY.md` §1.1 criticises in the source
 * project's per-viewer fetches. One batched request per poll interval is a constant the provider can
 * absorb. The layer is honest about the consequence — {@link WORLDVIEW_SOURCES}' `limits` for
 * `noaa-metar-weather` says the coverage is these points and nowhere else. Each names the station
 * that reports for it (the nearest with routine reports, chosen 2026-11-13; all 34 answered that day).
 */
export const WEATHER_ANCHORS: readonly WeatherPoint[] = [
  { id: "london", name: "London", at: { lat: 51.5072, lon: -0.1276 }, station: "EGLL" },
  { id: "paris", name: "Paris", at: { lat: 48.8566, lon: 2.3522 }, station: "LFPG" },
  { id: "madrid", name: "Madrid", at: { lat: 40.4168, lon: -3.7038 }, station: "LEMD" },
  { id: "moscow", name: "Moscow", at: { lat: 55.7558, lon: 37.6173 }, station: "UUEE" },
  { id: "istanbul", name: "Istanbul", at: { lat: 41.0082, lon: 28.9784 }, station: "LTFM" },
  { id: "cairo", name: "Cairo", at: { lat: 30.0444, lon: 31.2357 }, station: "HECA" },
  { id: "lagos", name: "Lagos", at: { lat: 6.5244, lon: 3.3792 }, station: "DNMM" },
  { id: "nairobi", name: "Nairobi", at: { lat: -1.2921, lon: 36.8219 }, station: "HKJK" },
  { id: "johannesburg", name: "Johannesburg", at: { lat: -26.2041, lon: 28.0473 }, station: "FAOR" },
  { id: "dubai", name: "Dubai", at: { lat: 25.2048, lon: 55.2708 }, station: "OMDB" },
  { id: "karachi", name: "Karachi", at: { lat: 24.8607, lon: 67.0011 }, station: "OPKC" },
  { id: "delhi", name: "Delhi", at: { lat: 28.6139, lon: 77.209 }, station: "VIDP" },
  { id: "mumbai", name: "Mumbai", at: { lat: 19.076, lon: 72.8777 }, station: "VABB" },
  { id: "bangkok", name: "Bangkok", at: { lat: 13.7563, lon: 100.5018 }, station: "VTBS" },
  { id: "singapore", name: "Singapore", at: { lat: 1.3521, lon: 103.8198 }, station: "WSSS" },
  { id: "jakarta", name: "Jakarta", at: { lat: -6.2088, lon: 106.8456 }, station: "WIII" },
  { id: "shanghai", name: "Shanghai", at: { lat: 31.2304, lon: 121.4737 }, station: "ZSPD" },
  { id: "beijing", name: "Beijing", at: { lat: 39.9042, lon: 116.4074 }, station: "ZBAA" },
  { id: "seoul", name: "Seoul", at: { lat: 37.5665, lon: 126.978 }, station: "RKSS" },
  { id: "tokyo", name: "Tokyo", at: { lat: 35.6762, lon: 139.6503 }, station: "RJTT" },
  { id: "sydney", name: "Sydney", at: { lat: -33.8688, lon: 151.2093 }, station: "YSSY" },
  { id: "auckland", name: "Auckland", at: { lat: -36.8485, lon: 174.7633 }, station: "NZAA" },
  { id: "anchorage", name: "Anchorage", at: { lat: 61.2181, lon: -149.9003 }, station: "PANC" },
  { id: "vancouver", name: "Vancouver", at: { lat: 49.2827, lon: -123.1207 }, station: "CYVR" },
  { id: "san-francisco", name: "San Francisco", at: { lat: 37.7749, lon: -122.4194 }, station: "KSFO" },
  { id: "chicago", name: "Chicago", at: { lat: 41.8781, lon: -87.6298 }, station: "KMDW" },
  { id: "new-york", name: "New York", at: { lat: 40.7128, lon: -74.006 }, station: "KLGA" },
  { id: "mexico-city", name: "Mexico City", at: { lat: 19.4326, lon: -99.1332 }, station: "MMMX" },
  { id: "bogota", name: "Bogotá", at: { lat: 4.711, lon: -74.0721 }, station: "SKBO" },
  { id: "lima", name: "Lima", at: { lat: -12.0464, lon: -77.0428 }, station: "SPJC" },
  { id: "sao-paulo", name: "São Paulo", at: { lat: -23.5505, lon: -46.6333 }, station: "SBSP" },
  { id: "buenos-aires", name: "Buenos Aires", at: { lat: -34.6037, lon: -58.3816 }, station: "SABE" },
  { id: "reykjavik", name: "Reykjavík", at: { lat: 64.1466, lon: -21.9426 }, station: "BIRK" },
  { id: "mcmurdo", name: "McMurdo Station", at: { lat: -77.8419, lon: 166.6863 }, station: "NZCM" },
] as const;

/**
 * The sample points ONE weather request covers: this surface's anchors, plus whatever the caller
 * asked for, deduplicated by id with the anchor winning.
 *
 * THE ONE PLACE THIS SET IS COMPUTED. The URL builder asks for these points' stations and the
 * normalizer labels each station's report with the points it stands for, so both must derive the set
 * identically: a point the request did not ask for has no report, and is named as missing.
 */
export function weatherPointsFor(req: Pick<UpstreamRequest, "extraPoints">): readonly WeatherPoint[] {
  const extra = req.extraPoints ?? [];
  if (extra.length === 0) return WEATHER_ANCHORS;
  const seen = new Set(WEATHER_ANCHORS.map((a) => a.id));
  const out = [...WEATHER_ANCHORS];
  for (const p of extra) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** adsb.lol's own ceiling on the `dist` path segment, nautical miles. Requests above it are refused. */
export const ADSB_LOL_MAX_RADIUS_NM = 250;

/** Round to a fixed number of decimals so two nearby views produce the SAME URL and share one cache entry. */
function q(n: number, decimals: number): string {
  return n.toFixed(decimals);
}

/**
 * THE REGISTRY. Cleared sources first, then the ones this platform refuses to fetch.
 *
 * `normalizationVersion` is `<source>/<n>` and must be bumped whenever an adapter in `./adapters.ts`
 * changes what it emits: without it a re-normalized history is indistinguishable from the original
 * (`geo-core/source.ts`, and `EventSource.normalizationVersion` before it).
 */
export const WORLDVIEW_SOURCES: readonly WorldviewSourceEntry[] = [
  {
    layerId: "earthquakes",
    title: "Earthquakes, past hour",
    source: {
      id: "usgs-earthquakes",
      label: "USGS earthquakes (past hour)",
      venue: "earthquake.usgs.gov",
      kind: "sensor",
      licence: USGS_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "usgs-earthquakes"),
      normalizationVersion: "usgs-summary-geojson/1",
      authorization: "public_data",
      expectedPeriodMs: MINUTE,
      // The FEED regenerates every minute; ten minutes without a fresh generation means our reader is
      // behind, not that the earth went quiet. Per-EVENT currency is carried by each observation's own
      // `expiresAt` (the feed's one-hour window), which takes precedence over this.
      defaultTtlMs: 10 * MINUTE,
    },
    readiness: {
      sourceId: "usgs-earthquakes",
      clearance: {
        state: "cleared",
        readBy: "GEO_PARITY.md §3.2 (usgs.gov terms read 2026-08-29)",
        readAt: Date.UTC(2026, 7, 29),
      },
      // A quake that has fallen out of the one-hour feed is still true and still worth drawing; what
      // it stops being is *current*. Six hours of serving with the stale badge, then withdrawn.
      staleServing: { serveStaleMs: 6 * HOUR, hardStaleMs: 24 * HOUR },
    },
    limits:
      "Automatic, unreviewed solutions: magnitude and epicentre are revised, sometimes substantially, " +
      "and events are occasionally withdrawn entirely. The summary feed publishes NO horizontal error, " +
      "so every epicentre here carries a declared 5 km floor rather than a measurement " +
      "(USGS_EPICENTRE_UNCERTAINTY_FLOOR_M). Detection completeness is a function of instrument density: " +
      "M2 events are catalogued in California and invisible in the South Atlantic, so a sparse region " +
      "means sparse SEISMOMETERS, never sparse earthquakes.",
    minIntervalMs: MINUTE,
    cadenceReason:
      "The feed itself regenerates once a minute; asking more often re-downloads identical bytes and " +
      "the events it reports are minutes old by construction.",
    viewScoped: false,
    feed: { kind: "http", url: () => "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson" },
  },

  {
    layerId: "fires",
    title: "Active fire detections",
    source: {
      id: "nasa-firms-fires",
      label: "NASA FIRMS active fire detections (VIIRS S-NPP NRT)",
      venue: "firms.modaps.eosdis.nasa.gov",
      kind: "satellite",
      licence: FIRMS_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "nasa-firms-fires"),
      normalizationVersion: "firms-area-csv/1",
      authorization: "public_data",
      expectedPeriodMs: 3 * HOUR,
      defaultTtlMs: 6 * HOUR,
    },
    readiness: {
      sourceId: "nasa-firms-fires",
      // The key is FREE and self-service, which is exactly why the missing-key state has to be
      // visible rather than empty: an operator who sees "KEY REQUIRED — FIRMS_MAP_KEY" fixes it in
      // five minutes, and one who sees a map with no fires on it concludes nothing is burning.
      credential: {
        envVar: "FIRMS_MAP_KEY",
        obtainedFrom: "https://firms.modaps.eosdis.nasa.gov/api/map_key/",
      },
      clearance: {
        state: "cleared",
        readBy: "GEO_PARITY.md §3.2 (NASA FIRMS citation policy read 2026-08-29)",
        readAt: Date.UTC(2026, 7, 29),
      },
      staleServing: { serveStaleMs: 18 * HOUR, hardStaleMs: 3 * DAY },
    },
    limits:
      "A thermal anomaly is not a fire. VIIRS flags ~375 m pixels that are hot: gas flares, industrial " +
      "furnaces, volcanic vents and controlled burns all appear, and a real fire under cloud or between " +
      "overpasses does not. Coverage is polar-orbit sampling — typically a few passes a day at mid " +
      "latitudes — so absence between passes is absence of OBSERVATION. `confidence` is carried through " +
      "verbatim as the source spells it (low/nominal/high) and is not collapsed into a number.",
    minIntervalMs: 30 * MINUTE,
    cadenceReason:
      "NRT products land a few hours behind the satellite pass, and the pass rate is the real ceiling: " +
      "polling faster than a half-hour returns the same detections and spends a shared MAP_KEY quota.",
    viewScoped: true,
    feed: {
      kind: "http",
      url: (r) => {
      if (!r.key) return null;
      // FIRMS' area endpoint takes a west,south,east,north box and a day count. Clamped to the
      // provider's documented 10-degree area limit; one day back, because the surface says "active".
      const halfDeg = Math.min(10, Math.max(0.5, r.radiusKm / 111.32)) / 2;
      const west = q(r.center.lon - halfDeg, 3);
      const south = q(Math.max(-90, r.center.lat - halfDeg), 3);
      const east = q(r.center.lon + halfDeg, 3);
      const north = q(Math.min(90, r.center.lat + halfDeg), 3);
      return (
        `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(r.key)}` +
        `/VIIRS_SNPP_NRT/${west},${south},${east},${north}/1`
      );
      },
    },
  },

  {
    layerId: "aircraft",
    title: "Aircraft in the air",
    source: {
      id: "adsblol-aircraft",
      label: "adsb.lol aircraft (ADS-B)",
      venue: "api.adsb.lol",
      kind: "adsb",
      licence: ADSB_LOL_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "adsblol-aircraft"),
      normalizationVersion: "adsblol-v2-point/2",
      authorization: "public_data",
      expectedPeriodMs: 10 * SECOND,
      defaultTtlMs: 2 * MINUTE,
    },
    readiness: {
      sourceId: "adsblol-aircraft",
      clearance: {
        state: "cleared",
        readBy: "GEO_PARITY.md §3.2 (adsb.lol ODbL 1.0 + CC0 feeder dedication, read 2026-08-29)",
        readAt: Date.UTC(2026, 7, 29),
      },
      // An aircraft's last known position is worth drawing for a couple of minutes and worthless
      // after ten: at 250 m/s a five-minute-old dot is 75 km from the aeroplane.
      staleServing: { serveStaleMs: 5 * MINUTE, hardStaleMs: 15 * MINUTE },
    },
    limits:
      "Volunteer receivers. Coverage is a map of where people run antennas, not of where aeroplanes " +
      "are: dense over western Europe and North America, thin over Africa and central Asia, and " +
      "essentially absent over open ocean, where an aircraft in level flight simply is not there. " +
      "Aircraft without a transponder, with it switched off, or filtered upstream do not appear. " +
      "`alt_baro` is a PRESSURE altitude referenced to 1013.25 hPa, not a height above the ellipsoid.",
    minIntervalMs: 10 * SECOND,
    cadenceReason:
      "adsb.lol's published operational limit is on the order of one request per second and this " +
      "surface polls ONE shared cache for every viewer, so the interval is a property of the platform " +
      "rather than of how many people are looking. Ten seconds is the point where an airliner has " +
      "moved about two kilometres — visible motion without hammering a volunteer-funded endpoint.",
    viewScoped: true,
    feed: {
      kind: "http",
      url: (r) => {
        const nm = Math.min(ADSB_LOL_MAX_RADIUS_NM, Math.max(1, Math.round(r.radiusKm / 1.852)));
        return `https://api.adsb.lol/v2/lat/${q(r.center.lat, 2)}/lon/${q(r.center.lon, 2)}/dist/${nm}`;
      },
    },
  },

  {
    layerId: "weather",
    title: "Surface weather",
    source: {
      id: "noaa-metar-weather",
      label: "NOAA surface observations (METAR)",
      venue: "aviationweather.gov",
      kind: "sensor",
      licence: NOAA_METAR_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "noaa-metar-weather"),
      normalizationVersion: "noaa-metar/1",
      authorization: "public_data",
      expectedPeriodMs: HOUR,
      defaultTtlMs: 2 * HOUR,
    },
    readiness: {
      sourceId: "noaa-metar-weather",
      clearance: {
        state: "cleared",
        readBy:
          "weather.gov/disclaimer (NWS information is public domain) and aviationweather.gov/data/api " +
          "(keyless, at most 100 requests a minute), read 2026-11-13; docs/next/matrix-product.md § licences",
        readAt: Date.UTC(2026, 10, 13),
      },
      staleServing: { serveStaleMs: 6 * HOUR, hardStaleMs: DAY },
    },
    limits:
      "A station's measurement, at the station: temperature and dew point at 2 m, wind at 10 m, the " +
      "altimeter setting, and the cloud layers the station sees (an automated US station sees none " +
      "above 3.7 km). It is the weather OF AN ANCHOR only within the distance from the anchor to its " +
      "station, which is every value's horizontal uncertainty. Relative humidity, the surface pressure " +
      "at an anchor's height and the cloud cover in per cent are derived from the report and graded " +
      "`estimated`. Coverage is THE SAMPLED POINTS AND NOWHERE ELSE \u2014 this surface\u2019s anchors plus " +
      "whatever a caller added through `extraPoints` \u2014 and the space between them is not " +
      "interpolated. There is no weather code: a METAR's present weather is its own letters, carried as " +
      "they are.",
    minIntervalMs: 15 * MINUTE,
    cadenceReason:
      "A station reports routinely once an hour (an automated one every 20 minutes) and at once when the " +
      "weather changes; the upstream refreshes each minute. A read every 15 minutes catches each report " +
      "within a quarter of an hour; matrix-streams.ts reads it hourly for a physics solver's sake.",
    viewScoped: false,
    feed: {
      kind: "http",
      // ONE request for every point's station. The answer is matched to the request by station id,
      // never by position in the array: aviationweather.gov returns its reports in its own order.
      url: (req) => {
        const ids = [...new Set(weatherPointsFor(req).map((p) => p.station))];
        return `https://aviationweather.gov/api/data/metar?ids=${ids.join(",")}&format=json`;
      },
    },
  },

  // ─── Refused. Declared so the surface can say WHY a layer is missing. ───────

  {
    layerId: "ships",
    title: "Vessels (AIS)",
    source: {
      id: "aisstream-ships",
      label: "AISStream vessel positions",
      venue: "aisstream.io",
      kind: "ais",
      licence: {
        id: "unknown",
        url: "https://aisstream.io/documentation",
        attribution: "AISStream.io",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "aisstream-ships"),
      normalizationVersion: "unshipped/0",
      authorization: "unknown",
    },
    readiness: {
      sourceId: "aisstream-ships",
      credential: { envVar: "AISSTREAM_API_KEY", obtainedFrom: "https://aisstream.io/authenticate" },
      clearance: {
        // `no-terms-published`, NOT `not-checked` — the reading was done and the publisher grants
        // nothing. Until geo-core gained this state the two were spelled the same way, so this
        // entry's own prose ("this is not 'we failed to find the page'") contradicted the state it
        // was stored in. Both block; only this one is honest about why, and about the remedy.
        state: "no-terms-published",
        readBy: "operator:jf",
        // 2026-08-30, when the terms search below was performed and recorded.
        readAt: Date.UTC(2026, 7, 30),
        detail:
          "No terms-of-service document exists for this provider — this is not 'we failed to find the " +
          "page' (GEO_PARITY.md §3.2); their site was read and publishes only operational limits: three " +
          "connections per IP, and 'direct browser connections are not permitted — connect from your own " +
          "server and proxy only the information your clients need'. Operational limits are not a " +
          "licence grant, and silence is not permission, so this BLOCKS (§3.3 obligation 4). The only " +
          "way out is asking them in writing and keeping the reply. Read again 2026-11-06 " +
          "(docs/research/matrix-sources.md): the site links documentation, an account page and a privacy policy, " +
          "and still no terms.",
      },
    },
    limits:
      "Not ingested. AIS itself would carry its own: Class B transponders report far less often than " +
      "Class A, coastal receivers see perhaps 40 nautical miles, satellite AIS is sampled rather than " +
      "continuous, and a transponder can be switched off — which is precisely the vessel anyone cares " +
      "about.",
    minIntervalMs: DAY,
    cadenceReason: "Not fetched. The interval exists so a scheduler cannot be pointed at it by accident.",
    viewScoped: true,
    feed: { kind: "http", url: () => null },
  },

  {
    layerId: "flights-opensky",
    title: "Flights (OpenSky)",
    source: {
      id: "opensky-flights",
      label: "OpenSky Network state vectors",
      venue: "opensky-network.org",
      kind: "adsb",
      licence: {
        id: "opensky-non-commercial",
        url: "https://opensky-network.org/about/terms-of-use",
        attribution: "The OpenSky Network, https://opensky-network.org",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "opensky-flights"),
      normalizationVersion: "unshipped/0",
      authorization: "unknown",
    },
    readiness: {
      sourceId: "opensky-flights",
      clearance: {
        state: "blocked",
        detail:
          "Blocked twice over. §1 of the terms: the data is 'solely for the purpose of non-profit " +
          "research and non-profit education … Any use by a for-profit or commercial entity requires " +
          "written permission and a license'. §3(vi) blocks it again even for non-profits: 'Use of the " +
          "REST API in any operational capacity — including but not limited to integration into a live " +
          "product, service, or automated system — requires a written license, regardless of the " +
          "entity's non-profit status.' CommandAGI is a paid product; adsb.lol is the ODbL alternative " +
          "and is the aircraft layer above.",
      },
    },
    limits:
      "Not ingested. The data would carry the same coverage caveat as any ADS-B feed — receiver " +
      "density is not aircraft density — plus OpenSky's own aggregation delay of tens of seconds and " +
      "its sensor-coverage gaps over ocean and much of the southern hemisphere.",
    minIntervalMs: DAY,
    cadenceReason: "Not fetched. The interval exists so a scheduler cannot be pointed at it by accident.",
    viewScoped: true,
    feed: { kind: "http", url: () => null },
  },

  {
    layerId: "traffic",
    title: "Road traffic",
    source: {
      id: "tomtom-traffic",
      label: "TomTom traffic flow",
      venue: "api.tomtom.com",
      kind: "sensor",
      licence: {
        id: "tomtom-commercial",
        url: "https://www.tomtom.com/products/maps-apis/terms/",
        attribution: "© TomTom",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "tomtom-traffic"),
      normalizationVersion: "unshipped/0",
      authorization: "unknown",
    },
    readiness: {
      sourceId: "tomtom-traffic",
      clearance: {
        state: "blocked",
        detail:
          "Paid tiers exist and the block is not about money. Results may be cached only in CLIENTS, " +
          "only for the max-age their own cache-control header names, and — decisively — 'nothing under " +
          "Clause 11.4 entitles any form of caching for the purpose of scaling results to serve multiple " +
          "clients or users'. A worker-side tile cache serving many viewers, which is the only shape " +
          "this surface has, is the named prohibition.",
      },
    },
    limits:
      "Not ingested. Flow data would describe modelled speeds on segments TomTom has probe coverage " +
      "for, which is dense on motorways and thin on residential streets, and it is a rolling average " +
      "rather than an instantaneous measurement — a clear road with one stopped vehicle reads as " +
      "clear.",
    minIntervalMs: DAY,
    cadenceReason: "Not fetched. The interval exists so a scheduler cannot be pointed at it by accident.",
    viewScoped: true,
    feed: { kind: "http", url: () => null },
  },

  {
    layerId: "cables",
    title: "Submarine cables",
    source: {
      id: "telegeography-cables",
      label: "TeleGeography Submarine Cable Map",
      venue: "submarinecablemap.com",
      kind: "survey",
      licence: {
        id: "CC-BY-NC-SA-3.0",
        url: "https://creativecommons.org/licenses/by-nc-sa/3.0/",
        attribution: "TeleGeography Submarine Cable Map",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "telegeography-cables"),
      normalizationVersion: "unshipped/0",
      authorization: "unknown",
    },
    readiness: {
      sourceId: "telegeography-cables",
      clearance: {
        state: "blocked",
        detail:
          "CC BY-NC-SA 3.0 — NonCommercial AND ShareAlike. Non-commercial alone blocks a paid platform; " +
          "share-alike would additionally propagate to anything derived from it. The dataset's own " +
          "distributors instruct commercial deployments to delete the files or buy a commercial licence.",
      },
    },
    limits:
      "Not ingested. The dataset is a SCHEMATIC: cable routes are drawn for legibility and are not " +
      "surveyed positions, landing points are approximate, and capacity and ownership figures are " +
      "TeleGeography's commercial research rather than an operator disclosure.",
    minIntervalMs: DAY,
    cadenceReason: "Not fetched. The interval exists so a scheduler cannot be pointed at it by accident.",
    viewScoped: false,
    feed: { kind: "http", url: () => null },
  },

  {
    layerId: "satellites",
    title: "Satellites",
    source: {
      id: "celestrak-satellites",
      label: "CelesTrak general perturbations element sets (space stations)",
      venue: "celestrak.org",
      kind: "model",
      licence: {
        id: "usspacecom-basic-ssa-redistribution",
        url: "https://www.space-track.org/documentation#/user_agree",
        attribution: "Orbital elements: 18th Space Defense Squadron via Space-Track.org, from CelesTrak",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "celestrak-satellites"),
      normalizationVersion: "celestrak-gp-tle/1",
      authorization: "public_data",
      expectedPeriodMs: 2 * HOUR,
      // An element set is drawn by propagation, so its currency is its epoch's age, carried by each observation's
      // own `expiresAt` (the motion policy's 14-day bound); this TTL only says when the READER is behind.
      defaultTtlMs: 12 * HOUR,
    },
    readiness: {
      sourceId: "celestrak-satellites",
      // CelesTrak's GP data are the 18th Space Defense Squadron's element sets, which it gets from Space-Track (its
      // GP data formats page). Space-Track's user agreement: "USSPACECOM has provided express blanket approval for
      // transfer/redistribution of basic SSA data and services accessed via www.Space-Track.org conditioned on
      // appropriate citation", and basic SSA data are "Two-Line Elements (TLEs) and Orbital Mean-element Messages
      // (OMMs)". CelesTrak "makes these resources freely available to all users" under its usage policy, which sets
      // the rate: "only download data once per update", "for GP data, updates are once every 2 hours". The citation
      // is the attribution, shown wherever a satellite is drawn.
      clearance: {
        state: "cleared",
        readBy: "docs/research/matrix-sources.md § CelesTrak (usage policy, GP data formats and Space-Track's user agreement read 2026-11-06)",
        readAt: Date.UTC(2026, 10, 6),
      },
      staleServing: { serveStaleMs: 3 * DAY, hardStaleMs: 14 * DAY },
    },
    limits:
      "A TLE is a MEAN element set for one propagator: positions come from SGP4 and degrade at roughly a " +
      "kilometre a day from epoch (the ISS from its element set of 2026-11-05 20:28 UTC stood 2.2 to 2.8 km from " +
      "NASA's published ephemeris 15 to 22 h later, 5.1 km at 26 h), manoeuvring satellites are wrong within " +
      "hours, and the public catalogue omits objects the originating agency does not publish. Only the space " +
      "stations group is read (a set of 225 minutes or more would be propagated by SDP4; none is in it), and a set " +
      "SGP4 refuses (diverged, decayed) is dropped with a warning.",
    minIntervalMs: 2 * HOUR,
    cadenceReason:
      "CelesTrak regenerates GP data every two hours, asks for one download per update, and firewalls clients " +
      "that keep polling after a non-200. The source is global, so one tail serves every viewer.",
    viewScoped: false,
    feed: { kind: "http", url: () => "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle" },
  },

  {
    layerId: "ships-archive",
    title: "Vessels (AIS archive, replay)",
    source: {
      id: "noaa-ais-archive",
      label: "NOAA Marine Cadastre AIS broadcast points (daily archive)",
      venue: "marinecadastre.gov",
      kind: "ais",
      licence: {
        id: "public-domain-usgov",
        url: "https://www.fisheries.noaa.gov/inport/item/77594",
        attribution: "AIS: NOAA Office for Coastal Management and BOEM, MarineCadastre.gov (U.S. Coast Guard NAIS)",
        requiresAttribution: true,
      },
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "noaa-ais-archive"),
      normalizationVersion: "marinecadastre-ais-csv/1",
      authorization: "public_data",
    },
    readiness: {
      sourceId: "noaa-ais-archive",
      // A work of the U.S. Government (NOAA's Office for Coastal Management with BOEM, from the Coast Guard's
      // receivers). Its InPort record: "Access Constraints: None", "Use Constraints: For coastal and ocean planning"
      // (the purpose it was made for, not a prohibition); its distribution liability is the Marine Cadastre
      // disclaimer. The archive's repository: "All content is licensed under the CC0 1.0 Universal public domain
      // dedication". Not for navigation.
      clearance: {
        state: "cleared",
        readBy: "docs/research/matrix-sources.md § NOAA Marine Cadastre (InPort record 77594 and the archive's repository read 2026-11-06)",
        readAt: Date.UTC(2026, 10, 6),
      },
    },
    limits:
      "An archive, replayed, never live: the files are published months after the day. The positions are what the " +
      "Coast Guard's shore receivers heard (about 40 nautical miles out), sampled to about one a minute per vessel; " +
      "Class B transponders report less often than Class A, and a transponder can be switched off. NOAA keeps the " +
      "names and types the vessels broadcast and no longer corrects them from the Coast Guard's register. The " +
      "positions carry no accuracy, so each takes a declared 10 m floor (AIS_POSITION_UNCERTAINTY_FLOOR_M).",
    minIntervalMs: DAY,
    cadenceReason:
      "One file per day, published once; the import reads one day once. A day is 278 MB compressed, so it is " +
      "read on a workstation and only the slice is kept.",
    viewScoped: false,
    feed: {
      kind: "archive",
      fileUrl: (day) => `https://noaaocm.blob.core.windows.net/ais/csv2/csv${day.slice(0, 4)}/ais-${day}.csv.zst`,
    },
  },

  // ─── The economic layers. Projections of platform data; NO second store. ───
  //
  // Each of these READS an existing platform read path (`economy.ts`'s `PlatformReadContext`) and
  // normalizes rows into observations. Their `licence` is first-party and their `clearance` is
  // `cleared` with nothing to read — the one case where that is honest, because the terms are ours.
  // Three of the four are `accountScope`d, which is what makes a signed-out viewer see
  // ACCOUNT REQUIRED rather than an empty layer.

  {
    layerId: "activity",
    title: "Agents at work",
    source: {
      id: "platform-activity",
      label: "CommandAGI live threads",
      venue: "commandagi.threads",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-activity"),
      normalizationVersion: "platform-activity/1",
      authorization: "authorized",
      expectedPeriodMs: MINUTE,
      defaultTtlMs: 10 * MINUTE,
    },
    readiness: {
      sourceId: "platform-activity",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI's own data)", readAt: Date.UTC(2026, 7, 31) },
      staleServing: { serveStaleMs: HOUR, hardStaleMs: 6 * HOUR },
    },
    limits:
      "PUBLIC threads only, and only the ones whose owner attached an origin pin. A pin is a place the " +
      "owner NAMED, not a measured fix, so it carries a declared 500 m floor rather than an accuracy; " +
      "a thread with no pin is invisible here and is not absent from the platform. This is where work " +
      "was STARTED from, never where a cloud VM physically runs.",
    minIntervalMs: MINUTE,
    cadenceReason:
      "A thread's pin does not move and threads start on a human timescale; a minute is already faster " +
      "than the thing it observes.",
    viewScoped: false,
    feed: { kind: "platform", readerId: "platform-activity", requiresAccount: false },
  },

  {
    layerId: "demand",
    title: "Located demand",
    source: {
      id: "platform-demand",
      label: "Open located orders",
      venue: "commandagi.market",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-demand"),
      normalizationVersion: "platform-demand/1",
      authorization: "authorized",
      expectedPeriodMs: 30 * SECOND,
      defaultTtlMs: 5 * MINUTE,
    },
    readiness: {
      sourceId: "platform-demand",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      accountScope: {
        reason:
          "Located orders are visible to the accounts entitled to fill them — the platform\u2019s public order " +
          "book deliberately carries no geography (`market-do.ts`\u2019s view() projects price and depth only). " +
          "Sign in to see the demand you are eligible for.",
      },
      staleServing: { serveStaleMs: 10 * MINUTE, hardStaleMs: HOUR },
    },
    limits:
      "Only orders that carry a PIN. A geo term is optional on an order and most orders have none, so " +
      "this shows located demand and not demand. The circle around a pin is the buyer\u2019s OWN declared " +
      "radius where they declared one — a market term hashed into the tape, not a rendering choice — and " +
      "a declared 500 m floor where they did not. Eligibility is the platform\u2019s: what you cannot fill, " +
      "you do not see.",
    minIntervalMs: 30 * SECOND,
    cadenceReason:
      "An order book moves in seconds but a MAP of it does not: at half a minute a pin has not moved and " +
      "the read is one indexed query per cell rather than one per viewer.",
    viewScoped: true,
    feed: { kind: "platform", readerId: "platform-demand", requiresAccount: true },
  },

  {
    layerId: "fleet",
    title: "Your fleet",
    source: {
      id: "platform-fleet",
      label: "Embodiments reporting a fix",
      venue: "commandagi.embodiments",
      kind: "robot",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-fleet"),
      normalizationVersion: "platform-fleet/1",
      authorization: "authorized",
      expectedPeriodMs: 15 * SECOND,
      defaultTtlMs: 2 * MINUTE,
    },
    readiness: {
      sourceId: "platform-fleet",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      accountScope: { reason: "An embodiment\u2019s location is its owner\u2019s. Sign in to see your own fleet." },
      staleServing: { serveStaleMs: 5 * MINUTE, hardStaleMs: 30 * MINUTE },
    },
    limits:
      "Only YOUR embodiments, and only the ones that have reported a fix WITH a stated accuracy. A fix " +
      "with no accuracy is skipped and counted in the layer\u2019s warnings rather than drawn at an invented " +
      "one — an un-instrumented fix would otherwise out-vote every honest source the moment two " +
      "disagree. A cloud VM has no fix at all and is not a gap in this layer.",
    minIntervalMs: 15 * SECOND,
    cadenceReason:
      "A ground robot at walking pace covers about 20 m in fifteen seconds, which is the scale at which " +
      "a fleet map stops being current. Faster would poll a DB per viewer for motion nobody can see.",
    viewScoped: false,
    feed: { kind: "platform", readerId: "platform-fleet", requiresAccount: true },
  },

  {
    layerId: "compute",
    title: "Compute regions",
    source: {
      id: "platform-compute",
      label: "CommandAGI compute regions",
      venue: "commandagi.capacity",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-compute"),
      normalizationVersion: "platform-compute/1",
      authorization: "authorized",
      expectedPeriodMs: 5 * MINUTE,
      defaultTtlMs: HOUR,
    },
    readiness: {
      sourceId: "platform-compute",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      staleServing: { serveStaleMs: 6 * HOUR, hardStaleMs: DAY },
    },
    limits:
      "Every value here is graded `estimated` and the reason is structural: `Region` is a STRING in " +
      "`packages/domain/core/src/types.ts` and the platform holds no region\u2192coordinate table, so the position " +
      "is the vendor\u2019s published metro location with a 60 km extent — a cloud region is several " +
      "availability zones across a metropolitan area, not a point anybody surveyed. Free CAPACITY is not " +
      "carried: there is no DB-level capacity read to project, so this layer says WHERE the platform " +
      "runs and never HOW MUCH is left.",
    minIntervalMs: 5 * MINUTE,
    cadenceReason:
      "A region does not move and its instance count changes on a minutes timescale; five minutes is " +
      "faster than an operator can act on either.",
    viewScoped: false,
    feed: { kind: "platform", readerId: "platform-compute", requiresAccount: false },
  },

  {
    layerId: "supply",
    title: "Located supply",
    source: {
      id: "platform-supply",
      label: "Open located asks",
      venue: "commandagi.market",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-supply"),
      normalizationVersion: "platform-supply/1",
      authorization: "authorized",
      expectedPeriodMs: 30 * SECOND,
      defaultTtlMs: 5 * MINUTE,
    },
    readiness: {
      sourceId: "platform-supply",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      accountScope: {
        reason:
          "An ask is visible to the accounts entitled to lift it, on the same rule the bid half already " +
          "uses. Sign in to see the supply you are eligible to buy.",
      },
      staleServing: { serveStaleMs: 10 * MINUTE, hardStaleMs: HOUR },
    },
    limits:
      "The ASK half of the SAME order tape `demand` reads the bid half of \u2014 `orders.side`, one table, " +
      "one nullable `geo` column \u2014 and therefore subject to the identical limit: only orders that carry " +
      "a PIN. This is not a catalogue. `supplier_products` carries no coordinate anywhere in the schema, " +
      "so a product\u2019s location is a thing this platform does not know; joining one to its seller\u2019s " +
      "presence pin would assert that a product is where its seller\u2019s phone was. The circle is the " +
      "SELLER\u2019s own declared radius where they declared one, and a declared 500 m floor where they " +
      "did not.",
    minIntervalMs: 30 * SECOND,
    cadenceReason:
      "The same half-minute the bid half takes, and for the same reason: an order book moves in seconds " +
      "but a map of it does not, and one indexed query per cell beats one per viewer.",
    viewScoped: true,
    feed: { kind: "platform", readerId: "platform-supply", requiresAccount: true },
  },

  {
    layerId: "suppliers",
    title: "Available suppliers",
    source: {
      id: "platform-suppliers",
      label: "Online suppliers with a pin",
      venue: "commandagi.presence",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-suppliers"),
      normalizationVersion: "platform-suppliers/1",
      authorization: "authorized",
      expectedPeriodMs: 30 * SECOND,
      defaultTtlMs: 5 * MINUTE,
    },
    readiness: {
      sourceId: "platform-suppliers",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      accountScope: {
        reason:
          "A supplier\u2019s pin is a live human location, disclosed to the pools they are active in and to " +
          "nobody else. Sign in to see the suppliers you share a workforce with.",
      },
      staleServing: { serveStaleMs: 10 * MINUTE, hardStaleMs: HOUR },
    },
    limits:
      "AVAILABILITY, never inventory: a supplier\u2019s advertised classes say what they are WILLING to " +
      "fill, not what they hold. Only suppliers who are online, share a workforce with you, advertise at " +
      "least one class, and reported a pin WITH a stated accuracy \u2014 a pin with no accuracy is skipped " +
      "and counted in the warnings rather than drawn at an invented one, exactly as a fleet fix is. The " +
      "circle drawn is that ACCURACY; the supplier\u2019s own serve radius is a market term and is carried " +
      "as an attribute, because how far someone will travel and how well their phone knows where they " +
      "are are different claims that must not share a ring.",
    minIntervalMs: 30 * SECOND,
    cadenceReason:
      "A presence row is rewritten when a supplier moves or toggles online; half a minute is under the " +
      "cadence at which either changes and keeps the read to one indexed scan per cell.",
    viewScoped: true,
    feed: { kind: "platform", readerId: "platform-suppliers", requiresAccount: true },
  },

  {
    layerId: "fulfilment",
    title: "Fills",
    source: {
      id: "platform-fulfilment",
      label: "Matched trades, located through their orders",
      venue: "commandagi.trades",
      kind: "derived",
      licence: PLATFORM_LICENCE,
      streams: sourceStreamPaths(WORLDVIEW_STREAM_ROOT, "platform-fulfilment"),
      normalizationVersion: "platform-fulfilment/1",
      authorization: "authorized",
      expectedPeriodMs: MINUTE,
      defaultTtlMs: 15 * MINUTE,
    },
    readiness: {
      sourceId: "platform-fulfilment",
      clearance: { state: "cleared", readBy: "first-party (CommandAGI\u2019s own data)", readAt: Date.UTC(2026, 7, 31) },
      accountScope: {
        reason: "A fill is the two counterparties\u2019 business. Sign in to see the fills you were a party to.",
      },
      staleServing: { serveStaleMs: 30 * MINUTE, hardStaleMs: 2 * HOUR },
    },
    limits:
      "EVERY position here is graded `estimated`, and the reason is structural: `trades` carries no " +
      "geography at all \u2014 it names a `bid_id` and an `ask_id` \u2014 so a fill is drawn at one of those " +
      "orders\u2019 declared pins and the `pinFrom` attribute says which. The work may happen anywhere " +
      "inside the radius that order declared. The PARCEL half of fulfilment is not here and is refused " +
      "rather than approximated: `fulfillments` holds a carrier, a tracking number and a label URL and " +
      "no coordinate, and a shipping address becomes a coordinate only by geocoding it \u2014 a " +
      "third-party call under terms nobody has cleared (GEO_PARITY.md \u00a73).",
    minIntervalMs: MINUTE,
    cadenceReason:
      "A fill is an event, not a moving object: once it has happened its pin never changes, so the only " +
      "thing a faster poll buys is seeing it sooner than a minute.",
    viewScoped: true,
    feed: { kind: "platform", readerId: "platform-fulfilment", requiresAccount: true },
  },
] as const;

/**
 * The upstream request a view implies: its centre, and the ground radius its diagonal covers.
 *
 * Pure, and here rather than in the poller so it can be tested without a network — the radius is
 * what decides how much of an upstream's quota one viewer's pan costs, and getting it wrong is not
 * visible in the picture. The half-diagonal is used rather than the half-width so that a wide view
 * asks for the corners it is actually going to draw.
 */
export function upstreamRequestFor(
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
  key?: string,
): UpstreamRequest {
  const mpp = metresPerPixel(view);
  const radiusKm = (mpp * Math.hypot(viewportPx.width, viewportPx.height)) / 2 / 1000;
  return key === undefined
    ? { center: view.center, radiusKm }
    : { center: view.center, radiusKm, key };
}

/** One entry by source id, or `undefined`. */
export function worldviewSource(sourceId: string): WorldviewSourceEntry | undefined {
  return WORLDVIEW_SOURCES.find((e) => e.source.id === sourceId);
}

/**
 * The entries a poller may actually fetch: cleared terms, and a URL builder that can return one.
 *
 * A source with a `credential` still appears here — the missing key is a RUNTIME state
 * (`key-required`), assessed per request against the credential bag, not a registry-time exclusion.
 * Filtering it out here would delete the very state `GEO_PARITY.md` §3.3 obligation 2 exists to make
 * visible.
 */
export function fetchableSources(): WorldviewSourceEntry[] {
  return WORLDVIEW_SOURCES.filter((e) => e.readiness.clearance.state === "cleared");
}
