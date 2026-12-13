/**
 * SUBDIVISION FOR THE BODY — the refinement that gives the torso somewhere to put rib-scale relief.
 *
 * WHY THIS EXISTS, measured rather than argued. hm08 spends its vertex budget on the face and the hands:
 * the median quad edge is 3.82 mm on the head and 3.82 mm on the hands, but **14.67 mm on the anterior
 * thorax** (measured here on the base mesh with the region predicate in
 * `docs/records/decisions/2026-08-26-the-runners-ribs-are-a-sampling-problem-before-they-are-a-physics-problem.md`;
 * that note reports 14.54 mm on a morphed neutral body). Published adult intercostal space width is
 * 17.4–19.7 mm, and a groove of that width needs two interior samples to have a floor rather than a
 * single aliased dip — about **6 mm**. The one region Jacob named is the coarsest part of the mesh, and
 * it is under-sampled by ~2.5×.
 *
 * THE NUMBER THE DECISION NOTE GOT WRONG, and it matters: **one refinement is not enough.** It takes the
 * anterior thorax from 14.67 mm to **7.40 mm** — which is not below 6 mm, so it does not cross its own
 * threshold. The note says "~7.3 mm, crossing the intercostal threshold"; 7.3 mm does not cross 6 mm, and
 * 2.5× under-sampling was never going to be fixed by a 2× refinement. **Level 2 reaches 3.71 mm** (p90
 * 5.70 mm, so the whole region is under the bar and not just its median). Level 2 is therefore the render
 * level; level 1 is a halfway house that costs 4× the geometry and buys nothing the threshold recognises.
 *
 * WHAT SUBDIVISION DOES NOT DO: it adds no anatomy. Catmull-Clark is a non-negative affine combination of
 * the cage, so every refined point lies inside the cage's convex hull and the operator is a low-pass
 * filter — it can only remove high-frequency content, never create it. Refinement makes a rib
 * REPRESENTABLE; a displacement channel baked from real anatomy is what would make one VISIBLE. Both
 * halves are asserted in `subdivision.test.ts` so nobody has to take this paragraph on trust.
 *
 * THE ORDER IS SKIN THE CAGE, THEN SUBDIVIDE — never subdivide, then skin. Subdividing a posed mesh
 * smooths the pose (the deformation gets low-passed along with everything else, so a bent elbow loses its
 * crease); skinning the cage and refining afterwards keeps the deformation exact and skins 14,517
 * vertices instead of 218,586. {@link refineMakeHumanSurface} enforces that in its SIGNATURE — it takes a
 * posed CAGE and has no overload accepting an already-refined mesh — and the render path carries the same
 * fact as data, on `MeshBodyData.refinement` (`ui/model/rebuild.ts`). It used to be declared instead as
 * `SkinBinding.space === "cage"`, a document string that nothing ever read; that field is now DELETED.
 *
 * THE PLAN IS PURE TOPOLOGY, so it is built once and applied to every body and every pose. hm08's
 * connectivity never changes — a `.target` moves vertices and cannot add or remove one — so the stencils,
 * the refined triangle list and the refined UVs are the same for a heavy sixty-year-old and a lean runner
 * mid-stride. Measured: building the level-2 plan costs ~0.5 s once; applying it costs ~44 ms.
 *
 * ACCUMULATION ORDER IS LOAD-BEARING, and this is the one thing here that is not obvious. hm08 is EXACTLY
 * mirror-symmetric — all 19,158 vertices pair with residual 0 in double precision, and every macro target
 * mirrors to the last bit. A refinement that sums a vertex's neighbours in mesh-traversal order breaks
 * that, because a vertex and its mirror partner meet their neighbours in different orders and floating
 * point addition is not associative: `model/subdiv.ts`'s `catmullClarkStep`, running on this same cage,
 * leaves a **3.41e-13 mm** residual. That is one ulp and it is harmless on its own — but it destroys the
 * sharpest anchor this port has, the one that catches index bugs, planar-unpack bugs and weight-scaling
 * bugs that nothing else in the suite notices. So {@link refineWeldedPositions} sums each stencil
 * **smallest magnitude first**. That is independently the least-error summation order, and it is also the
 * only order that survives the reflection: the mirrored stencil has the same magnitudes in the same
 * sorted order with every term negated, and IEEE round-to-nearest is odd-symmetric, so the sum comes out
 * exactly negated. Measured residual: **0**, at level 1 and at level 2.
 */

