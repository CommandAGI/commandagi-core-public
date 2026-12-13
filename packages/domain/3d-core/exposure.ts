/**
 * EXPOSURE AND WHITE BALANCE AS A CAMERA SETS THEM — from scene luminance (cd/m²) to a picture's
 * linear value, by the standards camera makers state their settings in, so a render's brightness is a
 * camera's decision about a physical scene and not a number tuned until a picture looks right.
 *
 * - **The sensor.** ISO 12232's standard output sensitivity (SOS, what CIPA DC-004 has cameras report):
 *   a focal-plane exposure H = 10/S lux·s gives the sRGB value 118, i.e. linear 0.18. The focal-plane
 *   exposure of a scene luminance L is H = q·L·t/N² with q = 0.65 (ISO 12232's lens factor: transmission,
 *   vignetting and the cos⁴ law at the centre). So a linear value is 0.018·q·S·t/N² · L.
 * - **The meters.** A reflected-light meter (ISO 2720, K = 12.5) chooses N²/t = L̄·S/K for the frame's
 *   mean luminance L̄ (averaging metering); an incident-light meter (C = 250) chooses N²/t = E·S/C for
 *   the illuminance on it. A camera's own settings (EXIF: t, N, S) can be given instead.
 * - **White balance.** Bradford's chromatic adaptation from the scene's illuminant to D65 (sRGB's white),
 *   the "auto" a camera approximates; or none (a D65 "daylight" setting).
 * - **The picture.** Linear sRGB, clipped at 1, through the sRGB curve (`spectrum.ts` srgbEncode): no film
 *   shoulder, no camera's own tone curve (none is published).
 *
 * Pure: numbers in, numbers out.
 */

/** ISO 12232's lens factor q. */
export const LENS_FACTOR_Q = 0.65;
/** ISO 2720's reflected-light meter constant K (cd·s/m²), the common 12.5. */
export const REFLECTED_METER_K = 12.5;
/** ISO 2720's incident-light meter constant C for a flat receptor (lux·s), 250. */
export const INCIDENT_METER_C = 250;
/** The linear value standard output sensitivity puts its reference exposure at (sRGB 118). */
const SOS_LINEAR = 0.18;

/** A camera's settings: exposure time (s), f-number and ISO speed (SOS). */
export interface CameraSettings {
  exposureTimeS: number;
  fNumber: number;
  iso: number;
}

/** The factor from scene luminance (cd/m²) to a linear picture value at a camera's settings. */
export function exposureScale(c: CameraSettings): number {
  if (!(c.exposureTimeS > 0 && c.fNumber > 0 && c.iso > 0)) throw new Error(`exposureScale: settings ${JSON.stringify(c)} are not positive`);
  return ((SOS_LINEAR / 10) * LENS_FACTOR_Q * c.iso * c.exposureTimeS) / (c.fNumber * c.fNumber);
}

/** The factor a reflected-light meter reading the frame's mean luminance (cd/m²) chooses: independent of S. */
export function averageMeterScale(meanLuminance: number, k = REFLECTED_METER_K): number {
  if (!(meanLuminance > 0)) throw new Error(`averageMeterScale: mean luminance ${meanLuminance} is not positive`);
  return ((SOS_LINEAR / 10) * LENS_FACTOR_Q * k) / meanLuminance;
}

/** The factor an incident-light meter reading `illuminanceLux` chooses. */
export function incidentMeterScale(illuminanceLux: number, c = INCIDENT_METER_C): number {
  if (!(illuminanceLux > 0)) throw new Error(`incidentMeterScale: illuminance ${illuminanceLux} is not positive`);
  return ((SOS_LINEAR / 10) * LENS_FACTOR_Q * c) / illuminanceLux;
}

/** EV100 of a camera's settings: log₂(N²/t) − log₂(S/100). */
export function ev100(c: CameraSettings): number {
  return Math.log2((c.fNumber * c.fNumber) / c.exposureTimeS) - Math.log2(c.iso / 100);
}

type Mat3 = [number, number, number, number, number, number, number, number, number];
const BRADFORD: Mat3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const BRADFORD_INV: Mat3 = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
/** D65's white point, XYZ with Y = 1. */
export const D65_XYZ: readonly [number, number, number] = [0.95047, 1, 1.08883];

const mul = (m: Mat3, v: readonly number[]): [number, number, number] => [
  m[0] * v[0]! + m[1] * v[1]! + m[2] * v[2]!,
  m[3] * v[0]! + m[4] * v[1]! + m[5] * v[2]!,
  m[6] * v[0]! + m[7] * v[1]! + m[8] * v[2]!,
];
const mulM = (a: Mat3, b: Mat3): Mat3 => {
  const o = new Array<number>(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j]! += a[i * 3 + k]! * b[k * 3 + j]!;
  return o;
};
const SRGB_TO_XYZ: Mat3 = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
const XYZ_TO_SRGB: Mat3 = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252];

/**
 * The 3 × 3 matrix (row-major) that white-balances linear sRGB for an illuminant given in XYZ: Bradford
 * adaptation of that illuminant to D65, keeping its luminance. The identity for a D65 illuminant.
 */
export function whiteBalanceMatrix(illuminantXyz: readonly number[]): Mat3 {
  const Y = illuminantXyz[1]!;
  if (!(Y > 0)) throw new Error(`whiteBalanceMatrix: illuminant ${illuminantXyz.join(",")} has no luminance`);
  const src = mul(BRADFORD, illuminantXyz.map((v) => v / Y));
  const dst = mul(BRADFORD, D65_XYZ);
  const scale: Mat3 = [dst[0] / src[0], 0, 0, 0, dst[1] / src[1], 0, 0, 0, dst[2] / src[2]];
  return mulM(XYZ_TO_SRGB, mulM(BRADFORD_INV, mulM(scale, mulM(BRADFORD, SRGB_TO_XYZ))));
}

/** Apply a row-major 3 × 3 matrix to a colour. */
export function applyMatrix(m: readonly number[], rgb: readonly number[]): [number, number, number] {
  return mul(m as Mat3, rgb);
}

