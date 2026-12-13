// THE DOCUMENT — what an app OPENS: one shape, `{ kind, title?, meta?, body }`, with one serialization
// contract.
//
// A document is its `kind` and its `body`. `kind` alone decides what `body` means: the whole op-graph
// for a graph editor's document (Draw, Paint, Video, Music, Decks, the circuit pair, a node graph), the
// editor's own state otherwise (a 3D document's features and planes, a task's record). There are no
// subclasses and no discriminant beside `kind` — a reader that wants the op-graph asks
// {@link documentGraph}, which says yes exactly when the body is one.
//
// `toDocumentFiles()` returns the document's value as the shape a code file declares and writes nothing;
// `Document.fromDocument()` takes that shape back. A `Document` names no file id, no path, no owner and
// no URL, so a script may build, transform and hand documents to one another entirely in memory, and a
// document that has never been saved is no less real than one that was. Where its bytes go is a separate
// seam ({@link ./documentSource}); a document's file is its code (docs/formats.md § code as the source of
// truth).

import type { OpGraph } from "./graph/types.js";
import type { NodeType } from "@commandagi/node-kinds";
import type { DocumentFiles, DocumentJson } from "./package/types.js";
import { DOCUMENT_FORMAT } from "./package/types.js";
import { graphToDocument, isOpGraph } from "./package/nodes.js";

/** What a document is constructed with. */
export interface DocumentInit<Body = unknown> {
  /** The document's type, from the ONE platform taxonomy (`"3d"`, `"draw"`, `"task"`, …). Decides what `body` is. */
  kind: NodeType;
  /**
   * A human title, when the document carries one of its own. Independent of any filename: absent means
   * "untitled", never "go look at the path".
   */
  title?: string;
  /** Free-form document metadata (provenance, a thumbnail hint, authoring app). Round-trips. */
  meta?: Record<string, unknown>;
  /** The document's value; its meaning is decided by `kind`. */
  body: Body;
}

/**
 * THE DOCUMENT — the live value an app opens. Every field is readonly and every derived operation
 * returns a NEW document, mirroring `graph/mutate.ts`'s contract so undo/redo and React state work the
 * same for every kind.
 */
export class Document<Body = unknown> {
  readonly kind: NodeType;
  readonly title?: string;
  readonly meta?: Record<string, unknown>;
  readonly body: Body;

  constructor(init: DocumentInit<Body>) {
    this.kind = init.kind;
    if (init.title !== undefined) this.title = init.title;
    if (init.meta !== undefined) this.meta = init.meta;
    this.body = init.body;
  }

  /** This document with a different body, everything else preserved. Pure. */
  withBody<Next>(body: Next): Document<Next> {
    return new Document<Next>({
      kind: this.kind,
      ...(this.title !== undefined ? { title: this.title } : {}),
      ...(this.meta !== undefined ? { meta: this.meta } : {}),
      body,
    });
  }

  /**
   * This document as the value a code file declares. The substrate's documents own no sibling files
   * (a node that reads bytes names them by path), so `files` is empty; a domain adapter that does own
   * files (a layer's pixels) builds its own {@link DocumentFiles}. A graph body is declared with its
   * nodes in sorted-id order so the value is deterministic.
   */
  toDocumentFiles(): DocumentFiles {
    const opts = {
      ...(this.title !== undefined ? { title: this.title } : {}),
      ...(this.meta ? { meta: this.meta } : {}),
    };
    if (isOpGraph(this.body)) return graphToDocument(this.body, this.kind, opts);
    const document: DocumentJson<Body> = {
      format: DOCUMENT_FORMAT,
      kind: this.kind,
      ...opts,
      body: this.body,
    };
    return { document, files: {} };
  }

  /** A DECLARED DOCUMENT BACK INTO A LIVE ONE — the inverse of {@link toDocumentFiles}. */
  static fromDocument(input: DocumentJson | DocumentFiles): Document {
    const m = "document" in input ? input.document : input;
    return new Document({
      kind: m.kind as NodeType,
      ...(m.title !== undefined ? { title: m.title } : {}),
      ...(m.meta ? { meta: m.meta } : {}),
      body: m.body,
    });
  }
}

/** Is this document's body an op-graph? */
export function hasGraph(doc: Document): doc is Document<OpGraph> {
  return isOpGraph(doc.body);
}

/** The document's op-graph, or `undefined` when its body is not one. */
export function documentGraph(doc: Document): OpGraph | undefined {
  return hasGraph(doc) ? doc.body : undefined;
}