import { DM_TO_MM, type BaseMesh } from "./format";

/** The face group that holds the visible body — the same one `surface.ts` slices. */
const BODY_GROUP = "body";

/**
 * The deepest refinement this module will build.
 *
 * TWO, not five. Level 2 already samples the anterior thorax at 3.71 mm against a 17–20 mm intercostal
 * space — five samples across the groove — so a third level buys resolution nothing anatomical asks for
 * while taking the body to 3.4 million quads. `model/subdiv.ts`'s generic `subdivide` clamps at 5 because
 * it refines a hand-authored cage of a few dozen faces; this one starts at 13,378.
 */
export const MAX_SUBDIVISION_LEVEL = 2;

/**
 * One refinement level as a sparse matrix: refined value `i` is `Σ weight[p] · value[index[p]]` over
 * `p ∈ [offsets[i], offsets[i+1])`. CSR because the fan-in is small (6.25 non-zeros per row at level 1)
 * and the same rows are applied on every pose.
 */
export interface RefinementStencil {
  readonly outCount: number;
  readonly offsets: Uint32Array;
  readonly index: Uint32Array;
  readonly weight: Float64Array;
}

/** The refined body, as topology plus the stencils that carry a cage into it. */
export interface MakeHumanSubdivisionPlan {
  /** Refinement steps applied, ≥ 1. A plan at level 0 is not a plan; callers use the cage directly. */
  readonly level: number;
  /** Welded body vertices the cage has — 13,380. */
  readonly cageVertexCount: number;
  /** Split cage vertices the caller poses and hands to {@link refineMakeHumanSurface} — 14,517. */
  readonly surfaceVertexCount: number;
  /** Refined split vertices — one per unique (refined vertex, refined uv) pair. */
  readonly vertexCount: number;
  /** Refined quads. Level 1: 53,512. Level 2: 214,048. */
  readonly quadCount: number;
  /** Triangles over the refined split vertices, two per refined quad. */
  readonly indices: Uint32Array;
  /** Refined texture UVs, interleaved, parallel to the refined positions. */
  readonly uvs: Float64Array;
  /** Position stencils, one per level, each over the previous level's WELDED vertices. */
  readonly steps: readonly RefinementStencil[];
  /** Refined split vertex → refined welded vertex. The gather that produces render positions. */
  readonly splitSource: Uint32Array;
  /**
   * Split cage vertex → welded cage vertex, derived here from the base mesh's own face corners.
   *
   * Identical to `BodySurface.sourceVertex`, and `subdivision.test.ts` asserts that equality rather than
   * assuming it — two derivations of the same split agreeing is worth more than one of them being
   * called from the other.
   */
  readonly cageWeld: Uint32Array;
}

// =================================================================================================
// Topology refinement
// =================================================================================================

/**
 * Which rule refines a value.
 *
 * `catmull-clark` is the surface rule and belongs to POSITIONS. `linear` — face point at the centroid,
 * edge point at the midpoint, vertex point unmoved — belongs to UVs, and that is not a shortcut. A UV
 * layout is a chart, not a shape: smoothing it would pull texels away from the atlas islands MakeHuman
 * authored, shrink every island slightly at its border, and do it asymmetrically at a seam (where the UV
 * mesh has a boundary edge and the position mesh does not). Linear refinement reproduces the cage's own
 * bilinear interpolation exactly, which is what a texture lookup already assumes.
 */
type RefinementRule = "catmull-clark" | "linear";

interface RefinedTopology {
  /** Refined quad corners, 4 per face, indexing the refined value array. */
  readonly corners: Uint32Array;
  readonly stencil: RefinementStencil;
}

/**
 * Refine an all-quad corner array once.
 *
 * Both rules walk the SAME loops in the SAME order, so a position refinement and a UV refinement of the
 * same face list produce refined faces that correspond one-for-one by index. That correspondence is the
 * whole reason UVs can be refined separately from positions at all: the two meshes have different vertex
 * counts (a UV seam is one position edge and two UV edges) but identical face structure.
 */
