"use client";

// Sculpt mode — a brush-based mesh sculptor. Entering Sculpt meshizes the SELECTED body (its OCC
// tessellation, vertex-welded so the surface moves coherently) into an editable triangle mesh; if
// nothing is selected it seeds a sphere to sculpt from scratch. You then push the surface around with
// brushes (grab / smooth / inflate / pinch / flatten). The ModeBanner ✓ commits the result as a
// `meshBody` feature — a real, exportable body — and hides the source.
//
// It says `meshBody` because that is what the commit below writes. This line said `subdivBody` while the
// code 220 lines down had already moved off it AND explained why (an OCC face per triangle, sewn into a
// shell, reliably OOMs the tab). A header that names the mechanism a file no longer uses is worse than a
// stale name: it is the first thing anyone reads, so it sends every later reader to the wrong type.

import { useEffect, useRef, useState } from "react";
import { addFeature } from "@commandagi/3d-core/document";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { type DocumentStore, type SculptTool } from "../store/document";
import { useDocumentStore } from "../store/context";
import { newId } from "@commandagi/3d-core/ids";
import { setSculptCommit } from "./sculptApi";

import { unwrapMesh } from "../model/meshUnwrap";
import { useTranslations } from "../../messages";
import { ToolOptionsBar } from "@commandagi/appkit-ui/operations";
import { attachTrackpadGestures } from "@commandagi/appkit-ui";
import { SCULPT_TOOL } from "../../operations";
import { useStoredToolOptions } from "./declaredOperations";
import { drawnArrays } from "../model/mesh-instance";

/** Linear (midpoint) subdivision until the mesh has at least ~`targetTris` triangles. A brep tessellation
 *  is deliberately coarse — a cube is 12 triangles / 8 verts — so brushes (especially Smooth/Draw) have
 *  nothing to move and appear to "do nothing". Densifying up front gives real, uniform sculptable
 *  resolution: a cube becomes a fine grid you can carve a smiley into, exactly like painting on it. Each
 *  level splits every triangle into 4 (shared edge midpoints), so it adds vertices without changing shape. */
function subdivideToTarget(
  pos: Float32Array,
  faces: Uint32Array,
  targetTris: number,
): { pos: Float32Array; faces: Uint32Array } {
  const P: number[] = Array.from(pos);
  let F: number[] = Array.from(faces);
  let guard = 0;
  while (F.length / 3 < targetTris && guard < 6) {
    guard++;
    const mid = new Map<string, number>();
    const midpoint = (a: number, b: number): number => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      let m = mid.get(key);
      if (m === undefined) {
        m = P.length / 3;
        P.push(
          (P[a * 3]! + P[b * 3]!) / 2,
          (P[a * 3 + 1]! + P[b * 3 + 1]!) / 2,
          (P[a * 3 + 2]! + P[b * 3 + 2]!) / 2,
        );
        mid.set(key, m);
      }
      return m;
    };
    const nF: number[] = [];
    for (let i = 0; i < F.length; i += 3) {
      const a = F[i]!,
        b = F[i + 1]!,
        c = F[i + 2]!;
      const ab = midpoint(a, b),
        bc = midpoint(b, c),
        ca = midpoint(c, a);
      nF.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    F = nF;
  }
  return { pos: new Float32Array(P), faces: new Uint32Array(F) };
}

interface Mesh {
  pos: Float32Array; // 3·n
  faces: Uint32Array; // 3·t
  normals: Float32Array; // 3·n
  adj: number[][];
  n: number;
}

const q = (v: number) => Math.round(v * 1000) / 1000;

