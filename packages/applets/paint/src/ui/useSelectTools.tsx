"use client";

/**
 * A PAINTING'S SELECT, FILL, SHAPE, MOVE AND CROP TOOLS — Photoshop's Move (V), Marquee (M), Lasso (L), Magic Wand (W),
 * Crop (C), Gradient and Paint Bucket (G) and the shape tools (U), with Shift+key stepping through a group.
 *
 * The selection is this editor's session state: the marching ants show it, and the brush, the eraser, the smudge, the
 * bucket, the gradient, the move and a new adjustment or fill layer take it (each writes it on its own element as its
 * `selection`, `../select.ts`). Each gesture writes the code through `../edit.ts`: a bucket fill is a `<bucket>`, a
 * gradient a `<gradientFill>`, a drag of the Move tool a `<move>`, a shape a `<rect>` … layer, a crop the canvas size.
 *
 * The editor keeps its brush, eyedropper, hand and zoom; this hook owns the rest and gives the editor its rail
 * entries, commands, options bar, hints, the overlay over the canvas, and the pointer handlers of its tools.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Blend, Check, CircleDashed, Crop, Expand, Feather, Lasso, Minus, Move, PaintBucket, Pentagon, RotateCcw, Shrink, Square, SquareDashed, Circle, Wand, X } from "lucide-react";
import type { ToolMode } from "@commandagi/appkit-ui";
import { NumberField, OptionField, OptionsSeparator, type Hint, type StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import { ToolOptionsBar, useToolOptions, type Params } from "@commandagi/appkit-ui/operations";
import { PAINT_TOOLS, aspectRatio } from "../operations";
import type { OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { cloneSurface, compositeSurface, type Surface2D } from "@commandagi/2d-core/image";
import { layerCommon, patchLayer, stackLayers } from "../document";
import { renderDocument, resolveLayerSurface, type RasterStore } from "../plan";
import { addShapeLayer, chainNodes, cropPainting, eraseContent, freeTransform, gradientFill, moveContent, paintBucket } from "../edit";
import { renderMove, type GradientStop } from "../chain-ops";
import { modifySelection, selectionCoverage, selectionOutline, shiftSelection, selectsAnything, DEFAULT_TOLERANCE, type ModifySelection, type SelectOp, type Selection, type SelectionPart } from "../select";
import { boxOf, hitsShape, type ShapeKind, type ShapeParams } from "../shape";
import { PAINT_NODE } from "../types";
import { CropFrame, fitAspect } from "../studio/CropFrame";
import { TransformFrame, type TransformBox } from "../studio/TransformFrame";
import { useTranslations } from "../messages";
import { hexToRgb, rgbToHex, type Rgb } from "./color";

export const SELECT_TOOLS = ["move", "marquee", "ellipseMarquee", "lasso", "polygonLasso", "wand", "crop"] as const;
export const FILL_TOOLS = ["gradient", "bucket"] as const;
export const SHAPE_TOOLS = ["rect", "ellipse", "polygon", "line"] as const;
export type SelectTool = (typeof SELECT_TOOLS)[number] | (typeof FILL_TOOLS)[number] | (typeof SHAPE_TOOLS)[number];
const OWN = new Set<string>([...SELECT_TOOLS, ...FILL_TOOLS, ...SHAPE_TOOLS]);
const SELECTING = new Set<string>(["marquee", "ellipseMarquee", "lasso", "polygonLasso", "wand"]);

/** The Move tool's arrow keys, in Photoshop's order: 1 px each, 10 with Shift. */
const NUDGES = [
  { side: "Left", dx: -1, dy: 0 },
  { side: "Right", dx: 1, dy: 0 },
  { side: "Up", dx: 0, dy: -1 },
  { side: "Down", dx: 0, dy: 1 },
] as const;

type Mode = "new" | SelectOp;
type Pt = { x: number; y: number };
type Draft =
  | { kind: "box"; from: Pt; to: Pt; mode: Mode }
  | { kind: "lasso"; points: Pt[]; mode: Mode }
  | { kind: "polygon"; points: Pt[]; at: Pt; mode: Mode }
  | { kind: "gradient"; from: Pt; to: Pt }
  | { kind: "shape"; from: Pt; to: Pt; square: boolean }
  | { kind: "move"; from: Pt; to: Pt; slot: string };

/** The fewest pixels the ants are drawn at: the selection outline needs no more than the screen shows. */
const ANTS_MAX = 900;
const rgba = (c: Rgb, a = 1): [number, number, number, number] => [c[0], c[1], c[2], a];
const round = (p: Pt): Pt => ({ x: Math.round(p.x), y: Math.round(p.y) });

export interface SelectToolsHost {
  tool: string;
  setTool: (t: string) => void;
  graph: OpGraph;
  graphRef: { current: OpGraph };
  mutate: (fn: (g: OpGraph) => OpGraph) => void;
  rasters: RasterStore;
  size: { width: number; height: number };
  fg: Rgb;
  bg: Rgb;
  selected: string | null;
  setSelected: (id: string | null) => void;
  canEdit: boolean;
  zoom: number;
  previewScale: number;
  /** The pixel layer an operation goes on (the selected one, else a new one); null with a reason shown. */
  pixelLayer: () => string | null;
  /** A tool's name and key, from its declaration (studio/useDeclaredTools.ts). */
  railOf: (id: SelectTool) => { id: string; label: string; shortcut?: string };
  /** Draw a preview buffer on the canvas (at the preview scale). */
  draw: (s: Surface2D) => void;
  /** The canvas back to the committed picture. */
  redraw: () => void;
  toast: (message: string) => void;
}