function refineQuads(
  corners: Uint32Array,
  valueCount: number,
  rule: RefinementRule,
): RefinedTopology {
  const faceCount = corners.length / 4;

  // Edges, keyed by the ordered endpoint pair. `valueCount` reaches 214,050 at level 2, so the key needs
  // 18 bits per endpoint — a Number key stays exact well past that and a string key would dominate the
  // build time.
  const edgeOf = new Map<number, number>();
  const edgeA: number[] = [];
  const edgeB: number[] = [];
  const edgeFaceCount: number[] = [];
  const edgeFaces: number[][] = [];
  const faceEdge = new Uint32Array(faceCount * 4);
  for (let f = 0; f < faceCount; f++) {
    for (let k = 0; k < 4; k++) {
      const a = corners[f * 4 + k]!;
      const b = corners[f * 4 + ((k + 1) & 3)]!;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * 0x40000000 + hi;
      let e = edgeOf.get(key);
      if (e === undefined) {
        e = edgeA.length;
        edgeOf.set(key, e);
        edgeA.push(lo);
        edgeB.push(hi);
        edgeFaceCount.push(0);
        edgeFaces.push([]);
      }
      edgeFaceCount[e] = edgeFaceCount[e]! + 1;
      edgeFaces[e]!.push(f);
      faceEdge[f * 4 + k] = e;
    }
  }
  const edgeCount = edgeA.length;

  const vertexFaces: number[][] = Array.from({ length: valueCount }, () => []);
  const vertexEdges: number[][] = Array.from({ length: valueCount }, () => []);
  for (let f = 0; f < faceCount; f++)
    for (let k = 0; k < 4; k++) vertexFaces[corners[f * 4 + k]!]!.push(f);
  for (let e = 0; e < edgeCount; e++) {
    vertexEdges[edgeA[e]!]!.push(e);
    vertexEdges[edgeB[e]!]!.push(e);
  }

  // Refined value order: [original vertices | face points | edge points]. Same order `subdiv.ts` uses,
  // so the two implementations can be compared point-for-point.
  const outCount = valueCount + faceCount + edgeCount;
  const rows: Map<number, number>[] = new Array(outCount);
  const add = (row: Map<number, number>, i: number, w: number): void => {
    row.set(i, (row.get(i) ?? 0) + w);
  };

  // Face point: the centroid, under both rules.
  for (let f = 0; f < faceCount; f++) {
    const row = new Map<number, number>();
    for (let k = 0; k < 4; k++) add(row, corners[f * 4 + k]!, 0.25);
    rows[valueCount + f] = row;
  }

  // Edge point. Catmull-Clark averages the two endpoints with the two adjacent face points; a boundary
  // edge (one adjacent face) takes the midpoint, which is also the linear rule everywhere.
  for (let e = 0; e < edgeCount; e++) {
    const row = new Map<number, number>();
    if (rule === "catmull-clark" && edgeFaceCount[e]! === 2) {
      add(row, edgeA[e]!, 0.25);
      add(row, edgeB[e]!, 0.25);
      // ((pa+pb)/2 + (f0+f1)/2)/2, with each face point a corner centroid: 1/2 · 1/2 · 1/4 per corner.
      for (const f of edgeFaces[e]!)
        for (let k = 0; k < 4; k++) add(row, corners[f * 4 + k]!, 0.0625);
    } else {
      add(row, edgeA[e]!, 0.5);
      add(row, edgeB[e]!, 0.5);
    }
    rows[valueCount + faceCount + e] = row;
  }

  // Vertex point.
  for (let v = 0; v < valueCount; v++) {
    const row = new Map<number, number>();
    const faces = vertexFaces[v]!;
    const edges = vertexEdges[v]!;
    const n = faces.length;
    if (rule === "linear" || n === 0) {
      // Linear keeps the value where it is; an isolated value has no neighbourhood to average with, and
      // inventing one would move a vertex that nothing touches.
      add(row, v, 1);
    } else if (edges.length !== n) {
      // NOT a boundary rule — a refusal, and deliberately so. hm08's body group is a CLOSED surface:
      // measured V=13,380, E=26,756, F=13,378, Euler characteristic 2, zero boundary edges and zero
      // non-manifold edges. A vertex whose edge count differs from its face count therefore means the
      // `body` group is no longer the thing this module was measured against, and Catmull-Clark's
      // boundary rule would quietly produce a *different* surface with the right vertex count. There is
      // no correct silent answer here, and an untested branch that only ever runs after someone else's
      // mistake is worse than none. `subdivision.test.ts` asserts the closure this rests on.
      throw new Error(
        `cage vertex ${v} has ${edges.length} edges around ${n} faces — the body group is no longer a ` +
          `closed surface (it has Euler characteristic 2 and no boundary edges as shipped)`,
      );
    } else {
      // Interior: new = (F + 2R + (n−3)P)/n, with F the mean of the incident face points and R the mean
      // of the incident edge MIDPOINTS (not edge points — that is the standard rule and the one
      // `subdiv.ts` implements).
      for (const f of faces)
        for (let k = 0; k < 4; k++) add(row, corners[f * 4 + k]!, 0.25 / n / n);
      for (const e of edges) {
        const other = edgeA[e]! === v ? edgeB[e]! : edgeA[e]!;
        add(row, v, 1 / (edges.length * n));
        add(row, other, 1 / (edges.length * n));
      }
      add(row, v, (n - 3) / n);
    }
    rows[v] = row;
  }

  const offsets = new Uint32Array(outCount + 1);
  for (let i = 0; i < outCount; i++) offsets[i + 1] = offsets[i]! + rows[i]!.size;
  const nnz = offsets[outCount]!;
  const index = new Uint32Array(nnz);
  const weight = new Float64Array(nnz);
  let p = 0;
  for (let i = 0; i < outCount; i++)
    for (const [j, w] of rows[i]!) {
      index[p] = j;
      weight[p] = w;
      p++;
    }

  // Each face becomes four quads: (corner, next edge point, face point, previous edge point).
  const outCorners = new Uint32Array(faceCount * 16);
  let q = 0;
  for (let f = 0; f < faceCount; f++) {
    const facePoint = valueCount + f;
    for (let k = 0; k < 4; k++) {
      outCorners[q++] = corners[f * 4 + k]!;
      outCorners[q++] = valueCount + faceCount + faceEdge[f * 4 + k]!;
      outCorners[q++] = facePoint;
      outCorners[q++] = valueCount + faceCount + faceEdge[f * 4 + ((k + 3) & 3)]!;
    }
  }

  return { corners: outCorners, stencil: { outCount, offsets, index, weight } };
}

