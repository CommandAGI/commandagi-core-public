// The scene box around the model: real geometry in the viewport's world, so it turns and shifts with the camera.
//
//   studio     a lit cyclorama (a floor that curves up into a round wall), built here
//   natural, home, store, warehouse, factory
//              a CC0 Poly Haven panorama projected onto a dome with a flat floor (GroundedSkybox): the floor and
//              the room keep their perspective as the camera orbits; the files and their provenance are in
//              assets/backdrops/, served from the app bundle (3d-design/backdrops/)
//   space      stars in three shells at different distances (they move against each other) and a lit planet
//   grid       a dark floor ruled in cells and sections that fades into the dark around it, after the simulations
//              of the CommandAGI landing page (the world view's grid backdrop draws the same: workbench/scene.js)
//   none       nothing: the theme's stage (CSS) shows through the transparent canvas
//
// The box is drawn behind everything (its vertices are pinned to the far plane), so it never hides the model, the
// grid or a gizmo, and the far plane never cuts it. It stands on the model's lowest point and is sized to the model.
// Reflections still come from the viewport's StudioEnvironment: a backdrop changes the picture, never the lighting a
// person judges a surface by.

import * as THREE from "three";
import { GroundedSkybox } from "three/examples/jsm/objects/GroundedSkybox.js";
import type { BackdropId } from "@commandagi/3d-core";
import { BG_PRESETS, type BgId } from "./backgrounds";

/** Where the studio's key light and key softbox sit (unit direction, Z up): high, over the design's back right. */
export const KEY_LIGHT_DIR = new THREE.Vector3(0.45, 0.7, 1.6).normalize();

/** Shared studio lighting rig constants (Z up) used by both the viewport and backdrop thumbnails. */
export const STUDIO_RIG = {
  exposure: 0.8,
  keyColor: 0xfff3e6,
  keyIntensity: 1.8,
  fillColor: 0xdfe8ff,
  fillIntensity: 0.22,
  fillDir: new THREE.Vector3(-1, -0.6, 0.8),
  hemiSky: 0xeef3ff,
  hemiGround: 0x1a1714,
  hemiIntensity: 0.12,
} as const;

/** Linear radiance gain calibrated so StudioEnvironment delivers ~1.0 zenith irradiance, 0.40–0.50 horizon, 0.10–0.15 floor. */
export const STUDIO_GAIN = 0.48;

/**
 * Z-up procedural product-studio environment (metres, Node-safe): dark neutral cyclorama shell with warm floor bounce,
 * high-contrast overhead studio strips, warm diffused key softbox aligned to `KEY_LIGHT_DIR`, cool fill softbox, twin
 * vertical rim strips and matte-black negative-fill flags that carve crisp contrast bands into curved metals and plastics.
 */
