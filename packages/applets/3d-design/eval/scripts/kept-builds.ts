// THE MODELS THAT SHIP, BUILT ONCE (packages/appkit/workbench/kept-builds.js). For every device of `global/devices/`
// whose model is a 3D document in code, at its definition's values and at each unit's values that a facility of
// `global/factories/` places it at, the model is run as the page runs it (3d-meshes.js `declared`, then `withInputs`),
// built by the 3D service's engine, and written as its compact build (docs/embeds.md § the build answer) under the
// SHA-256 of the document text the page's store sends its kernel (`store/document.ts`: `serializeDocument` of the
// document the store builds). The page asks for that name before its kernel builds: a document that came out other than
// here (an edit since the bundle) has another name and is built by the page, so nothing stale is drawn.
//
//   (cd packages/applets/3d-design/eval && node --import tsx scripts/kept-builds.ts --out <dist-apps>/kept-builds [--cache <dir>])
//
// `--cache`: a folder the builds are kept in between bundles (the bundle's: ~/.cache/commandagi/kept-builds): a build
// there is copied, not made again (its name is its document). Each run says what it made, copied and did not keep.
import { copyFile, mkdir, readFile, readdir, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serializeDocument } from "@commandagi/3d-core/io";
import { withInputs } from "@commandagi/3d-core/linked-assets";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { codeDocument } from "../../src/ui/model/code-document";
import { emptyThreeD } from "../../src/ui/model/code-source";
import { rollbackOf, rolledBackDocument } from "../../src/ui/model/rollback";
import { gatherImports } from "../../../../domain/document/code/imports";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const CORE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const ROOT = path.basename(CORE_ROOT) === "core" ? path.dirname(CORE_ROOT) : CORE_ROOT;
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const OUT = path.resolve(arg("--out") ?? path.join(CORE_ROOT, "packages/appkit/workbench/dist-apps/kept-builds"));
const CACHE = arg("--cache") ? path.resolve(arg("--cache")!) : null;
const { runCodeHeadless } = await import(path.join(CORE_ROOT, "packages/runtime/local-host/code.mjs"));
const { ensureCodeSandbox } = await import(path.join(ROOT, "scripts/workbench/code-sandbox.mjs"));
const { readOntology, importTextAt } = await import(path.join(CORE_ROOT, "packages/runtime/local-host/ontology.mjs"));
const { facilityUnits } = await import(path.join(ROOT, "tests/workbench/ontology-files.mjs"));
await ensureCodeSandbox();

type Inputs = Record<string, number> | null;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const exists = (p: string) => stat(p).then(() => true, () => false);

/** Each device's definition and the unit values it is placed at in a facility that ships (none: its own values). */
async function wanted(): Promise<Map<string, Map<string, Inputs>>> {
  const out = new Map<string, Map<string, Inputs>>();
  const add = (device: string, inputs: Inputs) => {
    const at = out.get(device) ?? out.set(device, new Map()).get(device)!;
    at.set(JSON.stringify(inputs ?? null), inputs && Object.keys(inputs).length ? inputs : null);
  };
  // A device whose folder has no 3D document in code has no model to keep (its definition is not read).
  for (const name of await readdir(path.join(ROOT, "working/home+user-commandagi+global/devices"))) {
    const dir = path.join(ROOT, "working/home+user-commandagi+global/devices", name), def = path.join(dir, "definition.tsx");
    if ((await exists(def)) && (await readdir(dir)).some((f) => f.endsWith(".3d.tsx"))) add(path.relative(ROOT, def), null);
  }
  for (const name of await readdir(path.join(ROOT, "working/home+user-commandagi+global/factories"))) {
    const facility = path.join(ROOT, "working/home+user-commandagi+global/factories", name, `${name}.3d.tsx`);
    if (!(await exists(facility))) continue;
    const units = await facilityUnits(facility, ROOT).catch((e: Error) => { console.warn(`[kept-builds] ${name}: its units do not read: ${e.message}`); return []; });
    for (const u of units as { device: string; inputs?: Inputs }[]) if (out.has(u.device)) add(u.device, u.inputs ?? null);
  }
  return out;
}

