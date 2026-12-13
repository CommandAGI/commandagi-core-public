// TIDE — the height of the water at an instant (docs/worlds-and-runs.md § water). NOAA CO-OPS publishes tide
// PREDICTIONS for a station: the harmonic constituents of its record, summed for any time (public domain: NOAA is a US
// government agency; its API terms ask for the credit in `TIDE_CREDIT`). A prediction is not the sea's observed height:
// weather and the river move the real water by tens of centimetres, which is why every value here is labelled
// "predicted". It is observed in the sense that a station's record made it; that record is the station's.
//
// Two kinds of station (checked 2026-11-03, api.tidesandcurrents.noaa.gov/mdapi): a harmonic one gives a value every six
// minutes; a subordinate one (Sausalito 9414806) gives only its highs and lows, as offsets from a reference station, and
// the height between them is the half-cosine of the two neighbours (the rule NOAA's own tide tables print for
// interpolating). Both come in metres above MLLW; the elevation's datum is NAVD88 (3DEP, CUDEM), and a station's datums
// give the offset between the two.
//
// Pure: JSON in, numbers out. The caller fetches (`tidePredictionsUrl`).

import type { GroundProvenance } from "./ground-sources.js";

export const TIDE_CREDIT = "Tides: NOAA CO-OPS";

export interface TideStation {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Subordinate stations have highs and lows only. */
  subordinate: boolean;
  /** Metres to add to a height above MLLW to have it above NAVD88 (the station's MLLW datum minus its NAVD88 datum). */
  mllwAboveNavd88M: number;
  /** Mean sea level above NAVD88 (m). */
  mslAboveNavd88M: number;
  epoch: string;
}

/** NOAA CO-OPS tide stations of the bay and its coast (datums read from mdapi `stations/<id>/datums.json`, 2026-11-03). */
export const TIDE_STATIONS: ReadonlyArray<TideStation> = Object.freeze([
  { id: "9414290", name: "San Francisco (Golden Gate)", lat: 37.806306, lon: -122.465889, subordinate: false, mllwAboveNavd88M: 0.018, mslAboveNavd88M: 0.969, epoch: "1983-2001" },
  { id: "9414806", name: "Sausalito", lat: 37.8467, lon: -122.477, subordinate: true, mllwAboveNavd88M: 0.052, mslAboveNavd88M: 0.987, epoch: "1983-2001" },
  { id: "9414750", name: "Alameda", lat: 37.771953, lon: -122.300261, subordinate: false, mllwAboveNavd88M: -0.07, mslAboveNavd88M: 0.981, epoch: "1983-2001" },
  { id: "9414816", name: "Berkeley", lat: 37.865002, lon: -122.306999, subordinate: false, mllwAboveNavd88M: 0.04, mslAboveNavd88M: 1.04, epoch: "1983-2001" },
  { id: "9414863", name: "Chevron Oil Company Pier, Richmond", lat: 37.928299, lon: -122.4, subordinate: false, mllwAboveNavd88M: 0.005, mslAboveNavd88M: 0.996, epoch: "1983-2001" },
  { id: "9414131", name: "Pillar Point Harbor, Half Moon Bay", lat: 37.5025, lon: -122.482167, subordinate: false, mllwAboveNavd88M: 0.013, mslAboveNavd88M: 0.924, epoch: "1983-2001" },
  { id: "9414317", name: "Rincon Point, Pier 22 1/2", lat: 37.79, lon: -122.387, subordinate: false, mllwAboveNavd88M: -0.006, mslAboveNavd88M: 0.989, epoch: "1983-2001" },
  { id: "9414523", name: "Redwood City, Wharf 5", lat: 37.506814, lon: -122.211906, subordinate: false, mllwAboveNavd88M: -0.36, mslAboveNavd88M: 0.982, epoch: "1983-2001" },
  { id: "9414746", name: "Oakland Harbor, Park Street Bridge", lat: 37.7717, lon: -122.235, subordinate: false, mllwAboveNavd88M: -0.045, mslAboveNavd88M: 0.984, epoch: "1983-2001" },
]);

/** A tide station is used up to this far away (m); past it the surface is the datum's zero, and says so. */
export const TIDE_STATION_RANGE_M = 100_000;