// =================================================================================================
// The plan
// =================================================================================================

/** Body-group quad corners as vertex indices and as uv indices, straight off the base mesh. */
function bodyCorners(base: BaseMesh): { vertices: Uint32Array; uvs: Uint32Array } {
  const group = base.groups.find((g) => g.name === BODY_GROUP);
  if (!group) throw new Error(`base mesh has no ${JSON.stringify(BODY_GROUP)} face group`);
  const vertices = new Uint32Array(group.faces.length * 4);
  const uvs = new Uint32Array(group.faces.length * 4);
  for (let i = 0; i < group.faces.length; i++) {
    const o = group.faces[i]! * 4;
    for (let k = 0; k < 4; k++) {
      const v = base.faceVertices[o + k]!;
      if (v >= base.bodyVertexCount)
        throw new Error(
          `body face references vertex ${v}, outside the body range [0, ${base.bodyVertexCount})`,
        );
      vertices[i * 4 + k] = v;
      uvs[i * 4 + k] = base.faceUvs[o + k]!;
    }
  }
  return { vertices, uvs };
}

/**
 * Split a quad corner list at its UV seams: one output vertex per unique (vertex, uv) pair.
 *
 * The same operation `surface.ts` performs on the cage, applied here to the REFINED corner lists. It is
 * separate rather than shared because `buildBodySurface` takes a full 19,158-vertex array in decimetres
 * and slices the body group out of it — a signature that has no meaning one refinement level down.
 * `subdivision.test.ts` pins the two together by asserting they produce the same split on the cage.
 */