export class StudioEnvironment extends THREE.Scene {
  constructor(gain = STUDIO_GAIN) {
    super();
    const emit = (l: number, tint: readonly [number, number, number] = [1, 1, 1], side: THREE.Side = THREE.DoubleSide) =>
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(l * gain * tint[0], l * gain * tint[1], l * gain * tint[2]),
        side,
        toneMapped: false,
      });

    // Room shell (24 × 24 × 12 m, floor at z = −3, ceiling at z = +9). BoxGeometry face order: +X, −X, +Y, −Y, +Z, −Z.
    const room = new THREE.Mesh(new THREE.BoxGeometry(24, 24, 12), [
      emit(0.035, [1, 1, 1], THREE.BackSide),
      emit(0.035, [1, 1, 1], THREE.BackSide),
      emit(0.035, [1, 1, 1], THREE.BackSide),
      emit(0.035, [1, 1, 1], THREE.BackSide),
      emit(0.02, [0.96, 0.98, 1], THREE.BackSide),
      emit(0.08, [1, 0.94, 0.86], THREE.BackSide),
    ]);
    room.position.set(0, 0, 3);
    this.add(room);

    // Key softbox aligned with KEY_LIGHT_DIR: diffused brightness gradient (1.0 centre → 0.5 rim) in vertex colours.
    const keyGeo = new THREE.PlaneGeometry(3, 2, 10, 6);
    const keyPos = keyGeo.getAttribute("position") as THREE.BufferAttribute;
    const keyCol = new Float32Array(keyPos.count * 3);
    for (let i = 0; i < keyPos.count; i++) {
      const nx = keyPos.getX(i) / 1.5;
      const ny = keyPos.getY(i) / 1.0;
      const d = Math.min(1, Math.hypot(nx, ny));
      const v = 1 - 0.5 * d * d;
      keyCol[3 * i] = v;
      keyCol[3 * i + 1] = v;
      keyCol[3 * i + 2] = v;
    }
    keyGeo.setAttribute("color", new THREE.BufferAttribute(keyCol, 3));
    const keyMat = emit(9, [1, 0.95, 0.88]);
    keyMat.vertexColors = true;
    const keyBox = new THREE.Mesh(keyGeo, keyMat);
    keyBox.position.copy(KEY_LIGHT_DIR).multiplyScalar(7);
    keyBox.up.set(0, 0, 1);
    keyBox.lookAt(0, 0, 0);
    this.add(keyBox);

    // Three overhead studio strip softboxes running along X at z = 6 m.
    const stripGeo = new THREE.PlaneGeometry(8, 0.4);
    const stripMat = emit(6, [1, 1, 1]);
    for (const y of [-1.6, 0, 1.6]) {
      const strip = new THREE.Mesh(stripGeo, stripMat);
      strip.position.set(0, y, 6);
      strip.rotation.x = Math.PI;
      this.add(strip);
    }

    // Cool fill softbox opposite the key.
    const fillDir = new THREE.Vector3(-0.75, -0.55, 0.35).normalize();
    const fillBox = new THREE.Mesh(new THREE.PlaneGeometry(5, 3.5), emit(2.6, [0.88, 0.94, 1.06]));
    fillBox.position.copy(fillDir).multiplyScalar(7);
    fillBox.up.set(0, 0, 1);
    fillBox.lookAt(0, 0, 0);
    this.add(fillBox);

    // Twin vertical rim strips for crisp grazing edge highlights on bevels and cylindrical parts.
    const rimGeo = new THREE.PlaneGeometry(0.9, 5.5);
    const rimMat = emit(8.5, [0.95, 0.98, 1.05]);
    for (const dir of [
      new THREE.Vector3(-0.35, 0.95, 0.25).normalize(),
      new THREE.Vector3(0.9, -0.3, 0.2).normalize(),
    ]) {
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.copy(dir).multiplyScalar(7);
      rim.up.set(0, 0, 1);
      rim.lookAt(0, 0, 0);
      this.add(rim);
    }

    // Subtle warm bounce card opposite the rim to lift vertical shadow detail without flattening contrast.
    const bounceDir = new THREE.Vector3(0.15, -0.96, 0.22).normalize();
    const bounceCard = new THREE.Mesh(new THREE.PlaneGeometry(6, 3.5), emit(1.1, [1, 0.95, 0.88]));
    bounceCard.position.copy(bounceDir).multiplyScalar(7.5);
    bounceCard.up.set(0, 0, 1);
    bounceCard.lookAt(0, 0, 0);
    this.add(bounceCard);

    // Matte-black negative-fill flags flanking the subject to carve dark specular contrast bands.
    const flagGeo = new THREE.PlaneGeometry(4, 5);
    const flagMat = emit(0.0015, [1, 1, 1]);
    for (const x of [-4.5, 4.5]) {
      const flag = new THREE.Mesh(flagGeo, flagMat);
      flag.position.set(x, -1, 1);
      flag.up.set(0, 0, 1);
      flag.lookAt(0, -1, 1);
      this.add(flag);
    }

    this.updateMatrixWorld(true);
  }

  dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      const list = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of list) mats.add(mat);
    });
    for (const g of geos) g.dispose();
    for (const mat of mats) mat.dispose();
  }
}

/** The panorama of each photographed backdrop, a file of the app bundle's `3d-design/backdrops/`. */
export const BACKDROP_PANORAMAS: Partial<Record<BackdropId, string>> = {
  natural: "natural.jpg",
  home: "home.jpg",
  store: "store.jpg",
  warehouse: "warehouse.jpg",
  factory: "factory.jpg",
};

