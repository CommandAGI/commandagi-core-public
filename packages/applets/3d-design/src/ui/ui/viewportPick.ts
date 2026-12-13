/**
 * What a click in the 3D viewport takes, and how the sketch overlay is drawn over the face it rests on.
 *
 * Ranking (as Onshape and Fusion do): a sketch region on the nearest surface, then an edge within the line
 * tolerance, then a mesh body or a face by depth. A base plane comes last: it is taken only where the ray meets
 * nothing else. The base plane quads span the whole model through the origin, so a rule that let them win (the rule
 * until 2026-11-06) took nearly every click while a sketch was being armed.
 *
 * A sketch region lies on the face it was drawn on. Both surfaces are at the same depth, and only float error
 * separates them (float32 tessellation of the face against the region's frame matrix), so the region is compared
 * with a depth tolerance relative to the distance, not an absolute 1e-5 (the earlier rule, which lost about half
 * of the clicks on a tilted or off-integer face).
 */
import * as THREE from "three";

/** How far, as a fraction of the hit distance, two coplanar surfaces may differ and still be one depth. */
export const COPLANAR_DEPTH_FRACTION = 2e-4;

/**
 * The sketch plane and its regions are drawn nearer than the face under them by this polygon offset, so the depth
 * test never alternates between the two coplanar surfaces (the triangulated flicker). Being transparent, they draw
 * after the opaque model already.
 */
export const SKETCH_POLYGON_OFFSET = { factor: -2, units: -4 } as const;

export type PickChoice<H extends THREE.Intersection = THREE.Intersection> =
  | { kind: "sketchRegion"; hit: H }
  | { kind: "edge"; hit: H }
  | { kind: "meshBody"; hit: H }
  | { kind: "face"; hit: H }
  | { kind: "plane"; hit: H }
  | null;

export interface PickHits<H extends THREE.Intersection = THREE.Intersection> {
  sketchRegions?: H[];
  edges?: H[];
  faces?: H[];
  meshBodies?: H[];
  planes?: H[];
}

/** Two depths are one surface when they differ by less than the coplanar tolerance at that distance. */
export function sameDepth(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(a, b) * COPLANAR_DEPTH_FRACTION + 1e-6;
}

/**
 * The thing a click takes from each kind's hits (each list sorted near to far, as `Raycaster` returns them).
 * `lineSlack` is the world distance an edge may be behind its face and still win (the line pick tolerance).
 */
export function rankPick<H extends THREE.Intersection>(hits: PickHits<H>, lineSlack = 0): PickChoice<H> {
  const face = hits.faces?.[0];
  const meshBody = hits.meshBodies?.[0];
  const edge = hits.edges?.[0];
  const solid = Math.min(face?.distance ?? Infinity, meshBody?.distance ?? Infinity);
  const region = hits.sketchRegions?.[0];
  if (region && (region.distance <= solid || sameDepth(region.distance, solid))) return { kind: "sketchRegion", hit: region };
  const nearestSolid = Math.min(face?.distance ?? Infinity, edge?.distance ?? Infinity);
  if (meshBody && meshBody.distance < nearestSolid + lineSlack) return { kind: "meshBody", hit: meshBody };
  if (edge && (!face || edge.distance <= face.distance + lineSlack)) return { kind: "edge", hit: edge };
  if (face) return { kind: "face", hit: face };
  const plane = hits.planes?.[0];
  return plane ? { kind: "plane", hit: plane } : null;
}

function sketchOverlay(params: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: SKETCH_POLYGON_OFFSET.factor,
    polygonOffsetUnits: SKETCH_POLYGON_OFFSET.units,
    ...params,
  });
}

/** The active sketch's plane: translucent, drawn over the face it rests on. */
export function sketchPlaneMaterial(): THREE.MeshBasicMaterial {
  return sketchOverlay({ color: 0x2c3a52, opacity: 0.18 });
}

/** A sketch region's fill: drawn over the face it rests on. */
export function sketchRegionMaterial(): THREE.MeshBasicMaterial {
  return sketchOverlay({ color: 0x38bdf8, opacity: 0.08 });
}

/** A base datum plane, a translucent quad of side `span` with a border, pickable only where nothing else is. */
export function basePlaneMesh(
  p: { id: string; origin: number[]; normal: number[]; xAxis: number[]; builtin?: string },
  span: number,
): THREE.Mesh {
  const COLORS: Record<string, number> = { XY: 0x4a7dff, XZ: 0x3fbf6f, YZ: 0xff5a5a };
  const z = new THREE.Vector3(p.normal[0], p.normal[1], p.normal[2]).normalize();
  const x = new THREE.Vector3(p.xAxis[0], p.xAxis[1], p.xAxis[2]).normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  const geo = new THREE.PlaneGeometry(span, span);
  const color = COLORS[p.builtin ?? ""] ?? 0x8aa0c0;
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
  );
  mesh.applyMatrix4(new THREE.Matrix4().makeBasis(x, y, z));
  mesh.position.fromArray(p.origin);
  mesh.userData.planeId = p.id;
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 })));
  return mesh;
}
