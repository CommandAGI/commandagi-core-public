/**
 * **The studio viewport core** — one self-contained WebGL view, owned by ONE trial tile.
 *
 * Why this exists rather than reusing the 3D editor's `ThreeDScene`: that component renders through the
 * editor's zustand document store, and that store is a MODULE SINGLETON. One editor, one document — which
 * is exactly right for an editor and exactly wrong for a studio, whose whole premise is a GRID of
 * independently-advancing trials. With several `ThreeDScene`s mounted, every tile wrote its document into
 * the same store, so every tile drew whichever trial rendered last, the molecular solver stepped that one
 * trial's atoms, and each store write re-derived a different "content signature" in every viewport, which
 * made all of them re-frame — the "camera resets whenever I change a view setting" bug. None of that is a
 * missing feature in the editor; it is a surface being asked for something it is not.
 *
 * So a studio tile gets its own renderer, its own camera, its own solver and its own content group, and
 * shares nothing with its siblings but the code below.
 *
 * The camera is the tile's, and it is NEVER touched by a content or display change. It is re-framed in
 * exactly two situations: the first time content arrives, and when the user presses the tile's Reframe
 * button (`fit()`).
 *
 * Nothing here imports `three` statically — the web worker bundle has a hard size ceiling, and three is
 * loaded by the React wrapper's mount effect and handed in. The type-only imports below are erased.
 */
import type * as THREE_NS from "three";
import type { OrbitControls as OrbitControlsType } from "three/examples/jsm/controls/OrbitControls.js";
import type { BgId } from "@commandagi/app-3d-design/ui/render/backgrounds";
import type { StudioEnv, StudioLighting } from "@commandagi/primitives";

type THREE = typeof THREE_NS;

/** The three.js pieces the React wrapper loads and hands in. */
export interface SceneModules {
  THREE: THREE;
  OrbitControls: typeof OrbitControlsType;
  RoomEnvironment: new () => THREE_NS.Scene & { dispose?: () => void };
  /** `@commandagi/app-3d-design/ui/render/backgrounds` — the shared skybox gradient presets. */
  backgrounds: {
    backgroundValue: (
      id: BgId | undefined,
      customUrl?: string | null,
    ) => THREE_NS.Texture | THREE_NS.Color | null;
  };
}

/** What the outline hull is drawn from: a geometry plus the world matrix of the instance to hug. */
export interface OutlineTarget {
  geometry: THREE_NS.BufferGeometry;
  matrixWorld: THREE_NS.Matrix4;
}

export interface StudioViewport {
  /** Adapters add their objects here. Everything under it is picked, framed and lit. */
  readonly content: THREE_NS.Group;
  readonly scene: THREE_NS.Scene;
  camera(): THREE_NS.Camera;
  /** Lighting rig, skybox, ground plane and projection. Cheap; safe to call on every render. */
  setEnv(env: StudioEnv, dark: boolean): void;
  setAutoRotate(on: boolean): void;
  /** The app-owned selection, drawn as a normal-expanded inverted hull. `null` clears it. */
  setOutline(target: OutlineTarget | null): void;
  /** Frame the current content. Called on first content and on the tile's Reframe — never otherwise. */
  fit(): void;
  /** Re-frame on the NEXT frame in which content exists. Used when content is still loading. */
  fitWhenReady(): void;
  /** Mark the picture stale so the loop draws one more frame (an idle tile does not redraw). */
  invalidate(): void;
  /** Per-frame hook. `dt` is wall seconds since the previous frame, unscaled. Returns an unsubscribe. */
  onFrame(cb: (dt: number, camera: THREE_NS.Camera) => void): () => void;
  /** Raycast the content group from a client-space point. Nearest first. */
  pick(clientX: number, clientY: number): THREE_NS.Intersection[];
  /**
   * **What did the human circle?** — every mesh the given client-space rectangle covers.
   *
   * The region counterpart of {@link pick}, and it lives here for the same reason: the viewport is the
   * only thing that owns the camera, so it is the only thing that can say where an object IS on screen.
   * Anything outside would have to re-derive the projection and would get it wrong the moment the camera
   * moved.
   *
   * A mesh counts as circled when {@link REGION_COVERAGE} of its projected screen box falls inside the
   * rectangle — the same threshold the platform's deixis resolver uses, so a lasso in a studio means what
   * a lasso means in the 3D editor. Largest first: you mean the thing you drew around, not its smallest
   * child.
   */
  pickRegion(rect: {
    left: number;
    top: number;
    width: number;
    height: number;
  }): THREE_NS.Object3D[];
  /** The radius of the framed content, for adapters that size things against it (ground, shadows). */
  radius(): number;
  dispose(): void;
}

