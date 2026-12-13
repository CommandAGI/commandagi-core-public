// THE LIBRARY'S MODELS, BUILT ONCE AND READ BY THE PAGE (packages/appkit/workbench/kept-builds.js). The kept-builds
// generator (./kept-builds.ts) writes each model's compact build; the page's 3D preview reads it by its document's
// digest and hands it to the store (`keptAnswer`, then `observedAnswer`). Handed over bare, every kept build was refused
// as "not a 3D build answer", and Factory C drew 29 of its 188 units (2026-11-22: the AMR, the benches and the cart were
// missing). Here the AMR's model is built as the generator builds it and read as the page reads it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { codeDocument } from "../../src/ui/model/code-document";
import { emptyThreeD } from "../../src/ui/model/code-source";
import { rollbackOf, rolledBackDocument } from "../../src/ui/model/rollback";
import { keptAnswer, observedAnswer } from "../../src/ui/store/hostBridge";
import { gatherImports } from "../../../../domain/document/code/imports";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

test("the AMR's kept build, as the generator writes it, is drawn by the page's reader", { timeout: 300_000 }, async () => {
  const { runCodeHeadless } = await import(path.join(ROOT, "packages/runtime/local-host/code.mjs"));
  const { ensureCodeSandbox } = await import(path.join(ROOT, "scripts/workbench/code-sandbox.mjs"));
  await ensureCodeSandbox();
  const file = path.join(ROOT, "working/home+user-commandagi+global/devices/amr/model.3d.tsx"), name = path.basename(file), dir = path.dirname(file);
  const refuse = async () => { throw Error("a kept build does not write"); };
  const opened = await codeDocument({
    fileName: name, read: async () => readFile(file, "utf8"), write: refuse, readFile: async (p: string) => readFile(path.join(dir, p)).catch(() => null), writeFile: refuse,
    evaluate: async (source: string) => {
      const files = await gatherImports(name, source, (p: string) => readFile(path.join(dir, p), "utf8").catch(() => null));
      return (await runCodeHeadless({ path: name, source, inputs: {}, ...(Object.keys(files).length ? { files } : {}) })).graph;
    },
    codeRun: async () => { throw Error("no code part"); }, current: () => emptyThreeD("preview"), show: () => {}, refused: () => {}, failed: () => {},
  } as never).open();
  const doc = rolledBackDocument(opened, rollbackOf(opened));
  const text = serializeDocument(doc), digest = createHash("sha256").update(text).digest("hex");
  const engine = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "kept-builds" });
  const a = await engine.handle("/v1/observe", { inputs: { doc: { id: digest, bytes: Buffer.from(text).toString("base64") } }, params: { digest, materials: [], form: "binary" } });
  assert.equal(a.status, 200);
  const kept = new Uint8Array(Buffer.from((a.body as { outputs: { build: { bytes: string } } }).outputs.build.bytes, "base64"));
  const read = await observedAnswer(keptAnswer(kept), digest);
  assert.ok(read && read.meshes.length > 0, "the AMR's kept build draws no mesh");
  assert.equal(read.observation.digest, digest);
  assert.ok(read.observation.bodies.length > 0);
  assert.equal(await observedAnswer(keptAnswer(null), digest), null, "a model the bundle kept nothing of is built by the page");
});
