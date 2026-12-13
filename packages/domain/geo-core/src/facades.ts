// FAÇADES FROM STREET PHOTOS — a building's walls textured with the photos that saw them (docs/worlds-and-runs.md
// § the Matrix's façades). Each photo has a pinhole camera (OpenCV: world to camera, x right, y down, z ahead) in the
// same metres as the walls. A wall is cut into texels; each texel is projected into every photo, kept where the photo
// sees it (no nearer wall or roof in a depth buffer of that photo), scored by how many pixels a metre of the wall
// covers there (near and face-on wins), and coloured from the best photos, blended by their scores. A texel no photo
// sees stays the wall's synthetic colour and is marked so: a wall says which of its texels are observed.
// The light the photos were taken in is divided out of each texel (`texelLight`: the sun and each patch of the sky
// where a shadow map toward it sees the texel, and the ground), so the renderer does not draw a photo's shade twice.
//
// `fitToWalls` moves a capture onto the OSM footprints: the splats it holds on walls (2D, metres, with their faces'
// normals) against the footprint edges, a rigid motion in the plane by iterated closest walls, the street's tree crowns
// kept out. Pure: no DOM, no network, no files.

import type { Vec2, WallFace } from "./buildings.js";

export type Vec3 = [number, number, number];

/** A photo's camera: `R` (rows) and `t` take a world point to camera coordinates, then fx, fy, cx, cy to pixels. */
export interface PinholeCamera {
  R: readonly (readonly number[])[];
  t: readonly number[];
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  W: number;
  H: number;
}

/** The camera's centre in the world: −Rᵀt. */
export function cameraCentre(c: PinholeCamera): Vec3 {
  const { R, t } = c;
  return [0, 1, 2].map((j) => -(R[0]![j]! * t[0]! + R[1]![j]! * t[1]! + R[2]![j]! * t[2]!)) as Vec3;
}

/** The same camera for an image `k` times as wide (a photo read at another size). */
export function scaleCamera(c: PinholeCamera, k: number): PinholeCamera {
  return { ...c, fx: c.fx * k, fy: c.fy * k, cx: c.cx * k, cy: c.cy * k, W: Math.round(c.W * k), H: Math.round(c.H * k) };
}

function toCamera(c: PinholeCamera, p: readonly number[]): Vec3 {
  const { R, t } = c;
  return [0, 1, 2].map((i) => R[i]![0]! * p[0]! + R[i]![1]! * p[1]! + R[i]![2]! * p[2]! + t[i]!) as Vec3;
}

/** A world point's pixel (u, v; pixel centres at .5) and its depth along the camera's axis; null behind the camera. */
export function projectPoint(c: PinholeCamera, p: readonly number[], near = 0.1): [number, number, number] | null {
  const q = toCamera(c, p);
  if (q[2] < near) return null;
  return [c.fx * (q[0] / q[2]) + c.cx, c.fy * (q[1] / q[2]) + c.cy, q[2]];
}

/** A depth buffer of one photo at a reduced size: the nearest depth (m along the axis) a pixel sees, Infinity where none. */
export interface DepthBuffer {
  w: number;
  h: number;
  /** Buffer pixels per photo pixel. */
  k: number;
  z: Float32Array;
}

/**
 * The nearest surface each pixel of `cam` (at `k` times its size) sees among `triangles` (flat x, y, z, three
 * vertices a triangle). Triangles that cross the near plane are clipped to it; depth is interpolated as 1/z, which is
 * linear in the image.
 */
export function depthBuffer(cam: PinholeCamera, triangles: ArrayLike<number>, k = 0.25, near = 0.1): DepthBuffer {
  const c = scaleCamera(cam, k);
  const w = c.W, h = c.H;
  const inv = new Float32Array(w * h); // 1/z, 0 where nothing
  for (let i = 0; i + 8 < triangles.length; i += 9) {
    let poly: Vec3[] = [0, 3, 6].map((o) => toCamera(c, [triangles[i + o]!, triangles[i + o + 1]!, triangles[i + o + 2]!]));
    if (poly.every((q) => q[2] < near)) continue;
    if (poly.some((q) => q[2] < near)) poly = clipNear(poly, near);
    if (poly.length < 3) continue;
    const s = poly.map((q) => [c.fx * (q[0] / q[2]) + c.cx, c.fy * (q[1] / q[2]) + c.cy, 1 / q[2]] as Vec3);
    for (let j = 1; j + 1 < s.length; j++) rasterise(s[0]!, s[j]!, s[j + 1]!, w, h, inv);
  }
  const z = new Float32Array(w * h);
  for (let i = 0; i < z.length; i++) z[i] = inv[i]! > 0 ? 1 / inv[i]! : Infinity;
  return { w, h, k, z };
}

function clipNear(poly: Vec3[], near: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const ina = a[2] >= near, inb = b[2] >= near;
    if (ina) out.push(a);
    if (ina !== inb) {
      const f = (near - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, near]);
    }
  }
  return out;
}

function rasterise(a: Vec3, b: Vec3, c: Vec3, w: number, h: number, inv: Float32Array): void {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-12) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const wa = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
      const wb = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const iz = wa * a[2] + wb * b[2] + wc * c[2];
      const o = y * w + x;
      if (iz > inv[o]!) inv[o] = iz;
    }
  }
}

/**
 * Whether the photo sees world point `p`: in the image and no nearer than the depth buffer there allows. The
 * tolerance (m, and a share of the depth) keeps a wall from hiding its own texels.
 */
export function isVisible(cam: PinholeCamera, buf: DepthBuffer, p: readonly number[], tolM = 0.3, marginPx = 2): boolean {
  const q = projectPoint(cam, p);
  if (!q) return false;
  const [u, v, z] = q;
  if (u < marginPx || v < marginPx || u > cam.W - marginPx || v > cam.H - marginPx) return false;
  const bx = Math.min(buf.w - 1, Math.floor(u * buf.k)), by = Math.min(buf.h - 1, Math.floor(v * buf.k));
  return z <= buf.z[by * buf.w + bx]! * 1.02 + tolM;
}

/** Whether the view's occluder (a crown) stands before `p`, where the photo does not show a building's face. */
function hiddenByOccluder(view: BakeView, p: readonly number[]): boolean {
  if (!view.occluder || isVisible(view.cam, view.occluder, p, 0.3, 0)) return false;
  const q = projectPoint(view.cam, p)!;
  return !view.face?.(q[0], q[1]);
}

