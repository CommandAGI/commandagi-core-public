/**
 * Scientific / 3D "reality" file-format parsers → 3D document Feature objects.
 *
 * PURE + SYNCHRONOUS: no DOM, no async, no external deps. Buffers handed in are ALREADY decompressed
 * (the browser caller runs gzip through DecompressionStream first), so nothing here inflates anything.
 * Each parser decodes a native scientific format into one of the kernel-free "reality" primitives
 * defined in {@link ../model/types}:
 *
 *   - SWC neuron/vascular traces → {@link SkeletonFeature}
 *   - Gaussian-splat PLY / .splat → {@link GaussianSplatFeature}
 *   - Generic PLY point clouds    → {@link PointCloudFeature}
 *   - NRRD / NIfTI scalar volumes  → {@link VolumeFeature}
 *
 * Large sources are downsampled on import (each parser documents its cap) so a 3D document never balloons.
 * Binary reads go through DataView with explicit endianness. Malformed input throws an Error with a
 * clear message rather than emitting NaN geometry.
 */

import { newId } from "@commandagi/3d-core/ids";
import type {
  Feature,
  GaussianSplatFeature,
  PointCloudFeature,
  SkeletonFeature,
  Vec3,
  VolumeFeature,
} from "@commandagi/3d-core/types";

// ============================================================================
// Shared helpers
// ============================================================================

/** Clamp a number into [lo, hi]. */
function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Logistic sigmoid, used for gaussian-splat opacity. */
function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Spherical-harmonic band-0 constant: color = 0.5 + SH_C0 * f_dc. */
const SH_C0 = 0.28209479177387814;

// ============================================================================
// 1. SWC — neuronal / vascular skeleton trees
// ============================================================================

/**
 * Parse an SWC ASCII skeleton. Rows are `n T x y z radius parent` (whitespace-separated); `#` lines and
 * blanks are comments. `n` is a 1-based sample id and `parent` another sample id (or -1 for a root). We
 * remap sample ids to dense 0-based node indices in file order and emit flat node arrays.
 */
export function parseSwc(text: string, name?: string): SkeletonFeature {
  const lines = text.split(/\r?\n/);

  // First pass: collect valid samples in file order, remembering their original sample id.
  interface Sample {
    sampleId: number;
    type: number;
    x: number;
    y: number;
    z: number;
    radius: number;
    parentSampleId: number;
  }
  const samples: Sample[] = [];
  const idToIndex = new Map<number, number>();

  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 7) continue; // malformed — skip gracefully

    const sampleId = Number(cols[0]);
    const type = Number(cols[1]);
    const x = Number(cols[2]);
    const y = Number(cols[3]);
    const z = Number(cols[4]);
    const radius = Number(cols[5]);
    const parentSampleId = Number(cols[6]);

    // Reject rows with non-finite coordinates rather than poison the geometry.
    if (
      !Number.isFinite(sampleId) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      continue;
    }

    idToIndex.set(sampleId, samples.length);
    samples.push({
      sampleId,
      type: Number.isFinite(type) ? type : 0,
      x,
      y,
      z,
      radius: Number.isFinite(radius) ? radius : 0,
      parentSampleId: Number.isFinite(parentSampleId) ? parentSampleId : -1,
    });
  }

  if (samples.length === 0) {
    throw new Error("SWC: no valid samples found");
  }

  const n = samples.length;
  const positions: number[] = new Array(n * 3);
  const radii: number[] = new Array(n);
  const parents: number[] = new Array(n);
  const nodeTypes: number[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    positions[i * 3] = s.x;
    positions[i * 3 + 1] = s.y;
    positions[i * 3 + 2] = s.z;
    radii[i] = s.radius;
    nodeTypes[i] = s.type;
    // Remap parent sample id → dense node index; -1 (or unresolved) stays a root.
    if (s.parentSampleId < 0) {
      parents[i] = -1;
    } else {
      const pIdx = idToIndex.get(s.parentSampleId);
      parents[i] = pIdx === undefined ? -1 : pIdx;
    }
  }

  return {
    id: newId("feat"),
    name: name ?? "Skeleton",
    type: "skeleton",
    positions,
    radii,
    parents,
    nodeTypes,
    source: { format: "swc", fileName: name },
  };
}

// ============================================================================
// PLY header parsing (shared by the two PLY parsers)
// ============================================================================

type PlyFormat = "ascii" | "binary_little_endian" | "binary_big_endian";

/** A scalar PLY property with a resolved byte size + reader kind. */
interface PlyProperty {
  name: string;
  /** Canonical scalar kind for reading. */
  kind: "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";
  /** Byte width of this property. */
  size: number;
  /** For binary layouts: byte offset within a vertex record. */
  offset: number;
  /** True for list properties (unsupported here — flagged so we can bail). */
  isList: boolean;
}