export function groundDistanceM(la1: number, lo1: number, la2: number, lo2: number): number {
  const r = Math.PI / 180;
  const a = Math.sin(((la2 - la1) * r) / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(((lo2 - lo1) * r) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The nearest station within `TIDE_STATION_RANGE_M`, and how far (m). */
export function nearestTideStation(latDeg: number, lonDeg: number): { station: TideStation; distanceM: number } | null {
  let best: TideStation | null = null, bestD = Infinity;
  for (const s of TIDE_STATIONS) {
    const d = groundDistanceM(latDeg, lonDeg, s.lat, s.lon);
    if (d < bestD) (best = s), (bestD = d);
  }
  return best && bestD <= TIDE_STATION_RANGE_M ? { station: best, distanceM: bestD } : null;
}

const COOPS = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";

const pad = (v: number) => String(v).padStart(2, "0");
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
};

/**
 * The request for a station's predictions around an instant: the UTC day before to the day after (so the instant is
 * never at an edge), in metres above MLLW (every station has that datum; NAVD88 predictions exist only for some), every
 * six minutes for a harmonic station and the highs and lows for a subordinate one.
 */
export function tidePredictionsUrl(station: TideStation, instantMs: number): string {
  const q = new URLSearchParams({
    product: "predictions",
    application: "CommandAGI",
    begin_date: ymd(instantMs - 86_400_000),
    end_date: ymd(instantMs + 86_400_000),
    datum: "MLLW",
    station: station.id,
    time_zone: "gmt",
    units: "metric",
    interval: station.subordinate ? "hilo" : "6",
    format: "json",
  });
  return `${COOPS}?${q}`;
}

export interface TidePoint {
  /** UTC milliseconds. */
  t: number;
  /** Metres above MLLW. */
  v: number;
  /** "H" or "L" for a high or low; absent for a regular sample. */
  kind?: "H" | "L";
}

/** CO-OPS' answer (`{predictions:[{t:"2017-01-16 00:00", v:"0.989", type?:"H"}]}`) as points, or throws with the API's own message. */
export function parsePredictions(answer: unknown): TidePoint[] {
  const a = answer as { predictions?: Array<{ t: string; v: string; type?: string }>; error?: { message?: string } };
  if (!a?.predictions) throw new Error(`NOAA CO-OPS answered no predictions: ${a?.error?.message ?? "unknown"}`);
  const out = a.predictions.map((p) => {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(p.t);
    if (!m) throw new Error(`NOAA CO-OPS time not read: ${p.t}`);
    const pt: TidePoint = { t: Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!), v: Number(p.v) };
    if (p.type === "H" || p.type === "L") pt.kind = p.type;
    if (!Number.isFinite(pt.v)) throw new Error(`NOAA CO-OPS value not read: ${p.v}`);
    return pt;
  });
  return out.sort((x, y) => x.t - y.t);
}

/**
 * The height above MLLW at an instant, or null outside the points. Between two highs/lows it is the half-cosine of the
 * pair (the tide tables' rule); between regular samples, Catmull–Rom through the four neighbours.
 */
export function interpolateTide(points: ReadonlyArray<TidePoint>, instantMs: number): number | null {
  if (points.length < 2 || instantMs < points[0]!.t || instantMs > points.at(-1)!.t) return null;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t <= instantMs) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!, b = points[hi]!;
  const u = (instantMs - a.t) / (b.t - a.t);
  if (a.kind && b.kind) return a.v + (b.v - a.v) * (1 - Math.cos(Math.PI * u)) / 2;
  const p0 = points[Math.max(0, lo - 1)]!.v, p3 = points[Math.min(points.length - 1, hi + 1)]!.v;
  return 0.5 * (2 * a.v + (-p0 + b.v) * u + (2 * p0 - 5 * a.v + 4 * b.v - p3) * u * u + (-p0 + 3 * a.v - 3 * b.v + p3) * u * u * u);
}

export interface TideLevel {
  /** The water's surface in NAVD88 (m) at the instant. */
  heightM: number;
  station: TideStation;
  distanceM: number;
  provenance: GroundProvenance;
}

