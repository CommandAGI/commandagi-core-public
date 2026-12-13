// REAL DATA INGESTION — pull live public figures from the World Bank Open Data API (no key, CORS-open)
// and materialise them as real `.dataset` files through the host adapter. This is the seam that turns the
// applet from "illustrative demo numbers" into "real data": the same file schema, just sourced live.
//
// World Bank `country.id` is ISO-3166 alpha-2 (matching our entity ids), so values bind straight to
// geometry. Aggregates (regions/income groups) are dropped by keeping only ids we know as countries.

import {
  crosswalkBatch,
  resolveCrosswalk,
  type Crosswalk,
  type CrosswalkResolution,
} from "@commandagi/geo-core/crosswalk";

import { COUNTRIES, COMTRADE_REPORTERS } from "./world";
import {
  CENSUS_CROSSWALK,
  COMTRADE_CROSSWALK,
  EIA_CROSSWALK,
  USGS_CROSSWALK,
  geoSourceLicenceLine,
} from "./sources";
import type { DatasetData } from "./schemas";

/**
 * WHAT A NORMALIZE PASS FOUND, INCLUDING WHAT IT COULD NOT PLACE.
 *
 * Every one of these adapters used to end its loop with `if (!iso2 || !KNOWN.has(iso2)) continue;` and
 * return only the rows. That line's own comment named two different things — "drop aggregates +
 * countries we can't place" — and the code could not tell them apart, so a reporter code the upstream
 * started publishing last quarter vanished exactly like an aggregate we meant to drop. The totals
 * moved and nothing said why.
 *
 * `unmapped` is the fix, and it is a RETURN VALUE rather than a log line for the reason
 * `geo-core/crosswalk.ts` gives: handing the set back makes dropping it a visible line of code instead
 * of the absence of one. `buildTradeDataset` and friends carry it into the `.dataset`'s own
 * provenance, so the gap survives the file being copied and re-imported.
 */
export interface NormalizedRows {
  readonly rows: EIARow[];
  /** Upstream codes the crosswalk has no row for. A GAP IN OUR TABLE, not a decision. */
  readonly unmapped: readonly string[];
  /** Upstream codes the crosswalk deliberately excludes, with the declared reason. */
  readonly excluded: readonly string[];
}

/**
 * One GET to a keyed source, made by the place that holds the keys: `url(key)` is the request with an account's key.
 * The api Worker gives an account of the source's service and moves to the next one when the provider refuses it
 * (docs/services.md § choice and failover); the key never reaches this code.
 */
export type KeyedGet = (url: (key: string) => string) => Promise<Response>;

/**
 * WHAT A BUILDER NEEDS THAT IS NOT IN THE ROWS.
 *
 * `retrievedAt` was written as the literal `undefined` at all four provenance sites, so no dataset in
 * this studio could answer "when was this read" — which is the first question anyone asks of a figure
 * and the input `geo-core`'s freshness grading needs. It is a PARAMETER and never a clock read here,
 * so a builder stays pure and replayable; `project-operations.ts` passes `io.now()`.
 */
export interface BuildOptions {
  /** ISO timestamp of the fetch. Supplied by the caller — this module never reads a clock. */
  retrievedAt?: string;
  /** From {@link NormalizedRows}. Carried into provenance so the gap travels with the data. */
  unmapped?: readonly string[];
}

/** The provenance line naming what a normalize pass could not place, or nothing when it placed all. */
function unmappedNote(x: Crosswalk, unmapped: readonly string[]): string[] {
  if (unmapped.length === 0) return [];
  return [
    `${unmapped.length} upstream code(s) had no row in ${x.id} and were DROPPED: ` +
      `${unmapped.slice(0, 12).join(", ")}${unmapped.length > 12 ? ", …" : ""}. ` +
      `These are gaps in our crosswalk, not upstream aggregates — the totals here exclude them.`,
  ];
}

export interface WBIndicator {
  id: string;
  name: string;
  units: string;
  /** The role its dataset declares when a model reads this indicator by role (trade-gravity reads `gdp`). */
  role?: string;
}

