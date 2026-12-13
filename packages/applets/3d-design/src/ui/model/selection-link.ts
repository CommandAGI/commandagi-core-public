/**
 * ONE SELECTION, TWO VIEWS: the body picked in the viewport and the feature's row in the Tree are the same thing
 * (owner, 2026-11-21). A body is named by the feature that made it (`<feature>`, `<feature>:2`; a placed model's
 * triangles carry their placement's id), so each side is found from the other without a second record.
 */
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { RebuildResult } from "./rebuild";

type Built = Pick<RebuildResult, "bodies" | "meshBodies"> | null | undefined;

/** The Tree's row of a feature: a code part's features are one row, its own (`FeatureTree`). */
function rowOf(doc: ThreeDDocument, id: string | undefined): string | null {
  const f = id ? doc.features[id] : undefined;
  return f ? (f.declaredBy?.id ?? f.id) : null;
}

/** The feature whose row stands for a body: the feature that made it. */
export function featureOfBody(doc: ThreeDDocument, built: Built, bodyId: string | null): string | null {
  if (!bodyId) return null;
  const mesh = built?.meshBodies.find((m) => m.id === bodyId);
  if (mesh) return rowOf(doc, mesh.featureId) ?? rowOf(doc, mesh.featureId.split("/")[0]);
  const body = built?.bodies.find((b) => b.id === bodyId);
  const madeBy = bodyId.replace(/:\d+$/, "");
  return rowOf(doc, madeBy) ?? rowOf(doc, body?.featureIds[0]) ?? rowOf(doc, madeBy.split("/")[0]);
}

/** Whether `bodyId` is one of the bodies a feature's row stands for. */
export function bodyOfFeatureRow(doc: ThreeDDocument, built: Built, featureId: string, bodyId: string | null): boolean {
  return !!bodyId && featureOfBody(doc, built, bodyId) === featureId;
}

/** The body a feature's row selects in the viewport: the first it made, or null (a sketch, a datum, a cut). */
export function bodyOfFeature(doc: ThreeDDocument, built: Built, featureId: string): string | null {
  for (const b of built?.bodies ?? []) if (featureOfBody(doc, built, b.id) === featureId) return b.id;
  for (const m of built?.meshBodies ?? []) if (featureOfBody(doc, built, m.id) === featureId) return m.id;
  return null;
}
