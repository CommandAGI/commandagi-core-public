/**
 * THE GROUND'S METER: the exposure of the viewer's picture, from the light and from the frame (docs/research/
 * matrix-photoreal.md § the viewer's picture).
 *
 *   - **The light sets it.** An incident-light meter at the eye (ISO 2720, C 250; 3d-core exposure.ts) reads the sun's
 *     and the sky's light on level ground, one stop up (`COMPENSATION_EV`: at the Golden Gate's noon that puts ground of
 *     albedo 0.12 at sRGB 144 and the sky 10° up at (139, 161, 189), a light blue over bright ground, as a photograph
 *     shows it). A low sun's dim light is exposed up by the same rule.
 *   - **The frame keeps its whites.** The ground and what stands on it are read from the drawn frame (the sky left out,
 *     the haze in front included): where the brightest `HIGHLIGHT_SHARE` of it would pass sRGB `HIGHLIGHT_SRGB` through
 *     ACES Filmic, the exposure comes down until it does not, by `MAX_DOWN_EV` at most, as an eye closes to a bright
 *     view. It never goes up: an averaging meter over the photos darkened the whole picture, a navy sky over the bay
 *     (2026-11-07). The sun's specular glints (on the water, on glass) are the top fraction of a percent, and a camera
 *     lets them clip, so the brightest 2 % are read, not the brightest one.
 *
 * Pure: luminances in, an exposure out (and the shader text that un-develops a photo).
 */
import type * as THREE from "three";
import { incidentMeterScale } from "@commandagi/3d-core/exposure";

/** The incident meter's compensation: the picture at the light's exposure, one stop up (see above). */
export const COMPENSATION_EV = 1;
/**
 * The picture's linear value (before the tone curve) of ground of albedo 1 under the light's exposure, whatever the
 * light: the incident meter's scale is C·q·0.018/E, and the ground's luminance ρ·E/π, so their product is ρ·C·q·0.018/π
 * (×2 for the compensation): 1.862. An orthophoto is a picture already developed (NAIP's pixels are stretched for the
 * eye, under the flight's own noon sun), so the ground's albedo is its pixel un-developed by the same curve at this
 * value (terrainLayer's ground material): level ground lit by the sun and the sky then shows the photo's own tones,
 * as an incident meter keeps a grey card's at any sun; slopes, shadows and the sky follow the sun. Read as albedo directly, a mid-grey pixel (sRGB 128) was ground of 0.21 drawn at
 * sRGB 170, and every bright surface was pressed into the curve's last 20 values: the washed-out bay of 2026-11-07.
 */
export const PHOTO_EXPOSURE = (incidentMeterScale(1) * 2 ** COMPENSATION_EV) / Math.PI;
/** The brightest albedo an un-developed photo pixel stands for (a white roof, fresh snow). */
export const PHOTO_MAX_ALBEDO = 0.9;

/** A photo's linear value (one channel, 0–1) as albedo: un-developed through ACES Filmic at `PHOTO_EXPOSURE`. */
export function photoAlbedo(linear: number): number {
  const y = Math.min(0.97, Math.max(0, linear));
  const qa = 1 - 0.983729 * y, qb = 0.0245786 - 0.432951 * y, qc = -(0.000090537 + 0.238081 * y);
  const x = (-qb + Math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa);
  return Math.min(PHOTO_MAX_ALBEDO, (0.6 * x) / PHOTO_EXPOSURE);
}

/** `photoAlbedo` in a fragment shader, on `diffuseColor.rgb` (the ground's photo, a roof's). */
export const PHOTO_ALBEDO_GLSL = `{
  vec3 y = clamp(diffuseColor.rgb, 0.0, 0.97);
  vec3 qa = 1.0 - 0.983729 * y, qb = 0.0245786 - 0.4329510 * y, qc = -(0.000090537 + 0.238081 * y);
  vec3 x = (-qb + sqrt(qb * qb - 4.0 * qa * qc)) / (2.0 * qa);
  diffuseColor.rgb = min(vec3(${PHOTO_MAX_ALBEDO.toFixed(3)}), 0.6 * x / ${PHOTO_EXPOSURE.toFixed(5)});
}`;

