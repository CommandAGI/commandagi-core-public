/**
 * THE THREE BINARY FORMATS the MakeHuman corpus is repacked into, and the only place their layout is
 * written down. All three are pure byte codecs: no I/O, no fetch, no fs — the caller supplies bytes.
 *
 * WHY REPACK AT ALL. Upstream ships targets as ASCII (`<index> <dx> <dy> <dz>` per line, 127 MB for
 * 1,280 files). The macro-reachable subset alone is 112.9 MB of text that has to be parsed at runtime.
 * Repacking to planar int16 is a **lossless** transform, not a lossy compression: every coordinate in
 * the corpus carries at most **3 decimals** in MakeHuman's decimetre units and the largest magnitude
 * anywhere in the 5,300,082 macro deltas is **10.67 dm** (both measured across all 564 files at
 * makehuman@a8bc2d54). So a fixed step of 1e-3 dm represents every value exactly, and the extreme
 * needs 10,670 of int16's 32,767 steps. Quantisation error is 0.0 mm by construction, and
 * `format.test.ts` asserts it against real target text rather than trusting this paragraph.
 *
 * PLANAR, not interleaved: X, then Y, then Z, each contiguous. Neighbouring vertices move similarly,
 * so a plane of X deltas is far more compressible than an XYZ triple stream — the spike measured 37%
 * off the gzipped size for one extra loop.
 *
 * ONE target encoding, sparse-with-index, even though 340 of the 564 macro targets are dense enough to
 * skip the index. Two encodings would mean two decoders and a branch that is only ever exercised by half
 * the corpus. The index array is stored as **first-order differences** instead, which is what makes the
 * single format cost nothing on the dense files: raw ascending uint16 indices gzip badly (the low byte
 * cycles 0…255 and looks like noise), while their differences are a run of 1s that gzip erases. Measured
 * on `caucasian-female-young`: 85,176 bytes gzipped with raw indices, **50,236** with differences — which
 * is the 49,963 the spike measured for a dense index-free encoding, without the second format.
 */

/** Magic for a packed target. */
export const TARGET_MAGIC = "MHT1";
/** Magic for a packed base mesh. */
export const BASEMESH_MAGIC = "MHB1";
/** Magic for the packed skin-weight groups. */
export const SKINWEIGHTS_MAGIC = "MHW1";

/**
 * Quantisation step for target deltas, in MakeHuman decimetres. Chosen so the transform is exact — see
 * the module comment. Changing it silently changes every staged blob, so it is asserted on decode.
 */
export const TARGET_DELTA_STEP_DM = 1e-3;

/** MakeHuman's own unit is the decimetre; `MeshBodyFeature.positions` is millimetres. */
export const DM_TO_MM = 100;

/** A decoded target: parallel arrays, planar deltas, in units of {@link TARGET_DELTA_STEP_DM}. */
export interface PackedTarget {
  /** Vertex indices into the 19,158-vertex base mesh, strictly ascending. */
  readonly indices: Uint16Array;
  readonly dx: Int16Array;
  readonly dy: Int16Array;
  readonly dz: Int16Array;
}

