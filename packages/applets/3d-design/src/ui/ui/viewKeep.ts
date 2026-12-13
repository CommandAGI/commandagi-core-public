/**
 * WHICH VIEWS A REBUILD KEEPS. The viewport makes a body's view (its geometry and look, uploaded to the GPU) again only
 * when what it is made from changed: deleting the ceiling of an office of 155 bodies made every view again, about a
 * second of the page's thread (owner, 2026-11-21). These are the viewport's tests of "the same" (`Viewport.drawResult`),
 * apart so that a test holds them: a delete of a body nothing reads makes no view of another body again.
 */
import type { MeshBodyData } from "../model/rebuild";

export type BodyTriangles = { positions: Float32Array; normals: Float32Array; indices: Uint32Array; faceGroups?: { start: number; count: number }[]; uv?: Float32Array };

const sameArray = (a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Whether a solid's triangles are the ones its view was made from: then its view is kept. */
export function sameTriangles(a: BodyTriangles | undefined, b: BodyTriangles): boolean {
  if (!a) return false;
  if (a === b) return true;
  const groups = (g?: { start: number; count: number }[]) => (g ?? []).flatMap((x) => [x.start, x.count]);
  return sameArray(a.indices, b.indices) && sameArray(a.positions, b.positions) && sameArray(a.normals, b.normals) && sameArray(a.uv, b.uv) && sameArray(groups(a.faceGroups), groups(b.faceGroups));
}

/**
 * What a mesh body's view is made from: the rebuild's arrays and materials, the look its `<body>` gives it (`explicit`),
 * whether a cloth binds it, and whether it is drawn from vertices of its own (`ownVertices`: a deformed body). An
 * instance is its file's arrays, never its own vertices (which reading would make): its matrix is not an input, so a
 * moved placement keeps its view and only stands elsewhere. The same inputs (`sameInputs`), the view is kept.
 */
export function meshViewInputs(mb: MeshBodyData, look: { explicit: unknown; cloth: boolean; ownVertices: boolean }): unknown[] {
  const own = !!mb.instance && look.ownVertices;
  const arrays = mb.instance && !own ? [mb.instance.positions, mb.instance.normals, "instance"] : own ? [mb.instance!.positions, mb.instance!.normals, mb.instance!.matrix.join(",")] : [mb.positions, mb.normals, null];
  return [mb.featureId, ...arrays, mb.indices, mb.uv, mb.sourceUv, mb.sourceVertex, mb.sourceMaterial, mb.sourceMaterials, mb.sourceMaterialDefs, mb.materialGroups, mb.refinement, look.explicit ? JSON.stringify(look.explicit) : null, look.cloth];
}

export const sameInputs = (was: readonly unknown[] | undefined, now: readonly unknown[]): boolean => !!was && was.length === now.length && was.every((x, i) => x === now[i]);
