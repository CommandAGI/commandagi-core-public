/**
 * **A VIEW — where the camera is looking, in domain terms, and shareable as a string.**
 *
 * ## Why this is not a camera
 *
 * A {@link ViewState} is `(centre, zoom, bearing, pitch)` and nothing else. It is not a projection
 * matrix, not a `Cesium.Camera`, not a MapLibre `jumpTo` argument, and it does not know the size of
 * the surface it will be drawn on. That is the same boundary `render.ts` draws: a backend turns this
 * into a matrix using its own projection, its own ellipsoid handling and its own field of view, and
 * two backends legitimately produce different pixels from the same view.
 *
 * The alternative — storing the matrix — makes every shared link a hostage to one renderer's
 * conventions, and it does not survive the renderer being replaced. This one does, and it round-trips
 * through a URL fragment.
 *
 * ## The share string
 *
 * `@<lat>,<lon>,<zoom>z,<bearing>b,<pitch>p` — the shape a user recognizes from every map product,
 * chosen deliberately: it survives being pasted into chat, it is diffable, and its fields are
 * self-describing so a truncated one fails to parse rather than parsing wrong.
 *
 * Precision is FIXED, not "whatever the float prints": 6 decimal places on lat/lon (~11 cm at the
 * equator), 2 on zoom, 1 on bearing and pitch. Two views that a user cannot distinguish must encode
 * identically, or every share link is a different string and nothing can be deduplicated or cached.
 */

import type { BoundingBox, GeoPoint } from "./wgs84.js";
import { assertGeoPoint, normalizeLon } from "./wgs84.js";

/**
 * WHERE THE VIEW IS. Renderer-agnostic.
 *
 * `zoom` is the web-map convention — an integer step doubles the scale, and level 0 fits the world in
 * one 256 px tile. It is a shared vocabulary rather than a MapLibre type: the number means the same
 * thing to a globe backend that has to convert it to an altitude, and stating the convention here is
 * what makes that conversion the backend's job instead of an undocumented assumption.
 */
export interface ViewState {
  readonly center: GeoPoint;
  readonly zoom: number;
  /** Degrees clockwise from true north. 0 is north-up. */
  readonly bearingDeg: number;
  /** Degrees from straight down. 0 is a plan view; 90 would be the horizon. */
  readonly pitchDeg: number;
}

/** The lowest and highest zoom this vocabulary defines. Outside it, a view is a bug. */
export const MIN_ZOOM = 0;
export const MAX_ZOOM = 24;

/** THROW unless the view is well-formed. Same discipline as `assertGeoPoint`: no clamping. */
export function assertViewState(v: ViewState): void {
  assertGeoPoint(v.center, "view center");
  if (!Number.isFinite(v.zoom) || v.zoom < MIN_ZOOM || v.zoom > MAX_ZOOM) {
    throw new Error(`view: zoom ${v.zoom} is outside [${MIN_ZOOM}, ${MAX_ZOOM}]`);
  }
  if (!Number.isFinite(v.bearingDeg) || v.bearingDeg < 0 || v.bearingDeg >= 360) {
    throw new Error(`view: bearingDeg ${v.bearingDeg} is outside [0, 360)`);
  }
  if (!Number.isFinite(v.pitchDeg) || v.pitchDeg < 0 || v.pitchDeg > 85) {
    throw new Error(`view: pitchDeg ${v.pitchDeg} is outside [0, 85]`);
  }
}

const LATLON_DP = 6;
const ZOOM_DP = 2;
const ANGLE_DP = 1;

/**
 * Encode a view as a share string. Deterministic and fixed-precision — see the module header.
 *
 * Round-trips through {@link decodeView} for any view that {@link assertViewState} accepts, to the
 * stated precision. Two views differing by less than that precision encode identically, on purpose.
 */
export function encodeView(v: ViewState): string {
  assertViewState(v);
  const lat = v.center.lat.toFixed(LATLON_DP);
  const lon = normalizeLon(v.center.lon).toFixed(LATLON_DP);
  const z = v.zoom.toFixed(ZOOM_DP);
  const b = v.bearingDeg.toFixed(ANGLE_DP);
  const p = v.pitchDeg.toFixed(ANGLE_DP);
  return `@${lat},${lon},${z}z,${b}b,${p}p`;
}

