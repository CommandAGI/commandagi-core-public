// A BUILD IN BINARY: one observe answer (the observation and its meshes) as typed arrays, for a build that is stored and
// sent whole (docs/shares.md § a shared design is built once; docs/embeds.md).
//
// Why not the JSON of `mesh-transfer.ts`: Bunker's care unit observed whole was 377 MB of JSON (2026-11-06), 177 MB of
// base64 triangles and 200 MB of edge polylines as JSON numbers. A Worker has 128 MB, so it could not hold the answer,
// and its download bounded a warm visit (66.5 s). This form is about a tenth of that (docs/verification.md 2026-11-06).
//
// The layout (little-endian): "CAGB", a u32 byte length, the header as UTF-8 JSON, then the arrays, each at a 4-byte
// boundary, in the order the header lists them. The whole is gzip (fflate), so it is stored and sent as it is made.
//
// - Positions (a mesh's and its body's edge polylines): u16 × 3, quantized in the body's box. The error of a coordinate
//   is at most half a step, (max − min) / 65535 / 2 per axis: 0.05 mm on a 6.5 m container.
// - Normals: octahedral, i16 × 2. The error of a normal's direction is under 0.01°.
// - UVs: u16 × 2, quantized in the mesh's own UV box, the same half-step bound.
// - Indices: u16 when a mesh has at most 65 536 vertices, else u32.
// - Everything else (faces, edges without their points, vertices, mass, faceGroups) stays in the header as JSON.
//
// PURE DATA: no kernel, no DOM, no three.js. The 3D service encodes; the page decodes; the Worker only carries it.
import { gunzipSync, gzipSync } from "fflate";
import { decodeMesh, type BodyMeshTransfer, type TransferableMesh } from "./mesh-transfer";
import type { DocumentObservation, EdgeObservation } from "./observation";

const MAGIC = [0x43, 0x41, 0x47, 0x42]; // "CAGB"
const Q = 65535;

/** A box positions are quantized in: `min` and the size of one step per axis. */
interface Box {
  min: number[];
  step: number[];
}

/** One mesh as the header describes it; its arrays are in the binary part. */
interface MeshHead {
  id: string;
  /** Vertices, and indices (3 per triangle). */
  v: number;
  i: number;
  box: Box;
  /** 2 or 4: the byte size of one index. */
  ib: 2 | 4;
  uv?: Box;
  faceGroups?: BodyMeshTransfer["faceGroups"];
}

/** An edge in the header: its polyline is `n` points in the binary part, in its body's box. */
type EdgeHead = Omit<EdgeObservation, "polyline"> & { n: number };

interface Header {
  observation: Omit<DocumentObservation, "bodies"> & { bodies: (Omit<DocumentObservation["bodies"][number], "edges"> & { edges: EdgeHead[]; box: Box | null })[] };
  meshes: MeshHead[];
  meshTris: number;
}

/** An observe answer with its meshes as typed arrays (what `decodeBuild` gives, and what the page draws). */
export interface DecodedBuild {
  observation: DocumentObservation;
  meshes: (TransferableMesh & { id: string })[];
  meshTris: number;
}

/** The encoder's input: an observe answer, its meshes as the transfer carries them (base64 or typed arrays). */
export interface BuildInput {
  observation: DocumentObservation;
  meshes: readonly BodyMeshTransfer[];
  meshTris: number;
}

const typed = (m: BodyMeshTransfer): TransferableMesh & { id: string } => ({ id: m.id, ...decodeMesh(m) });

/** The box of `dims`-wide points over several flat lists; null when there are none. */
function boxOf(dims: number, lists: Iterable<ArrayLike<number>>): Box | null {
  const min = new Array(dims).fill(Infinity);
  const max = new Array(dims).fill(-Infinity);
  for (const list of lists)
    for (let i = 0; i + dims <= list.length; i += dims)
      for (let k = 0; k < dims; k++) {
        const x = list[i + k]!;
        if (x < min[k]) min[k] = x;
        if (x > max[k]) max[k] = x;
      }
  if (!Number.isFinite(min[0])) return null;
  return { min, step: min.map((m, k) => (max[k] - m) / Q || 1) };
}

