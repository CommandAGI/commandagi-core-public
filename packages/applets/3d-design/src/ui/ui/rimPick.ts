import type { RebuildResult } from "../model/rebuild";
import type { PickHit } from "../store/document";

/** A round edge of a body: its circle, and its index among the body's edges (an `EdgeSel`). */
export interface Rim {
  bodyId: string;
  edgeIndex: number;
  center: [number, number, number];
  normal: [number, number, number];
  radius: number;
}

/**
 * The hole a click names: the round edge clicked, or the face clicked when the face has one hole in it (its rims all
 * share one centre), so a person need not hit a thin edge. `"several"`: the face has more than one hole. null: no
 * round edge.
 */
export function rimOfHit(r: RebuildResult, hit: PickHit): Rim | "several" | null {
  // A sketch or a body is never a rim: those picks are armed by kinds this is not asked of.
  if (!("edge" in hit) && !("face" in hit)) return null;
  const bodyId = "edge" in hit ? hit.edge.bodyId : hit.face.bodyId;
  const body = r.bodies.find((b) => b.id === bodyId);
  if (!body) return null;
  const edges = r.occ.getEdges(body.shape);
  const circle = (e: unknown) => {
    const c = r.occ.getEdgeGeometryData(e as never);
    return c && (c.type === "circle" || c.type === "arc") ? c : null;
  };
  const rim = (index: number): Rim | null => {
    const c = edges[index] !== undefined ? circle(edges[index]) : null;
    return c ? { bodyId, edgeIndex: index, center: [...c.center] as Rim["center"], normal: [...c.normal] as Rim["normal"], radius: c.radius } : null;
  };
  if ("edge" in hit) return rim(hit.edge.edgeIndex);
  const face = r.occ.getFaces(body.shape)[hit.face.faceIndex];
  if (face === undefined) return null;
  // The face's round edges, found again among the body's edges by their circles (a face's edge handles are its own).
  const key = (c: { center: readonly number[]; radius: number }) => `${c.center.map((v) => v.toFixed(4)).join(",")}|${c.radius.toFixed(4)}`;
  const onFace = new Set(r.occ.getEdges(face).flatMap((e) => circle(e) ?? []).map(key));
  const rims = edges.flatMap((_, i) => rim(i) ?? []).filter((c) => onFace.has(key(c)));
  if (new Set(rims.map((c) => c.center.map((v) => v.toFixed(3)).join(","))).size > 1) return "several";
  return rims[0] ?? null;
}