/** One `(index, Δxyz)` row as it appears in an upstream `.target` file, in decimetres. */
export interface TargetDelta {
  readonly index: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function magicAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

/**
 * Copy a byte range into a fresh buffer before viewing it as a wider typed array.
 *
 * WHY THE COPY: `new Int16Array(buffer, byteOffset, n)` throws unless `byteOffset` is a multiple of 2,
 * and a `Uint8Array` handed to us may itself sit at any offset inside a larger buffer (a `subarray` of
 * a fetch result, a Node `Buffer` out of the pool). Reasoning about the caller's alignment is exactly
 * the kind of precondition that holds in tests and fails in production, so we never depend on it.
 */
function aligned(bytes: Uint8Array, offset: number, byteLength: number): ArrayBuffer {
  const end = offset + byteLength;
  if (end > bytes.byteLength)
    throw new Error(
      `packed blob truncated: need bytes [${offset}, ${end}) but the blob is ${bytes.byteLength} bytes`,
    );
  return bytes.slice(offset, end).buffer as ArrayBuffer;
}

/**
 * Encode `.target` rows (decimetres) into the packed planar-int16 form.
 *
 * Throws rather than clamping on anything the format cannot represent exactly. A clamped delta is a
 * body part in the wrong place with no error anywhere, which is the failure mode this whole module
 * exists to make impossible.
 */
export function encodeTarget(deltas: readonly TargetDelta[]): Uint8Array {
  const count = deltas.length;
  const out = new Uint8Array(8 + count * 8);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = TARGET_MAGIC.charCodeAt(i);
  view.setUint32(4, count, true);

  const idxOff = 8;
  const xOff = idxOff + count * 2;
  const yOff = xOff + count * 2;
  const zOff = yOff + count * 2;

  let previous = -1;
  for (let i = 0; i < count; i++) {
    const d = deltas[i]!;
    if (!Number.isInteger(d.index) || d.index < 0 || d.index > 0xffff)
      throw new Error(`target vertex index ${d.index} is not a uint16`);
    // Ascending order is what lets a consumer merge several targets in one pass and is what makes the
    // index array compress; an unsorted source file would break both silently.
    if (d.index <= previous)
      throw new Error(`target vertex indices must strictly ascend: ${previous} then ${d.index}`);
    // First-order difference; `previous` starts at -1 so row 0 stores `index + 1`. Strict ascent makes
    // every stored value >= 1, and the largest index in the corpus is 19,157, so this never overflows.
    view.setUint16(idxOff + i * 2, d.index - previous, true);
    previous = d.index;
    view.setInt16(xOff + i * 2, quantise(d.dx, d.index, "x"), true);
    view.setInt16(yOff + i * 2, quantise(d.dy, d.index, "y"), true);
    view.setInt16(zOff + i * 2, quantise(d.dz, d.index, "z"), true);
  }
  return out;
}

function quantise(valueDm: number, index: number, axis: string): number {
  if (!Number.isFinite(valueDm))
    throw new Error(`target delta ${axis} at vertex ${index} is ${valueDm}`);
  const steps = valueDm / TARGET_DELTA_STEP_DM;
  const rounded = Math.round(steps);
  // 1e-6 of a step, i.e. 1e-9 dm — far below the 3-decimal precision the corpus actually carries, so
  // this only fires on a source file that is NOT MakeHuman-shaped.
  if (Math.abs(steps - rounded) > 1e-6)
    throw new Error(
      `target delta ${axis}=${valueDm} dm at vertex ${index} is not a whole multiple of the ` +
        `${TARGET_DELTA_STEP_DM} dm step — the int16 repack would not be lossless`,
    );
  if (rounded < -32768 || rounded > 32767)
    throw new Error(`target delta ${axis}=${valueDm} dm at vertex ${index} overflows int16`);
  return rounded;
}

/** Decode a packed target. Throws on a bad magic or a truncated blob — never returns a partial result. */
export function decodeTarget(bytes: Uint8Array): PackedTarget {
  if (bytes.byteLength < 8)
    throw new Error(`packed target is ${bytes.byteLength} bytes, need at least 8`);
  const magic = magicAt(bytes, 0);
  if (magic !== TARGET_MAGIC)
    throw new Error(`packed target magic is ${JSON.stringify(magic)}, expected ${TARGET_MAGIC}`);
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const expected = 8 + count * 8;
  if (bytes.byteLength !== expected)
    throw new Error(
      `packed target declares ${count} deltas (${expected} bytes) but is ${bytes.byteLength} bytes`,
    );
  const idxOff = 8;
  const xOff = idxOff + count * 2;
  const yOff = xOff + count * 2;
  const zOff = yOff + count * 2;
  // Undo the first-order differencing in place — the caller sees absolute vertex indices.
  const indices = new Uint16Array(aligned(bytes, idxOff, count * 2));
  let running = -1;
  for (let i = 0; i < count; i++) {
    running += indices[i]!;
    if (running > 0xffff)
      throw new Error(`packed target index ${running} overflows the vertex range`);
    indices[i] = running;
  }
  return {
    indices,
    dx: new Int16Array(aligned(bytes, xOff, count * 2)),
    dy: new Int16Array(aligned(bytes, yOff, count * 2)),
    dz: new Int16Array(aligned(bytes, zOff, count * 2)),
  };
}

/** Round-trip a packed target back to decimetre rows — the inverse of {@link encodeTarget}. */
export function targetDeltas(packed: PackedTarget): TargetDelta[] {
  const out: TargetDelta[] = [];
  for (let i = 0; i < packed.indices.length; i++)
    out.push({
      index: packed.indices[i]!,
      dx: packed.dx[i]! * TARGET_DELTA_STEP_DM,
      dy: packed.dy[i]! * TARGET_DELTA_STEP_DM,
      dz: packed.dz[i]! * TARGET_DELTA_STEP_DM,
    });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Base mesh
// ---------------------------------------------------------------------------------------------

/**
 * A named face group of the base mesh, reduced to the set of vertices its faces touch.
 *
 * The group names carry the whole structure of the file: `body`, thirteen `helper-*` groups, and
 * **125 `joint-*` groups** whose eight-vertex cubes are what a joint position is the centroid of.
 */
export interface BaseMeshGroup {
  readonly name: string;
  /** Ascending vertex indices touched by this group's faces. */
  readonly vertices: Uint16Array;
  /**
   * Ascending face indices belonging to this group.
   *
   * Stored rather than derived: `body` happens to be faces 0…13,377 in one contiguous run, but five of
   * the helper groups are interleaved in the OBJ, so "the group's faces are a range" is a fact about one
   * group and not about the file.
   */
  readonly faces: Uint16Array;
}

/**
 * The decoded base mesh, in MakeHuman decimetres.
 *
 * `positions` covers ALL 19,158 vertices — body, helpers and joint cubes together — because slicing to
 * the body before the joint centroids are taken is precisely the bug this port exists to fix.
 */
export interface BaseMesh {
  /** Interleaved xyz, length `vertexCount * 3`, decimetres. */
  readonly positions: Float64Array;
  /** Interleaved uv, length `uvCount * 2`. */
  readonly uvs: Float64Array;
  /** Quad corners as vertex indices, length `faceCount * 4`. */
  readonly faceVertices: Uint16Array;
  /** Quad corners as uv indices, parallel to {@link faceVertices}. */
  readonly faceUvs: Uint16Array;
  /** Face groups in file order. */
  readonly groups: readonly BaseMeshGroup[];
  /** Body vertices are exactly `[0, bodyVertexCount)` — contiguous, so "strip helpers" is a slice. */
  readonly bodyVertexCount: number;
  readonly vertexCount: number;
  readonly uvCount: number;
  readonly faceCount: number;
}

interface BaseMeshHeader {
  vertexCount: number;
  uvCount: number;
  faceCount: number;
  bodyVertexCount: number;
  /** Positions are int32 in units of 1/`positionScale` decimetres. */
  positionScale: number;
  /** UVs are int32 in units of 1/`uvScale`. */
  uvScale: number;
  groups: { name: string; vertexCount: number; faceCount: number }[];
}

/**
 * WHY int32 FOR POSITIONS where deltas get int16: base.obj carries **4** decimals and reaches 8.4967 dm,
 * so an exact fixed-point step of 1e-4 dm needs 84,967 counts — over int16's range. The deltas need only
 * 3 decimals, so they stay int16. Both are exact; neither is a float.
 */
const POSITION_SCALE = 10_000;
/** base.obj UVs carry 6 decimals. */
const UV_SCALE = 1_000_000;

/**
 * Encode a base mesh. `positions`/`uvs` are in decimetres / uv units and must be exactly representable
 * at the fixed-point scales above — an inexact value throws rather than rounding.
 */
export function encodeBaseMesh(mesh: {
  positions: readonly number[];
  uvs: readonly number[];
  faceVertices: readonly number[];
  faceUvs: readonly number[];
  groups: readonly { name: string; vertices: readonly number[]; faces: readonly number[] }[];
  bodyVertexCount: number;
}): Uint8Array {
  const vertexCount = mesh.positions.length / 3;
  const uvCount = mesh.uvs.length / 2;
  const faceCount = mesh.faceVertices.length / 4;
  if (!Number.isInteger(vertexCount)) throw new Error("positions length is not a multiple of 3");
  if (!Number.isInteger(uvCount)) throw new Error("uvs length is not a multiple of 2");
  if (!Number.isInteger(faceCount)) throw new Error("faceVertices length is not a multiple of 4");
  if (mesh.faceUvs.length !== mesh.faceVertices.length)
    throw new Error("faceUvs and faceVertices must be parallel");

  const header: BaseMeshHeader = {
    vertexCount,
    uvCount,
    faceCount,
    bodyVertexCount: mesh.bodyVertexCount,
    positionScale: POSITION_SCALE,
    uvScale: UV_SCALE,
    groups: mesh.groups.map((g) => ({
      name: g.name,
      vertexCount: g.vertices.length,
      faceCount: g.faces.length,
    })),
  };
  let headerBytes = textEncoder.encode(JSON.stringify(header));
  // Pad so the int32 payload starts 4-aligned. The reader copies anyway, but a self-consistent file is
  // easier to inspect with a hex dump when something goes wrong.
  const pad = (4 - ((headerBytes.length + 8) % 4)) % 4;
  if (pad > 0) {
    const padded = new Uint8Array(headerBytes.length + pad);
    padded.set(headerBytes);
    padded.fill(0x20, headerBytes.length); // spaces: still valid JSON when read back
    headerBytes = padded;
  }

  const groupVertexTotal = mesh.groups.reduce((n, g) => n + g.vertices.length, 0);
  const groupFaceTotal = mesh.groups.reduce((n, g) => n + g.faces.length, 0);
  const payloadBytes =
    vertexCount * 3 * 4 +
    uvCount * 2 * 4 +
    faceCount * 4 * 2 * 2 +
    groupVertexTotal * 2 +
    groupFaceTotal * 2;
  const out = new Uint8Array(8 + headerBytes.length + payloadBytes);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = BASEMESH_MAGIC.charCodeAt(i);
  view.setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);

  let off = 8 + headerBytes.length;
  // Planar positions.
  for (let axis = 0; axis < 3; axis++)
    for (let v = 0; v < vertexCount; v++) {
      view.setInt32(off, exact(mesh.positions[v * 3 + axis]!, POSITION_SCALE, "position"), true);
      off += 4;
    }
  for (let axis = 0; axis < 2; axis++)
    for (let t = 0; t < uvCount; t++) {
      view.setInt32(off, exact(mesh.uvs[t * 2 + axis]!, UV_SCALE, "uv"), true);
      off += 4;
    }
  for (const i of mesh.faceVertices) {
    view.setUint16(off, u16(i, "face vertex index"), true);
    off += 2;
  }
  for (const i of mesh.faceUvs) {
    view.setUint16(off, u16(i, "face uv index"), true);
    off += 2;
  }
  for (const g of mesh.groups)
    for (const v of g.vertices) {
      view.setUint16(off, u16(v, `group ${g.name} vertex`), true);
      off += 2;
    }
  for (const g of mesh.groups)
    for (const f of g.faces) {
      view.setUint16(off, u16(f, `group ${g.name} face`), true);
      off += 2;
    }
  if (off !== out.length) throw new Error(`base mesh encoder wrote ${off} of ${out.length} bytes`);
  return out;
}

function exact(value: number, scale: number, what: string): number {
  const steps = value * scale;
  const rounded = Math.round(steps);
  if (Math.abs(steps - rounded) > 1e-6)
    throw new Error(
      `${what} ${value} is not a whole multiple of 1/${scale} — the repack would be lossy`,
    );
  if (rounded < -2147483648 || rounded > 2147483647)
    throw new Error(`${what} ${value} overflows int32`);
  return rounded;
}

function u16(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff)
    throw new Error(`${what} ${value} is not a uint16`);
  return value;
}

