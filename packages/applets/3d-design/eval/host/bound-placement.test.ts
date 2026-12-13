// A BOUND PLACEMENT OF A FILE OF SEVERAL BODIES, IN THE EDITOR'S SESSION ON THE REAL KERNEL (exocortex's report). A host
// code part's bind, or a parameter's binding, of `placement.position.N` or `placement.quaternion.N` moved a placed
// `<part>` and left a placed `<assembly>` (a STEP member and a body of its own) where it was: the request's placed
// assembly was flattened into its members from the placement as written, before the bindings were applied
// (`@commandagi/3d-core/linked-parts` linkedDocument). Here the editor's store opens the file through its code door,
// the local host runs the folder's Python under a code grant (as src/ui/model/host-code.test.ts), and the page's engine
// builds what the store sends it. Nothing is mocked but the drive, which is a folder.
//
// Run:  node --test tests/workbench/bound-placement.test.mjs (the workbench shard; it needs the local host, so not the image selfcheck)
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { codeDocument } from "@commandagi/app-3d-design/ui/model/code-document";
import { withHostDoor, type HostCodeDoor } from "@commandagi/app-3d-design/ui/model/code-parts";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { linkedPartSource } from "@commandagi/app-3d-design/ui/model/linkedPartSource";
import { createDocumentStore } from "@commandagi/app-3d-design/ui/store/document";
import { createThreeDPartHostBridge } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
// @ts-expect-error the local host is plain JavaScript
import { runHostCode } from "../../../../runtime/local-host/host-code.mjs";
// @ts-expect-error the local host is plain JavaScript
import { addGrant, grantsPath } from "../../../../runtime/local-host/grants.mjs";
// @ts-expect-error the local host is plain JavaScript
import { createMounts } from "../../../../runtime/local-host/mounts.mjs";
// @ts-expect-error the local host is plain JavaScript
import { createHere } from "../../../../runtime/local-host/here.mjs";

