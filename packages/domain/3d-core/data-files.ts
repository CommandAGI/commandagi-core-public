// THE DATA FILES OF A 3D DOCUMENT IN CODE (docs/formats.md § a 3D document in code: data files).
//
// A `<name>.3d.tsx` stays a description. A flat numeric array too large to be comfortable as code (a scanned mesh's
// vertex buffer, a point cloud) is a sibling `.f64` file, little-endian doubles, exact, at
// `<name>.assets/<node>/<port>.f64`. The code names it with the literal `{ $file, mime, encoding: "f64le", len }`.
// A payload belongs in a data file, well below the runner's limit on a source file (CODE_LIMITS.maxSourceBytes).
//
// Kernel-free and portable, so the agent's tools, the host and the editor read and write the same files.

import {
  isPathRef,
  numbersFromJson,
  numbersToJson,
  referencedPaths,
  type ReadRelative,
} from "@commandagi/document/package";
import type { OpGraph } from "@commandagi/document/graph";
import { threeDFromGraph, threeDToGraph } from "./graph-body";
import { isPartGraph, threeDFromPartGraph } from "./part-graph";
import type { ThreeDDocument } from "./types";

/** A numeric array longer than this is written to a data file, not into the code (about 75 kB of text). */
export const CODE_NUMBERS_MAX = 4096;

/** The folder of a document's data files, beside the code file (`Plate.3d.tsx` → `Plate.assets`). */
export const dataDirOf = (stem: string): string => `${stem}.assets`;

/**
 * The document with each node port's numeric array longer than `inlineMax` (or holding a non-finite number) named
 * as a `.f64` data file under `dir`, and those files' bytes by path.
 */
export function numbersToFiles(
  doc: ThreeDDocument,
  dir: string,
  inlineMax = CODE_NUMBERS_MAX,
): { doc: ThreeDDocument; files: Record<string, Uint8Array> } {
  const graph = threeDToGraph(doc);
  const files: Record<string, Uint8Array | string> = {};
  let spilled = false;
  for (const [id, node] of Object.entries(graph.nodes)) {
    for (const [key, val] of Object.entries(node.inputs)) {
      if (Array.isArray(val) && val.length > inlineMax && typeof val[0] === "number") {
        node.inputs[key] = numbersToJson(val as number[], `${dir}/${id}/${key}.f64`, files, inlineMax);
        spilled = true;
      }
    }
  }
  if (!spilled) return { doc, files: {} };
  const out = threeDFromGraph(graph);
  return { doc: out, files: files as Record<string, Uint8Array> };
}

/** The graph with each `.f64` port read back into numbers from `files` (keyed by the path the code names). */
export function numbersFromFiles(graph: OpGraph, files: Record<string, Uint8Array>): OpGraph {
  const out = JSON.parse(JSON.stringify(graph)) as OpGraph;
  for (const [id, node] of Object.entries(out.nodes)) {
    for (const key of Object.keys(node?.inputs ?? {})) {
      const v = node.inputs[key];
      if (isPathRef(v) && (v.encoding === "f64le" || /\.f64$/i.test(v.$file)))
        node.inputs[key] = Array.from(numbersFromJson(v, { document: { format: "", kind: "" } as never, files }, `node ${id}.${key}`));
    }
  }
  return out;
}

/** Every data file a value names, read through `read` (a path relative to the code file); a missing one is listed. */
export async function readDataFiles(
  value: unknown,
  read?: ReadRelative,
): Promise<{ files: Record<string, Uint8Array>; missing: string[] }> {
  const files: Record<string, Uint8Array> = {};
  const missing: string[] = [];
  const refs = referencedPaths(value);
  await Promise.all(
    refs.map(async (path) => {
      const got = read ? await read(path).catch(() => null) : null;
      if (got) files[path] = got instanceof ArrayBuffer ? new Uint8Array(got) : got;
      else missing.push(path);
    }),
  );
  return { files, missing: missing.sort() };
}

/** The graph a 3D document is, as JSON: what a `.3d.tsx` declares, and what the 3D service and the agent's tools exchange. */
export function graphText(doc: ThreeDDocument): string {
  return JSON.stringify(threeDToGraph(doc));
}

/**
 * The document a graph's JSON is (every array inline): a 3D document's graph (`./graph-body.ts`), or a part in the
 * SDK's call form (`./part-graph.ts`), which is what `part(…)` declares. Refuses any other value.
 */
export function documentOfGraphText(text: string | Uint8Array): ThreeDDocument {
  const graph = JSON.parse(typeof text === "string" ? text : new TextDecoder().decode(text));
  return isPartGraph(graph) ? threeDFromPartGraph(graph) : threeDFromGraph(graph);
}