interface PlyHeader {
  format: PlyFormat;
  vertexCount: number;
  properties: PlyProperty[];
  /** Byte length of one vertex record (binary formats). */
  stride: number;
  /** Byte offset in the buffer where the binary/ascii body begins. */
  bodyOffset: number;
  /** For ascii: the body decoded as text. */
  asciiBody?: string;
}

/** Map a PLY property type token to a canonical kind + byte size. */
function plyScalarKind(token: string): { kind: PlyProperty["kind"]; size: number } {
  switch (token) {
    case "char":
    case "int8":
      return { kind: "int8", size: 1 };
    case "uchar":
    case "uint8":
      return { kind: "uint8", size: 1 };
    case "short":
    case "int16":
      return { kind: "int16", size: 2 };
    case "ushort":
    case "uint16":
      return { kind: "uint16", size: 2 };
    case "int":
    case "int32":
      return { kind: "int32", size: 4 };
    case "uint":
    case "uint32":
      return { kind: "uint32", size: 4 };
    case "float":
    case "float32":
      return { kind: "float32", size: 4 };
    case "double":
    case "float64":
      return { kind: "float64", size: 8 };
    default:
      throw new Error(`PLY: unsupported property type "${token}"`);
  }
}

/**
 * Parse a PLY header. Reads bytes up to and including the line `end_header\n`, decoding the ASCII header
 * and building the per-vertex property layout for the FIRST `element vertex N`. List properties (e.g.
 * face indices) are recorded but the vertex element is expected to be all scalars.
 */
function parsePlyHeader(buffer: ArrayBuffer): PlyHeader {
  const bytes = new Uint8Array(buffer);

  // Locate "end_header\n". Header is guaranteed ASCII, so a byte scan is safe.
  const needle = "end_header";
  let headerEnd = -1;
  for (let i = 0; i + needle.length <= bytes.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) {
      // Advance past the token and the trailing newline.
      let k = i + needle.length;
      while (k < bytes.length && bytes[k] !== 0x0a) k++;
      headerEnd = k + 1; // byte after the '\n'
      break;
    }
  }
  if (headerEnd < 0) {
    throw new Error("PLY: no end_header found (not a PLY file?)");
  }

  const headerText = new TextDecoder("ascii").decode(bytes.subarray(0, headerEnd));
  const headerLines = headerText.split(/\r?\n/);

  if (!(headerLines[0] ?? "").trim().startsWith("ply")) {
    throw new Error("PLY: missing 'ply' magic");
  }

  let format: PlyFormat | undefined;
  let vertexCount = -1;
  const properties: PlyProperty[] = [];
  // Track which element we're currently reading properties for.
  let currentElement: string | undefined;

  for (const rawLine of headerLines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const toks = line.split(/\s+/);
    const head = toks[0];

    switch (head) {
      case "format": {
        const fmt = toks[1];
        if (fmt === "ascii") format = "ascii";
        else if (fmt === "binary_little_endian") format = "binary_little_endian";
        else if (fmt === "binary_big_endian") format = "binary_big_endian";
        else throw new Error(`PLY: unknown format "${fmt ?? ""}"`);
        break;
      }
      case "element": {
        currentElement = toks[1];
        if (currentElement === "vertex") {
          vertexCount = Number(toks[2]);
          if (!Number.isFinite(vertexCount) || vertexCount < 0) {
            throw new Error("PLY: bad vertex count");
          }
        }
        break;
      }
      case "property": {
        // Only collect vertex-element properties.
        if (currentElement !== "vertex") break;
        if (toks[1] === "list") {
          // e.g. "property list uchar int vertex_indices" — unsupported on vertices.
          properties.push({
            name: toks[4] ?? "list",
            kind: "uint8",
            size: 0,
            offset: 0,
            isList: true,
          });
        } else {
          const typeTok = toks[1] ?? "";
          const propName = toks[2] ?? "";
          const { kind, size } = plyScalarKind(typeTok);
          properties.push({ name: propName, kind, size, offset: 0, isList: false });
        }
        break;
      }
      default:
        break; // comment, obj_info, end_header, …
    }
  }

  if (format === undefined) throw new Error("PLY: no format line");
  if (vertexCount < 0) throw new Error("PLY: no vertex element");

  // Compute byte offsets + stride for binary layouts.
  let stride = 0;
  for (const p of properties) {
    if (p.isList) {
      throw new Error(`PLY: list property "${p.name}" on the vertex element is unsupported`);
    }
    p.offset = stride;
    stride += p.size;
  }

  const header: PlyHeader = {
    format,
    vertexCount,
    properties,
    stride,
    bodyOffset: headerEnd,
  };
  if (format === "ascii") {
    header.asciiBody = new TextDecoder("ascii").decode(bytes.subarray(headerEnd));
  }
  return header;
}