/**
 * How well a photo shows a wall texel: the photo's pixels per metre of the wall there, foreshortened by the angle
 * between the wall's outward normal and the line to the camera. 0 when the camera is behind the wall or within
 * `minCos` of grazing it.
 */
export function texelScore(cam: PinholeCamera, centre: readonly number[], p: readonly number[], normal: readonly number[], minCos = 0.2): number {
  const d = [centre[0]! - p[0]!, centre[1]! - p[1]!, centre[2]! - p[2]!];
  const dist = Math.hypot(d[0]!, d[1]!, d[2]!);
  if (dist < 1e-6) return 0;
  const cos = (d[0]! * normal[0]! + d[1]! * normal[1]! + d[2]! * normal[2]!) / dist;
  if (cos < minCos) return 0;
  return (cam.fx * cos) / dist;
}

/** A photo's pixels: rows from the top, `channels` bytes a pixel (RGB first). */
export interface PhotoImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
  channels: number;
}

/** The photo's colour at (u, v) in pixels, bilinear. */
export function samplePhoto(img: PhotoImage, u: number, v: number): Vec3 {
  const x = Math.min(img.width - 1.001, Math.max(0, u - 0.5)), y = Math.min(img.height - 1.001, Math.max(0, v - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i: number, j: number, ch: number) => img.data[(j * img.width + i) * img.channels + ch]!;
  return [0, 1, 2].map(
    (ch) => (at(x0, y0, ch) * (1 - fx) + at(x0 + 1, y0, ch) * fx) * (1 - fy) + (at(x0, y0 + 1, ch) * (1 - fx) + at(x0 + 1, y0 + 1, ch) * fx) * fy,
  ) as Vec3;
}

const srgbToLinear = (v: number): number => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (v: number): number => {
  const c = Math.max(0, Math.min(1, v));
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};

/** A point of the ground: its reflectance (linear, per channel) and the light on it when the photos were taken. */
export interface GroundPoint {
  p: readonly number[];
  albedo: readonly number[];
  /** The light on the point, per channel, as a share of the light on open level ground (`texelLight`). */
  light: readonly number[];
}

/** A photo's exposure and white balance undone: linear gain per channel, from how many ground points, how spread. */
export interface PhotoGain {
  gain: Vec3;
  samples: number;
  /** The 16th and 84th percentiles of the points' luminance ratio, over its median. */
  spread: [number, number];
}

const quantile = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!;
};

/**
 * The gain that undoes a photo's exposure and white balance, from the ground it shows: where the reflectance and the
 * light are known (an orthophoto's colour, and the light the shadow maps give), the photo's linear colour times the gain
 * is that reflectance times that light. The median, per channel, over the points the photo sees (in the frame, no wall
 * or roof nearer, no channel clipped or black): a parked car, a person or a line on the road is an outlier. The sky
 * and its clouds never enter, so a bright cloud does not darken every texel as a meter of the whole frame does.
 * `maxM` keeps only the points that near the camera (in plan). Null with fewer than `minSamples` points.
 */
export function groundGain(
  view: Pick<BakeView, "cam" | "image" | "depth">,
  points: readonly GroundPoint[],
  opts: { tolM?: number; minSamples?: number; maxM?: number } = {},
): PhotoGain | null {
  const ratios: [number[], number[], number[]] = [[], [], []];
  const lum: number[] = [];
  const c0 = cameraCentre(view.cam), maxM = opts.maxM ?? Infinity;
  for (const g of points) {
    if (Math.hypot(g.p[0]! - c0[0], g.p[1]! - c0[1]) > maxM) continue;
    if (!isVisible(view.cam, view.depth, g.p, opts.tolM ?? 0.3, 4)) continue;
    const q = projectPoint(view.cam, g.p)!;
    const c = samplePhoto(view.image, q[0], q[1]);
    if (c.some((v) => v >= 250 || v <= 2)) continue;
    const o = c.map(srgbToLinear), e = [0, 1, 2].map((k) => g.albedo[k]! * g.light[k]!);
    if (e.some((v) => !(v > 0))) continue;
    for (let k = 0; k < 3; k++) ratios[k]!.push(e[k]! / o[k]!);
    lum.push((0.2126 * e[0]! + 0.7152 * e[1]! + 0.0722 * e[2]!) / (0.2126 * o[0]! + 0.7152 * o[1]! + 0.0722 * o[2]!));
  }
  if (lum.length < (opts.minSamples ?? 50)) return null;
  const m = quantile(lum, 0.5);
  return { gain: ratios.map((r) => quantile(r, 0.5)) as Vec3, samples: lum.length, spread: [quantile(lum, 0.16) / m, quantile(lum, 0.84) / m] };
}

/** A photo's veil: light a flare or a dirty lens adds over the whole frame, linear, per channel. */
export interface Veil {
  v: Vec3;
  /** How many pixels off the sky it was read from. */
  pixels: number;
}

/**
 * A photo's veil from its dark objects (Chavez's dark-object subtraction): a street photo always holds something nearly
 * black (a tyre, the shade under a car, a window's inside, a gap in leaves), so the light its darkest pixels still have
 * is light the lens added. Per channel, the `q` quantile of the linear values over the pixels that are not sky (`sky`,
 * one byte a pixel, 1 is sky; every third pixel read). One term for the frame: read block by block, a road or a wall
 * that fills a block has no dark object of its own and reads as veil (docs/research/matrix-photoreal.md § the height on
 * 356 and the veil on 281), so a local veil (a lens ghost's disc) is not measured. The bake leaves a photo out by it;
 * taking it away made every held-out view worse.
 */
export function veilOf(img: PhotoImage, sky: ArrayLike<number> | null, q = 0.005): Veil {
  const lut = Float64Array.from({ length: 256 }, (_, i) => srgbToLinear(i));
  const ch: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < img.width * img.height; i += 3) {
    if (sky && sky[i] === 1) continue;
    for (let k = 0; k < 3; k++) ch[k]!.push(lut[img.data[i * img.channels + k]!]!);
  }
  return { v: ch.map((c) => (c.length ? quantile(c, q) : 0)) as Vec3, pixels: ch[0]!.length };
}

/** The outward normal of a counter-clockwise wall: the right of a → b. */
export function wallNormal(w: Pick<WallFace, "a" | "b">): Vec3 {
  const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], l = Math.hypot(dx, dy) || 1;
  return [dy / l, -dx / l, 0];
}

