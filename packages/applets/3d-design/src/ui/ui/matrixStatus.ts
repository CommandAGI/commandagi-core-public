/**
 * THE MATRIX VIEWER'S STATUS BAR, its values (docs/worlds-and-runs.md § the status bar; docs/next/matrix-product.md § 3,
 * rank 1): the scale, the camera's height, the place under the pointer (else the view's centre), the ground's height
 * there, the date of the photo drawn there, each drawn layer's source, licence and credit, and whether the picture is
 * live, recorded or simulated. Every value is one the viewer already holds (the terrain layer's tiles and photos, the
 * ground's and the tracks' records): nothing here fetches. Pure: no DOM; ./MatrixStatusBar.tsx draws it.
 */
import { formatNumber, type FormatContext } from "@commandagi/primitives/format";
import { enuToGeodetic, type GeoReference } from "@commandagi/geo-core/geodesy";
import type { GroundProvenance } from "@commandagi/geo-core/ground-sources";

export type Vec3 = readonly [number, number, number];

/** The picture's clock and reality: now (live tracks, no run), a recording (a replay, a physical run's frames), or a simulated run. */
export type StatusReality = "live" | "recorded" | "simulated";

export interface StatusCredit {
  /** The layer it draws: imagery, elevation, water, buildings, trees, aircraft, vessel, satellite … */
  layer: string;
  source: string;
  licence: string;
  attribution: string;
  /** The imagery's date, where the layer is a photo of one date. */
  date?: string;
}

export interface MatrixStatus {
  /** Where the place is read: under the pointer, or at the view's centre (no pointer over the view). */
  at: "pointer" | "centre";
  /** The ground point seen there, or null where the ray meets no held ground (the sky, a tile not loaded). */
  point: { latDeg: number; lonDeg: number; groundM: number } | null;
  /** The camera's height (m, over the same datum as the ground's heights). */
  cameraM: number;
  /** A scale bar of a round length at the point (or, with no point, at the camera's height straight down). */
  scale: { metres: number; px: number };
  /** The photo drawn at the point: its source and date (or the day its source published it), or null. */
  imagery: { source: string; date?: string; published?: string } | null;
  /** The drawn imagery mixes dates (two flights, two sources, a range). */
  imageryMixed: boolean;
  credits: StatusCredit[];
  /** Logos a source's terms ask for on the map face (the Lands Department's). */
  logos: string[];
  reality: StatusReality;
}

export interface StatusInput {
  geo: GeoReference;
  /** The camera's eye in the document's ENU frame (m). */
  eye: Vec3;
  /** The unit ray from the eye through the pointer, or through the view's centre. */
  ray: Vec3;
  at: "pointer" | "centre";
  /** The camera's vertical field of view (rad) and the view's height (CSS px). */
  vfovRad: number;
  viewPx: number;
  /** The ground's height at a place from the finest held tile (terrainLayer `heightAt`), or undefined. */
  heightAt: (latDeg: number, lonDeg: number) => number | undefined;
  /** The photo a drawn tile wears at a place (terrainLayer `imageryAt`), or undefined. */
  imageryAt: (latDeg: number, lonDeg: number) => GroundProvenance | undefined;
  imageryMixed: boolean;
  credits: StatusCredit[];
  logos: string[];
  reality: StatusReality;
  /** The scale bar's longest length on the screen (px). */
  maxBarPx?: number;
}

/** How far a pointer's ray looks for the ground (m): beyond it, the horizon's haze. */
const MAX_RAY_M = 250_000;

/**
 * The first ground point the ray meets, by a march whose step grows with the distance (2 % of it, at least 2 m) and a
 * bisection of the last step. A sample is above the ground when its geodetic height is over the ground's there, so the
 * Earth's curvature is in it, as the drawn tiles' ENU placement has it.
 */
