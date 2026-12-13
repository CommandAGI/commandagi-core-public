/**
 * THE MATRIX'S TREES, DRAWN (docs/worlds-and-runs.md § the Matrix's trees): each tree is its model's picture from the
 * direction it is seen (./treeModels: an octahedral impostor of a photo-scanned tree), on one quad an instance, lit
 * each frame by the scene's own sun and sky. One instanced mesh a model a tile.
 *
 *   - The quad is built in the vertex stage, in the model's unit form, on the picture plane of the direction to the eye
 *     (or of the light, in the sun's shadow pass: the shadow is the tree's own outline from the sun). The instance's
 *     matrix then gives it the tree's crown radius, height and turn.
 *   - The four pictures round that direction are blended, so the tree turns smoothly as the eye moves.
 *   - The colour is the model's base colour; its leaves (not its bark) take the instance's colour as a factor: the
 *     orthophoto's crown colour against the model's own leaf colour (./treeModels `leafTint`).
 *   - The light: the scene's sun on the baked normal, the sun through the leaves from behind (`BACKLIGHT`), and the
 *     sky's light times the share of the sky the point sees (baked). The sun's shadow map is read once a tree, at
 *     its top moved a crown radius toward the sun: a tree in a hill's or a tower's shadow is in shade, and its own
 *     quad never shades it. The crown's own shade is the baked sky share.
 */
import * as THREE from "three";
import { IMPOSTOR_GLSL, UNIT_CENTRE_Z, UNIT_RADIUS, type TreeManifest, type TreeModel } from "./treeModels";

/** Coverage under this is not drawn (the pictures' coverage is anti-aliased: a half-covered pixel is the outline). */
const CUTOFF = 0.42;
/** The share of the sun's light a leaf passes to its far side (a thin leaf's transmittance, about a third; synthetic). */
const BACKLIGHT = 0.3;
/** The sun's light kept where a point sees none of the sky: deep in the crown the sun still finds gaps (synthetic). */
const SUN_IN_CROWN = 0.3;

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : String(n));

const VERTEX_PARS = (frames: number) => `
uniform vec3 treeSunDir;
varying vec2 vTreeUv;
varying vec2 vTreeFrame;
varying vec2 vTreeBlend;
varying vec3 vTreeB0;
varying vec3 vTreeB1;
varying vec3 vTreeB2;
${IMPOSTOR_GLSL}
const float TREE_FRAMES = ${f(frames)};
`;
/** Replaces `begin_vertex`: the quad on the picture plane of the view, and which pictures it shows. */
const VERTEX_BEGIN = `
vec3 transformed;
mat4 treeM = modelMatrix * instanceMatrix;
{
  vec3 treeCentre = (treeM * vec4(0.0, 0.0, ${f(UNIT_CENTRE_Z)}, 1.0)).xyz;
  #ifdef TREE_FROM_LIGHT
  // The sun's shadow pass: three sets a depth material neither the camera's place nor its kind, and the sun's is level rays.
  vec3 treeToEye = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  #else
  vec3 treeToEye = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : cameraPosition - treeCentre;
  #endif
  vec3 treeDir = normalize(inverse(mat3(treeM)) * treeToEye);
  treeDir.z = max(treeDir.z, 0.02);
  treeDir = normalize(treeDir);
  vec3 treeRight, treeUp;
  treeBasis(treeDir, treeRight, treeUp);
  transformed = vec3(0.0, 0.0, ${f(UNIT_CENTRE_Z)}) + (treeRight * position.x + treeUp * position.y) * ${f(UNIT_RADIUS)};
  vec2 treeGrid = treeHemiOct(treeDir) * (TREE_FRAMES - 1.0);
  vTreeFrame = min(floor(treeGrid), TREE_FRAMES - 2.0);
  vTreeBlend = treeGrid - vTreeFrame;
  vTreeUv = position.xy * 0.5 + 0.5;
}`;
/** After the normals' chunk: the model's axes in the camera's frame (the instance turns about z; its scale is not a normal's). */
const VERTEX_NORMALS = `
{
  vec2 treeTurn = normalize(instanceMatrix[0].xy);
  mat3 treeAxes = mat3(viewMatrix) * mat3(modelMatrix);
  vTreeB0 = treeAxes * vec3(treeTurn.x, treeTurn.y, 0.0);
  vTreeB1 = treeAxes * vec3(-treeTurn.y, treeTurn.x, 0.0);
  vTreeB2 = treeAxes * vec3(0.0, 0.0, 1.0);
}`;
/** Round `shadowmap_vertex`: the shadow map is read at the tree's top, a crown radius toward the sun, for the whole tree. */
const VERTEX_SHADOW = (chunk: string) => `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
vec4 treeDrawnAt = worldPosition;
worldPosition = vec4((treeM * vec4(0.0, 0.0, 1.0, 1.0)).xyz + treeSunDir * length(treeM[0].xyz), 1.0);
#endif
${chunk}
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
worldPosition = treeDrawnAt;
#endif`;