/** The world point at `s` metres along a wall and `h` metres up from its bottom. */
export function wallPoint(w: WallFace, s: number, h: number): Vec3 {
  const f = s / (w.lengthM || 1);
  return [w.a[0] + (w.b[0] - w.a[0]) * f, w.a[1] + (w.b[1] - w.a[1]) * f, w.bottomZ + h];
}

/** One photo as the baker reads it. */
export interface BakeView {
  id: string;
  cam: PinholeCamera;
  image: PhotoImage;
  depth: DepthBuffer;
  /** The photo's exposure and white balance undone, in linear light, one gain or one per channel (`groundGain`); 1 keeps the photo's own values. */
  gain?: number | readonly number[];
  /**
   * What stands before the walls and is not one (the LiDAR's crowns): a texel this buffer puts behind it is not taken
   * from this photo, unless `face` says the photo shows a building's face at that pixel (a gap in the leaves).
   */
  occluder?: DepthBuffer;
  /** Whether the photo's pixel (u, v) shows a building's face (a segmentation's label). */
  face?: (u: number, v: number) => boolean;
}

export interface BakeOptions {
  /** The texel's side (m). */
  texelM?: number;
  /** A photo whose score is under this share of the best photo's for a texel is not blended into it. */
  keep?: number;
  /** Blending weight: (score / best)^power. */
  power?: number;
  /** A texel no photo shows at this many pixels a metre or more stays synthetic. */
  minPxPerM?: number;
  tolM?: number;
  minCos?: number;
  /**
   * The light on a texel when the photos were taken, per channel, as a share of the light on open level ground
   * (`texelLight` / `WallLighting.reference`). The blended colour is divided by it, so a texel the photo saw in shade
   * is an albedo, not a shadow the renderer would draw a second time. Leave it out to keep the photos' light.
   */
  light?: (p: Vec3, normal: Vec3) => readonly number[];
  /** The least share `light` may give: a texel in deeper shade is divided by this, so noise is not raised past it. */
  minLight?: number;
  /** Told each seen texel's blended linear colour before the light is divided out, and the light (both per channel). */
  onTexel?: (linear: Vec3, light: readonly number[]) => void;
  /**
   * What a texel no photo saw takes: `fill` (the default) the synthetic colour; `wall` the mean of the wall's own seen
   * texels, so a gap a crown left does not show the synthetic colour in the middle of a textured wall.
   */
  gap?: "fill" | "wall";
}

/** A wall's texture: RGB rows from the wall's top, and which texels a photo saw. */
export interface WallTexture {
  width: number;
  height: number;
  texelM: number;
  rgb: Uint8Array;
  seen: Uint8Array;
  /** The share of texels a photo saw. */
  observed: number;
  /** How many texels each photo gave the most weight to. */
  photos: Record<string, number>;
  /** With `light`: the mean light (luminance share of open level ground's) on the texels the photos saw. */
  meanLight?: number;
}

/**
 * Bake one wall from the photos: every texel of `texelM` (from the top row down), coloured by the photos that see it
 * best, and `fill` (sRGB bytes) where none does. Photos are blended in linear light, each times its `gain`, then
 * divided by the light on the texel when they were taken (`light`), when it is given.
 */
export function bakeWall(wall: WallFace, views: readonly BakeView[], fill: readonly number[], opts: BakeOptions = {}): WallTexture {
  const texelM = opts.texelM ?? 0.05, keep = opts.keep ?? 0.5, power = opts.power ?? 4, minPx = opts.minPxPerM ?? 8;
  const tall = Math.max(0, wall.topZ - wall.bottomZ);
  const width = Math.max(1, Math.round(wall.lengthM / texelM)), height = Math.max(1, Math.round(tall / texelM));
  const rgb = new Uint8Array(width * height * 3), seen = new Uint8Array(width * height);
  const n = wallNormal(wall);
  const centres = views.map((v) => cameraCentre(v.cam));
  // A photo behind the wall, or one that sees none of its corners' neighbourhood, is not asked texel by texel.
  const facing = views.map((v, i) => texelScore(v.cam, centres[i]!, wallPoint(wall, wall.lengthM / 2, tall / 2), n, -1) > 0);
  const photos: Record<string, number> = {};
  let observed = 0, lightSum = 0;
  const score = new Float64Array(views.length);
  for (let j = 0; j < height; j++) {
    const hm = tall - (j + 0.5) * texelM;
    for (let i = 0; i < width; i++) {
      const p = wallPoint(wall, (i + 0.5) * texelM, hm);
      let best = 0, bi = -1;
      for (let k = 0; k < views.length; k++) {
        score[k] = 0;
        if (!facing[k]) continue;
        const s = texelScore(views[k]!.cam, centres[k]!, p, n, opts.minCos ?? 0.2);
        if (s < minPx || !isVisible(views[k]!.cam, views[k]!.depth, p, opts.tolM ?? 0.3)) continue;
        if (hiddenByOccluder(views[k]!, p)) continue;
        score[k] = s;
        if (s > best) (best = s), (bi = k);
      }
      const o = j * width + i;
      if (bi < 0) {
        rgb.set([fill[0]!, fill[1]!, fill[2]!], o * 3);
        continue;
      }
      let r = 0, g = 0, b = 0, wsum = 0;
      for (let k = 0; k < views.length; k++) {
        if (score[k]! < keep * best) continue;
        const wgt = (score[k]! / best) ** power;
        const q = projectPoint(views[k]!.cam, p)!;
        const c = samplePhoto(views[k]!.image, q[0], q[1]);
        const gv = views[k]!.gain ?? 1, gn = typeof gv === "number" ? [gv, gv, gv] : gv;
        r += gn[0]! * wgt * srgbToLinear(c[0]), g += gn[1]! * wgt * srgbToLinear(c[1]), b += gn[2]! * wgt * srgbToLinear(c[2]), (wsum += wgt);
      }
      let k3: readonly number[] = [1, 1, 1];
      if (opts.light) {
        const e = opts.light(p, n);
        opts.onTexel?.([r / wsum, g / wsum, b / wsum], e);
        k3 = [0, 1, 2].map((c) => Math.max(opts.minLight ?? 0.1, e[c]!));
        lightSum += 0.2126 * k3[0]! + 0.7152 * k3[1]! + 0.0722 * k3[2]!;
      }
      rgb.set([r / wsum / k3[0]!, g / wsum / k3[1]!, b / wsum / k3[2]!].map(linearToSrgb), o * 3);
      seen[o] = 1;
      observed++;
      photos[views[bi]!.id] = (photos[views[bi]!.id] ?? 0) + 1;
    }
  }
  if (opts.gap === "wall" && observed && observed < width * height) {
    const m = [0, 0, 0];
    for (let o = 0; o < seen.length; o++) if (seen[o]) for (let c = 0; c < 3; c++) m[c]! += srgbToLinear(rgb[o * 3 + c]!);
    const g = m.map((v) => linearToSrgb(v / observed));
    for (let o = 0; o < seen.length; o++) if (!seen[o]) rgb.set(g, o * 3);
  }
  const tex: WallTexture = { width, height, texelM, rgb, seen, observed: observed / (width * height), photos };
  if (opts.light && observed) tex.meanLight = lightSum / observed;
  return tex;
}

