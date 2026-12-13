/**
 * THE MATRIX VIEWER AT NIGHT (docs/worlds-and-runs.md § the Matrix at night): what ./photorealGround adds to its sky,
 * its ground and its buildings when the sun is down. The rules are the offline render's (3d-core night-sky.ts, geo-core
 * night-lights.ts); this file turns them into the viewer's objects.
 *
 * - **The moon**: its place and phase for the drawn instant and place (night-sky.ts `moonPosition`: Meeus's series,
 *   within 0.011° of JPL Horizons), a disc lit by the sun (Lommel–Seeliger), its light the sun's spectrum through the
 *   same air at the moon's elevation, scaled to its illuminance (Krisciunas and Schaefer). It lights the scene as the
 *   directional light when the sun is down, and its sky (the atmosphere's model under the moon) joins the sky picture.
 * - **The stars**: the Yale Bright Star Catalogue to V 6.5 (3d-core bright-stars.ts), turned to the drawn instant on the
 *   GPU by one matrix (precession, sidereal time, latitude), each a point that carries its illuminance (V magnitude,
 *   colour from B−V) through the air (0.2 mag per air mass, V band, sea level). No refraction (under 0.6° at the
 *   horizon), no proper motion.
 * - **The natural sky** (airglow, zodiacal light, faint stars): night-sky.ts `naturalSkyLuminance`, synthetic.
 * - **The ground's lights**: NASA Black Marble VNP46A2's radiance (geo-core night-lights.ts) as each terrain tile's
 *   emission, observed; its colour a 3000 K LED's (synthetic); blended in by the sun's elevation (`lightsOnShare`).
 *   A 500 m pixel spreads a city's light evenly, over its bay and its parks too: the water's mask takes it off the water,
 *   and where the photo is vegetation it is a fifth (derived: where the light is, by the photo; the pixel's mean is not
 *   kept, so a wooded city's light is under its radiance).
 * - **Street lamps**: OSM's mapped lamps, and lamps placed along its lit roads (geo-core night-lights.ts `streetLamps`:
 *   observed where mapped, synthetic along roads), round the point looked at and ahead of the eye: each a point whose
 *   light is its intensity toward the eye over the distance squared (the fixture's near-horizontal light), dimmed by
 *   the haze. Its pool is on the street: every lit material reads the lamps' field (./nightFixtures `LampField`). A
 *   lamp outside the field keeps its pool in its point (10 % of its downward flux reflected, seen from above).
 * - **Floodlights**: a bridge's (geo-core `towerFloods`), summed by the bridges' steel and the walls (./nightFixtures).
 *   Nothing is lit by a rule of its own: a pylon, an anchorage and a cable have the light that reaches them.
 * - **Lit windows**: each wall's windows by its building's use and the local hour (`WINDOW_RULES`): the windows of its
 *   façade (./facadeMaterial, the day's grid), each lit or dark by a hash, lit as often as the hour's share; seen from
 *   far, where a window is under a pixel, the wall wears its mean. Synthetic. The hour is local mean solar time (the longitude's), not the civil clock.
 * - **The exposure** at night: the incident meter (exposure.ts) reads the light on the ground (sun's sky, moon, natural
 *   sky) but stops opening at `NIGHT_ADAPTATION_LUX`, as an eye's or a night photograph's does, so a night is darker
 *   than a day and its lights are bright (`nightMeterLux`).
 *
 * Pure enough to test: `nightMeterLux` and `localSolarHour`; the rest draws.
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { geodeticToEnu } from "@commandagi/geo-core/geodesy";
import type { TileCoord } from "@commandagi/geo-core/terrain";
import { tileCentre, tileKey } from "@commandagi/geo-core/terrain-stream";
import { BLACK_MARBLE_SOURCE, OSM_LAMPS_SOURCE, groundDoorPath, tileUv } from "@commandagi/geo-core/ground-sources";
import { BLACK_MARBLE, blackMarbleLuminance, blackMarbleRadiance, lampHorizontalIntensityCd, LED_CCT_K, lightsOnShare, streetLamps, WINDOW_RULES } from "@commandagi/geo-core/night-lights";
import { GARSTANG, blackbodyLinearSrgb, cityGlowAlong, equatorialJ2000ToEnuMatrix, glowAir, moonPosition, naturalSkyLuminance, starIlluminanceLux, bvTemperatureK, upwardIlluminance, type CatalogueStar, type GlowSource } from "@commandagi/3d-core/night-sky";
import { bandsToLinearSrgb, bandsToXyz, skyEquirect, sunIrradiance, groundIlluminanceXyz, type Atmosphere } from "@commandagi/3d-core/atmosphere";
import { xyzToLinearSrgb } from "@commandagi/3d-core/spectrum";
import { groundFetch } from "./groundConnections";
import { LampField, nightLit, type FieldLamp } from "./nightFixtures";

/**
 * The light (lx) under which the exposure stops opening: the night's floor. At 3 lx a full moon's landscape (0.2 lx)
 * is drawn four stops under a day's, dark and readable, and a quarter moon's is black under its stars; the lights in
 * the frame hold the exposure further down where there are any (./photorealGround, the night's meter). It was 10 lx
 * while lit ground glowed by itself; with the ground lit only by what reaches it, 10 lx left a shore with no lamp
 * black under a full moon. Set by eye against the night frames (docs/verification.md 2026-11-24), not measured.
 */
export const NIGHT_ADAPTATION_LUX = 3;

/** What the meter is given at night: the light on the ground, but never under the adaptation's floor (a smooth max). */
export function nightMeterLux(groundLux: number): number {
  return Math.hypot(Math.max(0, groundLux), NIGHT_ADAPTATION_LUX);
}

/** Local mean solar time at a longitude (hours, 0–24): the windows' clock where the civil zone is not known. */
export function localSolarHour(at: Date, lonDeg: number): number {
  const h = at.getUTCHours() + at.getUTCMinutes() / 60 + lonDeg / 15;
  return ((h % 24) + 24) % 24;
}

/** Stars' extinction, V magnitudes per air mass at sea level on a clear night. */
const STAR_EXTINCTION_MAG = 0.2;
/** A star's point: its side in device pixels; its light spread as a Gaussian of a quarter of that. */
const STAR_PX = 3;
/** The black body each lit thing's colour is taken from (luminance 1, linear sRGB). */
const LED = blackbodyLinearSrgb(LED_CCT_K);
const HOME_LIGHT = blackbodyLinearSrgb(WINDOW_RULES.home.cctK);
const WORK_LIGHT = blackbodyLinearSrgb(WINDOW_RULES.work.cctK);
/** The natural sky's colour: airglow's green line and the zodiacal light's sunlight average to about this (synthetic). */
const NATURAL_SKY = blackbodyLinearSrgb(5000);

/** The street's reflectance under a lamp (asphalt and concrete) and the share of a lamp's flux that falls on it. */
const STREET_ALBEDO = 0.1;
const LAMP_DOWN_SHARE = 0.9;
/** Lamp tiles held at once, and loaded at a time. */
const MAX_LAMP_TILES = 48;
/**
 * The city's glow on the sky (3d-core night-sky.ts `cityGlowAlong`: Garstang's city, single scattering): Black
 * Marble's zoom-8 tiles round the place as cells of light, 2 px a side (about 1 km) within `GLOW_NEAR_M` of the place
 * and 8 px beyond, to `GLOW_REACH_M`. The glow is counted over `GLOW_AZ` bearings and `GLOW_EL` heights and laid into
 * the sky picture between them; it is counted again when the eye has moved `GLOW_MOVE_M` or a quarter of its height.
 */