/** The dome's radius in units of the panorama's camera height (GroundedSkybox: height 1). */
const DOME_RADIUS = 40;
/** The panorama's camera height, in units of the model's largest extent: the model reads as a thing in the room. */
const HEIGHT_PER_EXTENT = 1.6;
/** Smallest model extent the box is sized to (mm): an empty document or a single point still gets a room. */
const MIN_EXTENT = 60;

/** Where the bundle's files are (`dist-apps/`), or null outside the workbench: then only the tint shows. */
function assetBase(): string | null {
  const base = (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
  if (typeof base !== "string" || !base) return null;
  return new URL(base.endsWith("/") ? base : `${base}/`, globalThis.location?.href).href;
}

export function panoramaUrl(id: BackdropId): string | null {
  const file = BACKDROP_PANORAMAS[id];
  const base = assetBase();
  return file && base ? new URL(`3d-design/backdrops/${file}`, base).href : null;
}

/** One image per URL for the page: every viewport and the thumbnails share the decoded picture. */
const images = new Map<string, Promise<HTMLImageElement>>();
function loadImage(url: string): Promise<HTMLImageElement> {
  let hit = images.get(url);
  if (!hit) {
    hit = new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`backdrop: ${url} did not load`));
      img.src = url;
    });
    hit.catch(() => images.delete(url));
    images.set(url, hit);
  }
  return hit;
}

/** Pin a material's vertices to the far plane: drawn behind all, never cut by the far plane. */
/**
 * A backdrop's material drawn at the far plane, behind everything. An opaque one is drawn first (`behind`) with no depth
 * test. A transparent one keeps its depth test: three.js draws every transparent object after every opaque one,
 * whatever its render order, so with no test it was drawn over the model. Until 2026-11-24 the studio's floor glow
 * (up to 55 % white) lay over every design in the studio and washed out its colours: a cocoa base drew grey and an ink
 * iris pale (the HeyFabLab Pals' pictures). At the far plane its depth is 1, and the test passes only where nothing
 * nearer was drawn.
 */
export function atFar<M extends THREE.Material>(m: M): M {
  m.depthWrite = false;
  m.depthTest = m.transparent;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <project_vertex>",
      "#include <project_vertex>\n  gl_Position.z = gl_Position.w;",
    );
  };
  m.customProgramCacheKey = () => "backdrop-at-far";
  return m;
}

function behind(o: THREE.Object3D, order: number): void {
  o.renderOrder = -1000 + order;
  o.frustumCulled = false;
}

/** A floor that curves up into a round wall, around the up axis (three's lathe turns about Y; the group maps Y→Z). */
const CYC_FLOOR = 3.2;
const CYC_COVE = 1.6;
const CYC_SCALE = 1.4;
/** How far from the middle the camera may go inside each kind of box, in units of the camera height. */
const CYC_REACH = (CYC_FLOOR + CYC_COVE) * CYC_SCALE;

function cyclorama(): THREE.Object3D {
  const floor = CYC_FLOOR;
  const cove = CYC_COVE;
  const wall = 6;
  const pts: THREE.Vector2[] = [new THREE.Vector2(0.001, 0)];
  for (let i = 1; i <= 8; i++) pts.push(new THREE.Vector2((floor * i) / 8, 0));
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    pts.push(new THREE.Vector2(floor + Math.sin(a) * cove, cove - Math.cos(a) * cove));
  }
  pts.push(new THREE.Vector2(floor + cove, wall));
  const geo = new THREE.LatheGeometry(pts, 96);
  // Bake the overhead studio pool and cove gradient into vertex colours so the cyclorama matches the background
  // seamlessly without a transparent floor disc at the far plane.
  const cCenter = new THREE.Color(0xf4f5f7);
  const cFloor = new THREE.Color(0xeceef1);
  const cCove = new THREE.Color(0xe8e9ec);
  const cWall = new THREE.Color(0xdfe1e5);
  const cTop = new THREE.Color(0xe4e6ea);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    const y = pos.getY(i);
    if (y <= 1e-4) {
      const t = Math.min(1, r / floor);
      tmp.copy(cCenter).lerp(cFloor, t * t);
    } else if (y < cove) {
      const t = y / cove;
      tmp.copy(cFloor).lerp(cCove, t);
    } else {
      const t = Math.min(1, (y - cove) / (wall - cove));
      if (t < 0.35) tmp.copy(cCove).lerp(cWall, t / 0.35);
      else tmp.copy(cWall).lerp(cTop, (t - 0.35) / 0.65);
    }
    cols[3 * i] = tmp.r;
    cols[3 * i + 1] = tmp.g;
    cols[3 * i + 2] = tmp.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  const mat = atFar(
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }),
  );
  // Every ray from inside the bowl meets it once, so both sides may be drawn without depth.
  const mesh = new THREE.Mesh(geo, mat);
  behind(mesh, 0);
  const g = new THREE.Group();
  g.add(mesh);
  // In units where the "camera height" is 1, like the panoramas, so one scale rule sizes every box.
  g.scale.setScalar(CYC_SCALE);
  return g;
}