export function useSelectTools(host: SelectToolsHost) {
  const t = useTranslations("editors.paint.selectTools");
  const { tool, size } = host;
  const [selection, setSelection] = useState<Selection | null>(null);
  // Each tool's options, from its declaration (operations.ts PAINT_TOOLS): settings.json keys paint.tools.<tool>.<option>.
  const toolOptions = useSelectToolOptions();
  const own = (id: SelectTool) => toolOptions[id][0];
  const current: Params = OWN.has(tool) ? own(tool as SelectTool) : {};
  const mode = (current.mode as Mode | undefined) ?? "new";
  const feather = Number(current.feather ?? 0);
  const tolerance = Number(current.tolerance ?? DEFAULT_TOLERANCE);
  const contiguous = current.contiguous !== false;
  const fillOpacity = Number(current.opacity ?? 1);
  const gradientShape = own("gradient").shape as "linear" | "radial";
  const [stops, setStops] = useState<GradientStop[] | null>(null);
  const shapeFill = String((tool === "line" ? current.color : current.fill) ?? "#000000");
  const shapeStroke = String(current.stroke ?? "#000000");
  const strokeWidth = Number(current.strokeWidth ?? 0);
  const noFill = current.fillStyle === "none";
  /** A stroke style's dash pattern, in pixels: on, off. Solid is no pattern at all. */
  const dashOf = (style: unknown): number[] | undefined => (style === "dashed" ? [10, 8] : style === "dotted" ? [2, 6] : undefined);
  const dash = dashOf(current.strokeStyle);
  const lineWeight = Number(own("line").weight);
  const sides = Number(own("polygon").sides);
  const autoSelect = own("move").autoSelect === true;
  /** How far Select › Modify moves a selection's edge, in pixels (the options bar's field). */
  const [modifyBy, setModifyBy] = useState(2);
  const cropAspect = aspectRatio(String(own("crop").aspect), size.width / size.height);
  const [crop, setCrop] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [transform, setTransform] = useState<(TransformBox & { slot: string }) | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  // Pointer events can outrun a render: the handlers read the draft from here, never from a stale closure.
  const draftRef = useRef<Draft | null>(null);
  const setDraft = (d: Draft | null | ((d: Draft | null) => Draft | null)) => {
    draftRef.current = typeof d === "function" ? d(draftRef.current) : d;
    setDraftState(draftRef.current);
  };
  const drag = useRef<{ below: Surface2D; own: Surface2D; blend: string; opacity: number } | null>(null);
  const frame = useRef(0);

  const owns = (id: string) => OWN.has(id);
  const fgStops = (): GradientStop[] => stops ?? [{ at: 0, color: rgba(host.fg) }, { at: 1, color: rgba(host.bg) }];

  // The Crop tool shows its frame over the whole canvas while it is the tool; another tool or Escape cancels it.
  useEffect(() => {
    if (tool === "crop") setCrop((c) => c ?? fitAspect({ x: 0, y: 0, width: size.width, height: size.height }, cropAspect));
    else setCrop(null);
    if (!(tool === "polygonLasso" && draft?.kind === "polygon")) setDraft((d) => (d?.kind === "polygon" ? null : d));
  }, [tool]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new aspect fits the frame to it, about its centre.
  useEffect(() => setCrop((c) => (c ? fitAspect(c, cropAspect) : c)), [cropAspect]);

  // ── The selection's coverage, for the ants (and for the brush's live preview) ─────────────────────────────────
  const slotPixels = (scale: number): Surface2D | undefined => {
    const g = host.graphRef.current;
    const slot = host.selected && stackLayers(g).includes(host.selected) ? host.selected : stackLayers(g).at(-1);
    if (!slot) return undefined;
    try {
      return resolveLayerSurface(g, host.rasters, slot, { scale });
    } catch {
      return undefined;
    }
  };
  const antsScale = Math.min(1, ANTS_MAX / Math.max(1, size.width, size.height));
  const ants = useMemo(() => {
    if (!selection) return null;
    const w = Math.max(1, Math.round(size.width * antsScale)), h = Math.max(1, Math.round(size.height * antsScale));
    const wand = selection.some((p) => "wand" in p);
    const cov = selectionCoverage(selection, { width: w, height: h, scale: antsScale }, wand ? slotPixels(antsScale) : undefined);
    return { path: selectionOutline(cov, w, h), w, h, empty: !selectsAnything(cov) };
  }, [selection, size.width, size.height, antsScale, wand(selection) ? host.graph : null, wand(selection) ? host.selected : null]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The selection's coverage over a buffer of the document at `scale` (the brush's live preview bounds itself). */
  const coverageAt = (scale: number, pixels: Surface2D): Float32Array | null =>
    selection ? selectionCoverage(selection, { width: pixels.descriptor.extent.width, height: pixels.descriptor.extent.height, scale }, pixels) : null;

  // ── Making a selection ─────────────────────────────────────────────────────────────────────────────────────────
  const modeOf = (e: { shiftKey: boolean; altKey: boolean }): Mode => (e.shiftKey && e.altKey ? "intersect" : e.shiftKey ? "add" : e.altKey ? "subtract" : mode);
  const combine = (part: SelectionPart, m: Mode) => {
    const f = feather > 0 && ("rect" in part || "ellipse" in part || "polygon" in part) ? { feather } : {};
    const own = { ...part, ...f } as SelectionPart;
    if (m === "new" || !selection) {
      // Subtracting from or intersecting with nothing selects nothing (as in Photoshop).
      if (m === "subtract" || m === "intersect") return setSelection(null);
      return setSelection([own]);
    }
    setSelection([...selection, (m === "add" ? own : { op: m, ...own }) as SelectionPart]);
  };

  // ── Pointer ────────────────────────────────────────────────────────────────────────────────────────────────────
  const slotUnder = (p: Pt): string | null => {
    const g = host.graphRef.current;
    const slots = stackLayers(g).slice().reverse();
    const scale = Math.min(1, 400 / Math.max(size.width, size.height));
    for (const slot of slots) {
      const base = chainNodes(g, slot)[0];
      if (!base || !layerCommon(g.nodes[slot]).visible) continue;
      if (base.type === PAINT_NODE.shape) {
        if (hitsShape(literals(base) as unknown as ShapeParams, p.x, p.y)) return slot;
        continue;
      }
      if (base.type !== PAINT_NODE.layer) continue;
      const s = resolveLayerSurface(g, host.rasters, slot, { scale });
      const { width, height } = s.descriptor.extent;
      const x = Math.min(width - 1, Math.floor(p.x * scale)), y = Math.min(height - 1, Math.floor(p.y * scale));
      if ((s.data as Float32Array)[(y * width + x) * 4 + 3]! > 0.05) return slot;
    }
    return null;
  };

  const startMove = (p: Pt, e: { altKey: boolean }) => {
    const g = host.graphRef.current;
    let slot = host.selected && stackLayers(g).includes(host.selected) ? host.selected : null;
    if (autoSelect || !slot) {
      const hit = slotUnder(p);
      if (hit) {
        slot = hit;
        host.setSelected(hit);
      }
    }
    if (!slot) return host.toast(t("nothingToMove"));
    if (layerCommon(g.nodes[slot]).locked) return host.toast(t("locked"));
    void e;
    const base = chainNodes(g, slot)[0];
    // A pixel layer moves on the canvas as two buffers: everything but it, and it, moved per pointer sample.
    if (base?.type === PAINT_NODE.layer) {
      const s = host.previewScale;
      const common = layerCommon(g.nodes[slot]);
      drag.current = {
        below: renderDocument(patchLayer(g, slot, { visible: false }), host.rasters, { scale: s }),
        own: resolveLayerSurface(g, host.rasters, slot, { scale: s }),
        blend: common.blend,
        opacity: common.opacity,
      };
    } else drag.current = null;
    setDraft({ kind: "move", from: p, to: p, slot });
  };

  const previewMove = (d: Extract<Draft, { kind: "move" }>) => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const dx = Math.round(d.to.x - d.from.x), dy = Math.round(d.to.y - d.from.y);
      const s = host.previewScale;
      if (drag.current) {
        const moved = renderMove(drag.current.own, { dx, dy, ...(selection ? { selection } : {}) }, { origin: { x: 0, y: 0 }, scale: s });
        const out = cloneSurface(drag.current.below);
        compositeSurface(out, moved, { mode: drag.current.blend as never, opacity: drag.current.opacity });
        host.draw(out);
      } else {
        host.draw(renderDocument(moveContent(host.graphRef.current, d.slot, dx, dy, selection).graph, host.rasters, { scale: s }));
      }
    });
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>, p: Pt) => {
    if (!host.canEdit || e.button !== 0 || transform) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const m = modeOf(e);
    switch (tool) {
      case "marquee":
      case "ellipseMarquee":
        return setDraft({ kind: "box", from: p, to: p, mode: m });
      case "lasso":
        return setDraft({ kind: "lasso", points: [p], mode: m });
      case "polygonLasso": {
        const draft = draftRef.current;
        if (draft?.kind === "polygon") {
          const first = draft.points[0]!;
          // A click on the first point closes the shape.
          if (draft.points.length > 2 && Math.hypot(p.x - first.x, p.y - first.y) * host.zoom < 8) return closePolygon();
          const last = draft.points.at(-1)!;
          if (Math.hypot(p.x - last.x, p.y - last.y) * host.zoom < 2) return;
          return setDraft({ ...draft, points: [...draft.points, p], at: p });
        }
        return setDraft({ kind: "polygon", points: [p], at: p, mode: m });
      }
      case "wand":
        return combine({ wand: [Math.round(p.x), Math.round(p.y)], ...(tolerance !== DEFAULT_TOLERANCE ? { tolerance } : {}), ...(contiguous ? {} : { contiguous: false }) }, m);
      case "bucket": {
        const slot = host.pixelLayer();
        if (!slot) return;
        const a = fillOpacity;
        const q = round(p);
        host.mutate((g) => paintBucket(g, slot, { x: q.x, y: q.y, tolerance, contiguous, color: rgba(host.fg, a), ...(selection ? { selection } : {}) }).graph);
        return;
      }
      case "gradient":
        return setDraft({ kind: "gradient", from: p, to: p });
      case "rect":
      case "ellipse":
      case "polygon":
      case "line":
        return setDraft({ kind: "shape", from: p, to: p, square: e.shiftKey });
      case "move":
        return startMove(p, e);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>, p: Pt) => {
    const draft = draftRef.current;
    if (!draft) return;
    switch (draft.kind) {
      case "box":
      case "gradient":
        return setDraft({ ...draft, to: p });
      case "shape":
        return setDraft({ ...draft, to: p, square: e.shiftKey });
      case "lasso": {
        const last = draft.points.at(-1)!;
        if (Math.hypot(p.x - last.x, p.y - last.y) * host.zoom >= 2) setDraft({ ...draft, points: [...draft.points, p] });
        return;
      }
      case "polygon":
        return setDraft({ ...draft, at: p });
      case "move": {
        const next = { ...draft, to: p };
        setDraft(next);
        previewMove(next);
        return;
      }
    }
  };

  const onPointerUp = () => {
    const d = draftRef.current;
    if (!d) return;
    switch (d.kind) {
      case "box": {
        setDraft(null);
        const b = boxOf(d.from, d.to);
        // A click without a drag deselects, as in Photoshop.
        if (b.w * host.zoom < 2 || b.h * host.zoom < 2) return d.mode === "new" ? setSelection(null) : undefined;
        const r: [number, number, number, number] = [Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)];
        return combine(tool === "ellipseMarquee" ? { ellipse: r } : { rect: r }, d.mode);
      }
      case "lasso": {
        setDraft(null);
        if (d.points.length < 3) return d.mode === "new" ? setSelection(null) : undefined;
        return combine({ polygon: d.points.map((q) => [Math.round(q.x), Math.round(q.y)] as [number, number]) }, d.mode);
      }
      case "gradient": {
        setDraft(null);
        if (Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y) * host.zoom < 3) return;
        const slot = host.pixelLayer();
        if (!slot) return;
        const a = fillOpacity;
        const from = round(d.from), to = round(d.to);
        host.mutate((g) =>
          gradientFill(g, slot, {
            shape: gradientShape,
            from: [from.x, from.y],
            to: [to.x, to.y],
            stops: fgStops().map((s) => ({ at: s.at, color: [s.color[0], s.color[1], s.color[2], s.color[3] * a] })),
            ...(selection ? { selection } : {}),
          }).graph,
        );
        return;
      }
      case "shape": {
        setDraft(null);
        const params = shapeOf(d);
        if (!params) return;
        const g = host.graphRef.current;
        const kind = tool as ShapeKind;
        const n = Object.values(g.nodes).filter((x) => x.type === PAINT_NODE.shape && literals(x).shape === kind).length + 1;
        const slots = stackLayers(g);
        const at = host.selected ? slots.indexOf(host.selected) : -1;
        let made = "";
        host.mutate((g0) => {
          const r = addShapeLayer(g0, params, t("shapeName", { shape: t(`shapes.${kind}`), n }), undefined, at >= 0 ? at + 1 : undefined);
          made = r.id;
          return r.graph;
        });
        if (made) host.setSelected(made);
        return;
      }
      case "move": {
        setDraft(null);
        cancelAnimationFrame(frame.current);
        drag.current = null;
        const dx = Math.round(d.to.x - d.from.x), dy = Math.round(d.to.y - d.from.y);
        if (!dx && !dy) return host.redraw();
        let slot = d.slot;
        host.mutate((g) => {
          const r = moveContent(g, d.slot, dx, dy, selection);
          slot = r.id;
          return r.graph;
        });
        host.setSelected(slot);
        // The ants ride along with the pixels they lifted.
        if (selection) setSelection(shiftSelection(selection, dx, dy));
        return;
      }
    }
  };

  /** Select › Modify: the made selection feathered, expanded or contracted by the options bar's amount. */
  const applyModify = (how: ModifySelection) => {
    if (!selection) return host.toast(t("modifyNone"));
    const { selection: next, refused } = modifySelection(selection, how, size);
    if (refused) return host.toast(t("modifyInverted"));
    setSelection(next.length ? next : null);
  };

  /** The Move tool's arrow keys: the layer (or the selected pixels) by 1 px, or 10 with Shift. */
  const nudge = (dx: number, dy: number) => {
    const g = host.graphRef.current;
    if (!host.canEdit) return;
    const slot = host.selected && stackLayers(g).includes(host.selected) ? host.selected : null;
    if (!slot) return host.toast(t("nothingToMove"));
    if (layerCommon(g.nodes[slot]).locked) return host.toast(t("locked"));
    let made = slot;
    host.mutate((g0) => {
      const r = moveContent(g0, slot, dx, dy, selection);
      made = r.id;
      return r.graph;
    });
    host.setSelected(made);
    if (selection) setSelection(shiftSelection(selection, dx, dy));
  };

  /** Delete: the selected layer's pixels cleared, inside the selection when there is one (Photoshop's Delete). */
  const clearPixels = () => {
    const g = host.graphRef.current;
    const slot = host.selected && stackLayers(g).includes(host.selected) ? host.selected : null;
    if (!slot) return host.toast(t("nothingToMove"));
    if (layerCommon(g.nodes[slot]).locked) return host.toast(t("locked"));
    let made = slot, cleared = false;
    host.mutate((g0) => {
      const r = eraseContent(g0, slot, selection);
      made = r.id;
      cleared = r.cleared;
      return r.graph;
    });
    if (!cleared) return host.toast(t("clearNeedsPixels"));
    host.setSelected(made);
  };

  /** Free Transform (Ctrl+T): the selected pixel layer's box, with handles that scale, turn and move it. */
  const startTransform = () => {
    const g = host.graphRef.current;
    const slot = host.selected && stackLayers(g).includes(host.selected) ? host.selected : null;
    if (!slot) return host.toast(t("nothingToMove"));
    const base = chainNodes(g, slot)[0];
    if (!base || base.type !== PAINT_NODE.layer) return host.toast(t("transformNeedsPixels"));
    if (layerCommon(base).locked) return host.toast(t("locked"));
    const p = literals(base) as { x?: number; y?: number; width?: number; height?: number };
    setTransform({
      slot,
      x: Number(p.x ?? 0),
      y: Number(p.y ?? 0),
      width: Math.max(1, Number(p.width ?? size.width)),
      height: Math.max(1, Number(p.height ?? size.height)),
      dx: 0,
      dy: 0,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
    });
  };
  const transformParams = (b: TransformBox) => ({ cx: b.x + b.width / 2, cy: b.y + b.height / 2, dx: b.dx, dy: b.dy, scaleX: b.scaleX, scaleY: b.scaleY, angle: b.angle });
  /** Enter: the frame's numbers become one <freeTransform>; a frame nobody changed writes nothing. */
  const commitTransform = () => {
    const tr = transform;
    if (!tr) return;
    setTransform(null);
    host.redraw();
    if (!tr.dx && !tr.dy && tr.scaleX === 1 && tr.scaleY === 1 && !tr.angle) return;
    let made = tr.slot;
    host.mutate((g) => {
      const r = freeTransform(g, tr.slot, transformParams(tr));
      made = r.id;
      return r.graph;
    });
    host.setSelected(made);
  };
  const cancelTransform = () => {
    if (!transform) return;
    setTransform(null);
    host.redraw();
  };
  // The picture under the frame as it will be: the same transform node the commit writes, rendered on what is there now.
  useEffect(() => {
    if (!transform) return;
    host.draw(renderDocument(freeTransform(host.graphRef.current, transform.slot, transformParams(transform)).graph, host.rasters, { scale: host.previewScale }));
  }, [transform]); // eslint-disable-line react-hooks/exhaustive-deps

  const closePolygon = () => {
    const draft = draftRef.current;
    if (draft?.kind !== "polygon") return;
    setDraft(null);
    if (draft.points.length < 3) return;
    combine({ polygon: draft.points.map((q) => [Math.round(q.x), Math.round(q.y)] as [number, number]) }, draft.mode);
  };

  const shapeOf = (d: Extract<Draft, { kind: "shape" }>): ShapeParams | null => {
    const kind = tool as ShapeKind;
    const fill = hexToRgb(shapeFill) ?? host.fg;
    const stroke = hexToRgb(shapeStroke) ?? [0, 0, 0];
    if (kind === "line") {
      const from = round(d.from), to = round(d.to);
      if (Math.hypot(to.x - from.x, to.y - from.y) * host.zoom < 3) return null;
      return { shape: "line", from: [from.x, from.y], to: [to.x, to.y], stroke: rgba(fill ?? host.fg), strokeWidth: lineWeight, ...(dash ? { dash } : {}) };
    }
    let to = d.to;
    if (d.square) {
      const s = Math.max(Math.abs(d.to.x - d.from.x), Math.abs(d.to.y - d.from.y));
      to = { x: d.from.x + Math.sign(d.to.x - d.from.x || 1) * s, y: d.from.y + Math.sign(d.to.y - d.from.y || 1) * s };
    }
    const b = boxOf(round(d.from), round(to));
    if (b.w * host.zoom < 3 || b.h * host.zoom < 3) return null;
    return {
      shape: kind,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      ...(kind === "polygon" ? { sides } : {}),
      // No fill is no attribute: the shape is its outline, as `<rect … />` with only a stroke.
      ...(noFill ? {} : { fill: rgba(fill ?? host.fg) }),
      ...(strokeWidth > 0 ? { stroke: rgba(stroke), strokeWidth, ...(dash ? { dash } : {}) } : {}),
    };
  };

  const commitCrop = () => {
    if (!crop) return;
    const r = { x: Math.round(crop.x), y: Math.round(crop.y), width: Math.round(crop.width), height: Math.round(crop.height) };
    setCrop(null);
    host.setTool("move");
    if (r.x === 0 && r.y === 0 && r.width === size.width && r.height === size.height) return;
    host.mutate((g) => cropPainting(g, r));
    if (selection) setSelection(shiftSelection(selection, -r.x, -r.y));
  };
  const cancelCrop = () => {
    setCrop(null);
    host.setTool("move");
  };

  // ── Rail, commands ─────────────────────────────────────────────────────────────────────────────────────────────
  // A tool's name and key are its declaration's; a flyout is the tools of one key.
  const rail = (id: SelectTool, icon: ReactNode, section: string): ToolMode => ({ ...host.railOf(id), glyph: icon, section, hint: t(`hint.${id}`) });
  const selectRail: ToolMode[] = [
    rail("move", <Move size={16} />, "select"),
    { ...rail("marquee", <SquareDashed size={16} />, "select"), flyout: [rail("ellipseMarquee", <CircleDashed size={16} />, "select")] },
    { ...rail("lasso", <Lasso size={16} />, "select"), flyout: [rail("polygonLasso", <Pentagon size={16} />, "select")] },
    rail("wand", <Wand size={16} />, "select"),
    rail("crop", <Crop size={16} />, "select"),
  ];
  const fillRail: ToolMode = { ...rail("gradient", <Blend size={16} />, "draw"), flyout: [rail("bucket", <PaintBucket size={16} />, "draw")] };
  const shapeRail: ToolMode = {
    ...rail("rect", <Square size={16} />, "draw"),
    flyout: [rail("ellipse", <Circle size={16} />, "draw"), rail("polygon", <Pentagon size={16} />, "draw"), rail("line", <Minus size={16} />, "draw")],
  };

  const canNudge = tool === "move" && !!host.selected && host.canEdit;
  const nudges: StudioCommand[] = NUDGES.flatMap(({ side, dx, dy }) => [
    { id: `move.nudge-${side.toLowerCase()}`, label: t(`cmd.nudge${side}`), group: t("groups.select"), shortcut: `Arrow${side}`, palette: false, enabled: canNudge, run: () => nudge(dx, dy) },
    { id: `move.nudge-${side.toLowerCase()}-far`, label: t(`cmd.nudge${side}`), group: t("groups.select"), shortcut: `Shift+Arrow${side}`, palette: false, enabled: canNudge, run: () => nudge(dx * 10, dy * 10) },
  ]);
  const commands: StudioCommand[] = [
    { id: "select.all", label: t("cmd.all"), group: t("groups.select"), shortcut: "Mod+A", run: () => setSelection([{ all: true }]) },
    { id: "select.none", label: t("cmd.none"), group: t("groups.select"), shortcut: "Mod+D", enabled: !!selection, run: () => setSelection(null) },
    { id: "select.inverse", label: t("cmd.inverse"), group: t("groups.select"), shortcut: "Mod+Shift+I", enabled: !!selection, run: () => selection && setSelection([...selection, { invert: true }]) },
    { id: "select.feather", label: t("cmd.feather"), group: t("groups.modify"), enabled: !!selection && host.canEdit, run: () => applyModify({ feather: modifyBy }) },
    { id: "select.expand", label: t("cmd.expand"), group: t("groups.modify"), enabled: !!selection && host.canEdit, run: () => applyModify({ expand: modifyBy }) },
    { id: "select.contract", label: t("cmd.contract"), group: t("groups.modify"), enabled: !!selection && host.canEdit, run: () => applyModify({ contract: modifyBy }) },
    ...nudges,
    { id: "edit.free-transform", label: t("cmd.freeTransform"), group: t("groups.edit"), shortcut: "Mod+T", keywords: "scale rotate resize", enabled: host.canEdit && !!host.selected, run: startTransform },
    { id: "edit.transform-commit", label: t("cmd.transformCommit"), group: t("groups.edit"), shortcut: "Enter", palette: false, enabled: !!transform, run: commitTransform },
    { id: "edit.transform-cancel", label: t("cmd.transformCancel"), group: t("groups.edit"), shortcut: "Escape", palette: false, enabled: !!transform, run: cancelTransform },
    { id: "edit.clear", label: t("cmd.clear"), group: t("groups.edit"), shortcut: "Delete", keywords: "erase remove pixels", enabled: host.canEdit && !!host.selected, run: clearPixels },
    { id: "edit.clear-backspace", label: t("cmd.clear"), group: t("groups.edit"), shortcut: "Backspace", palette: false, enabled: host.canEdit && !!host.selected, run: clearPixels },
    { id: "crop.done", label: t("cropDone"), group: t("groups.select"), shortcut: "Enter", enabled: !!crop, palette: false, run: commitCrop },
    { id: "crop.cancel", label: t("cropCancel"), group: t("groups.select"), shortcut: "Escape", enabled: !!crop, palette: false, run: cancelCrop },
    { id: "lasso.close", label: t("closeLasso"), group: t("groups.select"), shortcut: "Enter", enabled: draft?.kind === "polygon", palette: false, run: closePolygon },
    { id: "lasso.cancel", label: t("cancel"), group: t("groups.select"), shortcut: "Escape", enabled: draft?.kind === "polygon", palette: false, run: () => setDraft(null) },
  ];

  // ── Options bar: the tool's declared options (ToolOptionsBar), then what belongs to this gesture alone ────────────
  // The gradient's stops are its colours now (the foreground to the background until edited); the crop's W and H are
  // the frame being drawn. Neither is an option the tool keeps.
  // The bar's acts are glyphs, their words in the name and the tooltip (docs/regions.md § toolbars are icons).
  const pill = "text-text-soft hover:bg-panel-3 grid h-6 w-6 place-items-center rounded-full";
  const [value, set] = OWN.has(tool) ? toolOptions[tool as SelectTool] : [{}, () => {}];
  const options: ReactNode | undefined = !owns(tool) ? undefined : (
    <ToolOptionsBar tool={PAINT_TOOLS[tool as SelectTool]} value={value} onChange={set} icons={MODE_ICONS}>
      {tool === "gradient" && (
        <>
          <OptionsSeparator />
          <GradientStops stops={fgStops()} onChange={setStops} label={t("options.gradient")} addLabel={t("options.addStop")} />
          {stops && (
            <button type="button" className={pill} aria-label={t("options.fgToBg")} title={t("options.fgToBg")} onClick={() => setStops(null)}>
              <RotateCcw size={13} />
            </button>
          )}
        </>
      )}
      {tool === "crop" && crop && (
        <>
          <OptionsSeparator />
          <OptionField label={t("options.width")}>
            <NumberField aria-label={t("options.width")} value={Math.round(crop.width)} min={1} max={100000} unit="px" onChange={(v) => setCrop((c) => (c ? { ...c, width: v } : c))} />
          </OptionField>
          <OptionField label={t("options.height")}>
            <NumberField aria-label={t("options.height")} value={Math.round(crop.height)} min={1} max={100000} unit="px" onChange={(v) => setCrop((c) => (c ? { ...c, height: v } : c))} />
          </OptionField>
          <OptionsSeparator />
          <button type="button" className={pill} aria-label={t("cropCancel")} title={`${t("cropCancel")} (Esc)`} onClick={cancelCrop}>
            <X size={13} />
          </button>
          <button type="button" className="bg-accent text-accent-ink grid h-6 w-6 place-items-center rounded-full" aria-label={t("cropDone")} title={`${t("cropDone")} (Enter)`} onClick={commitCrop}>
            <Check size={13} />
          </button>
        </>
      )}
      {SELECTING.has(tool) && selection && (
        <>
          <OptionsSeparator />
          <OptionField label={t("options.modify")}>
            <NumberField aria-label={t("options.modify")} value={modifyBy} min={1} max={250} unit="px" width={52} onChange={setModifyBy} />
          </OptionField>
          <button type="button" className={pill} aria-label={t("cmd.feather")} title={t("cmd.feather")} onClick={() => applyModify({ feather: modifyBy })}>
            <Feather size={13} />
          </button>
          <button type="button" className={pill} aria-label={t("cmd.expand")} title={t("cmd.expand")} onClick={() => applyModify({ expand: modifyBy })}>
            <Expand size={13} />
          </button>
          <button type="button" className={pill} aria-label={t("cmd.contract")} title={t("cmd.contract")} onClick={() => applyModify({ contract: modifyBy })}>
            <Shrink size={13} />
          </button>
        </>
      )}
    </ToolOptionsBar>
  );

  // ── Hints ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const k = (keys: string, text: string): Hint => ({ keys, text });
  const hints: Hint[] | undefined = transform
    ? [k(t("keys.drag"), t("hints.transform")), k(t("keys.enter"), t("cmd.transformCommit"))]
    : !owns(tool)
    ? undefined
    : SELECTING.has(tool)
      ? [
          k(tool === "wand" ? t("keys.click") : tool === "polygonLasso" ? t("keys.click") : t("keys.drag"), t(`hints.${tool}`)),
          k(t("keys.shift"), t("hints.add")),
          k(t("keys.alt"), t("hints.subtract")),
          ...(tool === "polygonLasso" ? [k(t("keys.doubleClick"), t("hints.close"))] : []),
        ]
      : tool === "move"
        ? [k(t("keys.drag"), selection ? t("hints.moveSelection") : t("hints.move")), k(t("keys.arrows"), t("hints.nudge"))]
        : tool === "crop"
          ? [k(t("keys.drag"), t("hints.crop")), k(t("keys.enter"), t("hints.cropDone"))]
          : tool === "bucket"
            ? [k(t("keys.click"), t("hints.bucket"))]
            : tool === "gradient"
              ? [k(t("keys.drag"), t("hints.gradient"))]
              : [k(t("keys.drag"), t("hints.shape")), ...(tool !== "line" ? [k(t("keys.shift"), t("hints.square"))] : [])];

  // ── Overlay: the ants, the drafts, the crop frame ──────────────────────────────────────────────────────────────
  const W = size.width, H = size.height;
  const line = { vectorEffect: "non-scaling-stroke" as const, fill: "none" };
  const shapeDraft = draft?.kind === "shape" ? shapeOf(draft) : null;
  const overlay = (
    <>
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ overflow: "visible" }} data-selection-overlay="">
        {ants && !ants.empty && (
          <g transform={`scale(${W / ants.w} ${H / ants.h})`} data-marching-ants="">
            <path d={ants.path} stroke="#ffffff" strokeWidth={1} {...line} />
            <path d={ants.path} stroke="#000000" strokeWidth={1} strokeDasharray="4 4" {...line}>
              <animate attributeName="stroke-dashoffset" from="0" to="-8" dur="0.6s" repeatCount="indefinite" />
            </path>
          </g>
        )}
        {draft?.kind === "box" && (() => {
          const b = boxOf(draft.from, draft.to);
          return tool === "ellipseMarquee" ? (
            <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} stroke="#000" strokeDasharray="4 4" {...line} />
          ) : (
            <rect x={b.x} y={b.y} width={b.w} height={b.h} stroke="#000" strokeDasharray="4 4" {...line} />
          );
        })()}
        {(draft?.kind === "lasso" || draft?.kind === "polygon") && (
          <polyline points={[...draft.points, ...(draft.kind === "polygon" ? [draft.at] : [])].map((q) => `${q.x},${q.y}`).join(" ")} stroke="#000" strokeDasharray="4 4" {...line} />
        )}
        {draft?.kind === "gradient" && (
          <g>
            <line x1={draft.from.x} y1={draft.from.y} x2={draft.to.x} y2={draft.to.y} stroke="#fff" strokeWidth={3} {...line} />
            <line x1={draft.from.x} y1={draft.from.y} x2={draft.to.x} y2={draft.to.y} stroke="#000" strokeWidth={1} {...line} />
          </g>
        )}
        {shapeDraft && <ShapeDraft p={shapeDraft} />}
        {transform && <TransformFrame box={transform} zoom={host.zoom} doc={size} onChange={(b) => setTransform((tr) => (tr ? { ...tr, ...b } : tr))} />}
      </svg>
      {crop && <CropFrame rect={crop} zoom={host.zoom} aspect={cropAspect} onChange={setCrop} />}
    </>
  );

  const cursor = !owns(tool) ? undefined : tool === "move" ? "move" : tool === "crop" ? "default" : "crosshair";

  return {
    owns,
    selection,
    coverageAt,
    rails: { select: selectRail, fill: fillRail, shape: shapeRail },
    commands,
    options,
    hints,
    overlay,
    cursor,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDoubleClick: () => tool === "polygonLasso" && closePolygon(),
  };
}

