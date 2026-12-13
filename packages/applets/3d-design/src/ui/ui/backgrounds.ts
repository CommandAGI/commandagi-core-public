// Each backdrop's tint: a vertical gradient a flat view shows (the studio app's skybox), and what the 3D Design
// viewport shows while its scene box (./backdropScene.ts) loads or when it has no asset base to load from.
// "custom" wraps an image the person uploaded (stored on the Drive, see the view bar).

import * as THREE from "three";
import type { BackdropId } from "@commandagi/3d-core";
import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import { pathFromRect } from "@commandagi/2d-core/2d/geometry";
import { emptyScene, pathNode } from "@commandagi/2d-core/2d/scene";
import { rectOfSize } from "@commandagi/2d-core/image";
import { renderSceneToCanvas, type Canvas2DContext,
  domImageSource,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";

/** The substrate's own DOM bridge. This was `drawable: () => null`, which does not mean "no images
 *  here" — it means an image node reports `asset-undrawable` and vanishes. */
const DOM_IMAGES = domImageSource();

/** A backdrop the document can name, or an image the person uploaded (a view choice, never written to the file). */
export type BgId = BackdropId | "custom";

export interface BgPreset {
  id: Exclude<BgId, "custom" | "none">;
  label: string;
  /** Top → bottom vertical gradient (CSS hex). */
  top: string;
  bottom: string;
}

export const BG_PRESETS: BgPreset[] = [
  { id: "studio", label: "Studio", top: "#e9ebef", bottom: "#c6cad1" },
  { id: "natural", label: "Natural", top: "#a9d2ff", bottom: "#eef2e6" },
  { id: "home", label: "Home", top: "#efe7db", bottom: "#d6caba" },
  { id: "store", label: "Store", top: "#f5f5f7", bottom: "#e0e0e5" },
  { id: "warehouse", label: "Warehouse", top: "#9aa3ad", bottom: "#6d7681" },
  { id: "factory", label: "Factory", top: "#5b616a", bottom: "#383d44" },
  { id: "space", label: "Space", top: "#0b0d16", bottom: "#050609" },
  { id: "grid", label: "Grid", top: "#0d1116", bottom: "#0d1116" },
];

const cache = new Map<string, THREE.Texture>();

const GRADIENT_W = 4;
const GRADIENT_H = 256;
const BLACK: Rgba = [0, 0, 0, 1];

/**
 * A vertical gradient strip, described as a `Scene2D` and drawn by the shared Canvas2D backend.
 *
 * It was `ctx.createLinearGradient` + `fillRect` — a private drawing path for something the substrate
 * already models. A `linear` `Paint` with two stops says the same thing declaratively, which means the
 * SVG and reference backends can produce this strip too (a server-rendered thumbnail of a scene, say)
 * without anyone re-deciding what "top to bottom" means.
 */
function gradientTexture(top: string, bottom: string): THREE.Texture {
  const key = `${top}|${bottom}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = GRADIENT_W;
  c.height = GRADIENT_H;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("backgrounds: this browser gave no 2D context to paint a gradient into");

  const scene = emptyScene({ x: 0, y: 0, width: GRADIENT_W, height: GRADIENT_H });
  scene.nodes.push(
    pathNode("gradient", pathFromRect({ x: 0, y: 0, width: GRADIENT_W, height: GRADIENT_H }), {
      fill: {
        kind: "linear",
        from: { x: 0, y: 0 },
        to: { x: 0, y: GRADIENT_H },
        stops: [
          { offset: 0, color: parseCssColor(top) ?? BLACK },
          { offset: 1, color: parseCssColor(bottom) ?? BLACK },
        ],
      },
    }),
  );
  renderSceneToCanvas(
    scene,
    {
      region: rectOfSize(GRADIENT_W, GRADIENT_H),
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
    { image: () => null },
    { ctx: ctx as unknown as Canvas2DContext, images: DOM_IMAGES },
  );

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

/** Resolve a background id (+ optional custom image url) → a three.js scene.background value, or null to
 *  leave the canvas transparent (the CSS backdrop shows through). */
export function backgroundValue(
  id: BgId | undefined,
  customUrl?: string | null,
): THREE.Texture | THREE.Color | null {
  if (!id) return null;
  if (id === "custom") {
    if (!customUrl) return null;
    const hit = cache.get(customUrl);
    if (hit) return hit;
    const tex = new THREE.TextureLoader().load(customUrl, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.needsUpdate = true;
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    cache.set(customUrl, tex);
    return tex;
  }
  const preset = BG_PRESETS.find((p) => p.id === id);
  if (!preset) return null;
  return gradientTexture(preset.top, preset.bottom);
}