let sharedContactBlob: THREE.DataTexture | null = null;

/**
 * Pure procedural contact-shadow DataTexture (64×64 RGBA8, mipmapped, Node-safe): a tight dark contact core plus a
 * wider soft penumbra that fades smoothly to zero before the square border. Cached at module level (`userData.shared`).
 */
export function contactBlobTexture(): THREE.DataTexture {
  if (sharedContactBlob) return sharedContactBlob;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const dy = ((y + 0.5) / size) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const dx = ((x + 0.5) / size) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const raw = 0.55 * Math.exp(-((r / 0.3) ** 2)) + 0.22 * Math.exp(-((r / 0.75) ** 2));
      const edge = r >= 1 ? 0 : r <= 0.85 ? 1 : 1 - ((r - 0.85) / 0.15) ** 2 * (3 - 2 * ((r - 0.85) / 0.15));
      const alpha = Math.max(0, Math.min(255, Math.round(raw * edge * 255)));
      const idx = (y * size + x) * 4;
      data[idx] = 0;
      data[idx + 1] = 0;
      data[idx + 2] = 0;
      data[idx + 3] = alpha;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.userData.shared = true;
  tex.needsUpdate = true;
  sharedContactBlob = tex;
  return tex;
}

/** A seeded random, so the sky is the same every time it is drawn (and in its thumbnail). */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function starfield(): THREE.Object3D {
  const g = new THREE.Group();
  const rand = seeded(7);
  // Three shells: the near ones move against the far ones as the camera turns (parallax).
  const shells: [radius: number, count: number, size: number][] = [
    [DOME_RADIUS * 0.12, 260, 2.2],
    [DOME_RADIUS * 0.4, 900, 1.6],
    [DOME_RADIUS, 2600, 1.1],
  ];
  shells.forEach(([radius, count, size], i) => {
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    for (let k = 0; k < count; k++) {
      const u = rand() * 2 - 1;
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const d = radius * (0.85 + rand() * 0.3);
      pos.set([Math.cos(a) * r * d, u * d, Math.sin(a) * r * d], k * 3);
      // Star colours from blue-white to warm.
      const t = rand();
      col.set([0.8 + 0.2 * t, 0.85 + 0.1 * rand(), 1 - 0.25 * t], k * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const pts = new THREE.Points(
      geo,
      atFar(new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.95 })),
    );
    behind(pts, i);
    g.add(pts);
  });
  // A planet, lit by the viewport's key light, low on one side.
  const planet = new THREE.Mesh(
    new THREE.SphereGeometry(DOME_RADIUS * 0.06, 48, 32),
    atFar(new THREE.MeshStandardMaterial({ color: 0x6f8fb8, roughness: 0.85, emissive: 0x0a1020 })),
  );
  planet.position.set(DOME_RADIUS * 0.35, DOME_RADIUS * 0.05, -DOME_RADIUS * 0.3);
  behind(planet, 5);
  g.add(planet);
  return g;
}

/** The grid backdrop's colours: its ground, its cell lines and its section lines (the world view's: scene.js GRID_*). */
const GRID_COLOURS = { ground: 0x0d1116, cell: 0x2a3644, section: 0x3d5878 };
const srgb = (hex: number) => new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

/**
 * A floor ruled in cells (a tenth of the camera height) and sections (half of it), in units where the camera height
 * is 1 (as the panoramas). Lines stay about a pixel wide at any distance (screen-space derivatives); the floor fades
 * into the ground colour toward its rim, so it has no edge.
 */