/** A material whose map is a photo, drawn with the photo's colour un-developed into albedo (a roof wears its tile's photo). */
export function photoAsAlbedo<M extends THREE.Material>(m: M, key: string): M {
  m.customProgramCacheKey = () => key;
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>\n#ifdef USE_MAP\n${PHOTO_ALBEDO_GLSL}\n#endif`);
  };
  return m;
}

/** The highest sRGB value the brightest ground may reach through the tone curve. */
export const HIGHLIGHT_SRGB = 240;
/** The share of the ground's pixels allowed above it. */
export const HIGHLIGHT_SHARE = 0.02;
/**
 * How far (stops) the frame may bring the exposure down from the light's: a bound against a broken reading, not a
 * rule of the picture. Under a low sun the incident meter reads the dim light on level ground (about 1,000 lux at 1.6°
 * over Hong Kong) while the air along the view is lit by the beam: at 1.5 stops the frame was a cream-white field
 * (2026-11-07). A camera at sunset exposes for the bright air, and so does this.
 */
export const MAX_DOWN_EV = 8;
/** Fewer ground pixels than this share of the reading: the light's exposure stands (a view of the sky alone). */
export const MIN_GROUND_SHARE = 0.05;

/** three.js's ACES Filmic on a grey value (its input matrix and its output matrix each keep grey grey), linear out. */
export function acesFilmicGrey(v: number): number {
  const x = Math.max(0, v) / 0.6;
  const y = (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081);
  return Math.min(1, Math.max(0, y));
}