const FIXTURE = fileURLToPath(new URL("../../../../../tests/workbench/fixtures/host-code-bind/", import.meta.url));
const HOST = "bench";
const ADA = { principal: "person:ada", account: null };
let tmp = "";
after(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test("a bound placement moves and turns a placed file of several bodies as it does a placed part, by a host bind and by a parameter", { timeout: 600000 }, async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "fbp-bound-placement-"));
  const user = path.join(tmp, "user"), home = path.join(tmp, "home"), folder = path.join(home, "bind");
  await mkdir(user, { recursive: true });
  await cp(FIXTURE, folder, { recursive: true });
  // The folder's own Python: a .venv of the standard library, as `python -m venv .venv` makes it.
  execFileSync("python3", ["-m", "venv", "--without-pip", path.join(folder, ".venv")]);
  for (const d of ["global", "examples"]) await mkdir(path.join(tmp, d), { recursive: true });
  const here = createHere({ mounts: createMounts({ hostId: HOST, home, user, global: path.join(tmp, "global"), examples: path.join(tmp, "examples") }), user });
  await addGrant(grantsPath(user), { principal: ADA.principal, grantedBy: "account:ada", folder: `local://${HOST}/home/bind`, code: ["python"], issue: false });

  const bytes = async (p: string) => {
    const b = await readFile(path.join(folder, p)).catch(() => null);
    return b ? new Uint8Array(b) : null;
  };
  const engine = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  const run = async (source: string, p: string) => runCodeSource({ path: p, source, inputs: {} }).graph;
  const noSandbox = async () => {
    throw new Error("Bind.3d.tsx has no sandbox code part");
  };
  const door: HostCodeDoor = {
    run: (code) => runHostCode({ here, userDir: user, who: ADA, document: `local://${HOST}/home/bind/Bind.3d.tsx`, code }),
    read: (p) => readFile(path.join(folder, p)).catch(() => null),
  };

  /** The editor's store on `file`, its part host reading the folder and building on the page's engine. */
  async function session(file: string) {
    const bridge = createThreeDPartHostBridge();
    const store = createDocumentStore(bridge);
    const source = linkedPartSource({ readSibling: async (p) => ((await bytes(p))?.slice().buffer as ArrayBuffer | undefined) ?? null });
    const clear = bridge.set({
      resolvePart: source.resolvePart,
      runCode: run,
      observe: async (docText, digest, _signal, parts) => {
        const doc = { id: createHash("sha256").update(docText).digest("hex"), bytes: Buffer.from(docText).toString("base64") };
        const answer = await engine.handle("/v1/observe", { inputs: { doc }, params: { digest, ...(parts ? { parts } : {}) } });
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
        return (answer.body as { result: never }).result;
      },
      placedFiles: {
        read: bytes,
        open: async (p, b) => documentOfGraph(await run(new TextDecoder().decode(b), p)),
      },
    });
    let text = await readFile(path.join(folder, file), "utf8");
    const code = codeDocument({
      fileName: file,
      read: async () => text,
      write: async (t) => void (text = t),
      evaluate: async (t) => run(t, file),
      codeRun: withHostDoor(noSandbox, door),
      current: () => store.getState().doc,
      show: (doc, clean) => store.getState().showDeclared(doc, clean),
      refused: (reason) => assert.fail(reason),
      failed: (message) => message && assert.fail(message),
    });
    store.setState({ doc: await code.open(), kernel: { gcs: await createNodePlaneGcs() } as never, kernelStatus: "ready" });
    store.setState({ codeSource: { refuse: code.refuse, write: code.write } });
    await store.getState().loadParts();
    /** Set parameters as the editor does; then each built body's x and y extent, by its id. */
    const set = async (values: Record<string, number>) => {
      for (const [name, value] of Object.entries(values)) store.getState().setParameterValue(name, value);
      await code.flush();
      // The edits scheduled a rebuild a frame later: this one supersedes it.
      await new Promise((r) => setTimeout(r, 0));
      await store.getState().rebuildNow();
      const s = store.getState();
      assert.equal(s.rebuildFailure, null, s.rebuildFailure?.message);
      assert.deepEqual(s.rebuildResult?.errors, {});
      const bodies = (s.rebuildResult as unknown as { observation: { bodies: { id: string; bounds: { min: number[]; max: number[] } }[] } }).observation.bodies;
      return Object.fromEntries(bodies.map((b) => [b.id, [...b.bounds.min.slice(0, 2), ...b.bounds.max.slice(0, 2)].map((v) => Math.round(v * 100) / 100)]));
    };
    return { set, clear };
  }
  // [minX, minY, maxX, maxY] of each body: the placed boxes are 10 mm, e at y 60 and e2 at y -60; a quarter turn about z
  // takes [0, 10] in x to [-10, 0].
  const at = (x: number, turned: boolean) => {
    const xy = (y: number) => (turned ? [x - 10, y, x, y + 10] : [x, y, x + 10, y + 10]);
    return { b: [x - 5, -5, x + 5, 5], "e/block": xy(60), e: xy(60), e2: xy(-60) };
  };
  const placed = (bodies: Record<string, number[]>) => Object.fromEntries(["b", "e/block", "e", "e2"].map((id) => [id, bodies[id]]));

  const host = await session("Bind.3d.tsx");
  try {
    assert.deepEqual(placed(await host.set({ x: 0 })), at(0, false), "the placed file's two bodies are its STEP member (e/block) and its lid (e)");
    assert.deepEqual(placed(await host.set({ x: 60 })), at(60, true), "the host's bind moves and turns every placed body, the file of several bodies too");
  } finally {
    host.clear();
  }
  const plain = await session("Plain.3d.tsx");
  try {
    assert.deepEqual(placed(await plain.set({ x: 60 })), at(60, false), "a parameter moves every placed body");
    assert.deepEqual(placed(await plain.set({ qz: Math.SQRT1_2, qw: Math.SQRT1_2 })), at(60, true), "a parameter turns every placed body");
  } finally {
    plain.clear();
  }
});
