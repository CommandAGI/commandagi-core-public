// Automatic UV unwrap for arbitrary triangle meshes — the real atlas behind Paint for every body that
// ISN'T an OCC B-rep (sculpted bodies, imported GLB/OBJ/STL, generated mesh soup). B-rep bodies already
// carry a perfect per-face atlas from the kernel; this gives the same quality to everything else, with
// NO runtime projection: a genuine seam-cut, chart-packed unwrap whose UVs travel with the geometry.
//
// The pipeline is the standard one (xatlas-shaped, kept compact and dependency-free):
//   1. SEGMENT the mesh into near-flat CHARTS by growing regions of similar-facing triangles across
//      shared edges (so each chart is roughly developable → low-distortion when flattened).
//   2. FLATTEN each chart by projecting its vertices onto their area-weighted average-normal plane.
//   3. SPLIT vertices along chart boundaries (a boundary vertex gets one copy per incident chart) so
//      each chart owns an independent UV island — this is what makes real seams possible.
//   4. PACK the charts into the unit square with an area-proportional shelf packer (uniform texel
//      density + correct aspect) leaving gutters so brush bleed / bilinear filtering never crosses a seam.
//
// The result: continuous brush strokes flow across the whole interior of a chart, seams fall only on
// chart boundaries (as in any real unwrap), and there is zero pole-pinch or wrap smear. Deterministic and
// pure, so it can be baked once at mesh-creation time and persisted in the document.

export interface UnwrappedMesh {
  positions: Float32Array; // split geometry (boundary verts duplicated per chart)
  normals: Float32Array;
  indices: Uint32Array;
  uv: Float32Array; // packed 0..1 atlas UVs, parallel to `positions`
  /** Original input vertex for every seam-split output vertex (for remapping authored attributes). */
  sourceVertexIndices: Uint32Array;
}

/** Cosine of the max angle a triangle's normal may deviate from its chart's running normal to still join
 *  it (~60°). Smaller → flatter charts (less distortion, more seams); larger → fewer, more-distorted charts. */
const CHART_COS = 0.5;

