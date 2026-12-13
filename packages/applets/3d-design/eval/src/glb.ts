// Write a binary glTF (GLB) from the rebuild's per-body meshes. Pure JS — no three.js GLTFExporter
// (DOM-coupled) and no headless GL: the kernel already gave us positions/normals/indices, so we just
// pack one interleaved-free buffer (indices, positions, normals) and emit the two GLB chunks. The
// viewer (deployments/platform/cloudflare/web-app-worker ThreeDModelViewer) loads this with three's GLTFLoader, no OCCT kernel needed.

export interface MeshLike {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  indices: ArrayLike<number>;
}

const pad4 = (n: number) => (4 - (n % 4)) % 4;

export function meshesToGlb(meshes: { mesh: MeshLike }[]): Buffer {
  const P: number[] = [];
  const N: number[] = [];
  const I: number[] = [];
  let vertOffset = 0;
  for (const { mesh } of meshes) {
    for (let i = 0; i < mesh.positions.length; i++) P.push(mesh.positions[i]);
    for (let i = 0; i < mesh.normals.length; i++) N.push(mesh.normals[i]);
    for (let i = 0; i < mesh.indices.length; i++) I.push(mesh.indices[i] + vertOffset);
    vertOffset += mesh.positions.length / 3;
  }

  const pos = new Float32Array(P);
  const nrm = new Float32Array(N);
  const idx = new Uint32Array(I);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = pos[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  if (!Number.isFinite(min[0])) {
    min[0] = min[1] = min[2] = 0;
    max[0] = max[1] = max[2] = 0;
  }

  const idxBytes = idx.byteLength;
  const posOffset = idxBytes + pad4(idxBytes);
  const nrmOffset = posOffset + pos.byteLength;
  const bin = Buffer.concat([
    Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength),
    Buffer.alloc(pad4(idxBytes)),
    Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength),
    Buffer.from(nrm.buffer, nrm.byteOffset, nrm.byteLength),
  ]);

  const json = {
    asset: { version: "2.0", generator: "commandagi-3d-design-eval" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 1, NORMAL: 2 }, indices: 0, mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: idxBytes, target: 34963 },
      { buffer: 0, byteOffset: posOffset, byteLength: pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: nrmOffset, byteLength: nrm.byteLength, target: 34962 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5125, count: idx.length, type: "SCALAR" },
      { bufferView: 1, componentType: 5126, count: pos.length / 3, type: "VEC3", min, max },
      { bufferView: 2, componentType: 5126, count: nrm.length / 3, type: "VEC3" },
    ],
  };

  const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(pad4(jsonBuf.length), 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(pad4(bin.length))]);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonChunk.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binChunk.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([header, jsonHdr, jsonChunk, binHdr, binChunk]);
}
