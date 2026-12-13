// CORE-23 (docs/feedback/microfab-sdk-0.6.3.md): the microfab team's 1200 x 600 breadboard, 1152 tapped holes, drawn.
// OpenCascade's mesher spent 33 s on its two holed faces; the kernel now triangulates a planar face of many edges
// itself (src/ui/kernel/occ/planar-mesh.ts). The drawing must stay one closed surface of the part's volume.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeHeadless } from "@commandagi/code-headless";
import { rebuildDocument } from "../src/rebuilds.js";
import { observeThreeD } from "../src/observe.js";

const positions: number[][] = [];
for (let x = -587.5; x <= 587.5; x += 25) for (let y = -287.5; y <= 287.5; y += 25) positions.push([x, y, 6]);
const SOURCE = `export default () => (
  <part name="breadboard">
    <box id="plate" center={[0, 0, 3]} size={[1200, 600, 6]} operation="new" />
    <chamfer id="edgebreak" edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1], farthest: [0, 0, 1] } } }]} distance={0.5} />
    <hole id="grid" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={${JSON.stringify(positions)}} size="M6 tap" through={true} />
  </part>
);
`;

/** The GLB's one mesh: its positions and triangle indices. */
function glbMesh(bytes: Buffer) {
  const len = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + len).toString());
  const bin = bytes.subarray(20 + len + 8);
  const read = (accessor: number, Type: Float32ArrayConstructor | Uint32ArrayConstructor) => {
    const a = json.accessors[accessor], view = json.bufferViews[a.bufferView];
    const start = bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const width = a.type === "VEC3" ? 3 : 1;
    return new Type(bin.buffer.slice(start, start + a.count * width * 4) as ArrayBuffer);
  };
  const primitive = json.meshes[0].primitives[0];
  return { positions: read(primitive.attributes.POSITION, Float32Array), indices: read(primitive.indices, Uint32Array) };
}

test("a plate of 1152 holes is drawn in seconds, closed, with its volume (CORE-23)", { timeout: 300_000 }, async () => {
  const graph = JSON.stringify((await runCodeHeadless({ path: "breadboard.3d.tsx", source: SOURCE, inputs: {} } as never)).graph);
  const { result } = await rebuildDocument(graph);
  assert.deepEqual(result.errors, {});
  const exact = result.occ.getVolume(result.bodies[0]!.shape);

  // The rebuild is kept: what is timed is the drawing (the mesh and the GLB), in this process's CPU seconds, which a
  // loaded machine stretches far less than the wall clock (16.5 s and 58 s of wall clock under CI and image builds).
  // OpenCascade's mesher spent about 33 s of CPU here; ours about 7.
  const cpu = process.cpuUsage();
  const observed = await observeThreeD(graph, "");
  const used = process.cpuUsage(cpu);
  const seconds = (used.user + used.system) / 1e6;
  assert.ok(seconds < 20, `the drawing took ${seconds.toFixed(1)} s of CPU`);

  const { positions: p, indices } = glbMesh(observed.glb);
  // Closed: with equal points as one vertex, each triangle edge is met once by an edge the other way.
  const ids = new Map<string, number>();
  const id = (i: number) => {
    const key = `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
    let v = ids.get(key);
    if (v === undefined) ids.set(key, (v = ids.size));
    return v;
  };
  const edges = new Map<number, number>();
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    const [ia, ib, ic] = [id(a), id(b), id(c)];
    for (const [s, e] of [[ia, ib], [ib, ic], [ic, ia]] as const) edges.set(s * 4_000_000 + e, (edges.get(s * 4_000_000 + e) ?? 0) + 1);
    const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!;
    const bx = p[b * 3]!, by = p[b * 3 + 1]!, bz = p[b * 3 + 2]!;
    const cx = p[c * 3]!, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]!;
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  let unmatched = 0;
  for (const [key, count] of edges) {
    const s = Math.floor(key / 4_000_000), e = key % 4_000_000;
    if (count !== 1 || edges.get(e * 4_000_000 + s) !== 1) unmatched++;
  }
  assert.equal(unmatched, 0, "every edge of the drawing is shared by two triangles, one each way");
  // Each hole is a polygon inside its circle, so the drawing holds a little more than the part.
  assert.ok(volume > exact && volume < exact * 1.001, `the drawing's volume ${volume} beside the part's ${exact}`);
});