const SELECT_TOOL_IDS = [...SELECT_TOOLS, ...FILL_TOOLS, ...SHAPE_TOOLS] as const;

/** Every tool's options as settings (useToolOptions), one hook per tool in a fixed order. */
function useSelectToolOptions(): Record<SelectTool, ReturnType<typeof useToolOptions<Params>>> {
  const out = {} as Record<SelectTool, ReturnType<typeof useToolOptions<Params>>>;
  // The list is a constant, so every render calls the same hooks in the same order.
  for (const id of SELECT_TOOL_IDS) out[id] = useToolOptions(PAINT_TOOLS[id]); // eslint-disable-line react-hooks/rules-of-hooks
  return out;
}

const MODE_ICONS = { mode: Object.fromEntries((["new", "add", "subtract", "intersect"] as const).map((m) => [m, <ModeIcon key={m} mode={m} />])) };

function wand(sel: Selection | null): boolean {
  return !!sel?.some((p) => "wand" in p);
}

function ShapeDraft({ p }: { p: ShapeParams }) {
  const css = (c: unknown) => {
    const [r, g, b, a] = (c ?? [0, 0, 0, 0]) as number[];
    return `rgba(${Math.round(r! * 255)}, ${Math.round(g! * 255)}, ${Math.round(b! * 255)}, ${a ?? 1})`;
  };
  const stroke = p.stroke ? css(p.stroke) : "none";
  const sw = p.strokeWidth ?? 0;
  if (p.shape === "line") return <line x1={p.from![0]} y1={p.from![1]} x2={p.to![0]} y2={p.to![1]} stroke={css(p.stroke)} strokeWidth={p.strokeWidth} strokeLinecap="round" />;
  const { x = 0, y = 0, w = 0, h = 0 } = p;
  if (p.shape === "ellipse") return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={css(p.fill)} stroke={stroke} strokeWidth={sw} />;
  if (p.shape === "polygon") {
    const n = Math.max(3, Math.round(p.sides ?? 5));
    const pts = Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      return `${x + w / 2 + (w / 2) * Math.cos(a)},${y + h / 2 + (h / 2) * Math.sin(a)}`;
    }).join(" ");
    return <polygon points={pts} fill={css(p.fill)} stroke={stroke} strokeWidth={sw} />;
  }
  return <rect x={x} y={y} width={w} height={h} fill={css(p.fill)} stroke={stroke} strokeWidth={sw} />;
}