/** Weld coincident vertices (OCC tessellation is per-face) so brushes move a watertight surface. */
function weld(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): { pos: Float32Array; faces: Uint32Array } {
  const map = new Map<string, number>();
  const out: number[] = [];
  const remap = new Int32Array(positions.length / 3);
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3]!,
      y = positions[i * 3 + 1]!,
      z = positions[i * 3 + 2]!;
    const key = `${q(x)},${q(y)},${q(z)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = out.length / 3;
      map.set(key, idx);
      out.push(x, y, z);
    }
    remap[i] = idx;
  }
  const faces = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) faces[i] = remap[indices[i]!]!;
  return { pos: new Float32Array(out), faces };
}

function buildAdjacency(faces: Uint32Array, n: number): number[][] {
  const sets: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i]!,
      b = faces[i + 1]!,
      c = faces[i + 2]!;
    sets[a]!.add(b);
    sets[a]!.add(c);
    sets[b]!.add(a);
    sets[b]!.add(c);
    sets[c]!.add(a);
    sets[c]!.add(b);
  }
  return sets.map((s) => [...s]);
}

function computeNormals(pos: Float32Array, faces: Uint32Array, n: number, out: Float32Array): void {
  out.fill(0);
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i]!,
      b = faces[i + 1]!,
      c = faces[i + 2]!;
    const ax = pos[a * 3]!,
      ay = pos[a * 3 + 1]!,
      az = pos[a * 3 + 2]!;
    const ux = pos[b * 3]! - ax,
      uy = pos[b * 3 + 1]! - ay,
      uz = pos[b * 3 + 2]! - az;
    const vx = pos[c * 3]! - ax,
      vy = pos[c * 3 + 1]! - ay,
      vz = pos[c * 3 + 2]! - az;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) {
      out[k * 3] = out[k * 3]! + nx;
      out[k * 3 + 1] = out[k * 3 + 1]! + ny;
      out[k * 3 + 2] = out[k * 3 + 2]! + nz;
    }
  }
  for (let i = 0; i < n; i++) {
    const x = out[i * 3]!,
      y = out[i * 3 + 1]!,
      z = out[i * 3 + 2]!;
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l;
    out[i * 3 + 1] = y / l;
    out[i * 3 + 2] = z / l;
  }
}

/** Seed the editable mesh from the body to sculpt: the SELECTED body, or (nothing selected) the most
 *  recently added one — resolved across BOTH the OCC B-rep bodies (`meshes`) AND the kernel-free mesh
 *  bodies (`meshBodies` — generated/imported GLB/OBJ assets like a placed pelvis). Returns null when the
 *  scene has no surface to sculpt (no sphere fallback — sculpt operates on the real geometry or nothing). */
function seedMesh(
  useStore: DocumentStore,
): { mesh: Mesh; sourceBodyId: string; size: number } | null {
  const st = useStore.getState();
  const sel = st.selectedBody;
  const brep = st.rebuildResult?.meshes ?? [];
  const meshBodies = st.rebuildResult?.meshBodies ?? [];
  const cands: { id: string; positions: ArrayLike<number>; indices: ArrayLike<number> }[] = [
    ...brep
      .filter((m) => m.mesh.positions.length > 0)
      .map((m) => ({ id: m.id, positions: m.mesh.positions, indices: m.mesh.indices })),
    // Which bodies have vertices is read off their drawn arrays (an instance's are its file's): only the chosen one is
    // made in the document's frame.
    ...meshBodies
      .filter((m) => drawnArrays(m).positions.length > 0)
      .map((m) => ({ id: m.id, get positions() { return m.positions; }, indices: m.indices })),
  ];
  if (cands.length === 0) return null;
  const picked = (sel ? cands.find((c) => c.id === sel) : null) ?? cands[cands.length - 1]!;
  const w = weld(picked.positions, picked.indices);
  let pos: Float32Array = w.pos,
    faces: Uint32Array = w.faces;
  const sourceBodyId = picked.id;
  // Densify so there's enough topology to sculpt fine detail (Draw/Smiley) — the raw brep mesh is far
  // too coarse. ~24k triangles is a good consumer balance (crisp detail, still smooth to brush at 60fps).
  {
    const dense = subdivideToTarget(pos, faces, 24000);
    pos = dense.pos;
    faces = dense.faces;
  }
  const n = pos.length / 3;
  const normals = new Float32Array(n * 3);
  computeNormals(pos, faces, n, normals);
  // Bounding diagonal → default brush radius.
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++)
    box.expandByPoint(v.set(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!));
  const size = Math.max(box.getSize(v).length(), 10);
  return { mesh: { pos, faces, normals, adj: buildAdjacency(faces, n), n }, sourceBodyId, size };
}

export function SculptMode() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sculptMode");
  const mountRef = useRef<HTMLDivElement | null>(null);
  const meshRef = useRef<Mesh | null>(null);
  const sourceIdRef = useRef<string | null>(null);
  const refs = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    surface: THREE.Mesh;
    geom: THREE.BufferGeometry;
    raycaster: THREE.Raycaster;
    orbit: { az: number; el: number; dist: number; target: THREE.Vector3 };
  } | null>(null);

  // Brush state is in the store so its options live in the tool row's options bar (SculptOptions) — this
  // canvas just reads them. Mirror live values into a ref so the imperative pointer handlers always read the latest.
  const tool = useStore((s) => s.sculptTool);
  const radius = useStore((s) => s.sculptRadius);
  const strength = useStore((s) => s.sculptStrength);
  const invert = useStore((s) => s.sculptInvert);
  const live = useRef({ tool, radius, strength, invert });
  live.current = { tool, radius, strength, invert };
  // A file that opens in Sculpt (a mesh: apps.json) mounts this before its import is built: the surface is seeded
  // when the scene first has a body, not only at mount.
  const hasSurface = useStore((s) =>
    (s.rebuildResult?.meshes ?? []).some((m) => m.mesh.positions.length > 0) ||
    (s.rebuildResult?.meshBodies ?? []).some((m) => drawnArrays(m).positions.length > 0),
  );
  // A latch: a rebuild that empties the scene for a moment does not tear down a sculpt in progress.
  const [ready, setReady] = useState(hasSurface);
  useEffect(() => {
    if (hasSurface) setReady(true);
  }, [hasSurface]);

  // Commit the current mesh as a kernel-free meshBody and hide the source body. A sculpt is a dense
  // (~24k-triangle) freeform mesh; funneling that through the subdivBody path — which builds one OCC face
  // per triangle and SEWS them into a shell — is O(faces) of the most expensive kernel op there is and
  // reliably OOMs / hangs the tab on commit. A meshBody stores the triangle soup verbatim (no kernel),
  // which is the honest representation for a sculpt: it renders directly, persists, and is paintable.
  useEffect(() => {
    setSculptCommit(() => {
      const m = meshRef.current;
      if (!m) return;
      // Bake a real UV unwrap now (once) so the committed body is immediately paintable with a genuine
      // seam-cut atlas — the unwrap splits verts along chart seams, so the stored geometry is its output.
      const wrapped = unwrapMesh(m.pos, m.normals, m.faces);
      const positions = Array.from(wrapped.positions);
      const indices = Array.from(wrapped.indices);
      const normals = Array.from(wrapped.normals);
      const uv = Array.from(wrapped.uv);
      const srcId = sourceIdRef.current;
      useStore.getState().setDoc((d) => {
        const feat = {
          id: newId("feat"),
          name: t("defaultFeatureName"),
          type: "meshBody" as const,
          positions,
          indices,
          normals,
          uv,
        };
        const bodyMeta = srcId
          ? { ...d.bodyMeta, [srcId]: { ...(d.bodyMeta?.[srcId] ?? {}), visible: false } }
          : d.bodyMeta;
        return { ...addFeature(d, feat), bodyMeta };
      });
    });
    return () => setSculptCommit(null);
  }, []);

  // Scene bootstrap + seed (once, when the scene first has a body).
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    // Resolve the surface to sculpt first — if the scene has nothing, don't spin up a renderer or a sphere.
    const seeded = seedMesh(useStore);
    if (!seeded) return;
    const { mesh, sourceBodyId, size } = seeded;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block;touch-action:none";

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const dl = new THREE.DirectionalLight(0xffffff, 1.0);
    dl.position.set(60, 40, 120);
    scene.add(dl);

    meshRef.current = mesh;
    sourceIdRef.current = sourceBodyId;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(mesh.pos, 3));
    geom.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    geom.setIndex(new THREE.BufferAttribute(mesh.faces, 1));
    const surface = new THREE.Mesh(
      geom,
      new THREE.MeshStandardMaterial({
        color: 0x9aa6b4,
        metalness: 0.1,
        roughness: 0.65,
        side: THREE.DoubleSide,
      }),
    );
    scene.add(surface);

    // Brush cursor — a soft disc (the area the brush covers) ringed by an outline (its exact radius),
    // laid flat on the surface under the pointer and oriented to the face normal, so you SEE your impact
    // on the object you're touching before and while you push it. depthTest off + high renderOrder keeps
    // it legible even where it dips just below the surface.
    const brushCursor = new THREE.Group();
    const brushDisc = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.14,
        depthTest: false,
        side: THREE.DoubleSide,
      }),
    );
    const brushRing = new THREE.Mesh(
      new THREE.RingGeometry(0.94, 1, 48),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        side: THREE.DoubleSide,
      }),
    );
    brushDisc.renderOrder = 998;
    brushRing.renderOrder = 999;
    brushCursor.add(brushDisc, brushRing);
    brushCursor.visible = false;
    scene.add(brushCursor);
    const _brushUp = new THREE.Vector3(0, 0, 1);
    const _brushN = new THREE.Vector3();

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);
    const orbit = { az: 0.7, el: 0.5, dist: size * 2.4, target: new THREE.Vector3(0, 0, 0) };
    // Center the view on the seed mesh.
    {
      const box = new THREE.Box3().setFromObject(surface);
      box.getCenter(orbit.target);
    }
    // Inherit the object-mode camera so entering Sculpt doesn't snap to a different orientation — carry the
    // exact view the user was looking at. (Viewport spherical {θ,φ} ↔ orbit {az,el}: az=θ, el=π/2−φ.)
    {
      const cam = useStore.viewport.get()?.getCameraState();
      if (cam) {
        orbit.az = cam.theta;
        orbit.el = Math.max(-1.5, Math.min(1.5, Math.PI / 2 - cam.phi));
        orbit.dist = cam.radius;
        orbit.target.set(cam.target[0], cam.target[1], cam.target[2]);
      }
    }
    const place = () => {
      const ce = Math.cos(orbit.el);
      camera.position.set(
        orbit.target.x + orbit.dist * ce * Math.cos(orbit.az),
        orbit.target.y + orbit.dist * ce * Math.sin(orbit.az),
        orbit.target.z + orbit.dist * Math.sin(orbit.el),
      );
      camera.lookAt(orbit.target);
    };
    place();

    const raycaster = new THREE.Raycaster();
    refs.current = { renderer, scene, camera, surface, geom, raycaster, orbit };

    let mode: "none" | "orbit" | "sculpt" = "none";
    let lx = 0,
      ly = 0;
    const lastHit = new THREE.Vector3();
    const hitAt = (e: PointerEvent): THREE.Vector3 | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(surface, false)[0];
      return hit ? hit.point.clone() : null;
    };

    // Track the brush cursor under the pointer (hover or mid-stroke). No hit → hide it.
    const updateBrushCursor = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(surface, false)[0];
      if (hit && hit.face) {
        _brushN.copy(hit.face.normal).normalize();
        brushCursor.position.copy(hit.point).addScaledVector(_brushN, live.current.radius * 0.02);
        brushCursor.quaternion.setFromUnitVectors(_brushUp, _brushN);
        brushCursor.scale.setScalar(live.current.radius);
        brushCursor.visible = true;
      } else {
        brushCursor.visible = false;
      }
    };

    const onDown = (e: PointerEvent) => {
      renderer.domElement.setPointerCapture(e.pointerId);
      lx = e.clientX;
      ly = e.clientY;
      if (e.button === 2 || e.shiftKey) {
        mode = "orbit";
        return;
      }
      const p = hitAt(e);
      if (p) {
        mode = "sculpt";
        lastHit.copy(p);
        applyBrush(p, new THREE.Vector3());
      } else {
        mode = "orbit";
      }
    };
    const onMove = (e: PointerEvent) => {
      updateBrushCursor(e);
      if (mode === "orbit") {
        orbit.az -= (e.clientX - lx) * 0.01;
        orbit.el = Math.max(-1.5, Math.min(1.5, orbit.el + (e.clientY - ly) * 0.01));
        lx = e.clientX;
        ly = e.clientY;
        place();
      } else if (mode === "sculpt") {
        const p = hitAt(e);
        if (!p) return;
        const delta = p.clone().sub(lastHit);
        applyBrush(p, delta);
        lastHit.copy(p);
      }
    };
    const onUp = () => {
      mode = "none";
    };

    function applyBrush(center: THREE.Vector3, grabDelta: THREE.Vector3) {
      const m = meshRef.current;
      if (!m) return;
      const { tool: T, radius: R, strength: S0, invert: inv } = live.current;
      const S = S0 * (inv && T !== "grab" && T !== "smooth" ? -1 : 1);
      const r2 = R * R;
      const { pos, normals, adj, n } = m;
      const idxs: number[] = [];
      const ws: number[] = [];
      for (let i = 0; i < n; i++) {
        const dx = pos[i * 3]! - center.x,
          dy = pos[i * 3 + 1]! - center.y,
          dz = pos[i * 3 + 2]! - center.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        const falloffT = Math.sqrt(d2) / R;
        const f = 1 - falloffT * falloffT;
        idxs.push(i);
        ws.push(f * f);
      }
      if (idxs.length === 0) return;
      // Per-tool magnitude. Displacement scales with the brush radius so it feels consistent at any size.
      const amp = R * 0.12;
      if (T === "flatten") {
        let cx = 0,
          cy = 0,
          cz = 0,
          nx = 0,
          ny = 0,
          nz = 0;
        for (const i of idxs) {
          cx += pos[i * 3]!;
          cy += pos[i * 3 + 1]!;
          cz += pos[i * 3 + 2]!;
          nx += normals[i * 3]!;
          ny += normals[i * 3 + 1]!;
          nz += normals[i * 3 + 2]!;
        }
        const k = 1 / idxs.length;
        cx *= k;
        cy *= k;
        cz *= k;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        for (let j = 0; j < idxs.length; j++) {
          const i = idxs[j]!;
          const d =
            (pos[i * 3]! - cx) * nx + (pos[i * 3 + 1]! - cy) * ny + (pos[i * 3 + 2]! - cz) * nz;
          const s = ws[j]! * S0;
          pos[i * 3] = pos[i * 3]! - nx * d * s;
          pos[i * 3 + 1] = pos[i * 3 + 1]! - ny * d * s;
          pos[i * 3 + 2] = pos[i * 3 + 2]! - nz * d * s;
        }
      } else if (T === "draw") {
        // Carve along the brush's AVERAGE normal so strokes read as clean grooves/ridges (a smiley on a
        // cube face), rather than each vertex following its own normal. Indents by default; Invert embosses.
        let nx = 0,
          ny = 0,
          nz = 0;
        for (const i of idxs) {
          nx += normals[i * 3]!;
          ny += normals[i * 3 + 1]!;
          nz += normals[i * 3 + 2]!;
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const dir = inv ? 1 : -1; // default: carve inward
        for (let j = 0; j < idxs.length; j++) {
          const i = idxs[j]!;
          const s = ws[j]! * S0 * amp * dir;
          pos[i * 3] = pos[i * 3]! + nx * s;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + ny * s;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + nz * s;
        }
      } else {
        for (let j = 0; j < idxs.length; j++) {
          const i = idxs[j]!;
          const w = ws[j]!;
          if (T === "grab") {
            pos[i * 3] = pos[i * 3]! + grabDelta.x * w;
            pos[i * 3 + 1] = pos[i * 3 + 1]! + grabDelta.y * w;
            pos[i * 3 + 2] = pos[i * 3 + 2]! + grabDelta.z * w;
          } else if (T === "inflate") {
            const s = w * S * amp;
            pos[i * 3] = pos[i * 3]! + normals[i * 3]! * s;
            pos[i * 3 + 1] = pos[i * 3 + 1]! + normals[i * 3 + 1]! * s;
            pos[i * 3 + 2] = pos[i * 3 + 2]! + normals[i * 3 + 2]! * s;
          } else if (T === "smooth") {
            const nb = adj[i]!;
            if (!nb.length) continue;
            let ax = 0,
              ay = 0,
              az = 0;
            for (const k2 of nb) {
              ax += pos[k2 * 3]!;
              ay += pos[k2 * 3 + 1]!;
              az += pos[k2 * 3 + 2]!;
            }
            const kk = 1 / nb.length;
            const s = w * S0;
            pos[i * 3] = pos[i * 3]! + (ax * kk - pos[i * 3]!) * s;
            pos[i * 3 + 1] = pos[i * 3 + 1]! + (ay * kk - pos[i * 3 + 1]!) * s;
            pos[i * 3 + 2] = pos[i * 3 + 2]! + (az * kk - pos[i * 3 + 2]!) * s;
          } else if (T === "pinch") {
            const s = w * S0 * 0.5;
            pos[i * 3] = pos[i * 3]! + (center.x - pos[i * 3]!) * s;
            pos[i * 3 + 1] = pos[i * 3 + 1]! + (center.y - pos[i * 3 + 1]!) * s;
            pos[i * 3 + 2] = pos[i * 3 + 2]! + (center.z - pos[i * 3 + 2]!) * s;
          }
        }
      }
      computeNormals(pos, m.faces, n, normals);
      const r = refs.current;
      if (r) {
        (r.geom.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
        (r.geom.getAttribute("normal") as THREE.BufferAttribute).needsUpdate = true;
      }
    }

    const onLeave = () => {
      brushCursor.visible = false;
    };
    renderer.domElement.addEventListener("contextmenu", (e) => e.preventDefault());
    renderer.domElement.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    const detachGestures = attachTrackpadGestures(renderer.domElement, {
      onZoom(factor) {
        orbit.dist = Math.max(size * 0.3, Math.min(size * 20, orbit.dist / factor));
        place();
      },
      onPan(dx, dy) {
        orbit.az -= dx * 0.006;
        orbit.el = Math.max(-1.45, Math.min(1.45, orbit.el + dy * 0.006));
        place();
      },
    });

    const resize = () => {
      const w = mount.clientWidth || 1,
        h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    let raf = 0;
    const loop = () => {
      // Keep the cursor sized to the live radius even if the radius changes while the pointer is still.
      if (brushCursor.visible) brushCursor.scale.setScalar(live.current.radius);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      // Hand the (possibly re-orbited) view back to the object-mode camera so leaving Sculpt is seamless too.
      useStore.viewport.get()?.applyCameraState({
        target: [orbit.target.x, orbit.target.y, orbit.target.z],
        radius: orbit.dist,
        theta: orbit.az,
        phi: Math.PI / 2 - orbit.el,
      });
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      detachGestures();
      brushDisc.geometry.dispose();
      (brushDisc.material as THREE.Material).dispose();
      brushRing.geometry.dispose();
      (brushRing.material as THREE.Material).dispose();
      geom.dispose();
      (surface.material as THREE.Material).dispose();
      renderer.dispose();
      pmrem.dispose();
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
      refs.current = null;
      meshRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // The brush options are the tool row's options bar (SculptOptions) — this surface is just the sculpt canvas.
  return (
    <div className="threed-assembly">
      <div className="threed-assembly-canvas" ref={mountRef} />
    </div>
  );
}

/**
 * The brush's options: the tool row's options bar while Sculpt is the mode, drawn from the sculpt tool's declaration
 * and kept in settings.json (`3d.tools.sculpt.<option>`). Each change applies to the next stroke; the canvas reads
 * them through the store.
 */
export function SculptOptions() {
  const useStore = useDocumentStore();
  const setSculpt = useStore((s) => s.setSculpt);
  const [value, set] = useStoredToolOptions(SCULPT_TOOL, (o) =>
    setSculpt({ tool: o.brush as SculptTool, radius: o.radius as number, strength: o.strength as number, invert: o.invert as boolean }),
  );
  return <ToolOptionsBar tool={SCULPT_TOOL} value={value} onChange={set} className="threed-tool-options" />;
}
