// WORLD GEODATA — the compact, self-contained geographic base the globe binds data to. Kept small and
// bundled (no tile server, no heavy topojson) so it never bloats the Cloudflare worker: coordinates are
// real (accurate country centroids + real port/chokepoint/fab locations), at deliberately COARSE
// resolution. Higher-resolution vector/raster tiling is a documented phase-2 upgrade (see README).
//
// Everything the map renders resolves through `entityLocation(id)` — a country ISO code, a port id, a
// chokepoint id, or a "A>B" flow pair — so a dataset never has to know how geometry is stored.
import { parseGeoUri } from "./planning/places";

// Entity ID vocabulary (standard references where they exist):
//   • countries    → ISO 3166-1 alpha-2 ("US", "CN")
//   • ports        → UN/LOCODE ("NLRTM", "SGSIN")
//   • trade flows  → "ORIGIN>DEST" over the ids above ("SA>CN")
//   • chokepoints / facilities / mines → a documented internal namespace ("cp-*", "fab-*", "mine-*"),
//     since no universal public code scheme exists for these.
export type LngLat = [number, number];

export interface CountryGeo {
  iso: string; // ISO-3166 alpha-2 — the entity id datasets key on
  name: string;
  lng: number;
  lat: number;
  region: string;
  /** Relative land area (Mkm²) — drives proportional-area symbols. */
  area: number;
}

export interface PointGeo {
  id: string;
  name: string;
  lng: number;
  lat: number;
  kind: "port" | "chokepoint" | "facility" | "mine";
}

/** Accurate country centroids for the world's major economies + the demo's entities. */
export const COUNTRIES: readonly CountryGeo[] = [
  { iso: "US", name: "United States", lng: -98.5, lat: 39.8, region: "Americas", area: 9.83 },
  { iso: "CA", name: "Canada", lng: -106.3, lat: 56.1, region: "Americas", area: 9.98 },
  { iso: "MX", name: "Mexico", lng: -102.5, lat: 23.6, region: "Americas", area: 1.96 },
  { iso: "BR", name: "Brazil", lng: -51.9, lat: -14.2, region: "Americas", area: 8.51 },
  { iso: "AR", name: "Argentina", lng: -63.6, lat: -38.4, region: "Americas", area: 2.78 },
  { iso: "CL", name: "Chile", lng: -71.5, lat: -35.7, region: "Americas", area: 0.76 },
  { iso: "GB", name: "United Kingdom", lng: -1.5, lat: 52.4, region: "Europe", area: 0.24 },
  { iso: "FR", name: "France", lng: 2.2, lat: 46.6, region: "Europe", area: 0.55 },
  { iso: "DE", name: "Germany", lng: 10.4, lat: 51.2, region: "Europe", area: 0.36 },
  { iso: "NL", name: "Netherlands", lng: 5.3, lat: 52.1, region: "Europe", area: 0.04 },
  { iso: "ES", name: "Spain", lng: -3.7, lat: 40.4, region: "Europe", area: 0.51 },
  { iso: "IT", name: "Italy", lng: 12.6, lat: 42.5, region: "Europe", area: 0.3 },
  { iso: "PL", name: "Poland", lng: 19.1, lat: 51.9, region: "Europe", area: 0.31 },
  { iso: "NO", name: "Norway", lng: 8.5, lat: 60.5, region: "Europe", area: 0.39 },
  { iso: "RU", name: "Russia", lng: 90.0, lat: 61.5, region: "Eurasia", area: 17.1 },
  { iso: "UA", name: "Ukraine", lng: 31.2, lat: 48.4, region: "Europe", area: 0.6 },
  { iso: "TR", name: "Türkiye", lng: 35.2, lat: 39.0, region: "Middle East", area: 0.78 },
  { iso: "SA", name: "Saudi Arabia", lng: 45.1, lat: 23.9, region: "Middle East", area: 2.15 },
  {
    iso: "AE",
    name: "United Arab Emirates",
    lng: 53.8,
    lat: 23.4,
    region: "Middle East",
    area: 0.08,
  },
  { iso: "QA", name: "Qatar", lng: 51.2, lat: 25.4, region: "Middle East", area: 0.01 },
  { iso: "IR", name: "Iran", lng: 53.7, lat: 32.4, region: "Middle East", area: 1.65 },
  { iso: "IQ", name: "Iraq", lng: 43.7, lat: 33.2, region: "Middle East", area: 0.44 },
  { iso: "IL", name: "Israel", lng: 34.9, lat: 31.0, region: "Middle East", area: 0.02 },
  { iso: "EG", name: "Egypt", lng: 30.8, lat: 26.8, region: "Africa", area: 1.0 },
  { iso: "NG", name: "Nigeria", lng: 8.7, lat: 9.1, region: "Africa", area: 0.92 },
  { iso: "ZA", name: "South Africa", lng: 22.9, lat: -30.6, region: "Africa", area: 1.22 },
  { iso: "DZ", name: "Algeria", lng: 1.7, lat: 28.0, region: "Africa", area: 2.38 },
  { iso: "CD", name: "DR Congo", lng: 23.6, lat: -2.9, region: "Africa", area: 2.34 },
  { iso: "CN", name: "China", lng: 104.2, lat: 35.9, region: "Asia", area: 9.6 },
  { iso: "JP", name: "Japan", lng: 138.3, lat: 36.2, region: "Asia", area: 0.38 },
  { iso: "KR", name: "South Korea", lng: 127.8, lat: 36.4, region: "Asia", area: 0.1 },
  { iso: "TW", name: "Taiwan", lng: 121.0, lat: 23.7, region: "Asia", area: 0.036 },
  { iso: "IN", name: "India", lng: 78.9, lat: 20.6, region: "Asia", area: 3.29 },
  { iso: "ID", name: "Indonesia", lng: 113.9, lat: -0.8, region: "Asia", area: 1.9 },
  { iso: "VN", name: "Vietnam", lng: 108.3, lat: 14.1, region: "Asia", area: 0.33 },
  { iso: "TH", name: "Thailand", lng: 100.99, lat: 15.9, region: "Asia", area: 0.51 },
  { iso: "MY", name: "Malaysia", lng: 101.98, lat: 4.2, region: "Asia", area: 0.33 },
  { iso: "SG", name: "Singapore", lng: 103.8, lat: 1.35, region: "Asia", area: 0.001 },
  { iso: "AU", name: "Australia", lng: 133.8, lat: -25.3, region: "Oceania", area: 7.69 },
  { iso: "KZ", name: "Kazakhstan", lng: 66.9, lat: 48.0, region: "Eurasia", area: 2.72 },
] as const;

