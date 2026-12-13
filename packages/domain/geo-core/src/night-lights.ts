// The Matrix's lights at night (docs/worlds-and-runs.md § the Matrix at night; docs/research/matrix-photoreal.md
// § the Matrix at night): street lamps, lit windows and the observed brightness of the ground from orbit.
//
// - **Street lamps.** A `highway=street_lamp` node is an OBSERVED lamp (its place is mapped). A road tagged `lit=yes`
//   gets SYNTHETIC lamps along it, one every `ROAD_LAMPS[class].spacingM`, where no mapped lamp stands within half a
//   spacing. A road with no `lit` tag gets the same synthetic lamps when the ground under it is bright from orbit
//   (NASA Black Marble at or above `LIT_BY_ORBIT_MIN`): the rule says where the lights are, Black Marble says that
//   there are lights. `lit=no` (and `disused`, `limited` by day only) places none. A lamp's flux, height and colour are
//   a rule by road class (`ROAD_LAMPS`) unless its tags say (`height`, `lamp_type`/`light:colour`): synthetic.
// - **Lit windows** (`windowLight`): SYNTHETIC. A wall's mean emitted luminance is its use's window-to-wall ratio ×
//   the share of windows lit at the local hour × a lit window's luminance (`WINDOW_RULES`), so a wall seen from far,
//   where one window is under a pixel, carries the windows' light in expectation.
// - **Black Marble** (`blackMarbleRadiance`): NASA's VNP46A2, the VIIRS day/night band's night-time radiance, gap
//   filled and corrected for the moon and the view angle (NASA Black Marble, GSFC; NASA data, no restriction, NASA
//   acknowledged), one day's as NASA GIBS serves it (Web Mercator, zoom 8, about 480 m a pixel here). OBSERVED radiance
//   in nW·cm⁻²·sr⁻¹: GIBS draws it through a published colour map whose grey levels are radiance bins, read back here.
//   The map stops at 38.2: a brighter pixel (a downtown) reads as 38.2, a lower bound. The viewer draws it as the
//   ground's light (`blackMarbleLuminance`); the offline render sets its scale where the lamps and windows are drawn
//   (`calibrateOrbit`): the drawn lights' lumens a m² against the radiance in the same cells, k × radiance^γ.
// - **When the lights are on** (`lightsOnShare`): photocells switch street lights on at about 10–35 lx, with the sun a
//   couple of degrees under the horizon (`LIGHTS_ON_SUN_DEG`); a city's lamps do not all switch at once, so the share
//   on rises over `LIGHTS_ON_SPREAD_DEG` round it. A rule, not an observation.
//
// Pure: arithmetic over OSM answers (Overpass `out geom`, or our extract's same shape) and pixels.

import type { ProvenanceKind } from "./ground-sources.js";

/** A street lamp: where it stands, how high, how much light, of what colour, and where that came from. */
export interface Lamp {
  lat: number;
  lon: number;
  heightM: number;
  fluxLm: number;
  cctK: number;
  origin: ProvenanceKind;
  /** The rule or tag that placed it ("highway=street_lamp", "lit=yes residential every 50 m", …). */
  rule: string;
}

/** A road class's lamps: spacing along it (one side), mounting height, luminous flux and colour temperature. */
export interface RoadLampRule {
  spacingM: number;
  heightM: number;
  fluxLm: number;
}

/**
 * Lamps by road class (synthetic): spacings and heights of US practice (ANSI/IES RP-8 roadway lighting: about
 * 3–4 mounting heights apart on one side for local streets, closer on arterials), fluxes of LED cobra heads of each
 * class. A lamp is 3000 K (an LED retrofit) unless its tags name sodium or an orange light.
 */
export const ROAD_LAMPS: Readonly<Record<string, RoadLampRule>> = Object.freeze({
  motorway: { spacingM: 60, heightM: 12, fluxLm: 15_000 },
  trunk: { spacingM: 50, heightM: 12, fluxLm: 15_000 },
  primary: { spacingM: 35, heightM: 10, fluxLm: 10_000 },
  secondary: { spacingM: 35, heightM: 10, fluxLm: 10_000 },
  tertiary: { spacingM: 45, heightM: 9, fluxLm: 7_000 },
  unclassified: { spacingM: 50, heightM: 8, fluxLm: 4_500 },
  residential: { spacingM: 50, heightM: 8, fluxLm: 4_500 },
  living_street: { spacingM: 40, heightM: 6, fluxLm: 3_000 },
  pedestrian: { spacingM: 30, heightM: 5, fluxLm: 2_500 },
  motorway_link: { spacingM: 50, heightM: 12, fluxLm: 12_000 },
  trunk_link: { spacingM: 50, heightM: 10, fluxLm: 10_000 },
  primary_link: { spacingM: 40, heightM: 10, fluxLm: 8_000 },
  secondary_link: { spacingM: 40, heightM: 10, fluxLm: 8_000 },
});

