"use client";

/**
 * THE PAINT EDITOR (`.paint.tsx`), in Photoshop's grammar (docs/creative-apps.md): the tools at the start of the
 * tool row with the foreground and background colours after them, then the active tool's options
 * ("Size:", "Hardness:", "Opacity:"), the layers dock at the right (Properties over Layers; Color), the shell's library
 * at the left (pictures dragged onto the canvas are placed by ref), and at
 * the foot the zoom, what the pointer does now, and the document's facts. Ctrl+K finds every tool and command.
 *
 * Every completed stroke is a `paint.stroke` node chained on its layer, written into the code as its points; undo is a
 * stack of whole graphs. Two render paths: the committed graph through the tile cache, and while a stroke is dragged,
 * the layer below it cached once and the one stroke painted over it per pointer sample (layers above the active one
 * catch up when the stroke commits).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Brush, Eraser, Hand, Pipette, Pointer, Type, ZoomIn } from "lucide-react";
import { CodeSourceBanners, FocusFrame, LoadingSquare, ShellLibrary, libraryName, toast, toastError, useLibraryDrop, usePublishEditorGraph } from "@commandagi/appkit-ui";
import type { ToolMode } from "@commandagi/appkit-ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { ColorSwatches, StatusBar, ToolSearch, useCommands, type Hint, type StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import { ToolOptionsBar, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import type { OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { cloneSurface, compositeSurface, surfaceToBytes, type Surface2D } from "@commandagi/2d-core/image";
import { useDeclaredTools } from "../studio/useDeclaredTools";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { paintSurface } from "../surface";
import { addFillLayer, addLayer, addStroke, docParams, layerCommon, moveLayer, patchLayer, removeLayer, stackLayers } from "../document";
import { gradientFill } from "../edit";
import { flattenForExport, renderDocument, resolveLayerSurface } from "../plan";
import { strokeBounds } from "../operators";
import { renderStroke, type BrushKind, type BrushSnapshot, type StrokeParams, type StrokePoint } from "../brush";
import { createPaintRegistry } from "../registry";
import { PAINT_OPERATIONS, PAINT_TOOLS, addId, type ImageOperationContext } from "../operations";
import { EXPORT_EXT, EXPORT_MIME, encodeImage, type ExportOptions } from "../canvas";
import type { Adjustment } from "../photo/adjust";
import { useOperationPanel } from "../studio/useOperationPanel";
import { useTranslations } from "../messages";
import { useTranslations as useStudio } from "../photo/messages";
import { decodeImageBytes, stripExt } from "./loader";
import { screenToDoc } from "./viewport";
import { hexToRgb, rgbToHex, type Rgb } from "./color";
import { ColorPanel } from "./ColorPanel";
import { LayersDock, chainOf, type StackOps } from "../studio/LayersDock";
import { LAYER_EXTRA_OPS } from "../studio/useLayerExtras";
import { Stage, useView } from "../studio/Stage";
import { useCodeDocument } from "../studio/useCodeDocument";
import { FILL_TOOLS, SELECT_TOOLS, SHAPE_TOOLS, useSelectTools, type SelectTool } from "./useSelectTools";
import { withinSelection, type Selection } from "../select";
import { useLayerExtras } from "../studio/useLayerExtras";
import { TypeOverlay } from "../studio/TypeOverlay";
import { viewChannels } from "../studio/ChannelsPanel";

/** The longest edge a preview composites at: above it a live stroke stops feeling live. */
const PREVIEW_MAX = 1600;
const SWATCHES_KEY = "cagi-paint-swatches";
/** The pictures a painting places as a layer (the browser's raster decoders). */
const LIBRARY_ACCEPTS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"];

type Tool = "brush" | "smudge" | "eraser" | "eyedropper" | "type" | "hand" | "zoom" | SelectTool;
/** The rail's tools, in its order. */
const TOOL_IDS: readonly Tool[] = [...SELECT_TOOLS, "brush", "smudge", "eraser", ...FILL_TOOLS, ...SHAPE_TOOLS, "eyedropper", "type", "hand", "zoom"];

/** A painting tool's options (brush, smudge, eraser), as their declarations name them. */
type PainterOptions = { preset?: BrushKind; size: number; hardness?: number; opacity?: number; flow?: number; strength?: number; symmetry: boolean };

