/**
 * SURFACE2D — storage made EXPLICIT.
 *
 * The old split was `draw = uint8, paint/photo = float32`, stated as an architecture. It is a policy.
 * A thumbnail wants `rgba8`; a GPU preview wants `rgba16f`; a print export wants `rgba32f` in a wide
 * gamut; a legacy parity check wants `rgba8` on purpose. That is ONE semantic operation with several
 * requests — not several engines — and the thing that makes it one is that the request is a value:
 *
 *   sample format . colour space . alpha convention . storage location . extent . tiling . mips
 *
 * Every sample is read and written through the normalized float accessors below, so an operator is
 * written once and runs on any format. Hot loops may specialise (see `./ops.ts`), but they specialise
 * an implementation, never the semantics.
 *
 * ## Why rgba16f is stored in f32 lanes
 *
 * JavaScript has no portable half-float typed array. Rather than pretend, an `rgba16f` surface holds
 * `Float32Array` lanes whose values are always EXACTLY representable as IEEE-754 binary16 — every write
 * goes through `quantizeHalf`. So the precision is honestly half, the arithmetic is fast, and an export
 * to a real 16-bit wire format is a lossless narrowing. The descriptor says `rgba16f` and means it.
 */

import type { ColorSpace } from "../color/space.js";
import { convertColor } from "../color/space.js";
import { rectOfSize, type PixelRect } from "./region.js";

export const SAMPLE_FORMATS = ["rgba8", "rgba16f", "rgba32f"] as const;
export type SampleFormat = (typeof SAMPLE_FORMATS)[number];

export const ALPHA_MODES = ["straight", "premultiplied"] as const;
export type AlphaMode = (typeof ALPHA_MODES)[number];

export const SURFACE_STORAGE = ["cpu", "shared-memory", "webgpu", "remote"] as const;
export type SurfaceStorage = (typeof SURFACE_STORAGE)[number];

export interface Extent2D {
  width: number;
  height: number;
}

/** Everything a consumer must know about a surface's bytes before it may touch them. */
export interface SurfaceDescriptor {
  sampleFormat: SampleFormat;
  colorSpace: ColorSpace;
  alphaMode: AlphaMode;
  storage: SurfaceStorage;
  extent: Extent2D;
  /** Present when the surface is tiled; absent means one contiguous allocation. */
  tileSize?: number;
  /** Present when a mip pyramid exists. Level 0 is the full-resolution surface. */
  mipLevels?: number;
}

export type SampleArray = Uint8ClampedArray | Float32Array;

/** A CPU-resident surface: a descriptor plus `width * height * 4` samples, row-major RGBA. */
export interface Surface2D {
  readonly descriptor: SurfaceDescriptor;
  readonly data: SampleArray;
}

/** Straight or premultiplied RGBA, 0..1 nominal and allowed out of range in flight. */
export type Sample = [number, number, number, number];

/** The default working surface: float32, sRGB-encoded, straight alpha, CPU, untiled. */
export function defaultDescriptor(width: number, height: number): SurfaceDescriptor {
  return {
    sampleFormat: "rgba32f",
    colorSpace: "srgb",
    alphaMode: "straight",
    storage: "cpu",
    extent: { width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) },
  };
}

/** A stable identity for a descriptor — part of every cache key, so two requests that differ only in
 *  sample format cannot collide in the cache. */
export function descriptorKey(d: SurfaceDescriptor): string {
  return [
    d.sampleFormat,
    d.colorSpace,
    d.alphaMode,
    d.storage,
    `${d.extent.width}x${d.extent.height}`,
    d.tileSize ?? 0,
    d.mipLevels ?? 1,
  ].join("|");
}

export function withExtent(d: SurfaceDescriptor, width: number, height: number): SurfaceDescriptor {
  return {
    ...d,
    extent: { width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) },
  };
}

export function surfaceRect(s: Surface2D): PixelRect {
  return rectOfSize(s.descriptor.extent.width, s.descriptor.extent.height);
}

// ── half-float quantisation ──────────────────────────────────────────────────────────────────────

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);

/**
 * Round a float to the nearest IEEE-754 binary16 value, returned as a float32. Round-to-nearest-even,
 * with correct subnormal and overflow behaviour (overflow saturates to +/-65504 rather than becoming
 * Infinity, because a highlight going to Infinity poisons every later blend).
 */
