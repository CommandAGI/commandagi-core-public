/**
 * THE LIGHT OF AN INTERIOR — a 3D document's luminaires, its openings to the sky, the daylight outside and the camera's
 * exposure, in photometric units (`<slot name="lighting">`, docs/formats.md § a lit interior).
 *
 * A luminaire is a photometric emitter: its luminous flux (lm), its colour temperature (K) and how it spreads that
 * flux over angle (its candela distribution, the shape an IES LM-63 file states). An opening is a skylight, a
 * translucent roof panel, a window or an open door: the sky's light comes in through it. A document that places
 * another (a hall placing its high-bay luminaires) carries the placed document's lighting where the placement puts
 * it, so a luminaire is declared once, in its own file, and every placement of it lights the hall.
 *
 * Units: positions in the document's millimetres; flux in lumens; intensity in candela; illuminance in lux (lm/m²);
 * distances in an illuminance are metres (E = I·cosθ / d²). Pure: no three.js, no DOM.
 */
import { blackbodySpectrum, spectrumToXYZ, xyzToLinearSrgb } from "./spectrum";
import { exposureScale, incidentMeterScale } from "./exposure";

export type V3 = [number, number, number];

/**
 * How a luminaire spreads its flux over the angle from its aim (θ = 0 straight along it). Axially symmetric: an
 * asymmetric file is averaged over its horizontal angles.
 * - `table`: candela per 1000 lm of the luminaire at each vertical angle (the cd/klm a photometric report gives).
 * - `ies`: the text of an IES LM-63 file (`parseIes`).
 * - `cosine`: I(θ) ∝ cosⁿθ, cut off at `cutoffDeg` (a reflector's beam: n = 1 is a 120° beam, n = 2 a 90° beam).
 * - `lambertian`: cosθ over the hemisphere (a diffusing panel, a skylight's diffuser).
 */
export type LightDistribution =
  | { kind: "table"; verticalDeg: number[]; candelaPerKlm: number[] }
  | { kind: "ies"; text: string }
  | { kind: "cosine"; exponent: number; cutoffDeg?: number }
  | { kind: "lambertian" };

export interface Luminaire {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** Its luminous centre, in the document's frame. @unit mm @minItems 3 @maxItems 3 */
  at: number[];
  /** The way its beam points (default straight down, [0, 0, -1]). @minItems 3 @maxItems 3 */
  aim?: number[];
  /** The flux it emits (the luminaire's, not its LEDs'). @unit lm @minimum 0 */
  lumens: number;
  /** Its correlated colour temperature, taken as a blackbody's colour. @unit K @minimum 1000 @maximum 20000 */
  cctK: number;
  distribution: LightDistribution;
  /** Its luminous opening, width × length (its own x and y). A larger one draws softer shadows. @unit mm */
  size?: number[];
  /** The bodies of its document that are its lens: drawn at the luminance its flux gives them. */
  lens?: string[];
  /** It casts shadows (default true). */
  shadows?: boolean;
}

/** Where the sky's light comes in: a skylight, a translucent roof panel, a window, an open door. */
export interface DaylightOpening {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** Its centre. @unit mm @minItems 3 @maxItems 3 */
  at: number[];
  /** Its size along its own x and y. @unit mm @minItems 2 @maxItems 2 */
  size: number[];
  /** The way into the room (a roof light's is [0, 0, -1]). @minItems 3 @maxItems 3 */
  inward: number[];
  /** Its own x axis (default the document's x, or y when `inward` is along x). @minItems 3 @maxItems 3 */
  xAxis?: number[];
  /** The share of light it passes (a twin-wall polycarbonate ≈ 0.6, clear glass ≈ 0.8). @minimum 0 @maximum 1 */
  transmission: number;
  /** It scatters the sun (an opal panel): the sun lights the room through it as sky does, not as a beam. */
  diffusing?: boolean;
  /** The bodies of its document that are its panes or panels: drawn at the luminance of the sky through them. */
  bodies?: string[];
}

