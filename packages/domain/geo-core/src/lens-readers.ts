/**
 * THE LENS READERS (docs/matrix/lenses.md § readers): each source's file, parsed by its grammar into a lens's
 * regions or points. Pure: the api worker reads the bytes and hands them here; a test hands a slice of the real file.
 *
 * A reader keeps what the file says and nothing more. A row whose value or place is missing is skipped and counted,
 * never filled; two rows for one subject and period (a revision) resolve to the newest read (`observed_at`, then
 * `vintage`), the reader's choice that docs/statistics.md § the ontology leaves to readers.
 */
import type { LensPoint, LensFlow } from "./lens.js";
import type { RegionLookup } from "./lens-regions.js";
import { usPostalOf } from "./lens-regions.js";
import { ISO_ALPHA2_TO_ALPHA3 } from "./iso-numeric.js";

// ─── CSV (RFC 4180) ──────────────────────────────────────────────────────────

/** One CSV record's fields. */
export type Row = string[];

/**
 * Every record of a CSV text in turn, fields unquoted (`""` is a quote inside a quoted field), none kept: a statistics
 * file's source and evidence columns are long, and a 15 MB file held as rows is several times its size, past what a
 * Worker holds.
 */
function* csvIter(text: string): Generator<Row> {
  let row: string[] = [], field = "", quoted = false, i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") yield row;
      row = [];
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    yield row;
  }
}


/** Each data record of a CSV text with its header's column of a name (-1 when absent), none kept. */
function eachRow(text: string, fn: (row: Row, col: (name: string) => number) => void): void {
  let head: Row | null = null;
  const at = new Map<string, number>();
  const col = (name: string) => at.get(name) ?? (head ? (at.set(name, head.indexOf(name)), at.get(name)!) : -1);
  for (const r of csvIter(text)) {
    if (head) fn(r, col);
    else head = r;
  }
}

/** Each data record of a CSV text as an object keyed by its header row, one at a time. */
function* csvObjectIter(text: string): Generator<Record<string, string>> {
  let head: Row | null = null;
  for (const r of csvIter(text)) {
    if (!head) head = r;
    else yield Object.fromEntries(head.map((h, k) => [h, r[k] ?? ""]));
  }
}


export interface ReadCount {
  readonly rows: number;
  readonly kept: number;
  readonly skipped: number;
}

// ─── A statistics series ─────────────────────────────────────────────────────

/**
 * A statistics values file (docs/statistics.md § the values file) as region → year → value. Only `series` rows of a
 * region subject (`iso3:`, `iso3166-2:`) with a yearly period from `fromYear` to `toYear` count (a projection of a year
 * still to come, the UN's to 2100, is no observation); for each subject and period the newest read wins.
 */
export function seriesRegions(text: string, series: string, fromYear = 1960, toYear = Infinity): { regions: Record<string, Record<string, number>>; count: ReadCount } {
  const best = new Map<string, { v: number; order: string }>();
  let rows = 0, skipped = 0, checked = false;
  eachRow(text, (r, col) => {
    const [cs, csub, cp, cv, cobs, cvin] = [col("series"), col("subject"), col("period"), col("value"), col("observed_at"), col("vintage")];
    if (!checked && (cs < 0 || csub < 0 || cp < 0 || cv < 0)) throw new Error("not a statistics values file: it lacks series, subject, period or value");
    checked = true;
    if (r[cs] !== series) return;
    rows++;
    const subject = r[csub] ?? "", period = r[cp] ?? "", value = r[cv] ?? "";
    const year = /^\d{4}$/.test(period) ? Number(period) : NaN;
    if (!(subject.startsWith("iso3:") || subject.startsWith("iso3166-2:")) || !(year >= fromYear && year <= toYear) || value === "" || !Number.isFinite(Number(value))) {
      skipped++;
      return;
    }
    const key = `${subject}\u0000${period}`;
    const order = `${r[cobs] ?? ""}\u0000${r[cvin] ?? ""}`;
    const was = best.get(key);
    if (!was || order >= was.order) best.set(key, { v: Number(value), order });
  });
  const regions: Record<string, Record<string, number>> = {};
  for (const [key, { v }] of best) {
    const [subject = "", period = ""] = key.split("\u0000");
    (regions[subject] ??= {})[period] = v;
  }
  return { regions, count: { rows, kept: best.size, skipped } };
}