// ── the light when the photos were taken ─────────────────────────────────────────────────────────────────────────
//
// A photo's pixel is the wall's albedo times the light on it then. The renderer lights the albedo again (its own sun,
// sky and shadows), so a texel taken in a tree's shade is drawn twice as dark unless the photo's light is divided out.
// The light is the renderer's own model at the photos' instant: the sun's beam where an orthographic shadow map
// toward the sun sees the texel, each patch of the sky where a shadow map toward that patch sees it, and the ground's
// reflection; as a share of the light on open level ground (the light the white balance and the meter assume).

/** The nearest occluder toward a light, on a grid across its direction: depth is the distance toward the light. */
export interface LightMap {
  dir: Vec3;
  u: Vec3;
  v: Vec3;
  u0: number;
  v0: number;
  cellM: number;
  w: number;
  h: number;
  /** The largest p·dir of an occluder over each cell (the one nearest the light); −Infinity where none. */
  d: Float32Array;
}

const dot3 = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** Two unit vectors across `dir`, so (u, v, dir) is a right-handed frame. */
function across(dir: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u: Vec3 = [ref[1] * dir[2] - ref[2] * dir[1], ref[2] * dir[0] - ref[0] * dir[2], ref[0] * dir[1] - ref[1] * dir[0]];
  const l = Math.hypot(...u);
  const un: Vec3 = [u[0] / l, u[1] / l, u[2] / l];
  return [un, [dir[1] * un[2] - dir[2] * un[1], dir[2] * un[0] - dir[0] * un[2], dir[0] * un[1] - dir[1] * un[0]]];
}

/**
 * The shadow map of `triangles` (flat x, y, z, three vertices a triangle) toward the unit direction `dir`, over the
 * window that `receivers` (points: the corners of what is to be lit) cover across it, at `cellM` a cell.
 */
export function lightMap(dir: readonly number[], triangles: ArrayLike<number>, receivers: readonly (readonly number[])[], cellM: number): LightMap {
  const l = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
  const s: Vec3 = [dir[0]! / l, dir[1]! / l, dir[2]! / l];
  const [u, v] = across(s);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of receivers) {
    const a = dot3(p, u), b = dot3(p, v);
    (u0 = Math.min(u0, a)), (u1 = Math.max(u1, a)), (v0 = Math.min(v0, b)), (v1 = Math.max(v1, b));
  }
  u0 -= 2 * cellM, v0 -= 2 * cellM;
  const w = Math.max(1, Math.ceil((u1 - u0) / cellM) + 2), h = Math.max(1, Math.ceil((v1 - v0) / cellM) + 2);
  const d = new Float32Array(w * h).fill(-Infinity);
  for (let i = 0; i + 8 < triangles.length; i += 9) {
    const q = [0, 3, 6].map((o) => {
      const p = [triangles[i + o]!, triangles[i + o + 1]!, triangles[i + o + 2]!];
      return [(dot3(p, u) - u0) / cellM, (dot3(p, v) - v0) / cellM, dot3(p, s)] as Vec3;
    });
    if (q.every((p) => p[0] < 0) || q.every((p) => p[1] < 0) || q.every((p) => p[0] > w) || q.every((p) => p[1] > h)) continue;
    rasterise(q[0]!, q[1]!, q[2]!, w, h, d);
  }
  return { dir: s, u, v, u0, v0, cellM, w, h, d };
}

/**
 * The share of the light along a map's direction that reaches point `p`: the 3 × 3 cells round it, each lit when no
 * occluder there stands more than the bias nearer the light than `p` (the bias keeps a surface from shading itself).
 */
export function litShare(map: LightMap, p: readonly number[], biasM = 0.3): number {
  const a = (dot3(p, map.u) - map.u0) / map.cellM - 0.5, b = (dot3(p, map.v) - map.v0) / map.cellM - 0.5;
  const depth = dot3(p, map.dir), bias = biasM + 1.5 * map.cellM;
  const i0 = Math.round(a), j0 = Math.round(b);
  let lit = 0;
  for (let j = j0 - 1; j <= j0 + 1; j++)
    for (let i = i0 - 1; i <= i0 + 1; i++) {
      if (i < 0 || j < 0 || i >= map.w || j >= map.h || map.d[j * map.w + i]! <= depth + bias) lit++;
    }
  return lit / 9;
}

/** A patch of the sky: its radiance-weighted direction and its samples (direction, radiance × solid angle). */
export interface SkyPatch {
  dir: Vec3;
  samples: { dir: Vec3; L: Vec3 }[];
}

/**
 * The sky above the horizon cut into patches: `rings` (elevation bounds, degrees) each cut into its count of
 * azimuth sectors, from a sky picture in skyEquirect's layout (row 0 at −90°, azimuth π at column 0), read at every
 * `step`-th pixel.
 */
export function skyPatches(
  sky: ArrayLike<number>,
  width: number,
  height: number,
  rings: readonly (readonly [number, number, number])[] = SKY_RINGS,
  step = 4,
): SkyPatch[] {
  const out: SkyPatch[] = [];
  const dEl = (Math.PI / height) * step, dAz = ((2 * Math.PI) / width) * step;
  for (const [lo, hi, sectors] of rings) {
    const patches = Array.from({ length: sectors }, () => ({ dir: [0, 0, 0] as Vec3, samples: [] as SkyPatch["samples"] }));
    for (let j = 0; j < height; j += step) {
      const el = ((j + 0.5 * step) / height - 0.5) * Math.PI, elDeg = (el * 180) / Math.PI;
      if (elDeg < lo || elDeg >= hi) continue;
      for (let i = 0; i < width; i += step) {
        const az = Math.PI - (2 * Math.PI * (i + 0.5 * step)) / width;
        const dir: Vec3 = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
        const o = (j * width + i) * 3, w = Math.cos(el) * dEl * dAz;
        const L: Vec3 = [sky[o]! * w, sky[o + 1]! * w, sky[o + 2]! * w];
        // The sector by compass bearing (clockwise from north), so a ring's sectors are the same wherever the sky is read.
        const bearing = (((Math.atan2(dir[0], dir[1]) * 180) / Math.PI) % 360 + 360) % 360;
        const k = Math.min(sectors - 1, Math.floor((bearing / 360) * sectors));
        const y = L[0] + L[1] + L[2];
        patches[k]!.samples.push({ dir, L });
        for (let c = 0; c < 3; c++) patches[k]!.dir[c]! += dir[c]! * y;
      }
    }
    for (const p of patches) {
      const l = Math.hypot(...p.dir);
      if (!p.samples.length || !(l > 0)) continue;
      p.dir = [p.dir[0] / l, p.dir[1] / l, p.dir[2] / l];
      out.push(p);
    }
  }
  return out;
}

