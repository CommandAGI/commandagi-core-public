/**
 * A shared assembly's warm open leaves the page's thread only what it must do to draw (docs/embeds.md § the build
 * answer). Bunker's care unit held the page's thread 4.5 s of a warm open in node, the parts' code apart: its placed
 * parts' 138 MB of bodies taken from the mesh worker and dropped, each placed part's document written out for a door that
 * reads the file itself, base64 of each placed mesh, and every draw cutting, moving and gathering every placed mesh again
 * (docs/verification.md, 2026-11-08). Here 35 placements open through a link from builds in the binary form, and what the
 * page does is counted.
 */
import { drawnArrays } from "../model/mesh-instance";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { encodeAnswer, encodeBuild } from "@commandagi/3d-core/build-binary";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { runCodeSource } from "@commandagi/document/code/runner";
import { useStore } from "./document";
import { setThreeDPartHost } from "./hostBridge";
import { listenForUnwraps } from "../model/mesh-off-thread";
import { linkedPartSource } from "../model/linkedPartSource";
import type { MeshAsk } from "../model/mesh-worker";

const hardware = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware");
const until = async (what: string, ok: () => boolean, ms = 20000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

// The real worker module (`../model/mesh-worker.ts`) behind a stand-in for the browser's Worker: what the page posts
// reaches the module's handler on a later turn, and its answers reach the page's `onmessage`.
const asks: MeshAsk[] = [];
const worker = {
  onmessage: null as ((e: { data: unknown }) => void) | null,
  onerror: null,
  postMessage(ask: MeshAsk) {
    asks.push(ask);
    setTimeout(() => handler!({ data: ask }));
  },
  terminate() {},
};
(globalThis as { self?: unknown }).self = { postMessage: (data: unknown) => worker.onmessage!({ data }), onmessage: null };
await import("../model/mesh-worker");
const handler = (globalThis as unknown as { self: { onmessage: (e: { data: unknown }) => void } }).self.onmessage;
listenForUnwraps(() => useStore.getState().kernel && useStore.getState().showParts(), () => worker as unknown as Worker);

/** A box's 12 triangles at `at` (mm), with a UV and one face group per side: a body as the service sends it. */
function box(at: number) {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = [];
  for (const [axis, sign] of [0, 1, 2].flatMap((a) => [[a, 1], [a, -1]] as const)) {
    const base = positions.length / 3;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const p = [0, 0, 0];
      p[axis] = sign > 0 ? 10 : 0;
      p[(axis + 1) % 3] = u * 10;
      p[(axis + 2) % 3] = v * 10;
      positions.push(p[0]! + at, p[1]!, p[2]!);
      const n = [0, 0, 0];
      n[axis] = sign;
      normals.push(...n);
      uv.push(u * 10, v * 10);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const faceGroups = Array.from({ length: 6 }, (_, k) => ({ start: k * 6, count: 6, vStart: k * 4, vCount: 4, uMin: 0, uMax: 10, vMin: 0, vMax: 10 }));
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), uv: new Float32Array(uv), indices: new Uint32Array(indices), faceGroups };
}

/** A built placed document as its door answers it: bodies with faces and edges, and their meshes. */
function placedBuild(ids: string[]): Uint8Array {
  const observation: DocumentObservation = {
    documentId: "bracket",
    digest: "",
    rebuildMs: 3,
    errors: {},
    bodies: ids.map((id) => ({
      id,
      featureIds: [id],
      name: id,
      bounds: { min: [0, 0, 0], max: [10, 10, 10] },
      mass: { volume: 1000, surfaceArea: 600, centerOfMass: [5, 5, 5], inertia: null, noInertia: "a test's box" },
      faces: [{ index: 0, center: [5, 5, 10], normal: [0, 0, 1], area: 100, triStart: 0, triCount: 2, edges: [0] }],
      edges: [{ index: 0, midpoint: [5, 0, 10], length: 10, polyline: [0, 0, 10, 10, 0, 10], vertices: [] }],
      vertices: [],
    })),
  };
  const meshes = ids.map((id, k) => encodeMesh(id, box(k * 20)));
  return encodeAnswer([], encodeBuild({ observation, meshes, meshTris: ids.length * 12 }));
}

