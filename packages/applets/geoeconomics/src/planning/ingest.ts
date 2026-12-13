// THE PLANNING MODELS' THREE SOURCES: fetched, normalized and built into `.dataset`s with their provenance.
//
//   • IMF PortWatch: each built-in chokepoint's mean daily transits and deadweight capacity over the last year, one
//     ArcGIS statistics query for all of them (28 rows; `docs/providers/imf-portwatch.md`).
//   • U.S. Census Bureau, 2020 Census Centers of Population by census tract: every tract's population at its centre
//     of population (one public file, about 85 000 rows).
//   • World Resources Institute, Global Power Plant Database v1.3.0: every plant's capacity, place, fuel and
//     generation (one public CSV, about 35 000 rows).
//
// A page asks the platform's planning door (`/platform/v1/geo/planning/<source>`: its Content-Security-Policy allows its
// own origin only); headless code (the api Worker, a test, the local host) asks the source; a host with a door of its
// own (the Matrix app, through its site) gives `get`. The normalizers are pure.

import { geoSourceLicenceLine } from "../sources";
import type { DatasetData } from "../schemas";
import { PORTWATCH_CHOKEPOINT } from "./lanes";

export const PORTWATCH_CHOKEPOINTS_QUERY = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query";
export const CENPOP_TRACTS_URL = "https://www2.census.gov/geo/docs/reference/cenpop2020/tract/CenPop2020_Mean_TR.txt";
export const GPPD_CSV_URL = "https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv";

const inBrowser = () => typeof window !== "undefined";

/** Where a planning source is read from, when the caller has a door of its own: the source's name and its query. */
export type PlanningGet = (source: "portwatch" | "cenpop" | "gppd", query: Record<string, string>) => Promise<Response>;

async function read(source: "portwatch" | "cenpop" | "gppd", query: Record<string, string>, upstream: string, get?: PlanningGet): Promise<Response> {
  if (get) return get(source, query);
  const q = new URLSearchParams(query).toString();
  return fetch(inBrowser() ? `/platform/v1/geo/planning/${source}${q ? `?${q}` : ""}` : upstream, { headers: { "user-agent": "commandagi-geo/1.0" } });
}