function quantize(dims: number, list: ArrayLike<number>, box: Box): Uint16Array {
  const out = new Uint16Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const k = i % dims;
    out[i] = Math.max(0, Math.min(Q, Math.round((list[i]! - box.min[k]!) / box.step[k]!)));
  }
  return out;
}
function dequantize(dims: number, q: Uint16Array, box: Box): Float32Array {
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) {
    const k = i % dims;
    out[i] = box.min[k]! + q[i]! * box.step[k]!;
  }
  return out;
}

/** Octahedral normals (Cigolle et al. 2014), i16 × 2 per normal. */
function octEncode(n: ArrayLike<number>, count: number): Int16Array {
  const out = new Int16Array(count * 2);
  for (let i = 0; i < count; i++) {
    let x = n[i * 3] ?? 0, y = n[i * 3 + 1] ?? 0;
    const z = n[i * 3 + 2] ?? 1;
    const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    x /= l;
    y /= l;
    if (z < 0) {
      const ox = x;
      x = (1 - Math.abs(y)) * (ox >= 0 ? 1 : -1);
      y = (1 - Math.abs(ox)) * (y >= 0 ? 1 : -1);
    }
    out[i * 2] = Math.round(Math.max(-1, Math.min(1, x)) * 32767);
    out[i * 2 + 1] = Math.round(Math.max(-1, Math.min(1, y)) * 32767);
  }
  return out;
}
function octDecode(e: Int16Array): Float32Array {
  const count = e.length / 2;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    let x = e[i * 2]! / 32767, y = e[i * 2 + 1]! / 32767;
    const z = 1 - Math.abs(x) - Math.abs(y);
    const t = Math.max(-z, 0);
    x += x >= 0 ? -t : t;
    y += y >= 0 ? -t : t;
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l;
    out[i * 3 + 1] = y / l;
    out[i * 3 + 2] = z / l;
  }
  return out;
}

/**
 * Encode an observe answer. Each body's box covers its mesh's positions and its edges' points, so both are quantized on
 * one grid and an edge lies where its faces do. The answer as given is not changed.
 */
export function encodeBuild(answer: BuildInput): Uint8Array {
  const meshes = answer.meshes.map(typed);
  const meshOf = new Map(meshes.map((m) => [m.id, m]));
  const arrays: ArrayBufferView[] = [];
  const boxes = new Map<string, Box | null>();
  const bodies = answer.observation.bodies.map((b) => {
    const mesh = meshOf.get(b.id);
    const box = boxOf(3, [...(mesh ? [mesh.positions] : []), ...b.edges.map((e) => e.polyline)]);
    boxes.set(b.id, box);
    const edges = b.edges.map(({ polyline, ...e }) => ({ ...e, n: box ? polyline.length / 3 : 0 }));
    return { ...b, edges, box };
  });
  const heads: MeshHead[] = meshes.map((m) => {
    const box = boxes.get(m.id) ?? boxOf(3, [m.positions]) ?? { min: [0, 0, 0], step: [1, 1, 1] };
    const v = m.positions.length / 3;
    const ib: 2 | 4 = v <= 65536 ? 2 : 4;
    arrays.push(quantize(3, m.positions, box), octEncode(m.normals, v), ib === 2 ? Uint16Array.from(m.indices) : Uint32Array.from(m.indices));
    const uv = m.uv && m.uv.length === v * 2 ? boxOf(2, [m.uv]) : null;
    if (uv) arrays.push(quantize(2, m.uv!, uv));
    return { id: m.id, v, i: m.indices.length, box, ib, ...(uv ? { uv } : {}), ...(m.faceGroups ? { faceGroups: m.faceGroups } : {}) };
  });
  for (const b of answer.observation.bodies) {
    const box = boxes.get(b.id);
    if (box) for (const e of b.edges) arrays.push(quantize(3, e.polyline, box));
  }
  const header: Header = { observation: { ...answer.observation, bodies }, meshes: heads, meshTris: answer.meshTris };
  const head = new TextEncoder().encode(JSON.stringify(header));
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let size = 8 + head.length + pad(head.length);
  for (const a of arrays) size += a.byteLength + pad(a.byteLength);
  const out = new Uint8Array(size);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  let at = 8 + head.length + pad(head.length);
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += a.byteLength + pad(a.byteLength);
  }
  return gzipSync(out, { level: 6 });
}