/**
 * How much of an object must fall inside a lasso before it counts as circled.
 *
 * The same 0.6 the platform's deixis resolver uses (`appkit-ui/editorDeixis`), restated rather than
 * imported because this module is the render layer and carries no dependency on the interaction one.
 * Keeping the NUMBER identical is what makes a lasso mean one thing across the product; a studio that
 * quietly used 0.3 would select things the agent was never told about.
 */
export const REGION_COVERAGE = 0.6;

// ── Lighting rigs ────────────────────────────────────────────────────────────
//
// Ratios only. A rig never touches materials, so an authored skin tone, a CPK element colour and a PBR
// metal all stay exactly what the document says they are — the light is the only thing that changes.
const RIGS: Record<StudioLighting, { ambient: number; key: number; fill: number; rim: number }> = {
  studio: { ambient: 0.72, key: 3.0, fill: 1.25, rim: 1.8 },
  clinical: { ambient: 0.95, key: 3.0, fill: 2.1, rim: 1.3 },
  inspection: { ambient: 0.5, key: 4.0, fill: 0.85, rim: 2.6 },
  soft: { ambient: 1.15, key: 1.5, fill: 1.6, rim: 1.0 },
  dramatic: { ambient: 0.22, key: 5.2, fill: 0.3, rim: 3.2 },
};

/** The skybox a trial gets when its experiment says `auto` — follow the app's own light/dark theme. */
export function resolvedSkybox(env: StudioEnv, dark: boolean): BgId | null {
  if (env.skybox === "none") return null;
  if (env.skybox === "auto") return dark ? "space" : "studio";
  return env.skybox;
}

/** Outline thickness in CSS pixels — thin enough to read as a rim, thick enough to survive a 1× display. */
const OUTLINE_PX = 2.5;

/**
 * The selection outline. An INVERTED HULL expanded along each vertex NORMAL in view space, which is the
 * technique Blender and Onshape both use and the reason this replaced the previous highlight: that one
 * scaled the selected mesh about its own local ORIGIN, so any part whose origin was not its centroid drew
 * a lopsided halo that slid away from the shape as the camera moved, and it stacked a translucent blue
 * copy on top of the surface you were trying to look at. A normal expansion hugs the silhouette by
 * construction, and being back-faced and depth-tested it is occluded exactly like real geometry.
 */