/**
 * A daily statistics series (an exchange rate) as its values by day, newest read winning. The `period` of a daily
 * FRED row is its day (`2026-11-20`).
 */
export function seriesDays(text: string, series: string): Map<string, number> {
  const best = new Map<string, { v: number; o: string }>();
  eachRow(text, (r, col) => {
    const day = r[col("period")] ?? "", value = r[col("value")] ?? "";
    if (r[col("series")] !== series || value === "" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const v = Number(value);
    if (!Number.isFinite(v)) return;
    const o = r[col("observed_at")] ?? "";
    const was = best.get(day);
    if (!was || o >= was.o) best.set(day, { v, o });
  });
  return new Map([...best].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, { v }]) => [d, v]));
}

// ─── Points of a register ────────────────────────────────────────────────────

const num = (s: string | undefined) => (s === undefined || s.trim() === "" ? NaN : Number(s));
const onEarth = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

/** WRI's Global Power Plant Database fuels, folded into three kinds (the categorical slots a map can tell apart). */
export const GPPD_FUEL_KIND: Readonly<Record<string, number>> = Object.freeze({
  Coal: 0, Gas: 0, Oil: 0, Petcoke: 0, Cogeneration: 0, "Wave and Tidal": 1, Hydro: 1, Solar: 1, Wind: 1, Geothermal: 1, Biomass: 1, Waste: 1, Nuclear: 2, Storage: 2, Other: 2,
});

/** WRI's Global Power Plant Database (v1.3.0): a point per plant, its capacity in MW, by fuel kind. */
export function gppdPoints(text: string, lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const points: LensPoint[] = [];
  let skipped = 0, n = 0;
  for (const r of csvObjectIter(text)) {
    n++;
    const lat = num(r.latitude), lon = num(r.longitude), mw = num(r.capacity_mw);
    if (!onEarth(lat, lon) || !(mw > 0)) {
      skipped++;
      continue;
    }
    // WRI states each plant's country: its word stands, the polygon only where it gives none (a plant on a border
    // river reads as either side at 1:50m).
    const region = /^[A-Z]{3}$/.test(r.country ?? "") ? `iso3:${r.country}` : lookup?.regionAt(lat, lon)?.id;
    points.push({
      id: r.gppd_idnr ?? "",
      lat,
      lon,
      v: mw,
      name: `${r.name} (${r.primary_fuel})`,
      c: GPPD_FUEL_KIND[r.primary_fuel ?? ""] ?? 2,
      ...(region ? { region } : {}),
      ...(r.url ? { url: r.url } : {}),
    });
  }
  return { points, count: { rows: n, kept: points.length, skipped } };
}

/** OurAirports' register: the large (0) and medium (1) airports, each counting once. */
export function ourAirportsPoints(text: string, lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const points: LensPoint[] = [];
  let skipped = 0, n = 0;
  for (const r of csvObjectIter(text)) {
    n++;
    const kind = r.type === "large_airport" ? 0 : r.type === "medium_airport" ? 1 : -1;
    if (kind < 0) continue;
    const lat = num(r.latitude_deg), lon = num(r.longitude_deg);
    if (!onEarth(lat, lon)) {
      skipped++;
      continue;
    }
    const a3 = ISO_ALPHA2_TO_ALPHA3[r.iso_country ?? ""];
    const region = a3 ? `iso3:${a3}` : lookup?.regionAt(lat, lon)?.id;
    const code = r.iata_code || r.icao_code || r.ident;
    points.push({ id: `ourairports:${r.id}`, lat, lon, v: 1, name: `${r.name} (${code})`, c: kind, ...(region ? { region } : {}), url: `https://ourairports.com/airports/${encodeURIComponent(r.ident ?? "")}/` });
  }
  return { points, count: { rows: n, kept: points.length, skipped } };
}

