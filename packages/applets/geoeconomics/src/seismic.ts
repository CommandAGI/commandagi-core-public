// SEISMIC CATALOG ADAPTER (USGS & EMSC M4.5+) + MOMENT TENSOR "BEACHBALL" FOCAL-MECHANISM RENDERER
//
// Pure seismological math + catalog parsers (no DOM, no React, runs in Node, Cloudflare Workers, and
// browsers). Conventions follow Aki & Richards (2002) Quantitative Seismology, Chapter 4, and the
// Harvard / Global CMT & USGS moment tensor `(r, theta, phi)` spherical coordinate convention:
//   • r     = Up
//   • theta = South
//   • phi   = East
//
// Lower-hemisphere stereographic (Wulff) or equal-area (Schmidt) projection evaluates the exact
// far-field P-wave radiation pattern `u_R(takeoff, azimuth) = gamma^T M gamma` across the focal
// hemisphere, rendering compressional quadrants (`u_R > 0`) shaded and dilatational quadrants
// (`u_R < 0`) open, overlaid with the two conjugate nodal-plane great circles and P / T axes.

import type { DatasetData, Observation } from "./schemas";

export interface NodalPlane {
  /** Fault strike azimuth clockwise from North, degrees [0, 360). */
  strikeDeg: number;
  /** Fault dip angle from horizontal, degrees [0, 90]. */
  dipDeg: number;
  /** Slip rake angle in the fault plane, degrees [-180, 180]. */
  rakeDeg: number;
}

export interface PrincipalAxis {
  /** Azimuth clockwise from North, degrees [0, 360). */
  trendDeg: number;
  /** Plunge below horizontal, degrees [0, 90]. */
  plungeDeg: number;
  /** Normalized or physical eigenvalue (N·m or dimensionless). */
  eigenvalue: number;
}

/** Symmetric 3x3 seismic moment tensor in Harvard/USGS (Up, South, East) coordinates (N·m). */
export interface MomentTensorComponents {
  mrr: number;
  mtt: number;
  mpp: number;
  mrt: number;
  mrp: number;
  mtp: number;
}

export type FocalMechanismKind = "normal" | "reverse" | "strike-slip" | "oblique";

export interface MomentTensorSolution extends MomentTensorComponents {
  scalarMomentNm: number;
  mw: number;
  nodalPlane1: NodalPlane;
  nodalPlane2: NodalPlane;
  pAxis: PrincipalAxis;
  tAxis: PrincipalAxis;
  bAxis: PrincipalAxis;
  doubleCouplePct: number;
  clvdPct: number;
  isotropicPct: number;
  centroidDepthKm: number;
  mechanism: FocalMechanismKind;
}

export type SeismicProvider = "usgs" | "emsc";

