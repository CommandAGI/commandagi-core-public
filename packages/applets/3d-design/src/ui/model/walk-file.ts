// THE WALK FILE'S CODE (docs/fpv-walker.md § decisions 4), written by the 3D editor's own writer (`writeBackThreeD`), so
// the file is the editor's like any other: entering Walk again writes only the walker's `at` and `yaw` literals (and
// `ghost` when it is asked), the smallest change. The document it writes is world/walk-file.js walkDocument.
import type { OpGraph } from "@commandagi/document/graph";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { walkDocument, walkMoved } from "@commandagi/world/walk-file.js";
import { emptyThreeD, writeBackThreeD } from "./code-source";

export interface WalkPlace {
  /** Where the walker stands, metres. */
  at: [number, number, number];
  /** Where it faces, radians about z from +x. */
  yaw: number;
  /** A ghost (not drawn, touches only fixed bodies), or not; absent: the file's own. */
  ghost?: boolean;
}

/** The code of a new walk file that places `walked` (its ref from the walk file, or its address) and stands the walker. */
export function walkFileCode(opts: { walked: string; name?: string } & WalkPlace): string {
  const made = walkDocument(opts) as { name: string; features: ThreeDDocument["features"]; scene: Record<string, unknown> };
  const before = emptyThreeD(made.name);
  const after = { ...before, features: made.features, scene: made.scene } as ThreeDDocument;
  const r = writeBackThreeD("", { id: "", nodes: {} } as unknown as OpGraph, before, after, made.name);
  if (r.kind !== "ok") throw Error(`the walk file cannot be written: ${r.reason}`);
  return r.text;
}

/**
 * The walk file's code `text` (whose run declared `doc`, `graph`) with the walker moved: only `at`, `yaw` and, when
 * given, `ghost` change.
 */
export function walkFileMovedCode(text: string, graph: OpGraph, doc: ThreeDDocument, place: WalkPlace): string {
  const after = walkMoved(doc, place) as ThreeDDocument;
  const r = writeBackThreeD(text, graph, doc, after, doc.name);
  if (r.kind !== "ok") throw Error(`the walker cannot be moved in the file: ${r.reason}`);
  return r.text;
}