/** An ArcGIS query answer's rows (`features[].attributes`). */
function arcgisRows(json: unknown): Record<string, unknown>[] {
  const feats = (json as { features?: { attributes?: Record<string, unknown> }[] })?.features;
  if (!Array.isArray(feats)) throw new Error("not an ArcGIS query answer: it has no features");
  return feats.map((f) => f.attributes ?? {});
}

/**
 * IMF PortWatch's ports database: a point per port, valued by the vessel calls PortWatch counted there in a year
 * (`vessel_count_total`), its kind by the vessel type with most calls (container, dry bulk, tanker; else other).
 */
export function portwatchPorts(pages: readonly unknown[], lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const points: LensPoint[] = [];
  let rows = 0, skipped = 0;
  for (const page of pages)
    for (const a of arcgisRows(page)) {
      rows++;
      const lat = Number(a.lat), lon = Number(a.lon), v = Number(a.vessel_count_total);
      if (!onEarth(lat, lon) || !(v > 0)) {
        skipped++;
        continue;
      }
      const kinds = [Number(a.vessel_count_container) || 0, Number(a.vessel_count_dry_bulk) || 0, Number(a.vessel_count_tanker) || 0];
      const top = Math.max(...kinds);
      const c = top > 0 ? kinds.indexOf(top) : 3;
      const region = typeof a.ISO3 === "string" && /^[A-Z]{3}$/.test(a.ISO3) ? `iso3:${a.ISO3}` : lookup?.regionAt(lat, lon)?.id;
      points.push({ id: `portwatch:${a.portid}`, lat, lon, v, name: String(a.fullname ?? a.portname), c, ...(region ? { region } : {}), url: `https://portwatch.imf.org/pages/${a.pageid}` });
    }
  return { points, count: { rows, kept: points.length, skipped } };
}

/** IMF PortWatch's chokepoints database: a point per chokepoint, valued by its yearly vessel transits. */
export function portwatchChokepoints(page: unknown): { points: LensPoint[]; count: ReadCount } {
  const points: LensPoint[] = [];
  let skipped = 0;
  const rows = arcgisRows(page);
  for (const a of rows) {
    const lat = Number(a.lat), lon = Number(a.lon), v = Number(a.vessel_count_total);
    if (!onEarth(lat, lon) || !(v > 0)) {
      skipped++;
      continue;
    }
    points.push({ id: `portwatch:${a.portid}`, lat, lon, v, name: String(a.portname), url: `https://portwatch.imf.org/pages/${a.pageid}` });
  }
  return { points, count: { rows: rows.length, kept: points.length, skipped } };
}

// ─── Live feeds ──────────────────────────────────────────────────────────────

/** The USGS earthquake summary feed (GeoJSON): a point per event, its magnitude, on the UTC day it happened. */
export function usgsQuakePoints(json: unknown, lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const feats = (json as { features?: { id: string; properties: Record<string, unknown>; geometry: { coordinates: number[] } }[] })?.features;
  if (!Array.isArray(feats)) throw new Error("not a USGS GeoJSON feed: it has no features");
  const points: LensPoint[] = [];
  let skipped = 0;
  for (const f of feats) {
    const [lon = NaN, lat = NaN] = f.geometry?.coordinates ?? [];
    const mag = Number(f.properties?.mag), time = Number(f.properties?.time);
    if (!onEarth(lat, lon) || !Number.isFinite(mag) || !Number.isFinite(time) || f.properties?.type !== "earthquake") {
      skipped++;
      continue;
    }
    const region = lookup?.regionAt(lat, lon)?.id;
    points.push({ id: `usgs:${f.id}`, lat, lon, v: mag, name: String(f.properties.title ?? f.properties.place ?? f.id), t: new Date(time).toISOString().slice(0, 10), ...(region ? { region } : {}), ...(typeof f.properties.url === "string" ? { url: f.properties.url } : {}) });
  }
  return { points, count: { rows: feats.length, kept: points.length, skipped } };
}

/** NASA EONET's categories as a lens's kinds, in order. */
export const EONET_KINDS = ["wildfires", "severeStorms", "volcanoes", "floods", "seaLakeIce", "other"] as const;