/** A mapped lamp with no road to take a rule from (synthetic flux and height). */
export const MAPPED_LAMP: Readonly<RoadLampRule> = Object.freeze({ spacingM: 0, heightM: 8, fluxLm: 6_000 });
export const LED_CCT_K = 3000;
export const SODIUM_CCT_K = 2100;

/**
 * A cobra head's light by angle (synthetic, typical of IES TM-15 BUG ratings B1-U0-G1 to G2): the share of its flux
 * sent 80–90° from nadir (what a camera far away and a little above sees: the lamp as a point), the share sent up
 * (U0: none), the rest down onto the street.
 */
export const LAMP_HIGH_ANGLE_SHARE = 0.025;
export const LAMP_UP_SHARE = 0;
/** The solid angle 80–90° from nadir, sr: 2π (cos 80° − cos 90°). */
const HIGH_ANGLE_SR = 2 * Math.PI * Math.cos((80 * Math.PI) / 180);

/** A lamp's luminous intensity toward a direction near the horizontal (cd): its high-angle flux over that band's solid angle. */
export function lampHorizontalIntensityCd(fluxLm: number): number {
  return (fluxLm * LAMP_HIGH_ANGLE_SHARE) / HIGH_ANGLE_SR;
}

/**
 * The radiance from orbit (nW·cm⁻²·sr⁻¹, `blackMarbleRadiance`) at or above which an untagged road is lit: a rule. A
 * lit suburban street's 500 m pixel reads 5 to 20, an unlit rural road under 1 (the sea's own floor is taken out).
 */
export const LIT_BY_ORBIT_MIN = 2;

interface OsmElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

const M_PER_DEG = 111_320;
const sodium = (t: Record<string, string> | undefined) => /sodium|orange|yellow/i.test(`${t?.lamp_type ?? ""} ${t?.["light:colour"] ?? ""} ${t?.["lamp_mount"] ?? ""}`) ? SODIUM_CCT_K : LED_CCT_K;

/**
 * The lamps of an OSM answer. `orbit(lat, lon)` is the ground's radiance from orbit there (or undefined
 * where none was read): an untagged road is lit where it is at least `LIT_BY_ORBIT_MIN`. Counts say how many lamps each
 * rule placed and how many roads each `lit` value had.
 */
export function streetLamps(
  answer: { elements: OsmElement[] },
  orbit?: (lat: number, lon: number) => number | undefined,
): { lamps: Lamp[]; counts: Record<string, number> } {
  const lamps: Lamp[] = [];
  const counts: Record<string, number> = { observed: 0, "synthetic lit=yes": 0, "synthetic lit by orbit": 0, "roads lit=yes": 0, "roads lit=no": 0, "roads untagged": 0, "roads untagged lit by orbit": 0 };
  // Mapped lamps in a 25 m grid: a synthetic lamp is not placed within half a spacing of one.
  const cell = 25;
  const grid = new Map<string, Array<[number, number]>>();
  const gk = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const e of answer.elements) {
    if (e.type !== "node" || e.tags?.highway !== "street_lamp" || e.lat === undefined || e.lon === undefined) continue;
    const h = Number.parseFloat(e.tags.height ?? "");
    lamps.push({ lat: e.lat, lon: e.lon, heightM: Number.isFinite(h) && h > 1 && h < 40 ? h : MAPPED_LAMP.heightM, fluxLm: MAPPED_LAMP.fluxLm, cctK: sodium(e.tags), origin: "observed", rule: "highway=street_lamp" });
    counts.observed!++;
    const x = e.lon * M_PER_DEG * Math.cos((e.lat * Math.PI) / 180), y = e.lat * M_PER_DEG;
    const k = gk(x, y);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push([x, y]);
  }
  const nearMapped = (x: number, y: number, r: number) => {
    const n = Math.ceil(r / cell);
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const [px, py] of grid.get(`${cx + i},${cy + j}`) ?? []) if (Math.hypot(px - x, py - y) < r) return true;
    return false;
  };
  for (const e of answer.elements) {
    if (e.type !== "way" || !e.geometry || e.geometry.length < 2) continue;
    const cls = e.tags?.highway ?? "";
    const rule = ROAD_LAMPS[cls];
    if (!rule) continue;
    const lit = e.tags?.lit;
    let by: "lit=yes" | "lit by orbit";
    if (lit === "yes" || lit === "24/7" || lit === "automatic" || lit === "sunset-sunrise") { by = "lit=yes"; counts["roads lit=yes"]!++; }
    else if (lit !== undefined) { counts["roads lit=no"]!++; continue; }
    else {
      counts["roads untagged"]!++;
      if (!orbit) continue;
      const mid = e.geometry[e.geometry.length >> 1]!;
      if (!((orbit(mid.lat, mid.lon) ?? 0) >= LIT_BY_ORBIT_MIN)) continue;
      counts["roads untagged lit by orbit"]!++;
      by = "lit by orbit";
    }
    // A tunnel's lamps are inside it: none seen from outside.
    if (e.tags?.tunnel && e.tags.tunnel !== "no") continue;
    const cos = Math.cos((e.geometry[0]!.lat * Math.PI) / 180);
    const pts = e.geometry.map((p) => [p.lon * M_PER_DEG * cos, p.lat * M_PER_DEG] as [number, number]);
    // Lamps every spacing along the way, the first half a spacing in: a short way still gets its share.
    let next = rule.spacingM / 2, run = 0;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1]!, [bx, by2] = pts[i]!;
      const len = Math.hypot(bx - ax, by2 - ay);
      while (next <= run + len) {
        const f = (next - run) / len;
        const x = ax + f * (bx - ax), y = ay + f * (by2 - ay);
        if (!nearMapped(x, y, rule.spacingM / 2)) {
          lamps.push({ lat: y / M_PER_DEG, lon: x / (M_PER_DEG * cos), heightM: rule.heightM, fluxLm: rule.fluxLm, cctK: LED_CCT_K, origin: "synthetic", rule: `${by} ${cls} every ${rule.spacingM} m` });
          counts[`synthetic ${by}`]!++;
        }
        next += rule.spacingM;
      }
      run += len;
    }
  }
  return { lamps, counts };
}