const OUTLINE_VERT = /* glsl */ `
  uniform float uThickness;   // view-space expansion per unit of reference depth
  uniform float uOrtho;       // 1.0 when the active camera is orthographic
  uniform float uOrthoRef;    // the ortho frustum height (its "depth" substitute)
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    float ref = uOrtho > 0.5 ? uOrthoRef : max(1e-4, -mv.z);
    mv.xyz += n * uThickness * ref;
    gl_Position = projectionMatrix * mv;
  }
`;
const OUTLINE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  void main() { gl_FragColor = vec4(uColor, 1.0); }
`;

export interface ViewportOptions {
  /** CSS colour for the selection outline — the app accent, so the viewport stays on the monochrome system. */
  outlineColor: string;
  /** Shadows and a higher pixel ratio. A grid of many tiles passes false. */
  highQuality?: boolean;
}

export function createViewport(
  mods: SceneModules,
  host: HTMLElement,
  opts: ViewportOptions,
): StudioViewport {
  const { THREE, OrbitControls, RoomEnvironment, backgrounds } = mods;

  const scene = new THREE.Scene();
  const content = new THREE.Group();
  scene.add(content);

  const width = () => Math.max(1, host.clientWidth);
  const height = () => Math.max(1, host.clientHeight);

  const perspective = new THREE.PerspectiveCamera(45, width() / height(), 0.01, 4000);
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -4000, 4000);
  let active: THREE_NS.Camera = perspective;
  let orthoHeight = 2;

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setSize(width(), height());
  renderer.setPixelRatio(
    Math.min(
      opts.highQuality ? 2 : 1.5,
      typeof window === "undefined" ? 1 : window.devicePixelRatio,
    ),
  );
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  // Shadows are ON unconditionally. They used to be gated on a "high" quality flag, and the ground plane
  // is a ShadowMaterial — a material that draws NOTHING but received shadows — so at standard quality the
  // ground was mathematically invisible. A ground toggle that cannot ever show anything is worse than no
  // toggle; the map size is what varies with quality instead.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  renderer.domElement.style.touchAction = "none";
  host.appendChild(renderer.domElement);

  // PBR reflections. The rig above sets the mood; this is what keeps a metal reading as metal.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const envTarget = pmrem.fromScene(room, 0.04);
  scene.environment = envTarget.texture;
  room.dispose?.();

  const controls = new OrbitControls(perspective, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.autoRotateSpeed = 1.6;

  // ── Lights (one rig, re-aimed and re-levelled rather than rebuilt) ─────────
  const hemi = new THREE.HemisphereLight(0xffffff, 0x808080, 0.72);
  const key = new THREE.DirectionalLight(0xffffff, 3);
  key.position.set(2.6, 4.2, 3.4);
  key.castShadow = true;
  key.shadow.mapSize.set(opts.highQuality ? 2048 : 1024, opts.highQuality ? 2048 : 1024);
  const fill = new THREE.DirectionalLight(0xffffff, 1.25);
  fill.position.set(-3.4, 1.2, 2.2);
  const rim = new THREE.DirectionalLight(0xffffff, 1.8);
  rim.position.set(-1.2, 2.4, -3.6);
  scene.add(hemi, key, fill, rim, key.target);

  // ── Ground (a real shadow catcher, sized and placed from the content) ──────
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.22 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  ground.visible = false;
  scene.add(ground);

  // ── Selection outline ─────────────────────────────────────────────────────
  // Held as named objects rather than reached through `material.uniforms[...]`, which under
  // noUncheckedIndexedAccess is a possibly-undefined lookup on every frame.
  const uThickness = { value: 0.01 };
  const uOrtho = { value: 0 };
  const uOrthoRef = { value: 1 };
  const outlineMat = new THREE.ShaderMaterial({
    uniforms: {
      uThickness,
      uOrtho,
      uOrthoRef,
      uColor: { value: new THREE.Color(opts.outlineColor) },
    },
    vertexShader: OUTLINE_VERT,
    fragmentShader: OUTLINE_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
  });
  const outline = new THREE.Mesh(new THREE.BufferGeometry(), outlineMat);
  outline.visible = false;
  outline.matrixAutoUpdate = false;
  outline.frustumCulled = false;
  outline.renderOrder = 20;
  scene.add(outline);

  // ── State ─────────────────────────────────────────────────────────────────
  let contentRadius = 1;
  let contentCenter = new THREE.Vector3();
  let framed = false;
  let wantFit = false;
  let autoRotate = false;
  let dirty = true;
  let disposed = false;
  let lastMs = 0;
  const frameHooks = new Set<(dt: number, camera: THREE_NS.Camera) => void>();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  const measure = (): boolean => {
    const box = new THREE.Box3().setFromObject(content);
    if (box.isEmpty()) return false;
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(span) || span <= 0) return false;
    contentRadius = Math.max(span * 0.5, 1e-3);
    contentCenter = box.getCenter(new THREE.Vector3());
    // Aim the key light's shadow frustum at the content. Left at three's ±5 default, a model an order of
    // magnitude larger or smaller than that box casts no shadow at all — the second reason the ground
    // toggle appeared to do nothing.
    const s = contentRadius * 2.2;
    const cam = key.shadow.camera as THREE_NS.OrthographicCamera;
    cam.left = -s;
    cam.right = s;
    cam.top = s;
    cam.bottom = -s;
    cam.near = 0.01;
    cam.far = contentRadius * 24 + 10;
    cam.updateProjectionMatrix();
    key.position
      .copy(contentCenter)
      .add(new THREE.Vector3(2.6, 4.2, 3.4).multiplyScalar(contentRadius * 1.8));
    key.target.position.copy(contentCenter);
    key.target.updateMatrixWorld();
    fill.position
      .copy(contentCenter)
      .add(new THREE.Vector3(-3.4, 1.2, 2.2).multiplyScalar(contentRadius * 1.8));
    rim.position
      .copy(contentCenter)
      .add(new THREE.Vector3(-1.2, 2.4, -3.6).multiplyScalar(contentRadius * 1.8));
    ground.scale.set(contentRadius * 8, contentRadius * 8, 1);
    ground.position.set(contentCenter.x, box.min.y - contentRadius * 0.02, contentCenter.z);
    return true;
  };

  const applyProjection = () => {
    const aspect = width() / height();
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
    orthoHeight =
      Math.max(1e-3, controls.target.distanceTo(perspective.position)) *
      Math.tan((perspective.fov * Math.PI) / 360) *
      2;
    ortho.left = (-orthoHeight * aspect) / 2;
    ortho.right = (orthoHeight * aspect) / 2;
    ortho.top = orthoHeight / 2;
    ortho.bottom = -orthoHeight / 2;
    ortho.updateProjectionMatrix();
  };

  const fit = () => {
    if (!measure()) {
      wantFit = true;
      return;
    }
    wantFit = false;
    framed = true;
    const dir = new THREE.Vector3(1, 0.55, 1).normalize();
    const distance = (contentRadius / Math.sin((perspective.fov * Math.PI) / 360)) * 1.25;
    controls.target.copy(contentCenter);
    perspective.position.copy(contentCenter).addScaledVector(dir, distance);
    perspective.near = Math.max(1e-4, distance / 800);
    perspective.far = distance * 40;
    ortho.position.copy(perspective.position);
    ortho.quaternion.copy(perspective.quaternion);
    applyProjection();
    controls.update();
    dirty = true;
  };

  const setEnv = (env: StudioEnv, dark: boolean) => {
    const rig = RIGS[env.lighting] ?? RIGS.studio;
    hemi.intensity = rig.ambient;
    key.intensity = rig.key;
    fill.intensity = rig.fill;
    rim.intensity = rig.rim;
    const sky = resolvedSkybox(env, dark);
    scene.background = sky ? backgrounds.backgroundValue(sky) : null;
    ground.visible = env.ground;
    if (env.ortho !== (active === ortho)) {
      const next = env.ortho ? ortho : perspective;
      next.position.copy(active.position);
      next.quaternion.copy(active.quaternion);
      active = next;
      (controls as unknown as { object: THREE_NS.Camera }).object = active;
      applyProjection();
      controls.update();
    }
    dirty = true;
  };

  const setOutline = (target: OutlineTarget | null) => {
    if (!target) {
      if (outline.visible) dirty = true;
      outline.visible = false;
      return;
    }
    outline.geometry = target.geometry;
    outline.matrix.copy(target.matrixWorld);
    outline.visible = true;
    dirty = true;
  };

  controls.addEventListener("change", () => {
    dirty = true;
  });

  const resize = new ResizeObserver(() => {
    renderer.setSize(width(), height());
    applyProjection();
    dirty = true;
  });
  resize.observe(host);

  const loop = () => {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    const dt = lastMs === 0 ? 0 : Math.min(0.1, (now - lastMs) / 1000);
    lastMs = now;

    if (wantFit) fit();
    for (const hook of frameHooks) hook(dt, active);

    controls.autoRotate = autoRotate;
    // `controls.update()` reports whether damping or auto-rotation actually moved the camera, so an idle
    // tile settles to zero work instead of re-rendering a still picture sixty times a second — which
    // matters when a cohort puts six of these on one screen.
    const moved = controls.update();
    if (!dirty && !moved && !autoRotate) return;
    dirty = false;

    // Outline thickness is resolved to CSS pixels every frame: it must not fatten as you zoom out.
    const px = OUTLINE_PX / Math.max(1, height());
    uThickness.value = active === ortho ? px : px * 2 * Math.tan((perspective.fov * Math.PI) / 360);
    uOrtho.value = active === ortho ? 1 : 0;
    uOrthoRef.value = orthoHeight;

    renderer.render(scene, active);
  };
  let raf = requestAnimationFrame(loop);

  return {
    content,
    scene,
    camera: () => active,
    setEnv,
    setAutoRotate: (on) => {
      autoRotate = on;
      dirty = true;
    },
    setOutline,
    fit,
    fitWhenReady: () => {
      if (!framed) wantFit = true;
    },
    invalidate: () => {
      dirty = true;
    },
    onFrame: (cb) => {
      frameHooks.add(cb);
      return () => frameHooks.delete(cb);
    },
    pickRegion: (region) => {
      const box = renderer.domElement.getBoundingClientRect();
      const camera = active;
      camera.updateMatrixWorld();
      const hits: { object: THREE_NS.Object3D; area: number }[] = [];
      const bounds = new THREE.Box3();
      const corner = new THREE.Vector3();
      content.traverse((object) => {
        if (!(object as { isMesh?: boolean }).isMesh || !object.visible) return;
        bounds.setFromObject(object);
        if (bounds.isEmpty()) return;
        // The screen AABB of the mesh's world bounds. Projecting the eight CORNERS rather than the
        // centre is what makes a long thin object (an aorta, a bone) hittable along its length instead
        // of only where its midpoint happens to land.
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < 8; i += 1) {
          corner.set(
            i & 1 ? bounds.max.x : bounds.min.x,
            i & 2 ? bounds.max.y : bounds.min.y,
            i & 4 ? bounds.max.z : bounds.min.z,
          );
          corner.project(camera);
          const x = box.left + ((corner.x + 1) / 2) * box.width;
          const y = box.top + ((1 - corner.y) / 2) * box.height;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        const w = maxX - minX;
        const h = maxY - minY;
        if (!(w > 0) || !(h > 0)) return;
        const ix = Math.max(
          0,
          Math.min(maxX, region.left + region.width) - Math.max(minX, region.left),
        );
        const iy = Math.max(
          0,
          Math.min(maxY, region.top + region.height) - Math.max(minY, region.top),
        );
        if ((ix * iy) / (w * h) < REGION_COVERAGE) return;
        hits.push({ object, area: w * h });
      });
      return hits.sort((a, b) => b.area - a.area).map((hit) => hit.object);
    },
    pick: (clientX, clientY) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, active);
      return raycaster.intersectObject(content, true);
    },
    radius: () => contentRadius,
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      frameHooks.clear();
      controls.dispose();
      envTarget.dispose();
      pmrem.dispose();
      outlineMat.dispose();
      ground.geometry.dispose();
      (ground.material as THREE_NS.Material).dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

/** Dispose every geometry/material under an object and detach it from its parent. */
export function disposeSubtree(THREE: THREE, object: THREE_NS.Object3D): void {
  object.traverse((node) => {
    const mesh = node as THREE_NS.Mesh;
    if (!(mesh as { isMesh?: boolean }).isMesh) return;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
  object.parent?.remove(object);
}
