// THE STUDY MODE'S ARM-DESIGN SWEEP RANKS AS `commandagi study run` DOES — the shipped example (working/home+user-commandagi+examples/arm-design: 18
// variants, the five bodies of the chain read from their parts) run both ways on the same files: the command line with
// the local 3D service, and the study mode's Run without a browser: its sweep worker (./arm-design-sweep.ts, served in a
// worker thread as ./arm-design-worker.ts serves it in the page), each link built by the page's 3D kernel
// (eval/src/engine.ts, the engine the page's kernel worker runs, in a thread of its own) through the mode's reader, the
// run written through the mode's sink. The two runs' evidence is equal: the ranking, every variant's scores and criteria, every link's body, the
// checks (`assumptions` passes: the bodies are read from CAD) and the best variant stepped in the engine. While the
// worker scores and the kernel builds, the page's thread answers: its clock never stops for 250 ms.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/study/arm-design-sweep.test.ts
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Worker } from "node:worker_threads";
import { closeLanguages, repo, runCode } from "@commandagi/document/code/languages.test-util";
import { runCodeDocument } from "@commandagi/document/code/documents";
import { armMachineText, cadLinks } from "@commandagi/world/arm-design.js";
import { kernelFile } from "@commandagi/world/kernels.js";
import { materialsAlong } from "@commandagi/world/materials.js";
import { fabCode } from "../fab/code";
import { emptyStudy, parseStudy } from "./model";
import { pageLinkReader, sweepInWorker, type FromWorker, type SweepPort, type ToWorker } from "./arm-design-sweep";
import { studySink } from "./sink";

after(closeLanguages);

const FILE = "Reach.study.tsx";
const DEFINITION = "devices/so101-reach/definition.tsx";
const SHIPPED = "cloud://home/user-commandagi/global/materials/engineering.csv";
const at = (rel: string) => new URL(rel, import.meta.url).href;
const local = async <T>(rel: string) => (await import(at(`../../../../runtime/local-host/${rel}`))) as T;
const run = async (input: { path: string; source: string; inputs: Record<string, unknown> }) => runCode(input.path, input.source, input.inputs);
type ThreeD = { close(): void };
const { threeDInstalled, threeDServiceDir, createThreeDService } = await local<{ threeDInstalled(dir: string): boolean; threeDServiceDir(root: string): string; createThreeDService(o: { root: string }): ThreeD }>("threed.mjs");
const root = repo("");
const noService = threeDInstalled(threeDServiceDir(root)) ? false : "the local 3D design service is not installed (pnpm commandagi threed install)";

/**
 * The page's 3D kernel: the engine the page's kernel worker runs (eval/src/engine.ts), in a thread of its own as in the
 * page, on the same occt-wasm binary as the service. → { observe(docText, params) → the result, close() }.
 */
async function pageKernel() {
  const thread = new Worker(new URL("../../eval/scripts/engine-thread.ts", import.meta.url), { execArgv: ["--import", "tsx"], env: { ...process.env, TSX_TSCONFIG_PATH: repo("packages/applets/3d-design/eval/tsconfig.json") } });
  const asked = new Map<number, (a: { status: number; body: Record<string, unknown> }) => void>();
  let n = 0;
  await new Promise<void>((resolve, reject) => {
    thread.once("error", reject);
    thread.on("message", (m: { ready?: boolean; id: number; status: number; body: Record<string, unknown> }) => (m.ready ? resolve() : asked.get(m.id)?.(m)));
  });
  return {
    observe: async (docText: string, params: Record<string, unknown>) => {
      const id = ++n, request = { inputs: { doc: await kernelFile(docText) }, params };
      const answer = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
        asked.set(id, resolve);
        thread.postMessage({ id, path: "/v1/observe", request });
      });
      asked.delete(id);
      assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 500));
      return answer.body.result;
    },
    close: () => thread.terminate(),
  };
}