/** Real-world maritime chokepoints, ports, semiconductor fabs, and critical-mineral sites the demo uses. */
export const POINTS: readonly PointGeo[] = [
  // Maritime chokepoints
  { id: "cp-hormuz", name: "Strait of Hormuz", lng: 56.3, lat: 26.6, kind: "chokepoint" },
  { id: "cp-malacca", name: "Strait of Malacca", lng: 100.4, lat: 2.5, kind: "chokepoint" },
  { id: "cp-suez", name: "Suez Canal", lng: 32.3, lat: 30.4, kind: "chokepoint" },
  { id: "cp-babelmandeb", name: "Bab-el-Mandeb", lng: 43.3, lat: 12.6, kind: "chokepoint" },
  { id: "cp-panama", name: "Panama Canal", lng: -79.7, lat: 9.1, kind: "chokepoint" },
  { id: "cp-bosphorus", name: "Bosphorus", lng: 29.0, lat: 41.1, kind: "chokepoint" },
  { id: "cp-taiwan", name: "Taiwan Strait", lng: 119.5, lat: 24.5, kind: "chokepoint" },
  // Major ports — identified by UN/LOCODE (the standard UN Code for Trade & Transport Locations).
  { id: "CNSHA", name: "Port of Shanghai", lng: 121.8, lat: 30.6, kind: "port" },
  { id: "SGSIN", name: "Port of Singapore", lng: 103.85, lat: 1.26, kind: "port" },
  { id: "NLRTM", name: "Port of Rotterdam", lng: 4.4, lat: 51.95, kind: "port" },
  { id: "USLAX", name: "Port of Los Angeles", lng: -118.26, lat: 33.73, kind: "port" },
  { id: "AEJEA", name: "Jebel Ali (Dubai)", lng: 55.06, lat: 25.0, kind: "port" },
  { id: "KRPUS", name: "Port of Busan", lng: 129.05, lat: 35.1, kind: "port" },
  // Semiconductor fabs / clusters
  { id: "fab-tsmc-hsinchu", name: "TSMC — Hsinchu", lng: 120.97, lat: 24.78, kind: "facility" },
  {
    id: "fab-samsung-pyeongtaek",
    name: "Samsung — Pyeongtaek",
    lng: 127.0,
    lat: 37.0,
    kind: "facility",
  },
  { id: "fab-intel-arizona", name: "Intel — Arizona", lng: -111.9, lat: 33.3, kind: "facility" },
  { id: "fab-asml-veldhoven", name: "ASML — Veldhoven", lng: 5.4, lat: 51.4, kind: "facility" },
  // Critical-mineral sites
  { id: "mine-baotou", name: "Bayan Obo (rare earths)", lng: 109.97, lat: 41.8, kind: "mine" },
  {
    id: "mine-salar-atacama",
    name: "Salar de Atacama (lithium)",
    lng: -68.2,
    lat: -23.5,
    kind: "mine",
  },
  { id: "mine-katanga", name: "Katanga (cobalt)", lng: 26.6, lat: -10.7, kind: "mine" },
] as const;

