/**
 * An assembly draws each placed file as it lands, not after the kernel's build. Before 2026-11-06 bunker's care unit
 * drew nothing for 26 s and its GLBs only at 70 to 85 s: the page loaded its placed files after the first build of the
 * whole document, put them in the cache all at once after the slowest placed document had built alone, and then built
 * the whole document again. Here the kernel holds every build it is asked for: the placed meshes must be drawn while
 * it holds them, a placed document as soon as its own build answers, and the build of the whole goes on.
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

test("placed meshes draw while the kernel holds every build, a placed document when its own build answers, and the whole build goes on", async () => {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling });
  const held: { text: string; answer: (a: { observation: DocumentObservation; meshes: ReturnType<typeof encodeMesh>[] }) => void }[] = [];
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    observe: (text) => new Promise((answer) => held.push({ text, answer })),
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  const drawn = () => (useStore.getState().rebuildResult?.meshBodies ?? []).map((m) => m.id);
  const observation = (id: string): DocumentObservation => ({ documentId: id, digest: "held", errors: {}, rebuildMs: 1, bodies: [] });
  const triangle = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  try {
    const build = useStore.getState().rebuildNow();
    const parts = useStore.getState().loadParts();
    await until("the four standoffs (spacer.stl) to be drawn", () => drawn().filter((id) => id.startsWith("mesh_sm_standoff")).length === 4);
    const whole = held.find((h) => h.text.includes("Sensor mount"));
    assert.ok(whole, "the whole assembly's build was asked for, and is held");
    assert.equal(useStore.getState().rebuilding, true, "it is still building");
    assert.ok(!drawn().some((id) => id.startsWith("sm_bracket")), "the bracket, whose build is held, is not drawn yet");
    assert.deepEqual(useStore.getState().partProgress?.building, ["Mounting bracket"], "the badge names what is still building");

    // The bracket built alone answers first: it is drawn, each of its bodies under its placement, while the whole still builds.
    await until("the bracket's own build to be asked for", () => held.some((h) => !h.text.includes("Sensor mount")));
    held.find((h) => !h.text.includes("Sensor mount"))!.answer({ observation: observation("bracket"), meshes: [encodeMesh("plate", triangle)] });
    await until("the bracket to be drawn", () => drawn().includes("sm_bracket/plate"));
    assert.equal(useStore.getState().rebuilding, true, "the whole assembly's build was not stopped");
    await parts;
    assert.equal(useStore.getState().partProgress, null);
    assert.equal(held.filter((h) => h.text.includes("Sensor mount")).length, 1, "the parts that landed did not ask for the whole build again");

    whole!.answer({ observation: observation(doc.id), meshes: [] });
    await build;
    assert.equal(useStore.getState().rebuilding, false);
    assert.equal(drawn().filter((id) => id.startsWith("mesh_sm_standoff")).length, 4, "the service's answer is drawn with the parts the page loaded");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

test("a file changed on disk while its placements load draws every placement, and the badge counts down to done", async () => {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling });
  const held: { text: string; answer: (a: { observation: DocumentObservation; meshes: ReturnType<typeof encodeMesh>[] }) => void }[] = [];
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    observe: (text) => new Promise((answer) => held.push({ text, answer })),
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  const drawn = () => (useStore.getState().rebuildResult?.meshBodies ?? []).map((m) => m.id);
  try {
    void useStore.getState().rebuildNow();
    void useStore.getState().loadParts();
    // The file is written again while its placements load: the editor shows the new document (ThreeDEditor code.show).
    useStore.getState().showDeclared({ ...doc, name: `${doc.name} edited` }, false);
    useStore.getState().scheduleRebuild();
    await until("the four standoffs (spacer.stl) to be drawn after the edit", () => drawn().filter((id) => id.startsWith("mesh_sm_standoff")).length === 4);
    // The placed bracket's build is asked of the service again by the edit's load; it answers, and nothing is left pending.
    await until("the bracket's own build to be asked for", () => held.some((h) => !h.text.includes("Sensor mount")));
    const triangle = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
    for (const h of held.filter((x) => !x.text.includes("Sensor mount")))
      h.answer({ observation: { documentId: "bracket", digest: "held", errors: {}, rebuildMs: 1, bodies: [] }, meshes: [encodeMesh("plate", triangle)] });
    await until("the bracket to be drawn", () => drawn().includes("sm_bracket/plate"));
    await until("the badge to count down to done", () => useStore.getState().partProgress === null);
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
