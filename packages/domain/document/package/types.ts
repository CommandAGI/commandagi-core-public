// THE DOCUMENT A CODE FILE DECLARES — the physical layer under the universal op-graph.
//
// Every CommandAGI document is one code file that declares one value of one shape, `{ format, kind, title?,
// meta?, body }`: `kind` says what the document is and `body` is its value — the whole op-graph with every node
// inline for a graph editor, the editor's own state otherwise. The code file is the only form of the document
// (docs/formats.md § code as the source of truth).
//
// A document may reference other files by RELATIVE PATH — bytes that are genuinely not code (a PNG layer, a
// recorded clip, a sample) or a numeric array too large to be comfortable as literals. Such a reference is always
// the same shape, wherever it appears:
//
//     { "$file": "Board.assets/f3-positions.f64", "mime": "application/octet-stream", "encoding": "f64le", "len": 393216 }
//
// The path is relative to the folder the document lives in. When a document OWNS such bytes (it wrote them), they
// live in a visible sibling folder named after the document's stem — `Board.draw.tsx` keeps its owned files in
// `Board.assets/`. That folder is an ordinary folder: every file in it is a real file anyone can open, copy or
// replace. A `$file` may equally name a file the document does not own (`../textures/oak.png`); a save never
// touches those.
//
// There is no entry table, no manifest-inside-an-archive, no content digest and no id-addressed reference: the code
// is the document and paths are the references. See ./PACKAGE.md.

import type { OpGraph } from "../graph/types.js";

/** The format id stamped into the document a code file declares. */
export const DOCUMENT_FORMAT = "commandagi-document";

/**
 * A reference to another file, by path relative to the referring document's folder.
 *
 * `encoding` says how to read the bytes when they are not simply "the file": `f64le` is a flat array
 * of little-endian IEEE-754 doubles (exact for any JS number) and `len` is its element count.
 */
export interface PathRef {
  $file: string;
  mime?: string;
  encoding?: "f64le";
  len?: number;
}

/** Is `value` a {@link PathRef} — an object whose `$file` is a string? */
export function isPathRef(value: unknown): value is PathRef {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).$file === "string"
  );
}

/**
 * THE DOCUMENT — exactly what a code file declares: `{ format, kind, title?, meta?, body }`.
 *
 * `body` is ONE value and `kind` alone decides what it means — an op-graph (every node inline) for a
 * graph editor's document, the editor's own state otherwise (a 3D document's features and planes, a
 * task's record). There is no second slot and no discriminant beside `kind`. Prose is not held inline:
 * a document that has prose names a `.md` file by relative path in its body, and a document that has
 * parts (a task's subtasks) names each part's own file by relative path — one thing per file.
 */
export interface DocumentJson<Body = unknown> {
  /** Always {@link DOCUMENT_FORMAT}. */
  format: typeof DOCUMENT_FORMAT;
  /** The document's type: "3d" | "draw" | "video" | "music" | "task" | … . Selects the adapter and says what `body` is. */
  kind: string;
  /** The document's own title, independent of its filename. */
  title?: string;
  /** Free-form document metadata (size hints, provenance). Round-trips; no semantics here. */
  meta?: Record<string, unknown>;
  /** The document's value; its meaning is decided by `kind`. */
  body: Body;
}

/**
 * A document in memory, as an adapter produces or consumes it: the value a code file declares plus
 * the bytes of every file it references that is AVAILABLE — keyed by the exact `$file` string used in
 * the body.
 */
export interface DocumentFiles {
  document: DocumentJson;
  files: Record<string, Uint8Array | string>;
}