/** The sky's patches by default: low rings narrow, since a wall faces the horizon (lower, upper elevation°, sectors). */
export const SKY_RINGS: readonly (readonly [number, number, number])[] = Object.freeze([
  [0, 6, 16],
  [6, 15, 16],
  [15, 30, 12],
  [30, 50, 8],
  [50, 90.01, 4],
] as const);

/** What lights the walls at one instant, in one linear unit (linear sRGB irradiance). */
export interface WallLighting {
  /** Toward the sun, unit (ENU). */
  sun: Vec3;
  /** The beam's irradiance on a surface facing the sun. */
  beam: Vec3;
  patches: SkyPatch[];
  /** The ground's albedo, for the light it reflects onto a wall. */
  groundAlbedo: number;
  /** The light on open level ground: beam × sin(elevation) and the whole sky's. */
  reference: Vec3;
}

export function wallLighting(sun: readonly number[], beam: readonly number[], patches: SkyPatch[], groundAlbedo: number): WallLighting {
  const E: Vec3 = [0, 0, 0];
  for (const p of patches) for (const s of p.samples) for (let c = 0; c < 3; c++) E[c]! += s.L[c]! * Math.max(0, s.dir[2]);
  const sz = Math.max(0, sun[2]!);
  return {
    sun: [sun[0]!, sun[1]!, sun[2]!],
    beam: [beam[0]!, beam[1]!, beam[2]!],
    patches,
    groundAlbedo,
    reference: [E[0] + beam[0]! * sz, E[1] + beam[1]! * sz, E[2] + beam[2]! * sz],
  };
}

/** One face's share of each light: the beam on it, each patch's irradiance on it unoccluded, and the ground's. */
export interface FaceLight {
  sun: Vec3;
  patches: Vec3[];
  ground: Vec3;
}

export function faceLight(l: WallLighting, normal: readonly number[]): FaceLight {
  const cs = Math.max(0, dot3(normal, l.sun));
  const patches = l.patches.map((p) => {
    const e: Vec3 = [0, 0, 0];
    for (const s of p.samples) {
      const c = dot3(normal, s.dir);
      if (c > 0) for (let k = 0; k < 3; k++) e[k]! += s.L[k]! * c;
    }
    return e;
  });
  // The ground below the horizon, lit as open level ground, seen by the face's view factor (1 − n_z) / 2.
  const g = (l.groundAlbedo * (1 - normal[2]!)) / 2;
  return { sun: [l.beam[0] * cs, l.beam[1] * cs, l.beam[2] * cs], patches, ground: [l.reference[0] * g, l.reference[1] * g, l.reference[2] * g] };
}

/**
 * The light on point `p` of a face, as a share of open level ground's, per channel: the sun where `sunMap` sees it,
 * each patch where its map sees it (`patchMaps` in `l.patches`' order; a missing map is an open sky), and the ground.
 */
export function texelLight(l: WallLighting, f: FaceLight, p: readonly number[], sunMap: LightMap | null, patchMaps: readonly (LightMap | null)[]): Vec3 {
  const e: Vec3 = [f.ground[0], f.ground[1], f.ground[2]];
  if (f.sun[0] + f.sun[1] + f.sun[2] > 0) {
    const k = sunMap ? litShare(sunMap, p) : 1;
    for (let c = 0; c < 3; c++) e[c]! += f.sun[c]! * k;
  }
  for (let i = 0; i < f.patches.length; i++) {
    const pe = f.patches[i]!;
    if (pe[0] + pe[1] + pe[2] <= 0) continue;
    const m = patchMaps[i];
    const k = m ? litShare(m, p) : 1;
    for (let c = 0; c < 3; c++) e[c]! += pe[c]! * k;
  }
  return [e[0] / l.reference[0], e[1] / l.reference[1], e[2] / l.reference[2]];
}

/** A rigid motion in the plane: rotate by `yawRad` about `pivot`, then move by (dx, dy). */
export interface PlaneMotion {
  dx: number;
  dy: number;
  yawRad: number;
  pivot: Vec2;
}

export function applyPlaneMotion(m: PlaneMotion, p: readonly number[]): Vec2 {
  const c = Math.cos(m.yawRad), s = Math.sin(m.yawRad);
  const x = p[0]! - m.pivot[0], y = p[1]! - m.pivot[1];
  return [m.pivot[0] + c * x - s * y + m.dx, m.pivot[1] + s * x + c * y + m.dy];
}

function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const f = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return [a[0] + dx * f, a[1] + dy * f];
}

/** A point a capture saw on a wall: its place in the plane and, when its splat is flat and upright, its face's normal. */
export interface WallPoint {
  p: Vec2;
  /** The unit normal in the plane of the splat's flat face; a point with one pairs only with a wall that faces the same way. */
  n?: Vec2;
}

export interface WallFit {
  motion: PlaneMotion;
  /** Point-to-wall distance of the pairs at the end (m, rms), and of the same points' nearest walls before the fit. */
  rmsM: number;
  rmsBeforeM: number;
  pairs: number;
  points: number;
  iterations: number;
  converged: boolean;
  /**
   * One standard deviation of the shift from the walls alone (m), along their weakest and strongest directions: a long
   * straight street pins its cross-street place, not its along-street one.
   */
  sigmaM: [number, number];
  /** The direction (unit, east–north) of the weakest one. */
  weakest: Vec2;
}