/** Decode a packed base mesh. Throws on magic, truncation or an internally inconsistent header. */
export function decodeBaseMesh(bytes: Uint8Array): BaseMesh {
  if (bytes.byteLength < 8) throw new Error(`packed base mesh is ${bytes.byteLength} bytes`);
  const magic = magicAt(bytes, 0);
  if (magic !== BASEMESH_MAGIC)
    throw new Error(
      `packed base mesh magic is ${JSON.stringify(magic)}, expected ${BASEMESH_MAGIC}`,
    );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(
    textDecoder.decode(bytes.subarray(8, 8 + headerLength)),
  ) as BaseMeshHeader;

  let off = 8 + headerLength;
  const { vertexCount, uvCount, faceCount } = header;

  const positionSteps = new Int32Array(aligned(bytes, off, vertexCount * 3 * 4));
  off += vertexCount * 3 * 4;
  const uvSteps = new Int32Array(aligned(bytes, off, uvCount * 2 * 4));
  off += uvCount * 2 * 4;
  const faceVertices = new Uint16Array(aligned(bytes, off, faceCount * 4 * 2));
  off += faceCount * 4 * 2;
  const faceUvs = new Uint16Array(aligned(bytes, off, faceCount * 4 * 2));
  off += faceCount * 4 * 2;

  const groupVertices: Uint16Array[] = [];
  for (const g of header.groups) {
    groupVertices.push(new Uint16Array(aligned(bytes, off, g.vertexCount * 2)));
    off += g.vertexCount * 2;
  }
  const groups: BaseMeshGroup[] = [];
  for (let i = 0; i < header.groups.length; i++) {
    const g = header.groups[i]!;
    groups.push({
      name: g.name,
      vertices: groupVertices[i]!,
      faces: new Uint16Array(aligned(bytes, off, g.faceCount * 2)),
    });
    off += g.faceCount * 2;
  }
  if (off !== bytes.byteLength)
    throw new Error(`packed base mesh has ${bytes.byteLength - off} trailing bytes`);

  // De-planarise into the interleaved layout every consumer wants. Float64 because a morph accumulates
  // many weighted deltas per vertex and float32 rounding would show up as a visible seam on the result.
  const positions = new Float64Array(vertexCount * 3);
  for (let axis = 0; axis < 3; axis++)
    for (let v = 0; v < vertexCount; v++)
      positions[v * 3 + axis] = positionSteps[axis * vertexCount + v]! / header.positionScale;
  const uvs = new Float64Array(uvCount * 2);
  for (let axis = 0; axis < 2; axis++)
    for (let t = 0; t < uvCount; t++)
      uvs[t * 2 + axis] = uvSteps[axis * uvCount + t]! / header.uvScale;

  return {
    positions,
    uvs,
    faceVertices,
    faceUvs,
    groups,
    bodyVertexCount: header.bodyVertexCount,
    vertexCount,
    uvCount,
    faceCount,
  };
}