/** Photoshop's four selection-mode glyphs: new, add, subtract, intersect. */
function ModeIcon({ mode }: { mode: Mode }) {
  const a = "M1.5 1.5h7v7h-7z", b = "M5.5 5.5h7v7h-7z";
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1">
      {mode === "new" && <path d="M2.5 2.5h9v9h-9z" fill="currentColor" fillOpacity={0.35} />}
      {mode === "add" && <path d={`${a} ${b}`} fill="currentColor" fillOpacity={0.35} />}
      {mode === "subtract" && (
        <>
          <path d={a} fill="currentColor" fillOpacity={0.35} />
          <path d={b} fill="var(--panel)" />
        </>
      )}
      {mode === "intersect" && (
        <>
          <path d={`${a} ${b}`} />
          <path d="M5.5 5.5h3v3h-3z" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

/**
 * The gradient in the options bar: the ramp, a stop under it for each colour. Click a stop to pick its colour, drag it
 * along, drag it down off the bar (or double-click it) to take it out; click the ramp to add a stop there.
 */
function GradientStops({ stops, onChange, label, addLabel }: { stops: GradientStop[]; onChange: (s: GradientStop[]) => void; label: string; addLabel: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; moved: boolean } | null>(null);
  const css = (c: readonly number[]) => `rgba(${Math.round(c[0]! * 255)}, ${Math.round(c[1]! * 255)}, ${Math.round(c[2]! * 255)}, ${c[3] ?? 1})`;
  const sorted = stops.map((s, i) => ({ ...s, i })).sort((a, b) => a.at - b.at);
  const ramp = `linear-gradient(90deg, ${sorted.map((s) => `${css(s.color)} ${s.at * 100}%`).join(", ")})`;
  const at = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const colourAt = (u: number): GradientStop["color"] => {
    const lo = [...sorted].reverse().find((s) => s.at <= u) ?? sorted[0]!, hi = sorted.find((s) => s.at >= u) ?? sorted.at(-1)!;
    const k = hi.at > lo.at ? (u - lo.at) / (hi.at - lo.at) : 0;
    return lo.color.map((c, ch) => c + (hi.color[ch]! - c) * k) as GradientStop["color"];
  };
  return (
    <span role="group" aria-label={label} className="inline-flex h-6 items-center" data-gradient-stops="">
      <span className="relative inline-block h-6 w-[132px]">
        <span
          ref={bar}
          role="button"
          aria-label={addLabel}
          title={addLabel}
          className="border-line absolute inset-x-1 top-0.5 h-3.5 cursor-copy rounded-[2px] border"
          style={{ background: `${ramp}, repeating-conic-gradient(var(--panel-3) 0 25%, var(--panel) 0 50%) 0 0 / 8px 8px` }}
          onClick={(e) => {
            const u = at(e.clientX);
            onChange([...stops, { at: Math.round(u * 1000) / 1000, color: colourAt(u) }]);
          }}
        />
        {stops.map((s, i) => (
          <label
            key={i}
            data-stop={i}
            title={`${Math.round(s.at * 100)}%`}
            className="border-line-strong absolute bottom-0 h-2.5 w-2.5 -translate-x-1/2 cursor-ew-resize rounded-[1px] border"
            style={{ left: `calc(4px + (100% - 8px) * ${s.at})`, background: css(s.color) }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { index: i, moved: false };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.index !== i) return;
              const r = bar.current!.getBoundingClientRect();
              if (e.clientY - r.bottom > 24 && stops.length > 2) {
                drag.current = null;
                return onChange(stops.filter((_, j) => j !== i));
              }
              d.moved = true;
              onChange(stops.map((x, j) => (j === i ? { ...x, at: Math.round(at(e.clientX) * 1000) / 1000 } : x)));
            }}
            onPointerUp={(e) => {
              if (drag.current?.moved) e.preventDefault();
              drag.current = null;
            }}
            onDoubleClick={() => stops.length > 2 && onChange(stops.filter((_, j) => j !== i))}
          >
            <input
              type="color"
              aria-label={`${label} ${Math.round(s.at * 100)}%`}
              className="sr-only"
              value={rgbToHex([s.color[0], s.color[1], s.color[2]])}
              onChange={(e) => {
                const c = hexToRgb(e.target.value);
                if (c) onChange(stops.map((x, j) => (j === i ? { ...x, color: [c[0], c[1], c[2], x.color[3]] } : x)));
              }}
            />
          </label>
        ))}
      </span>
    </span>
  );
}
