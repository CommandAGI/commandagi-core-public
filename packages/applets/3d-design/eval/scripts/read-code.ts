// A 3D DOCUMENT IN CODE (`<name>.3d.tsx`), read on this machine for the service's own checks: the code runs in the
// same runner the editors use, and the data files it names (`<name>.assets/…`) are read beside it. The service
// itself never reads a file: it takes the document's graph (`@commandagi/3d-core/io`). Local scripts only: the
// runner is imported from its source, not the image's vendored tree.
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { gatherImports, runCodeSource } from "@commandagi/document/code/runner";
import { openDeclared } from "@commandagi/app-3d-design/ui/model/data-files";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

/** The document a `.3d.tsx` on disk declares, with the files it imports by relative path and its data files read. */
export async function readThreeD(path: string): Promise<ThreeDDocument> {
  const source = await readFile(path, "utf8");
  const files = await gatherImports(basename(path), source, (rel) => readFile(join(dirname(path), rel), "utf8").catch(() => null));
  const graph = runCodeSource({ path: basename(path), source, inputs: {}, files }).graph;
  return openDeclared(graph, async (rel) => {
    const bytes = await readFile(join(dirname(path), rel)).catch(() => null);
    return bytes ? new Uint8Array(bytes) : null;
  });
}