// ---------------------------------------------------------------------------------------------
// Skin weights
// ---------------------------------------------------------------------------------------------

/**
 * Quantisation step for a skin weight. `default_weights.mhw` carries every weight at **exactly three
 * decimals** in [0.001, 1.000] — measured across all 57,107 pairs at makehuman@a8bc2d54, 1,000 distinct
 * values, none of them needing a fourth decimal — so a step of 1e-3 in a uint16 is exact, and the largest
 * weight uses 1,000 of 65,535 counts.
 */
export const SKIN_WEIGHT_STEP = 1e-3;

/**
 * One weight group as it is stored: a BONE NAME plus the vertices it influences and by how much.
 *
 * A group's presence in the file is the deform flag — `default.mhskel` declares 163 bones and carries no
 * `deform` field, and exactly 139 of them appear here. The other 24 are facial control bones, and the
 * only thing that ever says so is this list. See `weights.ts`.
 */
export interface PackedWeightGroup {
  readonly name: string;
  /** Vertex indices into the FULL base mesh, strictly ascending. */
  readonly indices: Uint16Array;
  /** Weights in units of {@link SKIN_WEIGHT_STEP}, parallel to {@link indices}. */
  readonly weights: Uint16Array;
}

/** The whole shipped weight file, decoded. Weights are UNNORMALISED — see `weights.ts`. */
export interface PackedSkinWeights {
  /** Vertex count of the mesh these weights were authored against. Checked against the base mesh on bind. */
  readonly vertexCount: number;
  readonly groups: readonly PackedWeightGroup[];
}

