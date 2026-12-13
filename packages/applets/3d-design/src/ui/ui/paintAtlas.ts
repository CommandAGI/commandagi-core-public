// Build a per-vertex UV ATLAS for a body mesh: each OCC face is packed into its own tile, with the
// vertex's face-local (OCC surface) UV remapped into that tile. This unwraps curved faces (a cylinder
// side becomes a flat rectangle), so painting at a raycast's interpolated atlas-UV wraps the surface
// correctly. Deterministic, so PaintMode and the main viewport produce identical atlases.

import type { MeshData } from "../kernel/occ/api";

export function buildAtlasUVs(mesh: MeshData): Float32Array {
  const n = mesh.positions.length / 3;
  const out = new Float32Array(n * 2);
  const groups = mesh.faceGroups;
  const uv = mesh.uv;
  // OCC B-rep bodies arrive with a real per-face atlas (faceGroups + surface UVs). Everything else (mesh
  // bodies, sculpted bodies) is unwrapped up front by `unwrapMesh` (see model/meshUnwrap) into a real
  // seam-cut atlas whose UVs travel WITH the geometry — so by the time paint asks, `mesh.uv` is always a
  // genuine unwrap, never a runtime projection. If a mesh somehow reaches here without either, we leave
  // the UVs at zero rather than fabricate a projection.
  if (!groups || !uv || uv.length < n * 2) return out;

  const F = groups.length;
  const cols = Math.max(1, Math.ceil(Math.sqrt(F)));
  const rows = Math.max(1, Math.ceil(F / cols));
  const tileW = 1 / cols;
  const tileH = 1 / rows;
  const gutter = 0.03; // keep paint off the tile seams

  for (let f = 0; f < F; f++) {
    const g = groups[f]!;
    const vStart = g.vStart ?? 0;
    const vCount = g.vCount ?? 0;
    const col = f % cols;
    const row = Math.floor(f / cols);
    const ox = col * tileW + tileW * gutter;
    const oy = row * tileH + tileH * gutter;
    const iw = tileW * (1 - 2 * gutter);
    const ih = tileH * (1 - 2 * gutter);
    const uRange = (g.uMax ?? 0) - (g.uMin ?? 0) || 1;
    const vRange = (g.vMax ?? 0) - (g.vMin ?? 0) || 1;
    for (let i = 0; i < vCount; i++) {
      const vi = vStart + i;
      const fu = (uv[vi * 2]! - (g.uMin ?? 0)) / uRange;
      const fv = (uv[vi * 2 + 1]! - (g.vMin ?? 0)) / vRange;
      out[vi * 2] = ox + fu * iw;
      out[vi * 2 + 1] = oy + fv * ih;
    }
  }
  return out;
}