// ── lit windows ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A use's windows: the share of its wall that is window, a lit window's luminance seen from outside, its colour, and the share lit by hour. */
export interface WindowRule {
  windowToWall: number;
  litLuminanceCdM2: number;
  cctK: number;
  /** The share of windows lit in each local hour, 0–23. */
  litByHour: readonly number[];
}

// Shares lit by local hour (synthetic): homes fill in the evening and empty after midnight; offices and shops are lit
// at dusk and a few stay lit all night (cleaning, security).
const HOME_HOURS = [0.12, 0.08, 0.06, 0.05, 0.05, 0.08, 0.15, 0.15, 0.08, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.08, 0.2, 0.35, 0.45, 0.5, 0.45, 0.35, 0.22];
const WORK_HOURS = [0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.15, 0.3, 0.5, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.55, 0.45, 0.35, 0.25, 0.18, 0.14, 0.12, 0.1];

/**
 * Windows by use (synthetic): window-to-wall ratios of the US commercial and residential building stock (CBECS and
 * typical houses, about 0.15 for a home, 0.3–0.4 for an office), a lit window's luminance from outside (an interior at
 * about 300 lx seen through glazing of 0.6–0.7 transmittance: tens of cd/m² for a home, about a hundred for an office),
 * and warm light in homes, neutral in offices.
 */
export const WINDOW_RULES: Readonly<Record<"home" | "work" | "none" | "other", WindowRule>> = Object.freeze({
  home: { windowToWall: 0.15, litLuminanceCdM2: 40, cctK: 2700, litByHour: HOME_HOURS },
  work: { windowToWall: 0.35, litLuminanceCdM2: 100, cctK: 4000, litByHour: WORK_HOURS },
  // A building of no stated use (OSM's `building=yes`, most of them) is taken for a home, the commonest building.
  other: { windowToWall: 0.15, litLuminanceCdM2: 40, cctK: 2700, litByHour: HOME_HOURS },
  none: { windowToWall: 0, litLuminanceCdM2: 0, cctK: 3000, litByHour: HOME_HOURS.map(() => 0) },
});

const HOME = new Set(["house", "residential", "apartments", "detached", "semidetached_house", "terrace", "bungalow", "dormitory", "cabin", "farm", "houseboat", "static_caravan"]);
const WORK = new Set(["commercial", "office", "retail", "hotel", "industrial", "hospital", "school", "university", "college", "civic", "government", "public", "train_station", "transportation", "supermarket", "warehouse", "kindergarten", "church", "mosque", "temple", "synagogue"]);
const NONE = new Set(["garage", "garages", "carport", "shed", "roof", "hut", "storage_tank", "silo", "bunker", "ruins", "construction", "greenhouse", "parking", "tank", "service", "toilets"]);

