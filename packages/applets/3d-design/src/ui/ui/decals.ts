/**
 * DECAL PROJECTION — the 3D half, and the one call that turns compiled content into a texture.
 *
 * The content compiler is `model/decal-scene.ts`, which knows nothing about three.js or a canvas. What
 * is left here is what is genuinely 3D: the oriented plane, the surface offset, the basis built from
 * the decal's normal and up vector, and the texture the backend rasterizes into.
 */

import * as THREE from "three";
import { rectOfSize, type Surface2D } from "@commandagi/2d-core/image";
import {
  renderSceneToCanvas,
  type Canvas2DContext,
  domImageSource,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { DRAFT_POLICY, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { Scene2D } from "@commandagi/2d-core/2d/scene";
import { resolveDrawRenderable } from "@commandagi/app-draw/renderable";
import { compileDecalScene, type DecalRenderOptions } from "@commandagi/3d-core/decal-scene";
import type { Decal } from "@commandagi/3d-core/materials";

/** The substrate's own DOM bridge. This was `drawable: () => null`, which does not mean "no images
 *  here" — it means an image node reports `asset-undrawable` and vanishes. */
const DOM_IMAGES = domImageSource();

export {
  compileDecalScene,
  decalExtent,
  type CompiledDecal,
  type DecalRenderOptions,
} from "@commandagi/3d-core/decal-scene";

// ── the texture ───────────────────────────────────────────────────────────────────────────────────

export interface DecalTexture {
  texture: THREE.Texture;
  /** Null only for an image decal, whose pixels three.js loads directly — nothing here rendered them. */
  report: RenderReport | null;
}

/** Rasterize a decal's content into a texture, through the shared Canvas2D backend. */
export function decalTexture(decal: Decal, options: DecalRenderOptions = {}): DecalTexture {
  if (decal.kind === "image" && decal.content) {
    const tex = new THREE.TextureLoader().load(decal.content);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { texture: tex, report: null };
  }

  const compiled = compileDecalScene(decal, options);
  const canvas = document.createElement("canvas");
  canvas.width = compiled.width;
  canvas.height = compiled.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("decal: this browser gave no 2D context to rasterize into");

  const { report } = renderSceneToCanvas(
    compiled.scene,
    {
      region: rectOfSize(compiled.width, compiled.height),
      scale: 1,
      target: {
        sampleFormat: "rgba8",
        colorSpace: "srgb",
        alphaMode: "straight",
        storage: "cpu",
        extent: { width: 0, height: 0 },
      },
      policy: DRAFT_POLICY,
    },
    {
      image: () => null,
      // A referenced drawing (`.draw.tsx`) resolves to the SOURCE's scene and is drawn inline. It is never
      // flattened into the decal: this runs on every render, so an edit to the artboard shows up.
      renderable: (ref): Scene2D | Surface2D | null =>
        options.loadDrawing ? resolveDrawRenderable(ref, options.loadDrawing) : null,
    },
    { ctx: ctx as unknown as Canvas2DContext, images: DOM_IMAGES },
  );
  report.degradations.push(...compiled.degradations);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { texture: tex, report };
}

// ── the projector ─────────────────────────────────────────────────────────────────────────────────
// THE 3D HALF. The oriented plane, the surface offset and the UV↔world basis are geometry, and they
// stay in 3D — the shared substrate decides what a decal LOOKS like, never where it sits on a body.

export interface DecalMesh {
  mesh: THREE.Mesh;
  report: RenderReport | null;
}

/** Build the oriented, surface-offset plane mesh for a decal (its `userData.decalId` is set). */
export function buildDecalMesh(decal: Decal, options: DecalRenderOptions = {}): DecalMesh {
  const { texture, report } = decalTexture(decal, options);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(decal.size[0], decal.size[1]),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: decal.opacity ?? 1,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      side: THREE.DoubleSide,
    }),
  );
  const n = new THREE.Vector3(...decal.normal).normalize();
  const up = new THREE.Vector3(...decal.up).normalize();
  const x = new THREE.Vector3().crossVectors(up, n).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  plane.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, n));
  if (decal.rotation) plane.rotateZ(decal.rotation);
  plane.position
    .set(decal.position[0], decal.position[1], decal.position[2])
    .addScaledVector(n, 0.15);
  plane.userData.decalId = decal.id;
  return { mesh: plane, report };
}

export function disposeDecalMesh(o: THREE.Mesh): void {
  const mat = o.material as THREE.Material & { map?: THREE.Texture | null };
  mat.map?.dispose?.();
  mat.dispose?.();
  o.geometry?.dispose?.();
}
