// GLOBAL WEATHER LAYER DESCRIPTORS & OPEN-METEO / NOAA GFS BRIDGE
//
// Declares first-class global atmospheric layers (wind vectors, precipitation radar, sea-level
// pressure, and cloud cover) for the Geoeconomics globe and provides a direct bridge to the Matrix
// 3D volumetric cloud pipeline (`@commandagi/3d-core/cloud-volume.ts` `CloudCover` / `cloudScene`).
//
// Pure: no DOM, no React.

import type { CloudCover } from "@commandagi/3d-core/clouds";
import type { DatasetData, LayerData, Observation } from "./schemas";

export type WeatherLayerId =
  | "wind-vectors"
  | "precipitation-radar"
  | "atmospheric-pressure"
  | "cloud-cover";

export type WeatherProviderId = "open-meteo" | "noaa-gfs";

export interface WeatherLayerDescriptor {
  id: WeatherLayerId;
  name: string;
  provider: WeatherProviderId;
  renderer: "wind-vector" | "proportional-symbol" | "choropleth";
  units: string;
  domain: [number, number];
  ramp: { t: number; color: string }[];
  cadenceMinutes: number;
  matrixBridge: "cloud-volume" | "atmosphere" | "none";
  description: string;
  layerData: LayerData;
}

export interface WeatherGridPoint {
  id: string;
  lat: number;
  lng: number;
  name?: string;
  /** 10 m wind speed in m/s. */
  windSpeedMs?: number;
  /** Meteorological wind direction (degrees clockwise from North, direction wind blows FROM). */
  windDirectionDeg?: number;
  /** Precipitation rate in mm/h. */
  precipitationMmH?: number;
  /** Mean sea-level atmospheric pressure in hPa. */
  pressureHpa?: number;
  /** 2 m air temperature in °C. */
  temperatureC?: number;
  /** Cloud cover fractions (accepts either 0–1 or 0–100%). */
  cloudCoverTotal?: number;
  cloudCoverLow?: number;
  cloudCoverMid?: number;
  cloudCoverHigh?: number;
  observedAtUtc?: string;
}

export const WEATHER_LAYER_DESCRIPTORS: Readonly<Record<WeatherLayerId, WeatherLayerDescriptor>> = {
  "wind-vectors": {
    id: "wind-vectors",
    name: "Global Surface Wind Vectors (10 m)",
    provider: "open-meteo",
    renderer: "wind-vector",
    units: "m/s",
    domain: [0, 35],
    ramp: [
      { t: 0, color: "#38bdf8" },
      { t: 0.35, color: "#34d399" },
      { t: 0.65, color: "#facc15" },
      { t: 0.85, color: "#f97316" },
      { t: 1, color: "#ef4444" },
    ],
    cadenceMinutes: 60,
    matrixBridge: "atmosphere",
    description: "10 m wind speed and directional barbs from Open-Meteo / NOAA GFS 0.25° global model.",
    layerData: {
      renderer: "wind-vector",
      category: "weather",
      scale: {
        kind: "linear",
        domain: [0, 35],
        ramp: [
          { t: 0, color: "#38bdf8" },
          { t: 0.35, color: "#34d399" },
          { t: 0.65, color: "#facc15" },
          { t: 0.85, color: "#f97316" },
          { t: 1, color: "#ef4444" },
        ],
      },
      opacity: 0.9,
      visible: true,
      units: "m/s",
    },
  },
  "precipitation-radar": {
    id: "precipitation-radar",
    name: "Global Precipitation Rate",
    provider: "noaa-gfs",
    renderer: "proportional-symbol",
    units: "mm/h",
    domain: [0, 30],
    ramp: [
      { t: 0, color: "#93c5fd" },
      { t: 0.3, color: "#3b82f6" },
      { t: 0.6, color: "#22c55e" },
      { t: 0.8, color: "#eab308" },
      { t: 1, color: "#dc2626" },
    ],
    cadenceMinutes: 15,
    matrixBridge: "atmosphere",
    description: "Hourly precipitation intensity (mm/h) merged from NOAA GFS & Open-Meteo radar feeds.",
    layerData: {
      renderer: "proportional-symbol",
      category: "weather",
      scale: {
        kind: "linear",
        domain: [0, 30],
        ramp: [
          { t: 0, color: "#93c5fd" },
          { t: 0.3, color: "#3b82f6" },
          { t: 0.6, color: "#22c55e" },
          { t: 0.8, color: "#eab308" },
          { t: 1, color: "#dc2626" },
        ],
      },
      opacity: 0.82,
      visible: true,
      units: "mm/h",
    },
  },
  "atmospheric-pressure": {
    id: "atmospheric-pressure",
    name: "Mean Sea-Level Pressure",
    provider: "noaa-gfs",
    renderer: "proportional-symbol",
    units: "hPa",
    domain: [960, 1045],
    ramp: [
      { t: 0, color: "#6366f1" },
      { t: 0.35, color: "#38bdf8" },
      { t: 0.5, color: "#e2e8f0" },
      { t: 0.75, color: "#fb923c" },
      { t: 1, color: "#dc2626" },
    ],
    cadenceMinutes: 60,
    matrixBridge: "atmosphere",
    description: "Sea-level barometric pressure (hPa) highlighting cyclonic lows and anticyclonic highs.",
    layerData: {
      renderer: "proportional-symbol",
      category: "weather",
      scale: {
        kind: "diverging",
        domain: [960, 1045],
        ramp: [
          { t: 0, color: "#6366f1" },
          { t: 0.35, color: "#38bdf8" },
          { t: 0.5, color: "#e2e8f0" },
          { t: 0.75, color: "#fb923c" },
          { t: 1, color: "#dc2626" },
        ],
      },
      opacity: 0.8,
      visible: true,
      units: "hPa",
    },
  },
  "cloud-cover": {
    id: "cloud-cover",
    name: "Layered Cloud Cover (Matrix Cloud-Volume Bridge)",
    provider: "open-meteo",
    renderer: "proportional-symbol",
    units: "fraction",
    domain: [0, 1],
    ramp: [
      { t: 0, color: "#0ea5e9" },
      { t: 0.5, color: "#cbd5e1" },
      { t: 1, color: "#f8fafc" },
    ],
    cadenceMinutes: 60,
    matrixBridge: "cloud-volume",
    description:
      "Low / mid / high cloud fractions feeding both the Geo globe and Matrix volumetric cloudScene().",
    layerData: {
      renderer: "proportional-symbol",
      category: "weather",
      scale: {
        kind: "linear",
        domain: [0, 1],
        ramp: [
          { t: 0, color: "#0ea5e9" },
          { t: 0.5, color: "#cbd5e1" },
          { t: 1, color: "#f8fafc" },
        ],
      },
      opacity: 0.78,
      visible: true,
      units: "fraction",
    },
  },
};