/** A curated set of high-signal geoeconomic indicators. */
export const WB_INDICATORS: WBIndicator[] = [
  { id: "NY.GDP.MKTP.CD", name: "GDP (current US$)", units: "USD", role: "gdp" },
  { id: "NV.IND.TOTL.CD", name: "Industry value added (current US$)", units: "USD", role: "industrial-output" },
  { id: "NY.GDP.PCAP.CD", name: "GDP per capita (current US$)", units: "USD" },
  { id: "FP.CPI.TOTL.ZG", name: "Inflation (annual %)", units: "% YoY" },
  { id: "SP.POP.TOTL", name: "Population, total", units: "people" },
  { id: "SL.UEM.TOTL.ZS", name: "Unemployment (% labor force)", units: "%" },
  { id: "NE.EXP.GNFS.ZS", name: "Exports (% of GDP)", units: "% of GDP" },
  { id: "EG.USE.PCAP.KG.OE", name: "Energy use per capita", units: "kg oil eq." },
];

const KNOWN = new Set(COUNTRIES.map((c) => c.iso));

export interface WBRow {
  iso2: string;
  value: number;
  date: string;
}

/** Fetch one indicator for a set of recent years; returns the most recent non-null value per country.
 *  A page asks the platform's ingest route: its Content-Security-Policy lets it connect to its own origin only, so
 *  the World Bank itself is out of its reach. Headless (the api Worker, a test) asks the World Bank. */