/** The document the page's store builds of the model at `file`, run at `inputs` (3d-meshes.js `declared`, 3d-preview.js `preview`). */
async function documentOf(file: string, inputs: Inputs) {
  const name = path.basename(file), dir = path.dirname(file);
  const readText = (p: string) => readFile(path.join(dir, p), "utf8").catch(() => null);
  const refuse = async () => { throw Error("a kept build does not write"); };
  const doc = await codeDocument({
    fileName: name, read: async () => readFile(file, "utf8"), write: refuse, readFile: async (p: string) => readFile(path.join(dir, p)).catch(() => null), writeFile: refuse,
    evaluate: async (source: string) => {
      const files = await gatherImports(name, source, readText);
      return (await runCodeHeadless({ path: name, source, inputs: inputs ?? {}, ...(Object.keys(files).length ? { files } : {}) })).graph;
    },
    codeRun: async () => { throw Error("a kept build runs no code part"); }, current: () => emptyThreeD("preview"), show: () => {}, refused: () => {}, failed: () => {},
  } as never).open();
  const placed = inputs ? withInputs(doc, inputs) : doc;
  return rolledBackDocument(placed, rollbackOf(placed));
}

await mkdir(OUT, { recursive: true });
if (CACHE) await mkdir(CACHE, { recursive: true });
// A kernel that trapped (its memory full: a 503 that asks for a restart) answers no more: the next model gets a fresh one.
const freshEngine = async () => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "kept-builds" });
let engine = await freshEngine();
let made = 0, kept = 0, skipped = 0, placing = 0;
const t0 = Date.now();
for (const [device, values] of await wanted()) {
  const defPath = path.join(ROOT, device);
  for (const inputs of values.values()) {
    let t: { model?: { file?: string; inputs?: Inputs } } | null;
    try {
      t = await readOntology(defPath, await readFile(defPath, "utf8"), importTextAt(defPath), { inputs });
    } catch (e) {
      console.warn(`[kept-builds] ${device} at ${JSON.stringify(inputs)}: ${(e as Error).message}`);
      skipped++;
      continue;
    }
    const model = t?.model?.file;
    if (!model || !/\.3d\.tsx$/.test(model)) continue;
    const file = path.resolve(path.dirname(defPath), model), modelInputs = t?.model?.inputs ?? inputs;
    try {
      const doc = await documentOf(file, modelInputs);
      // A model that places files is built by the page with them: its build is not kept here.
      if (Object.values(doc.features ?? {}).some((f) => (f as { type?: string }).type === "externalPart")) { placing++; continue; }
      const text = serializeDocument(doc), digest = sha256(text), out = path.join(OUT, `${digest}.bin`);
      if (await exists(out)) { kept++; continue; }
      if (CACHE && (await exists(path.join(CACHE, `${digest}.bin`)))) {
        await copyFile(path.join(CACHE, `${digest}.bin`), out);
        kept++;
        continue;
      }
      const ask = () => engine.handle("/v1/observe", { inputs: { doc: { id: digest, bytes: Buffer.from(text).toString("base64") } }, params: { digest, materials: [], form: "binary" } });
      let a = await ask();
      if (a.status === 503) {
        engine = await freshEngine();
        a = await ask();
      }
      const build = (a.body as { outputs?: { build?: { bytes?: string } } }).outputs?.build?.bytes;
      if (a.status !== 200 || !build) { console.warn(`[kept-builds] ${path.relative(ROOT, file)} at ${JSON.stringify(modelInputs)}: ${a.status}`); skipped++; continue; }
      await writeFile(out, Buffer.from(build, "base64"));
      if (CACHE) await copyFile(out, path.join(CACHE, `${digest}.bin`));
      made++;
    } catch (e) {
      console.warn(`[kept-builds] ${path.relative(ROOT, file)} at ${JSON.stringify(modelInputs)}: ${(e as Error).message}`);
      skipped++;
    }
  }
}
console.log(`kept builds: ${made} made, ${kept} kept before, ${placing} placing files (the page builds them), ${skipped} not kept, in ${((Date.now() - t0) / 1000).toFixed(0)} s → ${path.relative(ROOT, OUT)}`);
process.exit(0);
