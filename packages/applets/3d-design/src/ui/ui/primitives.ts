// @ts-nocheck — three.js-heavy tight loops over typed arrays; predates our stricter tsconfig
// (noUncheckedIndexedAccess). Same treatment as Viewport.tsx / rebuild.ts in this editor.
// Kernel-free "reality" primitive builders for the 3D viewport.
//
// The 3D editor's OCC (BREP) kernel handles parametric solids. But some features carry captured or
// generative geometry that has no BREP representation at all: point clouds, gaussian-splat volumes,
// neuron/tree skeletons (SWC), and scalar 3D volumes (CT/MRI-style fields). `rebuild.ts` decodes each
// of these into an `ExtraPrimitive` (plain typed arrays), and this module turns one `ExtraPrimitive`
// into a ready-to-add three.js `Object3D` plus its per-frame update + disposal hooks.
//
// Conventions matching the rest of the viewport (see Viewport.tsx `buildMeshBodyView`):
//   - Coordinate system is Z-up (camera.up = (0,0,1)). Positions are in millimetres.
//   - Geometry is built directly from the incoming typed arrays via THREE.BufferAttribute.
//   - Every returned object is tagged with userData.featureId + userData.primitiveKind so the
//     viewport can pick / toggle / dispose it.
//
// This is a PURE builder module: no store, no React, no side effects beyond allocating GPU resources
// (which the caller frees via `dispose`).

import * as THREE from "three";
import type { ExtraPrimitive } from "../model/rebuild";
import { marchingCubes } from "./marchingCubes";
import { releaseMaterial } from "./released-materials";
import { buildSplatObject } from "./splatRenderer";
import { buildMolecule } from "./molecule";
import { buildGraph } from "./graph";

/** One built primitive, ready to add to a scene group. */
export interface BuiltPrimitive {
  /** Add this to the scene group. */
  object: THREE.Object3D;
  /** Called each frame with the active camera when present (splats need depth sorting); optional. */
  update?: (camera: THREE.Camera) => void;
  /** Free GPU resources (geometries/materials/textures). */
  dispose: () => void;
}

/**
 * Build a renderable three.js object for a single kernel-free primitive.
 * Switches on `e.kind` — each branch returns an object tagged with the feature id + kind.
 */
export function buildPrimitive(e: ExtraPrimitive): BuiltPrimitive {
  switch (e.kind) {
    case "pointCloud":
      return buildPointCloud(e);
    case "splat":
      // Proper anisotropic EWA gaussian-splat rasterizer (covariance-projected oriented splats), not the
      // isotropic point approximation. See ./splatRenderer.
      return buildSplatObject(e);
    case "skeleton":
      return buildSkeleton(e);
    case "curve":
      return buildCurve(e);
    case "rod":
      return buildRod(e, e.radius || 0.725, e.color);
    case "volume":
      return buildVolume(e);
    case "molecule":
      // Ball-and-stick / space-filling atoms + bonds (CPK colors). See ./molecule.
      return buildMolecule(e);
    case "graph":
      // Network / connectome — node spheres + edge lines. See ./graph.
      return buildGraph(e);
  }
}

/** Tag an object so the viewport can identify it. */
function tag(obj: THREE.Object3D, e: ExtraPrimitive): void {
  obj.userData.featureId = e.featureId;
  obj.userData.primitiveKind = e.kind;
}

// ---------------------------------------------------------------------------------------------------
// 1. Point cloud — THREE.Points with optional per-point colour.
// ---------------------------------------------------------------------------------------------------

