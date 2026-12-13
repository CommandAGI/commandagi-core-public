/**
 * Regression test for the fullscreen video editor mount loop (React #185).
 *
 * The editor previously crashed on open with "Maximum update depth exceeded"
 * because two markers selectors returned a fresh `[]` on every getSnapshot call
 * (`useEditor((s) => s.project.markers ?? [])`). Under zustand v5 + React 19
 * (useSyncExternalStore), an unstable snapshot re-renders forever. The fix selects
 * the raw (stable) reference and falls back to a shared module-level EMPTY_MARKERS.
 *
 * deployments/platform/cloudflare/web-app-worker has no test runner wired up, so this is a self-contained Node script:
 * it bundles VideoEditor with esbuild (stubbing the .css import), polyfills the
 * browser bits the editor touches under jsdom, renders it with React 19 `act()`,
 * and fails (non-zero exit) if mounting throws the loop.
 *
 *   node packages/applets/video/src/ui/__tests__/VideoEditor.mount.mjs
 */
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

// The video the editor opens: one title, no media. Reads and writes go to a map, so the code is read back after each edit.
const FILE = "demo.vid.tsx";
const SEED = `export default () => (
  <video name="Demo" width={640} height={360} fps={30}>
    <track name="V1">
      <title text="Hello" start={0} duration={2} />
      <composition src="inner.vid.tsx" start={2} out={1} />
    </track>
  </video>
);
`;
// The video nested in it, with an artboard of its own; the video that shows the artboard the rename reaches.
const INNER = `export default () => (
  <video name="Inner" width={640} height={360}>
    <track name="V1">
      <title text="In" start={0} duration={1} />
    </track>
    <artboard name="Tall" width={360} height={640} />
  </video>
);
`;
const REEL = `export default () => (
  <video name="Reel" width={640} height={360}>
    <track name="V1">
      <composition src="demo.vid.tsx" start={0} out={1} artboard="9:16" />
    </track>
  </video>
);
`;