/** Read one scalar property value from a DataView at a record base + property offset. */
function readPlyScalar(
  view: DataView,
  base: number,
  prop: PlyProperty,
  littleEndian: boolean,
): number {
  const at = base + prop.offset;
  switch (prop.kind) {
    case "int8":
      return view.getInt8(at);
    case "uint8":
      return view.getUint8(at);
    case "int16":
      return view.getInt16(at, littleEndian);
    case "uint16":
      return view.getUint16(at, littleEndian);
    case "int32":
      return view.getInt32(at, littleEndian);
    case "uint32":
      return view.getUint32(at, littleEndian);
    case "float32":
      return view.getFloat32(at, littleEndian);
    case "float64":
      return view.getFloat64(at, littleEndian);
    default:
      return 0;
  }
}

/** Index the vertex properties by name for quick lookup. */
function indexProps(props: PlyProperty[]): Map<string, PlyProperty> {
  const m = new Map<string, PlyProperty>();
  for (const p of props) m.set(p.name, p);
  return m;
}

/**
 * Decode all vertex records into a per-property columnar table. Handles both ascii and binary bodies.
 * Returns a function `get(vertexIndex, propName)` — undefined-safe (missing props return undefined).
 */
function decodePlyVertices(
  buffer: ArrayBuffer,
  header: PlyHeader,
): (vertexIndex: number, propName: string) => number | undefined {
  const propMap = indexProps(header.properties);

  if (header.format === "ascii") {
    // Split the body into whitespace tokens and slice per-vertex rows by property count.
    const body = header.asciiBody ?? "";
    const nProps = header.properties.length;
    // Tokenize lazily per vertex: split lines, keep only non-empty ones.
    const rows: number[][] = [];
    const lines = body.split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (line.length === 0) continue;
      if (rows.length >= header.vertexCount) break;
      const toks = line.split(/\s+/);
      if (toks.length < nProps) continue; // malformed row
      const vals: number[] = new Array(nProps);
      for (let j = 0; j < nProps; j++) vals[j] = Number(toks[j]);
      rows.push(vals);
    }
    // Map prop name → column index.
    const colOf = new Map<string, number>();
    header.properties.forEach((p, i) => colOf.set(p.name, i));
    return (vertexIndex: number, propName: string): number | undefined => {
      const row = rows[vertexIndex];
      if (row === undefined) return undefined;
      const col = colOf.get(propName);
      if (col === undefined) return undefined;
      const v = row[col];
      return v === undefined || !Number.isFinite(v) ? undefined : v;
    };
  }

  // Binary body.
  const littleEndian = header.format === "binary_little_endian";
  const view = new DataView(buffer, header.bodyOffset);
  const stride = header.stride;
  const available = buffer.byteLength - header.bodyOffset;
  if (stride > 0 && header.vertexCount * stride > available) {
    throw new Error(
      `PLY: binary body too short (need ${header.vertexCount * stride} bytes, have ${available})`,
    );
  }
  return (vertexIndex: number, propName: string): number | undefined => {
    const prop = propMap.get(propName);
    if (prop === undefined) return undefined;
    const base = vertexIndex * stride;
    return readPlyScalar(view, base, prop, littleEndian);
  };
}

// ============================================================================
// 2. Gaussian-splat PLY
// ============================================================================

/**
 * Map the number of `f_rest` coefficients PER CHANNEL to a spherical-harmonic degree. A 3DGS PLY stores
 * `restCount = (deg+1)² − 1` extra bands per color channel: deg1→3, deg2→8, deg3→15 (deg0→0). Anything
 * else (a truncated/exotic band count) collapses to the nearest lower supported degree.
 */
function shDegreeFromRestCount(restCount: number): 0 | 1 | 2 | 3 {
  if (restCount >= 15) return 3;
  if (restCount >= 8) return 2;
  if (restCount >= 3) return 1;
  return 0;
}

/**
 * Parse a 3D gaussian-splat PLY (INRIA convention). Requires x/y/z, scale_0..2 (log scale), rot_0..3
 * (quaternion w,x,y,z), f_dc_0..2 (SH DC term), and opacity. Emits flat arrays: positions 3N, scales 3N
 * (exp'd), rotations 4N as [x,y,z,w] (normalized), colors 4N as [r,g,b,a] in 0..1. Capped at 400k with a
 * uniform stride subsample.
 *
 * FULL 3DGS FIDELITY: if the PLY carries the view-dependent `f_rest_*` bands (INRIA channel-major
 * layout — all restCount coeffs for R, then G, then B), we detect `restCount` / `shDegree` and preserve
 * every higher-band coefficient in `sh`, reordered to the interleaved per-coeff-RGB layout the type
 * documents. The DC term still bakes into `colors` as the tier-1 view-independent color. Degree-0 assets
 * (no `f_rest_*`) keep the historical behavior: shDegree 0, `sh` undefined.
 */