/** NASA EONET's open events: a point per event at its newest position, on that day, by category. */
export function eonetPoints(json: unknown, lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const events = (json as { events?: { id: string; title: string; link?: string; categories?: { id: string }[]; geometry?: { date: string; type: string; coordinates: unknown }[] }[] })?.events;
  if (!Array.isArray(events)) throw new Error("not an EONET events answer: it has no events");
  const points: LensPoint[] = [];
  let skipped = 0;
  for (const e of events) {
    const g = [...(e.geometry ?? [])].filter((x) => x.type === "Point").sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1);
    const [lon = NaN, lat = NaN] = (g?.coordinates as number[]) ?? [];
    if (!g || !onEarth(lat, lon)) {
      skipped++;
      continue;
    }
    const cat = e.categories?.[0]?.id ?? "other";
    const k = EONET_KINDS.indexOf(cat as (typeof EONET_KINDS)[number]);
    const region = lookup?.regionAt(lat, lon)?.id;
    points.push({ id: `eonet:${e.id}`, lat, lon, v: 1, name: e.title, c: k < 0 ? EONET_KINDS.length - 1 : k, t: g.date.slice(0, 10), ...(region ? { region } : {}), ...(e.link ? { url: e.link } : {}) });
  }
  return { points, count: { rows: events.length, kept: points.length, skipped } };
}

/**
 * OpenFEMA's disaster declarations summaries: one row per declared county or tribe, so a disaster (its
 * `disasterNumber`) is counted once per state and year it was declared in. Region `iso3166-2:US-<state>`.
 */
