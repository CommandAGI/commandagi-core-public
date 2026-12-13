/**
 * Clouds over the physical sky (docs/worlds-and-runs.md § the Matrix's sky): the weather stream's cloud cover for the
 * hour (observed: what fraction of the sky is cloud, total and by layer when the record has them) drawn as layers whose
 * shape is synthetic (value noise over each layer's plane, cut at the cover's quantile so that the covered fraction of
 * the plane is the cover).
 *
 * Each layer is a plane at a height (on the Earth's sphere) with a vertical optical depth. Its opacity along a ray is
 * 1 − exp(−τ / |cos|) where its shape says cloud. A cloud's radiance is the light falling on its top (the beam and the
 * clear sky) through a two-stream conservative layer: transmitted 1 / (1 + ¾(1 − g)τ) seen from below, reflected the
 * rest seen from above (Bohren 1987's two-stream, g 0.85 for water clouds). The heights and depths are typical values
 * of each layer (synthetic), not this hour's; the shape is not the sky's. The sun's beam on the ground is cut by the
 * expected cover along it (not the cloud in the sun's line), so a scene has no cloud shadows.
 *
 * Pure: no DOM, network or GPU. The sky picture is skyEquirect's layout (rows bottom-up, linear sRGB).
 */
import type { GroundProvenance } from "@commandagi/geo-core/ground-sources";

/** The hour's cloud cover, as the weather stream records it: fractions of the sky in [0, 1]. */
export interface CloudCover {
  total: number;
  low?: number;
  mid?: number;
  high?: number;
  /** The hour the cover is of (ISO). */
  observedAt?: string;
  /** Who gave it: the weather stream's source. */
  source: string;
  licence?: string;
}

export type CloudLayerName = "low" | "mid" | "high";

export interface CloudLayer {
  name: CloudLayerName;
  /** The layer's height above sea level (m). */
  heightM: number;
  /** Its cover: the fraction of its plane that is cloud. */
  cover: number;
  /** Its vertical optical depth where it is cloud. */
  opticalDepth: number;
  /** The size of its shape's largest feature (m). */
  featureM: number;
}

/**
 * Typical layers (synthetic): a stratocumulus deck at 1.2 km (τ 12), altocumulus at 4 km (τ 6), cirrus at 9 km (τ 0.5),
 * with the feature sizes of each.
 */
export const CLOUD_LAYERS: Readonly<Record<CloudLayerName, Omit<CloudLayer, "cover">>> = Object.freeze({
  low: { name: "low", heightM: 1_200, opticalDepth: 12, featureM: 3_000 },
  mid: { name: "mid", heightM: 4_000, opticalDepth: 6, featureM: 6_000 },
  high: { name: "high", heightM: 9_000, opticalDepth: 0.5, featureM: 12_000 },
});

const EARTH_RADIUS_M = 6_360_000;
/** The asymmetry of a water cloud's scattering (Hansen and Travis 1974: about 0.85 in the visible). */
const CLOUD_G = 0.85;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The layers a cover draws: one for each layer the record gives, else the total as a low deck. A layer under 1 % is
 * not drawn.
 */
export function cloudLayers(cover: CloudCover | null | undefined): CloudLayer[] {
  if (!cover) return [];
  const byLayer = (["low", "mid", "high"] as const).filter((n) => typeof cover[n] === "number");
  const parts: [CloudLayerName, number][] = byLayer.length
    ? byLayer.map((n) => [n, clamp01(cover[n]!)])
    : [["low", clamp01(cover.total)]];
  return parts.filter(([, c]) => c >= 0.01).map(([n, c]) => ({ ...CLOUD_LAYERS[n], cover: c }));
}

/**
 * The cover a world document holds: the weather stream writes `worldObservations.cloudCoverFraction` at the hour it
 * read (`observedAt`, ms) and names its source in `environment.provenance`. Null when the document has no cover.
 */
export function cloudCoverOfDocument(doc: {
  worldObservations?: { cloudCoverFraction?: number; observedAt?: number } | null;
  environment?: { provenance?: { source?: string } | null } | null;
} | null | undefined): CloudCover | null {
  const obs = doc?.worldObservations;
  const total = obs?.cloudCoverFraction;
  if (typeof total !== "number" || !Number.isFinite(total)) return null;
  return {
    total: clamp01(total),
    ...(typeof obs!.observedAt === "number" ? { observedAt: new Date(obs!.observedAt).toISOString() } : {}),
    source: doc?.environment?.provenance?.source ?? "the weather stream",
    // A document that states its weather as synthetic (an example's usual evening) is not an observation.
    licence: /^synthetic\b/i.test(doc?.environment?.provenance?.source ?? "") ? "none" : "public domain (NOAA)",
  };
}