/** The window class of a building's use (OSM `building`/`building:use`, or Overture's class). */
export function windowClass(use: string | null | undefined): keyof typeof WINDOW_RULES {
  const u = (use ?? "").toLowerCase();
  if (HOME.has(u)) return "home";
  if (WORK.has(u)) return "work";
  if (NONE.has(u)) return "none";
  return "other";
}

/** A wall's mean emitted luminance (cd/m²) at a local hour, its colour and the rule that gave it: synthetic. */
export function windowLight(use: string | null | undefined, localHour: number): { luminanceCdM2: number; cctK: number; litShare: number; rule: string } {
  const cls = windowClass(use);
  const r = WINDOW_RULES[cls];
  const h = ((Math.floor(localHour) % 24) + 24) % 24;
  const litShare = r.litByHour[h]!;
  return { luminanceCdM2: r.windowToWall * litShare * r.litLuminanceCdM2, cctK: r.cctK, litShare, rule: `${cls} windows: ${r.windowToWall} of the wall × ${litShare} lit at ${h}:00 × ${r.litLuminanceCdM2} cd/m²` };
}

// ── the brightness from orbit ───────────────────────────────────────────────────────────────────────────────────

/** The day of VNP46A2 drawn: a gap-filled day that GIBS holds complete over the Bay Area and the Pearl River Delta. */
export const BLACK_MARBLE_DATE = "2026-10-15";

/** NASA Black Marble VNP46A2 as NASA GIBS serves it: Web Mercator tiles to zoom 8, one day's. */
export const BLACK_MARBLE = Object.freeze({
  id: "nasa-vnp46a2",
  name: "NASA Black Marble VNP46A2 (VIIRS day/night band night-time radiance, gap-filled, moon and view angle corrected), via NASA GIBS",
  licence: "NASA data: no restrictions on use; acknowledge NASA (Earthdata Data Use Guidance)",
  attribution: "NASA Black Marble (VNP46A2, Román et al. 2018), NASA GIBS",
  date: BLACK_MARBLE_DATE,
  maxZoom: 8,
  method: "radiance from GIBS's colour map (VIIRS_DayNightBand_At_Sensor_Radiance: each grey level a 0.1 to 0.6 nW/cm²/sr bin, its middle taken), less the dark floor; 38.2 and over read as 38.2",
});

