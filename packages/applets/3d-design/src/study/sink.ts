/**
 * THE SINK A STUDY'S RUNS ARE WRITTEN THROUGH, from the page (docs/formats.md § studies). A sweep writes its runs beside
 * the study through this document's folder: `write` replaces a file (run.json, a stream's stream.json, the sweep's
 * evidence), and `append` grows a stream's `records.jsonl` in place, bytes at its end, naming the size it last left it.
 *
 * The adapter's contract (packages/runtime/adapters/streams.js): a sink with `append` gets each flush as appended
 * lines; without one, the stream rewrites the whole file on every record, so a sweep's outcomes stream is written
 * again and again as it grows. The host's door offers both (`EditorSurfaceProps.writeSibling` / `appendSibling`);
 * a host that cannot append keeps the whole-file path rather than failing.
 */

/** What the page's host gives a document: a sibling replaced whole, and one grown in place where the host can. */
export interface SiblingDoors {
  writeSibling: (path: string, bytes: Uint8Array, contentType?: string) => Promise<void>;
  appendSibling?: (path: string, bytes: Uint8Array, options: { expectSize?: number }) => Promise<{ size: number }>;
}

/** The contentType a recorded file is written with: the JSON and JSONL it names, else a stream of bytes. */
const typeOf = (path: string) => (path.endsWith(".json") || path.endsWith(".jsonl") ? "application/json" : "application/octet-stream");

/**
 * The sink the study runner writes to: `write(path, bytes)` (→ `{ version: null }`: the page's writes name no version,
 * so a file is replaced) and `append(path, bytes, { expectSize })` (→ `{ size }`) when the host can append.
 */
export function studySink({ writeSibling, appendSibling }: SiblingDoors) {
  return {
    write: async (path: string, bytes: Uint8Array) => {
      await writeSibling(path, bytes, typeOf(path));
      return { version: null };
    },
    ...(appendSibling
      ? {
          append: async (path: string, bytes: Uint8Array, { expectSize }: { expectSize?: number } = {}) =>
            await appendSibling(path, bytes, { expectSize }),
        }
      : {}),
  };
}