/** The light outside: the sun's direction and strength and the sky's. */
export interface Daylight {
  /** The sun's bearing, clockwise from the document's +y. @unit deg */
  sunAzimuthDeg: number;
  /** The sun's height above the horizon. @unit deg @minimum -90 @maximum 90 */
  sunElevationDeg: number;
  /** The sun's direct normal illuminance (a clear noon ≈ 90 000). @unit lx @minimum 0 */
  sunLux?: number;
  /** The sky's diffuse illuminance on a horizontal plane (overcast ≈ 10 000, clear ≈ 15 000). @unit lx @minimum 0 */
  skyLux?: number;
  /**
   * The share of the light outside that the ground sends back up (asphalt and concrete ≈ 0.2, grass ≈ 0.25, snow ≈ 0.8).
   * A wall's window passes it upward, onto the ceiling. @minimum 0 @maximum 1 @default 0.2
   */
  groundReflectance?: number;
  /**
   * What is seen through the openings: an equirectangular panorama (a ref: a path from the document's folder or an
   * address), drawn behind the room at the sky's luminance as the openings pass it. Without one the openings show
   * the sky's plain luminance.
   */
  view?: string;
  /** The bearing the panorama's centre faces, clockwise from the document's +y (as `sunAzimuthDeg`). @unit deg @default 0 */
  viewBearingDeg?: number;
}

export interface InteriorLighting {
  luminaires?: Luminaire[];
  openings?: DaylightOpening[];
  daylight?: Daylight;
  /**
   * The camera's exposure: `ev100`, or `meterLux`, the illuminance an incident meter reads (ISO 2720, C = 250), and
   * the white balance: `whiteK`, the colour temperature drawn as white (a camera's auto: the luminaires' own).
   */
  exposure?: { ev100?: number; meterLux?: number; whiteK?: number };
  /** The room's inside, which reflections are projected on and the light is solved in. @unit mm */
  bounds?: { min: number[]; max: number[] };
  /** Where the room is seen from for its reflections (default: along its middle). @unit mm */
  probes?: number[][];
  /** The floor: its top's height, and whether it mirrors what stands on it (a polished slab). */
  floor?: { z: number; reflect?: boolean };
  /** The air's haze: its extinction per metre (a clean hall ≈ 0.002, a dusty one 0.01). @minimum 0 */
  haze?: number;
  /**
   * How used the room looks, drawn over every surface as a detail layer (no body changes): `dust` settled on what faces
   * up, `grime` at the foot of what stands on the floor, `stains` on the floor, each 0 to 1, and `traffic`: the lanes
   * the wheels wear, each `[x0, y0, x1, y1, width]` (mm), darker and polished where the tyres run.
   */
  wear?: { dust?: number; grime?: number; stains?: number; traffic?: number[][] };
}

// ── distributions ───────────────────────────────────────────────────────────────────────────────────

/** An axially symmetric distribution sampled at `n` vertical angles from 0 to 180°, in cd per lumen. */
export interface SampledDistribution {
  /** cd/lm at θ_k = 180°·k/(n−1). ∫ I dΩ over the sphere = 1 lm/lm. */
  cdPerLm: Float32Array;
  /** The peak, cd/lm. */
  peak: number;
}

export const DISTRIBUTION_SAMPLES = 91;

/** The relative intensity of a distribution at θ (radians from its aim), before normalising. */
function relative(d: LightDistribution, ies: IesPhotometry | null): (theta: number) => number {
  switch (d.kind) {
    case "lambertian":
      return (t) => Math.max(0, Math.cos(t));
    case "cosine": {
      const cut = ((d.cutoffDeg ?? 90) * Math.PI) / 180;
      if (!(d.exponent >= 0)) throw new Error(`a cosine distribution's exponent must be at least 0 (it is ${d.exponent})`);
      return (t) => (t > cut ? 0 : Math.pow(Math.max(0, Math.cos(t)), d.exponent));
    }
    case "table":
      return tableLookup(d.verticalDeg, d.candelaPerKlm, "the table");
    case "ies":
      return tableLookup(ies!.verticalDeg, ies!.meanCandela, "the IES file");
  }
}

function tableLookup(deg: number[], cd: number[], what: string): (theta: number) => number {
  if (deg.length !== cd.length || deg.length < 2) throw new Error(`${what} needs as many intensities as angles, at least two (${deg.length} angles, ${cd.length} intensities)`);
  for (let k = 1; k < deg.length; k++) if (!(deg[k]! > deg[k - 1]!)) throw new Error(`${what}'s angles must rise (${deg[k - 1]}° then ${deg[k]}°)`);
  if (cd.some((v) => !(v >= 0))) throw new Error(`${what}'s intensities must be at least 0`);
  return (t) => {
    const a = (t * 180) / Math.PI;
    if (a <= deg[0]!) return cd[0]!;
    if (a >= deg[deg.length - 1]!) return deg[deg.length - 1]! >= 179.9 ? cd[cd.length - 1]! : 0;
    let k = 1;
    while (deg[k]! < a) k++;
    const f = (a - deg[k - 1]!) / (deg[k]! - deg[k - 1]!);
    return cd[k - 1]! + f * (cd[k]! - cd[k - 1]!);
  };
}

