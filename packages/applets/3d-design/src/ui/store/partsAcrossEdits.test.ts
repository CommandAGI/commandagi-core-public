/**
 * A placed file is read once while the person edits. On the 1970s office (2026-11-23) each commit asked for the parts not
 * yet cached, and the document changed again before a part landed, so the load was dropped and every placed model and its
 * textures were read again: 775 reads in 150 s, each waiting about 15 s for a connection, and the page's other requests
 * (a code worker's script) waited behind them. Here the reads are held while the document changes twice: each file is
 * read once, and what lands is kept and drawn on the document now on screen.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import { runCodeSource } from "@commandagi/document/code/runner";
import { useStore } from "./document";
import { setThreeDPartHost } from "./hostBridge";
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

test("a placed file is read once while the document changes under its load, and what lands is drawn", async () => {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling });
  // Every read waits until the test lets them go: the page's connections are busy.
  const reads: string[] = [];
  const triangle = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  let release!: () => void;
  const busy = new Promise<void>((r) => (release = r));
  const clear = setThreeDPartHost({
    resolvePart: async (ref) => {
      reads.push(ref.path ?? ref.fileName ?? ref.id);
      await busy;
      return source.resolvePart(ref);
    },
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    // A placed document's own build answers with one body.
    observe: async () => ({ observation: { documentId: "x", digest: "x", errors: {}, rebuildMs: 1, bodies: [] }, meshes: [encodeMesh("plate", triangle)] }),
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  try {
    const first = useStore.getState().loadParts();
    await until("the first reads", () => reads.length > 0);
    // Two edits while the reads wait: each asks for the parts again.
    for (const name of ["Sensor mount (1)", "Sensor mount (2)"]) {
      useStore.setState({ doc: { ...useStore.getState().doc, name } });
      void useStore.getState().loadParts();
      await new Promise((r) => setTimeout(r, 20));
    }
    release();
    await first;
    await until("the standoffs (spacer.stl) to be cached", () => [...useStore.getState().partGeomCache.keys()].some((k) => k.includes("spacer")));
    const counts = reads.reduce<Record<string, number>>((m, r) => ({ ...m, [r]: (m[r] ?? 0) + 1 }), {});
    assert.ok(Object.values(counts).every((n) => n === 1), `each placed file was read once (${JSON.stringify(counts)})`);
    await useStore.getState().loadParts();
    assert.equal(reads.length, Object.keys(counts).length, "a load after they landed reads nothing");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