/**
 * Decode a share string, or `null` when it is not one.
 *
 * `null` rather than a partial view: a link missing its zoom is a link somebody truncated, and
 * filling in a default sends the user to the wrong place while looking like it worked.
 */
export function decodeView(s: string | null | undefined): ViewState | null {
  if (!s) return null;
  const m = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z,(\d+(?:\.\d+)?)b,(\d+(?:\.\d+)?)p$/.exec(
    s.trim(),
  );
  if (!m) return null;
  const view: ViewState = {
    center: { lat: Number(m[1]), lon: Number(m[2]) },
    zoom: Number(m[3]),
    bearingDeg: Number(m[4]),
    pitchDeg: Number(m[5]),
  };
  try {
    assertViewState(view);
  } catch {
    return null;
  }
  return view;
}

/**
 * The ground extent a view covers, APPROXIMATELY.
 *
 * Web-Mercator ground resolution at the view's centre latitude, extended over the viewport, ignoring
 * pitch and bearing entirely. The name says `approximate` and the doc says why: a pitched view's
 * footprint is a trapezoid reaching to the horizon, and a bearing rotates it — computing either
 * correctly requires the backend's projection and field of view, which this package deliberately does
 * not have.
 *
 * It is still the right function to ship, because the thing callers actually need it for is a
 * bounding query ("which entities might be on screen"), where over-covering is harmless and
 * under-covering is a missing ship. So it deliberately does not shrink for pitch.
 */
export function approximateViewBounds(
  v: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
): BoundingBox {
  assertViewState(v);
  if (!(viewportPx.width > 0) || !(viewportPx.height > 0)) {
    throw new Error("approximateViewBounds: viewport must have positive width and height");
  }
  // Web-Mercator ground resolution, metres per pixel, at this latitude and zoom.
  const metresPerPixel =
    (156543.03392804097 * Math.cos((v.center.lat * Math.PI) / 180)) / Math.pow(2, v.zoom);
  const halfWidthM = (viewportPx.width / 2) * metresPerPixel;
  const halfHeightM = (viewportPx.height / 2) * metresPerPixel;
  // A pitched view sees further; over-cover rather than miss. cos(pitch) is never 0 here (pitch ≤ 85).
  const reach = 1 / Math.cos((v.pitchDeg * Math.PI) / 180);
  const dLat = ((halfHeightM * reach) / 111320) * 1;
  const lonScale = Math.max(Math.cos((v.center.lat * Math.PI) / 180), 1e-6);
  const dLon = (halfWidthM * reach) / (111320 * lonScale);
  // A view WIDER THAN THE GLOBE covers every longitude, and saying so is the only correct answer.
  //
  // `normalizeLon` was applied to each edge independently, which is right for a window that fits and
  // catastrophic for one that does not: at zoom 1 over Greenwich the half-span is ~223°, so west
  // normalizes to +43.6 and east to −43.6 — an INVERTED pair that excludes every longitude between
  // them. The whole-world view, the one a globe opens on, selected nothing at all. Found by a
  // renderer's own controls rather than by reading, and worked around one layer up until now.
  //
  // The clamp is on the SPAN, before either edge is normalized, because the defect is not in
  // `normalizeLon` — wrapping a single longitude into (−180, 180] is exactly its job. It is in asking
  // two edges of one interval to wrap independently and expecting the interval to survive.
  if (2 * dLon >= 360) {
    return {
      west: -180,
      east: 180,
      south: Math.max(-90, v.center.lat - dLat),
      north: Math.min(90, v.center.lat + dLat),
    };
  }
  return {
    west: normalizeLon(v.center.lon - dLon),
    east: normalizeLon(v.center.lon + dLon),
    south: Math.max(-90, v.center.lat - dLat),
    north: Math.min(90, v.center.lat + dLat),
  };
}

/** Ground resolution at a view's centre, metres per pixel. The number a LOD policy is written against. */
export function metresPerPixel(v: ViewState): number {
  assertViewState(v);
  return (156543.03392804097 * Math.cos((v.center.lat * Math.PI) / 180)) / Math.pow(2, v.zoom);
}
