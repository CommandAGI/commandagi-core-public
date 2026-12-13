/**
 * THE 2D SKETCH VIEW'S LOGIC — framing, the screen ↔ sketch mapping, picking and the drawn scene.
 *
 * Kept out of `SketchView2D.tsx` so it can be tested without a DOM, and so the one question that matters
 * — "what did the user click?" — has a single answer shared with the 3D viewport: points and segments
 * are picked with graphics' `nearestPoint` / `nearestSegment`, the same functions the viewport's select
 * tool uses, and a constraint is picked by the label `sketchToScene2D` drew for it. The ids that come
 * back are the sketch's own entity ids, which is what `sketchSelection` holds in both views.
 *
 * The drawing is `sketchToScene2D`'s scene, unchanged, inside ONE group whose transform is the view
 * (pan + zoom). Stroke widths and label heights are given to the builder in SCREEN terms divided by the
 * zoom, so lines stay a pixel and a half and labels stay readable at any magnification. The only things
 * added on top are view affordances that an export must not carry: a handle at every point (so a point
 * can be clicked), and the selection.
 */
import {
  nearestPoint,
  nearestSegment,
  sketchToScene2D,
  SKETCH_SCENE_STYLE,
  type SketchSceneStyle,
} from "@commandagi/2d-core/sketch";
import type { Degradation } from "@commandagi/2d-core/2d/runtime";
import { pathFromEllipse, pathFromRoundRect, type Rect } from "@commandagi/2d-core/2d/geometry";
import { group, pathNode, solid, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import type { Rgba } from "@commandagi/2d-core/color";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import { pinnedPointIds } from "@commandagi/3d-core/sketch/pins";

/** The camera: `zoom` screen px per sketch unit, centred on sketch point (cx, cy) — sketch Y is UP. */
export interface SketchView {
  zoom: number;
  cx: number;
  cy: number;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 5000;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Screen (CSS px, Y down, origin top-left) → sketch coordinates. */
export function screenToSketch(
  view: SketchView,
  size: Size,
  sx: number,
  sy: number,
): { x: number; y: number } {
  return {
    x: view.cx + (sx - size.width / 2) / view.zoom,
    y: view.cy - (sy - size.height / 2) / view.zoom,
  };
}

/** Zoom by `factor` keeping the sketch point under screen (sx, sy) where it is. */
export function zoomAbout(
  view: SketchView,
  size: Size,
  factor: number,
  sx: number,
  sy: number,
): SketchView {
  const before = screenToSketch(view, size, sx, sy);
  const zoom = clampZoom(view.zoom * factor);
  return {
    zoom,
    cx: before.x - (sx - size.width / 2) / zoom,
    cy: before.y + (sy - size.height / 2) / zoom,
  };
}

/** Pan by a screen-space drag. */
export function panBy(view: SketchView, dx: number, dy: number): SketchView {
  return { ...view, cx: view.cx - dx / view.zoom, cy: view.cy + dy / view.zoom };
}

/**
 * The view that frames the whole sketch with `padding` screen px to spare. Its extent is the drawing's —
 * geometry, markers, glyphs and dimensions — measured at zoom 1 in the builder's own bounds. An empty
 * sketch frames the origin at 4 px/mm, so the first thing drawn is not microscopic.
 */
export function fitSketchView(sketch: Sketch, size: Size, padding = 32): SketchView {
  const { scene } = sketchToScene2D(sketch, { margin: 0, glyphs: false, dimensions: false });
  const b = scene.bounds;
  if (b.width <= 0 && b.height <= 0) return { zoom: 4, cx: 0, cy: 0 };
  const w = Math.max(1, size.width - 2 * padding);
  const h = Math.max(1, size.height - 2 * padding);
  const zoom = clampZoom(Math.min(w / Math.max(b.width, 1e-6), h / Math.max(b.height, 1e-6)));
  // Scene Y is DOWN (the builder emits (x, -y)), so the sketch-space centre is the negated scene centre.
  return { zoom, cx: b.x + b.width / 2, cy: -(b.y + b.height / 2) };
}

/** Screen-space sizes the builder is given, divided by the zoom. */
const STROKE_PX = 1.5;
const TEXT_PX = 12;
const HANDLE_PX = 3;
const HIT_PX = { mouse: 8, touch: 18 };

export interface SketchViewScene {
  scene: Scene2D;
  /** The builder's account of what it could not draw (entity ids in `nodeId`). */
  degradations: Degradation[];
  /** Label boxes in SKETCH coordinates, for picking a constraint by its glyph or dimension. */
  labels: { id: string; box: Rect }[];
}

export interface SketchViewStyle {
  sketch: SketchSceneStyle;
  selection: Rgba;
}

/** The editor's sketch colours (so a sketch reads as the same object in 2D and 3D), labels on `text`. */
export function sketchViewStyle(tokens: {
  text?: Rgba;
  muted?: Rgba;
  accent?: Rgba;
}): SketchViewStyle {
  return {
    sketch: {
      ...SKETCH_SCENE_STYLE,
      ...(tokens.muted ? { glyph: tokens.muted } : {}),
      ...(tokens.text ? { dimension: tokens.text } : {}),
    },
    selection: tokens.accent ?? [0.04, 0.04, 0.04, 1],
  };
}

/**
 * The scene the view draws for `sketch` under `view` in a viewport of `size`: the builder's scene inside
 * the view transform, point handles, and the selection (selected geometry re-stroked thicker in the
 * selection colour, selected points filled with it, selected constraints' labels backed with it).
 */
export function buildSketchViewScene(
  sketch: Sketch,
  view: SketchView,
  size: Size,
  selection: ReadonlySet<string>,
  style: SketchViewStyle,
): SketchViewScene {
  const px = 1 / view.zoom;
  const pinned = pinnedPointIds(sketch);
  const built = sketchToScene2D(sketch, {
    strokeWidth: STROKE_PX * px,
    textSize: TEXT_PX * px,
    margin: 0,
    markPoints: pinned,
    style: style.sketch,
  });

  const labels: SketchViewScene["labels"] = [];
  const backs: SceneNode[] = [];
  const restyle = (node: SceneNode): SceneNode => {
    if (node.kind === "group") return { ...node, children: node.children.map(restyle) };
    const entity = node.source?.node;
    if (node.kind === "text" && entity) {
      // Scene space is Y-down; the pick box is kept in sketch space (Y-up) so a click maps straight in.
      const box = {
        x: node.origin.x,
        y: -(node.origin.y + node.layout.height),
        width: node.layout.width,
        height: node.layout.height,
      };
      labels.push({ id: entity, box });
      if (selection.has(entity)) {
        const pad = 2 * px;
        backs.push(
          pathNode(
            `sel:${node.id}`,
            pathFromRoundRect(
              {
                x: node.origin.x - pad,
                y: node.origin.y - pad,
                width: node.layout.width + 2 * pad,
                height: node.layout.height + 2 * pad,
              },
              3 * px,
            ),
            { fill: solid([style.selection[0], style.selection[1], style.selection[2], 0.22]) },
          ),
        );
      }
      return node;
    }
    if (node.kind === "path" && entity && selection.has(entity)) {
      if (node.stroke)
        return {
          ...node,
          stroke: { ...node.stroke, paint: solid(style.selection), width: node.stroke.width * 2 },
        };
      if (node.fill) return { ...node, fill: solid(style.selection) };
    }
    return node;
  };
  const drawn = built.scene.nodes.map(restyle);

  const handles: SceneNode[] = [];
  for (const id of sketch.pointOrder) {
    const p = sketch.points[id];
    if (!p || pinned.has(id)) continue;
    const on = selection.has(id);
    const r = (on ? HANDLE_PX + 1.5 : HANDLE_PX) * px;
    handles.push(
      pathNode(`handle:${id}`, pathFromEllipse(p.x, -p.y, r, r), {
        fill: solid(
          on ? style.selection : p.construction ? style.sketch.construction : style.sketch.real,
        ),
        source: { domain: "sketch", node: id },
      }),
    );
  }
  // geometry · handles · the builder's markers · selection backs · glyphs · dimensions
  const [geometry, ...rest] = drawn;
  const nodes = [
    ...(geometry ? [geometry] : []),
    group("handles", handles),
    group("selection", backs),
    ...rest,
  ];

  return {
    scene: {
      bounds: { x: 0, y: 0, width: size.width, height: size.height },
      unit: "px",
      source: built.scene.source,
      nodes: [
        group("view", nodes, {
          transform: [
            view.zoom,
            0,
            0,
            view.zoom,
            size.width / 2 - view.cx * view.zoom,
            size.height / 2 + view.cy * view.zoom,
          ],
        }),
      ],
    },
    degradations: built.degradations,
    labels,
  };
}

export type SketchPick = { id: string; kind: "point" | "segment" | "constraint" } | null;

/**
 * What a click at screen (sx, sy) hits: a point first (they are smallest and sit on top of segments),
 * then a constraint's label, then a segment — with a pick radius in SCREEN px, wider for touch.
 */
export function pickSketchEntity(
  sketch: Sketch,
  built: Pick<SketchViewScene, "labels">,
  view: SketchView,
  size: Size,
  sx: number,
  sy: number,
  pointer: "mouse" | "touch" = "mouse",
): SketchPick {
  const at = screenToSketch(view, size, sx, sy);
  const tol = HIT_PX[pointer] / view.zoom;
  const point = nearestPoint(sketch, at.x, at.y, tol);
  if (point) return { id: point, kind: "point" };
  for (let i = built.labels.length - 1; i >= 0; i--) {
    const { id, box } = built.labels[i]!;
    if (
      at.x >= box.x - tol / 2 &&
      at.x <= box.x + box.width + tol / 2 &&
      at.y >= box.y - tol / 2 &&
      at.y <= box.y + box.height + tol / 2
    ) {
      return { id, kind: "constraint" };
    }
  }
  const seg = nearestSegment(sketch, at.x, at.y, tol * 1.5);
  return seg ? { id: seg, kind: "segment" } : null;
}
