// Moved from old commandagi's sim-core (deleted in wave G finish, sim): the authored LIGHTS of a 3D document — emitter,
// spectrum and the free-space irradiance closed forms — which the api-worker's optics tool answers from. The ray
// rungs and the solver went with sim-core; the one engine's 2-D optics is packages/domain/world/sim-optics.js.
/**
 * OPTICS CORE — what every rung of the light-transport ladder shares.
 *
 * Extracted so `optics.ts` (rung 0, closed forms) and `optics-ray.ts` (rung 1, sequential ray
 * transport) can both build on it WITHOUT an import cycle. The factory that chooses between the rungs
 * lives in `optics.ts` and imports the ray kernel, so anything the ray kernel needed FROM rung 0 would
 * close the loop. One direction only: core knows about no rung, and every rung knows core.
 *
 * Holds the emitter model and its authored spectrum, the analytic irradiance closed forms, ray/segment
 * geometry, the receiver model, and the reading a detector reports. The physics of a PARTICULAR rung
 * lives with that rung.
 *
 * Pure: no three.js, no store, no DOM. Engine units are MILLIMETRES; radiometry is SI, so distances
 * convert at the boundary and the conversion happens in exactly one place ({@link MM_TO_M}).
 */

import type { DynamicsSource, DynamicsSpec } from "./dynamics";
import {
  addSpectra,
  blackbodySpectrum,
  componentNuHz,
  frequencyHz,
  emissionSpectrum,
  laserLine,
  scaleSpectrum,
  totalPowerW,
  wavelengthNm,
  type Spectrum,
} from "./spectrum";

export const MM_TO_M = 1e-3;

export type Params = Record<string, number | string | boolean> | undefined;

export function num(p: Params, k: string, d: number): number {
  const v = p?.[k];
  return typeof v === "number" && Number.isFinite(v) ? v : d;
}
export function str(p: Params, k: string): string | undefined {
  const v = p?.[k];
  return typeof v === "string" ? v : undefined;
}
export function optNum(p: Params, k: string): number | undefined {
  const v = p?.[k];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export type V3 = [number, number, number];

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: V3) => Math.sqrt(dot(a, a));
export function norm(a: V3): V3 {
  const l = len(a);
  if (l <= 0) throw new Error("cannot normalize a zero-length vector");
  return [a[0] / l, a[1] / l, a[2] / l];
}

// ── The emitter ─────────────────────────────────────────────────────────────────────────────────────

/** How an emitter distributes its power over direction. */
export type LightProfile = "point" | "collimated" | "gaussian";

/** An authored light, resolved from a {@link DynamicsSource} of kind `"light"`. */
export interface LightEmitter {
  id: string;
  at: V3;
  /** Beam axis. Required for `collimated`/`gaussian`; absent for an isotropic point. */
  dir?: V3;
  profile: LightProfile;
  /** The full emitted spectrum. Total power is `totalPowerW(spectrum)`. */
  spectrum: Spectrum;
  /** Beam waist radius w₀ (mm) — `gaussian` only. */
  waistMm?: number;
  /** Beam radius (mm) — `collimated` only. */
  beamRadiusMm?: number;
  /** Full-angle divergence (radians) — `collimated` only; `gaussian` derives divergence from w₀ and λ. */
  divergenceRad?: number;
}

/**
 * Build the emitted spectrum from a source's SCALAR params.
 *
 * `DynamicsSource.params` is `Record<string, number | string | boolean>` and cannot hold a `Spectrum`,
 * and widening it would leak optics types into every other family's source type. So the spectrum is
 * authored as scalars and constructed here — which is also the form a UI number field can actually
 * edit. See the plan's fork 1.
 */
/**
 * The frequency window a continuum source emits over, from optional `nmLo`/`nmHi` params.
 *
 * Note the inversion: a LOW wavelength is a HIGH frequency, so `nmLo` bounds `nuHiHz`. Getting that
 * backwards produces an empty spectrum rather than an error, which is why it is written once here
 * instead of at each call site.
 */
