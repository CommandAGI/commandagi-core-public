// @ts-nocheck — three.js-heavy tight loops over typed arrays; predates our stricter tsconfig
// (noUncheckedIndexedAccess). Same treatment as molecule.ts / primitives.ts / rebuild.ts here.
//
// Network / connectome graph renderer for the 3D viewport.
//
// A `GraphFeature` is decoded by rebuild.ts into a plain-typed-array ExtraPrimitive variant
// (kind:"graph"): per-node positions (mm), optional per-node sizes / colors / groups, and a flat
// edge list. This module turns that into a ready-to-add three.js `Object3D` (a Group of a node
// InstancedMesh + an edge LineSegments) plus a disposal hook.
//
// Design notes:
//   - Coordinate system is Z-up (camera.up = (0,0,1)); node positions arrive already in 3D mm, so —
//     unlike molecule.ts — no unit rescale/centering is applied. What the caller lays out is what we
//     draw.
//   - Nodes are ONE InstancedMesh of a low-poly unit sphere. Per-instance position from
//     nodePositions, per-instance scale from nodeSizes (or a bbox-derived default so nodes are
//     visible but not overlapping), per-instance color from nodeColors / a categorical palette keyed
//     by nodeGroups / a neutral accent. One draw call for all nodes.
//   - Edges are ONE LineSegments with 2 vertices per edge (the two endpoint positions), a
//     low-opacity neutral gray. One draw call for all edges. Directedness is not drawn — arrowheads
//     on a 10^6-edge connectome would be noise — though direction may optionally tint the line.
//   - Connectomes can be huge (10k–130k nodes, up to millions of edges): everything is written
//     straight into typed arrays; no per-node / per-edge JS objects in the hot loops. 2 draw calls.
//
// PURE builder: no store, no React; the only side effects are GPU allocations freed via `dispose`.

import * as THREE from "three";

/** One built primitive, ready to add to a scene group. Mirrors molecule.ts `BuiltPrimitive`. */
export interface BuiltPrimitive {
  /** Add this to the scene group. */
  object: THREE.Object3D;
  /** Called each frame with the active camera when present; optional (graphs don't need it). */
  update?: (camera: THREE.Camera) => void;
  /** Free GPU resources (geometries/materials). */
  dispose: () => void;
}

/**
 * Structural shape of the decoded graph primitive. Kept as a local type (rather than importing
 * ExtraPrimitive from rebuild.ts) so this module stays decoupled from the rebuild decoder — rebuild
 * is edited separately and its `{ kind:"graph", ... }` variant is structurally assignable here.
 */
export interface GraphData {
  id: string;
  featureId: string;
  /** 3N floats: (x,y,z) per node, in 3D mm. */
  nodePositions: Float32Array;
  /** N floats: per-node radius (mm), or null → a bbox-derived default is used. */
  nodeSizes: Float32Array | null;
  /** 3N floats: per-node (r,g,b) in [0,1], or null → palette-by-group / neutral accent. */
  nodeColors: Float32Array | null;
  /** N ints: per-node group / community id, or null. Drives the categorical palette when colors absent. */
  nodeGroups: Int32Array | null;
  /** Flat node-index pairs (2 per edge). */
  edges: Int32Array;
  /** Whether edges are directed (not drawn as arrows; may faintly tint the line). */
  directed: boolean;
}

// ---------------------------------------------------------------------------------------------------
// Tunables.
// ---------------------------------------------------------------------------------------------------

/** ~12-color qualitative palette (0xRRGGBB) indexed by nodeGroups when no explicit colors are given. */
const CATEGORICAL_PALETTE: number[] = [
  0x4e79a7, // blue
  0xf28e2b, // orange
  0x59a14f, // green
  0xe15759, // red
  0xb07aa1, // purple
  0x76b7b2, // teal
  0xedc948, // yellow
  0xff9da7, // pink
  0x9c755f, // brown
  0xbab0ac, // gray
  0x86bcb6, // aqua
  0xd37295, // rose
];

/** Neutral node color when neither explicit colors nor groups are present (accent-ish light gray). */
const NEUTRAL_NODE_COLOR = 0xb0b0b0;

/** Edge line color — low-opacity neutral gray. */
const EDGE_COLOR = 0x888888;
/** Edge opacity. */
const EDGE_OPACITY = 0.35;

/** Above this many edge segments, skip any per-edge coloring work and keep the plain material. */
const MAX_EDGE_COLOR_SEGMENTS = 1_000_000;

/** Clamp for the default node radius (mm) so tiny/huge graphs still render sensible spheres. */
const MIN_DEFAULT_NODE_RADIUS = 0.4;
const MAX_DEFAULT_NODE_RADIUS = 40;

// ---------------------------------------------------------------------------------------------------
// Builder.
// ---------------------------------------------------------------------------------------------------

/**
 * Build a renderable three.js Group (nodes InstancedMesh + edges LineSegments) for one graph
 * primitive. Returns a `BuiltPrimitive` — add `.object` to the scene, call `.dispose()` to free GPU
 * resources.
 */