/** A grid over the plane for the nearest walls and crowns: a point asks only its own cell. */
class PlaneIndex<T> {
  private readonly cells = new Map<string, T[]>();
  constructor(private readonly cellM: number) {}
  add(item: T, x0: number, y0: number, x1: number, y1: number): void {
    const c = this.cellM;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(y0 / c); j <= Math.floor(y1 / c); j++) {
        const k = `${i},${j}`;
        const list = this.cells.get(k);
        if (list) list.push(item);
        else this.cells.set(k, [item]);
      }
  }
  at(x: number, y: number): readonly T[] {
    return this.cells.get(`${Math.floor(x / this.cellM)},${Math.floor(y / this.cellM)}`) ?? [];
  }
}

/**
 * The rigid motion in the plane that brings `points` (what a capture saw on walls) onto `segments` (the footprint
 * edges), by iterated closest walls with a point-to-line error. The street's trees are kept out twice: a point inside a
 * tree's crown where it is moved to (`crowns`: x, y and radius in m, the LiDAR's) is not paired, and a point with a
 * normal pairs only with a wall that faces within `cosMin` of it (a leaf faces anywhere; a wall's splats face off it).
 *
 * The capture's place has a prior, its GPS fit, `priorSigmaM` a side, so a direction the walls do not pin (along a
 * straight street) stays near the GPS instead of wandering. The fit starts from the best of a grid of shifts within
 * `searchM` (the most points within the last radius of a wall), then pairs within each of `radii` in turn, each until a
 * round moves less than a millimetre. Null when fewer than `minPairs` points pair.
 */
export function fitToWalls(
  points: readonly WallPoint[],
  segments: readonly (readonly [Vec2, Vec2])[],
  opts: {
    crowns?: readonly (readonly [number, number, number])[];
    crownMarginM?: number;
    radii?: readonly number[];
    cosMin?: number;
    priorSigmaM?: number;
    searchM?: number;
    searchStepM?: number;
    iterations?: number;
    minPairs?: number;
    pivot?: Vec2;
  } = {},
): WallFit | null {
  const radii = opts.radii ?? [2.5, 1.5, 1];
  const cosMin = opts.cosMin ?? 0.8, margin = opts.crownMarginM ?? 0.5, minPairs = opts.minPairs ?? 20;
  const prior = 1 / (opts.priorSigmaM ?? 6) ** 2;
  const searchM = opts.searchM ?? 8, searchStep = opts.searchStepM ?? 1;
  if (!points.length || !segments.length) return null;
  const pivot: Vec2 = opts.pivot ?? [points.reduce((s, q) => s + q.p[0], 0) / points.length, points.reduce((s, q) => s + q.p[1], 0) / points.length];
  const reach = Math.max(...radii);
  const walls = new PlaneIndex<{ a: Vec2; b: Vec2; n: Vec2 }>(4);
  for (const [a, b] of segments) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (!(l > 0)) continue;
    walls.add({ a, b, n: [-dy / l, dx / l] }, Math.min(a[0], b[0]) - reach, Math.min(a[1], b[1]) - reach, Math.max(a[0], b[0]) + reach, Math.max(a[1], b[1]) + reach);
  }
  const trees = new PlaneIndex<readonly [number, number, number]>(4);
  for (const t of opts.crowns ?? []) trees.add(t, t[0] - t[2] - margin, t[1] - t[2] - margin, t[0] + t[2] + margin, t[1] + t[2] + margin);
  const inCrown = (x: number, y: number) => trees.at(x, y).some((t) => Math.hypot(x - t[0], y - t[1]) < t[2] + margin);
  type Pair = { p: Vec2; q: Vec2; n: Vec2; d: number };
  const pairsOf = (m: PlaneMotion, radius: number, crowns = true): Pair[] => {
    const c = Math.cos(m.yawRad), s = Math.sin(m.yawRad);
    const out: Pair[] = [];
    for (const pt of points) {
      const p = applyPlaneMotion(m, pt.p);
      if (crowns && inCrown(p[0], p[1])) continue;
      const n = pt.n ? [c * pt.n[0] - s * pt.n[1], s * pt.n[0] + c * pt.n[1]] : null;
      let best: Pair | null = null;
      for (const w of walls.at(p[0], p[1])) {
        if (n && Math.abs(n[0]! * w.n[0] + n[1]! * w.n[1]) < cosMin) continue;
        const q = closestOnSegment(p, w.a, w.b);
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d <= radius && (!best || d < best.d)) best = { p, q, n: w.n, d };
      }
      if (best) out.push(best);
    }
    return out;
  };
  // One Gauss–Newton round of the point-to-line error and the prior; the normal matrix of the walls alone is kept.
  const round = (m: PlaneMotion, pairs: Pair[]) => {
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], g = [0, 0, 0];
    for (const { p, q, n, d } of pairs) {
      // Past a wall's end the error is the distance to the end, along the line to it; elsewhere it is across the wall.
      const ex = p[0] - q[0], ey = p[1] - q[1];
      const u = d > 1e-9 && Math.abs(n[0] * ex + n[1] * ey) < 0.999 * d ? [ex / d, ey / d] : n;
      const r = u[0]! * ex + u[1]! * ey;
      const rx = p[0] - pivot[0] - m.dx, ry = p[1] - pivot[1] - m.dy;
      const J = [u[0]!, u[1]!, -u[0]! * ry + u[1]! * rx];
      for (let i = 0; i < 3; i++) {
        g[i] = g[i]! - J[i]! * r;
        for (let j = 0; j < 3; j++) A[i * 3 + j] = A[i * 3 + j]! + J[i]! * J[j]!;
      }
    }
    const P = A.slice();
    P[0] = P[0]! + prior, P[4] = P[4]! + prior;
    g[0] = g[0]! - prior * m.dx, g[1] = g[1]! - prior * m.dy;
    const step = solve3(P, g);
    return { next: { pivot, dx: m.dx + step[0], dy: m.dy + step[1], yawRad: m.yawRad + step[2] }, A, moved: Math.hypot(step[0], step[1]) + Math.abs(step[2]) * 50 };
  };
  const last = radii[radii.length - 1]!;
  const zero: PlaneMotion = { dx: 0, dy: 0, yawRad: 0, pivot };
  // The start: the shift (no turn) that puts the most points within the last radius; the GPS's own place wins a tie.
  let start = zero, most = pairsOf(zero, last).length;
  for (let dx = -searchM; dx <= searchM + 1e-9; dx += searchStep)
    for (let dy = -searchM; dy <= searchM + 1e-9; dy += searchStep) {
      const m = { ...zero, dx, dy };
      const k = pairsOf(m, last).length;
      if (k > most) (most = k), (start = m);
    }
  let m = start, it = 0, converged = false, A: number[] = [];
  for (const radius of radii) {
    converged = false;
    for (let k = 0; k < (opts.iterations ?? 100); k++) {
      const pairs = pairsOf(m, radius);
      if (pairs.length < minPairs) return null;
      const r = round(m, pairs);
      m = r.next;
      A = r.A;
      it++;
      if (r.moved < 1e-3) {
        converged = true;
        break;
      }
    }
  }
  const end = pairsOf(m, last);
  if (end.length < minPairs) return null;
  const rms = (ps: Pair[]) => Math.sqrt(ps.reduce((s, x) => s + x.d * x.d, 0) / ps.length);
  // The walls' information on the motion: the shift's covariance is rms² times its block of A⁻¹ (the turn's coupling kept).
  const inv = inverse3(A);
  const sxx = inv[0]!, sxy = inv[1]!, syy = inv[4]!;
  const mid = (sxx + syy) / 2, half = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const e = rms(end);
  const before = pairsOf(zero, reach, false);
  return {
    motion: m,
    rmsM: e,
    rmsBeforeM: before.length ? rms(before) : Infinity,
    pairs: end.length,
    points: points.length,
    iterations: it,
    converged,
    sigmaM: [e * Math.sqrt(mid + half), e * Math.sqrt(Math.max(0, mid - half))],
    weakest: [Math.cos(ang), Math.sin(ang)],
  };
}