/** Sample a distribution and normalise it so the sphere's integral is one lumen per lumen. */
export function sampleDistribution(d: LightDistribution, n = DISTRIBUTION_SAMPLES): SampledDistribution {
  const ies = d.kind === "ies" ? parseIes(d.text) : null;
  const f = relative(d, ies);
  const raw = new Float64Array(n);
  for (let k = 0; k < n; k++) raw[k] = f((Math.PI * k) / (n - 1));
  // ∫ I dΩ = 2π ∫ I(θ) sinθ dθ, by the trapezium rule on a fine grid.
  let flux = 0;
  const fine = 2048;
  for (let k = 0; k < fine; k++) {
    const t0 = (Math.PI * k) / fine, t1 = (Math.PI * (k + 1)) / fine;
    flux += 0.5 * (f(t0) * Math.sin(t0) + f(t1) * Math.sin(t1)) * (t1 - t0);
  }
  flux *= 2 * Math.PI;
  if (!(flux > 0)) throw new Error("the distribution emits no light");
  const cdPerLm = new Float32Array(n);
  let peak = 0;
  for (let k = 0; k < n; k++) {
    cdPerLm[k] = raw[k]! / flux;
    peak = Math.max(peak, cdPerLm[k]!);
  }
  return { cdPerLm, peak };
}

/** The intensity (cd) of a luminaire at θ radians from its aim. */
export function candelaAt(lum: Pick<Luminaire, "lumens">, s: SampledDistribution, theta: number): number {
  const n = s.cdPerLm.length, x = Math.max(0, Math.min(1, theta / Math.PI)) * (n - 1), k = Math.min(n - 2, Math.floor(x));
  return lum.lumens * (s.cdPerLm[k]! + (x - k) * (s.cdPerLm[k + 1]! - s.cdPerLm[k]!));
}

const unit = (v: readonly number[]): V3 => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  if (!(l > 0)) throw new Error("a direction of zero length");
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

/** The mean luminance (cd/m²) of a luminaire's opening seen from straight below it: I(0) / its area. */
export function lensLuminance(lum: Luminaire, s: SampledDistribution): number {
  const [w, l] = lum.size ?? [300, 300];
  const area = (w! / 1000) * (l! / 1000);
  return area > 0 ? candelaAt(lum, s, 0) / area : 0;
}

// ── IES LM-63 ───────────────────────────────────────────────────────────────────────────────────────

export interface IesPhotometry {
  lumensPerLamp: number;
  lamps: number;
  multiplier: number;
  verticalDeg: number[];
  horizontalDeg: number[];
  /** candela[h][v], times the multiplier. */
  candela: number[][];
  /** The candela at each vertical angle, averaged over the horizontal angles. */
  meanCandela: number[];
  /** The width, length and height of its luminous opening (m; negative: round). */
  opening: [number, number, number];
}

/**
 * Read an IES LM-63 photometric file (1986, 1991, 1995, 2002 and 2019: the keyword lines, `TILT=NONE`, then the
 * numbers). Type C photometry only (the vertical angle from nadir), which every luminaire of a building is measured
 * in. A file with a TILT table, another photometric type or a count that does not match its numbers is refused.
 */