export function unwrapMesh(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
): UnwrappedMesh {
  const triCount = (indices.length / 3) | 0;
  const vOrig = positions.length / 3;
  if (triCount === 0 || vOrig === 0) {
    return {
      positions,
      normals,
      indices,
      uv: new Float32Array(vOrig * 2),
      sourceVertexIndices: Uint32Array.from({ length: vOrig }, (_, index) => index),
    };
  }

  // ── 1a. Per-triangle normal + area ──────────────────────────────────────────────────────────────────
  const triN = new Float32Array(triCount * 3);
  const triArea = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3]!,
      b = indices[t * 3 + 1]!,
      c = indices[t * 3 + 2]!;
    const ax = positions[a * 3]!,
      ay = positions[a * 3 + 1]!,
      az = positions[a * 3 + 2]!;
    const ux = positions[b * 3]! - ax,
      uy = positions[b * 3 + 1]! - ay,
      uz = positions[b * 3 + 2]! - az;
    const vx = positions[c * 3]! - ax,
      vy = positions[c * 3 + 1]! - ay,
      vz = positions[c * 3 + 2]! - az;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    triArea[t] = 0.5 * len;
    if (len > 1e-20) {
      triN[t * 3] = nx / len;
      triN[t * 3 + 1] = ny / len;
      triN[t * 3 + 2] = nz / len;
    }
  }

  // ── 1b. Edge → incident-triangles adjacency (undirected). ───────────────────────────────────────────
  const edgeMap = new Map<number, number[]>();
  const ekey = (i: number, j: number) => (i < j ? i * vOrig + j : j * vOrig + i);
  const addEdge = (i: number, j: number, t: number) => {
    const k = ekey(i, j);
    const list = edgeMap.get(k);
    if (list) list.push(t);
    else edgeMap.set(k, [t]);
  };
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3]!,
      b = indices[t * 3 + 1]!,
      c = indices[t * 3 + 2]!;
    addEdge(a, b, t);
    addEdge(b, c, t);
    addEdge(c, a, t);
  }

  // ── 1c. Grow charts of similar-facing triangles across shared edges. ────────────────────────────────
  const chartOf = new Int32Array(triCount).fill(-1);
  const charts: number[][] = [];
  const neighbors = (t: number): number[] => {
    const a = indices[t * 3]!,
      b = indices[t * 3 + 1]!,
      c = indices[t * 3 + 2]!;
    const out: number[] = [];
    for (const [i, j] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      for (const nb of edgeMap.get(ekey(i, j)) ?? []) if (nb !== t) out.push(nb);
    }
    return out;
  };
  for (let s = 0; s < triCount; s++) {
    if (chartOf[s] !== -1) continue;
    const id = charts.length;
    const tris: number[] = [];
    let nx = 0,
      ny = 0,
      nz = 0; // running area-weighted chart normal
    const stack = [s];
    chartOf[s] = id;
    while (stack.length) {
      const t = stack.pop()!;
      tris.push(t);
      const w = triArea[t]! || 1e-9;
      nx += triN[t * 3]! * w;
      ny += triN[t * 3 + 1]! * w;
      nz += triN[t * 3 + 2]! * w;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const cnx = nx / nl,
        cny = ny / nl,
        cnz = nz / nl;
      for (const nb of neighbors(t)) {
        if (chartOf[nb] !== -1) continue;
        const d = triN[nb * 3]! * cnx + triN[nb * 3 + 1]! * cny + triN[nb * 3 + 2]! * cnz;
        if (d >= CHART_COS) {
          chartOf[nb] = id;
          stack.push(nb);
        }
      }
    }
    charts.push(tris);
  }

  // ── 2–3. Flatten + split: build per-chart UV islands with duplicated boundary vertices. ─────────────
  const outPos: number[] = [],
    outN: number[] = [],
    outIdx: number[] = [],
    sourceVertexIndices: number[] = [];
  const rawU: number[] = [],
    rawV: number[] = [];
  const ranges: {
    start: number;
    count: number;
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
  }[] = [];
  for (const tris of charts) {
    // Chart plane basis from the area-weighted average normal.
    let nx = 0,
      ny = 0,
      nz = 0;
    for (const t of tris) {
      const w = triArea[t]! || 1e-9;
      nx += triN[t * 3]! * w;
      ny += triN[t * 3 + 1]! * w;
      nz += triN[t * 3 + 2]! * w;
    }
    let nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-12) {
      nx = 0;
      ny = 0;
      nz = 1;
      nl = 1;
    }
    nx /= nl;
    ny /= nl;
    nz /= nl;
    // Tangent = up × N (choose an up not parallel to N), Bitangent = N × T.
    const upx = Math.abs(nz) < 0.9 ? 0 : 1,
      upy = 0,
      upz = Math.abs(nz) < 0.9 ? 1 : 0;
    let tx = upy * nz - upz * ny,
      ty = upz * nx - upx * nz,
      tz = upx * ny - upy * nx;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty,
      by = nz * tx - nx * tz,
      bz = nx * ty - ny * tx;

    const start = outPos.length / 3;
    let uMin = Infinity,
      uMax = -Infinity,
      vMin = Infinity,
      vMax = -Infinity;
    const local = new Map<number, number>(); // orig vertex → out index (within THIS chart only → seams)
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const ov = indices[t * 3 + k]!;
        let li = local.get(ov);
        if (li === undefined) {
          const px = positions[ov * 3]!,
            py = positions[ov * 3 + 1]!,
            pz = positions[ov * 3 + 2]!;
          const u = px * tx + py * ty + pz * tz;
          const v = px * bx + py * by + pz * bz;
          li = outPos.length / 3;
          local.set(ov, li);
          sourceVertexIndices.push(ov);
          outPos.push(px, py, pz);
          outN.push(normals[ov * 3] ?? 0, normals[ov * 3 + 1] ?? 0, normals[ov * 3 + 2] ?? 0);
          rawU.push(u);
          rawV.push(v);
          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
        }
        outIdx.push(li);
      }
    }
    ranges.push({ start, count: outPos.length / 3 - start, uMin, uMax, vMin, vMax });
  }

  // ── 4. Area-proportional shelf pack (uniform texel density, aspect-correct, gutters). ───────────────
  const n = ranges.length;
  const rects = ranges.map((r, i) => ({
    i,
    w: Math.max(r.uMax - r.uMin, 1e-6),
    h: Math.max(r.vMax - r.vMin, 1e-6),
  }));
  let totalArea = 0;
  for (const r of rects) totalArea += r.w * r.h;
  const gut = Math.sqrt(totalArea / Math.max(1, n)) * 0.06; // ~6% of the average chart dimension
  for (const r of rects) {
    r.w += 2 * gut;
    r.h += 2 * gut;
  }
  totalArea = 0;
  for (const r of rects) totalArea += r.w * r.h;
  const shelfWidth = Math.sqrt(totalArea) * 1.1; // roughly square packing
  rects.sort((a, b) => b.h - a.h); // tallest first → tidy shelves
  const place = new Map<number, { x: number; y: number }>();
  let x = 0,
    y = 0,
    shelfH = 0,
    packW = 0;
  for (const r of rects) {
    if (x + r.w > shelfWidth && x > 0) {
      y += shelfH;
      x = 0;
      shelfH = 0;
    }
    place.set(r.i, { x, y });
    x += r.w;
    shelfH = Math.max(shelfH, r.h);
    packW = Math.max(packW, x);
  }
  const packH = y + shelfH;
  const scale = Math.max(packW, packH) || 1; // normalize the packed extent into 0..1

  const uv = new Float32Array((outPos.length / 3) * 2);
  for (let ci = 0; ci < n; ci++) {
    const r = ranges[ci]!;
    const p = place.get(ci)!;
    for (let vi = r.start; vi < r.start + r.count; vi++) {
      const lu = rawU[vi]! - r.uMin + gut; // seat the chart content `gut` inside its packed rect
      const lv = rawV[vi]! - r.vMin + gut;
      uv[vi * 2] = (p.x + lu) / scale;
      uv[vi * 2 + 1] = (p.y + lv) / scale;
    }
  }

  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outN),
    indices: new Uint32Array(outIdx),
    uv,
    sourceVertexIndices: new Uint32Array(sourceVertexIndices),
  };
}