const GLOW_NEAR_M = 8_000;
const GLOW_REACH_M = 70_000;
const GLOW_AZ = 24;
const GLOW_EL = [0.5, 2, 4.5, 8, 14, 23, 38, 60, 90];
const GLOW_MOVE_M = 1_500;
const LAMP_TILES_INFLIGHT = 4;

const LAMP_VERTEX = `
uniform float pxSr;
uniform float unit;
uniform float nightOn;
uniform float fogPerMm;
uniform vec4 fieldBox;
attribute float intensity;
attribute float pool;
attribute vec3 tint;
varying vec3 vPeak;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec3 toEye = cameraPosition - world.xyz;
  float dMm = length(toEye);
  float dM = max(1.0, dMm * 0.001);
  // Toward the eye: the fixture's light near the horizontal, and its pool on the street seen from above (Lambertian).
  float up = max(0.0, toEye.z / dMm);
  // Inside the lamps' field the pool is drawn on the street itself (./nightFixtures).
  vec2 inBox = abs((world.xy * 0.001 - fieldBox.xy) * fieldBox.z);
  float pooled = fieldBox.w > 0.0 && max(inBox.x, inBox.y) < 0.5 ? 0.0 : 1.0;
  float I = intensity + pool * up * pooled;
  gl_Position = projectionMatrix * viewMatrix * world;
  gl_PointSize = ${STAR_PX.toFixed(1)};
  float sigma = ${(STAR_PX / 4).toFixed(3)};
  vPeak = tint * (nightOn * I / (dM * dM) * exp(-fogPerMm * dMm) * unit / (pxSr * 6.2831853 * sigma * sigma));
}`;

/**
 * A lamp's light on the water (docs/worlds-and-runs.md § the Matrix at night: light on water). A level sea mirrors a
 * lamp at one point, H / (H + h) of the way from the eye to it (the eye H and the lamp h over the water). A sea with
 * waves mirrors it wherever a facet is tilted to: along the line from the eye to the lamp, the tilt that is needed
 * grows from that point, and the wind's slopes (Cox and Munk 1954: a Gaussian of deviation `slope`) say how many
 * facets have it. So each lamp is drawn `GLINT_COPIES` times along that line, at tilts from −2.5 to 2.5 deviations,
 * each with the Gaussian's share of the lamp's light times the water's Fresnel reflectance (2 % seen from above, all
 * of it at a grazing view): the streak under a light on a harbour. The points stand 0.3 m over the water's level and
 * are tested against the ground's depth, so no streak is drawn on land.
 */
const GLINT_COPIES = 21;
const GLINT_STREAKS = Array.from({ length: GLINT_COPIES }, (_, k) => (2 * (k + 0.5)) / GLINT_COPIES - 1);
const GLINT_NORM = 1 / GLINT_STREAKS.reduce((s, t) => s + Math.exp(-0.5 * (2.5 * t) ** 2), 0);
const GLINT_VERTEX = `
uniform float pxSr;
uniform float unit;
uniform float nightOn;
uniform float fogPerMm;
uniform float waterZ;
uniform float slope;
attribute float intensity;
attribute vec3 tint;
attribute float streak;
varying vec3 vPeak;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec3 E = cameraPosition;
  float H = (E.z - waterZ) * 0.001, h = (world.z - waterZ) * 0.001;
  vec2 to = (world.xy - E.xy) * 0.001;
  float D = length(to);
  vPeak = vec3(0.0);
  gl_PointSize = 0.0;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (H <= 0.5 || h <= 0.2 || D < 1.0) return;
  float u0 = H / (H + h);
  float c = H / length(vec2(u0 * D, H));
  // The tilt a facet needs grows this fast along the line (per share of the way): half the two rays' turning.
  float turn = 0.5 * (D / H + D / h) * c * c;
  // Each spark is its own facet: it is moved within its spacing by its lamp's place and its own number, so that a
  // row of lamps is a field of sparks and not the row drawn again (2026-11-24: nine ghost bridges under one, and
  // then a lattice of dots where every lamp's sparks moved together).
  float own = fract(sin(dot(world.xy * 0.001, vec2(12.9898, 78.233)) + streak * 91.7) * 43758.5453) - 0.5;
  float side = fract(sin(dot(world.xy * 0.001, vec2(39.3468, 11.135)) + streak * 57.3) * 24634.6345) + fract(sin(dot(world.xy * 0.001, vec2(7.2331, 61.447)) + streak * 13.1) * 35421.921) - 1.0;
  float tilt = streak + own * ${(2 / GLINT_COPIES).toFixed(4)};
  float u = clamp(u0 + tilt * 2.5 * slope / max(turn, 1e-4), 0.01, 0.99);
  float w = exp(-0.5 * (2.5 * tilt) * (2.5 * tilt)) * ${GLINT_NORM.toFixed(5)};
  float cosI = H / length(vec2(u * D, H));
  float R = 0.02 + 0.98 * pow(1.0 - cosI, 5.0);
  float path = length(vec2(u * D, H)) + length(vec2((1.0 - u) * D, h));
  // A facet tilted across the line mirrors the lamp from beside it: at a grazing view a tilt of a moves the point
  // 2 a H (1 - u) sideways (the sum of two uniform draws stands for the slopes' Gaussian across).
  vec2 across = vec2(-to.y, to.x) / D * (side * 1.6 * slope * 2.0 * H * (1.0 - u) * 1000.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(E.xy + (world.xy - E.xy) * u + across, waterZ + 300.0, 1.0);
  gl_PointSize = ${STAR_PX.toFixed(1)};
  float sigma = ${(STAR_PX / 4).toFixed(3)};
  vPeak = tint * (nightOn * intensity * R * w / (path * path) * exp(-fogPerMm * path * 1000.0) * unit / (pxSr * 6.2831853 * sigma * sigma));
}`;

const STAR_VERTEX = `
uniform mat3 toEnu;
uniform float skyRadius;
uniform float pxSr;
uniform float unit;
uniform float extinction;
attribute float lux;
attribute vec3 tint;
varying vec3 vPeak;
void main() {
  vec3 d = toEnu * position;
  if (d.z <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  // Air mass (Rozenberg's form: finite at the horizon), and the V band's extinction through it.
  float X = 1.0 / (d.z + 0.025 * exp(-11.0 * d.z));
  float T = pow(10.0, -0.4 * extinction * X);
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + d * skyRadius, 1.0);
  gl_Position.z = 0.0;
  gl_PointSize = ${STAR_PX.toFixed(1)};
  // The point's peak radiance: its illuminance over a pixel's solid angle, spread as a Gaussian (σ a quarter of the point).
  float sigma = ${(STAR_PX / 4).toFixed(3)};
  vPeak = tint * lux * T * unit / (pxSr * 6.2831853 * sigma * sigma);
}`;
const STAR_FRAGMENT = `
#include <common>
varying vec3 vPeak;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * ${STAR_PX.toFixed(1)};
  float sigma = ${(STAR_PX / 4).toFixed(3)};
  gl_FragColor = vec4(vPeak * exp(-dot(p, p) / (2.0 * sigma * sigma)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const MOON_VERTEX = `