/** The GIBS URL of a VNP46A2 tile (z ≤ 8). */
export function blackMarbleTileUrl(z: number, x: number, y: number): string {
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance/default/${BLACK_MARBLE_DATE}/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png`;
}

/**
 * GIBS's colour map (colormaps/v1.3/VIIRS_DayNightBand_At_Sensor_Radiance.xml, read 2026-11-07): its 180 radiance
 * bins, each one grey level (`BIN_GREY`, rising) and its lower edge in nW/cm²/sr (`BIN_FROM`); a bin ends where the
 * next begins, and the last (grey 255) is 38.2 and over.
 */
const BIN_GREY: readonly number[] = [
  7, 13, 19, 24, 29, 33, 37, 41, 45, 48, 52, 55, 58, 61, 64, 67, 69, 72, 74, 77, 79, 81, 83, 85, 87, 89, 91, 93, 95, 96,
  98, 100, 101, 103, 105, 106, 108, 109, 111, 112, 113, 115, 116, 117, 118, 120, 121, 122, 123, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135,
  136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165,
  166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192, 193, 194, 195,
  196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 219, 220, 221, 222, 223, 224, 225,
  226, 227, 228, 229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255,
];
const BIN_FROM: readonly number[] = [
  0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9,
  3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 5, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9,
  6, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7, 7.1, 7.2, 7.3, 7.4, 7.6, 7.7, 7.8, 7.9, 8.1, 8.2, 8.3, 8.5, 8.6, 8.8, 8.9, 9, 9.2, 9.3, 9.5, 9.6,
  9.8, 10, 10.1, 10.3, 10.4, 10.6, 10.8, 11, 11.1, 11.3, 11.5, 11.7, 11.8, 12, 12.2, 12.4, 12.6, 12.8, 13, 13.2, 13.4, 13.6, 13.9, 14.1, 14.3, 14.5, 14.7, 15, 15.2, 15.4,
  15.7, 15.9, 16.2, 16.4, 16.7, 16.9, 17.2, 17.5, 17.7, 18, 18.3, 18.6, 18.8, 19.1, 19.4, 19.7, 20, 20.3, 20.7, 21, 21.3, 21.6, 21.9, 22.3, 22.6, 23, 23.3, 23.7, 24, 24.4,
  24.8, 25.1, 25.5, 25.9, 26.3, 26.7, 27.1, 27.5, 27.9, 28.3, 28.8, 29.2, 29.6, 30.1, 30.5, 31, 31.5, 31.9, 32.4, 32.9, 33.4, 33.9, 34.4, 34.9, 35.5, 36, 36.5, 37.1, 37.6, 38.2,
];

/** The sea's and unlit land's own reading (airglow, noise and the sensor's stripes): under it is no light. */
export const BLACK_MARBLE_FLOOR = 0.5;

/** A VNP46A2 pixel's radiance (nW·cm⁻²·sr⁻¹) above the dark floor, from its grey level: its bin's middle; 38.2 a lower bound. */
export function blackMarbleRadiance(grey: number): number {
  // The bin whose grey is the last at or under this one (a grey between two bins' is read as the lower).
  let lo = 0, hi = BIN_GREY.length - 1;
  if (!(grey >= BIN_GREY[0]!)) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (BIN_GREY[mid]! <= grey) lo = mid;
    else hi = mid - 1;
  }
  const L = lo === BIN_GREY.length - 1 ? BIN_FROM[lo]! : (BIN_FROM[lo]! + BIN_FROM[lo + 1]!) / 2;
  return Math.max(0, L - BLACK_MARBLE_FLOOR);
}

/**
 * The luminance (cd/m²) of a ground radiance in the day/night band (nW·cm⁻²·sr⁻¹): 1 nW/cm²/sr is 10⁻⁵ W/m²/sr in the
 * band (500–900 nm), and a lumen per watt in the band of `DNB_LM_PER_W` (derived: a 3000 K LED puts about 3/4 of its
 * light in the band at 300 lm/W of light, high-pressure sodium more of it in the infrared; between the two, an
 * estimate, not a measurement). VIIRS passes at about 01:30 local time, when some lights are off: the evening's are
 * brighter than this.
 */
export const DNB_LM_PER_W = 350;
export const blackMarbleLuminance = (radiance: number) => radiance * 1e-5 * DNB_LM_PER_W;

/** Street lights switch on when the sun is this far under the horizon (photocells at about 10–35 lx): a rule. */
export const LIGHTS_ON_SUN_DEG = -2;
/** A city's lamps switch over this many degrees of the sun round `LIGHTS_ON_SUN_DEG` (photocells differ): a rule. */
export const LIGHTS_ON_SPREAD_DEG = 4;

/** The share of a city's lights on at a sun elevation (degrees): 0 by day, 1 by night, a smooth step between. */
export function lightsOnShare(sunElevationDeg: number): number {
  const t = Math.max(0, Math.min(1, (LIGHTS_ON_SUN_DEG + LIGHTS_ON_SPREAD_DEG / 2 - sunElevationDeg) / LIGHTS_ON_SPREAD_DEG));
  return t * t * (3 - 2 * t);
}

/**
 * What the orbit's radiance is worth where the lamps and windows are drawn: lumens per m² = k × radiance^γ, fitted by
 * least squares in logs over the cells that have both (each cell's drawn lumens over its area, and its mean radiance).
 * γ is how our own lights' lumens grow with the radiance VIIRS reads at 01:30 (a downtown is capped at 38.2). Cells
 * with no drawn light, or dark from orbit, are left out.
 */
export function calibrateOrbit(cells: Iterable<{ upwardLm: number; radiance: number; areaM2: number }>): { lmPerM2: number; gamma: number; cells: number } {
  const xs: number[] = [], ys: number[] = [];
  for (const c of cells) if (c.upwardLm > 0 && c.radiance > 0 && c.areaM2 > 0) { xs.push(Math.log(c.radiance)); ys.push(Math.log(c.upwardLm / c.areaM2)); }
  const n = xs.length;
  if (!n) return { lmPerM2: 0, gamma: 1, cells: 0 };
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i]! - mx) * (ys[i]! - my); sxx += (xs[i]! - mx) ** 2; }
  // Too few cells, or all of one brightness, to fit a curve: proportional.
  const gamma = n >= 10 && sxx > 1e-6 ? sxy / sxx : 1;
  return { lmPerM2: Math.exp(my - gamma * mx), gamma, cells: n };
}

/** Lumens a m² from the orbit's radiance, by a calibration. */
export const orbitLumensPerM2 = (radiance: number, cal: { lmPerM2: number; gamma: number }) => (radiance > 0 ? cal.lmPerM2 * radiance ** cal.gamma : 0);