export const WEATHER_LAYER_IDS: readonly WeatherLayerId[] = [
  "wind-vectors",
  "precipitation-radar",
  "atmospheric-pressure",
  "cloud-cover",
];

export function getWeatherLayerDescriptor(id: WeatherLayerId): WeatherLayerDescriptor {
  return WEATHER_LAYER_DESCRIPTORS[id];
}

function normCloudFraction(v: number | undefined): number | undefined {
  if (v === undefined || !Number.isFinite(v)) return undefined;
  const f = v > 1 ? v / 100 : v;
  return Math.max(0, Math.min(1, f));
}

/**
 * Bridge a Geo weather sample directly into `@commandagi/3d-core`'s `CloudCover` shape so Matrix's
 * volumetric `cloudScene(cover, groundM)` renders matching cumulus / altocumulus / cirrus decks.
 */
export function weatherToCloudCover(sample: WeatherGridPoint): CloudCover {
  const low = normCloudFraction(sample.cloudCoverLow);
  const mid = normCloudFraction(sample.cloudCoverMid);
  const high = normCloudFraction(sample.cloudCoverHigh);
  const total =
    normCloudFraction(sample.cloudCoverTotal) ??
    Math.max(low ?? 0, mid ?? 0, high ?? 0);
  return {
    total,
    ...(low !== undefined ? { low } : {}),
    ...(mid !== undefined ? { mid } : {}),
    ...(high !== undefined ? { high } : {}),
    ...(sample.observedAtUtc ? { observedAt: sample.observedAtUtc } : {}),
    source: "open-meteo",
    licence: "CC-BY-4.0",
  };
}

export const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

/** Build a batched Open-Meteo API URL requesting current wind, precipitation, pressure, and clouds. */
export function buildOpenMeteoGridUrl(
  points: readonly { lat: number; lng: number }[],
): string {
  const lats = points.map((p) => p.lat.toFixed(3)).join(",");
  const lngs = points.map((p) => p.lng.toFixed(3)).join(",");
  const current = [
    "temperature_2m",
    "precipitation",
    "pressure_msl",
    "wind_speed_10m",
    "wind_direction_10m",
    "cloud_cover",
    "cloud_cover_low",
    "cloud_cover_mid",
    "cloud_cover_high",
  ].join(",");
  return `${OPEN_METEO_FORECAST_URL}?latitude=${lats}&longitude=${lngs}&current=${current}&wind_speed_unit=ms`;
}

