/**
 * THE DECAL CONTENT COMPILER — a decal's 2D half, as a `Scene2D`.
 *
 * A decal has two halves and only one of them is 2D. The PROJECTION — the oriented, surface-offset
 * plane, the normal, the in-plane up vector, the millimetre footprint, the UV↔world mapping — is 3D
 * and stays in `ui/ui/decals.ts` with three.js. The CONTENT — strokes, shapes, text, an image, or a
 * live drawing's artboard — is a 2D scene, and it used to be drawn by a private `drawOp` canvas walker
 * with its own line/rect/ellipse geometry and its own `ctx.fillText` layout. That walker is deleted.
 *
 * This file is DOM-free and three-free on purpose: the same compiler serves the browser viewport, a
 * headless thumbnail and an eval, and it can be tested without a canvas.
 *
 * Two things follow that the old walker could not do. Text on a decal now goes through the SAME
 * `layoutText()` as a title in Video and a reference designator in EDA, so a label measures the same
 * everywhere. And a decal can REFERENCE a drawing's artboard rather than copying it: `kind: "document"`
 * compiles to a `RenderableRef`, the artboard stays editable, and changing it invalidates the decal's
 * render through the source's digest — no flattening on insertion, ever.
 */

import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  type Path,
} from "@commandagi/2d-core/2d/geometry";
import {
  emptyScene,
  pathNode,
  renderableNode,
  solid,
  textNode,
  type Paint,
  type Scene2D,
  type SceneNode,
} from "@commandagi/2d-core/2d/scene";
import type { Degradation } from "@commandagi/2d-core/2d/runtime";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import type { OpGraph } from "@commandagi/document";
import type { Decal, VectorOp } from "./materials";

/** Resolves a referenced drawing (`.draw.tsx`) by locator into its op-graph, or `null` when unavailable. */
export type DrawingLoader = (locator: string) => OpGraph | null;

/** Texture width for a rasterized decal. Height follows the decal's own aspect, so nothing stretches. */
const DECAL_WIDTH = 1024;

const BLACK: Rgba = [0, 0, 0, 1];
const paintOf = (css: string): Paint => solid(parseCssColor(css) ?? BLACK);

export interface DecalRenderOptions {
  /** Metrics provider for text layout. Omit for the deterministic built-in (AFM) provider. */
  metrics?: FontMetricsProvider;
  /** How a referenced drawing (`.draw.tsx`) is loaded. Without it a document decal reports `renderable-unresolved`. */
  loadDrawing?: DrawingLoader;
}

export interface CompiledDecal {
  scene: Scene2D;
  degradations: Degradation[];
  /** Texture pixel size the scene is authored in. */
  width: number;
  height: number;
}

/** The decal's texture pixel size: `DECAL_WIDTH` across, its own aspect down. */
export function decalExtent(decal: Decal): { width: number; height: number } {
  return {
    width: DECAL_WIDTH,
    height: Math.max(
      64,
      Math.round(DECAL_WIDTH * (decal.size[1] / Math.max(1e-3, decal.size[0]))),
    ),
  };
}

/**
 * Compile a decal's 2D content to a `Scene2D`, in texture pixels.
 *
 * Vector ops are authored in NORMALIZED plane coordinates (0..1 across the decal's footprint) and
 * stroke widths in millimetres, so both are converted here — once, in the compiler, rather than in
 * every drawing call as the deleted walker did.
 */
export function compileDecalScene(decal: Decal, options: DecalRenderOptions = {}): CompiledDecal {
  const { width: W, height: H } = decalExtent(decal);
  const degradations: Degradation[] = [];
  const scene = emptyScene({ x: 0, y: 0, width: W, height: H });
  const pxPerMm = W / Math.max(1e-3, decal.size[0]);
  let seq = 0;
  const id = (p: string): string => `${p}-${seq++}`;

  switch (decal.kind) {
    case "document": {
      // A LIVE reference. The artboard is not copied into the decal and is not flattened here; the
      // backend resolves it at draw time and the source's digest is what invalidates this render.
      if (!decal.ref) {
        degradations.push({
          code: "renderable-missing-ref",
          detail: "a document decal carries no reference to resolve",
          severity: "dropped",
        });
        break;
      }
      scene.nodes.push(
        renderableNode(
          id("doc"),
          {
            locator: decal.ref.locator,
            digest: decal.ref.digest,
            fileKind: decal.ref.fileKind ?? "drawing",
            view: decal.ref.view,
            representation: "auto",
          },
          { x: 0, y: 0, width: W, height: H },
          { fit: "contain", source: { domain: "3d", node: decal.id } },
        ),
      );
      break;
    }

    case "vector": {
      for (const op of decal.ops ?? []) {
        const node = vectorOpNode(id("op"), op, W, H, pxPerMm, options, degradations);
        if (node) scene.nodes.push(node);
      }
      break;
    }

    case "text": {
      const color = decal.color ?? "#111418";
      const block: TextBlock = {
        runs: [
          {
            text: decal.content || "Text",
            style: {
              font: { family: "system-ui, sans-serif", weight: 700, style: "normal" },
              sizePx: Math.round(H * 0.5),
              lineHeight: 1.2,
              color: parseCssColor(color) ?? BLACK,
            },
          },
        ],
        align: "center",
        direction: "auto",
        width: W,
        height: H,
        verticalAlign: "middle",
        overflow: "visible",
      };
      const layout = layoutText(block, { provider: options.metrics });
      scene.nodes.push(
        textNode(id("text"), layout, { x: 0, y: 0 }, {
          fill: paintOf(color),
          label: decal.content,
          source: { domain: "3d", node: decal.id },
        }),
      );
      break;
    }

    case "image":
      // An image decal's pixels come from the URL through three.js's own loader — there is nothing 2D
      // to compile, and `decalTexture` short-circuits before reaching here.
      break;
  }

  return { scene, degradations, width: W, height: H };
}