function bandOf(s: DynamicsSource): { bands: number; nuLoHz?: number; nuHiHz?: number } {
  const bands = Math.max(1, Math.round(num(s.params, "bands", 48)));
  const nmLo = optNum(s.params, "nmLo");
  const nmHi = optNum(s.params, "nmHi");
  if (nmLo !== undefined && nmHi !== undefined && !(nmHi > nmLo)) {
    throw new Error(`light "${s.id}": nmHi (${nmHi}) must exceed nmLo (${nmLo})`);
  }
  return {
    bands,
    ...(nmHi === undefined ? {} : { nuLoHz: frequencyHz(nmHi) }),
    ...(nmLo === undefined ? {} : { nuHiHz: frequencyHz(nmLo) }),
  };
}

export function spectrumFromSource(s: DynamicsSource): Spectrum {
  const powerW = num(s.params, "powerW", s.rate ?? 1);
  if (powerW < 0) throw new Error(`light "${s.id}": powerW must be non-negative, got ${powerW}`);
  const kind = str(s.params, "spectrumKind") ?? "line";
  switch (kind) {
    case "line": {
      const nm = num(s.params, "nm", 550);
      if (!(nm > 0)) throw new Error(`light "${s.id}": nm must be positive, got ${nm}`);
      return laserLine(nm, powerW);
    }
    case "blackbody": {
      const t = num(s.params, "temperatureK", 0);
      if (!(t > 0)) {
        throw new Error(`light "${s.id}": spectrumKind "blackbody" needs a positive temperatureK`);
      }
      // Authored as TOTAL radiated power, so the emitting area is whatever reproduces it. Sampling the
      // visible window alone would silently discard the IR a hot body puts most of its power into, so
      // by default the FULL thermal spectrum is built and then normalized to the authored power.
      //
      // `nmLo`/`nmHi` narrow that band, and exist because an unbounded thermal source is genuinely
      // unusable at rung 1: a 5778 K blackbody has components out past 40 µm, and every published
      // Sellmeier fit stops in the near IR, so refracting one through real glass hits the validity
      // guard on a component carrying almost no power. That is the guard working — the fix is for the
      // source to say what band it emits, which is also what a real filtered lamp or a monochromator
      // physically IS, rather than for the glass to pretend it has data it does not have.
      const shape = blackbodySpectrum(t, 1, bandOf(s));
      const emitted = totalPowerW(shape);
      if (!(emitted > 0)) throw new Error(`light "${s.id}": blackbody at ${t}K radiates nothing`);
      return scaleSpectrum(shape, powerW / emitted);
    }
    case "flame": {
      const species = str(s.params, "species");
      if (!species) {
        throw new Error(
          `light "${s.id}": spectrumKind "flame" needs a species (Na, Sr, Ba, Cu, K)`,
        );
      }
      const t = optNum(s.params, "temperatureK");
      const lineFraction = Math.min(1, Math.max(0, num(s.params, "lineFraction", 0.5)));
      const lines = emissionSpectrum(species, powerW * (t === undefined ? 1 : lineFraction));
      if (t === undefined) return lines;
      // A pyrotechnic star is a hot particle: a blackbody continuum at its burn temperature with the
      // salt's emission lines on top. Both halves are real and the split between them is authored.
      const shape = blackbodySpectrum(t, 1, { ...bandOf(s), bands: num(s.params, "bands", 32) });
      const emitted = totalPowerW(shape);
      if (!(emitted > 0)) throw new Error(`light "${s.id}": blackbody at ${t}K radiates nothing`);
      return addSpectra(lines, scaleSpectrum(shape, (powerW * (1 - lineFraction)) / emitted));
    }
    default:
      throw new Error(
        `light "${s.id}": unknown spectrumKind "${kind}" — expected line, blackbody or flame`,
      );
  }
}

/** Resolve the authored `"light"` sources into emitters, validating each one's required geometry. */
export function lightsFrom(spec: DynamicsSpec): LightEmitter[] {
  const out: LightEmitter[] = [];
  for (const s of spec.sources ?? []) {
    if (s.enabled === false || s.kind !== "light") continue;
    const profileRaw = str(s.params, "profile") ?? (s.dir ? "collimated" : "point");
    if (profileRaw !== "point" && profileRaw !== "collimated" && profileRaw !== "gaussian") {
      throw new Error(`light "${s.id}": unknown profile "${profileRaw}"`);
    }
    const profile: LightProfile = profileRaw;
    if (profile !== "point" && !s.dir) {
      throw new Error(`light "${s.id}": profile "${profile}" needs a beam direction (dir)`);
    }
    const emitter: LightEmitter = {
      id: s.id,
      at: [s.at[0], s.at[1], s.at[2]],
      profile,
      spectrum: spectrumFromSource(s),
      ...(s.dir ? { dir: norm([s.dir[0], s.dir[1], s.dir[2]]) } : {}),
    };
    if (profile === "gaussian") {
      const w0 = num(s.params, "waistMm", s.radius ?? 1);
      if (!(w0 > 0)) throw new Error(`light "${s.id}": gaussian profile needs a positive waistMm`);
      emitter.waistMm = w0;
    }
    if (profile === "collimated") {
      const r = num(s.params, "beamRadiusMm", s.radius ?? 1);
      if (!(r > 0))
        throw new Error(`light "${s.id}": collimated profile needs a positive beamRadiusMm`);
      emitter.beamRadiusMm = r;
      emitter.divergenceRad = Math.max(0, num(s.params, "divergenceRad", 0));
    }
    out.push(emitter);
  }
  return out;
}