const COUNTRY_BY_ISO = new Map(COUNTRIES.map((c) => [c.iso, c]));
const POINT_BY_ID = new Map(POINTS.map((p) => [p.id, p]));

export interface ResolvedEntity {
  id: string;
  name: string;
  lng: number;
  lat: number;
  kind: "country" | "port" | "chokepoint" | "facility" | "mine" | "place";
  area?: number;
}

/** Resolve any entity id used in a dataset to a location + display name. */
export function entityLocation(id: string): ResolvedEntity | null {
  const c = COUNTRY_BY_ISO.get(id);
  if (c) return { id, name: c.name, lng: c.lng, lat: c.lat, kind: "country", area: c.area };
  const p = POINT_BY_ID.get(id);
  if (p) return { id, name: p.name, lng: p.lng, lat: p.lat, kind: p.kind };
  // A place anywhere, by its RFC 5870 URI: its coordinates are its location (planning/places.ts).
  const g = parseGeoUri(id);
  if (g) return { id, name: id, lng: g.lng, lat: g.lat, kind: "place" };
  return null;
}

/** A flow entity id is "ORIGIN>DEST" (e.g. "SA>CN") — resolve both endpoints. */
export function resolveFlow(id: string): { from: ResolvedEntity; to: ResolvedEntity } | null {
  const [a, b] = id.split(">");
  if (!a || !b) return null;
  const from = entityLocation(a);
  const to = entityLocation(b);
  return from && to ? { from, to } : null;
}

export function countryName(iso: string): string {
  return COUNTRY_BY_ISO.get(iso)?.name ?? iso;
}

/** ISO-3166 alpha-3 → alpha-2 for exactly the countries the applet places (the COUNTRIES set). Used to
 *  bind sources that key on alpha-3 (e.g. EIA International Energy Statistics) onto our alpha-2 entity ids;
 *  any alpha-3 not here is an aggregate or an un-placed country and is dropped, same as World Bank does. */
export const A3_TO_A2: Record<string, string> = {
  USA: "US",
  CAN: "CA",
  MEX: "MX",
  BRA: "BR",
  ARG: "AR",
  CHL: "CL",
  GBR: "GB",
  FRA: "FR",
  DEU: "DE",
  NLD: "NL",
  ESP: "ES",
  ITA: "IT",
  POL: "PL",
  NOR: "NO",
  RUS: "RU",
  UKR: "UA",
  TUR: "TR",
  SAU: "SA",
  ARE: "AE",
  QAT: "QA",
  IRN: "IR",
  IRQ: "IQ",
  ISR: "IL",
  EGY: "EG",
  NGA: "NG",
  ZAF: "ZA",
  DZA: "DZ",
  COD: "CD",
  CHN: "CN",
  JPN: "JP",
  KOR: "KR",
  TWN: "TW",
  IND: "IN",
  IDN: "ID",
  VNM: "VN",
  THA: "TH",
  MYS: "MY",
  SGP: "SG",
  AUS: "AU",
  KAZ: "KZ",
};

/** UN Comtrade reporter code → alpha-2 for the placed countries. Comtrade's codes are M49-BASED but
 *  DIVERGE from ISO-3166 numeric for several countries — verified against Comtrade's authoritative
 *  Reporters reference: USA=842 (not 840), France=251 (250), Norway=579 (578), India=699 (356 is
 *  historical "India …1974"). 490 ("Other Asia, nes") is Comtrade's stand-in for Taiwan. (Russia 643 is
 *  the correct code but has no post-2022 data — it stopped reporting to Comtrade; an honest absence.) */
