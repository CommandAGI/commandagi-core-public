// NODES — the op-graph a document declares, and where its nodes' backing bytes live.
//
// A graph document's `body` is its whole graph inline, every node present. A node that is
// BACKED by bytes — a raster layer's pixels, a clip's media, a sampler's sample — records where they
// live in a well-known port ({@link NODE_ASSET_PARAM}): either a sibling file by relative path
// (`kind: "file"`, `$file`), or a URL (`kind: "url"`, for a remote or live source whose bytes are
// not the document's). The substrate treats a literal as opaque.

import type { GraphNode, OpGraph } from "../graph/types.js";
import { adoptGenOutputs } from "../genmodels.js";
import { DOCUMENT_FORMAT, type DocumentFiles, type DocumentJson } from "./types.js";

/** The well-known port naming where a node's backing bytes live. */
export const NODE_ASSET_PARAM = "__asset";

/** Where a node's backing bytes live: a file by relative path, or a URL. */
export interface NodeAssetParam {
  /** `"file"` = a plain file by path relative to the document; `"url"` = a remote/live source. */
  kind: "file" | "url";
  /** The file's path relative to the document's folder (kind `"file"`). */
  $file?: string;
  /** The remote/streaming locator (kind `"url"`). */
  url?: string;
  /** A live/continuously-served source rather than a fixed file (kind `"url"`). */
  streaming?: boolean;
  /** Known byte size (UI/capacity hint). */
  bytes?: number;
  /** MIME of the backing bytes. */
  mime?: string;
}

// ── graph ⇄ document ─────────────────────────────────────────────────────────────────────────────────

/** A graph as a plain document: `body` is the whole graph inline (nodes in sorted-id order), plus title and meta. */
export function graphToDocument(
  graph: OpGraph,
  kind: string,
  opts?: {
    meta?: Record<string, unknown>;
    title?: string;
    files?: Record<string, Uint8Array | string>;
  },
): DocumentFiles {
  const nodes: Record<string, GraphNode> = {};
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id];
    if (node) nodes[id] = node;
  }
  const document: DocumentJson<OpGraph> = {
    format: DOCUMENT_FORMAT,
    kind,
    ...(opts?.title !== undefined ? { title: opts.title } : {}),
    ...(opts?.meta ? { meta: opts.meta } : {}),
    body: { ...graph, nodes },
  };
  return { document, files: { ...(opts?.files ?? {}) } };
}

/** Is `value` an op-graph — an object with a `nodes` map? */
export function isOpGraph(value: unknown): value is OpGraph {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const nodes = (value as { nodes?: unknown }).nodes;
  return !!nodes && typeof nodes === "object" && !Array.isArray(nodes);
}

/** The document's op-graph (its `body`). Throws when the body is not one — a graph editor must not invent one. */
export function graphFromDocument(input: DocumentFiles | DocumentJson): OpGraph {
  const document = "document" in input ? input.document : input;
  const graph = document.body;
  if (!isOpGraph(graph)) throw new Error(`this ${document.kind} document's body is not an op-graph`);
  for (const [id, node] of Object.entries(graph.nodes)) if (node && !node.id) node.id = id;
  adoptGenOutputs(graph);
  return graph;
}