/** What a cloud layer says of itself: the cover observed, the shape synthetic. */
export function cloudProvenance(cover: CloudCover): { cover: GroundProvenance; shape: GroundProvenance } {
  return {
    cover: /^synthetic\b/i.test(cover.source)
      ? { kind: "synthetic", source: cover.source, licence: "none", attribution: "", method: "the cover the document states, by its own account not an observation" }
      : {
          kind: "observed",
          source: cover.source,
          licence: cover.licence ?? "see the weather stream's source",
          attribution: cover.source,
          ...(cover.observedAt ? { date: cover.observedAt } : {}),
          method: "the weather stream's cloud cover for the hour (a station's most-covered cloud layer, in eighths of the sky)",
        },
    shape: {
      kind: "synthetic",
      source: "drawn clouds",
      licence: "none",
      attribution: "",
      method:
        "value noise over each layer's plane cut at the cover's quantile; each layer's height and optical depth are typical values " +
        "(low 1.2 km τ 12, mid 4 km τ 6, high 9 km τ 0.5), lit by the beam and the clear sky through a two-stream layer",
    },
  };
}

// ── the shape ──────────────────────────────────────────────────────────────────────────────────────────────────

function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374_761_393 + iy * 668_265_263 + seed * 2_246_822_519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
}

function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Five octaves of value noise at a point of a layer's plane (m), in [0, 1). */
export function cloudNoise(layer: Pick<CloudLayer, "featureM" | "name">, xM: number, yM: number): number {
  const seed = layer.name === "low" ? 1 : layer.name === "mid" ? 2 : 3;
  let v = 0, amp = 0.5, norm = 0, fq = 1 / layer.featureM;
  for (let o = 0; o < 5; o++) {
    v += amp * valueNoise(xM * fq, yM * fq, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    fq *= 2;
  }
  return v / norm;
}

const quantiles = new Map<string, Float64Array>();

/** The noise's values over a wide square of the plane, sorted: its quantiles cut the plane at a cover. */
function noiseQuantiles(layer: CloudLayer): Float64Array {
  const key = `${layer.name}:${layer.featureM}`;
  let q = quantiles.get(key);
  if (!q) {
    const n = 96, span = layer.featureM * 40;
    q = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) q[j * n + i] = cloudNoise(layer, ((i + 0.5) / n) * span, ((j + 0.5) / n) * span);
    q.sort();
    quantiles.set(key, q);
  }
  return q;
}

/** The noise value above which a layer's plane is cloud: the (1 − cover) quantile. */
export function coverThreshold(layer: CloudLayer): number {
  if (layer.cover >= 0.999) return -Infinity;
  if (layer.cover <= 0) return Infinity;
  const q = noiseQuantiles(layer);
  return q[Math.min(q.length - 1, Math.floor((1 - layer.cover) * q.length))]!;
}

/** How much of a layer is cloud at a point of its plane, 0 to 1 (a soft edge 0.03 of noise wide). */
export function cloudMask(layer: CloudLayer, xM: number, yM: number, threshold = coverThreshold(layer)): number {
  if (threshold === -Infinity) return 1;
  if (threshold === Infinity) return 0;
  const e = 0.015;
  const t = clamp01((cloudNoise(layer, xM, yM) - (threshold - e)) / (2 * e));
  return t * t * (3 - 2 * t);
}

/**
 * Where a ray from the eye meets a layer (on the Earth's sphere): the distance, the point's east and north offsets
 * and the cosine between the ray and the layer's vertical there; null when it does not meet it.
 */
export function rayToLayer(eyeAltM: number, dir: readonly number[], heightM: number): { t: number; x: number; y: number; cos: number } | null {
  const r0 = EARTH_RADIUS_M + eyeAltM, rl = EARTH_RADIUS_M + heightM;
  const dz = dir[2]!;
  // |(0, 0, r0) + t·d|² = rl²: t² + 2·r0·dz·t + r0² − rl² = 0
  const b = r0 * dz, c = r0 * r0 - rl * rl;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t = c < 0 ? -b + sq : -b - sq; // below the layer: the far root; above it: the near one
  if (!(t > 0)) return null;
  const z = r0 + t * dz;
  return { t, x: t * dir[0]!, y: t * dir[1]!, cos: Math.abs(z) / rl };
}

