// Draw 2D op-graph — the cross-file REFERENCE resolver. A drawing's op-graph may LINK other Drive files as placed artwork:
// an `image` node whose `src` is `{ kind:"link", fileId }` (instead of an embedded blob), or a `connector`
// endpoint pinned to an external linked artboard. This module surfaces those links as typed references so
// the project-resolution engine can pull them into a bundle — WITHOUT touching the DOM (pure, server-safe:
// it reads graph JSON only). It does not register itself with `@commandagi/document/references`; a consumer
// calls it.

import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";

import { literals } from "@commandagi/document/graph";
/** One linked-file reference discovered in a Draw op-graph. */
export interface DrawGraphReference {
  /** The referenced Drive file id. */
  fileId: string;
  /** The graph node that carries the link (an `image` or `connector`). */
  nodeId: string;
  /** How the file is used ("image" for placed artwork; "artboard" for a connector-pinned board). */
  role: "image" | "artboard";
}

function linkFileId(v: unknown): string | undefined {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.kind === "link" && typeof o.fileId === "string") return o.fileId;
    if (typeof o.fileId === "string") return o.fileId;
  }
  return undefined;
}

function refsOfNode(node: GraphNode): DrawGraphReference[] {
  const out: DrawGraphReference[] = [];
  const p = literals(node);
  if (node.type === "image") {
    const id = linkFileId(p.src);
    if (id) out.push({ fileId: id, nodeId: node.id, role: "image" });
  } else if (node.type === "connector") {
    for (const end of [p.fromEnd, p.toEnd]) {
      const id = linkFileId(end);
      if (id) out.push({ fileId: id, nodeId: node.id, role: "artboard" });
    }
  }
  return out;
}

/** Extract every linked-file reference from a Draw op-graph. */
export function drawGraphReferences(graph: OpGraph): DrawGraphReference[] {
  const out: DrawGraphReference[] = [];
  for (const node of Object.values(graph.nodes)) out.push(...refsOfNode(node));
  return out;
}

/** Just the distinct linked `fileId`s (the common case for bundle resolution). */
export function drawGraphLinkedFileIds(input: OpGraph): string[] {
  return [...new Set(drawGraphReferences(input).map((r) => r.fileId))];
}
