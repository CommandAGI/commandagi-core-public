// A HOST CODE PART, END TO END (docs/code-sandbox.md § a host code part): exocortex's case. `Order.3d.tsx` takes three head
// measurements as parameters, and `exo/order_shell.py` (standard library only) writes the shell as a STEP file and a fit
// report as JSON. The local host runs the program with the folder's own Python (a `.venv` made here) under a code grant
// (local-host/host-code.mjs); the editor's own session loop opens the file, puts the STEP in as a body the kernel builds
// (OCCT, the 3D service's binary) and binds the board's height to the report. A parameter edit is written into the file
// and runs the program again; the same inputs again are the host's cache; a caller of another account, a principal with
// no grant and an undeclared secret are refused; a program that hangs is stopped with every process it started; a page
// with no host shows the folder's last result, said so. The host's answer names a STEP output by reference (address, size,
// SHA-256), and the editor reads it as a placed file: a patterned STEP of more than 30 MB goes from the run to the kernel
// with no string made of it. A program that exits non-zero leaves its exit code and stderr on the code part, which keeps
// its last good body and says so.
//
// Run:  cd packages/applets/3d-design && timeout 900 node --import tsx --test src/ui/model/host-code.test.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExternalPartRef, Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { closeLanguages, runCode, skipRust } from "@commandagi/document/code/languages.test-util";
import { createDocumentStore } from "../store/document";
import { createThreeDPartHostBridge } from "../store/hostBridge";
import { codeDocument } from "./code-document";
import { expandPartCode, hostCodeFailures, withCodeInputs, withHostDoor, type HostCodeDoor, type HostDeclaredBy } from "./code-parts";
import { documentOfGraph, threeDMeaning } from "./code-source";
import { resolveLinkedModel } from "./linkedAsset";
import { linkedPartSource } from "./linkedPartSource";
import { filePlacements, loadPlacedFiles } from "./nested-parts";
import { rebuild, type LoadedPart } from "./rebuild";
import { OccApiImpl } from "../kernel/occ/impl";
import { loadOcct } from "../../../eval/src/occ";
// @ts-expect-error the local host is plain JavaScript
import { runHostCode } from "../../../../../runtime/local-host/host-code.mjs";
// @ts-expect-error the local host is plain JavaScript
import { addGrant, grantsPath } from "../../../../../runtime/local-host/grants.mjs";
// @ts-expect-error the local host is plain JavaScript
import { createMounts } from "../../../../../runtime/local-host/mounts.mjs";
// @ts-expect-error the local host is plain JavaScript
import { createHere } from "../../../../../runtime/local-host/here.mjs";
// @ts-expect-error the local host is plain JavaScript
import { setSecret, secretsPath } from "../../../../../runtime/local-host/secrets.mjs";