export async function fetchWorldBank(indicator: string, years = "2018:2023"): Promise<WBRow[]> {
  const page = typeof window !== "undefined";
  const res = await fetch(
    page
      ? `/platform/v1/geo/ingest?indicator=${encodeURIComponent(indicator)}&years=${encodeURIComponent(years)}`
      : `https://api.worldbank.org/v2/country/all/indicator/${encodeURIComponent(indicator)}?format=json&per_page=20000&date=${years}`,
  );
  if (!res.ok) throw new Error(page ? `the platform's World Bank ingest answered ${res.status}` : `World Bank API ${res.status}`);
  const json = (await res.json()) as [
    unknown,
    Array<{
      country?: { id?: string };
      countryiso3code?: string;
      value: number | null;
      date: string;
    }>,
  ];
  const rows = json[1] ?? [];
  const latest = new Map<string, WBRow>();
  for (const r of rows) {
    if (r.value == null) continue;
    const iso2 = r.country?.id ?? "";
    if (!KNOWN.has(iso2)) continue; // drop aggregates + countries we can't place
    const prev = latest.get(iso2);
    if (!prev || r.date > prev.date)
      latest.set(iso2, { iso2, value: Number(r.value), date: r.date });
  }
  return Array.from(latest.values());
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// EIA — U.S. Energy Information Administration, International Energy Statistics (per-country, annual).
// Real energy production/consumption by country — exactly what an energy-shock scenario needs (true
// producer weights, not illustrative fills). Keyed (api.eia.gov), so the browser goes through the same
// `/platform/v1/geo/ingest` proxy which injects the server-side key; the headless agent path passes the key in.
// The key is a plain api.data.gov key (an account of `data-gov`, docs/services.md) — api.eia.gov honors it.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A curated EIA International series: a (product, activity) pair over the country dimension. Codes are
 *  from the live EIA facet metadata (international/facet/{productId,activityId}); units come from the data. */
export interface EIASeries {
  id: string;
  name: string;
  productId: string;
  activityId: string;
}

export const EIA_SERIES: EIASeries[] = [
  {
    id: "petroleum-production",
    name: "Petroleum & other liquids — production",
    productId: "53",
    activityId: "1",
  },
  {
    id: "petroleum-consumption",
    name: "Petroleum & other liquids — consumption",
    productId: "53",
    activityId: "2",
  },
  {
    id: "natural-gas-production",
    name: "Dry natural gas — production",
    productId: "26",
    activityId: "1",
  },
  {
    id: "primary-energy-production",
    name: "Primary energy — production",
    productId: "44",
    activityId: "1",
  },
  {
    id: "primary-energy-consumption",
    name: "Primary energy — consumption",
    productId: "44",
    activityId: "2",
  },
];

export interface EIARow {
  iso2: string;
  value: number;
  date: string;
  unit: string;
}

/** Build the api.eia.gov International data URL for a series + year window. Shared by the server proxy
 *  (which injects the key) and the headless fetch (which is passed the key) so the query lives in ONE place. */
export function eiaUpstreamUrl(series: EIASeries, years: string, apiKey: string): string {
  const [start, end] = years.split(":");
  const parts = [
    `api_key=${encodeURIComponent(apiKey)}`,
    "frequency=annual",
    "data[]=value",
    `facets[productId][]=${encodeURIComponent(series.productId)}`,
    `facets[activityId][]=${encodeURIComponent(series.activityId)}`,
    `start=${encodeURIComponent(start ?? "2010")}`,
    ...(end ? [`end=${encodeURIComponent(end)}`] : []),
    "length=5000",
  ];
  return `https://api.eia.gov/v2/international/data/?${parts.join("&")}`;
}

/** Normalize an EIA International response into the latest non-null annual value per KNOWN country
 *  (alpha-3 → alpha-2; aggregates and un-placed countries dropped, exactly like the World Bank path). */
export function normalizeEIA(json: unknown): NormalizedRows {
  const data =
    (
      json as {
        response?: {
          data?: Array<{
            countryRegionId?: string;
            period?: string;
            value?: unknown;
            unit?: string;
          }>;
        };
      }
    )?.response?.data ?? [];
  const latest = new Map<string, EIARow>();
  const codes = data.map((r) => r.countryRegionId ?? "").filter((c) => c !== "");
  const batch = crosswalkBatch(EIA_CROSSWALK, codes);
  for (const r of data) {
    const iso2 = batch.mapped.get(r.countryRegionId ?? "");
    if (!iso2) continue;
    const value = Number(r.value);
    if (!Number.isFinite(value)) continue;
    const date = String(r.period ?? "");
    const prev = latest.get(iso2);
    if (!prev || date > prev.date)
      latest.set(iso2, { iso2, value, date, unit: String(r.unit ?? "") });
  }
  return {
    rows: Array.from(latest.values()),
    unmapped: batch.unmapped,
    excluded: [...batch.excluded.keys()],
  };
}

/** Fetch one EIA series. Browser → same-origin proxy (`?source=eia`, key stays server-side); headless →
 *  api.eia.gov through `get`, which makes the request with an account of `data-gov` (the api Worker's). */
export async function fetchEIA(
  seriesId: string,
  opts: { years?: string; get?: KeyedGet } = {},
): Promise<NormalizedRows> {
  const series = EIA_SERIES.find((s) => s.id === seriesId);
  if (!series) throw new Error(`unknown EIA series: ${seriesId}`);
  const years = opts.years ?? "2010:2024";
  if (typeof window !== "undefined") {
    const res = await fetch(
      `/platform/v1/geo/ingest?source=eia&series=${encodeURIComponent(seriesId)}&years=${encodeURIComponent(years)}`,
    );
    if (!res.ok) throw new Error(`EIA proxy ${res.status}`);
    return normalizeEIA(await res.json());
  }
  if (!opts.get) throw new Error("EIA fetch requires an api key server-side (SVC__DATA_GOV__MAIN__API_KEY)");
  const res = await opts.get((key) => eiaUpstreamUrl(series, years, key));
  if (!res.ok) throw new Error(`EIA API ${res.status}`);
  return normalizeEIA(await res.json());
}

/** Build a real `.dataset` payload from fetched EIA rows (units taken from the data itself). */
export function buildEIADataset(series: EIASeries, rows: EIARow[], opts: BuildOptions = {}): DatasetData {
  const years = rows.map((r) => r.date).sort();
  return {
    units: rows[0]?.unit ?? "",
    entityKind: "country",
    temporalResolution: "annual",
    temporalCoverage: years.length ? { start: years[0]!, end: years.at(-1)! } : undefined,
    provenance: {
      source: "U.S. EIA — International Energy Statistics",
      sourceUrl: "https://www.eia.gov/international/data/world",
      license: geoSourceLicenceLine("eia"),
      retrievedAt: opts.retrievedAt,
      transformations: [
        `${series.name} (EIA productId ${series.productId} / activityId ${series.activityId}).`,
        "Latest non-null annual value per country over the requested window.",
        `ISO alpha-3 → alpha-2 via ${EIA_CROSSWALK.id}, asserted by ${EIA_CROSSWALK.assertedBy}.`,
        ...unmappedNote(EIA_CROSSWALK, opts.unmapped ?? []),
      ],
    },
    observations: rows.map((r) => ({
      entity: r.iso2,
      date: r.date,
      value: r.value,
      quality: "observed" as const,
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// UN Comtrade — global merchandise trade (per-country totals vs the World). Real total exports/imports
// by country (USD) — the headline trade layer + the producer/consumer weights a trade-gravity scenario
// needs. Keyed (comtradeapi.un.org, "Free APIs" subscription key); browser → proxy, headless → direct.
// Country dimension is Comtrade's own reporter codes (M49-based, some diverge), mapped via COMTRADE_TO_A2.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface TradeSeries {
  id: string;
  name: string;
  flowCode: "X" | "M";
}

export const COMTRADE_SERIES: TradeSeries[] = [
  { id: "merchandise-exports", name: "Total merchandise exports (to World)", flowCode: "X" },
  { id: "merchandise-imports", name: "Total merchandise imports (from World)", flowCode: "M" },
];

/** Build the comtradeapi.un.org data URL for a flow + year, fully aggregated to one row per reporter
 *  (partner=World, partner2=0, mode-of-transport=0, customs=C00, cmdCode=TOTAL). The subscription key
 *  rides in the `subscription-key` query param (the OpenAPI's apiKeyQuery scheme). */
export function comtradeUpstreamUrl(series: TradeSeries, year: string, apiKey: string): string {
  const q = [
    `reporterCode=${COMTRADE_REPORTERS}`,
    `period=${encodeURIComponent(year)}`,
    "partnerCode=0",
    "partner2Code=0",
    "cmdCode=TOTAL",
    `flowCode=${series.flowCode}`,
    "motCode=0",
    "customsCode=C00",
    `subscription-key=${encodeURIComponent(apiKey)}`,
  ];
  return `https://comtradeapi.un.org/data/v1/get/C/A/HS?${q.join("&")}`;
}

/** Normalize a Comtrade response → USD value per KNOWN country (M49 → alpha-2; aggregates dropped). */
export function normalizeComtrade(json: unknown, year: string): NormalizedRows {
  const data =
    (json as { data?: Array<{ reporterCode?: number | string; primaryValue?: unknown }> })?.data ??
    [];
  const out = new Map<string, EIARow>();
  const batch = crosswalkBatch(
    COMTRADE_CROSSWALK,
    data.map((r) => String(r.reporterCode ?? "")).filter((c) => c !== "" && c !== "undefined"),
  );
  for (const r of data) {
    const iso2 = batch.mapped.get(String(r.reporterCode ?? ""));
    if (!iso2) continue;
    const value = Number(r.primaryValue);
    if (!Number.isFinite(value) || value <= 0) continue;
    // One aggregate row per reporter already (partner2=0/mot=0/customs=C00); keep the larger if dupes.
    const prev = out.get(iso2);
    if (!prev || value > prev.value) out.set(iso2, { iso2, value, date: year, unit: "USD" });
  }
  return { rows: Array.from(out.values()), unmapped: batch.unmapped, excluded: [...batch.excluded.keys()] };
}

/** Fetch one Comtrade trade series for a year. Browser → proxy (key server-side); headless → direct. */
export async function fetchComtrade(
  seriesId: string,
  opts: { year?: string; get?: KeyedGet } = {},
): Promise<NormalizedRows> {
  const series = COMTRADE_SERIES.find((s) => s.id === seriesId);
  if (!series) throw new Error(`unknown Comtrade series: ${seriesId}`);
  const year = opts.year ?? "2022";
  if (typeof window !== "undefined") {
    const res = await fetch(
      `/platform/v1/geo/ingest?source=comtrade&series=${encodeURIComponent(seriesId)}&years=${encodeURIComponent(year)}`,
    );
    if (!res.ok) throw new Error(`Comtrade proxy ${res.status}`);
    return normalizeComtrade(await res.json(), year);
  }
  if (!opts.get)
    throw new Error("Comtrade fetch requires an api key server-side (SVC__COMTRADE__MAIN__API_KEY)");
  const res = await opts.get((key) => comtradeUpstreamUrl(series, year, key));
  if (!res.ok) throw new Error(`Comtrade API ${res.status}`);
  return normalizeComtrade(await res.json(), year);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// U.S. Census Bureau — International Trade (US-BILATERAL: US trade with each partner country, USD/year).
// Distinct from Comtrade's global totals — this is "US trade WITH country X", exactly the relationship a
// US-centric tariff scenario (the US–China demo) turns on. Keyed (api.census.gov; a free key, an account of `census`).
// Country dimension is Census Schedule-C codes, mapped via CENSUS_TO_A2. The US is the reporter, so it
// never appears as a partner. Annual total = December's year-to-date value (ALL_VAL_YR / GEN_VAL_YR).
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface CensusSeries {
  id: string;
  name: string;
  endpoint: "exports" | "imports";
  valueVar: "ALL_VAL_YR" | "GEN_VAL_YR";
}

export const CENSUS_SERIES: CensusSeries[] = [
  {
    id: "us-exports-by-partner",
    name: "US exports by partner country",
    endpoint: "exports",
    valueVar: "ALL_VAL_YR",
  },
  {
    id: "us-imports-by-partner",
    name: "US imports by partner country",
    endpoint: "imports",
    valueVar: "GEN_VAL_YR",
  },
];

/** Build the api.census.gov International Trade URL for a series + year (December → full-year cumulative),
 *  country-total granularity (NO COMM_LVL → one row per partner country). */
export function censusUpstreamUrl(series: CensusSeries, year: string, apiKey: string): string {
  const q = [
    `get=CTY_CODE,CTY_NAME,${series.valueVar}`,
    `time=${encodeURIComponent(year)}-12`,
    `key=${encodeURIComponent(apiKey)}`,
  ];
  return `https://api.census.gov/data/timeseries/intltrade/${series.endpoint}/hs?${q.join("&")}`;
}

/** Normalize a Census intl-trade response (a header row + array-of-arrays) → USD per KNOWN partner
 *  country (Census code → alpha-2; regional aggregates like "-"/"00xx" dropped). */
export function normalizeCensus(json: unknown, series: CensusSeries, year: string): NormalizedRows {
  const rows = Array.isArray(json) ? (json as string[][]) : [];
  const empty: NormalizedRows = { rows: [], unmapped: [], excluded: [] };
  if (rows.length < 2) return empty;
  const header = rows[0]!;
  const iCode = header.indexOf("CTY_CODE");
  const iVal = header.indexOf(series.valueVar);
  if (iCode < 0 || iVal < 0) return empty;
  const body = rows.slice(1);
  const batch = crosswalkBatch(
    CENSUS_CROSSWALK,
    body.map((r) => r[iCode] ?? "").filter((c) => c !== ""),
  );
  const out = new Map<string, EIARow>();
  for (const r of body) {
    const iso2 = batch.mapped.get(r[iCode] ?? "");
    if (!iso2) continue;
    const value = Number(r[iVal]);
    if (!Number.isFinite(value) || value <= 0) continue;
    out.set(iso2, { iso2, value, date: year, unit: "USD" });
  }
  return { rows: Array.from(out.values()), unmapped: batch.unmapped, excluded: [...batch.excluded.keys()] };
}

/** Fetch one Census US-bilateral series for a year. Browser → proxy (key server-side); headless → direct. */
export async function fetchCensus(
  seriesId: string,
  opts: { year?: string; get?: KeyedGet } = {},
): Promise<NormalizedRows> {
  const series = CENSUS_SERIES.find((s) => s.id === seriesId);
  if (!series) throw new Error(`unknown Census series: ${seriesId}`);
  const year = opts.year ?? "2023";
  if (typeof window !== "undefined") {
    const res = await fetch(
      `/platform/v1/geo/ingest?source=census&series=${encodeURIComponent(seriesId)}&years=${encodeURIComponent(year)}`,
    );
    if (!res.ok) throw new Error(`Census proxy ${res.status}`);
    return normalizeCensus(await res.json(), series, year);
  }
  if (!opts.get)
    throw new Error("Census fetch requires an api key server-side (SVC__CENSUS__MAIN__API_KEY)");
  const res = await opts.get((key) => censusUpstreamUrl(series, year, key));
  if (!res.ok) throw new Error(`Census API ${res.status}`);
  return normalizeCensus(await res.json(), series, year);
}

/** Build a real `.dataset` payload from fetched trade rows (Comtrade or Census — both USD, per-country). */
export function buildTradeDataset(
  source: "comtrade" | "census",
  name: string,
  sourceUrl: string,
  rows: EIARow[],
  opts: BuildOptions = {},
): DatasetData {
  const crosswalk = source === "comtrade" ? COMTRADE_CROSSWALK : CENSUS_CROSSWALK;
  const years = rows.map((r) => r.date).sort();
  return {
    units: "USD",
    entityKind: "country",
    temporalResolution: "annual",
    temporalCoverage: years.length ? { start: years[0]!, end: years.at(-1)! } : undefined,
    provenance: {
      source: source === "comtrade" ? "UN Comtrade" : "U.S. Census Bureau — International Trade",
      sourceUrl,
      // ONE OWNER for the licence string, and for Comtrade it now says out loud that nobody has read
      // the terms — `GEO_PARITY.md` §3.3 obligation 4: an unread licence is blocked, not pending, and
      // a plausible-looking string is worse than an honest gap because it reads as clearance.
      license: geoSourceLicenceLine(source === "comtrade" ? "un-comtrade" : "us-census"),
      retrievedAt: opts.retrievedAt,
      transformations: [
        `${name}.`,
        source === "comtrade"
          ? "Total merchandise trade vs the World (cmdCode TOTAL, fully aggregated), UN M49 → alpha-2."
          : "US-bilateral annual value (December year-to-date), Census Schedule-C code → alpha-2.",
        `Country ids via ${crosswalk.id}, asserted by ${crosswalk.assertedBy}.`,
        ...unmappedNote(crosswalk, opts.unmapped ?? []),
      ],
    },
    observations: rows.map((r) => ({
      entity: r.iso2,
      date: r.date,
      value: r.value,
      quality: "observed" as const,
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// USGS — Mineral Commodity Summaries (per-country world mine production by commodity). Real per-country
// production for critical minerals — exactly what an export-control / input-output scenario turns on
// (rare earths, lithium, cobalt, …). KEYLESS + public-domain: the 2025 data release is ONE small stable
// CSV (~131KB) on ScienceBase, so this is a live proxy source (fetch → parse), NOT a bulk staging job.
// Country dimension is a plain name, mapped via USGS_NAME_TO_A2.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The stable ScienceBase download for "Mineral Commodity Summaries 2025 — World Production, Capacity,
 *  and Reserves" (item 6798fd34…). Public domain (U.S. Government work); no key. */
export const USGS_MCS_CSV_URL =
  "https://www.sciencebase.gov/catalog/file/get/6798fd34d34ea8c18376e8ee?f=__disk__92%2Ff6%2F90%2F92f690853b1b1dc6a8000c1da24a7bbfd9f670d0";

export interface MineralCommodity {
  id: string;
  name: string;
  /** The COMMODITY string to match (lowercased, trimmed) against the CSV. */
  match: string;
}

/** Curated critical minerals — the strategically constrained commodities scenarios model. */
export const MINERAL_COMMODITIES: MineralCommodity[] = [
  { id: "rare-earths", name: "Rare earths — mine production", match: "rare earths" },
  { id: "lithium", name: "Lithium — mine production", match: "lithium" },
  { id: "cobalt", name: "Cobalt — mine production", match: "cobalt" },
  { id: "copper", name: "Copper — mine production", match: "copper" },
  { id: "nickel", name: "Nickel — mine production", match: "nickel" },
  { id: "graphite", name: "Graphite — mine production", match: "graphite" },
  { id: "manganese", name: "Manganese — mine production", match: "manganese" },
  {
    id: "platinum-group",
    name: "Platinum-group metals — mine production",
    match: "platinum-group metals",
  },
  { id: "bauxite", name: "Bauxite (aluminum ore) — mine production", match: "bauxite" },
  { id: "niobium", name: "Niobium — mine production", match: "niobium" },
  { id: "gallium", name: "Gallium — production", match: "gallium" },
  { id: "antimony", name: "Antimony — mine production", match: "antimony" },
];

/** Minimal RFC-4180 CSV parser (handles quoted fields with embedded commas/quotes/newlines — the MCS
 *  notes columns need it). Returns rows of string cells; the caller maps by header. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      /* skip */
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Normalize a USGS name (strip non-breaking spaces + parenthetical qualifiers) and resolve it.
 *
 * Returns the crosswalk's own three-answer {@link CrosswalkResolution}, not an `iso2 | null`. The
 * first version of this returned null for both "no such row" and "declared aggregate" and the parity
 * migration's own test caught it immediately: `"World total (rounded)"` is EXCLUDED on the first
 * lookup, and collapsing that to null sent it back down the `unmapped` path this whole change exists
 * to keep it out of.
 *
 * The qualifier strip is a SECOND attempt and only runs when the first is `unmapped` — an excluded
 * name is already answered, and re-resolving `"world total (rounded)"` as `"world total"` would be
 * answering a question that was not asked. Because this is a NAME space rather than a code space, an
 * unmapped answer here is far more likely to be a spelling the table has not met than a country
 * nobody meant to include, so the key reported back is the stripped one — the form a new table row
 * would be written in.
 */
function usgsCountryToA2(raw: string): CrosswalkResolution {
  const cleaned = raw.replace(/ /g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const direct = resolveCrosswalk(USGS_CROSSWALK, cleaned);
  if (direct.state !== "unmapped") return direct;
  const base = cleaned.replace(/\s*\(.*\)\s*$/, "").trim();
  return resolveCrosswalk(USGS_CROSSWALK, base);
}

/** Normalize the MCS CSV → latest mine production per KNOWN country for one commodity (est. 2024 preferred,
 *  else 2023; name → alpha-2; aggregates/combined rows dropped). Keeps the largest per country if the CSV
 *  splits a country into qualified variants (e.g. "Brazil (beneficiated)"). */
export function normalizeUSGS(csvText: string, commodityId: string): NormalizedRows {
  const empty: NormalizedRows = { rows: [], unmapped: [], excluded: [] };
  const commodity = MINERAL_COMMODITIES.find((m) => m.id === commodityId);
  if (!commodity) return empty;
  const rows = parseCsv(csvText);
  if (rows.length < 2) return empty;
  const header = rows[0]!.map((h) => h.replace(/\s+/g, " ").trim().toUpperCase());
  const iCommodity = header.indexOf("COMMODITY");
  const iCountry = header.indexOf("COUNTRY");
  const iType = header.indexOf("TYPE");
  const iUnit = header.indexOf("UNIT_MEAS");
  const iEst =
    header.indexOf("PROD_EST_ 2024") >= 0
      ? header.indexOf("PROD_EST_ 2024")
      : header.indexOf("PROD_EST_2024");
  const i2023 = header.indexOf("PROD_2023");
  if (iCommodity < 0 || iCountry < 0) return empty;
  // Rows for this commodity. Many commodities report multiple TYPEs (mine vs refinery/smelter); when a
  // "Mine production…" type exists, restrict to it so we measure mining, not refining (e.g. copper China
  // is 1.8 Mt mined, not 12 Mt refined). Commodities with no mine type (gallium = "Primary production")
  // fall back to all rows. Largest-per-country then dedupes qualified variants without double-counting.
  const matching = rows
    .slice(1)
    .filter(
      (r) => (r[iCommodity] ?? "").replace(/\s+/g, " ").trim().toLowerCase() === commodity.match,
    );
  const hasMine =
    iType >= 0 &&
    matching.some((r) => (r[iType] ?? "").trim().toLowerCase().startsWith("mine production"));
  const out = new Map<string, EIARow>();
  const unmapped: string[] = [];
  const excluded: string[] = [];
  const seen = new Set<string>();
  const record = (into: string[], key: string) => {
    if (key === "" || seen.has(key)) return;
    seen.add(key);
    into.push(key);
  };
  for (const r of matching) {
    if (hasMine && !(r[iType] ?? "").trim().toLowerCase().startsWith("mine production")) continue;
    const resolved = usgsCountryToA2(r[iCountry] ?? "");
    if (resolved.state !== "mapped") {
      record(resolved.state === "excluded" ? excluded : unmapped, resolved.externalId);
      continue;
    }
    const iso2 = resolved.entityId;
    const estRaw = (iEst >= 0 ? r[iEst] : "")?.replace(/[,>\s]/g, "") ?? "";
    const y2023Raw = (i2023 >= 0 ? r[i2023] : "")?.replace(/[,>\s]/g, "") ?? "";
    const useEst = estRaw !== "" && Number.isFinite(Number(estRaw));
    const value = Number(useEst ? estRaw : y2023Raw);
    if (!Number.isFinite(value) || value <= 0) continue;
    const date = useEst ? "2024" : "2023";
    const unit = (r[iUnit] ?? "").trim() || "metric tons";
    const prev = out.get(iso2);
    if (!prev || value > prev.value) out.set(iso2, { iso2, value, date, unit });
  }
  return { rows: Array.from(out.values()), unmapped, excluded };
}

/** Fetch one mineral commodity's per-country production. Browser → proxy (avoids CORS); headless → direct
 *  (the CSV is public + keyless). Returns the same per-country row shape as the other sources. */
export async function fetchUSGS(commodityId: string): Promise<NormalizedRows> {
  if (!MINERAL_COMMODITIES.some((m) => m.id === commodityId))
    throw new Error(`unknown mineral commodity: ${commodityId}`);
  const url =
    typeof window !== "undefined"
      ? `/platform/v1/geo/ingest?source=usgs&commodity=${encodeURIComponent(commodityId)}`
      : USGS_MCS_CSV_URL;
  const res = await fetch(url, { headers: { "user-agent": "commandagi-geo/1.0" } });
  if (!res.ok) throw new Error(`USGS ${res.status}`);
  return normalizeUSGS(await res.text(), commodityId);
}

/** Build a real `.dataset` payload from fetched USGS mineral rows. */
export function buildMineralDataset(
  commodity: MineralCommodity,
  rows: EIARow[],
  opts: BuildOptions = {},
): DatasetData {
  const years = rows.map((r) => r.date).sort();
  return {
    units: rows[0]?.unit ?? "metric tons",
    entityKind: "country",
    temporalResolution: "annual",
    temporalCoverage: years.length ? { start: years[0]!, end: years.at(-1)! } : undefined,
    provenance: {
      source: "U.S. Geological Survey — Mineral Commodity Summaries 2025",
      sourceUrl: "https://www.sciencebase.gov/catalog/item/6798fd34d34ea8c18376e8ee",
      license: geoSourceLicenceLine("usgs-mcs"),
      retrievedAt: opts.retrievedAt,
      transformations: [
        `${commodity.name}.`,
        "Latest mine production per country (2024 estimate where available, else 2023).",
        `USGS country name → alpha-2 via ${USGS_CROSSWALK.id}, asserted by ${USGS_CROSSWALK.assertedBy}.`,
        ...unmappedNote(USGS_CROSSWALK, opts.unmapped ?? []),
      ],
    },
    observations: rows.map((r) => ({
      entity: r.iso2,
      date: r.date,
      value: r.value,
      quality: r.date === "2024" ? ("estimated" as const) : ("observed" as const),
    })),
  };
}

/** Build a real `.dataset` payload from fetched World Bank rows. */
export function buildDataset(ind: WBIndicator, rows: WBRow[], opts: BuildOptions = {}): DatasetData {
  const years = rows.map((r) => r.date).sort();
  return {
    units: ind.units,
    entityKind: "country",
    temporalResolution: "annual",
    temporalCoverage: years.length ? { start: years[0]!, end: years.at(-1)! } : undefined,
    provenance: {
      source: "World Bank Open Data",
      sourceUrl: `https://data.worldbank.org/indicator/${ind.id}`,
      license: geoSourceLicenceLine("world-bank"),
      retrievedAt: opts.retrievedAt,
      transformations: [
        "Latest non-null value per country over the requested window.",
        // NO CROSSWALK, and that is a fact rather than an omission: the World Bank's `country.id` IS
        // ISO 3166-1 alpha-2, so there is no external id space to bind. What `KNOWN.has` drops here
        // are the endpoint's REGION and INCOME-GROUP aggregates, which are not countries at all — an
        // upstream category, not a gap in a table of ours.
        "World Bank country.id is already ISO alpha-2; regional and income-group aggregates dropped.",
      ],
    },
    observations: rows.map((r) => ({
      entity: r.iso2,
      date: r.date,
      value: r.value,
      quality: "observed" as const,
    })),
  };
}