test("a 35-part shared open: every build decoded in the worker, placed bodies left there, no part's text written, and a redraw makes no mesh", async () => {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const source = linkedPartSource({ readSibling });
  // 30 brackets (a 3D document the service builds) and 5 spacers (a mesh file the page reads): 35 placements.
  let doc = newDocument();
  for (let k = 0; k < 35; k++) {
    const file = k < 30 ? "Mounting bracket.3d.tsx" : "spacer.stl";
    const part: ExternalPartRef = { id: `p${k}`, name: `Part ${k}`, type: "externalPart", fileName: file, operation: "new", placement: { position: [k * 50, 0, 0], quaternion: [0, 0, 0.3826834, 0.9238795], scale: 1 } };
    doc = addFeature(doc, part);
  }
  const whole: DocumentObservation = { documentId: "assembly", digest: "", rebuildMs: 1, errors: {}, bodies: [] };
  const observed: { text: string; placed?: string }[] = [];
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    observeByLink: true,
    observe: async (text, _digest, _signal, _parts, placed) => {
      observed.push({ text, ...(placed ? { placed: placed.fileName } : {}) });
      return { build: placed ? placedBuild(["plate", "rib"]) : encodeAnswer([{ path: "Mounting bracket.3d.tsx", key: "k" }], encodeBuild({ observation: whole, meshes: [], meshTris: 0 })) };
    },
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  const drawn = () => useStore.getState().rebuildResult?.meshBodies ?? [];
  try {
    await Promise.all([useStore.getState().rebuildNow(), useStore.getState().loadParts()]);
    // A placed document's bodies wear their faces' atlas; a spacer an empty one until the worker's unwrap of it arrives.
    await until("every placement to be drawn, with its atlas", () =>
      drawn().filter((m) => m.featureId.startsWith("p")).length === 30 * 2 + 5 && !useStore.getState().partProgress && drawn().every((m) => m.uv.some((u) => u !== 0)),
    ).catch((e) => {
      const s = useStore.getState();
      throw new Error(`${e.message}: drew ${drawn().map((m) => `${m.id}${m.uv.some((u) => u !== 0) ? "" : " (no atlas)"}`).join(", ")}; progress ${JSON.stringify(s.partProgress)}; issues ${JSON.stringify(s.partLoadIssues)}; failure ${s.rebuildFailure?.message}`);
    });
    assert.deepEqual(useStore.getState().partLoadIssues, {});

    const decodes = asks.filter((a): a is Extract<MeshAsk, { decode: number }> => "decode" in a);
    assert.equal(decodes.length, observed.length, "every build answer was decoded in the worker, none on the page");
    assert.deepEqual(observed.map((o) => o.placed ?? "whole").sort(), ["Mounting bracket.3d.tsx", "whole"], "the door is asked once for the whole and once for the placed file, not again when parts land");
    assert.equal(observed.find((o) => o.placed)!.text, "", "no placed part's document is written for a door that reads the file");
    assert.deepEqual(decodes.map((d) => d.bodies), [undefined, false], "the whole's observation comes with its bodies, the placed part's without");

    // A redraw meets the same parts: no placed mesh is cut, moved or gathered through its atlas again.
    const before = new Map(drawn().map((m) => [m.id, m]));
    useStore.getState().showParts();
    const again = drawn();
    assert.equal(again.length, before.size);
    for (const m of again) {
      // What is drawn: an instance's file arrays (`../model/mesh-instance.ts`), else the body's own.
      assert.equal(drawnArrays(m).positions, drawnArrays(before.get(m.id)!).positions, `${m.id}: its positions are the last draw's`);
      assert.equal(drawnArrays(m).normals, drawnArrays(before.get(m.id)!).normals, `${m.id}: its normals are the last draw's`);
    }
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