export function quantizeHalf(v: number): number {
  if (!Number.isFinite(v)) return v;
  F32[0] = v;
  const x = U32[0]!;
  const sign = x >>> 31;
  let exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  const s = sign ? -1 : 1;

  if (exp === 0) return s * 0; // f32 subnormal underflows half to zero
  exp -= 127;
  if (exp > 15) return s * 65504;
  if (exp < -24) return s * 0;
  if (exp < -14) {
    // half subnormal: 10 - (-14 - exp) mantissa bits survive
    const shift = -14 - exp;
    const scale = Math.pow(2, -24);
    const q = Math.round((1 + mant / 0x800000) * Math.pow(2, exp) / scale);
    return s * q * scale;
  }
  // normal half: keep 10 mantissa bits, round to nearest even
  const drop = 13;
  const half = 1 << (drop - 1);
  const lsb = (mant >>> drop) & 1;
  mant = (mant + half - 1 + lsb) >>> drop;
  if (mant >= 0x400) {
    mant = 0;
    exp += 1;
    if (exp > 15) return s * 65504;
  }
  return s * (1 + mant / 0x400) * Math.pow(2, exp);
}

/** Quantise one sample value to what `format` can actually hold. The only place precision is lost. */
export function quantizeSample(format: SampleFormat, v: number): number {
  switch (format) {
    case "rgba8":
      return Math.max(0, Math.min(255, Math.round(v * 255))) / 255;
    case "rgba16f":
      return quantizeHalf(v);
    case "rgba32f":
      return Math.fround(v);
  }
}

// ── allocation + access ──────────────────────────────────────────────────────────────────────────

export function allocSamples(format: SampleFormat, count: number): SampleArray {
  return format === "rgba8" ? new Uint8ClampedArray(count) : new Float32Array(count);
}

export function createSurface(descriptor: SurfaceDescriptor): Surface2D {
  const { width, height } = descriptor.extent;
  return { descriptor, data: allocSamples(descriptor.sampleFormat, Math.max(0, width * height * 4)) };
}

/** Wrap existing samples. Throws when the array length disagrees with the extent, because a surface
 *  whose descriptor lies about its own size corrupts every loop that trusts it. */
export function wrapSurface(descriptor: SurfaceDescriptor, data: SampleArray): Surface2D {
  const expected = descriptor.extent.width * descriptor.extent.height * 4;
  if (data.length !== expected) {
    throw new Error(
      `surface data length ${data.length} does not match extent ${descriptor.extent.width}x${descriptor.extent.height} (expected ${expected})`,
    );
  }
  if (descriptor.sampleFormat === "rgba8" && !(data instanceof Uint8ClampedArray)) {
    throw new Error("rgba8 surfaces must be backed by a Uint8ClampedArray");
  }
  if (descriptor.sampleFormat !== "rgba8" && !(data instanceof Float32Array)) {
    throw new Error(`${descriptor.sampleFormat} surfaces must be backed by a Float32Array`);
  }
  return { descriptor, data };
}

export function cloneSurface(s: Surface2D): Surface2D {
  const data =
    s.data instanceof Uint8ClampedArray ? new Uint8ClampedArray(s.data) : new Float32Array(s.data);
  return { descriptor: { ...s.descriptor, extent: { ...s.descriptor.extent } }, data };
}

const BYTE_SCALE = 1 / 255;

/** Read one sample as normalized floats, whatever the storage format is. Out of bounds reads as zero. */
export function getSample(s: Surface2D, x: number, y: number, out: Sample = [0, 0, 0, 0]): Sample {
  const { width, height } = s.descriptor.extent;
  if (x < 0 || y < 0 || x >= width || y >= height) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return out;
  }
  const i = (y * width + x) * 4;
  const d = s.data;
  if (s.descriptor.sampleFormat === "rgba8") {
    out[0] = d[i]! * BYTE_SCALE;
    out[1] = d[i + 1]! * BYTE_SCALE;
    out[2] = d[i + 2]! * BYTE_SCALE;
    out[3] = d[i + 3]! * BYTE_SCALE;
  } else {
    out[0] = d[i]!;
    out[1] = d[i + 1]!;
    out[2] = d[i + 2]!;
    out[3] = d[i + 3]!;
  }
  return out;
}

/** Write one sample, quantised to the surface's format. Out of bounds is a no-op. */
export function setSample(s: Surface2D, x: number, y: number, c: Sample): void {
  const { width, height } = s.descriptor.extent;
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const i = (y * width + x) * 4;
  const d = s.data;
  if (s.descriptor.sampleFormat === "rgba8") {
    d[i] = c[0] * 255;
    d[i + 1] = c[1] * 255;
    d[i + 2] = c[2] * 255;
    d[i + 3] = c[3] * 255;
  } else if (s.descriptor.sampleFormat === "rgba16f") {
    d[i] = quantizeHalf(c[0]);
    d[i + 1] = quantizeHalf(c[1]);
    d[i + 2] = quantizeHalf(c[2]);
    d[i + 3] = quantizeHalf(c[3]);
  } else {
    d[i] = c[0];
    d[i + 1] = c[1];
    d[i + 2] = c[2];
    d[i + 3] = c[3];
  }
}