export function parsePlySplat(buffer: ArrayBuffer, name?: string): GaussianSplatFeature {
  const header = parsePlyHeader(buffer);
  const propMap = indexProps(header.properties);

  const required = [
    "x",
    "y",
    "z",
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2",
    "opacity",
  ];
  for (const r of required) {
    if (!propMap.has(r)) {
      throw new Error("not a gaussian-splat PLY");
    }
  }

  // Detect the view-dependent SH bands. `f_rest_0 … f_rest_(K-1)`, K = 3·restCount, channel-major.
  let restTotal = 0;
  while (propMap.has(`f_rest_${restTotal}`)) restTotal++;
  const restCount = Math.floor(restTotal / 3);
  const shDegree = shDegreeFromRestCount(restCount);
  const hasSh = shDegree >= 1;

  const get = decodePlyVertices(buffer, header);

  const total = header.vertexCount;
  const CAP = 400000;
  const stride = total > CAP ? Math.ceil(total / CAP) : 1;

  const positions: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const colors: number[] = [];
  const sh: number[] = [];

  for (let i = 0; i < total; i += stride) {
    const x = get(i, "x") ?? 0;
    const y = get(i, "y") ?? 0;
    const z = get(i, "z") ?? 0;
    positions.push(x, y, z);

    // Log-scale → world scale.
    scales.push(
      Math.exp(get(i, "scale_0") ?? 0),
      Math.exp(get(i, "scale_1") ?? 0),
      Math.exp(get(i, "scale_2") ?? 0),
    );

    // Quaternion stored w,x,y,z → normalize → output [x,y,z,w].
    let qw = get(i, "rot_0") ?? 1;
    let qx = get(i, "rot_1") ?? 0;
    let qy = get(i, "rot_2") ?? 0;
    let qz = get(i, "rot_3") ?? 0;
    const qn = Math.hypot(qw, qx, qy, qz) || 1;
    qw /= qn;
    qx /= qn;
    qy /= qn;
    qz /= qn;
    rotations.push(qx, qy, qz, qw);

    // SH DC term → RGB; opacity → sigmoid alpha.
    const r = clamp(0.5 + SH_C0 * (get(i, "f_dc_0") ?? 0), 0, 1);
    const g = clamp(0.5 + SH_C0 * (get(i, "f_dc_1") ?? 0), 0, 1);
    const b = clamp(0.5 + SH_C0 * (get(i, "f_dc_2") ?? 0), 0, 1);
    const a = clamp(sigmoid(get(i, "opacity") ?? 0), 0, 1);
    colors.push(r, g, b, a);

    // Higher SH bands: channel-major PLY storage → per-coeff-RGB interleave. `f_rest_c` = R band,
    // `f_rest_(restCount+c)` = G, `f_rest_(2·restCount+c)` = B.
    if (hasSh) {
      for (let c = 0; c < restCount; c++) {
        sh.push(
          get(i, `f_rest_${c}`) ?? 0,
          get(i, `f_rest_${restCount + c}`) ?? 0,
          get(i, `f_rest_${2 * restCount + c}`) ?? 0,
        );
      }
    }
  }

  const count = positions.length / 3;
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
    source: { format: "ply-splat", fileName: name, shDegree, splatCount: count },
  };
  if (hasSh) feature.sh = sh;
  return feature;
}

// ============================================================================
// 2b. antimatter15 `.splat` packed binary
// ============================================================================

/** Bytes per splat record in the antimatter15 `.splat` format. */
const ANTIMATTER_SPLAT_STRIDE = 32;

/**
 * Parse the antimatter15 `.splat` packed format. Each splat is a fixed 32-byte record:
 *   - float32 x, y, z              (12 bytes) — position, as-is
 *   - float32 scale_x, scale_y, scale_z (12 bytes) — LINEAR world scales (NOT log — used as-is)
 *   - uint8   r, g, b, a           (4 bytes)  — color / opacity, /255 → 0..1
 *   - uint8   rot[0..3]            (4 bytes)  — quaternion [w,x,y,z] packed as (q·128+128), so
 *                                              q = (byte−128)/128; normalized → output [x,y,z,w]
 *
 * shDegree 0 (this format carries no view-dependent bands). Throws when the buffer isn't a whole
 * number of 32-byte records so the caller can fall back to a PLY interpretation.
 */
