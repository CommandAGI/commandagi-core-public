/**
 * COMPRESSED gaussian-splat format parsers → {@link GaussianSplatFeature}.
 *
 * PURE + SYNCHRONOUS: no DOM, no async, no external deps, type-only imports. These are the compressed
 * transport formats real users ship (raw gaussian PLY is far too fat): mkkellogg `.ksplat`
 * (GaussianSplats3D) and Niantic `.spz` ("jpeg for splats"). The uncompressed PLY / antimatter15
 * `.splat` paths live in {@link ./scientific} (`parsePlySplat` / `parseSplatAntimatter`) — this file is
 * only the bucketed/quantized cousins.
 *
 * Output conventions MATCH `parsePlySplat` exactly (see scientific.ts):
 *   - positions 3N (world units, mm)
 *   - scales 3N — WORLD-space (linear) scales. ksplat stores already-linear covariance scales (kept
 *     as-is); spz stores log-scale bytes (exp'd here).
 *   - rotations 4N as [x,y,z,w], normalized
 *   - colors 4N rgba 0..1 — SH DC → color via `0.5 + C0·f_dc`, opacity → sigmoid/pre-baked alpha
 *   - shDegree (0..3) + optional `sh` (per splat, `restCount=(deg+1)²−1` RGB triples, interleaved)
 *
 * Correctness-first: a wrong byte offset yields NaN geometry, so every parser sanity-checks buffer
 * length / counts and THROWS a clear Error rather than emitting garbage. Where a format's exact bit
 * layout has version-dependent ambiguity, the assumption is documented inline and guarded.
 *
 * Buffers are handed in ALREADY de-gzipped by the caller — EXCEPT `.spz`, which carries its OWN internal
 * gzip. Since app-3d-design is sync/no-deps we cannot inflate: `parseSpz` detects the gzip magic and throws
 * `"spz: gzip payload — caller must inflate"`; the web caller DecompressionStream-inflates then calls
 * `parseSpzRaw` on the inflated payload.
 *
 * NOTE (future): `parseCompressedPly` (Niantic/PlayCanvas "compressed PLY" with quantized chunk elements)
 * is intentionally NOT implemented here yet — the standard uncompressed PLY splat parser in scientific.ts
 * (`parsePlySplat`) already covers plain gaussian PLYs.
 */

import { newId } from "@commandagi/3d-core/ids";
import type { GaussianSplatFeature } from "@commandagi/3d-core/types";

// ============================================================================
// Shared helpers (kept local so this module has zero cross-file coupling)
// ============================================================================

/** SH band-0 constant: color = 0.5 + SH_C0 * f_dc  (matches scientific.ts). */
const SH_C0 = 0.28209479177387814;