/**
 * A photo's pose moved: the centre by (east, north, up) m, then turned by `yawDeg` about the world's up (positive to
 * the right, seen from above), `pitchDeg` about the camera's x (positive up) and `rollDeg` about its axis (positive
 * clockwise in the image).
 */
export interface PoseCorrection {
  eastM: number;
  northM: number;
  upM: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

const POSE_KEYS = ["eastM", "northM", "upM", "yawDeg", "pitchDeg", "rollDeg"] as const;

export function correctedCamera(cam: PinholeCamera, d: PoseCorrection): PinholeCamera {
  const c = cameraCentre(cam);
  const nc = [c[0] + d.eastM, c[1] + d.northM, c[2] + d.upM];
  const rad = Math.PI / 180;
  // World turn about up: a point's camera coordinates are R·Qᵀ·p, Q turning the camera clockwise seen from above.
  const y = -d.yawDeg * rad, cy = Math.cos(y), sy = Math.sin(y);
  const Qt = [[cy, sy, 0], [-sy, cy, 0], [0, 0, 1]];
  // Camera turns: pitch up about x (y is down), roll clockwise about z; both act on camera coordinates.
  const p = d.pitchDeg * rad, cp = Math.cos(p), sp = Math.sin(p);
  const r = d.rollDeg * rad, cr = Math.cos(r), sr = Math.sin(r);
  const P = [[1, 0, 0], [0, cp, sp], [0, -sp, cp]];
  const Z = [[cr, sr, 0], [-sr, cr, 0], [0, 0, 1]];
  const mul = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]) =>
    [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i]![0]! * b[0]![j]! + a[i]![1]! * b[1]![j]! + a[i]![2]! * b[2]![j]!));
  const R = mul(Z, mul(P, mul(cam.R, Qt)));
  const t = R.map((row) => -(row[0]! * nc[0]! + row[1]! * nc[1]! + row[2]! * nc[2]!));
  return { ...cam, R, t };
}