/** The PortWatch statistics query for the year to `day` (YYYY-MM-DD): the mean of each chokepoint's daily counts. */
export function portwatchQueryUrl(day: string): string {
  const from = new Date(`${day}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 365);
  const stat = (type: string, field: string, out = field) => ({ statisticType: type, onStatisticField: field, outStatisticFieldName: out });
  const q = new URLSearchParams({
    where: `date >= DATE '${from.toISOString().slice(0, 10)}'`,
    groupByFieldsForStatistics: "portid,portname",
    outStatistics: JSON.stringify([stat("avg", "n_total"), stat("avg", "n_tanker"), stat("avg", "n_container"), stat("avg", "capacity"), stat("count", "n_total", "days"), stat("min", "date", "first"), stat("max", "date", "last")]),
    f: "json",
  });
  return `${PORTWATCH_CHOKEPOINTS_QUERY}?${q.toString()}`;
}

export interface PortwatchRow {
  portid: string;
  portname: string;
  n_total: number;
  n_tanker: number;
  n_container: number;
  capacity: number;
  days: number;
  first: string;
  last: string;
}

/** The rows of a PortWatch statistics answer. An ArcGIS error comes as HTTP 200 with an `error` object: it throws. */
export function normalizePortwatch(json: unknown): PortwatchRow[] {
  const j = json as { error?: { message?: string }; features?: { attributes: Record<string, unknown> }[] };
  if (j.error) throw new Error(`IMF PortWatch: ${j.error.message ?? "error"}`);
  const day = (v: unknown) => (typeof v === "number" ? new Date(v).toISOString().slice(0, 10) : String(v ?? ""));
  return (j.features ?? []).map(({ attributes: a }) => ({
    portid: String(a.portid),
    portname: String(a.portname),
    n_total: Number(a.n_total),
    n_tanker: Number(a.n_tanker),
    n_container: Number(a.n_container),
    capacity: Number(a.capacity),
    days: Number(a.days),
    first: day(a.first),
    last: day(a.last),
  }));
}

export async function fetchPortwatch(day: string, get?: PlanningGet): Promise<PortwatchRow[]> {
  const res = await read("portwatch", { day }, portwatchQueryUrl(day), get);
  if (!res.ok) throw new Error(`IMF PortWatch ${res.status}`);
  return normalizePortwatch(await res.json());
}

/** The two datasets of a PortWatch answer: transits a day and capacity a day, by the built-in chokepoints' ids. */
export function buildPortwatchDatasets(rows: readonly PortwatchRow[], retrievedAt: string): { transits: DatasetData; capacity: DatasetData; unmapped: string[] } {
  const byPortwatch = new Map(Object.entries(PORTWATCH_CHOKEPOINT).map(([cp, pw]) => [pw, cp]));
  const mapped = rows.filter((r) => byPortwatch.has(r.portid));
  const unmapped = rows.filter((r) => !byPortwatch.has(r.portid)).map((r) => `${r.portid} ${r.portname}`);
  const first = mapped.map((r) => r.first).sort()[0] ?? "";
  const last = mapped.map((r) => r.last).sort().at(-1) ?? "";
  const provenance = (what: string) => ({
    source: "IMF PortWatch — daily chokepoint transits",
    sourceUrl: "https://portwatch.imf.org/",
    license: geoSourceLicenceLine("imf-portwatch"),
    retrievedAt,
    transformations: [
      `${what}: the mean of PortWatch's daily counts from ${first} to ${last} (one ArcGIS statistics query, Daily_Chokepoints_Data).`,
      "PortWatch chokepoint ids → the studio's chokepoint ids by planning/lanes.ts PORTWATCH_CHOKEPOINT.",
      ...(unmapped.length ? [`Not placed by the studio's world: ${unmapped.length} PortWatch chokepoints.`] : []),
    ],
  });
  const of = (pick: (r: PortwatchRow) => number) =>
    mapped.map((r) => ({ entity: byPortwatch.get(r.portid)!, date: last, value: pick(r), quality: "observed" as const }));
  const base = { entityKind: "chokepoint" as const, temporalResolution: "daily" as const, temporalCoverage: { start: first, end: last } };
  return {
    transits: { ...base, units: "vessels/day", provenance: provenance("Vessel transits a day, all types"), observations: of((r) => r.n_total) },
    capacity: { ...base, units: "dwt/day", provenance: provenance("Deadweight tonnage of the vessels transiting, a day"), observations: of((r) => r.capacity) },
    unmapped,
  };
}

// ── U.S. Census centres of population ─────────────────────────────────────────────────────────────────────────────

export async function fetchCenpop(get?: PlanningGet): Promise<string> {
  const res = await read("cenpop", {}, CENPOP_TRACTS_URL, get);
  if (!res.ok) throw new Error(`U.S. Census Bureau ${res.status}`);
  return res.text();
}