uniform vec3 moonDir;
uniform vec3 moonE1;
uniform vec3 moonE2;
uniform float moonSize;
uniform float skyRadius;
varying vec2 vDisc;
void main() {
  vDisc = position.xy * 1.1;
  vec3 at = moonDir + (moonE1 * vDisc.x + moonE2 * vDisc.y) * moonSize;
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + at * skyRadius, 1.0);
  gl_Position.z = 0.0;
}`;
const MOON_FRAGMENT = `
#include <common>
uniform vec3 moonDir;
uniform vec3 moonE1;
uniform vec3 moonE2;
uniform vec3 sunDir;
uniform vec3 moonRadiance;
varying vec2 vDisc;
void main() {
  float q = 1.0 - dot(vDisc, vDisc);
  if (q <= 0.0) discard;
  float z = sqrt(q);
  // The surface normal there (facing the eye); lit where it faces the sun: Lommel–Seeliger's mu0 / (mu0 + mu).
  vec3 n = vDisc.x * moonE1 + vDisc.y * moonE2 - z * moonDir;
  float mu0 = dot(n, sunDir);
  float s = mu0 > 0.0 ? mu0 / (mu0 + z) : 0.0;
  gl_FragColor = vec4(moonRadiance * s, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

type LightsTile = { state: "loading" | "ready" | "failed"; texture?: THREE.DataTexture; radiance?: Float32Array; size?: number; done: Promise<void>; waiting: Array<(t: THREE.DataTexture) => void> };
type LampTile = { state: "loading" | "ready" | "failed"; points?: THREE.Points; glints?: THREE.Points; counts?: Record<string, number>; provenance?: unknown; usedAt: number };

export class NightLayer {
  readonly group = new THREE.Group();
  /** Shared by every lit ground tile and wall: the share of lights on, and the windows' lit shares at the local hour. */
  readonly uniforms = {
    nightOn: { value: 0 },
    nightUnit: { value: 0 },
    nightGroundColour: { value: new THREE.Color().setRGB(LED[0], LED[1], LED[2], THREE.LinearSRGBColorSpace) },
    homeWindows: { value: 0 },
    workWindows: { value: 0 },
    homeColour: { value: new THREE.Color().setRGB(HOME_LIGHT[0], HOME_LIGHT[1], HOME_LIGHT[2], THREE.LinearSRGBColorSpace) },
    workColour: { value: new THREE.Color().setRGB(WORK_LIGHT[0], WORK_LIGHT[1], WORK_LIGHT[2], THREE.LinearSRGBColorSpace) },
  };
  /** The points of light (the lamps and their glints, the stars, the moon's disc): a meter that draws the frame small hides them. */
  get points(): THREE.Object3D[] {
    return [this.lampGroup, this.moon, ...(this.stars ? [this.stars] : [])];
  }
  /** The lamps' pools and the floodlights, as every lit material reads them (./nightFixtures). */
  readonly fixtures: LampField;
  private readonly glintMaterial: THREE.ShaderMaterial;
  /** The lamps of the bridges drawn from their dimensions (./photorealGround), and their light on the water. */
  private bridgeLamps: THREE.Points[] = [];
  private readonly starMaterial: THREE.ShaderMaterial;
  private stars: THREE.Points | null = null;
  private starCount = 0;
  private starsFailed: string | null = null;
  private readonly moonMaterial: THREE.ShaderMaterial;
  private readonly moon: THREE.Mesh;
  private readonly lights = new Map<string, LightsTile>();
  /** The city's light as cells in the scene's frame (m east and north of its origin), once Black Marble's tiles round it came. */
  private glowSources: GlowSource[] | null = null;
  private glowAsked = false;
  /** The glow last counted (`GLOW_AZ` × `GLOW_EL`, cd/m², linear sRGB), and the eye it was counted for. */
  private glowHeld: { at: [number, number, number]; L: Float32Array } | null = null;
  /** The eye's place in the scene's frame (m east and north), set each frame. */
  private eyeXY: [number, number] = [0, 0];
  /** Called when the glow's cells have come: the sky is drawn again with them. */
  onGlow: (() => void) | null = null;
  private readonly lampTiles = new Map<string, LampTile>();
  private readonly lampGroup = new THREE.Group();
  private readonly lampMaterial: THREE.ShaderMaterial;
  private readonly blank = new THREE.DataTexture(new Uint16Array([0]), 1, 1, THREE.RedFormat, THREE.HalfFloatType);
  private statsNow: Record<string, unknown> = {};
  private disposed = false;

  constructor(
    private readonly geo: GeoReference,
    /** The scene's light unit (a radiance of 1 is this many cd/m² over 1000: ./photorealGround LIGHT_UNIT). */
    private readonly unit: number,
  ) {
    this.group.name = "night";
    // Three orders by the nearest group's renderOrder: the sky's (-2, ./photorealGround), so the stars and the moon are
    // drawn after the sky and before the terrain (-1), which covers them. At 0 they were drawn over the ground.
    this.group.renderOrder = -2;
    this.uniforms.nightUnit.value = unit;
    this.fixtures = new LampField(unit);
    this.blank.needsUpdate = true;
    const common = { depthWrite: false, depthTest: false, toneMapped: true, transparent: false } as const;
    this.starMaterial = new THREE.ShaderMaterial({
      uniforms: { toEnu: { value: new THREE.Matrix3() }, skyRadius: { value: 1 }, pxSr: { value: 1 }, unit: { value: unit }, extinction: { value: STAR_EXTINCTION_MAG } },
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      blending: THREE.AdditiveBlending,
      ...common,
    });
    this.moonMaterial = new THREE.ShaderMaterial({
      uniforms: {
        moonDir: { value: new THREE.Vector3(0, 0, -1) },
        moonE1: { value: new THREE.Vector3(1, 0, 0) },
        moonE2: { value: new THREE.Vector3(0, 0, 1) },
        moonSize: { value: 0.0045 },
        sunDir: { value: new THREE.Vector3(0, 0, -1) },
        moonRadiance: { value: new THREE.Vector3() },
        skyRadius: { value: 1 },
      },
      vertexShader: MOON_VERTEX,
      fragmentShader: MOON_FRAGMENT,
      // The disc's quad faces away from the eye (its normal is the moon's direction): with one side drawn it was
      // culled, and the moon was never seen (found 2026-11-24).
      side: THREE.DoubleSide,
      ...common,
    });
    this.lampMaterial = new THREE.ShaderMaterial({
      uniforms: { pxSr: this.starMaterial.uniforms.pxSr!, unit: { value: unit }, nightOn: this.uniforms.nightOn, fogPerMm: { value: 0 }, fieldBox: this.fixtures.uniforms.nightLampBox },
      vertexShader: LAMP_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      transparent: false,
      toneMapped: true,
    });
    this.glintMaterial = new THREE.ShaderMaterial({
      uniforms: { pxSr: this.starMaterial.uniforms.pxSr!, unit: { value: unit }, nightOn: this.uniforms.nightOn, fogPerMm: this.lampMaterial.uniforms.fogPerMm!, waterZ: { value: 0 }, slope: { value: 0.12 } },
      vertexShader: GLINT_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      transparent: false,
      toneMapped: true,
    });
    // Drawn after the terrain and the buildings (their own groups' orders, -1 and 0), and tested against their depth.
    this.lampGroup.name = "street lamps";
    this.lampGroup.renderOrder = 5;
    this.group.add(this.lampGroup);
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.moonMaterial);
    // After the sky (-1), before everything else: the ground and the buildings cover them.
    this.moon.renderOrder = -0.8;
    this.moon.frustumCulled = false;
    this.moon.visible = false;
    this.group.add(this.moon);
    void this.loadStars();
  }

  private async loadStars(): Promise<void> {
    try {
      const { brightStars } = await import("@commandagi/3d-core/bright-stars");
      if (this.disposed) return;
      const stars: CatalogueStar[] = brightStars();
      const pos = new Float32Array(stars.length * 3), lux = new Float32Array(stars.length), tint = new Float32Array(stars.length * 3);
      const colours = new Map<number, [number, number, number]>();
      stars.forEach((s, i) => {
        const ra = (s.raDeg * Math.PI) / 180, dec = (s.decDeg * Math.PI) / 180;
        pos.set([Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)], i * 3);
        lux[i] = starIlluminanceLux(s.v);
        const key = Math.round(s.bv * 20);
        if (!colours.has(key)) colours.set(key, blackbodyLinearSrgb(bvTemperatureK(key / 20)));
        tint.set(colours.get(key)!, i * 3);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("lux", new THREE.BufferAttribute(lux, 1));
      g.setAttribute("tint", new THREE.BufferAttribute(tint, 3));
      this.stars = new THREE.Points(g, this.starMaterial);
      this.stars.frustumCulled = false;
      this.stars.renderOrder = -0.9;
      this.starCount = stars.length;
      this.group.add(this.stars);
    } catch (e) {
      this.starsFailed = String((e as Error)?.message ?? e);
    }
  }

  /**
   * The night's part of the sky at an instant: the moon's sky and the natural sky added to `sky` (skyEquirect's
   * picture, cd/m²), the stars turned and the moon placed. Answers the moon's beam at the eye (linear sRGB, lux), its
   * direction, and the light the night adds on level ground (lux).
   */
  placeSky(at: Date, sunEnu: readonly number[], sunElevationDeg: number, atm: Atmosphere, eyeAltM: number, sky: Float32Array, width: number, height: number): { moonBeam: number[]; moonDir: number[]; groundLux: number; cityUp: ((heightM: number) => number[]) | null } {
    const o = this.geo.origin;
    const eye = { latDeg: o.latDeg, lonDeg: o.lonDeg, elevationM: Math.max(0, eyeAltM) };
    const m = moonPosition(eye, at, sunEnu);
    const toEnu = equatorialJ2000ToEnuMatrix(eye, at);
    this.starMaterial.uniforms.toEnu!.value.set(...(toEnu as [number, number, number, number, number, number, number, number, number]));
    // The moon's light: the sun's spectrum through the same air along the moon's direction, at the moon's illuminance.
    const up = m.directionEnu[2] > -0.01;
    const top = bandsToXyz(atm, sunIrradiance(atm, 100_000, [0, 0, 1]))[1];
    const k = up && top > 0 ? m.illuminanceLux / top : 0;
    const moonBeam = up ? bandsToLinearSrgb(atm, sunIrradiance(atm, eyeAltM, m.directionEnu)).map((c) => Math.max(0, c) * k) : [0, 0, 0];
    let groundLux = 0;
    if (k > 0) {
      const moonSky = skyEquirect(atm, eyeAltM, m.directionEnu, width, height, { steps: 24 });
      for (let i = 0; i < sky.length; i++) sky[i]! += moonSky[i]! * k;
      groundLux += xyzToLinearSrgb(groundIlluminanceXyz(atm, eyeAltM, m.directionEnu, 8, { steps: 24 })).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i]!, 0) * k;
    }
    // The natural sky over the upper half (rows bottom-up: row j looks at elevation ((j + ½)/h − ½)·π).
    for (let j = height >> 1; j < height; j++) {
      const L = naturalSkyLuminance((((j + 0.5) / height) - 0.5) * Math.PI);
      for (let i = 0; i < width; i++) for (let c = 0; c < 3; c++) sky[(j * width + i) * 3 + c]! += L * NATURAL_SKY[c]!;
    }
    // Its light on level ground: π × the zenith's luminance is a fair bound for a sky this even.
    groundLux += Math.PI * naturalSkyLuminance(Math.PI / 2);
    // The disc: its luminance where the sun lights it straight on, so the lit disc carries the beam's illuminance.
    const d = m.directionEnu;
    const h = Math.hypot(d[0], d[1]) || 1;
    const e1 = [-d[1] / h, d[0] / h, 0];
    const e2 = [d[1] * e1[2]! - d[2] * e1[1]!, d[2] * e1[0]! - d[0] * e1[2]!, d[0] * e1[1]! - d[1] * e1[0]!];
    const r = (m.angularRadiusDeg * Math.PI) / 180;
    let integral = 0;
    const N = 48;
    for (let a = 0; a < N; a++)
      for (let b = 0; b < N; b++) {
        const u = ((a + 0.5) / N) * 2 - 1, w = ((b + 0.5) / N) * 2 - 1, q = 1 - u * u - w * w;
        if (q <= 0) continue;
        const z = Math.sqrt(q);
        const n = [0, 1, 2].map((c) => u * e1[c]! + w * e2[c]! - z * d[c]!);
        const mu0 = n[0]! * sunEnu[0]! + n[1]! * sunEnu[1]! + n[2]! * sunEnu[2]!;
        if (mu0 > 0) integral += (mu0 / (mu0 + z)) * (2 / N) ** 2 * r * r;
      }
    const mu = this.moonMaterial.uniforms;
    mu.moonDir!.value.set(d[0], d[1], d[2]);
    mu.moonE1!.value.set(e1[0]!, e1[1]!, e1[2]!);
    mu.moonE2!.value.set(e2[0]!, e2[1]!, e2[2]!);
    mu.moonSize!.value = Math.tan(r);
    mu.sunDir!.value.set(sunEnu[0]!, sunEnu[1]!, sunEnu[2]!);
    mu.moonRadiance!.value.set(...(moonBeam.map((c) => (integral > 0 ? (c / integral) * this.unit : 0)) as [number, number, number]));
    this.moon.visible = up && integral > 0;
    // The lights: on by the sun's elevation; the windows by the local hour.
    const on = lightsOnShare(sunElevationDeg);
    const glow = this.cityGlow(atm, eyeAltM, on, sky, width, height);
    const hour = Math.floor(localSolarHour(at, o.lonDeg));
    const lit = (rule: (typeof WINDOW_RULES)["home"]) => rule.windowToWall * rule.litByHour[hour]! * rule.litLuminanceCdM2;
    this.uniforms.nightOn.value = on;
    this.uniforms.homeWindows.value = lit(WINDOW_RULES.home) * on;
    this.uniforms.workWindows.value = lit(WINDOW_RULES.work) * on;
    this.statsNow = {
      moon: {
        model: "Meeus ch. 47 (3d-core night-sky.ts; within 0.011° of JPL Horizons)",
        azimuthDeg: round(m.azimuthDeg, 2),
        elevationDeg: round(m.elevationDeg, 2),
        illuminatedFraction: round(m.illuminatedFraction, 4),
        phaseAngleDeg: round(m.phaseAngleDeg, 2),
        illuminanceLuxAboveAir: round(m.illuminanceLux, 4),
        beamLux: round(0.2126 * moonBeam[0]! + 0.7152 * moonBeam[1]! + 0.0722 * moonBeam[2]!, 5),
        drawn: this.moon.visible,
      },
      stars: this.starsFailed ? `not drawn: ${this.starsFailed}` : { catalogue: "Yale Bright Star Catalogue, 5th ed. (Hoffleit and Warren 1991; NASA HEASARC bsc5p, public)", count: this.starCount, extinctionMagPerAirMass: STAR_EXTINCTION_MAG },
      naturalSky: "21.8 V mag/arcsec² at the zenith, van Rhijn toward the horizon (synthetic: a typical night, not this one)",
      lights: { on: round(on, 3), rule: "lightsOnShare: photocells at a sun of −2° ± 2° (synthetic)", groundSource: BLACK_MARBLE.name, groundDate: BLACK_MARBLE.date, groundColour: `${LED_CCT_K} K LED (synthetic)`, groundTiles: [...this.lights.values()].filter((t) => t.state === "ready").length },
      glow: glow ? { model: "Garstang's city, single scattering (3d-core night-sky.ts cityGlowAlong) over Black Marble's cells", cells: glow.cells, zenithCdM2: round(glow.zenithCdM2, 5), brightestCdM2: round(glow.brightestCdM2, 5) } : on > 0 ? "not drawn yet: Black Marble's tiles round the place have not come" : "none: the lights are off",
      lamps: this.lampStats(),
      fixtures: this.fixtures.stats(),
      windows: { localSolarHour: hour, homeCdM2: round(this.uniforms.homeWindows.value, 3), workCdM2: round(this.uniforms.workWindows.value, 3), rule: "geo-core night-lights.ts WINDOW_RULES by use and local mean solar time (synthetic)" },
      exposure: `the meter reads the light on the ground but no less than ${NIGHT_ADAPTATION_LUX} lx (the night's floor, set by eye); the lights in the frame hold it further down`,
    };
    return { moonBeam, moonDir: d, groundLux, cityUp: glow?.up ?? null };
  }

  /** The water's level in the scene (m over its origin) and the wind over it (m/s): where and how wide a lamp's streak on the water is. */
  setWater(levelM: number, windMps: number): void {
    this.glintMaterial.uniforms.waterZ!.value = levelM * 1000;
    // Cox and Munk's slopes: a variance of 0.003 + 0.00512 U.
    this.glintMaterial.uniforms.slope!.value = Math.sqrt(0.003 + 0.00512 * Math.max(0, windMps));
  }

  /** Lamps as points, and each one's streak on the water: positions in mm about `origin` (m), intensities in cd, tints linear. */
  private lampPoints(origin: readonly number[], pos: Float32Array, intensity: Float32Array, pool: Float32Array, tint: Float32Array): THREE.Points[] {
    const n = intensity.length;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("intensity", new THREE.BufferAttribute(intensity, 1));
    g.setAttribute("pool", new THREE.BufferAttribute(pool, 1));
    g.setAttribute("tint", new THREE.BufferAttribute(tint, 3));
    const gp = new Float32Array(n * GLINT_COPIES * 3), gi = new Float32Array(n * GLINT_COPIES), gt = new Float32Array(n * GLINT_COPIES * 3), gs = new Float32Array(n * GLINT_COPIES);
    for (let i = 0; i < n; i++) for (let k = 0; k < GLINT_COPIES; k++) {
      const o = i * GLINT_COPIES + k;
      gp.set(pos.subarray(i * 3, i * 3 + 3), o * 3);
      gt.set(tint.subarray(i * 3, i * 3 + 3), o * 3);
      gi[o] = intensity[i]!;
      gs[o] = GLINT_STREAKS[k]!;
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute("position", new THREE.BufferAttribute(gp, 3));
    gg.setAttribute("intensity", new THREE.BufferAttribute(gi, 1));
    gg.setAttribute("tint", new THREE.BufferAttribute(gt, 3));
    gg.setAttribute("streak", new THREE.BufferAttribute(gs, 1));
    const out = [new THREE.Points(g, this.lampMaterial), new THREE.Points(gg, this.glintMaterial)];
    for (const p of out) {
      p.position.set(origin[0]! * 1000, origin[1]! * 1000, origin[2]! * 1000);
      p.frustumCulled = false;
      this.lampGroup.add(p);
    }
    return out;
  }

  /**
   * The bridges' lamps (./photorealGround: geo-core bridge-models.ts): each at a place of the scene (m) with its
   * intensity toward the eye (cd), its colour temperature and its height over the roadway it lights (m).
   */
  setBridgeLamps(lamps: ReadonlyArray<{ at: readonly number[]; cd: number; cctK: number; overM: number }>): void {
    for (const p of this.bridgeLamps) (this.lampGroup.remove(p), p.geometry.dispose());
    this.bridgeLamps = [];
    this.fixtures.setLamps("bridges", null);
    if (!lamps.length) return;
    const pos = new Float32Array(lamps.length * 3), intensity = new Float32Array(lamps.length), tint = new Float32Array(lamps.length * 3);
    const field: FieldLamp[] = [];
    lamps.forEach((l, i) => {
      pos.set([l.at[0]! * 1000, l.at[1]! * 1000, l.at[2]! * 1000], i * 3);
      intensity[i] = l.cd;
      const t = blackbodyLinearSrgb(l.cctK);
      tint.set(t, i * 3);
      // A lamp over a roadway (not one strung on a cable) lights it: its flux is the one whose near-horizontal light is `cd`.
      if (l.overM > 0) field.push({ at: [l.at[0]!, l.at[1]!, l.at[2]!], heightM: l.overM, fluxLm: (LAMP_DOWN_SHARE * l.cd) / lampHorizontalIntensityCd(1), tint: t });
    });
    this.bridgeLamps = this.lampPoints([0, 0, 0], pos, intensity, new Float32Array(lamps.length), tint);
    this.fixtures.setLamps("bridges", field);
  }

  /** The bridges' floodlights, in the scene's frame (m). */
  setFloods(floods: ReadonlyArray<{ at: readonly number[]; toward: readonly number[]; cd: number; beamRad: number; cctK: number }>): void {
    this.fixtures.setFloods(floods.map((f) => ({ at: f.at, toward: f.toward, cd: f.cd, beamRad: f.beamRad, tint: blackbodyLinearSrgb(f.cctK) })));
  }

  /** The quality step's night (./qualitySteps): the lamps' picture's side, and whether their sparks on the water are drawn. */
  setQuality(lampFieldPx: number, sparks: boolean): void {
    this.fixtures.setSize(lampFieldPx);
    this.glintMaterial.visible = sparks;
  }

  /** A lit material that takes the night's fixtures: the lamps' pools, and with `floods` the floodlights (./nightFixtures `nightLit`). */
  lit<M extends THREE.Material>(m: M, floods = false, underDeck = false): M {
    return nightLit(m, this.fixtures.uniforms, { floods, underDeck });
  }

  /**
   * The street lamps of these zoom-15 tiles (nearest first), at night only; tiles not asked for are let go, the oldest
   * first, past `MAX_LAMP_TILES`. `heightAt` is the terrain's height (m) where it is loaded.
   */
  selectLamps(tiles: readonly TileCoord[], heightAt: (latDeg: number, lonDeg: number) => number | undefined, now: number): void {
    if (this.uniforms.nightOn.value <= 0) return;
    let inflight = [...this.lampTiles.values()].filter((t) => t.state === "loading").length;
    for (const t of tiles) {
      const key = tileKey(t);
      const have = this.lampTiles.get(key);
      if (have) {
        have.usedAt = now;
        continue;
      }
      if (inflight >= LAMP_TILES_INFLIGHT) break;
      inflight++;
      const tile: LampTile = { state: "loading", usedAt: now };
      this.lampTiles.set(key, tile);
      void this.lampTile(t, tile, heightAt);
    }
    if (this.lampTiles.size > MAX_LAMP_TILES) {
      const old = [...this.lampTiles].filter(([, t]) => t.state !== "loading").sort((a, b) => a[1].usedAt - b[1].usedAt);
      for (const [k, t] of old.slice(0, this.lampTiles.size - MAX_LAMP_TILES)) {
        if (t.points) this.lampGroup.remove(t.points), t.points.geometry.dispose();
        if (t.glints) this.lampGroup.remove(t.glints), t.glints.geometry.dispose();
        this.fixtures.setLamps(k, null);
        this.lampTiles.delete(k);
      }
    }
  }

  private async lampTile(t: TileCoord, tile: LampTile, heightAt: (latDeg: number, lonDeg: number) => number | undefined): Promise<void> {
    try {
      const res = await groundFetch("features", groundDoorPath(OSM_LAMPS_SOURCE, tileKey(t)));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const answer = (await res.json()) as { elements: never[]; provenance?: unknown };
      // An untagged road is lit where the ground is bright from orbit: wait for its Black Marble tile.
      const z = BLACK_MARBLE_SOURCE.maxZoom, shift = t.z - z;
      const key = `${z}/${t.x >> shift}/${t.y >> shift}`;
      await this.lightsTileDone(key);
      const orbit = (lat: number, lon: number) => this.radianceAt(key, lat, lon);
      const { lamps, counts } = streetLamps(answer, orbit);
      if (this.disposed) return;
      const centre = tileCentre(t);
      const origin = geodeticToEnu({ ...centre, heightM: 0 }, this.geo.origin);
      const pos = new Float32Array(lamps.length * 3), intensity = new Float32Array(lamps.length), pool = new Float32Array(lamps.length), tint = new Float32Array(lamps.length * 3);
      let placed = 0;
      const field: FieldLamp[] = [];
      for (const l of lamps) {
        const ground = heightAt(l.lat, l.lon);
        if (ground === undefined) continue;
        const q = geodeticToEnu({ latDeg: l.lat, lonDeg: l.lon, heightM: ground + l.heightM }, this.geo.origin);
        pos.set([(q[0] - origin[0]) * 1000, (q[1] - origin[1]) * 1000, (q[2] - origin[2]) * 1000], placed * 3);
        intensity[placed] = lampHorizontalIntensityCd(l.fluxLm);
        pool[placed] = (STREET_ALBEDO * LAMP_DOWN_SHARE * l.fluxLm) / Math.PI;
        const colour = blackbodyLinearSrgb(l.cctK);
        tint.set(colour, placed * 3);
        field.push({ at: [q[0], q[1], q[2]], heightM: l.heightM, fluxLm: LAMP_DOWN_SHARE * l.fluxLm, tint: colour });
        placed++;
      }
      // The tile's box in the scene's frame: where these are all the lamps there are.
      const n2 = 2 ** t.z, latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n2))) * 180) / Math.PI, lonOf = (x: number) => (x / n2) * 360 - 180;
      const sw = geodeticToEnu({ latDeg: latOf(t.y + 1), lonDeg: lonOf(t.x), heightM: 0 }, this.geo.origin), ne = geodeticToEnu({ latDeg: latOf(t.y), lonDeg: lonOf(t.x + 1), heightM: 0 }, this.geo.origin);
      this.fixtures.setLamps(tileKey(t), field, [sw[0], sw[1], ne[0], ne[1]]);
      const [points, glints] = this.lampPoints(origin, pos.slice(0, placed * 3), intensity.slice(0, placed), pool.slice(0, placed), tint.slice(0, placed * 3)) as [THREE.Points, THREE.Points];
      Object.assign(tile, { state: "ready", points, glints, counts: { ...counts, placed, unplaced: lamps.length - placed }, provenance: answer.provenance ?? null });
    } catch {
      tile.state = "failed";
    }
  }

  /** The radiance (nW/cm²/sr) of a Black Marble tile at a place, or undefined where it is not read. */
  private radianceAt(key: string, lat: number, lon: number): number | undefined {
    const t = this.lights.get(key);
    if (!t?.radiance || !t.size) return undefined;
    const [z, x, y] = key.split("/").map(Number) as [number, number, number];
    const [u, v] = tileUv({ z, x, y }, lat, lon);
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return undefined;
    return t.radiance[Math.floor(v * t.size) * t.size + Math.floor(u * t.size)];
  }

  /** The haze's extinction (per mm: the scene's fog density), so the lamps fade with the ground behind them. */
  setHaze(perMm: number): void {
    this.lampMaterial.uniforms.fogPerMm!.value = perMm;
  }

  /** Once a frame: the sky's radius and a pixel's solid angle, for the points' light. */
  frame(camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer, look: readonly [number, number, number]): void {
    const radius = camera.far * 0.85;
    this.starMaterial.uniforms.skyRadius!.value = radius;
    this.moonMaterial.uniforms.skyRadius!.value = radius;
    const px = renderer.getDrawingBufferSize(new THREE.Vector2()).y;
    const side = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, px);
    this.starMaterial.uniforms.pxSr!.value = side * side;
    if (this.stars) this.stars.visible = this.uniforms.nightOn.value > 0 || this.moon.visible;
    this.lampGroup.visible = this.uniforms.nightOn.value > 0;
    this.fixtures.update(renderer, this.uniforms.nightOn.value, look);
    this.eyeXY = [camera.position.x / 1000, camera.position.y / 1000];
  }

  /** Black Marble's zoom-8 tiles within reach of the place, as cells of light; asked once, when the lights first come on. */
  private async loadGlow(): Promise<void> {
    const o = this.geo.origin, z = BLACK_MARBLE.maxZoom, n = 2 ** z;
    const tx = ((o.lonDeg + 180) / 360) * n, latR = (o.latDeg * Math.PI) / 180;
    const ty = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
    const tileM = (40_075_017 * Math.cos(latR)) / n, reach = GLOW_REACH_M / tileM;
    const keys: string[] = [];
    for (let y = Math.floor(ty - reach); y <= Math.floor(ty + reach); y++) for (let x = Math.floor(tx - reach); x <= Math.floor(tx + reach); x++) if (y >= 0 && y < n) keys.push(`${z}/${((x % n) + n) % n}/${y}`);
    await Promise.all(keys.map((k) => this.lightsTileDone(k)));
    if (this.disposed) return;
    const sources: GlowSource[] = [];
    const total = 1 / (GARSTANG.G * (1 - GARSTANG.F) + GARSTANG.F);
    for (const key of keys) {
      const t = this.lights.get(key);
      if (!t?.radiance || !t.size) continue;
      const [, x, y] = key.split("/").map(Number) as [number, number, number];
      const pxM = tileM / t.size;
      const cell = (i0: number, j0: number, side: number): void => {
        // The cell's centre in the scene's frame.
        const u = (i0 + side / 2) / t.size!, v = (j0 + side / 2) / t.size!;
        const lon = ((x + u) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v)) / n))) * 180) / Math.PI;
        const p = geodeticToEnu({ latDeg: lat, lonDeg: lon, heightM: 0 }, o);
        const d = Math.hypot(p[0], p[1]);
        if (d > GLOW_REACH_M) return;
        if (side > 2 && d < GLOW_NEAR_M + side * pxM) {
          for (let b = 0; b < side; b += 2) for (let a = 0; a < side; a += 2) cell(i0 + a, j0 + b, 2);
          return;
        }
        let L = 0;
        for (let b = 0; b < side; b++) for (let a = 0; a < side; a++) L += blackMarbleLuminance(t.radiance![(j0 + b) * t.size! + i0 + a]!);
        if (L <= 0) return;
        // A Lambertian ground of luminance L sends π L lumens up from each m²; Garstang's city sends up G(1 − F) + F of its light.
        sources.push({ x: p[0], y: p[1], z: 0, lumens: Math.PI * L * pxM * pxM * total, colour: LED });
      };
      for (let j = 0; j < t.size; j += 8) for (let i = 0; i < t.size; i += 8) cell(i, j, 8);
    }
    this.glowSources = sources;
    this.glowHeld = null;
    this.onGlow?.();
  }

  /**
   * The city's glow added to the sky picture's upper half (cd/m²) for an eye at `eyeAltM`, times `on` (the lights'
   * share); and the light the city sends up onto a level plane at a height over the eye (lux, linear sRGB).
   */
  private cityGlow(atm: Atmosphere, eyeAltM: number, on: number, sky: Float32Array, width: number, height: number): { zenithCdM2: number; brightestCdM2: number; cells: number; up: (heightM: number) => number[] } | null {
    if (on <= 0) return null;
    if (!this.glowAsked) {
      this.glowAsked = true;
      void this.loadGlow();
    }
    const all = this.glowSources;
    if (!all?.length) return null;
    const air = glowAir(atm), [ex, ey] = this.eyeXY;
    // The cells about the eye.
    const sources = all.map((s) => ({ ...s, x: s.x - ex, y: s.y - ey }));
    const held = this.glowHeld;
    if (!held || Math.hypot(held.at[0] - ex, held.at[1] - ey) > GLOW_MOVE_M || Math.abs(held.at[2] - eyeAltM) > Math.max(100, 0.25 * held.at[2])) {
      const L = new Float32Array(GLOW_AZ * GLOW_EL.length * 3);
      for (let e = 0; e < GLOW_EL.length; e++) {
        const el = (GLOW_EL[e]! * Math.PI) / 180, ce = Math.cos(el), se = Math.sin(el);
        for (let a = 0; a < GLOW_AZ; a++) {
          const az = (2 * Math.PI * a) / GLOW_AZ;
          const g = cityGlowAlong(air, eyeAltM, [ce * Math.cos(az), ce * Math.sin(az), se], sources, [150_000], 16)[0]!;
          L.set(g, (e * GLOW_AZ + a) * 3);
        }
      }
      this.glowHeld = { at: [ex, ey, eyeAltM], L };
    }
    const L = this.glowHeld!.L;
    let brightest = 0;
    for (let j = height >> 1; j < height; j++) {
      const elDeg = (((j + 0.5) / height - 0.5) * 180);
      let e = 0;
      while (e < GLOW_EL.length - 2 && GLOW_EL[e + 1]! < elDeg) e++;
      const fe = Math.min(1, Math.max(0, (elDeg - GLOW_EL[e]!) / (GLOW_EL[e + 1]! - GLOW_EL[e]!)));
      for (let i = 0; i < width; i++) {
        // Column i looks at the ENU azimuth π − 2π(i + ½)/w, measured from east toward north as the glow's is.
        const az = Math.PI - (2 * Math.PI * (i + 0.5)) / width;
        const fa = ((((az / (2 * Math.PI)) * GLOW_AZ) % GLOW_AZ) + GLOW_AZ) % GLOW_AZ, a0 = Math.floor(fa), a1 = (a0 + 1) % GLOW_AZ, wa = fa - a0;
        for (let c = 0; c < 3; c++) {
          const lo = L[(e * GLOW_AZ + a0) * 3 + c]! * (1 - wa) + L[(e * GLOW_AZ + a1) * 3 + c]! * wa;
          const hi = L[((e + 1) * GLOW_AZ + a0) * 3 + c]! * (1 - wa) + L[((e + 1) * GLOW_AZ + a1) * 3 + c]! * wa;
          const v = (lo * (1 - fe) + hi * fe) * on;
          sky[(j * width + i) * 3 + c]! += v;
          if (c === 1 && v > brightest) brightest = v;
        }
      }
    }
    const top = (GLOW_EL.length - 1) * GLOW_AZ * 3;
    return {
      zenithCdM2: (0.2126 * L[top]! + 0.7152 * L[top + 1]! + 0.0722 * L[top + 2]!) * on,
      brightestCdM2: brightest,
      cells: sources.length,
      up: (heightM: number) => upwardIlluminance(air, sources, 0, 0, heightM).map((c) => c * on),
    };
  }

  /**
   * A ground tile's material with Black Marble's radiance as its emission, once its zoom-8 (or coarser) tile has come:
   * the tile's cut of it, rows from the north. Chained after the material's own shader changes.
   */
  litGround<M extends THREE.Material>(m: M, t: TileCoord): M {
    const z = Math.min(t.z, BLACK_MARBLE_SOURCE.maxZoom), shift = t.z - z;
    const key = `${z}/${t.x >> shift}/${t.y >> shift}`;
    const n = 2 ** shift;
    const cut = { value: new THREE.Vector3((t.x - ((t.x >> shift) << shift)) / n, (t.y - ((t.y >> shift) << shift)) / n, 1 / n) };
    const map = { value: this.blank as THREE.Texture };
    this.lightsTile(key, (tex) => (map.value = tex));
    const before = m.onBeforeCompile.bind(m);
    const cacheKey = m.customProgramCacheKey.bind(m);
    m.customProgramCacheKey = () => `${cacheKey()}|night-ground`;
    m.onBeforeCompile = (shader, renderer) => {
      before(shader, renderer);
      Object.assign(shader.uniforms, { nightMap: map, nightCut: cut, nightOn: this.uniforms.nightOn, nightUnit: this.uniforms.nightUnit, nightGroundColour: this.uniforms.nightGroundColour, nightFieldBox: this.fixtures.uniforms.nightLampBox, nightFieldCover: this.fixtures.uniforms.nightLampCover });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vNightUv;\nvarying vec2 vNightGroundAt;")
        .replace("#include <uv_vertex>", "#include <uv_vertex>\nvNightUv = uv;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvNightGroundAt = (modelMatrix * vec4(transformed, 1.0)).xy * 0.001;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D nightMap;\nuniform vec3 nightCut;\nuniform float nightOn;\nuniform float nightUnit;\nuniform vec3 nightGroundColour;\nuniform vec4 nightFieldBox;\nuniform sampler2D nightFieldCover;\nvarying vec2 vNightUv;\nvarying vec2 vNightGroundAt;")
        .replace(
          "#include <emissivemap_fragment>",
          // The tile's uv runs south to north; the lights' rows north to south.
          `#include <emissivemap_fragment>
{
  // No city light on the water, and a fifth of it on vegetation (the photo's albedo greener than red and blue).
  vec3 a = diffuseColor.rgb;
  float green = clamp((a.g - max(a.r, a.b)) / max(1e-3, a.g) * 4.0, 0.0, 1.0);
  float built = (1.0 - GROUND_WETNESS) * (1.0 - 0.8 * green);
  // Where the lamps round the place looked at are read, their pools are on the ground itself (./nightFixtures):
  // there the ground has only the light that reaches it. Elsewhere the orbit's radiance stands for the lights no
  // pool is drawn of.
  vec2 nightIn = (vNightGroundAt - nightFieldBox.xy) * nightFieldBox.z;
  if (nightFieldBox.w > 0.0 && max(abs(nightIn.x), abs(nightIn.y)) < 0.5) built *= 1.0 - texture2D(nightFieldCover, nightIn + 0.5).r;
  totalEmissiveRadiance += nightGroundColour * (built * nightOn * nightUnit * texture2D(nightMap, nightCut.xy + vec2(vNightUv.x, 1.0 - vNightUv.y) * nightCut.z).r);
}`,
        );
    };
    return m;
  }

  /** The walls' material with their lit windows (`windowClass`: 0 none, 1 home, 2 work), chained after its façade (./facadeMaterial `facadeWalls`). */
  litWalls<M extends THREE.Material>(m: M): M {
    const before = m.onBeforeCompile.bind(m);
    const cacheKey = m.customProgramCacheKey.bind(m);
    m.customProgramCacheKey = () => `${cacheKey()}|night-walls`;
    const u = this.uniforms;
    m.onBeforeCompile = (shader, renderer) => {
      before(shader, renderer);
      Object.assign(shader.uniforms, { nightUnit: u.nightUnit, homeWindows: u.homeWindows, workWindows: u.workWindows, homeColour: u.homeColour, workColour: u.workColour });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float windowClass;\nvarying float vWindowClass;\nvarying vec3 vWallPos;\nvarying vec3 vWallNormal;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvWindowClass = windowClass;\nvWallPos = (modelMatrix * vec4(transformed, 1.0)).xyz * 0.001;\nvWallNormal = normalize(mat3(modelMatrix) * objectNormal);");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float nightUnit;
uniform float homeWindows;
uniform float workWindows;
uniform vec3 homeColour;
uniform vec3 workColour;
varying float vWindowClass;
varying vec3 vWallPos;
varying vec3 vWallNormal;`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
{
  // A wall's windows are its façade's (./facadeMaterial: the same bays, storeys and glass), each lit or dark by a
  // hash, lit as often as the hour's share. Where a bay is under a pixel the wall wears its mean: its share of glass,
  // times the share lit, times a lit window's luminance.
  float cls = floor(vWindowClass + 0.5);
  vec3 nrm = normalize(vWallNormal);
  if (cls > 0.5 && abs(nrm.z) < 0.5) {
    float mean = cls > 1.5 ? workWindows : homeWindows;
    float ratio = cls > 1.5 ? ${WINDOW_RULES.work.windowToWall.toFixed(3)} : ${WINDOW_RULES.home.windowToWall.toFixed(3)};
    float litL = cls > 1.5 ? ${WINDOW_RULES.work.litLuminanceCdM2.toFixed(1)} : ${WINDOW_RULES.home.litLuminanceCdM2.toFixed(1)};
    vec3 tint = cls > 1.5 ? workColour : homeColour;
    float share = mean / max(1e-6, ratio * litL);
    // A floor is lit more or less than the hour's share as a whole (an office floor at work, a floor gone home): by its storey.
    float floorH = fract(sin(facadeCell.y * 37.719 + floor(vWallPos.x * 0.01) * 5.3) * 24634.6345);
    float floorShare = clamp(share * (cls > 1.5 ? mix(0.2, 1.8, floorH) : mix(0.7, 1.3, floorH)), 0.0, 1.0);
    float h = fract(sin(dot(facadeCell, vec2(12.9898, 78.233)) + floor(vWallPos.x * 0.01) * 3.1) * 43758.5453);
    float near = facadeGlass * step(h, floorShare) * litL;
    // Where a window is under a pixel the wall is not its mean: a pixel holds a block of windows, and the share of a
    // block that is lit varies as a count of that many windows does. A far tower is grains and bars of light.
    vec2 block = max(vec2(1.0), exp2(ceil(log2(max(facadeWidth, vec2(1.0))))));
    vec2 blockCell = floor(facadeCell / block);
    float count = block.x * block.y;
    float bh = fract(sin(dot(blockCell, vec2(41.317, 17.923)) + count * 0.37 + floor(vWallPos.x * 0.01) * 3.1) * 28461.7231);
    float blockFloor = fract(sin(blockCell.y * block.y * 37.719 + floor(vWallPos.x * 0.01) * 5.3) * 24634.6345);
    float blockShare = clamp(share * (cls > 1.5 ? mix(0.2, 1.8, blockFloor) : mix(0.7, 1.3, blockFloor)), 0.0, 1.0);
    float lit = clamp(blockShare + (bh - 0.5) * sqrt(12.0 * blockShare * (1.0 - blockShare) / count), 0.0, 1.0);
    totalEmissiveRadiance += tint * (mix(near, facadeShare * lit * litL, facadeBlur) * nightUnit);
  }
}`,
        );
    };
    return m;
  }

  /** When Black Marble's tile `key` has come or failed. */
  private lightsTileDone(key: string): Promise<void> {
    this.lightsTile(key, () => {});
    return this.lights.get(key)!.done;
  }

  /** Black Marble's tile `key` as a texture of luminance (cd/m²), fetched once; `then` gets it when it comes. */
  private lightsTile(key: string, then: (t: THREE.DataTexture) => void): void {
    let tile = this.lights.get(key);
    if (tile?.texture) return void then(tile.texture);
    if (tile) return void tile.waiting.push(then);
    tile = { state: "loading", waiting: [then], done: Promise.resolve() };
    this.lights.set(key, tile);
    const t = tile;
    t.done = (async () => {
      try {
        const res = await groundFetch("features", groundDoorPath(BLACK_MARBLE_SOURCE, key));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const image = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
        const canvas = new OffscreenCanvas(image.width, image.height);
        const g = canvas.getContext("2d", { willReadFrequently: true });
        if (!g) throw new Error("no 2D context");
        g.drawImage(image, 0, 0);
        const px = g.getImageData(0, 0, image.width, image.height).data;
        const out = new Uint16Array(image.width * image.height), radiance = new Float32Array(out.length);
        // A clear pixel is no data (a gap the fill did not close): no light.
        for (let i = 0; i < out.length; i++) {
          radiance[i] = px[i * 4 + 3] ? blackMarbleRadiance(px[i * 4]!) : 0;
          out[i] = THREE.DataUtils.toHalfFloat(blackMarbleLuminance(radiance[i]!));
        }
        t.radiance = radiance;
        t.size = image.width;
        const tex = new THREE.DataTexture(out, image.width, image.height, THREE.RedFormat, THREE.HalfFloatType);
        Object.assign(tex, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, flipY: false });
        tex.needsUpdate = true;
        if (this.disposed) return void tex.dispose();
        t.state = "ready";
        t.texture = tex;
        for (const w of t.waiting.splice(0)) w(tex);
      } catch {
        t.state = "failed";
      }
    })();
  }

  private lampStats(): Record<string, unknown> {
    const ready = [...this.lampTiles.values()].filter((t) => t.state === "ready");
    const counts: Record<string, number> = {};
    for (const t of ready) for (const [k, v] of Object.entries(t.counts ?? {})) counts[k] = (counts[k] ?? 0) + v;
    return {
      source: OSM_LAMPS_SOURCE.name,
      licence: OSM_LAMPS_SOURCE.licence,
      attribution: OSM_LAMPS_SOURCE.attribution,
      tiles: { ready: ready.length, loading: [...this.lampTiles.values()].filter((t) => t.state === "loading").length, failed: [...this.lampTiles.values()].filter((t) => t.state === "failed").length },
      counts,
      note: "observed where OSM maps a lamp; synthetic along lit roads (ROAD_LAMPS: spacing, height, flux, colour by class); an untagged road lit where VNP46A2 reads 2 nW/cm²/sr or more",
    };
  }

  stats(): Record<string, unknown> {
    return { ...this.statsNow, lamps: this.lampStats() };
  }

  dispose(): void {
    this.disposed = true;
    this.fixtures.dispose();
    this.stars?.geometry.dispose();
    this.starMaterial.dispose();
    this.moon.geometry.dispose();
    this.moonMaterial.dispose();
    for (const t of this.lampTiles.values()) (t.points?.geometry.dispose(), t.glints?.geometry.dispose());
    for (const p of this.bridgeLamps) p.geometry.dispose();
    this.glintMaterial.dispose();
    this.lampTiles.clear();
    this.lampMaterial.dispose();
    this.blank.dispose();
    for (const t of this.lights.values()) t.texture?.dispose();
    this.lights.clear();
    this.group.clear();
  }
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
