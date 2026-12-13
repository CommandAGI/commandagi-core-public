/**
 * The strip panel (ui/StripGraphPanel.tsx) in the real video editor, from a video in code: a speaker track made from
 * a pass's turns, with the founder chain on it and `<loudness>` on the master. Selecting one of the speaker's strips
 * opens the panel; it shows the chain in order with each node's op and engine (the turns' script, the stem's
 * provenance); an edit of the fader and of the compressor in the panel is written back into the `.vid.tsx`; Escape
 * dismisses it. The bottom region gets no Graph tab from this editor (`dock: false` on its graph handle).
 *
 *   node packages/applets/video/src/ui/__tests__/StripGraph.mount.mjs
 */
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

const FILE = "intro.vid.tsx";
const SEED = `const pass = { take: "IMG_1", in: 10, out: 16, by: "scripts/media/voices.py turns (ECAPA)", turns: [
  { who: "Adrian", from: 10, to: 12.5, says: "Hi, I'm Adrian." },
  { who: "Jacob", from: 12.5, to: 16, says: "I'm Jacob." },
] };
export default () => (
  <video name="Intro" width={640} height={360} fps={24}>
    <track name="A1 · Jacob" kind="audio" speaker="Jacob" turns={pass} src="stems/IMG_1.voices.wav" volume={1.5}>
      <filter mode="highpass" freq={80} q={0.7} />
      <eq lowGain={-2} midGain={0} highGain={3} />
      <compressor threshold={-30} ratio={2.5} attack={0.005} release={0.2} />
    </track>
    <loudness target={-14} peak={-1.5} />
  </video>
);
`;
const PROVENANCE = JSON.stringify({ files: { "IMG_1.voices.wav": { from: "DeepFilterNet3 over the take's whole sound, scripts/media/voices.py denoise" } } });

const ENTRY = `
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import VideoEditor from "../VideoEditor";
import { activeEditorStore } from "../state/store";
import { getActiveEditorGraph } from "@commandagi/appkit-ui";

const files = new Map([[${JSON.stringify(FILE)}, ${JSON.stringify(SEED)}], ["stems/provenance.json", ${JSON.stringify(PROVENANCE)}]]);
const settle = (ms = 150) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const code = () => files.get(${JSON.stringify(FILE)});
const panel = () => document.querySelector("[data-strip-panel]");
async function type(input, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, String(value));
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

export async function run() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const text = (b) => (typeof b === "string" ? b : new TextDecoder().decode(b));
  await act(async () => {
    root.render(React.createElement(VideoEditor, {
      url: "blob:x", fileName: ${JSON.stringify(FILE)}, dir: "/", canEdit: true, showStripGraph: true,
      onSave: async () => {}, onExport: async () => {}, onClose: () => {},
      readSibling: async (p) => { const t = files.get(p); if (t === undefined) return null; return new TextEncoder().encode(t).buffer; },
      writeSibling: async (p, d) => { files.set(p, text(d)); },
      listFiles: async () => [...files.keys()].map((p) => ({ id: "/" + p, name: p })),
    }));
  });
  await settle(400);
  const seen = {};
  const store = activeEditorStore();
  const strip = store.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.turn);
  seen.loaded = !!strip;
  if (!strip) { root.unmount(); return seen; }
  seen.docked = getActiveEditorGraph()?.dock;
  seen.closedBefore = !panel();

  await act(async () => { store.getState().selectClip(strip.id); });
  await settle(300);
  const p = panel();
  seen.open = !!p;
  if (!p) { root.unmount(); return seen; }
  seen.ops = [...p.querySelectorAll("[data-op]")].map((n) => n.dataset.op);
  seen.engines = [...p.querySelectorAll("[data-op]")].map((n) => [n.dataset.op, n.querySelector("[data-engine] code")?.textContent ?? null]);
  seen.offline = !!p.querySelector('[data-op="loudness"] .vedit-strip-badge');
  seen.clipVolume = !!p.querySelector('[data-op="clip"] input');

  await type(p.querySelector('[data-param="fader.volume"]'), 2);
  await settle(300);
  seen.afterFader = code();
  await type(panel().querySelector('[data-op="compressor"] input[data-param$=".threshold"]'), -24);
  await settle(300);
  seen.afterThreshold = code();

  await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  seen.closedByEscape = !panel();
  root.unmount();
  return seen;
}
`;

