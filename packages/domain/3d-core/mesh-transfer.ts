// MOVING TESSELLATED GEOMETRY BETWEEN TIERS, exactly.
//
// The companion to `observation.ts`. That file answers everything the editor ASKS about a document and
// deliberately carries no bytes; this one carries the bytes — the triangles themselves — for a client
// that has no kernel to produce them.
//
// ## Why not just send the GLB
//
// A GLB already travels beside the observation, and the viewer reads it with no kernel, so it is
// tempting to make the thin client parse that. It loses two things the editor needs and cannot
// reconstruct:
//
//  • **`faceGroups`** — the per-OCC-face span into the index array. Picking a face is "a ray hit
//    triangle N, which face was that?", and a GLB has no notion of the b-rep faces the triangles came
//    from. Without it, face selection is impossible.
//  • **`uv`** — the OCC surface parameters, which is what lets painting unwrap a curved face correctly
//    rather than by a planar guess.
//
// Both are properties of the SOURCE surface, not of the mesh, so no amount of post-processing recovers
// them. The GLB stays what it is — a viewer transport for people who only want to look — and this is
// the editor's.
//
// ## Base64 of the raw typed arrays
//
// Costs a third over the binary and buys exactness: a `Float32Array` arrives as the same
// `Float32Array`, which is what `THREE.BufferAttribute` wants and what `occ.mesh()` used to hand back.
// Encoding as JSON numbers instead would be roughly 8x larger and would round.
//
// PURE DATA — no kernel, no DOM, no three.js.

/** One rebuilt body's tessellation, ready to become a `BufferGeometry`. */
export interface BodyMeshTransfer {
  /** The body id, matching {@link BodyObservation.id}. */
  id: string;
  /**
   * Base64 of the `Float32Array` — 3 per vertex; or the array itself, as a binary build decodes it
   * (`./build-binary.ts`: a share's answer is not JSON).
   */
  positions: string | Float32Array;
  /** Base64 of the `Float32Array` (or the array) — 3 per vertex, parallel to `positions`. */
  normals: string | Float32Array;
  /** Base64 of the `Uint32Array` (or the array) — 3 per triangle. */
  indices: string | Uint32Array;
  /** Base64 of the `Float32Array` (or the array) of per-vertex face-local UVs, when the kernel produced them. */
  uv?: string | Float32Array;
  /**
   * Per-OCC-face spans into `indices`, in INDEX units (3 per triangle). Face `f`'s triangles are
   * `indices[start … start+count)`. This is what makes picking a face possible without the kernel.
   */
  faceGroups?: {
    start: number;
    count: number;
    vStart?: number;
    vCount?: number;
    uMin?: number;
    uMax?: number;
    vMin?: number;
    vMax?: number;
  }[];
}

/** The mesh shape both tiers speak — structurally `MeshData` from the kernel API, without importing it. */
export interface TransferableMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  uv?: Float32Array;
  faceGroups?: BodyMeshTransfer["faceGroups"];
}

/**
 * Base64 of a typed array's bytes.
 *
 * Chunked, because `String.fromCharCode(...bytes)` on a megabyte of geometry blows the call stack —
 * a large part is exactly when this path matters, so the naive version fails only in production.
 */
function toBase64(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function fromBase64(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Encode one body's mesh for transfer. */
export function encodeMesh(id: string, mesh: TransferableMesh): BodyMeshTransfer {
  return {
    id,
    positions: toBase64(mesh.positions),
    normals: toBase64(mesh.normals),
    // Widened to Uint32 unconditionally so the decoder never has to guess which it was. A mesh past
    // 65 535 vertices is ordinary here, and a format whose element size depends on the data is a format
    // that works until the first big part.
    indices: toBase64(
      mesh.indices instanceof Uint32Array ? mesh.indices : Uint32Array.from(mesh.indices),
    ),
    ...(mesh.uv ? { uv: toBase64(mesh.uv) } : {}),
    ...(mesh.faceGroups ? { faceGroups: mesh.faceGroups } : {}),
  };
}

/** Decode a transferred mesh back into the typed arrays a `BufferGeometry` takes directly. */
export function decodeMesh(t: BodyMeshTransfer): TransferableMesh {
  const f32 = (v: string | Float32Array) => (typeof v === "string" ? new Float32Array(fromBase64(v)) : v);
  return {
    positions: f32(t.positions),
    normals: f32(t.normals),
    indices: typeof t.indices === "string" ? new Uint32Array(fromBase64(t.indices)) : t.indices,
    ...(t.uv ? { uv: f32(t.uv) } : {}),
    ...(t.faceGroups ? { faceGroups: t.faceGroups } : {}),
  };
}

/** Triangle count of a transferred mesh, without decoding it — 4 bytes per index, 3 per triangle. */
export function transferredTriangles(t: BodyMeshTransfer): number {
  if (typeof t.indices !== "string") return t.indices.length / 3;
  // base64 is 4 characters per 3 bytes, minus padding.
  const pad = t.indices.endsWith("==") ? 2 : t.indices.endsWith("=") ? 1 : 0;
  return Math.floor(((t.indices.length / 4) * 3 - pad) / 4 / 3);
}
