/**
 * WHAT A CONTENT INDEX RECORDS FOR A DOCUMENT FILE.
 *
 * A document is one plain JSON file, so a byte-level indexer already sees real text — but it sees
 * node ids and parameter names too. Each kind may therefore declare {@link DocumentIndexDef.index}:
 * the title, text and structured fields an index should associate with the FILE. That is how a
 * `.task.tsx` becomes findable by its title, body and status instead of by its filename alone.
 *
 * There is no container browsing here: a document is a file, not a directory. The files it references
 * (`<stem>.assets/…`) are ordinary files the filesystem already lists.
 */
import type { NodeType } from "@commandagi/node-kinds";
import type { DocumentJson } from "./package/types.js";

/** What a content indexer should record for a document file. */
export interface DocumentIndexDoc {
  title?: string;
  /** Plain text to index (title, body, and any other human-meaningful strings in the document). */
  text: string;
  /** Scalar fields for filtered queries (status, priority, assignees, due date…). */
  fields?: Record<string, string | number | boolean | string[]>;
}

export interface DocumentIndexDef {
  kind: NodeType;
  /** The searchable projection of this document. */
  index(document: DocumentJson): DocumentIndexDoc;
}

/** Every string value in a JSON-ish tree, for the text side of an index doc. */
export function stringsIn(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6) return out;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out, depth + 1);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) stringsIn(v, out, depth + 1);
  return out;
}

/** The default index: the title and the strings in `meta` and `body`. */
export function genericIndex(document: DocumentJson): DocumentIndexDoc {
  const meta = document.meta ?? {};
  const title =
    document.title ?? (typeof meta.title === "string" ? (meta.title as string) : undefined);
  return {
    ...(title !== undefined ? { title } : {}),
    text: [title ?? "", ...stringsIn(meta), ...stringsIn(document.body)]
      .filter(Boolean)
      .join("\n")
      .trim(),
  };
}

function genericDef(kind: NodeType): DocumentIndexDef {
  return { kind, index: genericIndex };
}

/** The editor documents, indexed generically. */
export const EDITOR_INDEX_KINDS: readonly DocumentIndexDef[] = [
  genericDef("3d"),
  genericDef("drawing"),
  genericDef("paint"),
  genericDef("video-project"),
  genericDef("music"),
  genericDef("eda"),
  genericDef("workbook"),
  genericDef("richtext"),
  genericDef("deck"),
  genericDef("photo"),
  genericDef("nodegraph"),
  genericDef("human-examination"),
];

/** Build the lookup for a STATIC table of index definitions (never import-order dependent). */
export function makeIndexRegistry(defs: readonly DocumentIndexDef[]): {
  indexDefFor(kind: NodeType): DocumentIndexDef | undefined;
} {
  const byKind = new Map<NodeType, DocumentIndexDef>(defs.map((d) => [d.kind, d]));
  return { indexDefFor: (kind) => byKind.get(kind) };
}