/**
 * Decode what {@link encodeBuild} made. Throws on bytes that are not a build. `bodies: false`: the observation without
 * its bodies (their faces, edges and points), for a reader that draws the meshes and reads only the build's errors and
 * status: a placed part of a shared assembly. Bunker's care unit's placed parts hold 138 MB of bodies as JSON, which a
 * page took from its mesh worker and dropped (docs/verification.md, 2026-11-08).
 */
export function decodeBuild(bytes: Uint8Array, { bodies: withBodies = true }: { bodies?: boolean } = {}): DecodedBuild {
  const raw = gunzipSync(bytes);
  if (MAGIC.some((b, i) => raw[i] !== b)) throw new Error("not a 3D build");
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const headLength = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + headLength))) as Header;
  let at = 8 + headLength;
  const take = <T>(make: (buf: ArrayBuffer, offset: number, length: number) => T, bytesPer: number, length: number): T => {
    at += (4 - (at % 4)) % 4;
    // A copy at offset 0 of its own buffer: a view's offset into the gunzipped buffer must be a multiple of its element size.
    const buf = raw.buffer.slice(raw.byteOffset + at, raw.byteOffset + at + length * bytesPer);
    at += length * bytesPer;
    return make(buf, 0, length);
  };
  const u16 = (n: number) => take((b, o, l) => new Uint16Array(b, o, l), 2, n);
  const meshes = header.meshes.map((h) => {
    const positions = dequantize(3, u16(h.v * 3), h.box);
    const normals = octDecode(take((b, o, l) => new Int16Array(b, o, l), 2, h.v * 2));
    const indices = h.ib === 2 ? Uint32Array.from(u16(h.i)) : take((b, o, l) => new Uint32Array(b, o, l), 4, h.i);
    const uv = h.uv ? dequantize(2, u16(h.v * 2), h.uv) : undefined;
    return { id: h.id, positions, normals, indices, ...(uv ? { uv } : {}), ...(h.faceGroups ? { faceGroups: h.faceGroups } : {}) };
  });
  const bodies = !withBodies
    ? []
    : header.observation.bodies.map(({ box, edges, ...b }) => ({
        ...b,
        edges: edges.map(({ n, ...e }) => ({ ...e, polyline: box && n ? Array.from(dequantize(3, u16(n * 3), box)) : [] })),
      }));
  return { observation: { ...header.observation, bodies }, meshes, meshTris: header.meshTris };
}


/**
 * One placed 3D document of an assembly built apart: its owner path and the key its own build is kept under (the
 * SHA-256 of its own inputs: docs/shares.md § a shared design is built once). The page fetches each by its key.
 */
export interface BuildPart {
  path: string;
  key: string;
}

const ANSWER = [0x43, 0x41, 0x47, 0x41]; // "CAGA"

/**
 * A shared observe's answer: "CAGA", a u32 byte length, the manifest as UTF-8 JSON ({ parts }), then the build as
 * {@link encodeBuild} made it. The manifest is not compressed, so a reader with no gzip (the shell) finds the parts.
 */
export function encodeAnswer(parts: readonly BuildPart[], build: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = new TextEncoder().encode(JSON.stringify({ parts }));
  const out = new Uint8Array(8 + head.length + build.length);
  out.set(ANSWER, 0);
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  out.set(build, 8 + head.length);
  return out;
}

/** The manifest and the build of {@link encodeAnswer}'s bytes, the build not decoded. */
export function answerParts(bytes: Uint8Array): { parts: BuildPart[]; build: Uint8Array } {
  if (ANSWER.some((b, i) => bytes[i] !== b)) throw new Error("not a 3D build answer");
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const { parts } = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as { parts: BuildPart[] };
  return { parts, build: bytes.subarray(8 + length) };
}

/** {@link encodeAnswer}'s bytes decoded ({@link decodeBuild}'s `bodies`). */
export function decodeAnswer(bytes: Uint8Array, options: { bodies?: boolean } = {}): DecodedBuild & { parts: BuildPart[] } {
  const { parts, build } = answerParts(bytes);
  return { ...decodeBuild(build, options), parts };
}