function vectorOpNode(
  nodeId: string,
  op: VectorOp,
  W: number,
  H: number,
  pxPerMm: number,
  options: DecalRenderOptions,
  degradations: Degradation[],
): SceneNode | null {
  const X = (u: number): number => u * W;
  const Y = (v: number): number => v * H;
  const color = paintOf("color" in op ? op.color : "#000000");

  switch (op.kind) {
    case "image":
      // Image stickers are their own image-kind decals, not vector ops — as the deleted walker also
      // said, but silently. It is a declared gap now.
      degradations.push({
        code: "vector-image-op-unsupported",
        detail: "an `image` vector op is not drawn; an image sticker is its own image-kind decal",
        severity: "dropped",
        nodeId,
      });
      return null;

    case "stroke": {
      if (op.pts.length === 0) return null;
      const pts = op.pts.map(([u, v]) => ({ x: X(u), y: Y(v) }));
      // A single-point tap is a dot: the deleted walker nudged the second point by 0.1px to make the
      // round cap draw, and so does this.
      if (pts.length === 1) pts.push({ x: pts[0]!.x + 0.1, y: pts[0]!.y });
      return pathNode(nodeId, pathFromPolygon(pts, false), {
        stroke: { paint: color, width: strokeWidth(op.width, pxPerMm), cap: "round", join: "round" },
        erase: op.erase === true,
      });
    }

    case "line":
      return pathNode(
        nodeId,
        pathFromPolygon([{ x: X(op.from[0]), y: Y(op.from[1]) }, { x: X(op.to[0]), y: Y(op.to[1]) }], false),
        {
          stroke: { paint: color, width: strokeWidth(op.width, pxPerMm), cap: "round", join: "round" },
        },
      );

    case "rect": {
      const x = X(Math.min(op.from[0], op.to[0]));
      const y = Y(Math.min(op.from[1], op.to[1]));
      const path = pathFromRect({
        x,
        y,
        width: Math.abs(X(op.to[0]) - X(op.from[0])),
        height: Math.abs(Y(op.to[1]) - Y(op.from[1])),
      });
      return shapeNode(nodeId, path, op.fill === true, color, op.width, pxPerMm);
    }

    case "ellipse": {
      const path = pathFromEllipse(
        X((op.from[0] + op.to[0]) / 2),
        Y((op.from[1] + op.to[1]) / 2),
        Math.abs(X(op.to[0]) - X(op.from[0])) / 2,
        Math.abs(Y(op.to[1]) - Y(op.from[1])) / 2,
      );
      return shapeNode(nodeId, path, op.fill === true, color, op.width, pxPerMm);
    }

    case "text": {
      const block: TextBlock = {
        runs: [
          {
            text: op.text,
            style: {
              font: { family: "system-ui, sans-serif", weight: 700, style: "normal" },
              sizePx: Math.max(8, op.size * pxPerMm),
              lineHeight: 1.2,
              color: parseCssColor(op.color) ?? BLACK,
            },
          },
        ],
        align: "start",
        direction: "auto",
        verticalAlign: "top",
        overflow: "visible",
      };
      const layout = layoutText(block, { provider: options.metrics });
      return textNode(nodeId, layout, { x: X(op.at[0]), y: Y(op.at[1]) }, {
        fill: color,
        label: op.text,
      });
    }
  }
}

const strokeWidth = (widthMm: number, pxPerMm: number): number => Math.max(1, widthMm * pxPerMm);

function shapeNode(
  nodeId: string,
  path: Path,
  filled: boolean,
  color: Paint,
  widthMm: number,
  pxPerMm: number,
): SceneNode {
  return pathNode(nodeId, path, {
    fill: filled ? color : undefined,
    stroke: filled ? undefined : { paint: color, width: strokeWidth(widthMm, pxPerMm), join: "round" },
  });
}