const FRAGMENT_PARS = (frames: number) => `
uniform sampler2D treeAlbedo;
uniform sampler2D treeNormal;
uniform sampler2D treeAux;
varying vec2 vTreeUv;
varying vec2 vTreeFrame;
varying vec2 vTreeBlend;
varying vec3 vTreeB0;
varying vec3 vTreeB1;
varying vec3 vTreeB2;
const float TREE_FRAMES = ${f(frames)};
float treeSky = 1.0;
float treeLeaf = 1.0;
`;
/** The four pictures round the view, blended: `treeMix(sampler)` and the frames' weights. */
const FRAGMENT_BLEND = `
vec2 treeQuad = clamp(vTreeUv, 0.002, 0.998);
vec2 treeAt = (vTreeFrame + treeQuad) / TREE_FRAMES;
vec2 treeStep = vec2(1.0 / TREE_FRAMES, 0.0);
vec4 treeW = vec4((1.0 - vTreeBlend.x) * (1.0 - vTreeBlend.y), vTreeBlend.x * (1.0 - vTreeBlend.y), (1.0 - vTreeBlend.x) * vTreeBlend.y, vTreeBlend.x * vTreeBlend.y);
#define treeMix(map) (texture2D(map, treeAt) * treeW.x + texture2D(map, treeAt + treeStep.xy) * treeW.y + texture2D(map, treeAt + treeStep.yx) * treeW.z + texture2D(map, treeAt + treeStep.xx) * treeW.w)
vec3 treeAuxAt = treeMix(treeAux).rgb;
if (treeAuxAt.r < ${f(CUTOFF)}) discard;`;
/** Replaces `map_fragment`: the base colour, the leaves tinted by the instance's colour. */
const FRAGMENT_MAP = `
${FRAGMENT_BLEND}
{
  float treeCover = max(treeAuxAt.r, 1e-3);
  treeSky = clamp(treeAuxAt.g / treeCover, 0.0, 1.0);
  treeLeaf = clamp(treeAuxAt.b / treeCover, 0.0, 1.0);
  vec3 treeBase = treeMix(treeAlbedo).rgb / treeCover;
  #ifdef USE_COLOR
  treeBase *= mix(vec3(1.0), vColor.rgb, treeLeaf);
  #endif
  diffuseColor.rgb = treeBase;
}`;
/** Replaces `normal_fragment_maps`: the baked normal, in the camera's frame. */
const FRAGMENT_NORMAL = `
{
  vec3 treeN = treeMix(treeNormal).rgb * 2.0 - 1.0;
  normal = normalize(vTreeB0 * treeN.x + vTreeB1 * treeN.y + vTreeB2 * treeN.z + vec3(0.0, 0.0, 1e-4));
  #if NUM_DIR_LIGHTS > 0
  // A leaf turned from the sun passes a share of its light: the normal is tipped so the lights' loop, with its
  // shadow, gives that share (bark, which passes none, gets none).
  float treeToSun = dot(normal, directionalLights[0].direction);
  if (treeToSun < 0.0) normal -= (1.0 + ${f(BACKLIGHT)} * treeLeaf) * treeToSun * directionalLights[0].direction;
  #endif
}`;
/** After the lights: the crown's own shade on the sun and on the sky. */
const FRAGMENT_LIGHT = `
{
  reflectedLight.directDiffuse *= mix(${f(SUN_IN_CROWN)}, 1.0, treeSky);
  reflectedLight.directSpecular *= treeSky;
  reflectedLight.indirectDiffuse *= treeSky;
  reflectedLight.indirectSpecular *= treeSky;
}`;

