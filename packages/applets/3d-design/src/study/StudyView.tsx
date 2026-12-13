"use client";
/**
 * THE STUDY MODE'S VIEW — the part a study names, its faces coloured by what picks them (a fixture, a load, the face
 * chosen now), and after a run the field of the finest level painted on the surface the solver meshed.
 *
 * A click (a press and release without a drag) chooses the face under the pointer: `onPick` gets the body, the face
 * and the point on it. A drag orbits; the wheel zooms. The view buttons look along an axis at the whole part, so a face
 * at the end of a long part can be clicked at the centre of the view.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { heat, type PartBody, type PartFace, type Vec3 } from "./model";

/** How a face is drawn: by what picks it (the order is the order of precedence). */
export type FaceRole = "selected" | "fixture" | "load" | "both" | "inlet" | "outlet";
export const ROLE_COLORS: Record<FaceRole | "part", string> = {
  part: "#9aa3ad",
  fixture: "#2f6fdf",
  load: "#e0751f",
  both: "#9b4fd6",
  inlet: "#1f9e6e",
  outlet: "#c83f8a",
  selected: "#f2c230",
};

export interface ShownField {
  positions: number[];
  triangles: number[];
  values: number[];
  min: number;
  max: number;
}

export type ViewDirection = "iso" | "front" | "right" | "left" | "top";
const DIRECTIONS: Record<ViewDirection, Vec3> = {
  iso: [1, -1.2, 0.9],
  front: [0, -1, 0],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  top: [0, 0, 1],
};

interface Props {
  bodies: PartBody[];
  /** `${body}#${face index}` → its role. */
  roles: Map<string, FaceRole>;
  field: ShownField | null;
  view: { direction: ViewDirection; nonce: number };
  onPick(body: PartBody, face: PartFace, point: Vec3): void;
  label: string;
}