/** Read the whole surface into a fresh normalized `Float32Array` — the shape every operator wants. */
export function toFloatSamples(s: Surface2D): Float32Array {
  if (s.descriptor.sampleFormat !== "rgba8") return new Float32Array(s.data);
  const out = new Float32Array(s.data.length);
  for (let i = 0; i < out.length; i++) out[i] = s.data[i]! * BYTE_SCALE;
  return out;
}

/** Write normalized float samples back into a surface, quantising per format. */
export function fromFloatSamples(target: Surface2D, src: Float32Array): void {
  const n = Math.min(target.data.length, src.length);
  const d = target.data;
  switch (target.descriptor.sampleFormat) {
    case "rgba8":
      for (let i = 0; i < n; i++) d[i] = src[i]! * 255;
      return;
    case "rgba16f":
      for (let i = 0; i < n; i++) d[i] = quantizeHalf(src[i]!);
      return;
    case "rgba32f":
      for (let i = 0; i < n; i++) d[i] = src[i]!;
      return;
  }
}

// ── conversion ───────────────────────────────────────────────────────────────────────────────────

export function toStraightAlpha(c: Sample): Sample {
  if (c[3] <= 0) return [0, 0, 0, 0];
  return [c[0] / c[3], c[1] / c[3], c[2] / c[3], c[3]];
}

export function toPremultiplied(c: Sample): Sample {
  return [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
}

/**
 * Convert a surface to another descriptor's format / colour space / alpha convention, at the SAME
 * extent. Resizing is `resampleSurface` (`./ops.ts`) — deliberately a different call, because one is
 * lossless-in-geometry and the other is not, and merging them hides which happened.
 */
export function convertSurface(src: Surface2D, target: SurfaceDescriptor): Surface2D {
  const sameExtent =
    src.descriptor.extent.width === target.extent.width &&
    src.descriptor.extent.height === target.extent.height;
  if (!sameExtent) {
    throw new Error("convertSurface does not resize — use resampleSurface");
  }
  const out = createSurface(target);
  const spaceChanges = src.descriptor.colorSpace !== target.colorSpace;
  const alphaChanges = src.descriptor.alphaMode !== target.alphaMode;
  const c: Sample = [0, 0, 0, 0];
  const { width, height } = target.extent;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      getSample(src, x, y, c);
      let v: Sample = c;
      if (alphaChanges) {
        v = src.descriptor.alphaMode === "premultiplied" ? toStraightAlpha(v) : v;
      }
      if (spaceChanges) {
        const [r, g, b] = convertColor(src.descriptor.colorSpace, target.colorSpace, [
          v[0],
          v[1],
          v[2],
        ]);
        v = [r, g, b, v[3]];
      }
      if (alphaChanges && target.alphaMode === "premultiplied") v = toPremultiplied(v);
      setSample(out, x, y, v);
    }
  }
  return out;
}

/**
 * 8-bit RGBA bytes for display or a byte wire format — the one place a float pipeline finally has to
 * become a byte.
 *
 * The return type is `Uint8ClampedArray<ArrayBuffer>` rather than the default `<ArrayBufferLike>`
 * because that is what `new ImageData(...)` accepts: a `SharedArrayBuffer`-backed array is not
 * assignable, and every caller here is heading straight for an ImageData.
 */
export function surfaceToBytes(s: Surface2D): Uint8ClampedArray<ArrayBuffer> {
  if (s.descriptor.sampleFormat === "rgba8" && s.data instanceof Uint8ClampedArray) {
    const copy = new Uint8ClampedArray(new ArrayBuffer(s.data.length));
    copy.set(s.data);
    return copy;
  }
  const out = new Uint8ClampedArray(new ArrayBuffer(s.data.length));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.max(0, Math.min(1, s.data[i]!)) * 255);
  return out;
}

/** Decode 8-bit RGBA bytes into a surface of `descriptor` (extent must match). */
export function surfaceFromBytes(
  bytes: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  descriptor?: SurfaceDescriptor,
): Surface2D {
  const d = descriptor ?? defaultDescriptor(width, height);
  const out = createSurface(withExtent(d, width, height));
  const n = Math.min(bytes.length, out.data.length);
  if (out.descriptor.sampleFormat === "rgba8") {
    for (let i = 0; i < n; i++) out.data[i] = bytes[i]!;
  } else if (out.descriptor.sampleFormat === "rgba16f") {
    for (let i = 0; i < n; i++) out.data[i] = quantizeHalf(bytes[i]! * BYTE_SCALE);
  } else {
    for (let i = 0; i < n; i++) out.data[i] = bytes[i]! * BYTE_SCALE;
  }
  return out;
}