export function buildGraph(e: GraphData): BuiltPrimitive {
  const nodeCount = e.nodePositions.length >= 3 ? Math.floor(e.nodePositions.length / 3) : 0;

  const group = new THREE.Group();
  group.userData.featureId = e.featureId;
  group.userData.primitiveKind = "graph";

  const disposables: { dispose: () => void }[] = [];

  // --- 1. Bounding box of node positions → a default node radius if sizes aren't supplied. ---
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < nodeCount; i++) {
    const x = e.nodePositions[i * 3],
      y = e.nodePositions[i * 3 + 1],
      z = e.nodePositions[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const spanX = maxX - minX,
    spanY = maxY - minY,
    spanZ = maxZ - minZ;
  const bboxDiag = nodeCount > 0 ? Math.sqrt(spanX * spanX + spanY * spanY + spanZ * spanZ) : 0;
  // Default radius: scale the diagonal down by ~sqrt(N)*8 so nodes are visible but not overlapping.
  // Falls back to a fixed size for degenerate (single-point / empty) graphs.
  const rawDefault = bboxDiag > 1e-6 ? bboxDiag / (Math.sqrt(Math.max(1, nodeCount)) * 8) : 2;
  const defaultRadius = Math.min(
    MAX_DEFAULT_NODE_RADIUS,
    Math.max(MIN_DEFAULT_NODE_RADIUS, rawDefault),
  );

  // --- 2. Nodes — one InstancedMesh of a low-poly unit sphere. ---
  const sphereGeo = new THREE.SphereGeometry(1, 12, 8);
  const nodeMat = new THREE.MeshStandardMaterial({
    // Per-instance color comes from InstancedMesh.instanceColor (setColorAt below), applied by the
    // shader automatically. vertexColors MUST be false: enabling it makes the shader also multiply by
    // a per-VERTEX `color` attribute the sphere geometry lacks → reads 0 → every node renders black.
    vertexColors: false,
    roughness: 0.4,
    metalness: 0.05,
  });
  disposables.push(sphereGeo, nodeMat);

  const nodes = new THREE.InstancedMesh(sphereGeo, nodeMat, Math.max(1, nodeCount));
  nodes.count = nodeCount;
  nodes.userData.featureId = e.featureId;
  nodes.userData.primitiveKind = "graph";

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const scaleVec = new THREE.Vector3();
  const posVec = new THREE.Vector3();
  const color = new THREE.Color();

  const neutral = new THREE.Color(NEUTRAL_NODE_COLOR);

  for (let i = 0; i < nodeCount; i++) {
    posVec.set(e.nodePositions[i * 3], e.nodePositions[i * 3 + 1], e.nodePositions[i * 3 + 2]);
    const r = e.nodeSizes && e.nodeSizes.length > i ? e.nodeSizes[i] : defaultRadius;
    scaleVec.set(r, r, r);
    m.compose(posVec, q.identity(), scaleVec);
    nodes.setMatrixAt(i, m);

    // Per-instance color: explicit rgb → categorical-by-group → neutral.
    if (e.nodeColors && e.nodeColors.length >= (i + 1) * 3) {
      color.setRGB(e.nodeColors[i * 3], e.nodeColors[i * 3 + 1], e.nodeColors[i * 3 + 2]);
    } else if (e.nodeGroups && e.nodeGroups.length > i) {
      const g = e.nodeGroups[i];
      const idx =
        ((g % CATEGORICAL_PALETTE.length) + CATEGORICAL_PALETTE.length) %
        CATEGORICAL_PALETTE.length;
      color.setHex(CATEGORICAL_PALETTE[idx]);
    } else {
      color.copy(neutral);
    }
    // setColorAt allocates instanceColor lazily; guard so headless construction never throws.
    try {
      nodes.setColorAt(i, color);
    } catch {
      /* no instanceColor support in this context — nodes just render untinted */
    }
  }
  nodes.instanceMatrix.needsUpdate = true;
  if (nodes.instanceColor) nodes.instanceColor.needsUpdate = true;
  group.add(nodes);

  // --- 3. Edges — one LineSegments, 2 vertices per edge. ---
  const edgeCount = e.edges.length >= 2 ? Math.floor(e.edges.length / 2) : 0;
  if (edgeCount > 0) {
    // 2 vertices × 3 floats per edge. Written straight into the typed array (no per-edge objects).
    const positions = new Float32Array(edgeCount * 6);
    let w = 0; // write cursor into `positions`
    for (let k = 0; k < edgeCount; k++) {
      const ia = e.edges[k * 2];
      const ib = e.edges[k * 2 + 1];
      // Skip malformed / out-of-range indices defensively.
      if (ia < 0 || ib < 0 || ia >= nodeCount || ib >= nodeCount) continue;
      positions[w] = e.nodePositions[ia * 3];
      positions[w + 1] = e.nodePositions[ia * 3 + 1];
      positions[w + 2] = e.nodePositions[ia * 3 + 2];
      positions[w + 3] = e.nodePositions[ib * 3];
      positions[w + 4] = e.nodePositions[ib * 3 + 1];
      positions[w + 5] = e.nodePositions[ib * 3 + 2];
      w += 6;
    }

    const edgeGeo = new THREE.BufferGeometry();
    // If some edges were skipped, only expose the vertices we actually wrote.
    const used = w < positions.length ? positions.subarray(0, w) : positions;
    edgeGeo.setAttribute("position", new THREE.BufferAttribute(used, 3));

    const edgeMat = new THREE.LineBasicMaterial({
      color: EDGE_COLOR,
      transparent: true,
      opacity: EDGE_OPACITY,
    });
    disposables.push(edgeGeo, edgeMat);

    const lines = new THREE.LineSegments(edgeGeo, edgeMat);
    lines.userData.featureId = e.featureId;
    lines.userData.primitiveKind = "graph";
    // (directed graphs render the same undirected lines; MAX_EDGE_COLOR_SEGMENTS gates any future
    // per-edge tinting so million-segment connectomes stay a single cheap draw call.)
    void MAX_EDGE_COLOR_SEGMENTS;
    group.add(lines);
  }

  return {
    object: group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