export function StudyView({ bodies, roles, field, view, onPick, label }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const three = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    content: THREE.Group;
    draw(): void;
    fit?: () => void;
  } | null>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const bodiesRef = useRef(bodies);
  bodiesRef.current = bodies;

  // The renderer, the camera and the lights: once per mount.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
    camera.up.set(0, 0, 1);
    scene.add(new THREE.HemisphereLight(0xf6f9ff, 0x2d3846, 1.35));
    const key = new THREE.DirectionalLight(0xfff4e6, 1.55);
    camera.add(key);
    key.position.set(0.45, 0.65, 1.0);
    const rim = new THREE.DirectionalLight(0xb8d4ff, 0.72);
    camera.add(rim);
    rim.position.set(-0.7, -0.45, 0.4);
    const fill = new THREE.DirectionalLight(0xdce6f2, 0.42);
    camera.add(fill);
    fill.position.set(-0.2, 0.8, -0.6);
    scene.add(camera);
    const content = new THREE.Group();
    scene.add(content);
    const controls = new OrbitControls(camera, renderer.domElement);
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => renderer.render(scene, camera));
    };
    controls.addEventListener("change", draw);
    const size = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // A new size frames the part again: what fitted a narrow pane is cut off in a wider one, and the reverse.
      three.current?.fit?.();
      draw();
    };
    const resize = new ResizeObserver(size);

    // A click picks; a drag orbits.
    let down: { x: number; y: number } | null = null;
    const press = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const release = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      down = null;
      const r = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects(content.children.filter((o) => o.userData.body), false)[0];
      if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return;
      const body = bodiesRef.current.find((b) => b.id === hit.object.userData.body);
      const k = hit.faceIndex * 3;
      const face = body?.faces.find((f) => k >= f.start && k < f.start + f.count);
      if (body && face) pickRef.current(body, face, [hit.point.x, hit.point.y, hit.point.z]);
    };
    renderer.domElement.addEventListener("pointerdown", press);
    renderer.domElement.addEventListener("pointerup", release);
    three.current = { renderer, scene, camera, controls, content, draw };
    resize.observe(el);
    size();
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      renderer.domElement.removeEventListener("pointerdown", press);
      renderer.domElement.removeEventListener("pointerup", release);
      controls.dispose();
      content.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
      three.current = null;
    };
  }, []);

  // What is drawn: the part with its faces coloured, or the field.
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    for (const o of [...t.content.children]) {
      t.content.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      for (const mat of ([] as THREE.Material[]).concat(m.material ?? [])) mat.dispose();
    }
    const edges = new THREE.LineBasicMaterial({ color: 0x161b22, transparent: true, opacity: 0.32 });
    const bodyTint = (id: string): { color: string; metalness: number; roughness: number } => {
      if (/knuckle|joint|pin|hinge|bearing/i.test(id)) return { color: "#b8945e", metalness: 0.78, roughness: 0.26 };
      if (/fibre|fiber|tendon|muscle|cable/i.test(id)) return { color: "#d47624", metalness: 0.45, roughness: 0.34 };
      if (/pad|grip|elastomer|silicone/i.test(id)) return { color: "#272c34", metalness: 0.04, roughness: 0.84 };
      if (/finger|phalanx|palm|hand/i.test(id)) return { color: "#d7d0c5", metalness: 0.34, roughness: 0.34 };
      return { color: ROLE_COLORS.part, metalness: 0.18, roughness: 0.48 };
    };
    for (const b of bodies) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b.mesh.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(b.mesh.normals, 3));
      g.setIndex(new THREE.BufferAttribute(b.mesh.indices, 1));
      const order: (FaceRole | "part")[] = ["part", "fixture", "load", "both", "inlet", "outlet", "selected"];
      const baseLook = bodyTint(b.id);
      const materials = order.map(
        (r) =>
          new THREE.MeshStandardMaterial({
            color: r === "part" ? baseLook.color : ROLE_COLORS[r],
            metalness: r === "part" ? baseLook.metalness : 0.14,
            roughness: r === "part" ? baseLook.roughness : 0.44,
            side: THREE.DoubleSide,
            ...(field ? { transparent: true, opacity: 0.22, depthWrite: false } : {}),
          }),
      );
      for (const f of b.faces) g.addGroup(f.start, f.count, order.indexOf(field ? "part" : (roles.get(`${b.id}#${f.index}`) ?? "part")));
      const mesh = new THREE.Mesh(g, materials);
      mesh.userData.body = b.id;
      t.content.add(mesh);
      if (!field) t.content.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 24), edges));
    }
    if (field) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(field.positions, 3));
      const colors = new Float32Array(field.values.length * 3), span = field.max - field.min || 1;
      field.values.forEach((v, i) => {
        const norm = (v - field.min) / span;
        const [cr, cg, cb] = heat(norm);
        // Subtle iso-stress contour bands every 10% so joint & fibre stress gradients read crisply!
        const band = Math.abs(((norm * 10) % 1) - 0.5);
        const contour = band < 0.035 ? 0.84 : 1.0;
        colors.set([cr * contour, cg * contour, cb * contour], i * 3);
      });
      g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      g.setIndex(field.triangles);
      g.computeVertexNormals();
      t.content.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.16, roughness: 0.34, side: THREE.DoubleSide })));
    }
    t.draw();
  }, [bodies, roles, field]);

  // Look along an axis at the whole part (on open, and at each view button).
  useEffect(() => {
    const t = three.current;
    if (!t || !bodies.length) return;
    const box = new THREE.Box3();
    for (const b of bodies) {
      const p = b.mesh.positions;
      for (let i = 0; i < p.length; i += 3) box.expandByPoint(new THREE.Vector3(p[i], p[i + 1], p[i + 2]));
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const d = new THREE.Vector3(...DIRECTIONS[view.direction]).normalize();
    t.fit = () => {
      // The narrower of the two angles of view decides: a tall pane fits the part across, a wide one top to bottom.
      const half = Math.min((t.camera.fov * Math.PI) / 360, Math.atan(Math.tan((t.camera.fov * Math.PI) / 360) * t.camera.aspect));
      const dist = (sphere.radius / Math.sin(half)) * 1.1;
      t.camera.up.set(0, 0, 1);
      if (view.direction === "top") t.camera.up.set(0, 1, 0);
      t.camera.position.copy(sphere.center).addScaledVector(d, dist);
      t.camera.near = dist / 100;
      t.camera.far = dist * 100;
      t.camera.updateProjectionMatrix();
      t.controls.target.copy(sphere.center);
      t.controls.update();
      t.draw();
    };
    t.fit();
    // A new part is framed once; a view button (and a new size of the pane) frames it again.
  }, [bodies.length > 0, view.direction, view.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={host} data-study-view="" aria-label={label} className="h-full w-full" />;
}