export function parseSplatAntimatter(buffer: ArrayBuffer, name?: string): GaussianSplatFeature {
  const byteLength = buffer.byteLength;
  if (byteLength === 0 || byteLength % ANTIMATTER_SPLAT_STRIDE !== 0) {
    throw new Error(
      `not an antimatter .splat (byte length ${byteLength} is not a positive multiple of ${ANTIMATTER_SPLAT_STRIDE})`,
    );
  }

  const total = byteLength / ANTIMATTER_SPLAT_STRIDE;
  const view = new DataView(buffer);
  const CAP = 400000;
  const stride = total > CAP ? Math.ceil(total / CAP) : 1;

  const positions: number[] = [];
  const scales: number[] = [];
  const rotations: number[] = [];
  const colors: number[] = [];

  for (let i = 0; i < total; i += stride) {
    const base = i * ANTIMATTER_SPLAT_STRIDE;

    positions.push(
      view.getFloat32(base, true),
      view.getFloat32(base + 4, true),
      view.getFloat32(base + 8, true),
    );

    // Linear scales — stored directly, no exp.
    scales.push(
      view.getFloat32(base + 12, true),
      view.getFloat32(base + 16, true),
      view.getFloat32(base + 20, true),
    );

    // uint8 rgba → 0..1.
    colors.push(
      view.getUint8(base + 24) / 255,
      view.getUint8(base + 25) / 255,
      view.getUint8(base + 26) / 255,
      view.getUint8(base + 27) / 255,
    );

    // Quaternion packed [w,x,y,z] as (q·128+128) → q = (byte−128)/128; normalize; output [x,y,z,w].
    let qw = (view.getUint8(base + 28) - 128) / 128;
    let qx = (view.getUint8(base + 29) - 128) / 128;
    let qy = (view.getUint8(base + 30) - 128) / 128;
    let qz = (view.getUint8(base + 31) - 128) / 128;
    const qn = Math.hypot(qw, qx, qy, qz) || 1;
    qw /= qn;
    qx /= qn;
    qy /= qn;
    qz /= qn;
    rotations.push(qx, qy, qz, qw);
  }

  const count = positions.length / 3;
  return {
    id: newId("feat"),
    name: name ?? "Gaussian Splat",
    type: "gaussianSplat",
    count,
    positions,
    scales,
    rotations,
    colors,
    shDegree: 0,
    source: { format: "splat", fileName: name, shDegree: 0, splatCount: count },
  };
}

// ============================================================================
// 3. Generic PLY point cloud
// ============================================================================

/**
 * Parse a generic PLY (ascii or binary) as a point cloud. Positions come from x/y/z; colors from
 * red/green/blue (uchar 0..255 → /255) or r/g/b floats when present (else colors omitted). Capped at 1M
 * points with a uniform stride subsample.
 */
export function parsePlyPointCloud(buffer: ArrayBuffer, name?: string): PointCloudFeature {
  const header = parsePlyHeader(buffer);
  const propMap = indexProps(header.properties);

  if (!propMap.has("x") || !propMap.has("y") || !propMap.has("z")) {
    throw new Error("PLY: no x/y/z vertex coordinates");
  }

  // Resolve a color source: integer red/green/blue (0..255) or float r/g/b (0..1).
  let colorMode: "rgb255" | "rgbFloat" | "none" = "none";
  let cr = "";
  let cg = "";
  let cb = "";
  if (propMap.has("red") && propMap.has("green") && propMap.has("blue")) {
    const rp = propMap.get("red")!;
    // uchar-style props → /255; float props → assume already 0..1.
    colorMode = rp.kind === "float32" || rp.kind === "float64" ? "rgbFloat" : "rgb255";
    cr = "red";
    cg = "green";
    cb = "blue";
  } else if (propMap.has("r") && propMap.has("g") && propMap.has("b")) {
    const rp = propMap.get("r")!;
    colorMode = rp.kind === "float32" || rp.kind === "float64" ? "rgbFloat" : "rgb255";
    cr = "r";
    cg = "g";
    cb = "b";
  }

  const get = decodePlyVertices(buffer, header);

  const total = header.vertexCount;
  const CAP = 1000000;
  const stride = total > CAP ? Math.ceil(total / CAP) : 1;

  const positions: number[] = [];
  const colors: number[] = colorMode === "none" ? [] : [];
  const hasColor = colorMode !== "none";

  for (let i = 0; i < total; i += stride) {
    positions.push(get(i, "x") ?? 0, get(i, "y") ?? 0, get(i, "z") ?? 0);
    if (hasColor) {
      const div = colorMode === "rgb255" ? 255 : 1;
      colors.push(
        clamp((get(i, cr) ?? 0) / div, 0, 1),
        clamp((get(i, cg) ?? 0) / div, 0, 1),
        clamp((get(i, cb) ?? 0) / div, 0, 1),
      );
    }
  }

  const feature: PointCloudFeature = {
    id: newId("feat"),
    name: name ?? "Point Cloud",
    type: "pointCloud",
    positions,
    pointSize: 2,
    source: { format: "ply", fileName: name },
  };
  if (hasColor) feature.colors = colors;
  return feature;
}

// ============================================================================
// Volume helpers — scalar-grid normalization + downsampling
// ============================================================================

/** Canonical scalar voxel kinds. */
type VoxelKind = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";

/** Byte width of a voxel kind. */
function voxelSize(kind: VoxelKind): number {
  switch (kind) {
    case "int8":
    case "uint8":
      return 1;
    case "int16":
    case "uint16":
      return 2;
    case "int32":
    case "uint32":
    case "float32":
      return 4;
    case "float64":
      return 8;
  }
}

