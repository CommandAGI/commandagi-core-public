// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { MeshData } from "../../kernel/occ/api";

/**
 * ASCII STL export — pure (no DOM, no kernel).
 */

function f(n: number): string {
  // ~6 significant digits, finite fallback to 0
  return Number.isFinite(n) ? n.toFixed(6) : "0.000000";
}

/**
 * Emit a single ASCII STL `solid <name> ... endsolid <name>` block for one mesh.
 * Facet normals are computed per-triangle from vertex positions.
 */
export function meshToStlSolid(mesh: MeshData, name: string): string {
  const lines: string[] = [];
  lines.push(`solid ${name}`);
  appendFacets(lines, mesh);
  lines.push(`endsolid ${name}`);
  return lines.join("\n") + "\n";
}

/**
 * Concatenate all bodies' triangles into a SINGLE solid block.
 */
export function meshesToStl(meshes: { mesh: MeshData }[], name = "part"): string {
  const lines: string[] = [];
  lines.push(`solid ${name}`);
  for (const { mesh } of meshes) {
    appendFacets(lines, mesh);
  }
  lines.push(`endsolid ${name}`);
  return lines.join("\n") + "\n";
}

function appendFacets(lines: string[], mesh: MeshData): void {
  const { positions, indices } = mesh;
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;

    const ax = positions[i0],
      ay = positions[i0 + 1],
      az = positions[i0 + 2];
    const bx = positions[i1],
      by = positions[i1 + 1],
      bz = positions[i1 + 2];
    const cx = positions[i2],
      cy = positions[i2 + 1],
      cz = positions[i2 + 2];

    // edge vectors
    const ux = bx - ax,
      uy = by - ay,
      uz = bz - az;
    const vx = cx - ax,
      vy = cy - ay,
      vz = cz - az;

    // cross product u x v
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;

    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 0) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 0;
    }

    lines.push(`facet normal ${f(nx)} ${f(ny)} ${f(nz)}`);
    lines.push(`  outer loop`);
    lines.push(`    vertex ${f(ax)} ${f(ay)} ${f(az)}`);
    lines.push(`    vertex ${f(bx)} ${f(by)} ${f(bz)}`);
    lines.push(`    vertex ${f(cx)} ${f(cy)} ${f(cz)}`);
    lines.push(`  endloop`);
    lines.push(`endfacet`);
  }
}