/** A photo's labels (splat-segment.py --building): 0 not scored (what may stand before a wall), 1 sky, 2 ground, 3 a building's face. */
export interface PhotoLabels {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * How well the buildings drawn from `cam` cover the photo's building pixels: the intersection over union of the two,
 * over the pixels labelled sky, ground or building (a tree, a car or a person may hide a wall, so it is not scored).
 * At `widthPx` pixels across; surfaces past `maxDepthM` are not drawn.
 */
export function buildingOverlap(cam: PinholeCamera, triangles: ArrayLike<number>, labels: PhotoLabels, widthPx = 200, maxDepthM = 400): { iou: number; scored: number; photoShare: number } {
  const buf = depthBuffer(cam, triangles, widthPx / cam.W);
  let inter = 0, union = 0, scored = 0, photo = 0;
  for (let y = 0; y < buf.h; y++) {
    const ly = Math.min(labels.height - 1, Math.floor(((y + 0.5) / buf.h) * labels.height));
    for (let x = 0; x < buf.w; x++) {
      const l = labels.data[ly * labels.width + Math.min(labels.width - 1, Math.floor(((x + 0.5) / buf.w) * labels.width))]!;
      if (l === 0) continue;
      scored++;
      const r = buf.z[y * buf.w + x]! < maxDepthM, p = l === 3;
      if (p) photo++;
      if (r && p) inter++;
      if (r || p) union++;
    }
  }
  return { iou: union ? inter / union : 0, scored, photoShare: scored ? photo / scored : 0 };
}

/**
 * A bounded compass search for the least of `cost(u, widthPx)` over u in [−1, 1]^dims: from each start at half the
 * width, steps halving from 1/4 to 1/32; the best `keep` refined at the full width from 1/16 to 1/256.
 */
function boundedSearch(
  dims: number,
  cost: (u: readonly number[], widthPx: number) => number,
  starts: readonly (readonly number[])[],
  width: number,
  keep: number,
): { u: number[]; best: number } {
  const search = (u0: readonly number[], w: number, step0: number, step1: number) => {
    let u = u0.slice(), best = cost(u, w);
    for (let step = step0; step >= step1; step /= 2) {
      for (let moved = true; moved; ) {
        moved = false;
        for (let i = 0; i < dims; i++)
          for (const s of [step, -step]) {
            const v = u.slice();
            v[i] = Math.max(-1, Math.min(1, v[i]! + s));
            if (v[i] === u[i]) continue;
            const c = cost(v, w);
            if (c < best - 1e-9) (best = c), (u = v), (moved = true);
          }
      }
    }
    return { u, best };
  };
  const coarse = starts.map((s) => search(s, width / 2, 0.25, 1 / 32)).sort((p, q) => p.best - q.best);
  return coarse.slice(0, keep).map((s) => search(s.u, width, 1 / 16, 1 / 256)).sort((p, q) => p.best - q.best)[0]!;
}

/** Starts over the first two dimensions (the ground's), an n × n grid and the origin; the rest at 0. */
function groundStarts(dims: number, n: number): number[][] {
  const grid = n > 1 ? Array.from({ length: n }, (_, i) => -1 + (2 * (i + 0.5)) / n) : [];
  const out = [new Array(dims).fill(0)];
  for (const e of grid) for (const nn of grid) out.push([e, nn, ...new Array(dims - 2).fill(0)]);
  return out;
}

export interface PoseRegistration {
  correction: PoseCorrection;
  camera: PinholeCamera;
  /** 1 − the overlap (buildingOverlap) at `widthPx`, at the pose given and at the one found. */
  residualBefore: number;
  residualAfter: number;
  evaluations: number;
  /** Which bounds the correction ends within 2 % of. */
  atBound: string[];
}

/**
 * The pose that best lays the buildings on a photo's building pixels (buildingOverlap), within `bounds` of the pose
 * given: a bounded compass search over the six corrections from a grid of `starts` × `starts` places over the ground
 * (and the pose given). The cost carries `prior` × the squared correction (each over its bound), so a direction the
 * photo does not pin stays near the pose given.
 */
export function registerToBuildings(
  cam: PinholeCamera,
  triangles: ArrayLike<number>,
  labels: PhotoLabels,
  opts: { bounds?: Partial<PoseCorrection>; widthPx?: number; starts?: number; keep?: number; prior?: number; maxDepthM?: number } = {},
): PoseRegistration {
  const b: PoseCorrection = { eastM: 6, northM: 6, upM: 1.5, yawDeg: 4, pitchDeg: 3, rollDeg: 3, ...opts.bounds };
  const width = opts.widthPx ?? 200, prior = opts.prior ?? 0.005;
  const bound = POSE_KEYS.map((k) => b[k]);
  const toCorrection = (u: readonly number[]) => Object.fromEntries(POSE_KEYS.map((k, i) => [k, u[i]! * bound[i]!])) as unknown as PoseCorrection;
  let evaluations = 0;
  const cost = (u: readonly number[], w: number) => {
    evaluations++;
    const o = buildingOverlap(correctedCamera(cam, toCorrection(u)), triangles, labels, w, opts.maxDepthM);
    return 1 - o.iou + prior * u.reduce((s, x) => s + x * x, 0);
  };
  const best = boundedSearch(6, cost, groundStarts(6, opts.starts ?? 3), width, opts.keep ?? 2);
  const correction = toCorrection(best.u);
  const camera = correctedCamera(cam, correction);
  return {
    correction,
    camera,
    residualBefore: 1 - buildingOverlap(cam, triangles, labels, width, opts.maxDepthM).iou,
    residualAfter: 1 - buildingOverlap(camera, triangles, labels, width, opts.maxDepthM).iou,
    evaluations,
    atBound: POSE_KEYS.filter((_, i) => Math.abs(best.u[i]!) > 0.98),
  };
}

/** One rigid motion of a whole capture: a turn by `yawDeg` (to the right, seen from above) about `pivot`'s up, then a shift. */
export interface CaptureMotion {
  eastM: number;
  northM: number;
  upM: number;
  yawDeg: number;
  pivot: Vec2;
}

const MOTION_KEYS = ["eastM", "northM", "upM", "yawDeg"] as const;

export function movedCamera(cam: PinholeCamera, m: CaptureMotion): PinholeCamera {
  const c = cameraCentre(cam);
  const y = (-m.yawDeg * Math.PI) / 180, cy = Math.cos(y), sy = Math.sin(y);
  const x0 = c[0] - m.pivot[0], y0 = c[1] - m.pivot[1];
  const east = m.pivot[0] + cy * x0 - sy * y0 + m.eastM - c[0], north = m.pivot[1] + sy * x0 + cy * y0 + m.northM - c[1];
  return correctedCamera(cam, { eastM: east, northM: north, upM: m.upM, yawDeg: m.yawDeg, pitchDeg: 0, rollDeg: 0 });
}

export interface CaptureRegistration {
  motion: CaptureMotion;
  /** The mean over the photos of 1 − the overlap, before and after. */
  residualBefore: number;
  residualAfter: number;
  evaluations: number;
  atBound: string[];
}

/**
 * The one rigid motion (a shift and a turn about the cameras' centroid) that best lays the buildings on every photo's
 * building pixels at once, within `bounds`: COLMAP poses the photos well to one another, so what is wrong in common is
 * the capture's place, and many photos pin it better than one. Then each photo is refined alone (registerToBuildings)
 * within smaller bounds.
 */
export function registerCaptureToBuildings(
  views: readonly { cam: PinholeCamera; triangles: ArrayLike<number>; labels: PhotoLabels }[],
  opts: { bounds?: Partial<Omit<CaptureMotion, "pivot">>; widthPx?: number; starts?: number; keep?: number; prior?: number; maxDepthM?: number } = {},
): CaptureRegistration {
  const b = { eastM: 10, northM: 10, upM: 2, yawDeg: 3, ...opts.bounds };
  const width = opts.widthPx ?? 200, prior = opts.prior ?? 0.005;
  const centres = views.map((v) => cameraCentre(v.cam));
  const pivot: Vec2 = [centres.reduce((s, c) => s + c[0], 0) / centres.length, centres.reduce((s, c) => s + c[1], 0) / centres.length];
  const bound = MOTION_KEYS.map((k) => b[k]);
  const toMotion = (u: readonly number[]) => ({ ...Object.fromEntries(MOTION_KEYS.map((k, i) => [k, u[i]! * bound[i]!])), pivot }) as CaptureMotion;
  const residual = (m: CaptureMotion, w: number) =>
    views.reduce((s, v) => s + 1 - buildingOverlap(movedCamera(v.cam, m), v.triangles, v.labels, w, opts.maxDepthM).iou, 0) / views.length;
  let evaluations = 0;
  const cost = (u: readonly number[], w: number) => {
    evaluations++;
    return residual(toMotion(u), w) + prior * u.reduce((s, x) => s + x * x, 0);
  };
  const best = boundedSearch(4, cost, groundStarts(4, opts.starts ?? 3), width, opts.keep ?? 2);
  const motion = toMotion(best.u);
  return {
    motion,
    residualBefore: residual(toMotion([0, 0, 0, 0]), width),
    residualAfter: residual(motion, width),
    evaluations,
    atBound: MOTION_KEYS.filter((_, i) => Math.abs(best.u[i]!) > 0.98),
  };
}

function solve3(A: readonly number[], b: readonly number[]): [number, number, number] {
  const x = inverse3(A);
  return [0, 1, 2].map((i) => x[i * 3]! * b[0]! + x[i * 3 + 1]! * b[1]! + x[i * 3 + 2]! * b[2]!) as [number, number, number];
}

function inverse3(m: readonly number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-300;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}
