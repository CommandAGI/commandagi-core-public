/**
 * THE PAGE'S READER OF THE FILES AN ASSEMBLY PLACES (`./placed-parts.ts`): a file by its path from the open document's
 * folder (the host's `readSibling`), and a placed `.3d.tsx` run in the page's code worker with the files it imports,
 * its code parts and data files read beside it, as the api worker runs it in its sandbox. The 3D service's operations asked from the
 * page (checks, measure, export, drawing, a study's part) then build the assembly with its parts, as the host's
 * tools do.
 */
import { gatherImports, gatherPythonFiles, runInWorker, workerCodeRun } from "@commandagi/document/code";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { isAddress, resolveRef } from "@commandagi/world/addresses.js";
import { expandPartCode } from "./code-parts";
import { openDeclared } from "./data-files";
import type { PlacedFiles } from "./placed-parts";

/**
 * The placed documents the page ran, by path and text, oldest first, for every reader of the page: a data file beside
 * one (`openDeclared`) is read again only when its document's text changes.
 */
const opened = new Map<string, Promise<ThreeDDocument>>();
const KEEP_OPENED = 64;

/**
 * `readSibling` reads by a path relative to the open document's folder; `addressOf` names such a path's address, so a
 * placed STEP file in a cloud drive goes to the platform's 3D service by its address (`./placed-parts.ts`).
 */
export function pagePlacedFiles(
  readSibling: (path: string) => Promise<ArrayBuffer | null>,
  addressOf?: (path: string) => string | null,
  versionOf?: (path: string) => Promise<string | null> | string | null,
): PlacedFiles {
  return {
    ...(addressOf ? { addressOf } : {}),
    ...(addressOf && versionOf ? { versionOf } : {}),
    read: (path) => readSibling(path),
    open: (path, bytes) => {
      const text = new TextDecoder().decode(bytes);
      // Each placed document is run once per text: the editor builds, checks and draws an assembly with each one.
      const key = `${path}\u0000${text}`;
      const kept = opened.get(key);
      if (kept) {
        opened.delete(key);
        opened.set(key, kept);
        return kept;
      }
      const run = openPlaced(path, text);
      opened.set(key, run);
      run.catch(() => opened.delete(key));
      while (opened.size > KEEP_OPENED) opened.delete(opened.keys().next().value!);
      return run;
    },
  };

  async function openPlaced(path: string, text: string): Promise<ThreeDDocument> {
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
      // A placed file named by its address (a walk file's shipped factory) reads its own imports on its drive, `..`
      // resolved there: its reader takes an address whole and resolves no `..` in it.
      const beside = (rel: string) => readSibling(isAddress(path) ? resolveRef(path, rel) : dir + rel);
      // Run under its own name, with the files it imports read beside it: the sandbox reads no file itself.
      const name = path.slice(dir.length);
      const readText = async (rel: string) => {
        const raw = await beside(rel).catch(() => null);
        return raw ? new TextDecoder().decode(raw) : null;
      };
      const files = text.trim() ? await (/\.py$/i.test(name) ? gatherPythonFiles : gatherImports)(name, text, readText) : {};
      const graph = text.trim() ? (await runInWorker({ path: name, source: text, inputs: {}, ...(Object.keys(files).length ? { files } : {}) })).graph : { id: "", nodes: {} };
      const declared = await openDeclared(graph, async (rel) => {
        const raw = await beside(rel).catch(() => null);
        return raw ? new Uint8Array(raw) : null;
      });
      const { doc, errors } = await expandPartCode(declared, workerCodeRun(beside));
      const failed = Object.values(errors);
      if (failed.length) throw new Error(`${path}: ${failed.join("; ")}`);
      return doc;
  }
}