/** The layer stack's calls; a new fill layer takes the selection there is when it is added. */
const opsWith = (selection: Selection | null): StackOps => ({
  kind: "paint",
  stackLayers,
  patchLayer,
  moveLayer,
  removeLayer,
  addPixelLayer: (g, { name }) => addLayer(g, { name }),
  addFillLayer: (g, color, opts) => withSelection(addFillLayer(g, color, opts), selection),
  resolveLayerSurface: (g, r, id, o) => resolveLayerSurface(g, r, id, o),
  renderDocument: (g, r, o) => renderDocument(g, r, o),
  docSize: (g) => docParams(g),
  ...LAYER_EXTRA_OPS,
});
const withSelection = (r: { graph: OpGraph; id: string }, selection: Selection | null) => (selection ? { ...r, graph: patchLayer(r.graph, r.id, { selection }) } : r);

export default function PaintEditor(props: EditorSurfaceProps) {
  const t = useTranslations("editors.paint.editor");
  const ts = useStudio("editors.photo.studio");
  const { fileId, fileName, onExport, onOpenPart, onClose, readSibling, writeSibling, onReady, mountLibrary, refTo } = props;
  const doc = useCodeDocument("paint", props, {
    missingPixels: (file) => t("error.missingPixels", { file }),
    notCode: (name) => t("error.notCode", { name }),
  });
  const { store, session, codeFile, codeStem, canEdit, loaded, error, rasters, pixelsFrom, rasterTick } = doc;
  const graph = store.graph;
  const size = docParams(graph);
  const previewScale = Math.min(1, PREVIEW_MAX / Math.max(1, size.width, size.height));

  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("brush");
  const brushOptions = useToolOptions(PAINT_TOOLS.brush);
  const smudgeOptions = useToolOptions(PAINT_TOOLS.smudge);
  const eraserOptions = useToolOptions(PAINT_TOOLS.eraser);
  const [fg, setFg] = useState<Rgb>([0.08, 0.08, 0.07]);
  const [bg, setBg] = useState<Rgb>([1, 1, 1]);
  const [rightTab, setRightTab] = useState("layers");
  const [swatches, setSwatches] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const view = useView(size);
  const root = useRef<HTMLDivElement>(null);


  const renderCache = useRef(new DocumentRenderCache({ maxBytes: 96 * 1024 * 1024 }));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const extras = useLayerExtras({ doc, store, selected, setSelected, tool, view, fg, bg, setRightTab, canvasRef, renderCache, writeSibling });
  // Painting on a mask: Photoshop's brush paints the foreground's grey, its eraser the background's.
  const onMask = !!selected && extras.maskTarget === selected;
  // The painting tool's own options (each tool keeps its own size, as Photoshop's do); the brush's preset is the
  // eraser's on a mask, where it paints grey.
  const [painterTool, [painterValue, setPainter]] =
    tool === "smudge" ? [PAINT_TOOLS.smudge, smudgeOptions] : tool === "eraser" ? [PAINT_TOOLS.eraser, eraserOptions] : [PAINT_TOOLS.brush, brushOptions];
  const painter = painterValue as PainterOptions;
  const preset = (brushOptions[0] as PainterOptions).preset ?? "round";
  const kind: BrushKind = tool === "eraser" ? (onMask ? preset : "eraser") : tool === "smudge" ? "smudge" : preset;
  const symmetry = painter.symmetry;
  const snapshot: BrushSnapshot = {
    kind,
    size: painter.size,
    opacity: painter.opacity ?? 1,
    flow: (tool === "smudge" ? painter.strength : painter.flow) ?? 0.85,
    spacing: 0.15,
    jitter: 0,
    hardness: painter.hardness ?? 0.85,
  };
  const painting = tool === "brush" || tool === "smudge" || tool === "eraser";
  const fitted = useRef(false);
  const dragging = useRef(false);
  const strokePoints = useRef<StrokePoint[]>([]);
  const strokeStart = useRef(0);
  const dragBelow = useRef<Surface2D | null>(null);
  const dragOwn = useRef<Surface2D | null>(null);
  const dragLayer = useRef<string | null>(null);
  const dragCover = useRef<Float32Array | null>(null);
  const [redrawTick, setRedrawTick] = useState(0);

  // Saved swatches are a per-viewer convenience across documents (browser storage); recent colours are this session's.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SWATCHES_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) setSwatches(parsed.filter((s) => typeof s === "string").slice(0, 40));
    } catch {
      /* private mode */
    }
  }, []);
  const addSwatch = (hex: string) =>
    setSwatches((prev) => {
      if (prev.includes(hex)) return prev;
      const next = [...prev, hex].slice(0, 40);
      try {
        localStorage.setItem(SWATCHES_KEY, JSON.stringify(next));
      } catch {
        /* private mode */
      }
      return next;
    });

  useEffect(() => {
    if (!loaded || fitted.current || !view.wrap.current) return;
    fitted.current = true;
    view.fit();
  }, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── The committed picture ─────────────────────────────────────────────────────────────────────
  const drawBuffer = useCallback((buf: Surface2D) => {
    const { width, height } = buf.descriptor.extent;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const bytes = surfaceToBytes(buf);
    viewChannels(bytes, extras.shownRef.current);
    canvas.getContext("2d")?.putImageData(new ImageData(bytes, width, height), 0, 0);
    extras.drawn();
  }, []);
  useEffect(() => {
    if (!loaded) return;
    // The runtime scales each layer's pixels to the render itself; `rasterTick` versions them (their digest).
    const rasterDigests: Record<string, string> = {};
    for (const id of Object.keys(rasters.current)) rasterDigests[id] = `${id}@${rasterTick}`;
    drawBuffer(renderDocument(graph, rasters.current, { scale: previewScale, rasterDigests, tiles: { cache: renderCache.current } }));
  }, [graph, previewScale, rasterTick, loaded, drawBuffer, redrawTick, extras.redraw]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutate = (fn: (g: OpGraph) => OpGraph, coalesce?: string) => store.mutate(fn, coalesce ? { coalesce } : undefined);

  // The hood's Graph tab: a painting is an op-graph, so publishing it is publishing the document.
  const registry = useMemo(() => createPaintRegistry(), []);
  usePublishEditorGraph({ id: graph.id, title: t("graphTitle"), graph, registry: registry as never, mutate: (fn) => mutate(fn) });

  /** The layer a stroke goes on: the selected one, else the top one, else a new one (a blank painting paints at once). */
  const activeLayer = (allowMask = true): string | null => {
    const g = store.ref.current;
    const ids = stackLayers(g);
    const pick = selected && ids.includes(selected) ? selected : ids.at(-1);
    if (pick) {
      const base = chainOf(g, "paint", pick)[0];
      if (layerCommon(g.nodes[pick]).locked) return (toast(t("lockedLayer")), null);
      if (base && base.type !== "paint.layer" && !(allowMask && extras.maskTarget === pick)) return (toast(t("notPixels")), null);
      if (pick !== selected) setSelected(pick);
      return pick;
    }
    const { graph: next, id } = addLayer(g, { name: ts("layerN", { n: 1 }) });
    store.mutate(() => next);
    setSelected(id);
    return id;
  };

  const declaredTools = useDeclaredTools({ ids: TOOL_IDS, active: tool, activate: setTool, scope: root, group: t("groups.tools") });
  const sel = useSelectTools({
    tool,
    railOf: declaredTools.rail,
    setTool: (id) => setTool(id as Tool),
    graph,
    graphRef: store.ref,
    mutate: (fn) => store.mutate(fn),
    rasters: rasters.current,
    size,
    fg,
    bg,
    selected,
    setSelected,
    canEdit,
    zoom: view.zoom,
    previewScale,
    pixelLayer: () => activeLayer(false),
    draw: drawBuffer,
    redraw: () => setRedrawTick((n) => n + 1),
    toast: (m) => toast(m),
  });
  const ops = useMemo(() => opsWith(sel.selection), [sel.selection]);

  const save = async () => {
    try {
      await doc.saveCode();
    } catch (e) {
      toastError(t("error.save", { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  const exportImage = async (o: ExportOptions) => {
    try {
      const flat = flattenForExport(store.ref.current, rasters.current);
      await onExport(encodeImage(flat, o), `${stripExt(codeStem)}.${EXPORT_EXT[o.format]}`, EXPORT_MIME[o.format]);
      toast(t("exported", { format: o.format.toUpperCase() }));
    } catch (e) {
      toastError(t("error.export", { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  // A picture from the library becomes a layer at its own size, its pixels named by ref (docs/regions.md § the
  // library): the layer's `src` is the path from this document's folder, or the address on another drive. Never a
  // copy: the code names the file where it is. `at` is the drop point in the document (the picture's centre there);
  // without one the picture is centred.
  const placePicture = async (address: string, at?: { x: number; y: number }) => {
    if (!canEdit) return;
    const name = libraryName(address);
    try {
      if (!LIBRARY_ACCEPTS.some((e) => name.toLowerCase().endsWith(e))) throw new Error(t("library.notAPicture", { name }));
      const ref = refTo ? refTo(address) : address;
      const raw = await readSibling(ref);
      if (!raw) throw new Error(t("error.referenceUnavailable"));
      const decoded = await decodeImageBytes(new Uint8Array(raw));
      const centre = at ?? { x: size.width / 2, y: size.height / 2 };
      const placed = addLayer(store.ref.current, {
        name: stripExt(name),
        x: Math.round(centre.x - decoded.width / 2),
        y: Math.round(centre.y - decoded.height / 2),
        width: decoded.width,
        height: decoded.height,
      });
      const layer = placed.graph.nodes[placed.id]!;
      rasters.current[placed.id] = decoded.buffer;
      pixelsFrom.current[placed.id] = ref;
      store.mutate(() => ({ ...placed.graph, nodes: { ...placed.graph.nodes, [placed.id]: { ...layer, inputs: { ...layer.inputs, __asset: { kind: "file", $file: ref } } } } }));
      setSelected(placed.id);
      doc.bumpRasters();
    } catch (e) {
      toastError(t("error.referenceFailed", { message: e instanceof Error ? e.message : String(e) }));
    }
  };
  const libraryDrop = useLibraryDrop((address, at) => {
    const canvas = canvasRef.current;
    if (!canvas) return void placePicture(address);
    const r = canvas.getBoundingClientRect();
    void placePicture(address, screenToDoc(at, { left: r.left, top: r.top, width: r.width, height: r.height }, size));
  }, canEdit && loaded);

  // ── Painting ───────────────────────────────────────────────────────────────────────────────────
  const strokeParams = (points: StrokePoint[], scale: number, mask = false): StrokeParams => ({
    // Hundredths of a pixel and of a millisecond: what a pointer can say, and a short line in the code.
    points: points.map((p) => ({ ...p, x: r2(p.x * scale), y: r2(p.y * scale), t: r2(p.t) })),
    brush: { ...snapshot, size: Math.max(0.5, snapshot.size * scale) },
    color: mask ? maskGrey(tool === "eraser" ? bg : fg) : [fg[0], fg[1], fg[2], 1],
    ...(symmetry ? { mirror: { axis: "x" as const, center: (size.width / 2) * scale } } : {}),
  });
  const livePreview = () => {
    if (!dragBelow.current || !dragOwn.current || !dragLayer.current) return;
    const out = cloneSurface(dragBelow.current);
    const common = layerCommon(store.ref.current.nodes[dragLayer.current]);
    const painted = renderStroke(dragOwn.current, strokeParams(strokePoints.current, previewScale));
    compositeSurface(out, dragCover.current ? withinSelection(dragOwn.current, painted, dragCover.current) : painted, { mode: common.blend, opacity: common.opacity });
    drawBuffer(out);
  };
  const point = (e: React.PointerEvent<HTMLCanvasElement>, t0: number): StrokePoint => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = screenToDoc(e, { left: r.left, top: r.top, width: r.width, height: r.height }, size);
    const pressure = e.pointerType === "mouse" ? 0.5 : e.pressure > 0 ? e.pressure : 0.5;
    return { x: p.x, y: p.y, pressure, t: t0, ...(e.pointerType === "pen" ? { tiltX: e.tiltX, tiltY: e.tiltY } : {}) };
  };
  const pick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current, ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const p = point(e, 0);
    const d = ctx.getImageData(Math.min(canvas.width - 1, Math.max(0, Math.floor(p.x * previewScale))), Math.min(canvas.height - 1, Math.max(0, Math.floor(p.y * previewScale))), 1, 1).data;
    const rgb: Rgb = [d[0]! / 255, d[1]! / 255, d[2]! / 255];
    (e.altKey ? setBg : setFg)(rgb);
  };
  const docPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return screenToDoc(e, { left: r.left, top: r.top, width: r.width, height: r.height }, size);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canEdit || !loaded || e.button !== 0) return;
    if (sel.owns(tool)) return sel.onPointerDown(e, docPoint(e));
    if (tool === "eyedropper") return pick(e);
    if (!painting) return;
    const layer = activeLayer();
    if (!layer) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (extras.maskTarget === layer) {
      dragLayer.current = layer;
      strokeStart.current = performance.now();
      strokePoints.current = [point(e, 0)];
      dragging.current = true;
      extras.previewMaskStroke(strokeParams(strokePoints.current, 1, onMask));
      return;
    }
    const g = store.ref.current;
    dragBelow.current = renderDocument(g, rasters.current, { scale: previewScale, belowOnly: layer });
    dragOwn.current = resolveLayerSurface(g, rasters.current, layer, { scale: previewScale }) ?? paintSurface(Math.round(size.width * previewScale), Math.round(size.height * previewScale));
    dragLayer.current = layer;
    dragCover.current = sel.coverageAt(previewScale, dragOwn.current);
    strokeStart.current = performance.now();
    strokePoints.current = [point(e, 0)];
    dragging.current = true;
    livePreview();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPointer({ x: e.clientX - r.left, y: e.clientY - r.top });
    if (sel.owns(tool)) return sel.onPointerMove(e, docPoint(e));
    if (!dragging.current) return;
    strokePoints.current.push(point(e, performance.now() - strokeStart.current));
    if (extras.maskTarget && extras.maskTarget === dragLayer.current) extras.previewMaskStroke(strokeParams(strokePoints.current, 1, onMask));
    else livePreview();
  };
  const onPointerUp = () => {
    if (sel.owns(tool)) return sel.onPointerUp();
    if (!dragging.current) return;
    dragging.current = false;
    const points = strokePoints.current, layer = dragLayer.current;
    strokePoints.current = [];
    dragBelow.current = dragOwn.current = null;
    dragLayer.current = null;
    if (!layer || !points.length) return;
    if (extras.maskTarget === layer) return extras.commitMaskStroke(layer, strokeParams(points, 1, onMask));
    const params = strokeParams(points, 1);
    dragCover.current = null;
    // The stroke's own footprint: what a digest cannot see (a buffer changed in place) is still marked.
    renderCache.current.markDirty(strokeBounds(params));
    const { graph: next, id } = addStroke(store.ref.current, layer, sel.selection ? { ...params, selection: sel.selection } : params, {});
    store.mutate(() => next);
    setSelected(id);
    const hex = rgbToHex(fg);
    setRecent((r) => [hex, ...r.filter((x) => x !== hex)].slice(0, 10));
  };

  // ── Tools, commands, keys ──────────────────────────────────────────────────────────────────────
  const groups = { select: t("groups.select"), draw: t("groups.draw"), type: extras.t("groups.type"), color: t("groups.color"), navigate: t("groups.navigate") };
  const tools: ToolMode[] = [
    ...sel.rails.select,
    { ...declaredTools.rail("brush"), glyph: <Brush size={16} />, section: "draw", hint: t("hint.brush") },
    { ...declaredTools.rail("smudge"), glyph: <Pointer size={16} />, section: "draw", hint: t("hint.smudge") },
    { ...declaredTools.rail("eraser"), glyph: <Eraser size={16} />, section: "draw", hint: t("hint.eraser") },
    sel.rails.fill,
    sel.rails.shape,
    { ...declaredTools.rail("eyedropper"), glyph: <Pipette size={16} />, section: "color", hint: t("hint.eyedropper") },
    { ...declaredTools.rail("type"), glyph: <Type size={16} />, section: "type", hint: extras.t("hint.type") },
    { ...declaredTools.rail("hand"), glyph: <Hand size={16} />, section: "navigate", hint: t("hint.hand") },
    { ...declaredTools.rail("zoom"), glyph: <ZoomIn size={16} />, section: "navigate", hint: t("hint.zoom") },
  ];
  const groupOf = { tools: t("groups.tools"), edit: t("groups.edit"), layer: t("groups.layer"), view: t("groups.view"), file: t("groups.file") };
  const sizeBy = (k: number) => setPainter("size", Math.max(1, Math.min(1000, Math.round(painter.size * k + (k > 1 ? 1 : -1)))));
  const slots = stackLayers(graph);

  // The painting's operations (canvas size, the adjustment layers, the filters, export), each in its op panel (operations.ts).
  const opCtx: ImageOperationContext = {
    graph: () => store.ref.current,
    commit: (next, made) => {
      store.mutate(() => next);
      if (made) (setSelected(made), setRightTab("layers"));
    },
    layerName: (type) => {
      const n = Object.values(store.ref.current.nodes).filter((x) => (literals(x) as { adjustment?: Adjustment }).adjustment?.type === type).length + 1;
      return `${ts(`adjust.${type}`)} ${n}`;
    },
    export: (o) => void exportImage(o),
    selection: () => sel.selection ?? undefined,
  };
  // A filter goes on a pixel layer: the selected one, or one chosen in the panel.
  const pixelLayers = () => stackLayers(store.ref.current).filter((id) => chainOf(store.ref.current, "paint", id)[0]?.type === "paint.layer");
  const nameOf = (id: string) => layerCommon(store.ref.current.nodes[id]).name;
  const opPick: PickContext = {
    layer: {
      value: () => (selected && pixelLayers().includes(selected) ? selected : pixelLayers().at(-1)),
      options: () => pixelLayers().map((id) => ({ value: id, label: nameOf(id) })),
      describe: (v) => nameOf(String(v)),
    },
  };
  const operations = useOperationPanel({ operations: canEdit ? PAINT_OPERATIONS : PAINT_OPERATIONS.filter((o) => o.readOnly), ctx: opCtx, pick: opPick, shortcuts: { export: "Mod+Shift+E" } });
  const commandList: StudioCommand[] = [
    ...declaredTools.commands,
    { id: "brush.smaller", label: t("cmd.smaller"), group: groupOf.tools, shortcut: "[", palette: false, run: () => sizeBy(1 / 1.15) },
    { id: "brush.larger", label: t("cmd.larger"), group: groupOf.tools, shortcut: "]", palette: false, run: () => sizeBy(1.15) },
    ...sel.commands,
    { id: "edit.undo", label: t("cmd.undo"), group: groupOf.edit, shortcut: "Mod+Z", enabled: store.canUndo, run: store.undo },
    { id: "edit.redo", label: t("cmd.redo"), group: groupOf.edit, shortcut: "Mod+Shift+Z", enabled: store.canRedo, run: store.redo },
    { id: "layer.new", label: ts("newLayer"), group: groupOf.layer, shortcut: "Mod+Shift+N", enabled: canEdit, run: () => {
      const r = addLayer(store.ref.current, { name: ts("layerN", { n: slots.length + 1 }) });
      store.mutate(() => r.graph);
      setSelected(r.id);
    } },
    { id: "layer.fill", label: ts("newFillLayer"), group: groupOf.layer, enabled: canEdit, run: () => {
      const r = ops.addFillLayer(store.ref.current, [...fg, 1], { name: ts("colorFillN", { n: slots.length + 1 }) });
      store.mutate(() => r.graph);
      setSelected(r.id);
    } },
    // Photoshop's Gradient Fill layer: a layer whose own content is a gradient (the Gradient tool paints into a pixel
    // layer instead; both live in the code as a <gradientFill>).
    { id: "layer.gradient-fill", label: ts("newGradientFillLayer"), group: groupOf.layer, enabled: canEdit, run: () => {
      const size = docParams(store.ref.current);
      let made = "";
      store.mutate((g) => {
        const l = addLayer(g, { name: ts("gradientFillN", { n: slots.length + 1 }) });
        const r = gradientFill(l.graph, l.id, {
          shape: "linear",
          from: [0, 0],
          to: [0, size.height],
          stops: [
            { at: 0, color: [...fg, 1] },
            { at: 1, color: [...bg, 1] },
          ],
        });
        made = r.id;
        return r.graph;
      });
      if (made) setSelected(made);
    } },
    ...operations.commands,
    { id: "layer.delete", label: ts("deleteLayer"), group: groupOf.layer, shortcut: "Delete", enabled: canEdit && !!selected, run: () => {
      if (selected) store.mutate((g) => removeLayer(g, selected));
      setSelected(null);
    } },
    { id: "view.zoom-in", label: t("cmd.zoomIn"), group: groupOf.view, shortcut: "Mod+=", run: () => view.zoomAt(1.25) },
    { id: "view.zoom-out", label: t("cmd.zoomOut"), group: groupOf.view, shortcut: "Mod+-", run: () => view.zoomAt(0.8) },
    { id: "view.fit", label: t("cmd.fit"), group: groupOf.view, shortcut: "Mod+0", run: view.fit },
    { id: "view.actual", label: t("cmd.actual"), group: groupOf.view, shortcut: "Mod+1", run: () => view.setZoom(1) },
    { id: "view.symmetry", label: t("tools.symmetry"), group: groupOf.view, run: () => setPainter("symmetry", !symmetry) },
    { id: "panel.layers", label: ts("layers"), group: groupOf.view, shortcut: "F7", run: () => setRightTab("layers") },
    { id: "panel.color", label: t("panels.color"), group: groupOf.view, shortcut: "F6", run: () => setRightTab("color") },
    ...extras.commands(groupOf),
  ];
  const commands = useCommands(commandList, { scope: root });

  // ── Chrome ─────────────────────────────────────────────────────────────────────────────────────
  // The active tool's options strip, from its declaration (operations.ts PAINT_TOOLS). The type tool's strip is the
  // type layer's character: an inspector of the text being typed, not options of the tool.
  const options = !loaded ? null : sel.options ? sel.options : painting ? (
    <ToolOptionsBar tool={painterTool} value={painterValue} onChange={setPainter} />
  ) : tool === "type" ? (
    extras.typeOptions
  ) : undefined;

  const hints: Hint[] = extras.hints ?? (
    sel.hints ? sel.hints : tool === "eyedropper"
      ? [{ keys: t("keys.click"), text: t("hints.pickForeground") }, { keys: t("keys.altClick"), text: t("hints.pickBackground") }]
      : tool === "hand"
        ? [{ keys: t("keys.drag"), text: t("hints.pan") }]
        : tool === "zoom"
          ? [{ keys: t("keys.click"), text: t("hints.zoomIn") }, { keys: t("keys.altClick"), text: t("hints.zoomOut") }]
          : [
              { keys: t("keys.drag"), text: tool === "eraser" ? t("hints.erase") : tool === "smudge" ? t("hints.smudge") : t("hints.paint") },
              { keys: "[ ]", text: t("hints.size") },
              { keys: t("keys.spaceDrag"), text: t("hints.pan") },
            ]);

  if (error) {
    return (
      <div className="grid h-full w-full place-items-center">
        <div className="text-bad max-w-sm text-center text-sm">{t("error.open", { fileName, message: error })}</div>
      </div>
    );
  }

  const radius = (snapshot.size / 2) * view.zoom;
  return (
    <div ref={root} className="relative h-full w-full" data-op-root="">
      {operations.panel}
      <FocusFrame
        fileName={fileName}
        kind="Paint"
        headerExtra={extras.headerExtra}
        onExit={onClose}
        onSave={canEdit ? () => void save() : undefined}
        saveState={store.dirty ? "idle" : "saved"}
        canSave={canEdit}
        toolbar={options}
        modes={loaded ? tools : undefined}
        activeMode={tool}
        onModeChange={(id) => setTool(id as Tool)}
        modeGroups={groups}
        modeFoot={
          <ColorSwatches
            foreground={rgbToHex(fg)}
            background={rgbToHex(bg)}
            onForeground={(hex) => { const c = hexToRgb(hex); if (c) setFg(c); }}
            onBackground={(hex) => { const c = hexToRgb(hex); if (c) setBg(c); }}
            onSwap={() => (setFg(bg), setBg(fg))}
            onReset={() => (setFg([0, 0, 0]), setBg([1, 1, 1]))}
          />
        }
        onUndo={store.undo}
        onRedo={store.redo}
        canUndo={store.canUndo}
        canRedo={store.canRedo}
        menu={[
          ...(canEdit ? [{ label: operations.label("canvasSize"), onSelect: () => operations.open("canvasSize") }] : []),
          { label: operations.label("export"), onSelect: () => operations.open("export") },
        ]}
        rightTabs={loaded ? [
          { id: "layers", label: ts("layers"), icon: "layers" },
          { id: "channels", label: extras.t("channels"), icon: "channels" },
          { id: "color", label: t("panels.color"), icon: "palette" },
        ] : undefined}
        // The library (docs/regions.md § the library): the pictures in the folders `library.folders` names.
        leftPanels={loaded && canEdit ? [{
          id: "library",
          label: t("library.tab"),
          content: <ShellLibrary mount={mountLibrary} accepts={LIBRARY_ACCEPTS} onInsert={(address) => void placePicture(address)} unavailable={t("library.unavailable")} className="paint-library" />,
        }] : undefined}
        rightActiveTab={rightTab}
        onRightTabChange={setRightTab}
        revealRight={rightTab}
        right={
          !loaded ? undefined : rightTab === "color" ? (
            <ColorPanel
              color={fg}
              onChange={setFg}
              onEyedrop={() => setTool((x) => (x === "eyedropper" ? "brush" : "eyedropper"))}
              eyedropActive={tool === "eyedropper"}
              swatches={swatches}
              onAddSwatch={addSwatch}
              onPickSwatch={(hex) => { const c = hexToRgb(hex); if (c) setFg(c); }}
              recent={recent}
            />
          ) : rightTab === "channels" ? (
            extras.channelsPanel
          ) : (
            <LayersDock
              ops={ops}
              graph={graph}
              rasters={rasters.current}
              rasterTick={rasterTick}
              selected={selected}
              onSelect={extras.selectLayer}
              mutate={mutate}
              foreground={fg}
              canEdit={canEdit}
              onAdjust={(type) => operations.open(addId(type))}
              onFilter={(type) => operations.open(addId(type))}
              onCanvasSize={() => operations.open("canvasSize")}
              {...extras.dockProps}
            />
          )
        }
        status={loaded ? (
          <StatusBar
            zoom={{ value: view.zoom, onChange: view.setZoom, onFit: view.fit }}
            hints={hints}
            facts={[`${size.width} × ${size.height} px`, "RGB/32", ts("layerCount", { count: slots.length })]}
          />
        ) : undefined}
      >
        <div className="flex h-full min-h-0 w-full flex-col">
          {codeFile && (
            <CodeSourceBanners
              file={fileName}
              problem={doc.problem}
              blocked={doc.blocked}
              {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
              onDismissProblem={() => doc.setProblem(null)}
              onDismissBlocked={() => doc.setBlocked(null)}
            />
          )}
          {!loaded ? (
            <div className="grid min-h-0 w-full flex-1 place-items-center">{!onReady && <LoadingSquare label={t("loading", { name: fileName })} />}</div>
          ) : (
            // A library tile dropped anywhere over the stage is placed where it lands.
            <div className="flex min-h-0 w-full flex-1 flex-col" onDragOver={libraryDrop.onDragOver} onDrop={libraryDrop.onDrop}>
            <Stage view={view} doc={size} tool={tool} cursor={tool === "eyedropper" ? "copy" : painting ? "none" : sel.cursor}>
              <canvas
                ref={canvasRef}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={() => (setPointer(null), sel.owns(tool) || onPointerUp())}
                onDoubleClick={sel.onDoubleClick}
                className="block h-full w-full touch-none"
                style={{ cursor: painting ? "none" : sel.cursor }}
              />
              {sel.overlay}
              <TypeOverlay {...extras.typeOverlay} active={tool === "type" && canEdit} zoom={view.zoom} />
              {painting && pointer && (
                // The brush's own outline, at its size: the pointer is where it will paint.
                <span
                  aria-hidden
                  className="pointer-events-none absolute rounded-full border border-white mix-blend-difference"
                  style={{ left: pointer.x - radius, top: pointer.y - radius, width: radius * 2, height: radius * 2 }}
                />
              )}
            </Stage>
            </div>
          )}
          <ToolSearch commands={commands} />
        </div>
      </FocusFrame>
    </div>
  );
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A colour as the grey a mask is painted with (its luminance). */
function maskGrey(c: Rgb): [number, number, number, number] {
  const v = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return [v, v, v, 1];
}