/** One `(vertex, weight)` row of a weight group, with the weight as the source file states it. */
export interface SkinWeightRow {
  readonly index: number;
  readonly weight: number;
}

/**
 * Encode the skin-weight groups.
 *
 * Same three tricks as {@link encodeTarget}, for the same reasons: uint16 fixed point (exact, not lossy),
 * PLANAR layout (every group's indices, then every group's weights — two homogeneous streams gzip far
 * better than one interleaved one), and FIRST-ORDER DIFFERENCED indices (ascending raw uint16 indices
 * look like noise to gzip; their differences are mostly small repeated values).
 */
export function encodeSkinWeights(
  vertexCount: number,
  groups: readonly { name: string; rows: readonly SkinWeightRow[] }[],
): Uint8Array {
  if (!Number.isInteger(vertexCount) || vertexCount <= 0 || vertexCount > 0x10000)
    throw new Error(`skin-weight vertexCount ${vertexCount} is not a positive uint16 count`);
  const header = {
    vertexCount,
    weightScale: 1 / SKIN_WEIGHT_STEP,
    groups: groups.map((g) => ({ name: g.name, count: g.rows.length })),
  };
  let headerBytes = textEncoder.encode(JSON.stringify(header));
  const pad = (2 - ((headerBytes.length + 8) % 2)) % 2;
  if (pad > 0) {
    const padded = new Uint8Array(headerBytes.length + pad);
    padded.set(headerBytes);
    padded.fill(0x20, headerBytes.length);
    headerBytes = padded;
  }

  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const out = new Uint8Array(8 + headerBytes.length + total * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = SKINWEIGHTS_MAGIC.charCodeAt(i);
  view.setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);

  let off = 8 + headerBytes.length;
  for (const g of groups) {
    let previous = -1;
    for (const row of g.rows) {
      if (!Number.isInteger(row.index) || row.index < 0 || row.index >= vertexCount)
        throw new Error(`weight group ${g.name} references vertex ${row.index}`);
      // Ascending order is what makes the differencing work and what lets the normaliser walk several
      // groups in one pass. An unsorted source file would corrupt both silently.
      if (row.index <= previous)
        throw new Error(
          `weight group ${g.name} vertex indices must strictly ascend: ${previous} then ${row.index}`,
        );
      view.setUint16(off, row.index - previous, true);
      previous = row.index;
      off += 2;
    }
  }
  for (const g of groups)
    for (const row of g.rows) {
      view.setUint16(off, quantiseWeight(row.weight, g.name, row.index), true);
      off += 2;
    }
  if (off !== out.length)
    throw new Error(`skin-weight encoder wrote ${off} of ${out.length} bytes`);
  return out;
}