function splitAtUvSeams(
  vertexCorners: Uint32Array,
  uvCorners: Uint32Array,
  uvs: Float64Array,
): { splitSource: Uint32Array; splitUv: Float64Array; corners: Uint32Array } {
  const pairIndex = new Map<number, number>();
  const source: number[] = [];
  const outUv: number[] = [];
  const corners = new Uint32Array(vertexCorners.length);
  for (let c = 0; c < vertexCorners.length; c++) {
    const v = vertexCorners[c]!;
    const t = uvCorners[c]!;
    // One exact integer key per pair. Level 2 reaches 214,050 vertices and 230k uvs, so 2^19 is not
    // enough and 2^30 is; the product stays far inside the 2^53 a Number represents exactly.
    const key = v * 0x40000000 + t;
    let id = pairIndex.get(key);
    if (id === undefined) {
      id = source.length;
      pairIndex.set(key, id);
      source.push(v);
      outUv.push(uvs[t * 2]!, uvs[t * 2 + 1]!);
    }
    corners[c] = id;
  }
  return {
    splitSource: Uint32Array.from(source),
    splitUv: Float64Array.from(outUv),
    corners,
  };
}

/** Plans are pure functions of a base mesh's topology, so they are cached per (base, level). */
const planCache = new WeakMap<BaseMesh, Map<number, MakeHumanSubdivisionPlan>>();

/**
 * Build (or return the cached) refinement plan for a base mesh at `level`.
 *
 * `level` must be 1..{@link MAX_SUBDIVISION_LEVEL}. Level 0 throws rather than returning an identity
 * plan: "no subdivision" is the absence of a plan, and an identity plan would make every consumer carry a
 * branch for a case that has no geometry to describe.
 */
export function makeHumanSubdivisionPlan(base: BaseMesh, level: number): MakeHumanSubdivisionPlan {
  if (!Number.isInteger(level) || level < 1 || level > MAX_SUBDIVISION_LEVEL)
    throw new Error(
      `subdivision level ${level} is not an integer in 1..${MAX_SUBDIVISION_LEVEL} — level 0 means no plan`,
    );
  let byLevel = planCache.get(base);
  if (!byLevel) planCache.set(base, (byLevel = new Map()));
  const cached = byLevel.get(level);
  if (cached) return cached;

  const cage = bodyCorners(base);
  const cageSplit = splitAtUvSeams(cage.vertices, cage.uvs, base.uvs);

  let vertexCorners = cage.vertices;
  let uvCorners = cage.uvs;
  let vertexCount = base.bodyVertexCount;
  let uvValues = base.uvs;
  let uvCount = base.uvCount;
  const steps: RefinementStencil[] = [];
  for (let i = 0; i < level; i++) {
    const positions = refineQuads(vertexCorners, vertexCount, "catmull-clark");
    const texture = refineQuads(uvCorners, uvCount, "linear");
    steps.push(positions.stencil);
    // The UV values themselves are refined immediately — they do not depend on the body, so they are
    // baked into the plan rather than recomputed per rebuild.
    uvValues = applyStencilPlanar(texture.stencil, uvValues, 2);
    uvCount = texture.stencil.outCount;
    vertexCorners = positions.corners;
    uvCorners = texture.corners;
    vertexCount = positions.stencil.outCount;
  }

  const split = splitAtUvSeams(vertexCorners, uvCorners, uvValues);
  const quadCount = vertexCorners.length / 4;
  const indices = new Uint32Array(quadCount * 6);
  for (let f = 0; f < quadCount; f++) {
    const a = split.corners[f * 4]!;
    const b = split.corners[f * 4 + 1]!;
    const c = split.corners[f * 4 + 2]!;
    const d = split.corners[f * 4 + 3]!;
    indices[f * 6] = a;
    indices[f * 6 + 1] = b;
    indices[f * 6 + 2] = c;
    indices[f * 6 + 3] = a;
    indices[f * 6 + 4] = c;
    indices[f * 6 + 5] = d;
  }

  const plan: MakeHumanSubdivisionPlan = {
    level,
    cageVertexCount: base.bodyVertexCount,
    surfaceVertexCount: cageSplit.splitSource.length,
    vertexCount: split.splitSource.length,
    quadCount,
    indices,
    uvs: split.splitUv,
    steps,
    splitSource: split.splitSource,
    cageWeld: cageSplit.splitSource,
  };
  byLevel.set(level, plan);
  return plan;
}