/** Parse a single-point or multi-point Open-Meteo JSON response into `WeatherGridPoint[]`. */
export function parseOpenMeteoGrid(
  payload: unknown,
  points: readonly { id?: string; name?: string; lat: number; lng: number }[],
): WeatherGridPoint[] {
  const rows = Array.isArray(payload) ? payload : payload ? [payload] : [];
  const out: WeatherGridPoint[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as {
      latitude?: number;
      longitude?: number;
      current?: Record<string, unknown>;
    };
    const cur = row?.current ?? {};
    const pt = points[i];
    const lat = typeof row?.latitude === "number" ? row.latitude : pt?.lat;
    const lng = typeof row?.longitude === "number" ? row.longitude : pt?.lng;
    if (lat === undefined || lng === undefined) continue;

    const num = (k: string) =>
      typeof cur[k] === "number" && Number.isFinite(cur[k] as number)
        ? (cur[k] as number)
        : undefined;

    out.push({
      id: pt?.id ?? `wx-${lat.toFixed(2)}-${lng.toFixed(2)}`,
      name: pt?.name,
      lat,
      lng,
      temperatureC: num("temperature_2m"),
      precipitationMmH: num("precipitation"),
      pressureHpa: num("pressure_msl"),
      windSpeedMs: num("wind_speed_10m"),
      windDirectionDeg: num("wind_direction_10m"),
      cloudCoverTotal: normCloudFraction(num("cloud_cover")),
      cloudCoverLow: normCloudFraction(num("cloud_cover_low")),
      cloudCoverMid: normCloudFraction(num("cloud_cover_mid")),
      cloudCoverHigh: normCloudFraction(num("cloud_cover_high")),
      observedAtUtc: typeof cur.time === "string" ? cur.time : undefined,
    });
  }
  return out;
}

/** Convert global weather grid samples into a Geoeconomics `.dataset` (`entityKind: "place"`). */
export function weatherSamplesToDataset(
  samples: readonly WeatherGridPoint[],
  layerId: WeatherLayerId,
): DatasetData {
  const desc = WEATHER_LAYER_DESCRIPTORS[layerId];
  const places: NonNullable<DatasetData["places"]> = {};
  const observations: Observation[] = [];

  for (const s of samples) {
    let val: number | undefined;
    if (layerId === "wind-vectors") val = s.windSpeedMs;
    else if (layerId === "precipitation-radar") val = s.precipitationMmH;
    else if (layerId === "atmospheric-pressure") val = s.pressureHpa;
    else val = normCloudFraction(s.cloudCoverTotal);

    if (val === undefined) continue;
    const attrs: Record<string, string | number> = {};
    if (s.windSpeedMs !== undefined) attrs.windSpeedMs = s.windSpeedMs;
    if (s.windDirectionDeg !== undefined) attrs.windDirectionDeg = s.windDirectionDeg;
    if (s.precipitationMmH !== undefined) attrs.precipitationMmH = s.precipitationMmH;
    if (s.pressureHpa !== undefined) attrs.pressureHpa = s.pressureHpa;
    if (s.temperatureC !== undefined) attrs.temperatureC = s.temperatureC;
    if (s.cloudCoverTotal !== undefined) attrs.cloudCoverTotal = normCloudFraction(s.cloudCoverTotal) ?? 0;

    places[s.id] = {
      lat: s.lat,
      lng: s.lng,
      name: s.name ?? s.id,
      attributes: attrs,
    };
    observations.push({
      entity: s.id,
      date: s.observedAtUtc?.slice(0, 10),
      value: val,
      quality: "observed",
    });
  }

  return {
    units: desc.units,
    entityKind: "place",
    temporalResolution: "daily",
    provenance: {
      source: desc.provider === "open-meteo" ? "Open-Meteo Global Weather API" : "NOAA GFS 0.25°",
      sourceUrl:
        desc.provider === "open-meteo"
          ? OPEN_METEO_FORECAST_URL
          : "https://nomads.ncep.noaa.gov/",
      license: desc.provider === "open-meteo" ? "CC-BY-4.0" : "US-Gov-Work",
      retrievedAt: samples[0]?.observedAtUtc,
    },
    observations,
    places,
  };
}