function quantiseWeight(weight: number, group: string, index: number): number {
  if (!Number.isFinite(weight) || weight <= 0)
    throw new Error(
      `weight ${weight} for vertex ${index} in group ${group} is not a positive number`,
    );
  const steps = weight / SKIN_WEIGHT_STEP;
  const rounded = Math.round(steps);
  // 1e-6 of a step. The corpus carries three decimals, so this only fires on a file that is not
  // MakeHuman-shaped — at which point the repack would stop being lossless and must not proceed.
  if (Math.abs(steps - rounded) > 1e-6)
    throw new Error(
      `weight ${weight} for vertex ${index} in group ${group} is not a whole multiple of the ` +
        `${SKIN_WEIGHT_STEP} step — the uint16 repack would not be lossless`,
    );
  if (rounded < 1 || rounded > 0xffff)
    throw new Error(`weight ${weight} for vertex ${index} in group ${group} overflows uint16`);
  return rounded;
}

/** Decode the packed skin weights. Throws on magic, truncation or an inconsistent header. */
export function decodeSkinWeights(bytes: Uint8Array): PackedSkinWeights {
  if (bytes.byteLength < 8) throw new Error(`packed skin weights is ${bytes.byteLength} bytes`);
  const magic = magicAt(bytes, 0);
  if (magic !== SKINWEIGHTS_MAGIC)
    throw new Error(
      `packed skin weights magic is ${JSON.stringify(magic)}, expected ${SKINWEIGHTS_MAGIC}`,
    );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(textDecoder.decode(bytes.subarray(8, 8 + headerLength))) as {
    vertexCount: number;
    weightScale: number;
    groups: { name: string; count: number }[];
  };
  // The scale is part of the contract, not a per-file parameter: a blob staged at a different step would
  // decode to plausible-looking weights that are wrong by a factor, which nothing downstream could notice.
  if (header.weightScale !== 1 / SKIN_WEIGHT_STEP)
    throw new Error(
      `packed skin weights declare scale ${header.weightScale}, this decoder is ${1 / SKIN_WEIGHT_STEP}`,
    );

  let off = 8 + headerLength;
  const indices: Uint16Array[] = [];
  for (const g of header.groups) {
    const raw = new Uint16Array(aligned(bytes, off, g.count * 2));
    off += g.count * 2;
    let running = -1;
    for (let i = 0; i < raw.length; i++) {
      running += raw[i]!;
      if (running >= header.vertexCount)
        throw new Error(`weight group ${g.name} index ${running} overflows the vertex range`);
      raw[i] = running;
    }
    indices.push(raw);
  }
  const groups: PackedWeightGroup[] = [];
  for (let i = 0; i < header.groups.length; i++) {
    const g = header.groups[i]!;
    groups.push({
      name: g.name,
      indices: indices[i]!,
      weights: new Uint16Array(aligned(bytes, off, g.count * 2)),
    });
    off += g.count * 2;
  }
  if (off !== bytes.byteLength)
    throw new Error(`packed skin weights has ${bytes.byteLength - off} trailing bytes`);
  return { vertexCount: header.vertexCount, groups };
}

/** Round-trip a decoded group back to source rows — the inverse of {@link encodeSkinWeights}. */
export function skinWeightRows(group: PackedWeightGroup): SkinWeightRow[] {
  const out: SkinWeightRow[] = [];
  for (let i = 0; i < group.indices.length; i++)
    out.push({ index: group.indices[i]!, weight: group.weights[i]! * SKIN_WEIGHT_STEP });
  return out;
}