/** A station's predicted water surface in NAVD88 at an instant from its points, or null when they do not span the instant. */
export function tideLevel(station: TideStation, distanceM: number, points: ReadonlyArray<TidePoint>, instantMs: number): TideLevel | null {
  const mllw = interpolateTide(points, instantMs);
  if (mllw === null) return null;
  const heightM = mllw + station.mllwAboveNavd88M;
  return {
    heightM,
    station,
    distanceM,
    provenance: {
      kind: "observed",
      source: `NOAA CO-OPS tide predictions, station ${station.id} (${station.name})`,
      licence: "public-domain",
      attribution: TIDE_CREDIT,
      date: new Date(instantMs).toISOString(),
      method:
        `predicted (harmonic constituents of the station's record, not the sea's measured height): ${mllw.toFixed(3)} m above MLLW + ${station.mllwAboveNavd88M} m to NAVD88, ` +
        `${station.subordinate ? "half-cosine between the predicted highs and lows" : "Catmull-Rom between six-minute values"}, ${(distanceM / 1000).toFixed(1)} km away`,
    },
  };
}

/** The highs and lows in a regular series (a sample higher or lower than both neighbours), for a table of the day. */
export function tideExtremes(points: ReadonlyArray<TidePoint>): TidePoint[] {
  const out: TidePoint[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const p = points[i]!, a = points[i - 1]!, b = points[i + 1]!;
    if (p.kind) out.push(p);
    else if (p.v > a.v && p.v >= b.v) out.push({ ...p, kind: "H" });
    else if (p.v < a.v && p.v <= b.v) out.push({ ...p, kind: "L" });
  }
  return out;
}

// ── Hong Kong: the Observatory's tide predictions ───────────────────────────────────────────────────────────────────
// The Hong Kong Observatory publishes the hourly heights of the astronomical tide of its stations through its open data
// API (dataType HHOT). Terms read 2026-11-08 (data.gov.hk "Terms and Conditions" v1.2, which the API's data falls under):
// browse, copy and distribute for commercial and non-commercial use, free of charge, on condition that the source is
// named and the Government's ownership acknowledged (`HKO_TIDE_CREDIT`). The heights are above Chart Datum, the hour in
// Hong Kong Time (UTC+8; the Observatory's tide tables are in it), "24" being midnight at the day's end.

export const HKO_TIDE_CREDIT = "Tides: Hong Kong Observatory (data.gov.hk)";
const HKO = "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php";
const HKT_MS = 8 * 3_600_000;

export interface HkoTideStation {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Mean sea level above Chart Datum (m): Quarry Bay's 1995-2014 mean, 1.45 m (HKO, Climate Change: mean sea level projection data). */
  mslAboveChartDatumM: number;
  epoch: string;
}

/** The Observatory's station in Victoria Harbour. The terrain's zero (an elevation model on mean sea level) is taken as the station's mean sea level. */
export const HKO_TIDE_STATIONS: ReadonlyArray<HkoTideStation> = Object.freeze([
  { id: "QUB", name: "Quarry Bay", lat: 22.2913, lon: 114.2131, mslAboveChartDatumM: 1.45, epoch: "1995-2014" },
]);

export function nearestHkoTideStation(latDeg: number, lonDeg: number): { station: HkoTideStation; distanceM: number } | null {
  let best: HkoTideStation | null = null, bestD = Infinity;
  for (const s of HKO_TIDE_STATIONS) {
    const d = groundDistanceM(latDeg, lonDeg, s.lat, s.lon);
    if (d < bestD) (best = s), (bestD = d);
  }
  return best && bestD <= TIDE_STATION_RANGE_M ? { station: best, distanceM: bestD } : null;
}

/** One request a month (the API answers a station's whole month): the Hong Kong months that the day before to the day after an instant touch. */
export function hkoTideRequests(station: HkoTideStation, instantMs: number): Array<{ url: string; year: number }> {
  const months = new Map<string, { year: number; month: number }>();
  for (const t of [instantMs - 86_400_000, instantMs + 86_400_000]) {
    const d = new Date(t + HKT_MS);
    months.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
  }
  return [...months.values()].map(({ year, month }) => ({
    year,
    url: `${HKO}?${new URLSearchParams({ dataType: "HHOT", lang: "en", rformat: "json", station: station.id, year: String(year), month: String(month) })}`,
  }));
}