function replaceOnce(source: string, find: string, put: string): string {
  if (!source.includes(find)) throw new Error(`treeImpostors: three's shader has no ${find}`);
  return source.replace(find, put);
}

type Maps = { treeAlbedo: { value: THREE.Texture }; treeNormal: { value: THREE.Texture }; treeAux: { value: THREE.Texture } };

/** A model's lit material: a standard material whose vertex is the view's quad and whose surface is the model's pictures. */
export function impostorMaterial(model: Pick<TreeModel, "frames">, maps: Maps, sun: { value: THREE.Vector3 }): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0, side: THREE.DoubleSide });
  m.customProgramCacheKey = () => `tree-impostor|${model.frames}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, maps, { treeSunDir: sun });
    let v = replaceOnce(shader.vertexShader, "#include <common>", `#include <common>\n${VERTEX_PARS(model.frames)}`);
    v = replaceOnce(v, "#include <begin_vertex>", VERTEX_BEGIN);
    v = replaceOnce(v, "#include <normal_vertex>", `#include <normal_vertex>\n${VERTEX_NORMALS}`);
    v = replaceOnce(v, "#include <shadowmap_vertex>", VERTEX_SHADOW("#include <shadowmap_vertex>"));
    shader.vertexShader = v;
    let fr = replaceOnce(shader.fragmentShader, "#include <common>", `#include <common>\n${FRAGMENT_PARS(model.frames)}`);
    fr = replaceOnce(fr, "#include <map_fragment>", FRAGMENT_MAP);
    fr = replaceOnce(fr, "#include <color_fragment>", "");
    fr = replaceOnce(fr, "#include <normal_fragment_maps>", FRAGMENT_NORMAL);
    fr = replaceOnce(fr, "#include <lights_fragment_end>", `#include <lights_fragment_end>\n${FRAGMENT_LIGHT}`);
    shader.fragmentShader = fr;
  };
  return m;
}

/** The same quad in a shadow pass: the tree's outline from the light. */
export function impostorDepthMaterial(model: Pick<TreeModel, "frames">, maps: Maps): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  m.customProgramCacheKey = () => `tree-impostor-depth|${model.frames}`;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { treeAux: maps.treeAux, treeSunDir: { value: new THREE.Vector3(0, 0, 1) } });
    let v = replaceOnce(shader.vertexShader, "#include <common>", `#define TREE_FROM_LIGHT\n#include <common>\n${VERTEX_PARS(model.frames)}`);
    v = replaceOnce(v, "#include <begin_vertex>", VERTEX_BEGIN);
    shader.vertexShader = v;
    const pars = `uniform sampler2D treeAux;\nvarying vec2 vTreeUv;\nvarying vec2 vTreeFrame;\nvarying vec2 vTreeBlend;\nconst float TREE_FRAMES = ${f(model.frames)};`;
    let fr = replaceOnce(shader.fragmentShader, "#include <common>", `#include <common>\n${pars}`);
    fr = replaceOnce(fr, "#include <map_fragment>", FRAGMENT_BLEND);
    shader.fragmentShader = fr;
  };
  return m;
}

/** The one quad every tree is an instance of: the picture plane's square, x and y in −1..1. */
export function impostorQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  // The quad is placed by the shader; three must not cull it by the square at the origin.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return g;
}