function gridFloor(): THREE.Object3D {
  const radius = DOME_RADIUS * 0.6;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      // Display values, as the shader writes them straight out (no colour-space conversion in a raw ShaderMaterial).
      uGround: { value: srgb(GRID_COLOURS.ground) },
      uCell: { value: srgb(GRID_COLOURS.cell) },
      uSection: { value: srgb(GRID_COLOURS.section) },
      uRadius: { value: radius },
    },
    vertexShader: `varying vec2 vXY;void main(){vXY=position.xz;vec4 p=projectionMatrix*modelViewMatrix*vec4(position,1.);p.z=p.w;gl_Position=p;}`,
    fragmentShader: `uniform vec3 uGround;uniform vec3 uCell;uniform vec3 uSection;uniform float uRadius;varying vec2 vXY;
float line(vec2 p,float size,float px){vec2 g=abs(fract(p/size+.5)-.5)*size;vec2 w=fwidth(p)*px;vec2 l=1.-smoothstep(vec2(0.),w,g);return max(l.x,l.y);}
void main(){vec3 c=mix(uGround,uCell,line(vXY,.1,1.)*.9);c=mix(c,uSection,line(vXY,.5,1.4));
c=mix(c,uGround,smoothstep(uRadius*.08,uRadius*.45,length(vXY)));gl_FragColor=vec4(c,1.);}`,
    depthWrite: false,
    depthTest: false,
  });
  mat.toneMapped = false;
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 96), mat);
  mesh.rotation.x = -Math.PI / 2;
  behind(mesh, 0);
  return mesh;
}

function panoramaDome(texture: THREE.Texture): THREE.Object3D {
  const sky = new GroundedSkybox(texture, 1, DOME_RADIUS, 96);
  const mat = sky.material as THREE.MeshBasicMaterial;
  // The photograph is already display-referred: tone mapping it again would grey it.
  mat.toneMapped = false;
  atFar(mat);
  sky.position.y = 1;
  behind(sky, 0);
  return sky;
}