export function femaStateYears(pages: readonly unknown[], fromYear = 2000): { regions: Record<string, Record<string, number>>; count: ReadCount } {
  const seen = new Set<string>();
  const regions: Record<string, Record<string, number>> = {};
  let rows = 0, skipped = 0;
  for (const page of pages) {
    const list = (page as { DisasterDeclarationsSummaries?: Record<string, unknown>[] })?.DisasterDeclarationsSummaries;
    if (!Array.isArray(list)) throw new Error("not an OpenFEMA DisasterDeclarationsSummaries page");
    for (const d of list) {
      rows++;
      const state = String(d.state ?? ""), year = String(d.declarationDate ?? "").slice(0, 4), n = d.disasterNumber;
      const region = `iso3166-2:US-${state}`;
      if (!/^[A-Z]{2}$/.test(state) || !usPostalOf(region) || !(Number(year) >= fromYear) || n === undefined) {
        skipped++;
        continue;
      }
      const key = `${n}:${state}:${year}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const by = (regions[region] ??= {});
      by[year] = (by[year] ?? 0) + 1;
    }
  }
  return { regions, count: { rows, kept: seen.size, skipped } };
}

// ─── CommandAGI's own records ────────────────────────────────────────────────

/** The world events' domains, the kinds of the events lens, in order (docs/world-events.md § the taxonomy). */
export const WORLD_EVENT_DOMAINS = ["security", "politics", "economic", "disaster", "health", "legal", "infrastructure", "other"] as const;

/**
 * World events' public day files (`records/world-events/<domain>/<yyyy>/<day>.json`): a point per event at its most
 * specific place with a point (the last place that has `at`), valued by its salience, on its day. An event without a
 * placed place is skipped and counted. A private file is never read here: the caller passes public files only.
 */
export function worldEventPoints(files: readonly unknown[], lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const points: LensPoint[] = [];
  let rows = 0, skipped = 0;
  for (const file of files) {
    const f = file as { visibility?: string; records?: { key: string; title: string; visibility?: string; data?: { domain?: string; country?: string; region?: string; occurredAt?: string; salience?: number; places?: { at?: [number, number] }[] }; sources?: { url?: string }[] }[] };
    if (f.visibility !== "public" || !Array.isArray(f.records)) continue;
    for (const r of f.records) {
      rows++;
      if (r.visibility && r.visibility !== "public") {
        skipped++;
        continue;
      }
      const at = [...(r.data?.places ?? [])].reverse().find((p) => Array.isArray(p.at))?.at;
      const day = r.data?.occurredAt?.slice(0, 10);
      if (!at || !onEarth(at[0], at[1]) || !day) {
        skipped++;
        continue;
      }
      const k = WORLD_EVENT_DOMAINS.indexOf((r.data?.domain ?? "") as (typeof WORLD_EVENT_DOMAINS)[number]);
      // The event names its country (`data.country`, or a national event's `region`): a label point on a coast the
      // 1:50m polygon misses (Dubai's) keeps it.
      const named = r.data?.country ?? (r.data?.region?.startsWith("iso3:") ? r.data.region : undefined);
      const region = named ?? lookup?.regionAt(at[0], at[1])?.id;
      const url = r.sources?.find((s) => s.url)?.url;
      points.push({ id: r.key, lat: at[0], lon: at[1], v: Number(r.data?.salience ?? 0), name: r.title, c: k < 0 ? WORLD_EVENT_DOMAINS.length - 1 : k, t: day, ...(region ? { region } : {}), ...(url ? { url } : {}) });
    }
  }
  return { points, count: { rows, kept: points.length, skipped } };
}

/**
 * OFAC's country programmes and the country each sanctions: a listing under one of them counts for that country.
 * A thematic programme (SDGT, CYBER2, GLOMAG, ILLICIT-DRUGS-EO14059, CAATSA, which reaches three countries …) names no country and is not counted here; the
 * lens says so. Read from OFAC's programme pages (https://ofac.treasury.gov/sanctions-programs-and-country-information,
 * 2026-11-26).
 */
export const OFAC_COUNTRY_PROGRAMMES: Readonly<Record<string, string>> = Object.freeze({
  CUBA: "iso3:CUB", IRAN: "iso3:IRN", "IRAN-EO13846": "iso3:IRN", "IRAN-EO13871": "iso3:IRN", "IRAN-EO13876": "iso3:IRN", "IRAN-EO13902": "iso3:IRN", "IRAN-HR": "iso3:IRN", "IRAN-TRA": "iso3:IRN", IFSR: "iso3:IRN", IRGC: "iso3:IRN",
  SYRIA: "iso3:SYR", "SYRIA-EO13894": "iso3:SYR", "SYRIA-CAESAR": "iso3:SYR", DPRK: "iso3:PRK", DPRK2: "iso3:PRK", DPRK3: "iso3:PRK", DPRK4: "iso3:PRK", "DPRK-NKSPEA": "iso3:PRK",
  "RUSSIA-EO14024": "iso3:RUS", "UKRAINE-EO13660": "iso3:UKR", "UKRAINE-EO13661": "iso3:RUS", "UKRAINE-EO13662": "iso3:RUS", "UKRAINE-EO13685": "iso3:UKR",   BELARUS: "iso3:BLR", "BELARUS-EO14038": "iso3:BLR", VENEZUELA: "iso3:VEN", "VENEZUELA-EO13850": "iso3:VEN", "VENEZUELA-EO13884": "iso3:VEN", BURMA: "iso3:MMR", "BURMA-EO14014": "iso3:MMR",
  IRAQ2: "iso3:IRQ", IRAQ3: "iso3:IRQ", LIBYA2: "iso3:LBY", LIBYA3: "iso3:LBY", SOMALIA: "iso3:SOM", SUDAN: "iso3:SDN", "SUDAN-EO14098": "iso3:SDN", "SOUTH-SUDAN": "iso3:SSD", DARFUR: "iso3:SDN", "CUBA-EO14404": "iso3:CUB", RUSSIA: "iso3:RUS", "RUSSIA-EO14065": "iso3:RUS",
  "IRAN-CON-ARMS-EO": "iso3:IRN", IFCA: "iso3:IRN", "HRIT-IR": "iso3:IRN", "PAARSSR-EO13894": "iso3:SYR", "HRIT-SY": "iso3:SYR", "MALI-EO13882": "iso3:MLI",
  CAR: "iso3:CAF", DRCONGO: "iso3:COD", YEMEN: "iso3:YEM", ZIMBABWE: "iso3:ZWE", LEBANON: "iso3:LBN", MALI: "iso3:MLI", NICARAGUA: "iso3:NIC", "NICARAGUA-NHRAA": "iso3:NIC",
  BALKANS: "iso3:SRB", "BALKANS-EO14033": "iso3:SRB", HONGKONG: "iso3:HKG", "HK-EO13936": "iso3:HKG", ETHIOPIA: "iso3:ETH", "ETHIOPIA-EO14046": "iso3:ETH", AFGHANISTAN: "iso3:AFG", HAITI: "iso3:HTI",
});

/** OFAC SDN listings in force (no delisting) under each country programme, by country. */
export function ofacCountryCounts(text: string, day: string): { regions: Record<string, Record<string, number>>; count: ReadCount; unplaced: number } {
  const regions: Record<string, Record<string, number>> = {};
  let unplaced = 0, kept = 0, n = 0;
  for (const r of csvObjectIter(text)) {
    n++;
    if (r.delisted) continue;
    // The list writes an entry's programmes joined by spaces; one programme's name holds a space.
    const names = (r.programmes ?? "").replace(/SOUTH SUDAN/g, "SOUTH-SUDAN").split(/\s+/);
    const countries = new Set(names.map((p) => OFAC_COUNTRY_PROGRAMMES[p]).filter((c): c is string => !!c));
    if (!countries.size) {
      unplaced++;
      continue;
    }
    kept++;
    for (const c of countries) {
      const by = (regions[c] ??= {});
      by[day] = (by[day] ?? 0) + 1;
    }
  }
  return { regions, count: { rows: n, kept, skipped: unplaced }, unplaced };
}

// ─── Markets ─────────────────────────────────────────────────────────────────

/** A WKT point (`Point(lon lat)`) as [lat, lon]. */
function wktPoint(s: string): [number, number] | null {
  const m = /^Point\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/.exec(s.trim());
  return m ? [Number(m[2]), Number(m[1])] : null;
}

export const ISSUER_EXCHANGES = ["Nasdaq", "New York Stock Exchange", "other"] as const;

export interface IssuerPlace {
  readonly cik: string;
  readonly item: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly exchange: number;
}

/**
 * Wikidata's SPARQL answer for the issuers' headquarters (P5531 the CIK, P159 the headquarters, P625 its point, P414
 * the exchange): one place per CIK. A company with several listings is placed under Nasdaq or the NYSE when it has
 * one there, else `other`; a company without a headquarters point is left out.
 */
export function issuerPlaces(json: unknown): IssuerPlace[] {
  const bindings = (json as { results?: { bindings?: Record<string, { value: string }>[] } })?.results?.bindings;
  if (!Array.isArray(bindings)) throw new Error("not a SPARQL results answer");
  const by = new Map<string, { item: string; name: string; at: [number, number] | null; ex: Set<string> }>();
  for (const b of bindings) {
    const cik = b.cik?.value;
    if (!cik) continue;
    const e = by.get(cik) ?? { item: b.item?.value.replace(/^.*\//, "") ?? "", name: b.itemLabel?.value ?? cik, at: null, ex: new Set<string>() };
    if (!e.at && b.coord) e.at = wktPoint(b.coord.value);
    if (b.exLabel?.value) e.ex.add(b.exLabel.value);
    by.set(cik, e);
  }
  const out: IssuerPlace[] = [];
  for (const [cik, e] of by) {
    if (!e.at || !onEarth(e.at[0], e.at[1])) continue;
    const exchange = e.ex.has("Nasdaq") ? 0 : e.ex.has("New York Stock Exchange") ? 1 : 2;
    out.push({ cik, item: e.item, name: e.name, lat: e.at[0], lon: e.at[1], exchange });
  }
  return out.sort((a, b) => (a.cik < b.cik ? -1 : 1));
}

/**
 * A deep company's script (`entities/corporations/<name>/<name>.script.tsx`, docs/scripts.md): the string attributes
 * of its one `<Corporation … />` element, read as JSX writes them (`name="value"`), or null when it has none.
 */
export function corporationOf(source: string): { cik: string; ticker: string; name: string } | null {
  const start = source.indexOf("<Corporation");
  if (start < 0) return null;
  const end = source.indexOf("/>", start);
  const tag = source.slice(start + "<Corporation".length, end < 0 ? undefined : end);
  const attrs: Record<string, string> = {};
  for (let i = 0; i < tag.length; ) {
    const eq = tag.indexOf('="', i);
    if (eq < 0) break;
    const name = tag.slice(i, eq).trim().split(/\s+/).pop() ?? "";
    const close = tag.indexOf('"', eq + 2);
    if (close < 0) break;
    attrs[name] = tag.slice(eq + 2, close);
    i = close + 1;
  }
  return /^\d{10}$/.test(attrs.cik ?? "") ? { cik: attrs.cik!, ticker: attrs.ticker ?? "", name: attrs.name ?? attrs.cik! } : null;
}

/** The followed companies as points at their headquarters, each counted once, by where it is listed. */
export function issuerPoints(places: readonly IssuerPlace[], companies: readonly { cik: string; ticker: string; name: string }[], lookup: RegionLookup | null): { points: LensPoint[]; count: ReadCount } {
  const byCik = new Map(places.map((p) => [p.cik.padStart(10, "0"), p]));
  const points: LensPoint[] = [];
  let skipped = 0;
  for (const c of companies) {
    const p = byCik.get(c.cik);
    if (!p) {
      skipped++;
      continue;
    }
    const region = lookup?.regionAt(p.lat, p.lon)?.id;
    points.push({ id: `cik:${c.cik}`, lat: p.lat, lon: p.lon, v: 1, name: c.ticker ? `${c.name} (${c.ticker})` : c.name, c: p.exchange, ...(region ? { region } : {}), url: `https://www.wikidata.org/wiki/${p.item}` });
  }
  return { points, count: { rows: companies.length, kept: points.length, skipped } };
}

/**
 * An exchange rate's change over a year as a currency's strength against the dollar, in percent: positive when the
 * currency bought more dollars at the end. `quote` says how the series is quoted: `per-usd` (units of the currency
 * for one dollar: DEXJPUS) or `usd-per` (dollars for one unit: DEXUSEU).
 */
export function currencyChangePct(days: ReadonlyMap<string, number>, quote: "per-usd" | "usd-per"): { pct: number; from: string; to: string } | null {
  const list = [...days];
  if (list.length < 2) return null;
  const [to, last] = list[list.length - 1]!;
  const target = new Date(Date.parse(`${to}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  const first = [...list].reverse().find(([d]) => d <= target);
  if (!first) return null;
  const [from, v0] = first;
  const strength = quote === "usd-per" ? last / v0 : v0 / last;
  return { pct: Number(((strength - 1) * 100).toFixed(3)), from, to };
}

// ─── Flows ───────────────────────────────────────────────────────────────────

/**
 * UNHCR's population API pages (`coo_all`, `coa_all`): refugees from a country of origin (`coo_iso`) hosted in a
 * country of asylum (`coa_iso`) at a year's end, the pairs of at least `minPeople`. A pair within one country (its
 * displaced people) is no flow. UNHCR writes "0" and "-" for none.
 */
export function unhcrPairs(pages: readonly unknown[], minPeople = 10_000): { flows: LensFlow[]; count: ReadCount } {
  const flows: LensFlow[] = [];
  let rows = 0, skipped = 0;
  for (const page of pages) {
    const items = (page as { items?: Record<string, unknown>[] })?.items;
    if (!Array.isArray(items)) throw new Error("not a UNHCR population page: it has no items");
    for (const it of items) {
      rows++;
      const from = String(it.coo_iso ?? ""), to = String(it.coa_iso ?? ""), v = Number(it.refugees), year = String(it.year ?? "");
      if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || from === to || !/^\d{4}$/.test(year) || !Number.isFinite(v)) {
        skipped++;
        continue;
      }
      if (v >= minPeople) flows.push({ from: `iso3:${from}`, to: `iso3:${to}`, v, t: year });
    }
  }
  flows.sort((a, b) => (a.t! < b.t! ? -1 : a.t! > b.t! ? 1 : b.v - a.v));
  return { flows, count: { rows, kept: flows.length, skipped } };
}
