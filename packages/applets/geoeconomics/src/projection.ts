// The GLOBE PROJECTION — thin wrappers over d3-geo so the map gets CORRECT spherical clipping, real
// coastline paths, and proper great-circle arcs (hand-rolled orthographic math can't clip polygons at the
// limb). d3-geo is small (~30 KB) and client-only here. Camera is stored as a look-at center
// (centerLng/centerLat) + scale; d3 rotation is just [-centerLng, -centerLat].

import { greatCircleInterpolator, normalizeLon } from "@commandagi/geo-core/wgs84";
import {
  geoOrthographic,
  geoMercator,
  geoPath,
  geoGraticule10,
  geoDistance,
  type GeoProjection,
  type GeoPath,
} from "d3-geo";
import type { LngLat } from "./world";

/** Two surfaces: the planetary globe (orthographic), and a zoomable flat map (web-mercator). Both draw
 *  the SAME first-party Natural Earth vector polygons — no third-party raster tile server. */
export type Projection = "orthographic" | "mercator";

export interface Viewport {
  width: number;
  height: number;
  scale: number;
  centerLng: number;
  centerLat: number;
  projection: Projection;
}

/** Build a configured d3 projection for a viewport (memoize the result per frame in the caller). */
export function buildProjection(vp: Viewport): GeoProjection {
  if (vp.projection === "mercator") {
    return geoMercator()
      .center([vp.centerLng, clamp(vp.centerLat, -85, 85)])
      .translate([vp.width / 2, vp.height / 2])
      .scale(vp.scale);
  }
  return geoOrthographic()
    .clipAngle(90)
    .rotate([-vp.centerLng, -vp.centerLat, 0])
    .scale(vp.scale)
    .translate([vp.width / 2, vp.height / 2]);
}

export interface Projected {
  x: number;
  y: number;
  visible: boolean;
}

/** Project a point, gating off-screen (mercator) / far-side (orthographic) points as not-visible. */
export function projectPt([lng, lat]: LngLat, proj: GeoProjection, vp: Viewport): Projected {
  const xy = proj([lng, lat]);
  if (!xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1]))
    return { x: 0, y: 0, visible: false };
  if (vp.projection === "mercator") {
    const pad = 80;
    return {
      x: xy[0],
      y: xy[1],
      visible:
        xy[0] >= -pad && xy[0] <= vp.width + pad && xy[1] >= -pad && xy[1] <= vp.height + pad,
    };
  }
  return {
    x: xy[0],
    y: xy[1],
    visible: geoDistance([vp.centerLng, vp.centerLat], [lng, lat]) <= Math.PI / 2,
  };
}

export function pathFor(proj: GeoProjection): GeoPath {
  return geoPath(proj);
}

/** The graticule (meridians + parallels) as a single path via the projection's path generator. */
export function graticulePath(path: GeoPath): string {
  return path(geoGraticule10()) ?? "";
}

/**
 * A great-circle arc between two points as a projected polyline path (visible segments only).
 *
 * The arc itself comes from `@commandagi/geo-core`, not from d3's `geoInterpolate`. Both are the same
 * slerp and either would draw the same line — but a flow's LENGTH is already priced by
 * `models.ts` through `greatCircleDistanceM`, and having the picture and the price come from two
 * different great-circle implementations is exactly the duplication the substrate exists to end. d3
 * keeps the part that is genuinely its own: the projection, the limb clipping and the path generator.
 */
export function arcPath(
  a: LngLat,
  b: LngLat,
  proj: GeoProjection,
  vp: Viewport,
  segments = 48,
): string {
  // The interpolator is built ONCE per arc: it solves the great circle up front, so the 49 samples
  // below cost 49 slerps rather than 49 slerps plus 49 haversines.
  const along = greatCircleInterpolator({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });
  let d = "";
  let pen = false;
  for (let i = 0; i <= segments; i++) {
    const pt = along(i / segments);
    const p = projectPt([pt.lon, pt.lat], proj, vp);
    if (!p.visible) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    pen = true;
  }
  return d;
}

/** Apply a pixel drag to the look-at center (horizontal spins longitude, vertical tilts latitude). */
export function dragRotate(
  vp: Viewport,
  dx: number,
  dy: number,
): { centerLng: number; centerLat: number } {
  const k = 90 / Math.max(vp.scale, 1);
  return {
    // `normalizeLon` rather than a local while-loop: the loop was O(turns) and unbounded on a
    // non-finite input, where the substrate's version is arithmetic and THROWS on one. A drag that
    // produced `NaN` used to spin the camera to `NaN` silently and blank the globe.
    centerLng: normalizeLon(vp.centerLng - dx * k),
    centerLat: clamp(vp.centerLat + dy * k, -89, 89),
  };
}
export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
