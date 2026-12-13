// The 3D document as text, for what is exchanged rather than stored: the editor, the 3D design service and the agent's
// tools pass a document as the JSON of its graph (`./graph-body.ts`, every array inline), the graph a `.3d.tsx`
// declares. A document is stored only as code (`<name>.3d.tsx`, docs/formats.md § a 3D document in code).
import type { ThreeDDocument } from "./types";
import { documentOfGraphText, graphText } from "./data-files";

export function serializeDocument(doc: ThreeDDocument): string {
  return graphText(doc);
}

export function deserializeDocument(text: string | Uint8Array): ThreeDDocument {
  return documentOfGraphText(text);
}
