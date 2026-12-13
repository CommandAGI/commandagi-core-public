// The page's mesh worker: dist-apps/3d/mesh.js (scripts/workbench/bundle.mjs), asked by `./mesh-off-thread.ts`. It
// unwraps a mesh body's paint atlas and decodes a share door's build. Every array goes both ways as a transfer.
import { decodeAnswer } from "@commandagi/3d-core/build-binary";
import { unwrapMesh } from "./meshUnwrap";
import { encodeMeshHere } from "./mesh-encode";

export type MeshAsk =
  | { unwrap: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }
  /** `bodies: false`: the observation is decoded and sent back without its bodies (`decodeOffThread`). */
  | { decode: number; bytes: Uint8Array; bodies?: false }
  /** A placed mesh as the kernel is sent it (`./placed-parts.ts` `encodeMeshHere`): base64 of its arrays and their sha256. */
  | { encode: number; key: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array };

const scope = self as unknown as { onmessage: ((e: MessageEvent<MeshAsk>) => void) | null; postMessage(m: unknown, transfer: Transferable[]): void };
/** Each distinct buffer once: a transfer list may not name one twice (an empty mesh answers its own inputs). */
const buffers = (arrays: Array<ArrayBufferView | undefined>) => [...new Set(arrays.filter((a) => a).map((a) => a!.buffer as ArrayBuffer))];

scope.onmessage = async ({ data }) => {
  if ("encode" in data) {
    try {
      scope.postMessage({ encode: data.encode, ...(await encodeMeshHere(data.key, data)) }, []);
    } catch (e) {
      scope.postMessage({ encode: data.encode, error: e instanceof Error ? e.message : String(e) }, []);
    }
    return;
  }
  if ("unwrap" in data) {
    const uw = unwrapMesh(data.positions, data.normals, data.indices);
    scope.postMessage({ unwrap: data.unwrap, uw }, buffers([uw.positions, uw.normals, uw.indices, uw.uv, uw.sourceVertexIndices]));
    return;
  }
  try {
    const { observation, meshes } = decodeAnswer(data.bytes, { bodies: data.bodies !== false });
    scope.postMessage({ decode: data.decode, observation, meshes }, buffers(meshes.flatMap((m) => [m.positions, m.normals, m.indices, m.uv])));
  } catch (e) {
    scope.postMessage({ decode: data.decode, error: e instanceof Error ? e.message : String(e) }, []);
  }
};