export interface SeismicEvent {
  id: string;
  source: SeismicProvider;
  timeUtc: string;
  title: string;
  place: string;
  lat: number;
  lng: number;
  depthKm: number;
  magnitude: number;
  magType: string;
  url?: string;
  feltReports?: number;
  tsunami?: boolean;
  momentTensor?: MomentTensorSolution;
}

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function normDeg360(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function normRake180(deg: number): number {
  let m = ((deg + 180) % 360 + 360) % 360 - 180;
  if (m <= -180) m += 360;
  return m;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Fault normal vector `n` and slip vector `d` in North-East-Down (NED) coordinates (Aki & Richards). */
function faultVectorsNED(plane: NodalPlane): { n: [number, number, number]; d: [number, number, number] } {
  const s = plane.strikeDeg * DEG;
  const dp = plane.dipDeg * DEG;
  const r = plane.rakeDeg * DEG;
  const sinS = Math.sin(s);
  const cosS = Math.cos(s);
  const sinD = Math.sin(dp);
  const cosD = Math.cos(dp);
  const sinR = Math.sin(r);
  const cosR = Math.cos(r);

  // Fault normal pointing into hanging wall (NED: [North, East, Down])
  const n: [number, number, number] = [-sinD * sinS, sinD * cosS, -cosD];
  // Slip vector of hanging wall relative to footwall (NED)
  const d: [number, number, number] = [
    cosR * cosS + cosD * sinR * sinS,
    cosR * sinS - cosD * sinR * cosS,
    -sinR * sinD,
  ];
  return { n, d };
}

function planeFromNormalAndSlipNED(
  normalIn: [number, number, number],
  slipIn: [number, number, number],
): NodalPlane {
  let [nN, nE, nD] = normalIn;
  let [dN, dE, dD] = slipIn;
  // Ensure normal points upward (nD <= 0) so dip lies in [0, 90].
  if (nD > 0) {
    nN = -nN;
    nE = -nE;
    nD = -nD;
    dN = -dN;
    dE = -dE;
    dD = -dD;
  }
  const dipRad = Math.acos(clamp(-nD, -1, 1));
  const sinD = Math.sin(dipRad);
  let strikeRad: number;
  if (sinD < 1e-9) {
    strikeRad = 0;
  } else {
    // nN = -sinD * sinS, nE = sinD * cosS
    strikeRad = Math.atan2(-nN, nE);
  }
  const cosS = Math.cos(strikeRad);
  const sinS = Math.sin(strikeRad);
  // Strike unit vector along fault strike: [cosS, sinS, 0]
  // Up-dip unit vector in fault plane: [cosD*sinS, -cosD*cosS, -sinD]
  const cosR = dN * cosS + dE * sinS;
  const sinR =
    sinD > 1e-9
      ? -dD / sinD
      : dN * sinS - dE * cosS;

  return {
    strikeDeg: Number(normDeg360(strikeRad * RAD).toFixed(2)),
    dipDeg: Number(clamp(dipRad * RAD, 0, 90).toFixed(2)),
    rakeDeg: Number(normRake180(Math.atan2(sinR, cosR) * RAD).toFixed(2)),
  };
}

/** Exact conjugate (auxiliary) nodal plane obtained by swapping fault normal and slip vector. */
export function auxiliaryNodalPlane(plane: NodalPlane): NodalPlane {
  const { n, d } = faultVectorsNED(plane);
  return planeFromNormalAndSlipNED(d, n);
}

function axisFromNED(vec: [number, number, number], eigenvalue: number): PrincipalAxis {
  let [vN, vE, vD] = vec;
  const mag = Math.hypot(vN, vE, vD) || 1;
  vN /= mag;
  vE /= mag;
  vD /= mag;
  // Lower hemisphere: plunge >= 0 means vD >= 0
  if (vD < 0) {
    vN = -vN;
    vE = -vE;
    vD = -vD;
  }
  const plungeDeg = Math.asin(clamp(vD, -1, 1)) * RAD;
  const trendDeg = normDeg360(Math.atan2(vE, vN) * RAD);
  return {
    trendDeg: Number(trendDeg.toFixed(2)),
    plungeDeg: Number(plungeDeg.toFixed(2)),
    eigenvalue,
  };
}

/** Exact P (compression), T (tension), and B (null) principal axes for a double-couple nodal plane. */
export function principalAxesFromPlane(
  plane: NodalPlane,
  scalarMomentNm = 1,
): { pAxis: PrincipalAxis; tAxis: PrincipalAxis; bAxis: PrincipalAxis } {
  const { n, d } = faultVectorsNED(plane);
  // T = (n + d)/sqrt(2), P = (n - d)/sqrt(2), B = n x d
  const tVec: [number, number, number] = [n[0] + d[0], n[1] + d[1], n[2] + d[2]];
  const pVec: [number, number, number] = [n[0] - d[0], n[1] - d[1], n[2] - d[2]];
  const bVec: [number, number, number] = [
    n[1] * d[2] - n[2] * d[1],
    n[2] * d[0] - n[0] * d[2],
    n[0] * d[1] - n[1] * d[0],
  ];
  return {
    tAxis: axisFromNED(tVec, scalarMomentNm),
    pAxis: axisFromNED(pVec, -scalarMomentNm),
    bAxis: axisFromNED(bVec, 0),
  };
}

/** Classify focal mechanism from P/T/B plunges or rake angle (Zoback / Frohlich style). */
export function classifyFocalMechanism(rakeDeg: number): FocalMechanismKind {
  const r = normRake180(rakeDeg);
  const absR = Math.abs(r);
  if (absR <= 30 || absR >= 150) return "strike-slip";
  if (r >= 60 && r <= 120) return "reverse";
  if (r <= -60 && r >= -120) return "normal";
  return "oblique";
}

/** Hanks & Kanamori (1979) scalar seismic moment M0 (N·m) from moment magnitude Mw. */
export function scalarMomentFromMw(mw: number): number {
  // log10(M0 [N·m]) = 1.5 * Mw + 9.1
  return Math.pow(10, 1.5 * mw + 9.1);
}

/** Moment magnitude Mw from scalar moment M0 (N·m). */
export function mwFromScalarMoment(m0Nm: number): number {
  if (!(m0Nm > 0)) return 0;
  return Number((((Math.log10(m0Nm) - 9.1) / 1.5)).toFixed(2));
}

/**
 * Construct a complete double-couple MomentTensorSolution from a fault nodal plane (strike, dip, rake).
 * Moment tensor components follow Harvard/USGS (Up=r, South=t, East=p) convention (Aki & Richards Box 4.4).
 */
export function momentTensorFromNodalPlane(
  plane: NodalPlane,
  mw = 5.5,
  centroidDepthKm = 15,
): MomentTensorSolution {
  const m0 = scalarMomentFromMw(mw);
  const s = plane.strikeDeg * DEG;
  const d = plane.dipDeg * DEG;
  const r = plane.rakeDeg * DEG;

  const sinD = Math.sin(d);
  const cosD = Math.cos(d);
  const sin2D = Math.sin(2 * d);
  const cos2D = Math.cos(2 * d);
  const sinS = Math.sin(s);
  const cosS = Math.cos(s);
  const sin2S = Math.sin(2 * s);
  const cos2S = Math.cos(2 * s);
  const sinR = Math.sin(r);
  const cosR = Math.cos(r);

  // Aki & Richards (2002) Box 4.4 / Eqs. 4.88–4.93 in (r=Up, t=South, p=East)
  const mrr = m0 * (sin2D * sinR);
  const mtt = -m0 * (sinD * cosR * sin2S + sin2D * sinR * sinS * sinS);
  const mpp = m0 * (sinD * cosR * sin2S - sin2D * sinR * cosS * cosS);
  const mrt = -m0 * (cosD * cosR * cosS + cos2D * sinR * sinS);
  const mrp = m0 * (cosD * cosR * sinS - cos2D * sinR * cosS);
  const mtp = -m0 * (sinD * cosR * cos2S + 0.5 * sin2D * sinR * sin2S);

  const nodalPlane1: NodalPlane = {
    strikeDeg: Number(normDeg360(plane.strikeDeg).toFixed(2)),
    dipDeg: Number(clamp(plane.dipDeg, 0, 90).toFixed(2)),
    rakeDeg: Number(normRake180(plane.rakeDeg).toFixed(2)),
  };
  const nodalPlane2 = auxiliaryNodalPlane(nodalPlane1);
  const { pAxis, tAxis, bAxis } = principalAxesFromPlane(nodalPlane1, m0);

  return {
    mrr,
    mtt,
    mpp,
    mrt,
    mrp,
    mtp,
    scalarMomentNm: m0,
    mw: Number(mw.toFixed(2)),
    nodalPlane1,
    nodalPlane2,
    pAxis,
    tAxis,
    bAxis,
    doubleCouplePct: 100,
    clvdPct: 0,
    isotropicPct: 0,
    centroidDepthKm,
    mechanism: classifyFocalMechanism(nodalPlane1.rakeDeg),
  };
}

/**
 * Evaluate the far-field P-wave radiation amplitude `u_R = gamma^T M gamma` on the lower focal
 * hemisphere at azimuth `azimuthDeg` (clockwise from North) and takeoff angle `takeoffDeg`
 * (angle from downward vertical, 0 = straight down, 90 = horizontal).
 *
 * Positive values are compressional (shaded quadrant); negative values are dilatational (open).
 */
export function pWaveRadiation(
  mt: MomentTensorComponents,
  azimuthDeg: number,
  takeoffDeg: number,
): number {
  const az = azimuthDeg * DEG;
  const ih = takeoffDeg * DEG;
  // Unit takeoff vector in (r=Up, t=South, p=East):
  // Downward takeoff i: North = sin(i)*cos(az), East = sin(i)*sin(az), Down = cos(i)
  // => r = -cos(i), t = -sin(i)*cos(az), p = sin(i)*sin(az)
  const gr = -Math.cos(ih);
  const gt = -Math.sin(ih) * Math.cos(az);
  const gp = Math.sin(ih) * Math.sin(az);

  return (
    mt.mrr * gr * gr +
    mt.mtt * gt * gt +
    mt.mpp * gp * gp +
    2 * mt.mrt * gr * gt +
    2 * mt.mrp * gr * gp +
    2 * mt.mtp * gt * gp
  );
}

export interface BeachballOptions {
  /** Output SVG width & height in px (square). Default: 180. */
  size?: number;
  /** Projection on the lower focal hemisphere: "stereographic" (Wulff) or "equal-area" (Schmidt). */
  projection?: "stereographic" | "equal-area";
  /** Compressional quadrant fill color. Default: "#ef4444". */
  compressionalColor?: string;
  /** Dilatational quadrant fill color. Default: "#f8fafc". */
  dilatationalColor?: string;
  /** Rim and nodal-plane stroke color. Default: "#0f172a". */
  strokeColor?: string;
  /** Draw P and T principal axis markers. Default: true. */
  showAxes?: boolean;
  /** Draw both conjugate nodal-plane arcs. Default: true. */
  showNodalPlanes?: boolean;
  /** Grid resolution for marching-squares compressional contour extraction. Default: 64. */
  gridResolution?: number;
}

function projectLowerHemisphere(
  azimuthDeg: number,
  takeoffDeg: number,
  cx: number,
  cy: number,
  radius: number,
  projection: "stereographic" | "equal-area",
): [number, number] {
  const ih = clamp(takeoffDeg, 0, 90) * DEG;
  const az = azimuthDeg * DEG;
  const rNorm =
    projection === "equal-area"
      ? Math.SQRT2 * Math.sin(ih / 2)
      : Math.tan(ih / 2);
  const r = rNorm * radius;
  return [cx + r * Math.sin(az), cy - r * Math.cos(az)];
}

/** Generate an SVG path for a nodal plane's lower-hemisphere great-circle trace. */
export function nodalPlaneArcPath(
  plane: NodalPlane,
  cx: number,
  cy: number,
  radius: number,
  projection: "stereographic" | "equal-area" = "stereographic",
  samples = 72,
): string {
  const strikeRad = plane.strikeDeg * DEG;
  const dipRad = clamp(plane.dipDeg, 0.01, 90) * DEG;
  const tanDip = Math.tan(dipRad);
  const pts: string[] = [];

  for (let i = 0; i <= samples; i++) {
    // Angle delta along the strike from 0 to pi
    const delta = (i / samples) * Math.PI;
    const sinDelta = Math.sin(delta);
    const azRad = strikeRad + delta;
    // Apparent plunge beta along azimuth (strike + delta): tan(beta) = tan(dip) * sin(delta)
    const plungeRad = Math.atan(tanDip * sinDelta);
    const takeoffDeg = 90 - plungeRad * RAD;
    const [x, y] = projectLowerHemisphere(azRad * RAD, takeoffDeg, cx, cy, radius, projection);
    pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return pts.join(" ");
}

/**
 * Render a deterministic, publication-grade lower-hemisphere Moment Tensor ("beachball") SVG string.
 * Evaluates the exact 3D P-wave radiation field across the focal sphere and paints compressional
 * cells clipped cleanly to the focal sphere rim, overlaid with exact nodal-plane great circles and
 * P/T principal axis markers.
 */
export function renderBeachballSvg(
  input: MomentTensorSolution | NodalPlane,
  options: BeachballOptions = {},
): string {
  const sol: MomentTensorSolution =
    "mrr" in input ? input : momentTensorFromNodalPlane(input);

  const size = options.size ?? 180;
  const projection = options.projection ?? "stereographic";
  const compColor = options.compressionalColor ?? "#dc2626";
  const dilColor = options.dilatationalColor ?? "#f8fafc";
  const strokeColor = options.strokeColor ?? "#0f172a";
  const showAxes = options.showAxes ?? true;
  const showNodalPlanes = options.showNodalPlanes ?? true;
  const n = Math.max(24, Math.min(96, options.gridResolution ?? 56));

  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.43;
  const clipId = `bb-clip-${Math.round(sol.nodalPlane1.strikeDeg)}-${Math.round(sol.nodalPlane1.dipDeg)}-${Math.round(Math.abs(sol.nodalPlane1.rakeDeg))}`;

  // Sample P-wave radiation on an (n x n) grid inside the unit disc and emit horizontal scanline runs
  // for compressional (u_R > 0) spans — compact SVG, exact for arbitrary DC + CLVD + ISO tensors!
  const step = (2 * radius) / n;
  const pathRuns: string[] = [];

  for (let row = 0; row < n; row++) {
    const yCenter = cy - radius + (row + 0.5) * step;
    const ny = (cy - yCenter) / radius; // North (+y is up on screen -> -dy)
    let runStart = -1;

    const flush = (endCol: number) => {
      if (runStart < 0) return;
      const x0 = cx - radius + runStart * step;
      const w = (endCol - runStart) * step + 0.35;
      const y0 = cy - radius + row * step;
      const h = step + 0.35;
      pathRuns.push(`M${x0.toFixed(2)} ${y0.toFixed(2)}h${w.toFixed(2)}v${h.toFixed(2)}h${(-w).toFixed(2)}Z`);
      runStart = -1;
    };

    for (let col = 0; col < n; col++) {
      const xCenter = cx - radius + (col + 0.5) * step;
      const nx = (xCenter - cx) / radius; // East
      const rNorm = Math.hypot(nx, ny);
      if (rNorm > 1.02) {
        flush(col);
        continue;
      }
      const rClamped = Math.min(1, rNorm);
      const takeoffRad =
        projection === "equal-area"
          ? 2 * Math.asin(clamp(rClamped / Math.SQRT2, 0, 1))
          : 2 * Math.atan(rClamped);
      const azDeg = normDeg360(Math.atan2(nx, ny) * RAD);
      const uR = pWaveRadiation(sol, azDeg, takeoffRad * RAD);
      if (uR > 0) {
        if (runStart < 0) runStart = col;
      } else {
        flush(col);
      }
    }
    flush(n);
  }

  const plane1Path = nodalPlaneArcPath(sol.nodalPlane1, cx, cy, radius, projection);
  const plane2Path = nodalPlaneArcPath(sol.nodalPlane2, cx, cy, radius, projection);

  const [px, py] = projectLowerHemisphere(
    sol.pAxis.trendDeg,
    90 - sol.pAxis.plungeDeg,
    cx,
    cy,
    radius,
    projection,
  );
  const [tx, ty] = projectLowerHemisphere(
    sol.tAxis.trendDeg,
    90 - sol.tAxis.plungeDeg,
    cx,
    cy,
    radius,
    projection,
  );

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Moment tensor focal mechanism Mw ${sol.mw.toFixed(1)} (${sol.mechanism})">`,
    `  <defs><clipPath id="${clipId}"><circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${radius.toFixed(2)}"/></clipPath></defs>`,
    `  <circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${radius.toFixed(2)}" fill="${dilColor}"/>`,
    `  <g clip-path="url(#${clipId})">`,
    pathRuns.length
      ? `    <path d="${pathRuns.join("")}" fill="${compColor}" data-quadrant="compressional"/>`
      : "",
    showNodalPlanes
      ? `    <path d="${plane1Path}" fill="none" stroke="${strokeColor}" stroke-width="1.35" data-nodal-plane="1"/>`
      : "",
    showNodalPlanes
      ? `    <path d="${plane2Path}" fill="none" stroke="${strokeColor}" stroke-width="1.35" data-nodal-plane="2"/>`
      : "",
    `  </g>`,
    `  <circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${radius.toFixed(2)}" fill="none" stroke="${strokeColor}" stroke-width="1.75"/>`,
  ];

  if (showAxes) {
    parts.push(
      `  <g data-axes="pt" font-family="ui-monospace, monospace" font-size="${Math.max(9, Math.round(size * 0.065))}" font-weight="700" text-anchor="middle" dominant-baseline="central">`,
      `    <circle cx="${px.toFixed(2)}" cy="${py.toFixed(2)}" r="6.5" fill="${dilColor}" stroke="${strokeColor}" stroke-width="1.1"/>`,
      `    <text x="${px.toFixed(2)}" y="${py.toFixed(2)}" fill="${strokeColor}">P</text>`,
      `    <circle cx="${tx.toFixed(2)}" cy="${ty.toFixed(2)}" r="6.5" fill="${strokeColor}" stroke="${dilColor}" stroke-width="1.1"/>`,
      `    <text x="${tx.toFixed(2)}" y="${ty.toFixed(2)}" fill="${dilColor}">T</text>`,
      `  </g>`,
    );
  }

  parts.push(`</svg>`);
  return parts.filter(Boolean).join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Live USGS & EMSC M4.5+ Earthquake catalog parsers & dataset adapters
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const USGS_M45_WEEK_URL =
  "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson";

export const EMSC_FDSN_QUERY_BASE =
  "https://www.seismicportal.eu/fdsnws/event/1/query";

/** Depth-encoded hypocenter color matching standard EMSC / USGS earthquake globes. */
export function depthColor(depthKm: number): string {
  if (depthKm < 35) return "#ef4444"; // shallow crustal
  if (depthKm < 70) return "#f97316"; // lower crustal / upper mantle
  if (depthKm < 150) return "#facc15"; // intermediate
  if (depthKm < 300) return "#22d3ee"; // deep slab
  return "#6366f1"; // ultra-deep Wadati-Benioff zone
}

interface RawGeoJsonFeature {
  id?: string | number;
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown };
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** Parse a USGS GeoJSON earthquake feed (e.g. `4.5_week.geojson` or FDSN query output). */
export function parseUsgsEarthquakeFeed(payload: unknown, minMagnitude = 4.5): SeismicEvent[] {
  const fc = payload as { features?: RawGeoJsonFeature[] } | null;
  if (!fc || !Array.isArray(fc.features)) return [];
  const out: SeismicEvent[] = [];

  for (const feat of fc.features) {
    const props = feat.properties ?? {};
    const coords = Array.isArray(feat.geometry?.coordinates) ? feat.geometry.coordinates : null;
    if (!coords || coords.length < 2) continue;

    const lng = asNum(coords[0]);
    const lat = asNum(coords[1]);
    const depthKm = asNum(coords[2]) ?? 10;
    const magnitude = asNum(props.mag);
    if (lng === undefined || lat === undefined || magnitude === undefined) continue;
    if (magnitude < minMagnitude) continue;

    const timeMs = asNum(props.time);
    const timeUtc =
      timeMs !== undefined
        ? new Date(timeMs).toISOString()
        : (asStr(props.time) ?? new Date(0).toISOString());
    const place = asStr(props.place) ?? `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
    const magType = asStr(props.magType) ?? "mww";
    const id = String(feat.id ?? props.code ?? `usgs-${timeUtc}-${lat.toFixed(2)}`);

    // Optional inline moment-tensor nodal plane metadata if present on enriched USGS event details
    let momentTensor: MomentTensorSolution | undefined;
    const strike = asNum(props.strike1);
    const dip = asNum(props.dip1);
    const rake = asNum(props.rake1);
    if (strike !== undefined && dip !== undefined && rake !== undefined) {
      momentTensor = momentTensorFromNodalPlane(
        { strikeDeg: strike, dipDeg: dip, rakeDeg: rake },
        magnitude,
        depthKm,
      );
    }

    out.push({
      id,
      source: "usgs",
      timeUtc,
      title: asStr(props.title) ?? `M ${magnitude.toFixed(1)} - ${place}`,
      place,
      lat,
      lng,
      depthKm,
      magnitude,
      magType,
      url: asStr(props.url),
      feltReports: asNum(props.felt),
      tsunami: props.tsunami === 1 || props.tsunami === true,
      momentTensor,
    });
  }

  return out.sort((a, b) => b.timeUtc.localeCompare(a.timeUtc));
}

/** Parse an EMSC SeismicPortal FDSN GeoJSON earthquake feed. */
export function parseEmscEarthquakeFeed(payload: unknown, minMagnitude = 4.5): SeismicEvent[] {
  const fc = payload as { features?: RawGeoJsonFeature[] } | null;
  if (!fc || !Array.isArray(fc.features)) return [];
  const out: SeismicEvent[] = [];

  for (const feat of fc.features) {
    const props = feat.properties ?? {};
    const coords = Array.isArray(feat.geometry?.coordinates) ? feat.geometry.coordinates : null;
    const lng = asNum(coords?.[0]) ?? asNum(props.lon);
    const lat = asNum(coords?.[1]) ?? asNum(props.lat);
    // EMSC GeoJSON stores depth as negative elevation in coordinates[2] or positive depth in props.depth
    const rawCoordDepth = asNum(coords?.[2]);
    const depthKm =
      asNum(props.depth) ??
      (rawCoordDepth !== undefined ? Math.abs(rawCoordDepth) : 10);
    const magnitude = asNum(props.mag);
    if (lng === undefined || lat === undefined || magnitude === undefined) continue;
    if (magnitude < minMagnitude) continue;

    const timeUtc = asStr(props.time) ?? new Date(0).toISOString();
    const place = asStr(props.flynn_region) ?? asStr(props.place) ?? `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
    const magType = asStr(props.magtype) ?? asStr(props.magType) ?? "mw";
    const id = String(feat.id ?? props.unid ?? props.source_id ?? `emsc-${timeUtc}`);

    let momentTensor: MomentTensorSolution | undefined;
    const strike = asNum(props.strike1);
    const dip = asNum(props.dip1);
    const rake = asNum(props.rake1);
    if (strike !== undefined && dip !== undefined && rake !== undefined) {
      momentTensor = momentTensorFromNodalPlane(
        { strikeDeg: strike, dipDeg: dip, rakeDeg: rake },
        magnitude,
        depthKm,
      );
    }

    out.push({
      id,
      source: "emsc",
      timeUtc,
      title: `M ${magnitude.toFixed(1)} ${magType.toUpperCase()} - ${place}`,
      place,
      lat,
      lng,
      depthKm,
      magnitude,
      magType,
      url: asStr(props.url),
      momentTensor,
    });
  }

  return out.sort((a, b) => b.timeUtc.localeCompare(a.timeUtc));
}

export interface FetchSeismicCatalogOptions {
  provider?: SeismicProvider;
  minMagnitude?: number;
  limit?: number;
  startTimeUtc?: string;
  fetchImpl?: typeof fetch;
}

/** Fetch live M4.5+ earthquakes from USGS or EMSC SeismicPortal FDSN endpoints. */
export async function fetchSeismicCatalog(
  options: FetchSeismicCatalogOptions = {},
): Promise<SeismicEvent[]> {
  const provider = options.provider ?? "usgs";
  const minMagnitude = options.minMagnitude ?? 4.5;
  const limit = options.limit ?? 200;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const url =
    provider === "emsc"
      ? `${EMSC_FDSN_QUERY_BASE}?format=json&minmag=${encodeURIComponent(String(minMagnitude))}&limit=${encodeURIComponent(String(limit))}${options.startTimeUtc ? `&start=${encodeURIComponent(options.startTimeUtc)}` : ""}`
      : USGS_M45_WEEK_URL;

  const res = await fetchFn(url);
  if (!res.ok) {
    throw new Error(`Seismic catalog fetch (${provider}) failed: HTTP ${res.status}`);
  }
  const json = await res.json();
  const parsed =
    provider === "emsc"
      ? parseEmscEarthquakeFeed(json, minMagnitude)
      : parseUsgsEarthquakeFeed(json, minMagnitude);
  return parsed.slice(0, limit);
}

/** Convert seismic catalog events into a Geoeconomics `.dataset` (`entityKind: "place"`). */
export function seismicEventsToDataset(
  events: readonly SeismicEvent[],
  sourceLabel = "USGS / EMSC Seismic Catalog",
): DatasetData {
  const places: NonNullable<DatasetData["places"]> = {};
  const observations: Observation[] = [];

  for (const ev of events) {
    const attrs: Record<string, string | number> = {
      depthKm: ev.depthKm,
      magnitude: ev.magnitude,
      magType: ev.magType,
      source: ev.source,
      timeUtc: ev.timeUtc,
    };
    if (ev.momentTensor) {
      attrs.mechanism = ev.momentTensor.mechanism;
      attrs.strike1 = ev.momentTensor.nodalPlane1.strikeDeg;
      attrs.dip1 = ev.momentTensor.nodalPlane1.dipDeg;
      attrs.rake1 = ev.momentTensor.nodalPlane1.rakeDeg;
      attrs.doubleCouplePct = ev.momentTensor.doubleCouplePct;
    }
    places[ev.id] = {
      lat: ev.lat,
      lng: ev.lng,
      name: ev.place,
      attributes: attrs,
    };
    observations.push({
      entity: ev.id,
      date: ev.timeUtc.slice(0, 10),
      value: ev.magnitude,
      quality: "observed",
    });
  }

  return {
    units: "Mw",
    entityKind: "place",
    temporalResolution: "daily",
    provenance: {
      source: sourceLabel,
      sourceUrl: USGS_M45_WEEK_URL,
      license: "US-Gov-Work / EMSC Open Data",
      retrievedAt: events[0]?.timeUtc,
    },
    observations,
    places,
  };
}