// =================================================================================================
// Applying a plan
// =================================================================================================

/** Sum a stencil row for one component in traversal order. Used for UVs, where order cannot matter. */
function applyStencilPlanar(
  stencil: RefinementStencil,
  values: Float64Array,
  dim: number,
): Float64Array {
  const out = new Float64Array(stencil.outCount * dim);
  for (let i = 0; i < stencil.outCount; i++) {
    for (let c = 0; c < dim; c++) {
      let acc = 0;
      for (let p = stencil.offsets[i]!; p < stencil.offsets[i + 1]!; p++)
        acc += stencil.weight[p]! * values[stencil.index[p]! * dim + c]!;
      out[i * dim + c] = acc;
    }
  }
  return out;
}

/**
 * Apply one position stencil, summing each row SMALLEST MAGNITUDE FIRST.
 *
 * The ordering is the module comment's load-bearing detail: it is the least-error summation order and the
 * only one under which the refinement of an exactly mirror-symmetric cage is itself exactly
 * mirror-symmetric. An insertion sort over the row rather than a comparator sort: rows hold 6.25 terms on
 * average and 14 at worst, so the whole thing stays in a stack buffer and costs ~44 ms at level 2 against
 * ~1.9 ms for the unordered sum. Buying the anchor for 40 ms on a rebuild is trivially worth it; buying
 * it inside a per-frame pose loop would not be, which is exactly why the plan is built once.
 */
function refineWeldedPositions(stencil: RefinementStencil, values: Float64Array): Float64Array {
  const out = new Float64Array(stencil.outCount * 3);
  const term = new Float64Array(64);
  for (let i = 0; i < stencil.outCount; i++) {
    const lo = stencil.offsets[i]!;
    const hi = stencil.offsets[i + 1]!;
    if (hi - lo > term.length)
      throw new Error(`stencil row ${i} has ${hi - lo} terms, over the ${term.length}-term buffer`);
    for (let c = 0; c < 3; c++) {
      let n = 0;
      for (let p = lo; p < hi; p++) {
        const t = stencil.weight[p]! * values[stencil.index[p]! * 3 + c]!;
        const magnitude = t < 0 ? -t : t;
        let k = n;
        while (k > 0) {
          const previous = term[k - 1]!;
          if ((previous < 0 ? -previous : previous) <= magnitude) break;
          term[k] = previous;
          k--;
        }
        term[k] = t;
        n++;
      }
      let acc = 0;
      for (let k = 0; k < n; k++) acc += term[k]!;
      out[i * 3 + c] = acc;
    }
  }
  return out;
}

/**
 * The cage in the welded form a stencil consumes, gathered from the split surface the caller poses.
 *
 * A UV seam duplicates a vertex's POSITION, so every split copy of one welded vertex must carry the same
 * coordinates — before posing because the split copies them, and after posing because linear blend
 * skinning is a pure function of the position and the weights, and the weights travel on `sourceVertex`,
 * which is the very thing that made them copies. So a disagreement here is not a rounding artefact: it
 * means the deform treated a seam as two points, and the refined surface would tear along it. That throws
 * rather than picking one, because picking one hides a torn mesh behind a plausible render.
 */