export function parseIes(text: string): IesPhotometry {
  const lines = text.replace(/\r/g, "").split("\n");
  let k = 0;
  while (k < lines.length && !/^\s*TILT\s*=/i.test(lines[k]!)) k++;
  if (k === lines.length) throw new Error("an IES file needs its TILT= line");
  const tilt = lines[k]!.split("=")[1]!.trim().toUpperCase();
  if (tilt !== "NONE") throw new Error(`an IES file with TILT=${tilt} is not read (only TILT=NONE)`);
  const nums = lines.slice(k + 1).join(" ").trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.some((v) => !Number.isFinite(v))) throw new Error("an IES file's photometric data must be numbers");
  let i = 0;
  const take = (n: number) => {
    if (i + n > nums.length) throw new Error(`an IES file ends early: it needs ${i + n} numbers after TILT, it has ${nums.length}`);
    const out = nums.slice(i, i + n);
    i += n;
    return out;
  };
  const [lamps, lumensPerLamp, multiplier, nv, nh, type, unitsType, w, l, h] = take(10) as number[];
  take(3); // ballast factor, future use, input watts
  if (type !== 1) throw new Error(`an IES file of photometric type ${type} is not read (only type C, 1)`);
  if (!(nv! >= 2 && nh! >= 1)) throw new Error(`an IES file needs at least 2 vertical and 1 horizontal angles (${nv}, ${nh})`);
  const verticalDeg = take(nv!);
  const horizontalDeg = take(nh!);
  const candela: number[][] = [];
  for (let a = 0; a < nh!; a++) candela.push(take(nv!).map((c) => c * multiplier!));
  if (i !== nums.length) throw new Error(`an IES file has ${nums.length - i} numbers after its candela values`);
  const meanCandela = verticalDeg.map((_, v) => candela.reduce((s, row) => s + row[v]!, 0) / nh!);
  const toM = unitsType === 1 ? 0.3048 : 1;
  return { lumensPerLamp: lumensPerLamp!, lamps: lamps!, multiplier: multiplier!, verticalDeg, horizontalDeg, candela, meanCandela, opening: [w! * toM, l! * toM, h! * toM] };
}

// ── colour and exposure ─────────────────────────────────────────────────────────────────────────────

const cctCache = new Map<number, V3>();
/** A blackbody's colour at `k` kelvin as linear sRGB with luminance (Y) 1. */
export function cctToLinearRgb(k: number): V3 {
  const key = Math.round(k);
  const hit = cctCache.get(key);
  if (hit) return hit;
  const xyz = spectrumToXYZ(blackbodySpectrum(key, 1, { bands: 96, nuLoHz: 3.6e14, nuHiHz: 8.4e14 }));
  const y = xyz[1];
  const rgb = xyzToLinearSrgb([xyz[0] / y, 1, xyz[2] / y]).map((v) => Math.max(0, v)) as V3;
  cctCache.set(key, rgb);
  return rgb;
}

/**
 * The factor from scene luminance (cd/m²) to the picture's linear value: the document's EV100 (a camera's setting),
 * else what an incident meter reading `meterLux` chooses (ISO 2720), else one reading the illuminance the luminaires
 * give on average over the floor (`meanLux`).
 */
export function interiorExposure(lighting: InteriorLighting, meanLux: number): number {
  const e = lighting.exposure ?? {};
  // EV100 is N²/t at ISO 100: f/1 for 2^−EV seconds is that exposure.
  if (e.ev100 !== undefined) return exposureScale({ exposureTimeS: Math.pow(2, -e.ev100), fNumber: 1, iso: 100 });
  return incidentMeterScale(Math.max(1, e.meterLux ?? meanLux));
}

// ── what a document and its placements emit ────────────────────────────────────────────────────────

/** A column-major 4×4 (three.js's order), mm. */
export type Mat4 = readonly number[];

export interface PlacedLighting {
  /** The document's lighting, and where its frame stands in the open document's. */
  lighting: InteriorLighting;
  matrix: Mat4;
  /** The placement's path (`hall/bay3/lamp`), the prefix of its luminaires' ids and of its lens bodies. */
  prefix: string;
}

const xf = (m: Mat4, p: readonly number[], w: number): V3 => [
  m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]! * w,
  m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]! * w,
  m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + m[14]! * w,
];

/** A luminaire or an opening as it stands in the open document. */
export interface ResolvedLuminaire extends Luminaire {
  at: V3;
  aim: V3;
  /** Its lens bodies by their ids in the open document (`<placement>/<body>`). */
  lens: string[];
}
export interface ResolvedOpening extends DaylightOpening {
  at: V3;
  inward: V3;
  xAxis: V3;
  bodies: string[];
}

/**
 * The open document's light, its placements' carried into its frame: every luminaire and opening, the first
 * daylight, exposure, bounds, probes, floor and haze found from the top down (the open document's own win).
 */