/** A soft dark blob on the floor under the model: it stands on the floor instead of floating over it. */
function contactShadow(): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.CircleGeometry(1, 48),
    new THREE.MeshBasicMaterial({
      map: contactBlobTexture(),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  m.renderOrder = -10;
  return m;
}

/**
 * The backdrop of one viewport: a group in its scene (Z up), placed under the model and sized to it.
 * `set` chooses the backdrop; `fit` follows the model; `follow` keeps the camera inside the box.
 */
export class BackdropScene {
  /** In the viewport's world: at the model's foot, scaled to the model. */
  readonly root = new THREE.Group();
  /** Y-up content (three's lathe and dome are built about Y). */
  private readonly box = new THREE.Group();
  private readonly shadow = contactShadow();
  private id: BgId | null = null;
  private custom: string | null = null;
  private generation = 0;
  private textures = new Map<string, THREE.Texture>();
  private unit = HEIGHT_PER_EXTENT * MIN_EXTENT;
  /** How far the camera may go from the box's middle, in units of `unit`, before the box grows. */
  private reach = DOME_RADIUS;
  /** The scene background this backdrop wants (a tint while loading, black in space, the custom image); null: none. */
  background: THREE.Texture | THREE.Color | null = null;

  constructor(private readonly onChange: () => void = () => {}) {
    this.box.rotation.x = Math.PI / 2;
    this.root.add(this.box);
    this.root.add(this.shadow);
    this.root.name = "backdrop";
  }

  get current(): BgId | null {
    return this.id;
  }

  /** Whether the chosen backdrop's scene is built (its panorama loaded). */
  ready = false;
  private _contactBlob = true;
  private shadowWanted = false;
  /** Whether to draw the procedural floor contact blob (false when StudioStage renders a real contact shadow map). */
  get contactBlob(): boolean {
    return this._contactBlob;
  }
  set contactBlob(on: boolean) {
    this._contactBlob = on;
    this.shadow.visible = on && this.shadowWanted;
  }

  set(id: BgId | null | undefined, customUrl?: string | null): void {
    const next = id ?? null;
    if (next === this.id && (next !== "custom" || customUrl === this.custom)) return;
    this.id = next;
    this.custom = customUrl ?? null;
    const gen = ++this.generation;
    this.clearBox();
    this.reach = DOME_RADIUS;
    this.ready = false;
    this.shadowWanted = false;
    this.shadow.visible = false;
    const tint = BG_PRESETS.find((p) => p.id === next);
    this.background = tint ? new THREE.Color(tint.bottom).lerp(new THREE.Color(tint.top), 0.5) : null;
    if (!next || next === "none") {
      this.ready = true;
    } else if (next === "custom") {
      this.background = null;
      if (customUrl) {
        const tex = new THREE.TextureLoader().load(customUrl, () => this.onChange());
        tex.colorSpace = THREE.SRGBColorSpace;
        this.background = tex;
      }
      this.ready = true;
    } else if (next === "studio") {
      this.box.add(cyclorama());
      this.reach = CYC_REACH;
      this.background = new THREE.Color(0xe4e6ea);
      this.shadowWanted = true;
      this.shadow.visible = this._contactBlob;
      this.ready = true;
    } else if (next === "space") {
      this.box.add(starfield());
      this.background = new THREE.Color(0x020308);
      this.ready = true;
    } else if (next === "grid") {
      this.box.add(gridFloor());
      this.background = new THREE.Color(GRID_COLOURS.ground);
      this.shadowWanted = true;
      this.shadow.visible = this._contactBlob;
      this.ready = true;
    } else {
      const url = panoramaUrl(next);
      if (url) {
        void this.texture(url).then(
          (tex) => {
            if (gen !== this.generation) return;
            this.box.add(panoramaDome(tex));
            this.shadowWanted = true;
            this.shadow.visible = this._contactBlob;
            this.ready = true;
            this.onChange();
          },
          () => {
            // The file did not come: the tint stays, and says nothing it is not.
            if (gen === this.generation) this.ready = true;
          },
        );
      } else this.ready = true;
    }
    this.onChange();
  }

  private async texture(url: string): Promise<THREE.Texture> {
    const hit = this.textures.get(url);
    if (hit) return hit;
    const img = await loadImage(url);
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.textures.set(url, tex);
    return tex;
  }

  /** Stand the box on the bottom of `bounds` (world, Z up) and size it to them; null: an empty scene at the origin. */
  fit(bounds: THREE.Box3 | null): void {
    const size = bounds && !bounds.isEmpty() ? bounds.getSize(new THREE.Vector3()) : null;
    const extent = Math.max(MIN_EXTENT, size ? Math.max(size.x, size.y, size.z) : 0);
    const center = bounds && !bounds.isEmpty() ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    const floorZ = bounds && !bounds.isEmpty() ? Math.min(bounds.min.z, 0) : 0;
    this.unit = extent * HEIGHT_PER_EXTENT;
    this.root.position.set(center.x, center.y, floorZ);
    this.root.scale.setScalar(this.unit);
    // The shadow lies on the floor (a hair above it), as wide as the model's footprint.
    const foot = size ? Math.max(size.x, size.y) : extent * 0.5;
    this.shadow.position.set(0, 0, 0.002);
    this.shadow.scale.setScalar((foot * 0.75) / this.unit);
  }

  /** Grow the box when the camera would leave it (a far zoom-out); it never shrinks below the model's size. */
  follow(camera: THREE.Camera): void {
    if (!this.box.children.length) return;
    const d = camera.position.distanceTo(this.root.position);
    const inside = this.reach * this.root.scale.x * 0.7;
    const want = d > inside ? d / (this.reach * 0.7) : this.unit;
    if (Math.abs(want - this.root.scale.x) > 1e-6 * want) this.root.scale.setScalar(Math.max(want, this.unit));
  }

  private clearBox(): void {
    for (const child of [...this.box.children]) {
      this.box.remove(child);
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        // A panorama's texture is kept (this.textures): switching back is instant.
        for (const mat of mats) {
          const map = (mat as THREE.MeshBasicMaterial).map;
          if (map && !map.userData?.shared && ![...this.textures.values()].includes(map)) map.dispose();
          mat.dispose();
        }
      });
    }
  }

  dispose(): void {
    this.clearBox();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.shadow.geometry.dispose();
    const shadowMap = (this.shadow.material as THREE.MeshBasicMaterial).map;
    if (shadowMap && !shadowMap.userData?.shared) shadowMap.dispose();
    (this.shadow.material as THREE.Material).dispose();
  }
}