// ── Analytic irradiance ─────────────────────────────────────────────────────────────────────────────

/**
 * The spectrum ARRIVING at a point from an emitter, before any occlusion or medium.
 *
 * Each profile is a closed form, and each is exact:
 *   • point      — E = Φ/4πr², isotropic. The definition of a point source.
 *   • collimated — Φ spread over the beam's cross-section, which grows with divergence:
 *                  A(z) = π(r₀ + z·tan(θ/2))². Outside the cone, nothing.
 *   • gaussian   — I(r,z) = (2Φ/πw(z)²)·exp(−2r²/w(z)²) with w(z) = w₀√(1+(z/z_R)²) and
 *                  z_R = πw₀²/λ. The Rayleigh range depends on WAVELENGTH, so a Gaussian beam
 *                  diverges differently per component and this is evaluated PER COMPONENT — which is
 *                  the whole reason the ray carries a spectrum rather than a colour.
 *
 * Returns a spectrum whose components carry W/m² rather than W. Same sparse structure; the caller
 * knows which quantity it asked for.
 */
export function irradianceFrom(light: LightEmitter, point: V3): Spectrum {
  const d = sub(point, light.at);
  const rMm = len(d);
  if (rMm <= 1e-9) throw new Error(`irradiance is singular AT the emitter "${light.id}"`);
  const rM = rMm * MM_TO_M;

  switch (light.profile) {
    case "point": {
      const factor = 1 / (4 * Math.PI * rM * rM);
      return scaleSpectrum(light.spectrum, factor);
    }
    case "collimated": {
      const axis = light.dir!;
      const zMm = dot(d, axis);
      if (zMm <= 0) return { components: [] }; // behind the emitter
      const offAxisMm = Math.sqrt(Math.max(0, rMm * rMm - zMm * zMm));
      const halfAngle = (light.divergenceRad ?? 0) / 2;
      const radiusMm = light.beamRadiusMm! + zMm * Math.tan(halfAngle);
      if (offAxisMm > radiusMm) return { components: [] }; // outside the cone
      const areaM2 = Math.PI * (radiusMm * MM_TO_M) ** 2;
      return scaleSpectrum(light.spectrum, 1 / areaM2);
    }
    case "gaussian": {
      const axis = light.dir!;
      const zMm = dot(d, axis);
      if (zMm <= 0) return { components: [] };
      const offAxisMm = Math.sqrt(Math.max(0, rMm * rMm - zMm * zMm));
      const w0M = light.waistMm! * MM_TO_M;
      const zM = zMm * MM_TO_M;
      const rOffM = offAxisMm * MM_TO_M;
      // PER COMPONENT: the Rayleigh range is wavelength-dependent, so red and blue in the same beam
      // do not have the same spot size at the same distance.
      return {
        components: light.spectrum.components.map((c) => {
          const nuHz = c.kind === "line" ? c.nuHz : 0.5 * (c.nuLoHz + c.nuHiHz);
          const lambdaM = wavelengthNm(nuHz) * 1e-9;
          const zR = (Math.PI * w0M * w0M) / lambdaM;
          const wZ = w0M * Math.sqrt(1 + (zM / zR) ** 2);
          const peak = (2 * c.powerW) / (Math.PI * wZ * wZ);
          return { ...c, powerW: peak * Math.exp((-2 * rOffM * rOffM) / (wZ * wZ)) };
        }),
      };
    }
  }
}

// ── Visibility ──────────────────────────────────────────────────────────────────────────────────────

