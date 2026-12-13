/**
 * After a shared design is edited, its visitor sees the last kept build at once, marked stale, while the new one builds
 * (docs/shares.md § the last build while the next one builds). Before, a visitor after an edit saw an empty grid until
 * every part the edit reached was built again. The share door's answer and its second ask are held here (the door and
 * the page's client are tested together in the api worker's routes/share-builds.test.ts); what is checked is what the
 * editor draws, and that the placed parts drawn from the last build are asked for again once the new one lands.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { runCodeSource } from "@commandagi/document/code/runner";
import { useStore } from "./document";
import { setThreeDPartHost, type ObserveAnswer } from "./hostBridge";
import { documentOfGraph } from "../model/code-source";
import { linkedPartSource } from "../model/linkedPartSource";

const hardware = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware");
const until = async (what: string, ok: () => boolean, ms = 20000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("a shared design's last build is drawn at once, marked stale; the new one replaces it, its placed parts asked for again", async () => {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling });
  const observation = (id: string): DocumentObservation => ({ documentId: id, digest: "d", errors: {}, rebuildMs: 1, bodies: [] });
  const triangle = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  // The door: the assembly's last build, with its second ask held; each placed part as the build it answers with.
  let answerFresh!: (a: ObserveAnswer) => void;
  const fresh = new Promise<ObserveAnswer>((r) => (answerFresh = r));
  let partBuild = "plate_before";
  const asked: string[] = [];
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    observeByLink: true,
    observe: async (_text, _digest, _signal, _parts, placed) => {
      asked.push(placed ? `part ${placed.id}` : "assembly");
      if (placed) return { observation: observation(placed.id), meshes: [encodeMesh(partBuild, triangle)] };
      return { observation: observation("before"), meshes: [], stale: true, fresh } as ObserveAnswer;
    },
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  const drawn = () => (useStore.getState().rebuildResult?.meshBodies ?? []).map((m) => m.id);
  try {
    const build = useStore.getState().rebuildNow();
    void useStore.getState().loadParts();
    await until("the last build to be drawn, with its placed part", () => drawn().includes("sm_bracket/plate_before"));
    assert.equal(useStore.getState().buildStale, true, "marked stale");
    assert.equal(useStore.getState().rebuilding, false, "the stale build is drawn, not waited behind");

    // The new build lands: it is drawn, no longer stale, and the placed part is asked for again (it changed).
    partBuild = "plate_after";
    const before = asked.filter((a) => a.startsWith("part")).length;
    answerFresh({ observation: observation("after"), meshes: [] });
    await build;
    await until("the placed part's new build to be drawn", () => drawn().includes("sm_bracket/plate_after"));
    assert.equal(useStore.getState().buildStale, false);
    assert.ok(!drawn().includes("sm_bracket/plate_before"), "the last build's part is replaced, not drawn beside it");
    assert.ok(asked.filter((a) => a.startsWith("part")).length > before, asked.join(" | "));
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