// ── thumbnails ────────────────────────────────────────────────────────────────────────────────────
// Each tile's picture is the backdrop itself, rendered once per page by the same code the viewport runs: a
// small grey sphere on the floor, seen from a three-quarter view. One offscreen renderer draws them in turn and
// is released when the queue is empty.

const THUMB_W = 192;
const THUMB_H = 120;
const thumbs = new Map<BackdropId, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
let pending = 0;
let thumbRenderer: THREE.WebGLRenderer | null = null;

/** The picture of backdrop `id` as a data URL, or null when it cannot be drawn here (no WebGL, no asset base). */
export function backdropThumbnail(id: BackdropId): Promise<string | null> {
  let hit = thumbs.get(id);
  if (!hit) {
    pending++;
    hit = queue.then(() => renderThumbnail(id)).catch(() => null).finally(() => {
      if (--pending === 0 && thumbRenderer) {
        thumbRenderer.dispose();
        thumbRenderer.forceContextLoss();
        thumbRenderer = null;
      }
    });
    queue = hit;
    thumbs.set(id, hit);
    // A failed picture is tried again on the next request.
    void hit.then((v) => {
      if (v === null) thumbs.delete(id);
    });
  }
  return hit;
}

async function renderThumbnail(id: BackdropId): Promise<string | null> {
  if (id === "none") return null;
  if (BACKDROP_PANORAMAS[id] && !panoramaUrl(id)) return null;
  if (!thumbRenderer) {
    const canvas = document.createElement("canvas");
    thumbRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    thumbRenderer.setPixelRatio(2);
    thumbRenderer.setSize(THUMB_W, THUMB_H, false);
    thumbRenderer.toneMapping = THREE.NeutralToneMapping;
    thumbRenderer.toneMappingExposure = STUDIO_RIG.exposure;
  }
  const renderer = thumbRenderer;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new StudioEnvironment();
  const envTarget = pmrem.fromScene(envScene, 0.01, 0.1, 100, { size: 256 });
  envScene.dispose();
  scene.environment = envTarget.texture;
  const hemi = new THREE.HemisphereLight(STUDIO_RIG.hemiSky, STUDIO_RIG.hemiGround, STUDIO_RIG.hemiIntensity);
  hemi.position.set(0, 0, 1);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(STUDIO_RIG.keyColor, STUDIO_RIG.keyIntensity);
  key.position.copy(KEY_LIGHT_DIR);
  scene.add(key);
  const fill = new THREE.DirectionalLight(STUDIO_RIG.fillColor, STUDIO_RIG.fillIntensity);
  fill.position.copy(STUDIO_RIG.fillDir);
  scene.add(fill);
  const r = 30;
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(r, 48, 32),
    new THREE.MeshStandardMaterial({ color: 0xb8bcc4, metalness: 0.2, roughness: 0.35 }),
  );
  ball.position.set(0, 0, r);
  scene.add(ball);
  let done!: () => void;
  const loaded = new Promise<void>((res) => (done = res));
  const backdrop = new BackdropScene(() => {
    if (backdrop.ready) done();
  });
  backdrop.set(id);
  if (backdrop.ready) done();
  await loaded;
  backdrop.fit(new THREE.Box3(new THREE.Vector3(-r, -r, 0), new THREE.Vector3(r, r, 2 * r)));
  scene.add(backdrop.root);
  scene.background = backdrop.background;
  const camera = new THREE.PerspectiveCamera(50, THUMB_W / THUMB_H, 0.1, 100000);
  camera.up.set(0, 0, 1);
  camera.position.set(r * 5.2, -r * 6.2, r * 2.6);
  camera.lookAt(0, 0, r * 1.4);
  backdrop.follow(camera);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/jpeg", 0.85);
  backdrop.dispose();
  ball.geometry.dispose();
  (ball.material as THREE.Material).dispose();
  envTarget.dispose();
  pmrem.dispose();
  return url;
}
