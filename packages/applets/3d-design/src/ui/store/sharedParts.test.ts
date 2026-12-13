/**
 * A design opened through a share link asks for its build before it reads and runs the code of the files it places.
 * The link's door builds the placed files itself and takes neither the document's text nor the files, yet the page
 * read and ran every placed part's code first to assemble what the door ignores: Bunker's care unit asked at 8.6 s
 * (4 s of it code) and drew in full at 26 to 38 s (docs/verification.md, 2026-11-07). Here the door holds its answer;
 * the order of the page's requests is what is checked, against a drive that sends the same files through a pane.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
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

async function run(byLink: boolean) {
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const readSibling = async (path: string) => {
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling });
  // Every request of the page, in the order it is made: the placed files the request to the door is built from
  // (`placedFiles`), the placed parts' own loads (`resolvePart`) and the door.
  const events: string[] = [];
  const clear = setThreeDPartHost({
    resolvePart: async (ref) => {
      events.push(`load ${ref.path ?? ref.fileName}`);
      return source.resolvePart(ref);
    },
    resolveCompanion: source.resolveCompanionByPath,
    runCode,
    placedFiles: {
      read: async (path) => {
        events.push(`read ${path}`);
        return readSibling(path);
      },
      open: async (path, bytes) => documentOfGraph(await runCode(new TextDecoder().decode(bytes), path)),
    },
    ...(byLink ? { observeByLink: true } : {}),
    observe: (text, _digest, _signal, parts) => {
      events.push(parts ? "door with files" : "door");
      return new Promise(() => undefined);
    },
  });
  const previous = useStore.getState();
  useStore.setState({ doc, kernel: { gcs: {} } as never, kernelStatus: "ready", kernelError: null, animPreview: 0, rebuildResult: null, rebuildFailure: null, partGeomCache: new Map(), partLoadIssues: {}, partProgress: null });
  try {
    void useStore.getState().rebuildNow();
    void useStore.getState().loadParts();
    await until("the door to be asked", () => events.some((e) => e.startsWith("door")));
    await until("the parts' loads to start", () => events.some((e) => e.startsWith("load ")));
    return events.slice();
  } finally {
    clear();
    useStore.setState(previous, true);
  }
}

test("through a share link the door is asked at once, with no file read to send to it", async () => {
  const events = await run(true);
  assert.ok(events.includes("door"), `the door is asked with no files: ${events.join(" | ")}`);
  assert.ok(!events.some((e) => e.startsWith("read ")), `no file is read to send to the door: ${events.join(" | ")}`);
});

test("a pane reads the placed files first and sends them with the build", async () => {
  const events = await run(false);
  assert.ok(events.some((e) => e.startsWith("read ")));
  assert.ok(events.findIndex((e) => e.startsWith("read ")) < events.indexOf("door with files"), events.join(" | "));
});