// In-memory entry: render the real VideoEditor against that video in code, and drive its artboard menu through the DOM.
const ENTRY = `
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import VideoEditor from "../VideoEditor";
import { activeEditorStore, EditorStoreProvider } from "../state/store";
import { CompositionArtboardSection } from "../ui/Artboards";

const files = new Map([[${JSON.stringify(FILE)}, ${JSON.stringify(SEED)}], ["inner.vid.tsx", ${JSON.stringify(INNER)}], ["reel.vid.tsx", ${JSON.stringify(REEL)}]]);
const settle = (ms = 150) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const code = () => files.get(${JSON.stringify(FILE)});
const action = (name) => document.querySelector('[data-artboard-action="' + name + '"]');
const click = (el) => act(async () => { el.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });

export async function run() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const text = (b) => (typeof b === "string" ? b : new TextDecoder().decode(b));
  await act(async () => {
    root.render(React.createElement(VideoEditor, {
      url: "blob:x", fileName: ${JSON.stringify(FILE)}, dir: "/", canEdit: true,
      onSave: async () => {}, onExport: async () => {}, onClose: () => {},
      readSibling: async (p) => { const t = files.get(p); if (t === undefined) throw new Error("no " + p); return new TextEncoder().encode(t).buffer; },
      writeSibling: async (p, d) => { files.set(p, text(d)); },
      listFiles: async () => [...files.keys()].map((p) => ({ id: "/" + p, name: p })),
    }));
  });
  await settle(400);
  const seen = {};
  const store = activeEditorStore();
  const title = () => store.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.kind === "text");
  seen.loaded = !!title();
  if (!seen.loaded) { root.unmount(); return seen; }

  // add, from the menu's icon
  seen.hasAdd = !!action("add");
  if (seen.hasAdd) await click(action("add"));
  await settle();
  seen.added = code();
  seen.activeAfterAdd = store.getState().activeArtboard;

  // a clip's override on it: an edit made while the artboard is chosen
  await act(async () => { store.getState().setClipTransform(title().id, { x: 40 }); });
  await settle();
  seen.overridden = code();

  // rename, in place: the pencil, the name typed, Enter
  seen.hasRename = !!action("rename");
  if (seen.hasRename) await click(action("rename"));
  const input = document.querySelector("[data-artboard-name]");
  seen.renameInput = !!input;
  if (input) {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      set.call(input, "Story");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  }
  await settle();
  seen.renamed = code();
  seen.activeAfterRename = store.getState().activeArtboard;
  seen.reel = files.get("reel.vid.tsx");

  // the composition's chooser: its menu offers the nested video's artboards, and the choice is in the code
  const nested = () => store.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.kind !== "text");
  // (the right dock is hoisted into the shell, which this test has not: the row is drawn on its own)
  const row = document.createElement("div");
  document.body.appendChild(row);
  const rowRoot = createRoot(row);
  await act(async () => { rowRoot.render(React.createElement(EditorStoreProvider, { store }, React.createElement(CompositionArtboardSection, { clip: nested() }))); });
  await settle();
  const menu = row.querySelector("[data-composition-artboard] select");
  seen.chooser = menu ? [...menu.options].map((o) => o.value) : null;
  if (menu) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set.call(menu, "Tall");
      menu.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await settle();
  }
  seen.chosen = code();
  rowRoot.unmount();

  // remove: the artboard and its overrides go from the code
  seen.hasRemove = !!action("remove");
  if (seen.hasRemove) await click(action("remove"));
  await settle();
  seen.removed = code();
  seen.activeAfterRemove = store.getState().activeArtboard;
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
const code = result.outputFiles[0].text;

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
try { Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true }); } catch {}
for (const k of ["HTMLElement", "HTMLCanvasElement", "Element", "Node", "Blob", "File", "Event", "CustomEvent"]) {
  globalThis[k] = window[k];
}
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
new Function("module", "exports", "require", "globalThis", "window", "document", code)(
  mod, mod.exports, require, globalThis, window, window.document,
);

try {
  const seen = await mod.exports.run();
  const fail = (m) => {
    throw new Error(`${m}\n${JSON.stringify(seen, null, 1)}`);
  };
  const artboardTag = (text, name) => new RegExp(`<artboard\\s+name="${name}"\\s+width=\\{\\d+\\}\\s+height=\\{\\d+\\}`).test(text);
  if (!seen.loaded) fail("the editor did not load the video's code");
  if (!seen.hasAdd) fail("no add icon in the program monitor's artboard menu");
  if (!artboardTag(seen.added, "9:16")) fail('add: the code has no <artboard name="9:16" width height>');
  if (seen.activeAfterAdd !== "9:16") fail("add: the new artboard is not the chosen one");
  if (!/<override\s+artboard="9:16"[^>]*\bx=\{40\}/.test(seen.overridden)) fail('override: the title has no <override artboard="9:16" x={40}>');
  if (!seen.renameInput) fail("rename: the pencil did not open the name in place");
  if (!artboardTag(seen.renamed, "Story") || /"9:16"/.test(seen.renamed)) fail("rename: the code still names 9:16");
  if (!/<override\s+artboard="Story"[^>]*\bx=\{40\}/.test(seen.renamed)) fail("rename: the title's override did not follow to Story");
  if (seen.activeAfterRename !== "Story") fail("rename: the chosen artboard did not follow");
  if (!/artboard="Story"/.test(seen.reel) || /"9:16"/.test(seen.reel)) fail("rename: the other video that shows the artboard still names 9:16");
  if (seen.chooser?.join() !== ",Tall") fail("chooser: the composition's menu does not offer the nested video's artboards");
  if (!/<composition src="inner.vid.tsx"[^>]* artboard="Tall" \/>/.test(seen.chosen)) fail("chooser: the code does not say the composition's artboard");
  if (!seen.hasRemove) fail("no remove icon");
  if (/<artboard\s+name=|<override/.test(seen.removed)) fail("remove: an artboard or an override is left in the code");
  if (seen.activeAfterRemove !== null) fail("remove: the monitor still shows the removed artboard");
  console.log("PASS: VideoEditor mounts without React #185; its artboard menu adds, renames and removes an artboard and a clip's override, each edit reads back in the code, a rename reaches the video that shows the artboard, and a composition's menu chooses the other video's artboard");
  process.exit(0);
} catch (err) {
  console.error("FAIL: VideoEditor mount");
  console.error(err && err.message ? err.message : err);
  process.exit(1);
}
