// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { MeshData } from "../../kernel/occ/api";

/**
 * Wavefront OBJ export — pure (no DOM, no kernel).
 */

function f(n: number): string {
  // ~6 significant digits, finite fallback to 0
  return Number.isFinite(n) ? n.toFixed(6) : "0.000000";
}

/**
 * Emit a single Wavefront OBJ for all bodies into one shared global vertex list.
 *
 * Each body's vertices are written as `v x y z` lines, then its triangles as
 * `f a b c` lines using 1-based vertex indices offset by the cumulative vertex
 * count of all previously-written bodies.
 */
export function meshesToObj(meshes: { mesh: MeshData }[], name = "part"): string {
  const lines: string[] = [];
  lines.push("# CommandAGI OBJ export");
  lines.push(`o ${name}`);

  let offset = 0;
  for (const { mesh } of meshes) {
    const { positions, indices } = mesh;
    const vertCount = Math.floor(positions.length / 3);

    for (let v = 0; v < vertCount; v++) {
      const i = v * 3;
      lines.push(`v ${f(positions[i])} ${f(positions[i + 1])} ${f(positions[i + 2])}`);
    }

    const triCount = Math.floor(indices.length / 3);
    for (let t = 0; t < triCount; t++) {
      const a = indices[t * 3] + offset + 1;
      const b = indices[t * 3 + 1] + offset + 1;
      const c = indices[t * 3 + 2] + offset + 1;
      lines.push(`f ${a} ${b} ${c}`);
    }

    offset += vertCount;
  }

  return lines.join("\n") + "\n";
}
