// A PLACE ANYWHERE, AS A SHOCK'S TARGET: an RFC 5870 `geo:` URI.
//
// The built-in world places countries, chokepoints, ports, fabs and mines by id (`world.ts`). A planning question is
// often about a point the world has no id for: a site for a warehouse, a flood's centre, the two ends of a new road.
// Such a target is written as the standard's URI, `geo:<lat>,<lon>` with an optional uncertainty `;u=<metres>`, which
// a planning model reads as the footprint's radius. No id of ours, no second gazetteer: the coordinates are the place.
//
// Pure: no files, no network.

import { greatCircleDistanceM } from "@commandagi/geo-core/wgs84";
import type { DatasetData } from "../schemas";

export interface GeoUri {
  lat: number;
  lng: number;
  /** The `u=` parameter: the radius in metres the URI says its point stands for. */
  radiusM?: number;
}

const GEO_URI = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,-?\d+(?:\.\d+)?)?((?:;[a-z0-9-]+=[^;]*)*)$/i;

/** The point an RFC 5870 `geo:` URI names (WGS 84 only, the standard's default `crs`), or null. */
export function parseGeoUri(text: string): GeoUri | null {
  const m = GEO_URI.exec(text.trim());
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return null;
  const params = new Map(
    (m[3] ?? "")
      .split(";")
      .filter(Boolean)
      .map((p) => {
        const [k, v = ""] = p.split("=");
        return [k!.toLowerCase(), v] as const;
      }),
  );
  const crs = params.get("crs");
  if (crs && crs.toLowerCase() !== "wgs84") return null;
  const u = params.get("u");
  const radiusM = u !== undefined ? Number(u) : undefined;
  if (radiusM !== undefined && !(radiusM >= 0)) return null;
  return { lat, lng, ...(radiusM !== undefined ? { radiusM } : {}) };
}

/**
 * A list of targets whose `geo:` URIs a comma-separated field split at their own commas (`geo:30.26`, `-97.74;u=8000`),
 * joined again by the URI's grammar: a part that starts `geo:` and does not parse takes the parts after it that start
 * with a number, until it parses. Other parts pass as they are.
 */
export function joinGeoUris(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i]!.trim();
    if (/^geo:/i.test(p)) while (!parseGeoUri(p) && i + 1 < parts.length && /^\s*-?\d/.test(parts[i + 1]!)) p = `${p},${parts[++i]!.trim()}`;
    out.push(p);
  }
  return out;
}

/** The `geo:` URI of a point, with its radius when it has one (coordinates to 5 decimals: about a metre). */
export function geoUri(p: GeoUri): string {
  const r = (v: number) => String(Math.round(v * 1e5) / 1e5);
  return `geo:${r(p.lat)},${r(p.lng)}${p.radiusM !== undefined ? `;u=${Math.round(p.radiusM)}` : ""}`;
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return greatCircleDistanceM({ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng }) / 1000;
}

/** One entity of a place dataset, with its value and its distance from a point. */
export interface PlaceRow {
  id: string;
  lat: number;
  lng: number;
  value: number;
  km: number;
  name?: string;
  country?: string;
  attributes?: Record<string, string | number>;
}

/** The dataset's entities within `km` of `at`, nearest first. An entity the dataset does not place is not counted. */
export function placesWithin(data: DatasetData, at: { lat: number; lng: number }, km: number): PlaceRow[] {
  const places = data.places ?? {};
  const out: PlaceRow[] = [];
  // A coarse box first: a degree of latitude is 111 km everywhere, a degree of longitude 111 km × cos(lat).
  const dLat = km / 110.5;
  const dLng = km / Math.max(1e-6, 111.32 * Math.cos((Math.min(89.9, Math.abs(at.lat)) * Math.PI) / 180));
  for (const o of data.observations) {
    if (o.value === null || o.value === undefined) continue;
    const p = places[o.entity];
    if (!p) continue;
    if (Math.abs(p.lat - at.lat) > dLat || Math.abs(p.lng - at.lng) > dLng) continue;
    const d = distanceKm(at, p);
    if (d > km) continue;
    out.push({ id: o.entity, lat: p.lat, lng: p.lng, value: o.value, km: d, ...(p.name ? { name: p.name } : {}), ...(p.country ? { country: p.country } : {}), ...(p.attributes ? { attributes: p.attributes } : {}) });
  }
  return out.sort((a, b) => a.km - b.km);
}

/** The distance from a point to a segment, in km, on a local flat projection (good to well under 1 % below 500 km). */
export function distanceToSegmentKm(p: { lat: number; lng: number }, a: { lat: number; lng: number }, b: { lat: number; lng: number }): { km: number; t: number } {
  const lat0 = ((a.lat + b.lat) / 2) * (Math.PI / 180);
  const kx = 111.32 * Math.cos(lat0);
  const ky = 110.57;
  const ax = 0, ay = 0;
  const bx = (b.lng - a.lng) * kx, by = (b.lat - a.lat) * ky;
  const px = (p.lng - a.lng) * kx, py = (p.lat - a.lat) * ky;
  const len2 = bx * bx + by * by;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / len2)) : 0;
  const dx = px - t * bx, dy = py - t * by;
  return { km: Math.hypot(dx, dy), t };
}