export const COMTRADE_TO_A2: Record<string, string> = {
  "842": "US",
  "124": "CA",
  "484": "MX",
  "76": "BR",
  "32": "AR",
  "152": "CL",
  "826": "GB",
  "251": "FR",
  "276": "DE",
  "528": "NL",
  "724": "ES",
  "380": "IT",
  "616": "PL",
  "579": "NO",
  "643": "RU",
  "804": "UA",
  "792": "TR",
  "682": "SA",
  "784": "AE",
  "634": "QA",
  "364": "IR",
  "368": "IQ",
  "376": "IL",
  "818": "EG",
  "566": "NG",
  "710": "ZA",
  "12": "DZ",
  "180": "CD",
  "156": "CN",
  "392": "JP",
  "410": "KR",
  "490": "TW",
  "699": "IN",
  "360": "ID",
  "704": "VN",
  "764": "TH",
  "458": "MY",
  "702": "SG",
  "36": "AU",
  "398": "KZ",
};

/** The reporter codes to request from Comtrade (the placed countries, using Comtrade's own codes). */
export const COMTRADE_REPORTERS: string = Object.keys(COMTRADE_TO_A2).join(",");

/** U.S. Census Bureau Schedule-C country code → alpha-2 for the placed countries. Binds US-bilateral
 *  trade (api.census.gov intltrade) onto our alpha-2 ids. The US itself is the reporter, so it never
 *  appears as a partner (correctly absent from a US-trade-by-partner dataset). */
export const CENSUS_TO_A2: Record<string, string> = {
  "5200": "AE",
  "3570": "AR",
  "6021": "AU",
  "3510": "BR",
  "1220": "CA",
  "3370": "CL",
  "5700": "CN",
  "4280": "DE",
  "7210": "DZ",
  "7290": "EG",
  "4700": "ES",
  "4279": "FR",
  "4120": "GB",
  "5600": "ID",
  "5081": "IL",
  "5330": "IN",
  "5050": "IQ",
  "5070": "IR",
  "4759": "IT",
  "5880": "JP",
  "5800": "KR",
  "4634": "KZ",
  "2010": "MX",
  "5570": "MY",
  "7530": "NG",
  "4210": "NL",
  "4039": "NO",
  "4550": "PL",
  "5180": "QA",
  "4621": "RU",
  "5170": "SA",
  "5590": "SG",
  "5490": "TH",
  "4890": "TR",
  "5830": "TW",
  "4623": "UA",
  "5520": "VN",
  "7910": "ZA",
  "7660": "CD",
};

/** Country NAME (as spelled by the USGS Mineral Commodity Summaries) → alpha-2 for the placed countries.
 *  Keys are lowercased; the normalizer also strips parenthetical qualifiers ("Brazil (beneficiated)" →
 *  "Brazil") and non-breaking spaces before lookup, and drops combined/aggregate rows ("Other Countries",
 *  "World total", "United States and Canada"). Congo (Kinshasa) + Korea kept as exact keys (their comma/
 *  paren is part of the name, not a qualifier). */
export const USGS_NAME_TO_A2: Record<string, string> = {
  "united states": "US",
  canada: "CA",
  mexico: "MX",
  brazil: "BR",
  argentina: "AR",
  chile: "CL",
  "united kingdom": "GB",
  france: "FR",
  germany: "DE",
  netherlands: "NL",
  spain: "ES",
  italy: "IT",
  poland: "PL",
  norway: "NO",
  russia: "RU",
  ukraine: "UA",
  turkey: "TR",
  "saudi arabia": "SA",
  "united arab emirates": "AE",
  qatar: "QA",
  iran: "IR",
  iraq: "IQ",
  israel: "IL",
  egypt: "EG",
  nigeria: "NG",
  "south africa": "ZA",
  algeria: "DZ",
  "congo (kinshasa)": "CD",
  china: "CN",
  japan: "JP",
  "korea, republic of": "KR",
  taiwan: "TW",
  india: "IN",
  indonesia: "ID",
  vietnam: "VN",
  thailand: "TH",
  malaysia: "MY",
  singapore: "SG",
  australia: "AU",
  kazakhstan: "KZ",
};

/** The places a scenario's event can target, by kind: countries (ISO alpha-2) and named points. */
export function listEntities(kind = "all"): { id: string; name: string; kind: string }[] {
  const countries = kind === "all" || kind === "country" ? COUNTRIES.map((c) => ({ id: c.iso, name: c.name, kind: "country" })) : [];
  const points = POINTS.filter((p) => kind === "all" || p.kind === kind).map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
  return [...countries, ...points];
}