function buildPointCloud(e: Extract<ExtraPrimitive, { kind: "pointCloud" }>): BuiltPrimitive {
  const geo = new THREE.BufferGeometry();
  // Positions are 3 floats per point (x,y,z) in mm.
  geo.setAttribute("position", new THREE.BufferAttribute(e.positions, 3));

  const hasColors = e.colors != null && e.colors.length >= (e.positions.length / 3) * 3;
  if (hasColors) {
    // Per-vertex RGB (0..1), itemSize 3. Non-null asserted: guarded by hasColors.
    geo.setAttribute("color", new THREE.BufferAttribute(e.colors as Float32Array, 3));
  }

  const mat = new THREE.PointsMaterial({
    size: e.pointSize,
    // Screen-space pixel size (do NOT shrink with distance) so sparse clouds stay legible.
    sizeAttenuation: false,
    vertexColors: hasColors,
    // Neutral mid-gray when no per-point colour is supplied.
    color: hasColors ? 0xffffff : 0x9a9a9a,
  });

  const points = new THREE.Points(geo, mat);
  tag(points, e);

  return {
    object: points,
    dispose: () => {
      geo.dispose();
      releaseMaterial(mat);
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// 3. Skeleton (SWC morphology) — coloured LineSegments + soma spheres.
// ---------------------------------------------------------------------------------------------------

// SWC standard structure identifiers → display colour.
//   1 soma, 2 axon, 3 basal dendrite, 4 apical dendrite, else neutral.
function swcTypeColor(t: number): [number, number, number] {
  switch (t) {
    case 1:
      return [0.95, 0.93, 0.85]; // soma — warm white
    case 2:
      return [0.35, 0.55, 0.95]; // axon — blue
    case 3:
      return [0.35, 0.8, 0.45]; // basal dendrite — green
    case 4:
      return [0.95, 0.6, 0.25]; // apical dendrite — orange
    default:
      return [0.6, 0.6, 0.6]; // neutral gray
  }
}

/** A rod as drawn: a tube along each strand (8 sides), its rings carried along it without twist; `update` moves it. */
export interface RodView extends BuiltPrimitive {
  /**
   * The strands where they are now (mm, xyz per node): the tube is laid along them again. Not `update`: that is every
   * primitive's per-frame call with the camera (a rod's took the camera for its strands and stopped the frame).
   */
  lay: (strands: readonly Float32Array[]) => void;
}
const ROD_SIDES = 8;
/**
 * A rod feature drawn as a tube of its radius (mm) along each strand: a ribbon (`ribbon`) as a flat band of its width.
 * Its colour is its body data's, else by what it is (a wire's insulation red, a lead tinned grey).
 */
export function buildRod(e: Extract<ExtraPrimitive, { kind: "rod" }>, radius: number, color?: string): RodView {
  const sides = e.ribbon ? 4 : ROD_SIDES;
  const nodes = e.strands.reduce((n, s) => n + s.length / 3, 0);
  const pos = new Float32Array(3 * nodes * sides), nrm = new Float32Array(3 * nodes * sides), idx: number[] = [];
  let base = 0;
  for (const s of e.strands) {
    const n = s.length / 3;
    for (let i = 0; i + 1 < n; i++)
      for (let k = 0; k < sides; k++) {
        const a = base + i * sides + k, b = base + i * sides + ((k + 1) % sides), c = a + sides, d = b + sides;
        idx.push(a, c, b, b, c, d);
      }
    base += n * sides;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({ color: color ?? (e.material && /^LEAD/i.test(e.material) ? "#c9cdd2" : e.material && /^WIRE/i.test(e.material) ? "#c0392b" : "#9aa0a6"), roughness: 0.5, metalness: e.material && /^LEAD/i.test(e.material) ? 0.8 : 0.05 });
  const mesh = new THREE.Mesh(geo, mat);
  tag(mesh, e);
  const width = e.ribbon?.width;
  const lay = (strands: readonly Float32Array[]) => {
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), prevT = new THREE.Vector3(), q = new THREE.Quaternion();
    let o = 0;
    for (const s of strands) {
      const n = s.length / 3;
      for (let i = 0; i < n; i++) {
        const j = Math.min(i + 1, n - 1), h = Math.max(i - 1, 0);
        T.set(s[3 * j]! - s[3 * h]!, s[3 * j + 1]! - s[3 * h + 1]!, s[3 * j + 2]! - s[3 * h + 2]!).normalize();
        if (i === 0) {
          // The first ring's normal: `up` (a ribbon's width) across the tangent, else world z, else x.
          const up = e.ribbon?.up ? new THREE.Vector3(...e.ribbon.up) : Math.abs(T.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
          N.copy(up).addScaledVector(T, -up.dot(T)).normalize();
        } else {
          // Carried along without twist (parallel transport).
          q.setFromUnitVectors(prevT, T);
          N.applyQuaternion(q).addScaledVector(T, -N.dot(T)).normalize();
        }
        B.crossVectors(T, N);
        prevT.copy(T);
        for (let k = 0; k < sides; k++) {
          const a = (2 * Math.PI * (k + (e.ribbon ? 0.5 : 0))) / sides;
          // A ribbon: a flat band, its width along N; a round rod: a circle of its radius.
          const cu = Math.cos(a), sv = Math.sin(a), ru = width ? (width / 2) * Math.SQRT2 : radius, rv = width ? radius * Math.SQRT2 : radius;
          const k3 = 3 * (o + k);
          for (let d = 0; d < 3; d++) {
            const nd = N.getComponent(d) * cu + B.getComponent(d) * sv;
            pos[k3 + d] = s[3 * i + d]! + N.getComponent(d) * cu * ru + B.getComponent(d) * sv * rv;
            nrm[k3 + d] = nd;
          }
        }
        o += sides;
      }
    }
    geo.attributes.position!.needsUpdate = true;
    geo.attributes.normal!.needsUpdate = true;
    geo.computeBoundingSphere();
  };
  lay(e.strands);
  return {
    object: mesh,
    lay,
    dispose: () => {
      geo.dispose();
      releaseMaterial(mat);
    },
  };
}

/** A curve feature's centre line: one line strip (a loop when closed), in the sketch colour. */
function buildCurve(e: Extract<ExtraPrimitive, { kind: "curve" }>): BuiltPrimitive {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(e.positions, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0x3b82f6 });
  const line = e.closed ? new THREE.LineLoop(geo, mat) : new THREE.Line(geo, mat);
  tag(line, e);
  return {
    object: line,
    dispose: () => {
      geo.dispose();
      releaseMaterial(mat);
    },
  };
}

function buildSkeleton(e: Extract<ExtraPrimitive, { kind: "skeleton" }>): BuiltPrimitive {
  const group = new THREE.Group();
  tag(group, e);

  const nodeCount = e.positions.length / 3;

  // --- Line segments: one segment per node that has a parent. ---
  const segPositions: number[] = [];
  const segColors: number[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const p = e.parents[i];
    if (p < 0 || p >= nodeCount) continue; // root node — no incoming segment
    // Segment from child i to its parent p.
    segPositions.push(
      e.positions[i * 3],
      e.positions[i * 3 + 1],
      e.positions[i * 3 + 2],
      e.positions[p * 3],
      e.positions[p * 3 + 1],
      e.positions[p * 3 + 2],
    );
    // Colour both endpoints by the CHILD node's SWC type (edges belong to their distal node).
    const t = e.nodeTypes ? e.nodeTypes[i] : 0;
    const [r, g, b] = swcTypeColor(t);
    segColors.push(r, g, b, r, g, b);
  }

  const disposables: { dispose: () => void }[] = [];

  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(segPositions, 3));
  lineGeo.setAttribute("color", new THREE.Float32BufferAttribute(segColors, 3));
  const lineMat = new THREE.LineBasicMaterial({ vertexColors: true });
  const lines = new THREE.LineSegments(lineGeo, lineMat);
  group.add(lines);
  disposables.push(lineGeo, lineMat);

  // --- Soma spheres. ---
  // Prefer nodes explicitly typed as soma (type 1). If there are none, fall back to the root nodes.
  const somaIndices: number[] = [];
  if (e.nodeTypes) {
    for (let i = 0; i < nodeCount; i++) if (e.nodeTypes[i] === 1) somaIndices.push(i);
  }
  if (somaIndices.length === 0) {
    for (let i = 0; i < nodeCount; i++) if (e.parents[i] < 0) somaIndices.push(i);
  }

  const DEFAULT_SOMA_RADIUS = 2.0; // mm — reasonable default when radii are absent.
  const somaMat = new THREE.MeshStandardMaterial({
    color: 0xf2efe6, // soft off-white
    roughness: 0.7,
    metalness: 0.0,
  });
  disposables.push(somaMat);

  for (const i of somaIndices) {
    const radius = e.radii && e.radii[i] > 0 ? e.radii[i] : DEFAULT_SOMA_RADIUS;
    const sphereGeo = new THREE.SphereGeometry(radius, 16, 12);
    // Translate the geometry to the node position (cheaper than a per-mesh matrix for a handful of somas).
    sphereGeo.translate(e.positions[i * 3], e.positions[i * 3 + 1], e.positions[i * 3 + 2]);
    const sphere = new THREE.Mesh(sphereGeo, somaMat);
    group.add(sphere);
    disposables.push(sphereGeo);
  }

  return {
    object: group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// 4. Scalar volume — MPR (multi-planar reconstruction): three orthogonal mid-slices as textured quads.
// ---------------------------------------------------------------------------------------------------

/** Map a normalized scalar 0..1 to an RGB triple via the named colormap. */
function applyColormap(v: number, colormap: string): [number, number, number] {
  const t = v < 0 ? 0 : v > 1 ? 1 : v;
  switch (colormap) {
    case "hot": {
      // Black → red → yellow → white.
      const r = Math.min(1, t / 0.375);
      const g = t < 0.375 ? 0 : Math.min(1, (t - 0.375) / 0.375);
      const b = t < 0.75 ? 0 : (t - 0.75) / 0.25;
      return [r, g, b];
    }
    case "viridis": {
      // Small hardcoded 5-stop viridis gradient (dark purple → teal → yellow).
      const stops: [number, number, number][] = [
        [0.267, 0.005, 0.329],
        [0.229, 0.322, 0.545],
        [0.128, 0.567, 0.551],
        [0.369, 0.789, 0.383],
        [0.993, 0.906, 0.144],
      ];
      const scaled = t * (stops.length - 1);
      const i = Math.min(stops.length - 2, Math.floor(scaled));
      const f = scaled - i;
      const a = stops[i];
      const b = stops[i + 1];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    }
    case "gray":
    default:
      return [t, t, t];
  }
}

/** Build an RGBA DataTexture of `w`×`h` from a per-pixel scalar sampler. */
function makeSliceTexture(
  w: number,
  h: number,
  sample: (px: number, py: number) => number,
  colormap: string,
): THREE.DataTexture {
  const rgba = new Uint8Array(w * h * 4);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const [r, g, b] = applyColormap(sample(px, py), colormap);
      const o = (py * w + px) * 4;
      rgba[o] = Math.round(r * 255);
      rgba[o + 1] = Math.round(g * 255);
      rgba[o + 2] = Math.round(b * 255);
      rgba[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildVolume(e: Extract<ExtraPrimitive, { kind: "volume" }>): BuiltPrimitive {
  // "iso" → extract a real marching-cubes isosurface at the threshold; "slices" → MPR mid-planes.
  if (e.render === "iso") return buildVolumeIso(e);
  const [nx, ny, nz] = e.dims;
  const [sx, sy, sz] = e.spacing;
  const [ox, oy, oz] = e.origin;
  const data = e.data;

  // Index helper: value at voxel (x,y,z). data index = x + y*nx + z*nx*ny.
  const at = (x: number, y: number, z: number) => data[x + y * nx + z * nx * ny];

  // Mid-slice indices (clamped into range).
  const midX = Math.min(nx - 1, Math.max(0, Math.floor(nx / 2)));
  const midY = Math.min(ny - 1, Math.max(0, Math.floor(ny / 2)));
  const midZ = Math.min(nz - 1, Math.max(0, Math.floor(nz / 2)));

  // World-space centre of the volume — the three slices intersect here.
  const cx = ox + (nx / 2) * sx;
  const cy = oy + (ny / 2) * sy;
  const cz = oz + (nz / 2) * sz;

  const group = new THREE.Group();
  tag(group, e);

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];

  const addPlane = (
    geo: THREE.PlaneGeometry,
    tex: THREE.DataTexture,
    orient: (m: THREE.Mesh) => void,
  ) => {
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      side: THREE.DoubleSide,
      transparent: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    orient(mesh);
    group.add(mesh);
    geos.push(geo);
    mats.push(mat);
    texs.push(tex);
  };

  // --- Mid-Z slice (XY plane). PlaneGeometry lies in XY by default (good for Z-up). ---
  // Texture is nx×ny sampling z = midZ.
  {
    const geo = new THREE.PlaneGeometry(nx * sx, ny * sy);
    const tex = makeSliceTexture(nx, ny, (px, py) => at(px, py, midZ), e.colormap);
    addPlane(geo, tex, (m) => {
      m.position.set(cx, cy, oz + (nz / 2) * sz);
    });
  }

  // --- Mid-Y slice (XZ plane). Rotate the XY plane about X by +90° so it lies in XZ. ---
  // Texture is nx×nz sampling y = midY.
  {
    const geo = new THREE.PlaneGeometry(nx * sx, nz * sz);
    const tex = makeSliceTexture(nx, nz, (px, pz) => at(px, midY, pz), e.colormap);
    addPlane(geo, tex, (m) => {
      m.rotation.x = Math.PI / 2;
      m.position.set(cx, oy + (ny / 2) * sy, cz);
    });
  }

  // --- Mid-X slice (YZ plane). Rotate about Y by +90° so the plane's local X aligns with world Z. ---
  // Texture is ny×nz sampling x = midX. Plane built as (ny*sy)×(nz*sz), then rotated into YZ.
  {
    const geo = new THREE.PlaneGeometry(ny * sy, nz * sz);
    const tex = makeSliceTexture(ny, nz, (py, pz) => at(midX, py, pz), e.colormap);
    addPlane(geo, tex, (m) => {
      // Rotate so the quad faces along +X and spans world Y (local X) and Z (local Y).
      m.rotation.y = Math.PI / 2;
      m.rotation.z = Math.PI / 2;
      m.position.set(ox + (nx / 2) * sx, cy, cz);
    });
  }

  return {
    object: group,
    dispose: () => {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      for (const t of texs) t.dispose();
    },
  };
}

/** Marching-cubes isosurface of a scalar volume — a solid, shaded surface at the `iso` threshold. */
function buildVolumeIso(e: Extract<ExtraPrimitive, { kind: "volume" }>): BuiltPrimitive {
  const { positions, normals, indices } = marchingCubes(e.data, e.dims, e.spacing, e.origin, e.iso);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  // Tint the isosurface from the colormap's upper range (a solid-tissue tone).
  const [r, g, b] = applyColormap(0.72, e.colormap);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(r, g, b),
    roughness: 0.62,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  tag(mesh, e);
  return {
    object: mesh,
    dispose: () => {
      geo.dispose();
      releaseMaterial(mat);
    },
  };
}