/** Per-splat capacity cap — uniform stride subsample above this, like the other splat parsers. */
const SPLAT_CAP = 400000;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** IEEE-754 half (uint16) → float32. Used by ksplat compressionLevel 1/2. */
function halfToFloat(h: number): number {
  const sign = (h & 0x8000) >> 15;
  const exp = (h & 0x7c00) >> 10;
  const frac = h & 0x03ff;
  if (exp === 0) return (sign ? -1 : 1) * Math.pow(2, -14) * (frac / 1024);
  if (exp === 0x1f) return frac ? NaN : sign ? -Infinity : Infinity;
  return (sign ? -1 : 1) * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

/** `restCount = (deg+1)² − 1` (per channel) → SH degree (deg1→3, deg2→8, deg3→15). */
function shDegreeFromRestCount(restCount: number): 0 | 1 | 2 | 3 {
  if (restCount >= 15) return 3;
  if (restCount >= 8) return 2;
  if (restCount >= 3) return 1;
  return 0;
}

/** Per-channel higher-SH coefficient count for a degree (0,3,8,15). */
function restCountForDegree(deg: number): number {
  switch (deg) {
    case 1:
      return 3;
    case 2:
      return 8;
    case 3:
      return 15;
    default:
      return 0;
  }
}

// ============================================================================
// 1. mkkellogg `.ksplat` (GaussianSplats3D SplatBuffer)
// ============================================================================
//
// Reference: mkkellogg/GaussianSplats3D — `src/loaders/SplatBuffer.js`. On-disk layout (v0.1):
//
//   [0 .. 4096)                        MAIN HEADER (HeaderSizeBytes = 4096)
//   [4096 .. 4096 + maxSectionCount*1024)   SECTION HEADERS (SectionHeaderSizeBytes = 1024 each)
//   [... ]                             per-section splat data blocks (concatenated, storageSizeBytes each)
//
// MAIN HEADER (little-endian):
//   u8  versionMajor          @0
//   u8  versionMinor          @1
//   u32 maxSectionCount       @4
//   u32 sectionCount          @8
//   u32 maxSplatCount         @12
//   u32 splatCount            @16
//   u16 compressionLevel      @20   (0 = float32, 1 = 16-bit half + bucketed positions, 2 = +SH u8)
//   f32 sceneCenter.x/y/z     @24/@28/@32
//
// SECTION HEADER (little-endian, 1024 bytes each):
//   u32 splatCount                    @0
//   u32 maxSplatCount                 @4
//   u32 bucketSize                    @8    (splats per full bucket)
//   u32 bucketCount                   @12
//   f32 bucketBlockSize               @16   (edge length of a bucket cube, world units)
//   u16 bucketStorageSizeBytes        @20   (bytes per stored bucket center; 12 = 3×f32)
//   u32 compressionScaleRange         @24   (quantization half-range for positions; 0 → default)
//   u32 storageSizeBytes              @28   (byte size of THIS section's splat data block)
//   u32 fullBucketCount               @32
//   u32 partiallyFilledBucketCount    @36
//   u16 sphericalHarmonicsDegree      @40
//
// Per-splat record order within a section's data block: Center, Scale, Rotation, Color, [SH].
//   level 0: Center 3×f32(12) Scale 3×f32(12) Rotation 4×f32(16) Color 4×u8(4)  + SH 3·rest×f32
//   level 1: Center 3×u16(6)  Scale 3×half(6) Rotation 4×half(8) Color 4×u8(4)  + SH 3·rest×half
//   level 2: (== level 1 but SH stored as u8) — SH-quantized path NOT decoded here → throws.
//
// For compressed positions (level ≥1): each section prepends partial-bucket metadata (u32 length per
// partially-filled bucket) then the bucket-center storage, then the splat rows. A splat's quantized
// position is dequantized against ITS bucket center:
//   scaleFactor = bucketBlockSize / 2 / compressionScaleRange
//   world_c     = (rawU16 - compressionScaleRange) * scaleFactor + bucketCenter_c
// We support the common case where partiallyFilledBucketCount === 0 (bucket i = floor(localIdx/bucketSize));
// non-trivial partial-bucket packing is not disambiguated here and THROWS rather than risk garbage.

const KSPLAT_HEADER_BYTES = 4096;
const KSPLAT_SECTION_HEADER_BYTES = 1024;

interface KsplatSection {
  splatCount: number;
  bucketSize: number;
  bucketCount: number;
  bucketBlockSize: number;
  bucketStorageSizeBytes: number;
  compressionScaleRange: number;
  storageSizeBytes: number;
  fullBucketCount: number;
  partiallyFilledBucketCount: number;
  shDegree: number;
  /** Byte offset of this section's data block from the start of the buffer. */
  dataBase: number;
}

export function parseKsplat(buffer: ArrayBuffer, name?: string): GaussianSplatFeature {
  if (buffer.byteLength < KSPLAT_HEADER_BYTES) {
    throw new Error(
      `ksplat: buffer shorter than the ${KSPLAT_HEADER_BYTES}-byte main header (got ${buffer.byteLength})`,
    );
  }
  const view = new DataView(buffer);

  const versionMajor = view.getUint8(0);
  const versionMinor = view.getUint8(1);
  const maxSectionCount = view.getUint32(4, true);
  const sectionCount = view.getUint32(8, true);
  const totalSplatCount = view.getUint32(16, true);
  const compressionLevel = view.getUint16(20, true);

  if (versionMajor !== 0) {
    throw new Error(
      `ksplat: unsupported versionMajor ${versionMajor}.${versionMinor} (expected 0.x)`,
    );
  }
  if (sectionCount <= 0 || sectionCount > maxSectionCount || maxSectionCount > 4096) {
    throw new Error(
      `ksplat: implausible section counts (sectionCount=${sectionCount}, maxSectionCount=${maxSectionCount})`,
    );
  }
  if (totalSplatCount < 0 || totalSplatCount > 100_000_000) {
    throw new Error(`ksplat: implausible splatCount ${totalSplatCount}`);
  }
  if (compressionLevel === 2) {
    throw new Error("ksplat: compressionLevel 2 (SH-quantized) not supported");
  }
  if (compressionLevel !== 0 && compressionLevel !== 1) {
    throw new Error(`ksplat: unsupported compressionLevel ${compressionLevel} (only 0/1)`);
  }

  const sectionHeadersEnd = KSPLAT_HEADER_BYTES + maxSectionCount * KSPLAT_SECTION_HEADER_BYTES;
  if (buffer.byteLength < sectionHeadersEnd) {
    throw new Error(
      `ksplat: buffer too short for ${maxSectionCount} section headers (need ${sectionHeadersEnd}, got ${buffer.byteLength})`,
    );
  }

  // Parse section headers, accumulating each section's data-block base offset.
  const sections: KsplatSection[] = [];
  let dataCursor = sectionHeadersEnd;
  for (let s = 0; s < sectionCount; s++) {
    const h = KSPLAT_HEADER_BYTES + s * KSPLAT_SECTION_HEADER_BYTES;
    const splatCount = view.getUint32(h + 0, true);
    const bucketSize = view.getUint32(h + 8, true);
    const bucketCount = view.getUint32(h + 12, true);
    const bucketBlockSize = view.getFloat32(h + 16, true);
    const bucketStorageSizeBytes = view.getUint16(h + 20, true);
    let compressionScaleRange = view.getUint32(h + 24, true);
    const storageSizeBytes = view.getUint32(h + 28, true);
    const fullBucketCount = view.getUint32(h + 32, true);
    const partiallyFilledBucketCount = view.getUint32(h + 36, true);
    const shDegree = view.getUint16(h + 40, true);

    if (splatCount < 0 || splatCount > 100_000_000) {
      throw new Error(`ksplat: section ${s} implausible splatCount ${splatCount}`);
    }
    if (compressionLevel === 1 && compressionScaleRange === 0) {
      // Default half-range for 16-bit quantized positions.
      compressionScaleRange = 32767;
    }
    sections.push({
      splatCount,
      bucketSize,
      bucketCount,
      bucketBlockSize,
      bucketStorageSizeBytes: bucketStorageSizeBytes || 12,
      compressionScaleRange,
      storageSizeBytes,
      fullBucketCount,
      partiallyFilledBucketCount,
      shDegree,
      dataBase: dataCursor,
    });
    dataCursor += storageSizeBytes;
  }

  if (dataCursor > buffer.byteLength) {
    throw new Error(
      `ksplat: section data overruns buffer (need ${dataCursor}, got ${buffer.byteLength})`,
    );
  }

  // Overall SH degree = max across sections (usually uniform).
  let shDegree: 0 | 1 | 2 | 3 = 0;
  for (const sec of sections) {
    const d = shDegreeFromRestCount(restCountForDegree(sec.shDegree));
    if (d > shDegree) shDegree = d;
  }
  const restCount = restCountForDegree(shDegree);
  const hasSh = shDegree >= 1;

  // Subsample stride to respect the cap.
  const stride = totalSplatCount > SPLAT_CAP ? Math.ceil(totalSplatCount / SPLAT_CAP) : 1;

  const positions: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const colors: number[] = [];
  const sh: number[] = [];

  let globalIdx = 0; // running splat index across sections (for subsample stride)

  for (const sec of sections) {
    const secRest = restCountForDegree(sec.shDegree);
    const shComponents = secRest * 3; // per splat, across all 3 channels

    // Per-splat record size + component byte offsets within a record.
    let recCenter: number;
    let recScale: number;
    let recRot: number;
    let recColor: number;
    let recBytes: number;
    let shBytesPerComp: number;
    if (compressionLevel === 0) {
      recCenter = 0;
      recScale = 12;
      recRot = 24;
      recColor = 40;
      shBytesPerComp = 4;
      recBytes = 44 + shComponents * shBytesPerComp;
    } else {
      recCenter = 0;
      recScale = 6;
      recRot = 12;
      recColor = 20;
      shBytesPerComp = 2;
      recBytes = 24 + shComponents * shBytesPerComp;
    }
    const recSh = recColor + 4;

    // Locate the splat rows within this section's data block.
    let splatBase = sec.dataBase;
    let bucketCenterBase = 0;
    if (compressionLevel >= 1) {
      if (sec.partiallyFilledBucketCount > 0) {
        throw new Error(
          "ksplat: compressed section with partially-filled buckets is not supported (ambiguous bucket assignment)",
        );
      }
      const partialMeta = sec.partiallyFilledBucketCount * 4; // u32 length per partial bucket
      bucketCenterBase = sec.dataBase + partialMeta;
      const bucketStorage = sec.bucketStorageSizeBytes * sec.bucketCount;
      splatBase = bucketCenterBase + bucketStorage;
    }

    const need = splatBase + sec.splatCount * recBytes - sec.dataBase;
    if (need > sec.storageSizeBytes && sec.storageSizeBytes > 0) {
      throw new Error(
        `ksplat: section splat data (${need}B) overruns its storageSizeBytes (${sec.storageSizeBytes}B)`,
      );
    }
    if (splatBase + sec.splatCount * recBytes > buffer.byteLength) {
      throw new Error("ksplat: section splat data overruns buffer");
    }

    for (let k = 0; k < sec.splatCount; k++, globalIdx++) {
      if (globalIdx % stride !== 0) continue;
      const rec = splatBase + k * recBytes;

      // --- position ---
      let px: number;
      let py: number;
      let pz: number;
      if (compressionLevel === 0) {
        px = view.getFloat32(rec + recCenter, true);
        py = view.getFloat32(rec + recCenter + 4, true);
        pz = view.getFloat32(rec + recCenter + 8, true);
      } else {
        // Dequantize u16 against the splat's bucket center.
        const bucketIdx =
          sec.bucketSize > 0 ? Math.min(Math.floor(k / sec.bucketSize), sec.bucketCount - 1) : 0;
        const bc = bucketCenterBase + bucketIdx * sec.bucketStorageSizeBytes;
        const cx = view.getFloat32(bc, true);
        const cy = view.getFloat32(bc + 4, true);
        const cz = view.getFloat32(bc + 8, true);
        const scaleFactor = sec.bucketBlockSize / 2 / sec.compressionScaleRange;
        const qx = view.getUint16(rec + recCenter, true);
        const qy = view.getUint16(rec + recCenter + 2, true);
        const qz = view.getUint16(rec + recCenter + 4, true);
        px = (qx - sec.compressionScaleRange) * scaleFactor + cx;
        py = (qy - sec.compressionScaleRange) * scaleFactor + cy;
        pz = (qz - sec.compressionScaleRange) * scaleFactor + cz;
      }
      positions.push(px, py, pz);

      // --- scale (already-linear world scales; kept as-is, NO exp) ---
      if (compressionLevel === 0) {
        scales.push(
          view.getFloat32(rec + recScale, true),
          view.getFloat32(rec + recScale + 4, true),
          view.getFloat32(rec + recScale + 8, true),
        );
      } else {
        scales.push(
          halfToFloat(view.getUint16(rec + recScale, true)),
          halfToFloat(view.getUint16(rec + recScale + 2, true)),
          halfToFloat(view.getUint16(rec + recScale + 4, true)),
        );
      }

      // --- rotation quaternion → normalize → [x,y,z,w] ---
      // SplatBuffer stores the 4 quaternion components in shader order (x,y,z,w); we renormalize.
      let r0: number;
      let r1: number;
      let r2: number;
      let r3: number;
      if (compressionLevel === 0) {
        r0 = view.getFloat32(rec + recRot, true);
        r1 = view.getFloat32(rec + recRot + 4, true);
        r2 = view.getFloat32(rec + recRot + 8, true);
        r3 = view.getFloat32(rec + recRot + 12, true);
      } else {
        r0 = halfToFloat(view.getUint16(rec + recRot, true));
        r1 = halfToFloat(view.getUint16(rec + recRot + 2, true));
        r2 = halfToFloat(view.getUint16(rec + recRot + 4, true));
        r3 = halfToFloat(view.getUint16(rec + recRot + 6, true));
      }
      const qn = Math.hypot(r0, r1, r2, r3) || 1;
      rotations.push(r0 / qn, r1 / qn, r2 / qn, r3 / qn);

      // --- color rgba (already SH-DC-baked at conversion) → /255 ---
      colors.push(
        view.getUint8(rec + recColor) / 255,
        view.getUint8(rec + recColor + 1) / 255,
        view.getUint8(rec + recColor + 2) / 255,
        view.getUint8(rec + recColor + 3) / 255,
      );

      // --- higher SH bands ---
      // Stored (per splat) as `secRest` coefficients × 3 channels. We assume coefficient-major,
      // channel-inner storage → already the interleaved [c0_r,c0_g,c0_b, c1_r, …] the type wants.
      if (hasSh) {
        const emit = restCount * 3; // target components for the DOC-declared degree
        let read = 0;
        for (let c = 0; c < shComponents && read < emit; c++) {
          const off = rec + recSh + c * shBytesPerComp;
          const v =
            compressionLevel === 0
              ? view.getFloat32(off, true)
              : halfToFloat(view.getUint16(off, true));
          sh.push(v);
          read++;
        }
        // Pad if this section carries a lower degree than the document degree.
        while (read < emit) {
          sh.push(0);
          read++;
        }
      }
    }
  }

  const count = positions.length / 3;
  if (count === 0) {
    throw new Error("ksplat: decoded 0 splats");
  }
  // Sanity: geometry must be finite.
  if (!Number.isFinite(positions[0]) || !Number.isFinite(scales[0])) {
    throw new Error("ksplat: decoded non-finite geometry (offset/version mismatch)");
  }

  const feature: GaussianSplatFeature = {
    id: newId("feat"),
    name: name ?? "Gaussian Splat",
    type: "gaussianSplat",
    count,
    positions,
    scales,
    rotations,
    colors,
    shDegree,
    source: { format: "ksplat", fileName: name, shDegree, splatCount: count },
  };
  if (hasSh) feature.sh = sh;
  return feature;
}

// ============================================================================
// 2. Niantic `.spz` ("jpeg for splats")
// ============================================================================
//
// Reference: nianticlabs/spz — `src/cc/load-spz.cc` (PackedGaussians serialization). The `.spz` file is
// INTERNALLY gzip-compressed; the inflated payload is:
//
//   HEADER (16 bytes, little-endian):
//     u32 magic          @0   = 0x5053474e  ("NGSP": bytes 4e 47 53 50)
//     u32 version        @4   (1 or 2 supported)
//     u32 numPoints      @8
//     u8  shDegree       @12  (0..3)
//     u8  fractionalBits @13  (fixed-point fractional bits for 24-bit positions)
//     u8  flags          @14  (bit0 = antialiased)
//     u8  reserved       @15
//
//   Then packed component arrays, in the order `serializePackedGaussians` writes them (load-spz.cc, read
//   2026-11-03), each contiguous over ALL points:
//     positions : numPoints × 3 × int24 (little-endian signed, 3 bytes/comp) → value / (1<<fractionalBits)
//     alphas    : numPoints × 1 × u8  → alpha = byte/255 (pre-sigmoid'd opacity, already 0..1)
//     colors    : numPoints × 3 × u8  → f_dc = (byte/255 − 0.5)/0.15; rgb = 0.5 + C0·f_dc
//     scales    : numPoints × 3 × u8  → log-scale = byte/16 − 10 → world scale = exp(that)
//     rotations : numPoints × 3 × u8  → xyz = byte/127.5 − 1; w = sqrt(max(0,1−|xyz|²)); normalize
//     sh        : numPoints × (restCount·3) × u8 → coeff = (byte − 128)/128  (coeff-major, channel-inner)
const SPZ_HEADER_BYTES = 16;
const SPZ_MAGIC = 0x5053474e; // "NGSP"
const SPZ_COLOR_SCALE = 0.15; // spz color quantization scale

/**
 * Parse a `.spz` file. Because `.spz` is internally gzip-compressed and this module cannot inflate,
 * this detects the gzip magic (0x1f 0x8b) and throws — the web caller must DecompressionStream-inflate
 * then call {@link parseSpzRaw}. (If a non-gzip payload is handed in — already inflated — it delegates to
 * parseSpzRaw.)
 */
export function parseSpz(buffer: ArrayBuffer, name?: string): GaussianSplatFeature {
  const b = new Uint8Array(buffer);
  if (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) {
    throw new Error("spz: gzip payload — caller must inflate");
  }
  return parseSpzRaw(buffer, name);
}

/** Parse an ALREADY-INFLATED `.spz` payload. See the layout comment above. */
export function parseSpzRaw(buffer: ArrayBuffer, name?: string): GaussianSplatFeature {
  if (buffer.byteLength < SPZ_HEADER_BYTES) {
    throw new Error(`spz: buffer shorter than the ${SPZ_HEADER_BYTES}-byte header`);
  }
  const view = new DataView(buffer);

  const magic = view.getUint32(0, true);
  if (magic !== SPZ_MAGIC) {
    throw new Error(
      `spz: bad magic 0x${magic.toString(16)} (expected 0x${SPZ_MAGIC.toString(16)} "NGSP")`,
    );
  }
  const version = view.getUint32(4, true);
  if (version !== 1 && version !== 2) {
    throw new Error(`spz: unsupported version ${version} (only 1/2)`);
  }
  const numPoints = view.getUint32(8, true);
  const shDegreeRaw = view.getUint8(12);
  const fractionalBits = view.getUint8(13);
  // flags @14, reserved @15 — read for completeness (antialiased flag not needed for geometry).

  if (numPoints <= 0 || numPoints > 100_000_000) {
    throw new Error(`spz: implausible numPoints ${numPoints}`);
  }
  if (shDegreeRaw > 3) {
    throw new Error(`spz: unsupported shDegree ${shDegreeRaw}`);
  }
  if (fractionalBits <= 0 || fractionalBits > 24) {
    throw new Error(`spz: implausible fractionalBits ${fractionalBits}`);
  }

  const shDegree = shDegreeRaw as 0 | 1 | 2 | 3;
  const restCount = restCountForDegree(shDegree);
  const hasSh = shDegree >= 1;

  // Byte sizes of each contiguous array.
  const posBytes = numPoints * 3 * 3; // int24
  const scaleBytes = numPoints * 3;
  const rotBytes = numPoints * 3;
  const alphaBytes = numPoints * 1;
  const colorBytes = numPoints * 3;
  const shBytes = numPoints * restCount * 3;
  const totalNeeded =
    SPZ_HEADER_BYTES + posBytes + scaleBytes + rotBytes + alphaBytes + colorBytes + shBytes;
  if (buffer.byteLength < totalNeeded) {
    throw new Error(
      `spz: payload too short (need ${totalNeeded} bytes for ${numPoints} points @ shDegree ${shDegree}, got ${buffer.byteLength})`,
    );
  }

  // Array base offsets.
  const posBase = SPZ_HEADER_BYTES;
  const alphaBase = posBase + posBytes;
  const colorBase = alphaBase + alphaBytes;
  const scaleBase = colorBase + colorBytes;
  const rotBase = scaleBase + scaleBytes;
  const shBase = rotBase + rotBytes;

  const invFixed = 1 / (1 << fractionalBits);
  const stride = numPoints > SPLAT_CAP ? Math.ceil(numPoints / SPLAT_CAP) : 1;

  const positions: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const colors: number[] = [];
  const sh: number[] = [];

  const readInt24 = (off: number): number => {
    const b0 = view.getUint8(off);
    const b1 = view.getUint8(off + 1);
    const b2 = view.getUint8(off + 2);
    let v = b0 | (b1 << 8) | (b2 << 16);
    if (v & 0x800000) v -= 0x1000000; // sign-extend 24-bit
    return v;
  };

  for (let i = 0; i < numPoints; i += stride) {
    // --- position: 3 × int24 fixed-point ---
    const pOff = posBase + i * 9;
    positions.push(
      readInt24(pOff) * invFixed,
      readInt24(pOff + 3) * invFixed,
      readInt24(pOff + 6) * invFixed,
    );

    // --- scale: log-scale byte → exp → world scale ---
    const sOff = scaleBase + i * 3;
    scales.push(
      Math.exp(view.getUint8(sOff) / 16 - 10),
      Math.exp(view.getUint8(sOff + 1) / 16 - 10),
      Math.exp(view.getUint8(sOff + 2) / 16 - 10),
    );

    // --- rotation: 3 × u8 (xyz), reconstruct w ---
    const rOff = rotBase + i * 3;
    const rx = view.getUint8(rOff) / 127.5 - 1;
    const ry = view.getUint8(rOff + 1) / 127.5 - 1;
    const rz = view.getUint8(rOff + 2) / 127.5 - 1;
    const wsq = 1 - (rx * rx + ry * ry + rz * rz);
    const rw = wsq > 0 ? Math.sqrt(wsq) : 0;
    const qn = Math.hypot(rx, ry, rz, rw) || 1;
    rotations.push(rx / qn, ry / qn, rz / qn, rw / qn);

    // --- color (SH DC) + alpha ---
    const cOff = colorBase + i * 3;
    const fr = (view.getUint8(cOff) / 255 - 0.5) / SPZ_COLOR_SCALE;
    const fg = (view.getUint8(cOff + 1) / 255 - 0.5) / SPZ_COLOR_SCALE;
    const fb = (view.getUint8(cOff + 2) / 255 - 0.5) / SPZ_COLOR_SCALE;
    const a = clamp(view.getUint8(alphaBase + i) / 255, 0, 1); // pre-sigmoid'd → already 0..1
    colors.push(
      clamp(0.5 + SH_C0 * fr, 0, 1),
      clamp(0.5 + SH_C0 * fg, 0, 1),
      clamp(0.5 + SH_C0 * fb, 0, 1),
      a,
    );

    // --- higher SH bands: coeff-major, channel-inner → interleaved [c0r,c0g,c0b,…] ---
    if (hasSh) {
      const sOffBase = shBase + i * restCount * 3;
      for (let c = 0; c < restCount * 3; c++) {
        sh.push((view.getUint8(sOffBase + c) - 128) / 128);
      }
    }
  }

  const count = positions.length / 3;
  if (count === 0) throw new Error("spz: decoded 0 splats");
  if (!Number.isFinite(positions[0]) || !Number.isFinite(scales[0])) {
    throw new Error("spz: decoded non-finite geometry (header/offset mismatch)");
  }

  const feature: GaussianSplatFeature = {
    id: newId("feat"),
    name: name ?? "Gaussian Splat",
    type: "gaussianSplat",
    count,
    positions,
    scales,
    rotations,
    colors,
    shDegree,
    source: { format: "spz", fileName: name, shDegree, splatCount: count },
  };
  if (hasSh) feature.sh = sh;
  return feature;
}

// parseCompressedPly — intentionally not implemented (see file header). Uncompressed gaussian PLYs are
// handled by parsePlySplat in ./scientific.