/** Read one voxel scalar from a DataView. */
function readVoxel(view: DataView, at: number, kind: VoxelKind, littleEndian: boolean): number {
  switch (kind) {
    case "int8":
      return view.getInt8(at);
    case "uint8":
      return view.getUint8(at);
    case "int16":
      return view.getInt16(at, littleEndian);
    case "uint16":
      return view.getUint16(at, littleEndian);
    case "int32":
      return view.getInt32(at, littleEndian);
    case "uint32":
      return view.getUint32(at, littleEndian);
    case "float32":
      return view.getFloat32(at, littleEndian);
    case "float64":
      return view.getFloat64(at, littleEndian);
  }
}

const MAX_VOLUME_DIM = 96;

/**
 * Read a raw scalar grid (x fastest, then y, then z), downsample every axis by an integer stride so the
 * max output dimension ≤ MAX_VOLUME_DIM, then normalize the field to 0..1 (by global min/max). Returns
 * the downsampled dims, per-axis stride, and the flat normalized data.
 */
function readScalarGrid(
  view: DataView,
  bodyByteOffset: number,
  nx: number,
  ny: number,
  nz: number,
  kind: VoxelKind,
  littleEndian: boolean,
): { dims: [number, number, number]; stride: [number, number, number]; data: number[] } {
  const vsize = voxelSize(kind);
  const needed = bodyByteOffset + nx * ny * nz * vsize;
  if (needed > view.byteLength + view.byteOffset) {
    throw new Error(
      `Volume: voxel data too short (need ${nx * ny * nz} voxels of ${vsize}B, buffer ends early)`,
    );
  }

  const maxDim = Math.max(nx, ny, nz);
  const s = maxDim > MAX_VOLUME_DIM ? Math.ceil(maxDim / MAX_VOLUME_DIM) : 1;
  const sx = s;
  const sy = s;
  const sz = s;

  const outNx = Math.floor((nx + sx - 1) / sx);
  const outNy = Math.floor((ny + sy - 1) / sy);
  const outNz = Math.floor((nz + sz - 1) / sz);

  const data: number[] = new Array(outNx * outNy * outNz);
  let min = Infinity;
  let max = -Infinity;
  let w = 0;

  for (let z = 0; z < nz; z += sz) {
    const zBase = z * nx * ny;
    for (let y = 0; y < ny; y += sy) {
      const yBase = zBase + y * nx;
      for (let x = 0; x < nx; x += sx) {
        const linear = yBase + x;
        const at = bodyByteOffset + linear * vsize;
        let v = readVoxel(view, at, kind, littleEndian);
        if (!Number.isFinite(v)) v = 0;
        data[w++] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }

  // Normalize to 0..1.
  const range = max - min;
  if (range > 0) {
    const inv = 1 / range;
    for (let i = 0; i < data.length; i++) data[i] = (data[i]! - min) * inv;
  } else {
    for (let i = 0; i < data.length; i++) data[i] = 0;
  }

  return { dims: [outNx, outNy, outNz], stride: [sx, sy, sz], data };
}

// ============================================================================
// 4. NRRD scalar volume
// ============================================================================

/** Map an NRRD `type:` token to a canonical voxel kind. */
function nrrdVoxelKind(token: string): VoxelKind {
  const t = token.trim().toLowerCase();
  switch (t) {
    case "signed char":
    case "int8":
    case "int8_t":
      return "int8";
    case "uchar":
    case "unsigned char":
    case "uint8":
    case "uint8_t":
      return "uint8";
    case "short":
    case "short int":
    case "signed short":
    case "signed short int":
    case "int16":
    case "int16_t":
      return "int16";
    case "ushort":
    case "unsigned short":
    case "unsigned short int":
    case "uint16":
    case "uint16_t":
      return "uint16";
    case "int":
    case "signed int":
    case "int32":
    case "int32_t":
      return "int32";
    case "uint":
    case "unsigned int":
    case "uint32":
    case "uint32_t":
      return "uint32";
    case "float":
      return "float32";
    case "double":
      return "float64";
    default:
      throw new Error(`NRRD: unsupported type "${token}"`);
  }
}

/**
 * Parse an NRRD scalar volume. The ASCII header is a run of `key: value` (and `key:=value` field) lines
 * terminated by a blank line, then raw binary. Only `encoding: raw` is handled — gzip-encoded NRRDs are
 * pre-inflated by the caller and re-presented as raw, so anything else throws. Downsampled to ≤96 per
 * axis and normalized 0..1.
 */
export function parseNrrd(buffer: ArrayBuffer, name?: string): VolumeFeature {
  const bytes = new Uint8Array(buffer);

  // Find the blank-line terminator (\n\n or \r\n\r\n) that ends the ASCII header.
  let headerEnd = -1;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0x0a && bytes[i + 1] === 0x0a) {
      headerEnd = i + 2;
      break;
    }
    if (
      bytes[i] === 0x0d &&
      bytes[i + 1] === 0x0a &&
      bytes[i + 2] === 0x0d &&
      bytes[i + 3] === 0x0a
    ) {
      headerEnd = i + 4;
      break;
    }
  }
  if (headerEnd < 0) throw new Error("NRRD: no header terminator (blank line) found");

  const headerText = new TextDecoder("ascii").decode(bytes.subarray(0, headerEnd));
  const headerLines = headerText.split(/\r?\n/);

  if (!(headerLines[0] ?? "").startsWith("NRRD")) {
    throw new Error("NRRD: missing magic");
  }

  const fields = new Map<string, string>();
  for (const line of headerLines.slice(1)) {
    if (line.length === 0 || line.startsWith("#")) continue;
    // Field spec: "key: value"; keyed field: "key:=value".
    const fieldMatch = line.match(/^([^:]+):=(.*)$/);
    if (fieldMatch) {
      fields.set(fieldMatch[1]!.trim().toLowerCase(), fieldMatch[2]!.trim());
      continue;
    }
    const kvMatch = line.match(/^([^:]+):\s*(.*)$/);
    if (kvMatch) {
      fields.set(kvMatch[1]!.trim().toLowerCase(), kvMatch[2]!.trim());
    }
  }

  const encoding = (fields.get("encoding") ?? "raw").toLowerCase();
  // gzip is pre-decompressed by the caller and handed to us as raw bytes; treat it as raw.
  if (encoding !== "raw" && encoding !== "gzip" && encoding !== "gz") {
    throw new Error(`NRRD: unsupported encoding "${encoding}" (only raw/pre-inflated gzip)`);
  }

  const sizesStr = fields.get("sizes");
  if (sizesStr === undefined) throw new Error("NRRD: missing 'sizes'");
  const sizes = sizesStr.split(/\s+/).map(Number).filter(Number.isFinite);
  if (sizes.length < 3) throw new Error("NRRD: need at least 3 dimensions");
  const nx = sizes[0]!;
  const ny = sizes[1]!;
  const nz = sizes[2]!;
  if (nx <= 0 || ny <= 0 || nz <= 0) throw new Error("NRRD: non-positive dimension");

  const typeStr = fields.get("type");
  if (typeStr === undefined) throw new Error("NRRD: missing 'type'");
  const kind = nrrdVoxelKind(typeStr);

  const endianStr = (fields.get("endian") ?? "little").toLowerCase();
  const littleEndian = endianStr !== "big";

  // Spacing: prefer "spacings", else diagonal of "space directions", else default 1.
  let spacing: [number, number, number] = [1, 1, 1];
  const spacingsStr = fields.get("spacings");
  if (spacingsStr !== undefined) {
    const sp = spacingsStr.split(/\s+/).map(Number);
    spacing = [
      Number.isFinite(sp[0]) ? sp[0]! : 1,
      Number.isFinite(sp[1]) ? sp[1]! : 1,
      Number.isFinite(sp[2]) ? sp[2]! : 1,
    ];
  } else {
    const sdStr = fields.get("space directions");
    if (sdStr !== undefined) {
      // e.g. "(1,0,0) (0,1,0) (0,0,2)" — take the norm of each parenthesized vector.
      const vecs = sdStr.match(/\(([^)]*)\)/g);
      if (vecs && vecs.length >= 3) {
        const norm = (v: string): number => {
          const nums = v.replace(/[()]/g, "").split(",").map(Number);
          return Math.hypot(nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0);
        };
        const s0 = norm(vecs[0]!);
        const s1 = norm(vecs[1]!);
        const s2 = norm(vecs[2]!);
        spacing = [s0 || 1, s1 || 1, s2 || 1];
      }
    }
  }

  // Origin from "space origin" e.g. "(0,0,0)".
  let origin: Vec3 = [0, 0, 0];
  const originStr = fields.get("space origin");
  if (originStr !== undefined) {
    const nums = originStr.replace(/[()]/g, "").split(",").map(Number);
    origin = [
      Number.isFinite(nums[0]) ? nums[0]! : 0,
      Number.isFinite(nums[1]) ? nums[1]! : 0,
      Number.isFinite(nums[2]) ? nums[2]! : 0,
    ];
  }

  const view = new DataView(buffer);
  const grid = readScalarGrid(view, headerEnd, nx, ny, nz, kind, littleEndian);

  // Multiply spacing by the downsample stride so the volume keeps its physical extent.
  const outSpacing: [number, number, number] = [
    spacing[0] * grid.stride[0],
    spacing[1] * grid.stride[1],
    spacing[2] * grid.stride[2],
  ];

  return {
    id: newId("feat"),
    name: name ?? "Volume",
    type: "volume",
    dims: grid.dims,
    spacing: outSpacing,
    origin,
    data: grid.data,
    render: "slices",
    iso: 0.5,
    colormap: "gray",
    source: { format: "nrrd", fileName: name, kind: "scalar" },
  };
}