/** `STATEFP,COUNTYFP,TRACTCE,POPULATION,LATITUDE,LONGITUDE` → one place a tract (`tract:<11-digit GEOID>`). */
export function buildCenpopDataset(text: string, retrievedAt: string): DatasetData {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  const head = lines.shift()?.split(",").map((h) => h.trim().toUpperCase()) ?? [];
  const col = (n: string) => {
    const i = head.indexOf(n);
    if (i < 0) throw new Error(`the Census file has no ${n} column (it has ${head.join(", ")})`);
    return i;
  };
  const [iS, iC, iT, iP, iLat, iLng] = ["STATEFP", "COUNTYFP", "TRACTCE", "POPULATION", "LATITUDE", "LONGITUDE"].map(col) as [number, number, number, number, number, number];
  const places: NonNullable<DatasetData["places"]> = {};
  const observations: DatasetData["observations"] = [];
  for (const line of lines) {
    const r = line.split(",");
    const id = `tract:${r[iS]}${r[iC]}${r[iT]}`;
    const lat = Number(r[iLat]);
    const lng = Number(r[iLng]);
    const pop = Number(r[iP]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(pop)) continue;
    places[id] = { lat, lng };
    observations.push({ entity: id, date: "2020-04-01", value: pop });
  }
  return {
    units: "people",
    entityKind: "place",
    temporalResolution: "none",
    temporalCoverage: { start: "2020-04-01", end: "2020-04-01" },
    provenance: {
      source: "U.S. Census Bureau — 2020 Census Centers of Population by census tract",
      sourceUrl: "https://www.census.gov/geographies/reference-files/time-series/geo/centers-population.html",
      license: geoSourceLicenceLine("census-cenpop"),
      retrievedAt,
      transformations: ["Each tract's 2020 population at its centre of population; the tract's id is its 11-digit GEOID (state, county, tract)."],
    },
    observations,
    places,
  };
}

// ── WRI Global Power Plant Database ───────────────────────────────────────────────────────────────────────────────

export async function fetchGppd(get?: PlanningGet): Promise<string> {
  const res = await read("gppd", {}, GPPD_CSV_URL, get);
  if (!res.ok) throw new Error(`Global Power Plant Database ${res.status}`);
  return res.text();
}

/** One CSV line's fields (RFC 4180: quoted fields, doubled quotes). */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Every plant (or one country's, by ISO alpha-3), with its capacity, fuel and its newest generation figure. */
export function buildGppdDataset(text: string, retrievedAt: string, country?: string): DatasetData {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = csvFields(lines.shift() ?? "");
  const at = (n: string) => head.indexOf(n);
  const iCountry = at("country"), iName = at("name"), iId = at("gppd_idnr"), iMw = at("capacity_mw"), iLat = at("latitude"), iLng = at("longitude"), iFuel = at("primary_fuel");
  if ([iCountry, iName, iId, iMw, iLat, iLng, iFuel].some((i) => i < 0)) throw new Error("the Global Power Plant Database file lacks one of its columns");
  // The newest generation figure: reported (2019 back to 2013), else WRI's estimate (2017 back to 2013).
  const gen = [2019, 2018, 2017, 2016, 2015, 2014, 2013].map((y) => at(`generation_gwh_${y}`));
  const est = [2017, 2016, 2015, 2014, 2013].map((y) => at(`estimated_generation_gwh_${y}`));
  const places: NonNullable<DatasetData["places"]> = {};
  const observations: DatasetData["observations"] = [];
  for (const line of lines) {
    const r = csvFields(line);
    const c = r[iCountry]!;
    if (country && c !== country) continue;
    const mw = Number(r[iMw]);
    const lat = Number(r[iLat]);
    const lng = Number(r[iLng]);
    if (!(mw > 0) || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const g = [...gen, ...est].map((i) => (i >= 0 ? Number(r[i]) : NaN)).find((v) => Number.isFinite(v) && v > 0 && String(v) !== "");
    const id = `gppd:${r[iId]}`;
    places[id] = { lat, lng, name: r[iName]!, country: c, attributes: { fuel: r[iFuel]!, ...(g !== undefined ? { generationGwh: g } : {}) } };
    observations.push({ entity: id, value: mw });
  }
  return {
    units: "MW",
    entityKind: "place",
    temporalResolution: "none",
    provenance: {
      source: "World Resources Institute — Global Power Plant Database v1.3.0",
      sourceUrl: "https://datasets.wri.org/dataset/globalpowerplantdatabase",
      license: geoSourceLicenceLine("wri-gppd"),
      retrievedAt,
      transformations: [
        "Each plant's capacity (MW) at its place, with its primary fuel.",
        "generationGwh: the newest reported generation (2019 back to 2013), else WRI's estimate (2017 back to 2013).",
        ...(country ? [`Only the plants of ${country}.`] : []),
      ],
    },
    observations,
    places,
  };
}