/** The grey value ACES Filmic maps to linear `y` (y < 1). */
export function acesFilmicGreyInverse(y: number): number {
  let lo = 0, hi = 1e4;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (acesFilmicGrey(mid) < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const srgbToLinear = (s: number) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
/** The highest grey value before the tone curve that stays at or under `HIGHLIGHT_SRGB`. */
const HIGHLIGHT_IN = acesFilmicGreyInverse(srgbToLinear(HIGHLIGHT_SRGB / 255));

/**
 * The exposure that holds a light of this luminance (cd/m²) at the highlight (`HIGHLIGHT_SRGB`): what a camera at night
 * is set by, the lit windows it looks at. The incident meter reads the night's light on the ground (the moon's, the
 * sky's: a thousandth of a lux and less) and the frame's meter reads the ground alone, so every lit window clipped
 * and a city at 21:30 was cream slabs on black (2026-11-24). By day this is far over the light's exposure and binds
 * nothing.
 */
export function lightsScale(luminanceCdM2: number): number {
  return luminanceCdM2 > 0 ? HIGHLIGHT_IN / luminanceCdM2 : Infinity;
}

export interface GroundMeterReading {
  /** The factor from luminance (cd/m²) to the picture's linear value before the tone curve. */
  scale: number;
  /** Stops from the light's exposure (≤ 0). */
  ev: number;
  /** What set it: the light, or the frame's highlights. */
  by: "light" | "highlights";
  highlightCdM2: number;
  groundShare: number;
}

/**
 * The exposure for a frame whose ground pixels have these luminances (cd/m²; the caller leaves out the pixels that are
 * not ground), of `pixels` pixels in all, under the light's exposure `lightScale` (the incident meter's, compensated).
 * Null: too little ground to read.
 */
export function meterGround(luminances: ArrayLike<number>, pixels: number, lightScale: number): GroundMeterReading | null {
  const n = luminances.length;
  if (!(lightScale > 0) || n < Math.max(1, MIN_GROUND_SHARE * pixels)) return null;
  const sorted = Float64Array.from(luminances).sort();
  const highlight = sorted[Math.min(n - 1, Math.floor((1 - HIGHLIGHT_SHARE) * n))]!;
  const fit = highlight > 0 ? HIGHLIGHT_IN / highlight : Infinity;
  const scale = Math.max(lightScale * 2 ** -MAX_DOWN_EV, Math.min(lightScale, fit));
  return { scale, ev: Math.log2(scale / lightScale), by: scale < lightScale ? "highlights" : "light", highlightCdM2: highlight, groundShare: n / pixels };
}

/** An eye's adaptation: the exposure moves toward the meter's in log space with this time constant (s). */
export const ADAPT_S = 0.8;

/** The exposure after `dtS` seconds of adapting from `shown` toward `target` (both scales). */
export function adapt(shown: number, target: number, dtS: number): number {
  if (!(shown > 0)) return target;
  const k = 1 - Math.exp(-Math.max(0, dtS) / ADAPT_S);
  return Math.exp(Math.log(shown) + (Math.log(target) - Math.log(shown)) * k);
}

/**
 * THE NIGHT'S TONE CURVE. ACES Filmic has a toe: under about a hundredth of the highlight it draws black. By day
 * that is a photograph's contrast. At night it hides what an adapted eye sees beside a lit window: the city's glow on
 * the sky (a few hundredths of a cd/m² beside windows of tens), a street between its lamps. So as the exposure opens
 * past daylight's (the scale `NIGHT_TONE_FROM`, the light of about 170 lx on the ground, to `NIGHT_TONE_FULL`, about
 * 85 lx: where the eye leaves photopic vision), the curve becomes the photoreceptor's response (Naka and Rushton
 * 1966, exponent 1: Reinhard's curve), R = u(1 + u/W²)/(1 + u) with u the luminance over `NIGHT_TONE_SIGMA`, white at
 * `NIGHT_TONE_WHITE`, on the luminance alone with the colour's ratios kept. It is one curve for the whole frame, the
 * same for every pixel, and it never raises a darker pixel over a brighter one: what is unlit stays the darkest thing
 * in the picture, and a surface a thousandth as bright as a window is drawn a hundredth as bright, not black.
 */
export const NIGHT_TONE_FROM = 0.035;
export const NIGHT_TONE_FULL = 0.07;
/** The picture's linear value (luminance × the exposure's scale) at which the night's curve gives half of its range. */
export const NIGHT_TONE_SIGMA = 0.58;
/** The picture's linear value drawn white by the night's curve. */
export const NIGHT_TONE_WHITE = 8;

/** The share of the night's curve at an exposure (the scale from cd/m² to the picture's linear value). */
export function nightToneShare(scale: number): number {
  const t = Math.min(1, Math.max(0, (Math.log(Math.max(scale, 1e-12)) - Math.log(NIGHT_TONE_FROM)) / (Math.log(NIGHT_TONE_FULL) - Math.log(NIGHT_TONE_FROM))));
  return t * t * (3 - 2 * t);
}

/** The night's curve on a grey value before the curve (linear out, 0–1). */
export function nightToneGrey(v: number): number {
  const u = Math.max(0, v) / NIGHT_TONE_SIGMA, w = NIGHT_TONE_WHITE / NIGHT_TONE_SIGMA;
  return Math.min(1, (u * (1 + u / (w * w))) / (1 + u));
}

/** A grey value through the picture's curve at an exposure: ACES Filmic by day, the night's curve as the exposure opens. */
export function pictureToneGrey(v: number, scale: number): number {
  const n = nightToneShare(scale);
  return acesFilmicGrey(v) * (1 - n) + nightToneGrey(v) * n;
}

/**
 * three's `CustomToneMapping` as the picture's curve (`pictureToneGrey`), for `ShaderChunk.tonemapping_pars_fragment`:
 * `unit` is the scene's light unit (the renderer's `toneMappingExposure` is the scale over it).
 */
export function pictureToneGlsl(unit: number): string {
  const f = (n: number) => n.toExponential(6);
  // Every fragment of every material runs this, so by day it is ACES alone and at night the night's curve alone.
  return `vec3 CustomToneMapping( vec3 color ) {
	float scale = toneMappingExposure * ${f(unit)};
	if ( scale <= ${f(NIGHT_TONE_FROM)} ) return ACESFilmicToneMapping( color );
	vec3 x = max( color * toneMappingExposure, vec3( 0.0 ) );
	float y = dot( x, vec3( 0.2126, 0.7152, 0.0722 ) );
	float u = y / ${f(NIGHT_TONE_SIGMA)};
	float r = u * ( 1.0 + u / ${f((NIGHT_TONE_WHITE / NIGHT_TONE_SIGMA) ** 2)} ) / ( 1.0 + u );
	vec3 night = min( x * ( r / max( y, 1e-9 ) ), vec3( 1.0 ) );
	if ( scale >= ${f(NIGHT_TONE_FULL)} ) return night;
	return mix( ACESFilmicToneMapping( color ), night, smoothstep( ${f(Math.log(NIGHT_TONE_FROM))}, ${f(Math.log(NIGHT_TONE_FULL))}, log( scale ) ) );
}`;
}
