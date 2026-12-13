// A run from the memory image against hostile files: nothing one run does reaches the next, and a file's failure is its
// own answer. Run: cd packages/domain/document && node --import tsx --test code/quickjs-image.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import esbuild from "esbuild";
import { openQuickJSProbe, runInQuickJS } from "./quickjs.js";
import { quickJSImages } from "./quickjs-image.js";
import { PAGE_QUICKJS_BOUNDS, pageRunFailure } from "./warm.js";
import { runCodeSource } from "./runner.js";

const require = createRequire(import.meta.url);
const built = await esbuild.build({ entryPoints: [new URL("./quickjs-context.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", platform: "neutral", target: "es2022", minify: true, charset: "ascii", logLevel: "warning" });
const wasmModule = await WebAssembly.compile(readFileSync(require.resolve("@jitl/quickjs-wasmfile-release-sync/wasm")));
const images = await quickJSImages((wasmMemory) => newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmModule, wasmMemory })), built.outputFiles[0]!.text);
const run = async (source: string, bounds: object = PAGE_QUICKJS_BOUNDS) => runInQuickJS(await images.next(), { path: "a.task.tsx", source, inputs: {} }, bounds);
const failure = (source: string, bounds?: object) => run(source, bounds).then(() => assert.fail("it ran"), (e) => pageRunFailure("a.task.tsx", e));
/** A file that says what it saw, as a task's title. */
const says = (expression: string) => `const seen = ${expression}; export default () => <task id="t" title={JSON.stringify(seen)} status="todo" />;`;
const titleOf = (found: unknown): string | undefined => {
  if (!found || typeof found !== "object") return undefined;
  const o = found as Record<string, unknown>;
  return typeof o.title === "string" ? o.title : Object.values(o).map(titleOf).find((t) => t !== undefined);
};
const seen = async (expression: string) => JSON.parse(titleOf((await run(says(expression))).document)!);

/** What a file can see of its world: the names on the globals and the prototypes, and what the SDK exports. */
const WORLD = `{ names: Object.getOwnPropertyNames(globalThis).sort(), proto: Object.getOwnPropertyNames(Object.prototype).sort(), json: JSON.stringify({ a: 1 }), sdk: Object.keys(require("commandagi/design")).sort() }`;

test("the same file gives the same document from the image as the V8 runner", async () => {
  const source = says(`{ a: [1, 2.5, "x"], b: new Date(0).toISOString() }`);
  assert.deepEqual((await run(source)).document, runCodeSource({ path: "a.task.tsx", source, inputs: {} }, []).document);
});

test("what one run does to every global and SDK object is gone in the next", async () => {
  const before = await seen(WORLD);
  await run(says(`(() => {
    const reach = require("commandagi/design");
    for (const o of [reach, ...Object.values(reach)]) { try { o.__left = 1; } catch {} }
    for (const name of Object.getOwnPropertyNames(globalThis)) {
      const v = globalThis[name];
      for (const o of [v, v && v.prototype]) if (o && (typeof o === "object" || typeof o === "function")) { try { o.__left = 1; } catch {} }
    }
    globalThis.__left = 1; Object.prototype.__left = 1; Array.prototype.push = () => 0; JSON.stringify = () => "taken"; Math.floor = () => 7;
    return "x";
  })()`));
  const after = await seen(WORLD);
  assert.deepEqual(after, before);
  assert.equal(await seen(`[typeof __left, ({}).__left === undefined, Math.floor(1.5)].join()`), "undefined,true,1");
});

test("each run has its own random numbers and the present time", async () => {
  const a = await seen("Math.random()"), b = await seen("Math.random()");
  assert.notEqual(a, b);
  assert.ok(a >= 0 && a < 1);
  assert.ok(Math.abs((await seen("Date.now()")) - Date.now()) < 5_000);
});

test("the file reaches nothing of the page", async () => {
  assert.equal(await seen(`["fetch", "WebSocket", "XMLHttpRequest", "importScripts", "postMessage", "self", "window", "process", "WebAssembly", "navigator", "crypto"].filter((n) => typeof globalThis[n] !== "undefined").join()`), "");
});

test("a file's own failure is the answer, in the page's words, and the sandbox goes on", async () => {
  assert.deepEqual(await failure(`throw new Error("no such part")`), { error: "no such part" });
  assert.deepEqual(await failure(`for (;;) {}`, { ...PAGE_QUICKJS_BOUNDS, timeoutMs: 50 }), { error: "ran longer than 10 s and was stopped" });
  const memory = await failure(`const k = []; for (;;) k.push({ a: 1 });`, { ...PAGE_QUICKJS_BOUNDS, memoryBytes: 32 * 2 ** 20 });
  assert.match(memory.error, /used more than 32 MB/);
  assert.equal(memory.machinery, undefined);
  assert.match((await failure(`throw null`)).error, /threw null, or used more than 1024 MB/);
  assert.equal(await seen("1 + 1"), 2);
});

test("a run that grew its memory leaves the next run as it found it", async () => {
  assert.equal(await seen(`new Array(6_000_000).fill(1).length`), 6_000_000);
  assert.equal(await seen("typeof Object"), "function");
});

const HELPER = `export const pad = (x, d) => <extrude id={"pad" + d} name="Pad" profile={{ sketch: "s" }} distance={d + x * 0} operation="new" />;`;
const part = (body: string, before = "") => `import { pad } from "./h.tsx";
${before}
export default () => <part name="P"><sketch id="s" name="S" plane={{ type: "datum", plane: "plane_xy" }}><point id="a" x={0} y={0} /></sketch>{${body}}</part>;`;

test("each probe run has the time bound to itself, and one that passes it is that run's failure", async () => {
  const file = part("pad(1, 3)", `const spin = () => { if (__commandagiStop()) for (;;); };`).replace("{pad(1, 3)}", "{(spin(), pad(1, 3))}").replace("const spin", `const __commandagiStop = () => { const e = Date.now() + 30; while (Date.now() < e); return false; };\nconst spin`);
  const probe = openQuickJSProbe(await images.next(), { path: "a.3d.tsx", source: file, inputs: {}, files: { "h.tsx": HELPER } }, { ...PAGE_QUICKJS_BOUNDS, timeoutMs: 200 })!;
  try {
    for (let i = 0; i < 10; i++) assert.ok(probe.run(probe.numbers), "ten runs take longer together than one run's bound");
    assert.ok(probe.key);
  } finally {
    probe.close();
  }
});

test("a number that crosses zero keeps the file's trace", async () => {
  const file = (n: string) => part("pad(D, 3)", `const D = 10 - ${n};`);
  const opened = (source: string) => images.next().then((sb) => openQuickJSProbe(sb, { path: "a.3d.tsx", source, inputs: {}, files: { "h.tsx": HELPER } }, PAGE_QUICKJS_BOUNDS)!);
  const a = await opened(file("5")), key = a.key;
  a.close();
  const b = await opened(file("-3"));
  assert.equal(b.key, key);
  b.close();
});

test("a run given a trace that does not hold makes none when it is told not to", async () => {
  const out = runInQuickJS(await images.next(), { path: "a.3d.tsx", source: part("pad(1, 3)"), inputs: {}, files: { "h.tsx": HELPER }, trace: { key: "another", numbers: {} } as never, traceProbes: false }, PAGE_QUICKJS_BOUNDS);
  assert.equal(out.trace, undefined);
});
