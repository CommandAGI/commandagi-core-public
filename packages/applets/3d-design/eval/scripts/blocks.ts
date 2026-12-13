// A document of independent bodies, for the document session's test and its latency (./document-session.test.ts,
// ./session-latency.ts): an edit of one block changes one body.
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";

/** A base plate and `n` blocks, each a body of its own; `sizes` sets block i's height. */
export function blocks(n: number, sizes: Record<number, number> = {}): string {
  // One id for every text: newDocument names each document anew.
  let d = addFeature({ ...newDocument("Blocks"), id: "doc_blocks" }, { id: "base", name: "Base", type: "box", center: [0, 0, -5], size: [40 * n + 40, 60, 10], operation: "new" } as never);
  for (let i = 0; i < n; i++)
    d = addFeature(d, { id: `block${i}`, name: `Block ${i}`, type: "box", center: [-20 * n + 40 * i + 20, 0, 10], size: [20, 20, sizes[i] ?? 10], operation: "new" } as never);
  return serializeDocument(d);
}