function weldPosedCage(
  plan: MakeHumanSubdivisionPlan,
  splitPositions: ArrayLike<number>,
  sourceVertex: ArrayLike<number>,
): Float64Array {
  if (splitPositions.length !== plan.surfaceVertexCount * 3)
    throw new Error(
      `expected ${plan.surfaceVertexCount} split positions, got ${splitPositions.length / 3}`,
    );
  if (sourceVertex.length !== plan.surfaceVertexCount)
    throw new Error(
      `expected ${plan.surfaceVertexCount} source-vertex entries, got ${sourceVertex.length}`,
    );
  const cage = new Float64Array(plan.cageVertexCount * 3);
  const seen = new Uint8Array(plan.cageVertexCount);
  for (let s = 0; s < plan.surfaceVertexCount; s++) {
    const v = sourceVertex[s]!;
    if (v >= plan.cageVertexCount)
      throw new Error(`source vertex ${v} is outside the cage [0, ${plan.cageVertexCount})`);
    const x = splitPositions[s * 3]!;
    const y = splitPositions[s * 3 + 1]!;
    const z = splitPositions[s * 3 + 2]!;
    if (seen[v]) {
      if (cage[v * 3] !== x || cage[v * 3 + 1] !== y || cage[v * 3 + 2] !== z)
        throw new Error(
          `split copies of cage vertex ${v} disagree — the UV seam was posed as two separate points`,
        );
      continue;
    }
    seen[v] = 1;
    cage[v * 3] = x;
    cage[v * 3 + 1] = y;
    cage[v * 3 + 2] = z;
  }
  for (let v = 0; v < plan.cageVertexCount; v++)
    if (!seen[v]) throw new Error(`cage vertex ${v} has no split copy — the surface is incomplete`);
  return cage;
}

/**
 * Refine a posed (or rest) cage-resolution surface into the refined render positions.
 *
 * `splitPositions` and `sourceVertex` are exactly what `MakeHumanMesh` already carries, so the end-to-end
 * order is: skin the 14,517-vertex cage surface with the shipped weights (which is what the viewport
 * already does), then call this. Nothing between the two steps needs to know about subdivision.
 */
export function refineMakeHumanSurface(
  plan: MakeHumanSubdivisionPlan,
  splitPositions: ArrayLike<number>,
  sourceVertex: ArrayLike<number>,
): Float64Array {
  let welded = weldPosedCage(plan, splitPositions, sourceVertex);
  for (const step of plan.steps) welded = refineWeldedPositions(step, welded);
  const out = new Float64Array(plan.vertexCount * 3);
  for (let s = 0; s < plan.vertexCount; s++) {
    const v = plan.splitSource[s]! * 3;
    out[s * 3] = welded[v]!;
    out[s * 3 + 1] = welded[v + 1]!;
    out[s * 3 + 2] = welded[v + 2]!;
  }
  return out;
}

/**
 * The welded body cage in millimetres, straight off a morphed full-mesh array.
 *
 * The measurement path and the mirror anchor want the cage without the UV split in the way; `surface.ts`
 * only ever produces the split form because that is what a GPU wants.
 */
export function bodyCagePositions(base: BaseMesh, morphed: Float64Array): Float64Array {
  if (morphed.length !== base.vertexCount * 3)
    throw new Error(`bodyCagePositions needs all ${base.vertexCount} vertices`);
  const out = new Float64Array(base.bodyVertexCount * 3);
  for (let i = 0; i < out.length; i++) out[i] = morphed[i]! * DM_TO_MM;
  return out;
}

/** The body's quad corners, welded — the control cage's faces. Exposed for measurement and tests. */
export function bodyCageQuads(base: BaseMesh): Uint32Array {
  return bodyCorners(base).vertices;
}

/** The refined welded quad corners at `level`, for measuring the refined mesh's own edge lengths. */
export function refinedCageQuads(base: BaseMesh, level: number): Uint32Array {
  let corners = bodyCorners(base).vertices;
  let count = base.bodyVertexCount;
  for (let i = 0; i < level; i++) {
    const step = refineQuads(corners, count, "catmull-clark");
    corners = step.corners;
    count = step.stencil.outCount;
  }
  return corners;
}

/**
 * Refine a welded cage directly, without the UV split — the form measurements and the mirror anchor use.
 */
export function refineCage(plan: MakeHumanSubdivisionPlan, cage: Float64Array): Float64Array {
  if (cage.length !== plan.cageVertexCount * 3)
    throw new Error(`expected ${plan.cageVertexCount} cage vertices, got ${cage.length / 3}`);
  let welded = cage;
  for (const step of plan.steps) welded = refineWeldedPositions(step, welded);
  return welded;
}