export function groundHit(geo: GeoReference, eye: Vec3, ray: Vec3, heightAt: StatusInput["heightAt"], maxM = MAX_RAY_M): { t: number; latDeg: number; lonDeg: number; groundM: number } | null {
  const sample = (t: number) => {
    const g = enuToGeodetic([eye[0] + ray[0] * t, eye[1] + ray[1] * t, eye[2] + ray[2] * t], geo.origin);
    const ground = heightAt(g.latDeg, g.lonDeg);
    return { g, ground, below: ground !== undefined && g.heightM <= ground };
  };
  let prev = 0;
  for (let t = 0; t <= maxM; ) {
    const s = sample(t);
    if (s.below) {
      if (t === 0) return { t: 0, latDeg: s.g.latDeg, lonDeg: s.g.lonDeg, groundM: s.ground! };
      let lo = prev, hi = t;
      for (let i = 0; i < 24 && hi - lo > 0.05; i++) {
        const mid = (lo + hi) / 2;
        if (sample(mid).below) hi = mid;
        else lo = mid;
      }
      const h = sample(hi);
      return { t: hi, latDeg: h.g.latDeg, lonDeg: h.g.lonDeg, groundM: h.ground ?? s.ground! };
    }
    prev = t;
    t += Math.max(2, t * 0.02);
  }
  return null;
}

/** The longest round length (1, 2 or 5 × 10ⁿ m) whose bar is no longer than `maxPx` at `metresPerPx`. */
export function roundScale(metresPerPx: number, maxPx = 96): { metres: number; px: number } {
  const most = Math.max(metresPerPx * maxPx, 1e-3);
  const decade = 10 ** Math.floor(Math.log10(most));
  const metres = [5, 2, 1].map((k) => k * decade).find((m) => m <= most) ?? decade;
  return { metres, px: Math.round(metres / metresPerPx) };
}

export function matrixStatus(input: StatusInput): MatrixStatus {
  const camera = enuToGeodetic([input.eye[0], input.eye[1], input.eye[2]], input.geo.origin);
  const hit = groundHit(input.geo, input.eye, input.ray, input.heightAt);
  const pxAngle = (2 * Math.tan(input.vfovRad / 2)) / Math.max(1, input.viewPx);
  // With no ground under the ray, the scale is the one straight below the camera, at its height over the ground there.
  const under = input.heightAt(camera.latDeg, camera.lonDeg) ?? 0;
  const distance = hit ? Math.max(hit.t, 0.5) : Math.max(camera.heightM - under, 0.5);
  const photo = hit ? input.imageryAt(hit.latDeg, hit.lonDeg) : undefined;
  return {
    at: input.at,
    point: hit ? { latDeg: hit.latDeg, lonDeg: hit.lonDeg, groundM: hit.groundM } : null,
    cameraM: camera.heightM,
    scale: roundScale(distance * pxAngle, input.maxBarPx),
    imagery: photo ? { source: photo.source, ...(photo.date ? { date: photo.date } : {}), ...(photo.published ? { published: photo.published } : {}) } : null,
    imageryMixed: input.imageryMixed,
    credits: input.credits,
    logos: input.logos,
    reality: input.reality,
  };
}

/** The picture's reality: a simulated run, else a recording (a replay or a physical run's frames), else now. */
export function statusReality({ simulating, runReality, replaying }: { simulating: boolean; runReality?: string | null; replaying: boolean }): StatusReality {
  if (simulating || runReality === "simulation") return "simulated";
  if (runReality === "physical" || replaying) return "recorded";
  return "live";
}

/** A length for the bar: metres under a kilometre, else kilometres. */
export function lengthLabel(m: number): string {
  return m >= 1000 ? `${round(m / 1000, 3)} km` : `${round(m, 2)} m`;
}

/** A height in whole metres, grouped (1,234 m). */
export function heightLabel(m: number, fmt: FormatContext): string {
  return `${formatNumber(Math.round(m), fmt, "integer")} m`;
}

/** Degrees to five places (about a metre), with the hemisphere: 37.92907° N, 122.57777° W. */
export function latLonLabel(latDeg: number, lonDeg: number): string {
  return `${Math.abs(latDeg).toFixed(5)}° ${latDeg >= 0 ? "N" : "S"}, ${Math.abs(lonDeg).toFixed(5)}° ${lonDeg >= 0 ? "E" : "W"}`;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