const result = await build({
  stdin: { contents: ENTRY, resolveDir: here, sourcefile: "entry.tsx", loader: "tsx" },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  jsx: "automatic",
  target: "node20",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      // jsdom has no Worker: the code sandbox's client runs a file in this process, with the sandbox's own runner.
      name: "in-process-sandbox",
      setup(b) {
        b.onResolve({ filter: /^\.\/client\.js$/ }, (a) => (/document[\\/]code$/.test(a.resolveDir) ? { path: "client", namespace: "sandbox-stub" } : undefined));
        b.onLoad({ filter: /.*/, namespace: "sandbox-stub" }, () => ({
          contents: `import { runCodeSource } from "@commandagi/document/code/runner";
            export const runInWorker = async (input) => runCodeSource(input);
            export const codeWorkerBase = () => null;
            export const workerCodeRun = () => { throw new Error("not in the mount test"); };`,
          resolveDir: here,
          loader: "js",
        }));
      },
    },
    {
      name: "stub-css",
      setup(b) {
        b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: "css-stub" }));
        b.onLoad({ filter: /.*/, namespace: "css-stub" }, () => ({ contents: "", loader: "js" }));
      },
    },
  ],
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
try { Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true }); } catch {}
for (const k of ["HTMLElement", "HTMLCanvasElement", "Element", "Node", "Blob", "File", "Event", "CustomEvent"]) globalThis[k] = window[k];
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
window.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.requestAnimationFrame = window.requestAnimationFrame;
globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
window.ResizeObserver = globalThis.ResizeObserver;
window.URL.createObjectURL = () => "blob:stub";
window.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = window.URL.createObjectURL;
globalThis.URL.revokeObjectURL = window.URL.revokeObjectURL;
HTMLCanvasElement.prototype.getContext = function () {
  return {
    canvas: this, fillRect() {}, clearRect() {}, getImageData: () => ({ data: [] }), putImageData() {},
    createImageData: () => ({}), setTransform() {}, drawImage() {}, save() {}, restore() {}, beginPath() {},
    moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, translate() {}, scale() {}, rotate() {},
    arc() {}, rect() {}, measureText: () => ({ width: 0 }), fillText() {}, strokeText() {}, getContextAttributes: () => ({}),
  };
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const mod = { exports: {} };
new Function("module", "exports", "require", "globalThis", "window", "document", result.outputFiles[0].text)(mod, mod.exports, require, globalThis, window, window.document);

try {
  const seen = await mod.exports.run();
  const fail = (m) => {
    throw new Error(`${m}\n${JSON.stringify(seen, null, 1)}`);
  };
  if (!seen.loaded) fail("the editor did not load the speaker track's turns as clips");
  if (seen.docked !== false) fail("the video's graph handle still asks for the bottom Graph tab");
  if (!seen.closedBefore) fail("the panel was open before a strip was chosen");
  if (!seen.open) fail("selecting a strip did not open its panel");
  const want = ["source", "turns", "clip", "highpass", "eq", "compressor", "fader", "loudness", "out"];
  if (seen.ops.join() !== want.join()) fail(`the chain is not ${want.join(" → ")}`);
  const engine = Object.fromEntries(seen.engines);
  if (!/voices\.py turns/.test(engine.turns ?? "")) fail("the turns node does not name the script that found them");
  if (!/DeepFilterNet3/.test(engine.source ?? "")) fail("the source node does not show the stem's provenance");
  if (!/afftdn|ebur128/.test(engine.loudness ?? "")) fail("the loudness node does not name its engine");
  if (!seen.offline) fail("the loudness node does not say it is heard in the export only");
  if (seen.clipVolume) fail("a turn's clip offers a volume that code cannot hold");
  if (!/speaker="Jacob"[^>]*volume=\{2\}/.test(seen.afterFader)) fail("the fader edit is not written back into the track");
  if (!/<compressor threshold=\{-24\}/.test(seen.afterThreshold)) fail("the compressor edit is not written back");
  if (!seen.closedByEscape) fail("Escape did not dismiss the panel");
  console.log("PASS: the strip panel opens on a selected strip, shows its chain with each op's engine (the turns' script, the stem's provenance, the offline loudness), writes a fader and a compressor edit back into the .vid.tsx, and Escape dismisses it; the video's graph is not a bottom tab");
  process.exit(0);
} catch (err) {
  console.error("FAIL: strip panel");
  console.error(err && err.message ? err.message : err);
  process.exit(1);
}