export function resolveLighting(all: readonly PlacedLighting[]): {
  luminaires: ResolvedLuminaire[];
  openings: ResolvedOpening[];
  lighting: InteriorLighting;
} {
  const luminaires: ResolvedLuminaire[] = [], openings: ResolvedOpening[] = [], top: InteriorLighting = {};
  for (const { lighting, matrix, prefix } of all) {
    for (const l of lighting.luminaires ?? []) {
      if (!(l.lumens >= 0)) throw new Error(`luminaire ${prefix}${l.id}: lumens must be at least 0`);
      luminaires.push({
        ...l,
        id: prefix + l.id,
        at: xf(matrix, l.at, 1),
        aim: unit(xf(matrix, l.aim ?? [0, 0, -1], 0)),
        lens: (l.lens ?? []).map((b) => prefix + b),
      });
    }
    for (const o of lighting.openings ?? []) {
      const inward = unit(xf(matrix, o.inward, 0));
      const x0 = o.xAxis ?? (Math.abs(o.inward[0]!) > 0.9 ? [0, 1, 0] : [1, 0, 0]);
      openings.push({ ...o, id: prefix + o.id, at: xf(matrix, o.at, 1), inward, xAxis: unit(xf(matrix, x0, 0)), bodies: (o.bodies ?? []).map((b) => prefix + b) });
    }
    const placed = carried(lighting, matrix);
    for (const f of ["daylight", "exposure", "bounds", "probes", "floor", "haze", "wear"] as const)
      if (top[f] === undefined && placed[f] !== undefined) (top as Record<string, unknown>)[f] = placed[f];
  }
  return { luminaires, openings, lighting: top };
}

/**
 * A placed document's places, carried into the open document's frame as its luminaires are: the room's box (the box of
 * its corners as placed), the probes, the floor's height and the lanes worn into it. Until 2026-11-24 they were taken
 * as written, in the placed document's own frame: the wet lab placed 250 mm east of a bench design's origin lit and
 * reflected a box 250 mm west of its walls, and its east wall and ceiling drew black.
 */
function carried(l: InteriorLighting, m: Mat4): InteriorLighting {
  const out: InteriorLighting = { ...l };
  if (l.bounds) {
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => xf(m, [k & 1 ? l.bounds!.max[0]! : l.bounds!.min[0]!, k & 2 ? l.bounds!.max[1]! : l.bounds!.min[1]!, k & 4 ? l.bounds!.max[2]! : l.bounds!.min[2]!], 1));
    out.bounds = { min: [0, 1, 2].map((a) => Math.min(...corners.map((c) => c[a]!))), max: [0, 1, 2].map((a) => Math.max(...corners.map((c) => c[a]!))) };
  }
  if (l.probes) out.probes = l.probes.map((p) => xf(m, p, 1));
  const z = l.floor?.z ?? 0;
  if (l.floor) out.floor = { ...l.floor, z: xf(m, [0, 0, z], 1)[2] };
  if (l.wear?.traffic) {
    const scale = Math.hypot(m[0]!, m[1]!, m[2]!);
    out.wear = { ...l.wear, traffic: l.wear.traffic.map(([x0, y0, x1, y1, w]) => { const a = xf(m, [x0!, y0!, z], 1), b = xf(m, [x1!, y1!, z], 1); return [a[0], a[1], b[0], b[1], w! * scale]; }) };
  }
  return out;
}