/** The fraction of the sun's beam the layers let through on the ground, by the expected cover along it. */
export function beamTransmission(layers: readonly CloudLayer[], sun: readonly number[]): number {
  const mu = Math.max(0.02, sun[2]!);
  return layers.reduce((k, l) => k * (1 - l.cover * (1 - Math.exp(-l.opticalDepth / mu))), 1);
}

/** The light falling on level ground from a sky picture (skyEquirect's layout), per channel: ∫ L cos θ dω. */
export function equirectHorizontalIrradiance(sky: ArrayLike<number>, width: number, height: number): [number, number, number] {
  const E = [0, 0, 0];
  const dEl = Math.PI / height, dAz = (2 * Math.PI) / width;
  for (let j = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    if (el <= 0) continue;
    const w = Math.sin(el) * Math.cos(el) * dEl * dAz;
    for (let i = 0; i < width; i++) for (let c = 0; c < 3; c++) E[c]! += sky[(j * width + i) * 3 + c]! * w;
  }
  return [E[0]!, E[1]!, E[2]!];
}

export interface CloudLight {
  /** The beam's irradiance on a surface facing the sun, above the clouds, linear sRGB (the picture's unit × sr). */
  beam: readonly number[];
  /** The clear sky's irradiance on level ground, linear sRGB. */
  sky: readonly number[];
  /**
   * The irradiance on a layer's base from the ground's own lights (a city at night), linear sRGB, at a point of the
   * layer (m east and north of the eye): it lights the base seen from below and shows through the layer from above.
   */
  under?: (layer: CloudLayer, xM: number, yM: number) => readonly number[];
}

/**
 * Draws the layers into a sky picture in place (skyEquirect's layout): each pixel above the horizon is the clear sky
 * behind the clouds the ray crosses, nearest last. Returns the fraction of the upper hemisphere's solid angle that is
 * cloud (opacity-weighted).
 */
export function drawClouds(
  sky: Float32Array,
  width: number,
  height: number,
  layers: readonly CloudLayer[],
  eyeAltM: number,
  sun: readonly number[],
  light: CloudLight,
): number {
  if (!layers.length) return 0;
  const mu = Math.max(0, sun[2]!);
  const thresholds = layers.map((l) => coverThreshold(l));
  // The light on a layer's top: the beam through the layers above it and the clear sky.
  const incident = layers.map((l) => {
    const above = layers.filter((o) => o.heightM > l.heightM);
    const k = beamTransmission(above, sun);
    return [0, 1, 2].map((c) => light.beam[c]! * mu * k + light.sky[c]!);
  });
  let covered = 0, total = 0;
  for (let j = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    const ce = Math.cos(el), se = Math.sin(el);
    for (let i = 0; i < width; i++) {
      const a = Math.PI - (2 * Math.PI * (i + 0.5)) / width;
      const dir = [ce * Math.cos(a), ce * Math.sin(a), se];
      // Far to near: the farthest layer first over the sky, the nearest last.
      const hits = layers
        .map((l, k) => ({ l, k, hit: rayToLayer(eyeAltM, dir, l.heightM) }))
        .filter((h) => h.hit && h.hit.t < 400_000)
        .sort((p, q) => q.hit!.t - p.hit!.t);
      const o = (j * width + i) * 3;
      let opacity = 0;
      for (const { l, k, hit } of hits) {
        const m = cloudMask(l, hit!.x, hit!.y, thresholds[k]);
        if (m <= 0) continue;
        const alpha = m * (1 - Math.exp(-l.opticalDepth / Math.max(0.02, hit!.cos)));
        const below = eyeAltM < l.heightM;
        const td = 1 / (1 + 0.75 * (1 - CLOUD_G) * l.opticalDepth);
        const share = below ? td : 1 - td;
        // Far clouds fade into the clear sky along the haze (a 60 km scale: synthetic).
        const fade = Math.exp(-hit!.t / 60_000);
        const up = light.under?.(l, hit!.x, hit!.y);
        for (let c = 0; c < 3; c++) {
          const L = (incident[k]![c]! * share + (up ? up[c]! * (1 - share) : 0)) / Math.PI;
          sky[o + c] = sky[o + c]! * (1 - alpha * fade) + L * alpha * fade;
        }
        opacity = 1 - (1 - opacity) * (1 - alpha);
      }
      if (se > 0) {
        covered += opacity * ce;
        total += ce;
      }
    }
  }
  return total > 0 ? covered / total : 0;
}