/** The Observatory's month (`{fields:["MM","DD","01",…,"24"], data:[[…]]}`) as points: height above Chart Datum at each Hong Kong hour. */
export function parseHkoHourly(answer: unknown, year: number): TidePoint[] {
  const a = answer as { fields?: string[]; data?: string[][] };
  if (!a?.fields || !a.data) throw new Error("the Hong Kong Observatory answered no hourly heights");
  const col = new Map(a.fields.map((f, i) => [f, i]));
  const out: TidePoint[] = [];
  for (const row of a.data) {
    const month = Number(row[col.get("MM")!]), day = Number(row[col.get("DD")!]);
    for (let h = 1; h <= 24; h++) {
      const v = Number(row[col.get(pad(h))!]);
      if (Number.isFinite(v)) out.push({ t: Date.UTC(year, month - 1, day, h) - HKT_MS, v });
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

/** The surface at an instant from the Observatory's hourly heights, relative to the terrain's zero (mean sea level), or null outside the points. */
export function hkoTideLevel(station: HkoTideStation, distanceM: number, points: ReadonlyArray<TidePoint>, instantMs: number): TideLevel | null {
  const cd = interpolateTide(points, instantMs);
  if (cd === null) return null;
  return {
    heightM: cd - station.mslAboveChartDatumM,
    station: { id: station.id, name: station.name, lat: station.lat, lon: station.lon, subordinate: false, mllwAboveNavd88M: 0, mslAboveNavd88M: 0, epoch: station.epoch },
    distanceM,
    provenance: {
      kind: "observed",
      source: `Hong Kong Observatory hourly heights of the astronomical tide, station ${station.id} (${station.name})`,
      licence: "data.gov.hk terms: free use with the source named",
      attribution: HKO_TIDE_CREDIT,
      date: new Date(instantMs).toISOString(),
      method:
        `predicted (astronomical tide, not the sea's measured height): ${cd.toFixed(3)} m above Chart Datum less the station's mean sea level ${station.mslAboveChartDatumM} m (${station.epoch}), ` +
        `Catmull-Rom between hourly values, ${(distanceM / 1000).toFixed(1)} km away`,
    },
  };
}

// ── one door for both sources ────────────────────────────────────────────────────────────────────────────────────────

export interface TideRequests {
  /** Which source answers: NOAA CO-OPS (United States) or the Hong Kong Observatory. */
  source: "coops" | "hko";
  stationId: string;
  stationName: string;
  requests: Array<{ url: string; year: number }>;
}

/** The id of the station whose predictions give a place's tide (the same `tideRequestsFor` asks), or null. */
export function tideStationIdAt(latDeg: number, lonDeg: number): string | null {
  return nearestTideStation(latDeg, lonDeg)?.station.id ?? nearestHkoTideStation(latDeg, lonDeg)?.station.id ?? null;
}

/** The requests that give the predicted tide at a place and instant, or null where no station in range has one (then the water shows mean sea level, labelled so). */
export function tideRequestsFor(latDeg: number, lonDeg: number, instantMs: number): TideRequests | null {
  const us = nearestTideStation(latDeg, lonDeg);
  if (us) return { source: "coops", stationId: us.station.id, stationName: us.station.name, requests: [{ url: tidePredictionsUrl(us.station, instantMs), year: 0 }] };
  const hk = nearestHkoTideStation(latDeg, lonDeg);
  if (hk) return { source: "hko", stationId: hk.station.id, stationName: hk.station.name, requests: hkoTideRequests(hk.station, instantMs) };
  return null;
}

/**
 * The predicted tide at a place and instant: asks the source's door through `getJson`, which the caller supplies (a
 * fetch, a disk cache). Null when no station is in range; it throws when the source does not answer, and the caller then
 * draws mean sea level.
 */
export async function loadTidePoints(
  latDeg: number,
  lonDeg: number,
  instantMs: number,
  getJson: (url: string) => Promise<unknown>,
): Promise<{ points: TidePoint[]; source: TideRequests } | null> {
  const source = tideRequestsFor(latDeg, lonDeg, instantMs);
  if (!source) return null;
  const answers = await Promise.all(source.requests.map((r) => getJson(r.url).then((a) => (source.source === "coops" ? parsePredictions(a) : parseHkoHourly(a, r.year)))));
  return { points: answers.flat().sort((x, y) => x.t - y.t), source };
}