export type ReadGlobal = (path: string) => Promise<Uint8Array | null>;

type Held = { model: TreeModel; material: THREE.MeshStandardMaterial; depth: THREE.MeshDepthMaterial; textures: THREE.Texture[] };

/**
 * The models the page holds: the manifest and each model's three pictures, read once from what ships. `ready` settles
 * when they are held, or with the reason none could be (`problem`): a tree is then not drawn, and the layer says so.
 */
export class TreeImpostors {
  readonly quad = impostorQuad();
  /** The sun's direction in the world (toward the sun): set by the ground as the sun moves. */
  readonly sun = { value: new THREE.Vector3(0, 0, 1) };
  readonly ready: Promise<void>;
  problem: string | null = null;
  private held: Held[] = [];
  private disposed = false;

  /**
   * `scale` is the share of each picture's side held (./gpuBudget `treePictureScale`): a whole number of frames is kept
   * either way, since the frames tile the picture evenly.
   */
  constructor(read: ReadGlobal, manifestPath: string, private readonly anisotropy = 1, private readonly dress: (m: THREE.MeshStandardMaterial) => void = () => {}, private readonly scale = 1) {
    this.ready = this.load(read, manifestPath).catch((e: unknown) => {
      this.problem = e instanceof Error ? e.message : String(e);
    });
  }

  get models(): readonly TreeModel[] {
    return this.held.map((h) => h.model);
  }

  of(model: TreeModel): { material: THREE.MeshStandardMaterial; depth: THREE.MeshDepthMaterial } | null {
    return this.held.find((h) => h.model.id === model.id) ?? null;
  }

  private async load(read: ReadGlobal, manifestPath: string): Promise<void> {
    const bytes = await read(manifestPath);
    if (!bytes) throw new Error(`the tree models' manifest (${manifestPath}) did not read`);
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as TreeManifest;
    if (manifest.format !== "commandagi-matrix-trees" || !Array.isArray(manifest.models)) throw new Error(`${manifestPath} is not a tree manifest`);
    const folder = manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1);
    const picture = async (path: string, colour: boolean): Promise<THREE.Texture> => {
      const b = await read(folder + path);
      if (!b) throw new Error(`a tree picture (${folder}${path}) did not read`);
      const blob = new Blob([b as BlobPart]);
      const size = this.scale < 1 ? await createImageBitmap(blob) : null;
      const resize = size ? { resizeWidth: Math.max(1, Math.round(size.width * this.scale)), resizeHeight: Math.max(1, Math.round(size.height * this.scale)), resizeQuality: "high" as const } : {};
      size?.close();
      const bitmap = await createImageBitmap(blob, { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none", ...resize });
      const t = new THREE.Texture(bitmap);
      Object.assign(t, { flipY: false, colorSpace: colour ? THREE.SRGBColorSpace : THREE.NoColorSpace, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: Math.min(4, this.anisotropy) });
      t.needsUpdate = true;
      return t;
    };
    for (const model of manifest.models) {
      const [albedo, normal, aux] = await Promise.all([picture(model.albedo, true), picture(model.normal, false), picture(model.aux, false)]);
      if (this.disposed) {
        for (const t of [albedo, normal, aux]) t.dispose();
        return;
      }
      const maps: Maps = { treeAlbedo: { value: albedo }, treeNormal: { value: normal }, treeAux: { value: aux } };
      const material = impostorMaterial(model, maps, this.sun);
      this.dress(material);
      this.held.push({ model, material, depth: impostorDepthMaterial(model, maps), textures: [albedo, normal, aux] });
    }
    if (!this.held.length) throw new Error(`${manifestPath} lists no model`);
  }

  dispose(): void {
    this.disposed = true;
    for (const h of this.held) {
      h.material.dispose();
      h.depth.dispose();
      for (const t of h.textures) {
        (t.image as ImageBitmap | undefined)?.close?.();
        t.dispose();
      }
    }
    this.held = [];
    this.quad.dispose();
  }
}