// ============================================================================
// 5. NIfTI-1 scalar volume
// ============================================================================

/** Map a NIfTI datatype code to a canonical voxel kind. */
function niftiVoxelKind(datatype: number): VoxelKind {
  switch (datatype) {
    case 2:
      return "uint8";
    case 4:
      return "int16";
    case 8:
      return "int32";
    case 16:
      return "float32";
    case 64:
      return "float64";
    case 256:
      return "int8";
    case 512:
      return "uint16";
    case 768:
      return "uint32";
    default:
      throw new Error(`NIfTI: unsupported datatype code ${datatype}`);
  }
}

/**
 * Parse a NIfTI-1 (.nii, already de-gzipped) scalar volume. The 348-byte header holds `sizeof_hdr`
 * (offset 0 — 348 detects endianness), `dim[8]` (offset 40), `datatype` (offset 70), `pixdim[8]`
 * (offset 76), and `vox_offset` (offset 108, where voxel data begins). Voxels are x-fastest; the field
 * is downsampled to ≤96 per axis and normalized 0..1.
 */
export function parseNifti(buffer: ArrayBuffer, name?: string): VolumeFeature {
  if (buffer.byteLength < 348) throw new Error("NIfTI: buffer shorter than the 348-byte header");
  const view = new DataView(buffer);

  // sizeof_hdr should read 348 in the file's native endianness.
  const hdrLE = view.getInt32(0, true);
  let littleEndian: boolean;
  if (hdrLE === 348) {
    littleEndian = true;
  } else {
    const hdrBE = view.getInt32(0, false);
    if (hdrBE === 348) {
      littleEndian = false;
    } else {
      throw new Error("NIfTI: sizeof_hdr is not 348 in either endianness (not a NIfTI-1 file?)");
    }
  }

  const ndims = view.getInt16(40, littleEndian);
  const nx = view.getInt16(42, littleEndian);
  const ny = view.getInt16(44, littleEndian);
  const nz = view.getInt16(46, littleEndian);
  if (ndims < 3 || nx <= 0 || ny <= 0 || nz <= 0) {
    throw new Error(`NIfTI: bad dims (ndims=${ndims}, ${nx}x${ny}x${nz})`);
  }

  const datatype = view.getInt16(70, littleEndian);
  const kind = niftiVoxelKind(datatype);

  // pixdim[1..3] are the spatial spacings; pixdim is float32[8] at offset 76.
  const px = view.getFloat32(80, littleEndian); // pixdim[1]
  const py = view.getFloat32(84, littleEndian); // pixdim[2]
  const pz = view.getFloat32(88, littleEndian); // pixdim[3]
  const spacing: [number, number, number] = [
    Number.isFinite(px) && px > 0 ? px : 1,
    Number.isFinite(py) && py > 0 ? py : 1,
    Number.isFinite(pz) && pz > 0 ? pz : 1,
  ];

  const voxOffsetF = view.getFloat32(108, littleEndian);
  const voxOffset = Number.isFinite(voxOffsetF) && voxOffsetF >= 348 ? Math.floor(voxOffsetF) : 352;

  const grid = readScalarGrid(view, voxOffset, nx, ny, nz, kind, littleEndian);

  const outSpacing: [number, number, number] = [
    spacing[0] * grid.stride[0],
    spacing[1] * grid.stride[1],
    spacing[2] * grid.stride[2],
  ];

  return {
    id: newId("feat"),
    name: name ?? "Volume",
    type: "volume",
    dims: grid.dims,
    spacing: outSpacing,
    origin: [0, 0, 0],
    data: grid.data,
    render: "slices",
    iso: 0.5,
    colormap: "gray",
    source: { format: "nifti", fileName: name, kind: "scalar" },
  };
}

// ============================================================================
// 6. Dispatcher
// ============================================================================

/**
 * Import a scientific/3D file by its extension. `buffer` is the (already-decompressed) file bytes; `text`
 * is an optional pre-decoded string for the text formats. Returns null for an unrecognized extension.
 */
export function importScientificFile(
  name: string,
  buffer: ArrayBuffer,
  text?: string,
): Feature | null {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";

  switch (ext) {
    case "swc":
      return parseSwc(text ?? new TextDecoder().decode(buffer), name);
    case "ply": {
      // Prefer a gaussian-splat interpretation; fall back to a plain point cloud.
      try {
        return parsePlySplat(buffer, name);
      } catch {
        return parsePlyPointCloud(buffer, name);
      }
    }
    case "splat": {
      // antimatter15 packed `.splat` (32-byte records) first; fall back to a PLY-splat body when the
      // byte length isn't a clean multiple of 32 (some tools emit gaussian PLYs with a `.splat` name).
      try {
        return parseSplatAntimatter(buffer, name);
      } catch {
        return parsePlySplat(buffer, name);
      }
    }
    case "nrrd":
    case "nhdr":
      return parseNrrd(buffer, name);
    case "nii":
      return parseNifti(buffer, name);
    default:
      return null;
  }
}