/** The sun's direction (unit, toward the sun) in a frame whose +y is the bearing 0 and +z is up. */
export function sunDirection(d: Daylight): V3 {
  const az = (d.sunAzimuthDeg * Math.PI) / 180, el = (d.sunElevationDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

/** The colour of the ground's light outside: lit by the sun and the sky, of pavement, stone and plants (about 5000 K). */
export const GROUND_CCT_K = 5000;

/**
 * The light an opening lets in, as the two halves of a Lambertian emitter on its pane: `down`, what travels down into
 * the room (the sky's light), and `up`, what travels up into it (the ground's, from outside). Each is a colour (linear
 * sRGB, luminance 1) times the flux (lm) of a whole Lambertian emitter of that half's luminance, so the half that goes
 * that way carries half of it. A roof light sees the whole sky and passes it all down; a wall's window sees half the
 * sky above its horizon (its illuminance skyLux / 2) and half the ground below it (the ground's reflectance of what
 * falls on it, skyLux and the sun on a horizontal plane). Until 2026-12-01 a window was one emitter of the sky's half
 * spread both ways: the light it sent up onto a ceiling was the sky's own blue at half the sky's luminance, and the
 * 1970s office's tile ceiling drew violet over a red carpet's bounce; the light it sent down onto the floor was half
 * what the sky gives.
 */
export function openingLight(o: Pick<ResolvedOpening, "inward" | "size" | "transmission" | "diffusing">, d: Daylight | undefined): { down: V3; up: V3 } {
  const sky = d?.skyLux ?? 0, sunLux = d?.sunLux ?? 0, sun = d ? sunDirection(d) : ([0, 0, 1] as V3);
  const area = (o.size[0]! / 1000) * (o.size[1]! / 1000), T = o.transmission;
  const roof = Math.abs(o.inward[2]) > 0.7;
  const skyRgb = cctToLinearRgb(6500), groundRgb = cctToLinearRgb(GROUND_CCT_K);
  // The ground's illuminance outside (lx on a horizontal plane), and its luminance's share of the sky's.
  const groundLux = (d?.groundReflectance ?? 0.2) * (sky + sunLux * Math.max(0, sun[2]));
  // An opal pane scatters the sun that falls on it both ways alike.
  const sunThrough = o.diffusing ? T * sunLux * Math.max(0, -(sun[0] * o.inward[0] + sun[1] * o.inward[1] + sun[2] * o.inward[2])) * area : 0;
  const downFlux = T * sky * area + sunThrough;
  const upFlux = roof ? 0 : T * groundLux * area + sunThrough;
  return { down: skyRgb.map((c) => c * downFlux) as V3, up: (roof ? skyRgb : groundRgb).map((c) => c * upFlux) as V3 };
}

/**
 * Why a lighting slot cannot be drawn, or null. Each problem names the field, so the editor and the SDK reader say it
 * where the file is wrong.
 */
export function lightingProblem(l: InteriorLighting): string | null {
  for (const lum of l.luminaires ?? []) {
    if (!/^[A-Za-z0-9_.-]+$/.test(lum.id ?? "")) return `a luminaire needs an id of letters, digits, _ . and - (${JSON.stringify(lum.id)})`;
    if (!Array.isArray(lum.at) || lum.at.length !== 3 || lum.at.some((v) => !Number.isFinite(v))) return `luminaire ${lum.id}: at must be [x, y, z] in mm`;
    if (!(lum.lumens >= 0)) return `luminaire ${lum.id}: lumens must be at least 0`;
    if (!(lum.cctK >= 1000 && lum.cctK <= 20000)) return `luminaire ${lum.id}: cctK must be 1000 to 20000 K (it is ${lum.cctK})`;
    try {
      sampleDistribution(lum.distribution, 19);
    } catch (e) {
      return `luminaire ${lum.id}: ${(e as Error).message}`;
    }
  }
  for (const o of l.openings ?? []) {
    if (!(o.transmission >= 0 && o.transmission <= 1)) return `opening ${o.id}: transmission must be 0 to 1`;
    if (!Array.isArray(o.size) || o.size.length !== 2 || o.size.some((v) => !(v > 0))) return `opening ${o.id}: size must be [width, length] in mm`;
  }
  const g = l.daylight?.groundReflectance;
  if (g !== undefined && !(g >= 0 && g <= 1)) return "daylight.groundReflectance must be 0 to 1";
  if (l.daylight?.view !== undefined && !(typeof l.daylight.view === "string" && l.daylight.view.trim())) return "daylight.view is a panorama's ref (a path or an address)";
  const b = l.bounds;
  if (b && (b.min.length !== 3 || b.max.length !== 3 || b.min.some((v, k) => !(v < b.max[k]!)))) return "bounds: min must be below max on every axis";
  if (l.haze !== undefined && !(l.haze >= 0)) return "haze must be at least 0";
  for (const k of ["dust", "grime", "stains"] as const) {
    const v = l.wear?.[k];
    if (v !== undefined && !(v >= 0 && v <= 1)) return `wear.${k} must be 0 to 1`;
  }
  for (const t of l.wear?.traffic ?? []) if (t.length !== 5 || t.some((v) => !Number.isFinite(v)) || !(t[4]! > 0)) return "wear.traffic: each lane is [x0, y0, x1, y1, width] in mm";
  return null;
}