const FIXTURE = fileURLToPath(new URL("../../../../../../tests/workbench/fixtures/host-code/", import.meta.url));
const HOST = "bench";
const ADA = { principal: "person:ada", account: null };
let tmp = "", user = "", folder = "", here: unknown = null;
const DOC = `local://${HOST}/home/orders/ada/Order.3d.tsx`;

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "hpc-host-code-"));
  user = path.join(tmp, "user");
  const home = path.join(tmp, "home");
  folder = path.join(home, "orders", "ada");
  await mkdir(user, { recursive: true });
  await cp(FIXTURE, folder, { recursive: true });
  // The folder's own Python: a .venv of the standard library, as `python -m venv .venv` makes it.
  execFileSync("python3", ["-m", "venv", "--without-pip", path.join(folder, ".venv")]);
  for (const d of ["global", "examples"]) await mkdir(path.join(tmp, d), { recursive: true });
  here = createHere({ mounts: createMounts({ hostId: HOST, home, user, global: path.join(tmp, "global"), examples: path.join(tmp, "examples") }), user });
  await addGrant(grantsPath(user), { principal: ADA.principal, grantedBy: "account:ada", folder: `local://${HOST}/home/orders/ada`, code: ["python"], issue: false });
});
after(async () => {
  await closeLanguages();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const door = (who: object, extra: { document?: string } = {}): HostCodeDoor => ({
  run: (code) => runHostCode({ here, userDir: user, who, document: extra.document ?? DOC, code }),
  read: (p) => readFile(path.join(folder, p)).catch(() => null),
});
const noSandbox = async () => {
  throw new Error("Order.3d.tsx has no sandbox code part");
};
const runs = async () => (await readFile(path.join(user, "code-runs.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
const declared = async (text: string) => documentOfGraph((await runCode("Order.3d.tsx", text)).graph);

/** The folder's files as the page reads them: by path from the document's folder, as bytes. */
const readSibling = async (p: string) => {
  const b = await readFile(path.join(folder, p)).catch(() => null);
  return b ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : null;
};
/** The files `doc` places, loaded as the editor loads every `<externalPart>` (`nested-parts.ts`, `linkedAsset.ts`). */
async function placedParts(doc: ThreeDDocument): Promise<Map<string, LoadedPart>> {
  const { part, loaded } = await loadPlacedFiles(filePlacements(doc), {
    cached: () => undefined,
    open: async (ref) => {
      const bytes = await readSibling(ref.path ?? ref.fileName ?? "");
      if (!bytes) throw new Error(`${ref.path} cannot be read`);
      return resolveLinkedModel(bytes, ref);
    },
  });
  for (const [id, got] of part) if ("error" in got) throw new Error(`${id}: ${got.error.message}`);
  return loaded;
}
/** The editor's store with a part host that reads the folder (the page's `linkedPartSource`). */
function editorStore() {
  const bridge = createThreeDPartHostBridge();
  bridge.set({ resolvePart: linkedPartSource({ readSibling }).resolvePart } as never);
  return createDocumentStore(bridge);
}

let occ: OccApiImpl | null = null;
/** The bodies the kernel builds of `doc` (its placed files from `parts`, else loaded): each body's volume, by its features. */
async function built(doc: ThreeDDocument, parts?: ReadonlyMap<string, LoadedPart>) {
  occ ??= new OccApiImpl(await loadOcct());
  const result = rebuild(doc, { occ, gcs: null } as never, (parts ?? (await placedParts(doc))) as Map<string, LoadedPart>);
  assert.deepEqual(result.errors, {}, "the kernel builds every feature");
  return {
    doc: result.doc,
    bodies: result.bodies.map((b) => ({ features: b.featureIds, volume: occ!.getVolume(b.shape) })),
  };
}
const shellOf = (b: Awaited<ReturnType<typeof built>>) => b.bodies.find((x) => x.features.includes("shell"))!;

test("the editor opens Order.3d.tsx: the host runs the folder's Python, the STEP is the shell body, the fit report sets the board; an edit of a measurement is written into the file and runs it again; the same measurements again are the cache", { timeout: 600000 }, async () => {
  let text = await readFile(path.join(folder, "Order.3d.tsx"), "utf8");
  const store = editorStore();
  const code = codeDocument({
    fileName: "Order.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t) => (await runCode("Order.3d.tsx", t)).graph,
    codeRun: withHostDoor(noSandbox, door(ADA)),
    current: () => store.getState().doc,
    show: (doc, clear) => store.getState().showDeclared(doc, clear),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  store.setState({ doc: await code.open() });
  store.setState({ codeSource: { refuse: code.refuse, write: code.write } });

  const shell = () => store.getState().doc.features.shell as ExternalPartRef & { declaredBy: HostDeclaredBy };
  assert.deepEqual([shell().type, shell().path, shell().importer], ["externalPart", "out/shell.step", "step"], "the code part's STEP output stands in its place, under its id, as a placed STEP file");
  assert.equal(shell().declaredBy.source, "exo/order_shell.py");
  assert.equal(shell().declaredBy.hostRun?.cached, false);
  assert.equal(shell().declaredBy.hostRun?.last, false);
  assert.deepEqual(shell().declaredBy.hostRun?.json, { "out/fit.json": { board: { z: 91.718 } } }, "the document carries only the values bind reads");
  const fit = JSON.parse(await readFile(path.join(folder, "out/fit.json"), "utf8"));
  assert.deepEqual(fit.shell_mm, [212, 170, 90.718], "the host wrote the outputs into the folder at their paths");

  // The editor reads the placed STEP as it reads any placed file (`loadParts`), and the kernel builds it.
  const parts = async () => {
    await store.getState().loadParts();
    assert.deepEqual(store.getState().partLoadIssues, {});
    return store.getState().partGeomCache;
  };
  const first = await built(store.getState().doc, await parts());
  assert.ok(Math.abs(shellOf(first).volume - 212 * 170 * 90.718318) < 1, `the kernel imports the STEP as the shell's solid (${shellOf(first).volume} mm³)`);
  const board = first.doc.features.board as Extract<Feature, { type: "box" }>;
  assert.equal(board.center[2], 91.718, "the fit report's board.z sets the board's height");

  // A measurement changed in the editor: written into the file, the file runs, the host runs the program again.
  store.getState().setParameterValue("circumference", 600);
  await code.flush();
  assert.match(text, /name="circumference" value=\{600\}/, "the file says the new measurement");
  assert.equal(shell().declaredBy.hostRun?.cached, false, "new inputs run the program");
  // The program wrote out/shell.step again: the store drops the geometry it read before and reads the new bytes.
  const second = await built(store.getState().doc, await parts());
  const crown = 300 / Math.PI;
  assert.ok(Math.abs(shellOf(second).volume - 212 * 170 * crown) < 1, `the shell follows the circumference (${shellOf(second).volume} mm³)`);
  assert.ok(Math.abs((second.doc.features.board as Extract<Feature, { type: "box" }>).center[2] - (Math.round((crown + 1) * 1000) / 1000)) < 1e-9);

  // Back to 570: the same script, inputs and declared reads are answered from the cache, without a run.
  store.getState().setParameterValue("circumference", 570);
  await code.flush();
  assert.equal(shell().declaredBy.hostRun?.cached, true, "the second run of the same inputs is a cache hit");
  assert.ok(Math.abs(shellOf(await built(store.getState().doc, await parts())).volume - shellOf(first).volume) < 1e-6);
  assert.equal(JSON.parse(await readFile(path.join(folder, "out/fit.json"), "utf8")).shell_mm[2], 90.718, "a cache hit writes its outputs back into the folder");

  // Each act is recorded with its principal before it ran (or was answered from the cache).
  const acts = await runs();
  assert.deepEqual(acts.map((a) => [a.by, a.cached, a.inputs.circumference]), [["person:ada", false, 570], ["person:ada", false, 600], ["person:ada", true, 570]]);
  assert.ok(acts.every((a) => a.grant.startsWith("g-") && a.script === `local://${HOST}/home/orders/ada/exo/order_shell.py`));

  // A declared read is part of the key: a changed clearance runs the program again.
  await writeFile(path.join(folder, "exo/clearance.json"), JSON.stringify({ clearance_mm: 5, wall_mm: 3 }));
  const again = await expandPartCode(await declared(text), withHostDoor(noSandbox, door(ADA)));
  assert.equal((again.doc.features.shell as Feature & { declaredBy: HostDeclaredBy }).declaredBy.hostRun?.cached, false);
  await writeFile(path.join(folder, "exo/clearance.json"), JSON.stringify({ clearance_mm: 4, wall_mm: 3 }));
});

test("a host code part is refused for a caller of another account, for a principal with no grant, for a document outside the grant's folder, and for a secret the grant does not name", { timeout: 300000 }, async () => {
  const doc = await declared(await readFile(path.join(folder, "Order.3d.tsx"), "utf8"));
  const errorOf = async (who: object, d = doc, extra = {}) => {
    const { doc: out, errors } = await expandPartCode(d, withHostDoor(noSandbox, door(who, extra)));
    assert.equal(out.features.shell!.type, "code", "a refused part declares nothing");
    return errors.shell ?? "";
  };
  const before = (await runs()).length;
  assert.match(await errorOf({ principal: "person:ada", account: "acct:user:mallory" }), /person:ada holds no code grant from acct:user:mallory/);
  assert.match(await errorOf({ principal: "agent:stranger", account: null }), /agent:stranger holds no code grant .*commandagi grant add --principal agent:stranger --folder local:\/\/bench\/home\/orders\/ada\/exo --code python/);
  // The grant names orders/ada: the same program named by a document in orders/ (its outputs land there) is outside it.
  assert.match(await errorOf(ADA, doc, { document: `local://${HOST}/home/orders/Order.3d.tsx` }), /person:ada holds no code grant to run local:\/\/bench\/home\/orders\/exo\/order_shell\.py/);
  const secret = structuredClone(doc);
  (secret.features.shell as Extract<Feature, { type: "code" }>).host!.secrets = ["EXO_TOKEN"];
  assert.match(await errorOf(ADA, secret), /does not name the secrets EXO_TOKEN/);
  assert.equal((await runs()).length, before, "a refused run is not started and records nothing");
});

test("the element is the SDK's in all three languages: Order.3d.py and Order.3d.rs declare the document Order.3d.tsx declares", { timeout: 600000 }, async (t) => {
  const tsx = threeDMeaning(await declared(await readFile(path.join(folder, "Order.3d.tsx"), "utf8")));
  const py = documentOfGraph((await runCode("Order.3d.py", await readFile(path.join(folder, "Order.3d.py"), "utf8"))).graph);
  assert.equal(threeDMeaning(py), tsx);
  if (skipRust) return t.skip(skipRust);
  const rs = documentOfGraph((await runCode("Order.3d.rs", await readFile(path.join(folder, "Order.3d.rs"), "utf8"))).graph);
  assert.equal(threeDMeaning(rs), tsx);
});

test("a program sees only the secrets it declares and its grant names; one that runs past its timeout is stopped with every process it started", { timeout: 300000 }, async () => {
  const exo = path.join(folder, "exo");
  await writeFile(path.join(exo, "env.py"), [
    "import json, os, pathlib, sys",
    "r = json.load(sys.stdin)",
    "out = pathlib.Path(r['outputDir'])",
    "(out / 'env.json').write_text(json.dumps({k: os.environ.get(k) for k in ('EXO_TOKEN', 'HPC_HOST_ONLY')}))",
    "",
  ].join("\n"));
  await setSecret(secretsPath(user), "EXO_TOKEN", "t0k3n");
  process.env.HPC_HOST_ONLY = "the host's own";
  try {
    await addGrant(grantsPath(user), { principal: "agent:shell", grantedBy: "account:ada", folder: `local://${HOST}/home/orders/ada`, code: ["python"], secrets: ["EXO_TOKEN"], issue: false });
    const r = await runHostCode({ here, userDir: user, who: { principal: "agent:shell", account: null }, document: DOC, code: { source: "exo/env.py", host: { outputs: ["env.json"], secrets: ["EXO_TOKEN"] } } });
    assert.deepEqual(r.outputs["env.json"].value, { EXO_TOKEN: "t0k3n", HPC_HOST_ONLY: null }, "the declared secret reaches it, and nothing else of the host's environment");
  } finally {
    delete process.env.HPC_HOST_ONLY;
  }

  // A program that starts a child and hangs: the timeout kills the whole group, the child too.
  await writeFile(path.join(exo, "hang.py"), [
    "import json, pathlib, subprocess, sys, time",
    "r = json.load(sys.stdin)",
    "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])",
    `pathlib.Path(${JSON.stringify(path.join(tmp, "hpc-child.pid"))}).write_text(str(child.pid))`,
    "time.sleep(600)",
    "",
  ].join("\n"));
  await assert.rejects(runHostCode({ here, userDir: user, who: ADA, document: DOC, code: { source: "exo/hang.py", host: { outputs: ["never.json"], timeout: 2 } } }), (e: Error & { status?: number }) => e.status === 504 && /ran past its 2 s and was stopped, with every process it started/.test(e.message));
  const pid = Number(await readFile(path.join(tmp, "hpc-child.pid"), "utf8"));
  // SIGKILL is delivered asynchronously, and a killed process whose parent died too stays a zombie until init reaps it:
  // kill(pid, 0) succeeds on both (2026-11-08: 21 of 60 children read so at the instant the host's call returned;
  // the gate under load failed here). A zombie or a gone process cannot run. So wait by condition, and fail
  // by name with the state the child was left in.
  const stateOf = async () => {
    try {
      process.kill(pid, 0);
    } catch {
      return "gone";
    }
    try {
      return (await readFile(`/proc/${pid}/stat`, "utf8")).replace(/^.*\) /, "")[0];
    } catch {
      return "alive"; // no /proc (macOS): only kill(pid, 0) can tell, and it waits for the reaper
    }
  };
  const deadline = Date.now() + 30000;
  let state = await stateOf();
  while (state !== "gone" && state !== "Z" && state !== "X" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    state = await stateOf();
  }
  assert.ok(state === "gone" || state === "Z" || state === "X", `the program's child was stopped with it (pid ${pid} was still in state ${state} 30 s after the host's timeout)`);
});

test("a document in a subfolder names the program and the files above it with ..; a path out of the grant's folder is refused; a module the program imports is part of its cache", { timeout: 300000 }, async () => {
  const exo = path.join(folder, "exo");
  await writeFile(path.join(exo, "scale.py"), "FACTOR = 2\n");
  await writeFile(path.join(exo, "scaled.py"), [
    "import json, pathlib, sys",
    "import scale",
    "r = json.load(sys.stdin)",
    "wall = json.loads(pathlib.Path(__file__).with_name('clearance.json').read_text())['wall_mm']",
    "out = pathlib.Path(r['outputDir']) / '../out/scaled.json'",
    "out.parent.mkdir(parents=True, exist_ok=True)",
    "out.write_text(json.dumps({'v': r['inputs']['x'] * scale.FACTOR, 'wall': wall}))",
    "",
  ].join("\n"));
  const sub = `local://${HOST}/home/orders/ada/sub/Part.3d.tsx`;
  const code = (host: object) => ({ source: "../exo/scaled.py", inputs: { x: 5 }, host: { outputs: ["../out/scaled.json"], reads: ["../exo/clearance.json"], ...host } });
  const run = (host: object = {}) => runHostCode({ here, userDir: user, who: ADA, document: sub, code: code(host) });

  const first = await run();
  assert.deepEqual([first.cached, first.outputs["../out/scaled.json"].value], [false, { v: 10, wall: 3 }]);
  assert.deepEqual(JSON.parse(await readFile(path.join(folder, "out/scaled.json"), "utf8")), { v: 10, wall: 3 }, "the output is written at its path above the document");
  assert.equal((await run()).cached, true);
  // scale.py is no declared read: the run recorded it as a module it imported, so a change of it runs the program again.
  await writeFile(path.join(exo, "scale.py"), "FACTOR = 3\n");
  const again = await run();
  assert.deepEqual([again.cached, again.outputs["../out/scaled.json"].value], [false, { v: 15, wall: 3 }]);
  assert.equal((await run()).cached, true);

  // The grant names orders/ada: an output, a read or a program that climbs out of it is refused, and nothing runs.
  const before = (await runs()).length;
  await assert.rejects(run({ outputs: ["../../escape.json"] }), (e: Error & { status?: number }) => e.status === 403 && /holds no code grant/.test(e.message));
  await assert.rejects(run({ reads: ["../../../ada-secrets.json"] }), (e: Error & { status?: number }) => e.status === 403 && /holds no code grant/.test(e.message));
  await assert.rejects(runHostCode({ here, userDir: user, who: ADA, document: sub, code: { ...code({}), source: "../../shared.py" } }), (e: Error & { status?: number }) => e.status === 403);
  await assert.rejects(run({ reads: ["../../../../../../../../x.json"] }), (e: Error & { status?: number }) => e.status === 422 && /climbs above the root/.test(e.message));
  assert.equal((await runs()).length, before, "a refused run is not started and records nothing");
});

test("with no host (the hosted site, the phone), a host code part shows the folder's last result, labelled; with none there it says it needs a host", { timeout: 300000 }, async () => {
  const doc = await declared(await readFile(path.join(folder, "Order.3d.tsx"), "utf8"));
  const read = (p: string) => readFile(path.join(folder, p)).catch(() => null);
  const shown = await expandPartCode(doc, withHostDoor(noSandbox, { read }));
  const block = shown.doc.features.shell as ExternalPartRef & { declaredBy: HostDeclaredBy };
  assert.deepEqual([block.type, block.path], ["externalPart", "out/shell.step"], "the same placed file a host's run names");
  assert.equal(block.declaredBy.hostRun?.last, true, "it is the last result the folder holds, and says so");
  const last = await built(shown.doc);
  assert.equal(last.doc.features.board?.type, "box");
  assert.ok(shellOf(last).volume > 0, "the folder's last STEP is read and built as the shell");
  // A drive that says a file's version answers whether the STEP is there without reading it.
  const versioned = await expandPartCode(doc, withHostDoor(noSandbox, { version: (p) => (p === "out/shell.step" ? "1:1" : null), read: (p) => (p.endsWith(".json") ? read(p) : assert.fail(`${p} was read`)) }));
  assert.deepEqual(versioned.errors, {});

  const none = await expandPartCode(doc, withHostDoor(noSandbox, { read: async () => null }));
  assert.match(none.errors.shell ?? "", /exo\/order_shell\.py is not run on this page, and out\/shell\.step holds no last result here/);
});

const BIND_FIXTURE = fileURLToPath(new URL("../../../../../../tests/workbench/fixtures/host-code-bind/", import.meta.url));
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("the host names a STEP output by reference, and a 30 MB output is read from the drive and imported as bytes: no string of it is made on the way", { timeout: 900000 }, async () => {
  occ ??= new OccApiImpl(await loadOcct());
  // A fixture's solid, patterned: block.step (a 10 mm cube) in a grid, exported as one STEP file of at least 30 MB.
  const [cube] = occ.importSTEP(await readFile(path.join(BIND_FIXTURE, "block.step"), "utf8"));
  const cubeVolume = occ.getVolume(cube!);
  const grid = (n: number) => occ!.exportSTEP([occ!.makeCompound(Array.from({ length: n }, (_, i) => occ!.translate(cube!, [(i % 50) * 20, Math.floor(i / 50) * 20, 0])))])!;
  const copies = Math.ceil((31 * 1024 * 1024) / (grid(20).length / 20));
  let step: string | null = grid(copies);
  const patterned = path.join(folder, "exo/hls-pattern.step");
  await writeFile(patterned, step);
  step = null;
  const size = (await readFile(patterned)).length;
  assert.ok(size >= 30 * 1024 * 1024, `the patterned STEP is ${size} bytes`);
  await writeFile(path.join(folder, "exo/hls_pattern.py"), [
    "import json, pathlib, shutil, sys",
    "r = json.load(sys.stdin)",
    "out = pathlib.Path(r['outputDir']) / 'out'",
    "out.mkdir(parents=True, exist_ok=True)",
    "shutil.copyfile(pathlib.Path(__file__).parent / 'hls-pattern.step', out / 'pattern.step')",
    "",
  ].join("\n"));
  const text = `export default () => (
  <part name="Pattern">
    <code id="grid" name="Grid" source="exo/hls_pattern.py" host={{ outputs: ["out/pattern.step"], reads: ["exo/hls-pattern.step"] }} />
  </part>
);`;
  const doc = documentOfGraph((await runCode("Pattern.3d.tsx", text)).graph);
  let answer: unknown = null;
  const document = `local://${HOST}/home/orders/ada/Pattern.3d.tsx`;
  const run: HostCodeDoor = { run: async (code) => (answer = await runHostCode({ here, userDir: user, who: ADA, document, code })) };

  // Every decode of bytes to a string on the way from the run to the built body, by its size.
  const decode = TextDecoder.prototype.decode, toString = Buffer.prototype.toString;
  let largest = 0;
  TextDecoder.prototype.decode = function (this: TextDecoder, input?: AllowSharedBufferSource, options?: TextDecodeOptions) {
    largest = Math.max(largest, input?.byteLength ?? 0);
    return decode.call(this, input, options);
  };
  Buffer.prototype.toString = function (this: Buffer, ...args: unknown[]) {
    largest = Math.max(largest, this.length);
    return (toString as (...a: unknown[]) => string).apply(this, args);
  } as typeof toString;
  let body: Awaited<ReturnType<typeof built>> | null = null;
  const store = editorStore();
  try {
    const { doc: shown, errors } = await expandPartCode(doc, withHostDoor(noSandbox, run));
    assert.deepEqual(errors, {});
    store.setState({ doc: shown });
    await store.getState().loadParts();
    assert.deepEqual(store.getState().partLoadIssues, {});
    body = await built(shown, store.getState().partGeomCache);
  } finally {
    TextDecoder.prototype.decode = decode;
    Buffer.prototype.toString = toString;
  }
  // The largest decode left is the kernel's own BRep text of the solids it read (a sixth of the STEP's size): no string of
  // the STEP file itself was made, in the answer, the load or the import.
  assert.ok(largest < size / 2, `nothing decoded the ${size}-byte STEP into a string (the largest decode was ${largest} bytes)`);

  // The answer names the output: its path, its address, its size and its hash, and carries none of its text.
  const out = (answer as unknown as { outputs: Record<string, Record<string, unknown>> }).outputs["out/pattern.step"]!;
  const written = await readFile(path.join(folder, "out/pattern.step"));
  assert.deepEqual(out, { format: "step", path: "out/pattern.step", address: `local://${HOST}/home/orders/ada/out/pattern.step`, size: written.length, sha256: sha256(written) });
  assert.ok(JSON.stringify(answer).length < 4096, "the answer is a few hundred bytes, whatever the output's size");

  const placed = store.getState().doc.features.grid as ExternalPartRef & { declaredBy: HostDeclaredBy };
  assert.deepEqual(placed.declaredBy.hostRun?.outputs, { "out/pattern.step": { size: written.length, sha256: sha256(written) } });
  const loaded = store.getState().partGeomCache.get(linkedModelCacheKey(placed));
  assert.ok(loaded?.kind === "solid" && loaded.data instanceof Uint8Array && loaded.data.byteLength === written.length, "the placed file is held as its bytes");
  const grid0 = body!.bodies.find((b) => b.features.includes("grid"))!;
  assert.ok(Math.abs(grid0.volume - copies * cubeVolume) < 1e-6 * copies * cubeVolume, `the kernel imports every one of the ${copies} solids (${grid0.volume} mm³)`);
});

test("a program that fails: its exit code and stderr reach the code part, which keeps its last good result and says so; with none, the part's error says why", { timeout: 300000 }, async () => {
  await cp(path.join(BIND_FIXTURE, "block.step"), path.join(folder, "exo/hls-block.step"));
  await writeFile(path.join(folder, "exo/hls_fail.py"), [
    "import json, pathlib, shutil, sys",
    "r = json.load(sys.stdin)",
    "if r['inputs'].get('fail'):",
    "    sys.stderr.write('Traceback (most recent call last):\\nValueError: the solver found no shell for these measurements\\n')",
    "    sys.exit(3)",
    "out = pathlib.Path(r['outputDir']) / 'out'",
    "out.mkdir(parents=True, exist_ok=True)",
    "shutil.copyfile(pathlib.Path(__file__).parent / 'hls-block.step', out / 'fail.step')",
    "",
  ].join("\n"));
  let text = `export default () => (
  <part name="Fail">
    <parameter name="fail" value={0} bindings={[{ target: "p", field: "inputs.fail" }]} />
    <code id="p" name="P" source="exo/hls_fail.py" host={{ outputs: ["out/fail.step"] }} />
  </part>
);`;
  const document = `local://${HOST}/home/orders/ada/Fail.3d.tsx`;
  const run = withHostDoor(noSandbox, door(ADA, { document }));
  const store = editorStore();
  const code = codeDocument({
    fileName: "Fail.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t) => (await runCode("Fail.3d.tsx", t)).graph,
    codeRun: run,
    current: () => store.getState().doc,
    show: (doc, clear) => store.getState().showDeclared(doc, clear),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  store.setState({ doc: await code.open() });
  store.setState({ codeSource: { refuse: code.refuse, write: code.write } });
  const p = () => store.getState().doc.features.p as ExternalPartRef & { declaredBy: HostDeclaredBy };
  assert.equal(p().type, "externalPart");
  assert.deepEqual(hostCodeFailures(store.getState().doc), []);

  // The value that makes the program fail: the host answers 422 with its exit code and the tail of its stderr.
  store.getState().setParameterValue("fail", 1);
  await code.flush();
  assert.match(text, /name="fail" value=\{1\}/);
  assert.equal(p().type, "externalPart", "the last good body is still shown");
  const failure = p().declaredBy.hostRun?.failed;
  assert.equal(failure?.exitCode, 3);
  assert.match(failure?.stderr ?? "", /ValueError: the solver found no shell for these measurements/);
  assert.match(failure?.message ?? "", /exo\/hls_fail\.py exited with 3/);
  assert.deepEqual(hostCodeFailures(store.getState().doc).map((f) => [f.id, f.kept, f.failure.exitCode]), [["p", true, 3]], "the viewport and the parameters panel show the failure, and that the body is the last good one");
  assert.ok((await built(store.getState().doc)).bodies.some((b) => b.features.includes("p")), "the last good body still builds");

  // The store's own door (`setCodeInputs`) keeps it the same way.
  const again = await withCodeInputs(store.getState().doc, "p", { fail: 1 }, run);
  assert.match(again.errors.p ?? "", /exited with 3/);
  assert.equal(hostCodeFailures(again.doc)[0]?.kept, true);

  // Opened afresh with the failing value there is no good result to keep: the code part's error is the program's words.
  const fresh = await expandPartCode(documentOfGraph((await runCode("Fail.3d.tsx", text)).graph), run);
  assert.equal(fresh.doc.features.p!.type, "code");
  assert.match(fresh.doc.features.p!.error ?? "", /exited with 3: Traceback \(most recent call last\):\nValueError: the solver found no shell/);
  assert.deepEqual(hostCodeFailures(fresh.doc).map((f) => [f.id, f.kept]), [["p", false]]);

  // Back to a value that runs: the failure is gone.
  store.getState().setParameterValue("fail", 0);
  await code.flush();
  assert.equal(p().declaredBy.hostRun?.failed, undefined);
  assert.equal(p().declaredBy.hostRun?.cached, true);
  assert.deepEqual(hostCodeFailures(store.getState().doc), []);
});