test("the study mode's Run, in its worker with the page's 3D kernel, ranks the example's 18 variants as commandagi study run does, score for score, and the page's thread answers while it scores", { timeout: 900000, skip: noService }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "arm-design-page-"));
  const service = createThreeDService({ root });
  const worker = new Worker(new URL("./arm-design-worker.test-util.ts", import.meta.url), { execArgv: ["--import", "tsx"] });
  let kernel: Awaited<ReturnType<typeof pageKernel>> | null = null;
  try {
    await cp(repo("working/home+user-commandagi+examples/arm-design"), dir, { recursive: true, filter: (src) => !src.includes(`${path.sep}runs`) });
    const shipped = await readFile(repo("working/home+user-commandagi+global/materials/engineering.csv"), "utf8");

    // ─── The command line ────────────────────────────────────────────────────────────────────────────────────────────
    const { studyCli } = await local<{ studyCli(argv: string[], o: Record<string, unknown>): Promise<{ sweep: string }> }>("study-cli.mjs");
    const cli = await studyCli(["run", path.join(dir, FILE), "--principal", "agent:arm-design"], { root, write: () => {}, threeD: service, fea: { close() {} } });
    process.exitCode = 0;
    const byCli = JSON.parse(await readFile(path.join(dir, cli.sweep, "evidence", "checks.json"), "utf8"));

    // ─── The study mode, as ArmDesignStudy.tsx runs it ───────────────────────────────────────────────────────────────
    const files = new Map<string, string | Uint8Array>();
    const readText = async (p: string) => {
      const f = files.get(p) ?? (await readFile(path.join(dir, p), "utf8").catch(() => null));
      return f === null ? null : typeof f === "string" ? f : new TextDecoder().decode(f);
    };
    const studyText = (await readText(FILE))!;
    const code = fabCode("study", FILE, parseStudy, emptyStudy, run);
    const study = code.view(await code.run(studyText));
    const partText = (await readText(DEFINITION))!;
    const definition = (await runCodeDocument("definition.tsx", partText, run)).doc;
    assert.equal(cadLinks(definition).length, 5, "the five bodies of the chain name their parts");
    const inputs = { study: { ref: FILE, id: (await kernelFile(studyText)).id }, part: { ref: DEFINITION, id: (await kernelFile(await armMachineText(DEFINITION, partText, definition, async (p) => (await readText(p)) ?? ""))).id } };

    // The page's thread: a tick every 20 ms. The sweep scores in its worker and the kernel builds in its own.
    const ticks: number[] = [];
    kernel = await pageKernel();
    let builds = 0;
    const reader = pageLinkReader({ file: DEFINITION, read: readText, observe: kernel.observe as never, materials: materialsAlong([{ address: SHIPPED, text: shipped }]), run });
    const sink = studySink({
      writeSibling: async (p, bytes) => void files.set(p, bytes),
      appendSibling: async (p, bytes) => {
        const was = files.get(p);
        const a = typeof was === "string" ? new TextEncoder().encode(was) : (was ?? new Uint8Array());
        const b = new Uint8Array(a.length + bytes.length);
        b.set(a);
        b.set(bytes, a.length);
        files.set(p, b);
        return { size: b.length };
      },
    });
    const port: SweepPort<FromWorker, ToWorker> = {
      postMessage: (m) => worker.postMessage(m),
      get onmessage(): ((e: { data: FromWorker }) => void) | null {
        return null;
      },
      set onmessage(f: ((e: { data: FromWorker }) => void) | null) {
        worker.removeAllListeners("message");
        if (f) worker.on("message", (data: FromWorker) => f({ data }));
      },
    };
    const seen: string[] = [];
    const clock = setInterval(() => ticks.push(performance.now()), 20);
    const started = performance.now();
    const result = await sweepInWorker(port, { study, studyRef: `../../${FILE}`, name: FILE, definition, principal: "agent:arm-design", replica: "page", inputs, readsLinks: true, appends: true }, {
      write: (p, bytes) => sink.write(p, bytes),
      append: sink.append!,
      readLink: (link) => {
        builds++;
        return reader(link);
      },
      onVariant: (entry, done) => {
        seen.push(entry.id);
        assert.equal(done, seen.length);
      },
    });
    const took = performance.now() - started;
    clearInterval(clock);
    const byPage = JSON.parse((await readText(`runs/${result.sweep}/evidence/checks.json`))!);

    // ─── The same run ────────────────────────────────────────────────────────────────────────────────────────────────
    assert.deepEqual(seen, Array.from({ length: 18 }, (_, i) => `v${i + 1}`), "each variant's scores came back as it was scored");
    assert.deepEqual(byPage.inputs, byCli.inputs, "both ran the same study on the same definition and parts");
    assert.deepEqual(
      byPage.variants.map((v: { rank: number; id: string }) => [v.rank, v.id]),
      byCli.variants.map((v: { rank: number; id: string }) => [v.rank, v.id]),
      "the same ranking",
    );
    assert.deepEqual(byPage.variants, byCli.variants, "every variant's values, scores (coverage, manipulability, static and dynamic torque) and criteria");
    assert.deepEqual(byPage.links, byCli.links, "each link's body read from its part at each variant's lengths: mass, centre, inertia, collision pieces");
    assert.deepEqual(byPage.checks, byCli.checks, "the same checks");
    assert.equal(byPage.checks.find((c: { id: string }) => c.id === "assumptions").status, "pass", "the bodies are read from CAD, so the assumptions are known");
    assert.match(byPage.checks.find((c: { id: string }) => c.id === "assumptions").detail, /^bodies read from CAD: shoulder_pan from Shoulder\.3d\.tsx \(1 build\), shoulder_lift from Upper arm\.3d\.tsx \(6 builds\), elbow_flex from Forearm\.3d\.tsx \(3 builds\), wrist_flex from Wrist\.3d\.tsx \(1 build\), wrist_roll from Gripper\.3d\.tsx \(1 build\)/);
    assert.deepEqual(byPage.stepped, byCli.stepped, "the best variant stepped in the engine alike");
    assert.deepEqual([byPage.best, byPage.status, byPage.criteria], [byCli.best, byCli.status, byCli.criteria]);
    assert.deepEqual(result.ranked.map((v) => v.id), byCli.variants.map((v: { id: string }) => v.id), "what the worker answers is the evidence");

    // ─── The page's thread answered while the worker scored ──────────────────────────────────────────────────────────
    assert.equal(builds, byCli.links.length, "each build of a link's part once");
    const gaps = ticks.slice(1).map((t, i) => t - ticks[i]!);
    assert.ok(took > 5000, `the sweep took ${Math.round(took)} ms: long enough that a stall would show`);
    assert.ok(Math.max(...gaps) < 250, `the page's clock ticked every 20 ms, its longest gap ${Math.round(Math.max(...gaps))} ms`);
  } finally {
    await worker.terminate();
    await kernel?.close();
    service.close();
    await rm(dir, { recursive: true, force: true });
  }
});
