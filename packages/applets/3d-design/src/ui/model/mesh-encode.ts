// A placed mesh as a kernel is sent it (`./placed-parts.ts` `LinkedParts`): base64 of its arrays and the sha256 of their
// bytes. Made in the page's mesh worker (`./mesh-worker.ts`) where one runs, else here. No module of the page's but this.
import { encodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";

export type EncodedMesh = { mesh: BodyMeshTransfer; sha256: string };
export type MeshArrays = { positions: Float32Array; normals: Float32Array; indices: Uint32Array };

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

export async function encodeMeshHere(key: string, arrays: MeshArrays): Promise<EncodedMesh> {
  const bytes = [arrays.positions, arrays.normals, arrays.indices].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  bytes.reduce((at, b) => (all.set(b, at), at + b.length), 0);
  const sha256 = hex(await crypto.subtle.digest("SHA-256", all));
  return { mesh: encodeMesh(key, arrays), sha256 };
}
