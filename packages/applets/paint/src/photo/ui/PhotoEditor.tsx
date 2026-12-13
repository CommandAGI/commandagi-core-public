"use client";

/**
 * THE PHOTO EDITOR (`.img.tsx`, and a photo opened as it is), in Lightroom's grammar with Photoshop's layers
 * (docs/creative-apps.md): the photograph large; at the right the Edit panel (the histogram, then Auto, B&W, Reset,
 * the profile, and Light, Color, Effects with their sliders and the tone curve), Crop (aspect, straighten) and Layers
 * (Properties over Layers: adjustment layers, filters, masks); at the foot the filmstrip of the folder's photos with
 * their stars, and the status bar with Before/After (\), the rating, the zoom and the facts. Ctrl+K finds every
 * command.
 *
 * The edit is the code: Edit's sliders are one `<develop>` layer, a crop rewrites the canvas size and moves the
 * rasters, straighten is each raster's `angle`. The pixels stay in their files. A photo opened as it is gets a photo
 * in code beside it on its first save (Ctrl+S), never a write over the picture; its stars go into its own XMP.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crop, Hand, RotateCcw, RotateCw, ZoomIn } from "lucide-react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { CodeSourceBanners, FocusFrame, LoadingSquare, toast, toastError, usePublishEditorGraph, type ToolMode } from "@commandagi/appkit-ui";
import {
  Filmstrip,
  FieldRow,
  Inspector,
  InspectorSection,
  IconAction,
  KitIcon,
  NumberField,
  OptionField,
  OptionsSeparator,
  SelectField,
  StatusBar,
  ToolSearch,
  useCommands,
  type FilmFrame,
  type Hint,
  type StudioCommand,
} from "@commandagi/appkit-ui/studio/creative";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { surfaceToBytes, type Surface2D } from "@commandagi/2d-core/image";
import { linearToSrgb, srgbToLinear } from "@commandagi/2d-core/color";
import { emptyStack, writeBackStack } from "../../code-source";
import { useTranslations } from "../messages";
import { ToolOptionsBar, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import { PAINT_TOOLS, PHOTO_OPERATIONS, addId, aspectRatio, type ImageOperationContext } from "../../operations";
import { EXPORT_EXT, EXPORT_MIME, encodeImage, type ExportOptions } from "../../canvas";
import { useOperationPanel } from "../../studio/useOperationPanel";
import { useDeclaredTools } from "../../studio/useDeclaredTools";
import {
  addAdjustmentLayer,
  addFillLayer,
  addGradientMask,
  addRasterLayer,
  createDocument,
  cropDocument,
  docParams,
  moveLayer,
  patchLayer,
  rasterBounds,
  rastersBox,
  removeLayer,
  removeMask,
  stackLayers,
  straightenedCrop,
  type CropRect,
} from "../document";
import { defaultAdjustment, isNeutralDevelop, type Adjustment, type Develop, type DevelopSection } from "../adjust";
import { flattenForExport, renderDocument, resolveLayerSurface } from "../plan";
import { createPhotoRegistry } from "../registry";
import { RATEABLE, readPick, readRating, writePick, writeRating } from "../xmp";
import { decodeImageBytes, stripExt } from "../../ui/loader";
import { CurveEditor } from "../../studio/CurveEditor";
import { DevelopRows, type AdjustmentEdit } from "../../studio/AdjustmentProperties";
import { Histogram, measure } from "../../studio/Histogram";
import { LayersDock, chainOf, type StackOps } from "../../studio/LayersDock";
import { CropFrame, fitAspect } from "../../studio/CropFrame";
import { Stage, useView } from "../../studio/Stage";
import { useCodeDocument } from "../../studio/useCodeDocument";

/** The longest edge a preview composites at: above it a slider stops feeling live. */
const PREVIEW_MAX = 1600;
const IMAGE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp" };
type Tool = "hand" | "crop" | "zoom";
/** The rail's tools, in its order. */
const TOOL_IDS: readonly Tool[] = ["crop", "hand", "zoom"];

const OPS: StackOps = {
  kind: "photo",
  stackLayers,
  patchLayer,
  moveLayer,
  removeLayer,
  addFillLayer: (g, color, opts) => addFillLayer(g, color, opts),
  resolveLayerSurface: (g, r, id, o) => resolveLayerSurface(g, r, id, o),
  renderDocument: (g, r, o) => renderDocument(g, r, o),
  docSize: (g) => docParams(g),
  addMask: (g, slot) => addGradientMask(g, slot),
  removeMask: (g, slot) => removeMask(g, slot),
};

/** The develop layer the Edit panel edits: the top one in the stack. */
function developOf(g: OpGraph): GraphNode | undefined {
  return stackLayers(g)
    .map((id) => g.nodes[id]!)
    .filter((n) => n.type === "photo.adjust" && (literals(n) as { adjustment?: Adjustment }).adjustment?.type === "develop")
    .at(-1);
}

/** The photograph as it was taken: every adjustment layer hidden. */
function original(g: OpGraph): OpGraph {
  const nodes = { ...g.nodes };
  for (const id of stackLayers(g)) if (chainOf(g, "photo", id)[0]?.type === "photo.adjust") nodes[id] = { ...nodes[id]!, inputs: { ...nodes[id]!.inputs, visible: false } };
  return { ...g, nodes };
}

export default function PhotoEditor(props: EditorSurfaceProps) {
  const t = useTranslations("editors.photo.editor");
  const ts = useTranslations("editors.photo.studio");
  const { fileId, url, fileName, capability = "own", readSibling, writeSibling, onExport, onExportFile, onOpenPart, onClose, listFiles, onReady } = props;

  // An ordinary image opens as one raster layer whose pixels are that file.
  const openImage = async () => {
    if (capability !== "import") throw new Error(t("error.notCode", { name: fileName }));
    const res = await fetch(url);
    if (!res.ok) throw new Error(t("error.fetch", { status: res.status }));
    const { buffer, width, height } = await decodeImageBytes(new Uint8Array(await res.arrayBuffer()));
    const stem = stripExt(fileName);
    const ext = fileName.split(".").pop()!.toLowerCase();
    const added = addRasterLayer(createDocument({ name: stem, width, height }), {
      name: stem,
      width,
      height,
      __asset: { kind: "file", $file: fileName, ...(MIME[ext] ? { mime: MIME[ext] } : {}) },
    } as never);
    return { graph: added.graph, rasters: { [added.id]: buffer }, files: { [added.id]: fileName } };
  };
  const doc = useCodeDocument("photo", props, {
    missingPixels: (file) => t("error.missingPixels", { file }),
    notCode: (name) => t("error.notCode", { name }),
  }, openImage);
  const { store, session, codeFile, canEdit, loaded, error, rasters, pixelsFrom, rasterTick } = doc;
  const graph = store.graph;
  const size = docParams(graph);

  const [tool, setTool] = useState<Tool>("hand");
  const [rightTab, setRightTab] = useState("edit");
  const [selected, setSelected] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  // A crop's turn is `quarter` quarter turns (rotate left/right) plus `angle` (straighten, ±45°).
  const [crop, setCrop] = useState<{ rect: CropRect; angle: number; quarter: number } | null>(null);
  // The Crop tool's aspect is its option (operations.ts PAINT_TOOLS.crop, a settings.json key), as in a painting.
  const [cropOptions, setCropOption] = useToolOptions(PAINT_TOOLS.crop);
  const aspect = String(cropOptions.aspect);
  const root = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const renderCache = useRef(new DocumentRenderCache({ maxBytes: 96 * 1024 * 1024 }));
  const gesture = useRef(0);

  // While cropping, the whole photograph is shown, turned by the angle being set; the frame is the crop.
  const firstAngle = () => Number((literals(Object.values(graph.nodes).find((n) => n.type === "photo.raster")) as { angle?: number } | undefined)?.angle ?? 0);
  const turn = crop ? crop.quarter * 90 + crop.angle : 0;
  const turned = useMemo(() => (crop ? withAngle(graph, turn) : graph), [graph, !!crop, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  // A crop turned by a quarter in this session frames the turned photo alone (the canvas was the photo unturned).
  const turnedHere = !!crop && crop.quarter !== split(firstAngle()).quarter;
  const bounds = useMemo(() => (turnedHere ? rastersBox(turned) ?? rasterBounds(turned) : rasterBounds(turned)), [turned, turnedHere]);
  const uncropped = useMemo(() => (crop ? cropDocument(turned, bounds) : graph), [turned, bounds, !!crop]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = crop ? uncropped : graph;
  const shownSize = docParams(shown);
  const view = useView(shownSize);
  const previewScale = Math.min(1, PREVIEW_MAX / Math.max(1, shownSize.width, shownSize.height));

  const fitted = useRef("");
  useEffect(() => {
    const key = `${loaded}:${shownSize.width}x${shownSize.height}:${compare}`;
    if (!loaded || fitted.current === key) return;
    fitted.current = key;
    requestAnimationFrame(view.fit);
  }, [loaded, shownSize.width, shownSize.height, compare]); // eslint-disable-line react-hooks/exhaustive-deps

  const draw = (canvas: HTMLCanvasElement | null, s: Surface2D) => {
    if (!canvas) return;
    const { width, height } = s.descriptor.extent;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.getContext("2d")?.putImageData(new ImageData(surfaceToBytes(s), width, height), 0, 0);
  };
  const digests = () => Object.fromEntries(Object.keys(rasters.current).map((id) => [id, `${id}@${rasterTick}`]));
  const rendered = useMemo(() => {
    if (!loaded) return null;
    return renderDocument(shown, rasters.current, { scale: previewScale, rasterDigests: digests(), tiles: { cache: renderCache.current } });
  }, [shown, previewScale, rasterTick, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (rendered) draw(canvasRef.current, rendered);
  }, [rendered, compare, tool]);
  useEffect(() => {
    if (compare && loaded) draw(beforeRef.current, renderDocument(original(graph), rasters.current, { scale: previewScale, rasterDigests: digests() }));
  }, [compare, graph, loaded, rasterTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // The histogram of what is shown, measured small (a histogram is a distribution).
  const hist = useMemo(() => {
    if (!loaded) return null;
    return measure(renderDocument(graph, rasters.current, { scale: Math.min(1, 320 / Math.max(size.width, size.height)), rasterDigests: digests() }));
  }, [graph, loaded, rasterTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const mutate = (fn: (g: OpGraph) => OpGraph, coalesce?: string) => store.mutate(fn, coalesce ? { coalesce } : undefined);
  const registry = useMemo(() => createPhotoRegistry(), []);
  usePublishEditorGraph({ id: graph.id, title: t("graphTitle"), graph, registry: registry as never, mutate: (fn) => mutate(fn) });

  // ── Develop (the Edit panel) ───────────────────────────────────────────────────────────────────
  const developNode = developOf(graph);
  const develop = ((developNode && (literals(developNode) as { adjustment: Develop }).adjustment) ?? defaultAdjustment("develop")) as Develop;
  /** One gesture is one history step: the key changes when a control lets go. */
  const setDevelop = (next: Develop, done: boolean) => {
    if (!canEdit) return;
    mutate((g) => {
      const at = developOf(g);
      if (at) return patchLayer(g, at.id, { adjustment: next });
      return addAdjustmentLayer(g, "develop", { name: ts("adjust.develop"), adjustment: next }).graph;
    }, `develop-${gesture.current}`);
    if (done) gesture.current++;
  };
  const sectionOn = (s: DevelopSection) => !(develop.off ?? []).includes(s);
  /** A section's switch: its sliders stay, and are not applied while it is off. */
  const setSection = (s: DevelopSection, on: boolean) => {
    const off = (develop.off ?? []).filter((x) => x !== s).concat(on ? [] : [s]);
    const { off: _, ...rest } = develop;
    setDevelop((off.length ? { ...rest, off } : rest) as Develop, true);
  };
  const switchOf = (s: DevelopSection) => (canEdit ? { enabled: sectionOn(s), onEnabledChange: (on: boolean) => setSection(s, on) } : {});
  const developEdit: AdjustmentEdit<Develop> = { value: develop, onChange: (n) => setDevelop(n, false), onCommit: (n) => setDevelop(n, true) };
  const resetDevelop = (keys?: readonly (keyof Develop)[]) => {
    if (!developNode) return;
    const neutral = defaultAdjustment("develop") as Develop;
    if (!keys) mutate((g) => removeLayer(g, developNode.id));
    else setDevelop({ ...develop, ...Object.fromEntries(keys.map((k) => [k, neutral[k]])) } as Develop, true);
  };
  /** Auto: exposure to bring the picture's mean to a mid grey, black and white points to its ends. */
  const auto = () => {
    const below = developNode ? stackLayers(graph).indexOf(developNode.id) : -1;
    const h = measure(renderDocument(graph, rasters.current, { scale: Math.min(1, 320 / Math.max(size.width, size.height)), ...(below >= 0 ? { belowOnly: developNode!.id } : {}) }));
    if (!h) return;
    let sum = 0, acc = 0, lo = 0, hi = 255;
    h.luma.forEach((n, i) => (sum += n * srgbToLinear(i / 255)));
    for (let i = 0; i < 256; i++) if ((acc += h.luma[i]!) > h.count * 0.005) { lo = i; break; }
    acc = 0;
    for (let i = 255; i >= 0; i--) if ((acc += h.luma[i]!) > h.count * 0.005) { hi = i; break; }
    const exposure = Math.max(-2, Math.min(2, Math.round(Math.log2(srgbToLinear(0.46) / Math.max(1e-4, sum / h.count)) * 20) / 20));
    const at = (v: number) => linearToSrgb(Math.min(1, srgbToLinear(v) * Math.pow(2, exposure)));
    // Held to ±40: Auto is a start a person adjusts, not a stretch that crushes a dark sea to black.
    setDevelop({
      ...develop,
      exposure,
      blacks: Math.max(-40, Math.min(0, Math.round((-at(lo / 255) / 0.12) * 100))),
      whites: Math.max(0, Math.min(40, Math.round(((1 - at(hi / 255)) / 0.12) * 100))),
    }, true);
  };

  // ── Crop ───────────────────────────────────────────────────────────────────────────────────────
  const startCrop = () => {
    if (crop || !canEdit) return;
    setCrop({ rect: fitAspect({ x: -bounds.x, y: -bounds.y, width: size.width, height: size.height }, aspectOf(aspect)), ...split(firstAngle()) });
  };
  /** Rotate the photograph a quarter turn (-1 left, 1 right); the frame becomes the whole turned photo. */
  const rotate = (dir: -1 | 1) =>
    setCrop((c) => {
      if (!c) return c;
      const quarter = (c.quarter + dir + 4) % 4;
      const g = withAngle(graph, quarter * 90 + c.angle);
      const b = quarter !== split(firstAngle()).quarter ? rastersBox(g) ?? rasterBounds(g) : rasterBounds(g);
      const fitIn = straightenedCrop({ x: 0, y: 0, width: b.width, height: b.height }, c.angle);
      return { ...c, quarter, rect: fitAspect(fitIn, aspectRatio(aspect, b.width / b.height)) };
    });
  function aspectOf(a: string) {
    return aspectRatio(a, bounds.width / bounds.height);
  }
  /** A new aspect, from the strip: the frame fits it about its centre. */
  const setAspect = (a: unknown) => {
    setCropOption("aspect", a);
    setCrop((c) => (c ? { ...c, rect: fitAspect(c.rect, aspectOf(String(a))) } : c));
  };
  const commitCrop = () => {
    if (!crop) return;
    const r = crop.rect;
    const rect = { x: Math.round(r.x + bounds.x), y: Math.round(r.y + bounds.y), width: Math.round(r.width), height: Math.round(r.height) };
    const angled = turn !== firstAngle();
    const same = !angled && rect.x === 0 && rect.y === 0 && rect.width === size.width && rect.height === size.height;
    setCrop(null);
    if (!same) mutate((g) => cropDocument(withAngle(g, turn), rect));
  };
  const straighten = (angle: number) =>
    setCrop((c) => {
      if (!c) return c;
      const fitIn = straightenedCrop({ x: 0, y: 0, width: bounds.width, height: bounds.height }, angle);
      return { ...c, angle, rect: fitAspect(fitIn, aspectOf(aspect) ?? c.rect.width / c.rect.height) };
    });
  const resetCrop = () => {
    const b = rasterBounds(withAngle(graph, 0));
    setCrop({ rect: fitAspect({ x: 0, y: 0, width: b.width, height: b.height }, aspectRatio(aspect, b.width / b.height)), angle: 0, quarter: 0 });
  };
  const chooseTool = (id: string) => {
    const next = id as Tool;
    if (tool === "crop" && next !== "crop") commitCrop();
    if (next === "crop") startCrop();
    setTool(next);
  };
  const chooseTab = (id: string) => setRightTab(id);

  // ── Save, export ───────────────────────────────────────────────────────────────────────────────
  const save = useCallback(async () => {
    if (!canEdit) return;
    try {
      if (session) return void (await doc.saveCode());
      // A photo opened as it is: its first save is a photo in code beside it, naming it, never a write over it.
      if (!onExportFile) throw new Error(t("error.importNeedsHost"));
      const stem = stripExt(fileName);
      const taken = new Set(((await listFiles?.("folder").catch(() => [])) ?? []).map((f) => f.name.toLowerCase()));
      let name = `${stem}.img.tsx`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} ${n}.img.tsx`;
      const written = writeBackStack("", "photo", emptyStack("photo", stem), store.ref.current, stem);
      if (written.kind === "refused") throw new Error(written.reason);
      const created = await onExportFile(written.text, name, "text/plain");
      if (!created) throw new Error(t("error.saveAsFailed", { name }));
      store.markSaved();
      // The photo in code is the document from now on: it opens here in place of the picture.
      onOpenPart?.(created.id, "paint");
      onClose();
    } catch (e) {
      toastError(t("error.save", { message: e instanceof Error ? e.message : String(e) }));
    }
  }, [canEdit, session, doc, fileName, listFiles, onExportFile, onOpenPart, onClose, store, t]);

  const exportImage = async (o: ExportOptions) => {
    try {
      const flat = flattenForExport(store.ref.current, rasters.current);
      await onExport(encodeImage(flat, o), `${stripExt(stripExt(fileName))}.${EXPORT_EXT[o.format]}`, EXPORT_MIME[o.format]);
      toast(t("exported", { format: o.format.toUpperCase() }));
    } catch (e) {
      toastError(t("error.export", { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  // ── Operations: the adjustment layers, the filters, the canvas size and export, each in its op panel ───────────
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
  };
  // A filter goes on a pixel layer: the selected one, or one chosen in the panel.
  const pixelLayers = () => stackLayers(store.ref.current).filter((id) => chainOf(store.ref.current, "photo", id)[0]?.type === "photo.raster");
  const nameOf = (id: string) => String((literals(store.ref.current.nodes[id]) as { name?: string } | undefined)?.name ?? id);
  const pick: PickContext = {
    layer: {
      value: () => (selected && pixelLayers().includes(selected) ? selected : pixelLayers().at(-1)),
      options: () => pixelLayers().map((id) => ({ value: id, label: nameOf(id) })),
      describe: (v) => nameOf(String(v)),
    },
  };
  const operations = useOperationPanel({ operations: canEdit ? PHOTO_OPERATIONS : PHOTO_OPERATIONS.filter((o) => o.readOnly), ctx: opCtx, pick });

  // ── The filmstrip: the folder's photos, their stars in their own XMP ─────────────────────────────
  const [frames, setFrames] = useState<(FilmFrame & { url?: string })[]>([]);
  const photoFile = codeFile ? Object.values(pixelsFrom.current)[0] ?? null : fileName;
  useEffect(() => {
    if (!loaded || !listFiles) return;
    let gone = false;
    (async () => {
      const files = ((await listFiles("folder").catch(() => [])) ?? []).map((f) => f.name).filter((n) => IMAGE.test(n)).sort((a, b) => a.localeCompare(b));
      const out: (FilmFrame & { url?: string })[] = [];
      for (const name of files.slice(0, 200)) {
        const raw = await readSibling(name).catch(() => null);
        if (!raw || gone) continue;
        const bytes = new Uint8Array(raw);
        const rating = RATEABLE.test(name) ? readRating(bytes, name) : null;
        const url = await thumbnail(bytes).catch(() => undefined);
        out.push({
          id: name,
          label: name,
          rating: rating && rating > 0 ? rating : 0,
          flag: rating === -1 ? "reject" : RATEABLE.test(name) && readPick(bytes, name) ? "pick" : null,
          thumb: url ? <img alt="" src={url} className="h-full w-full object-cover" /> : null,
        });
      }
      if (!gone) setFrames(out);
    })();
    return () => {
      gone = true;
    };
  }, [loaded, rasterTick]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Write what the filmstrip's keys changed into the photo's own file, then show what the file now says. */
  const storeInFile = async (name: string, change: (bytes: Uint8Array) => Uint8Array) => {
    if (!RATEABLE.test(name) || !writeSibling) return toast(ts("cannotRate", { name }));
    try {
      const raw = await readSibling(name);
      if (!raw) return;
      const bytes = change(new Uint8Array(raw));
      const ext = name.split(".").pop()!.toLowerCase();
      await writeSibling(name, bytes, MIME[ext]);
      const rating = readRating(bytes, name);
      const flag: "pick" | "reject" | null = rating === -1 ? "reject" : readPick(bytes, name) ? "pick" : null;
      setFrames((fs) => fs.map((f) => (f.id === name ? { ...f, rating: rating && rating > 0 ? rating : 0, flag } : f)));
    } catch (e) {
      toastError(e instanceof Error ? e.message : String(e));
    }
  };
  const rate = (name: string, rating: number) => storeInFile(name, (b) => writeRating(b, name, rating));
  /** P picks, X rejects, U clears: a photo's pick is its XMP label `Pick`, and a reject is the rating -1, so the two
   *  are exclusive and a cleared reject goes back to the rating 0. */
  const setFlag = (name: string, flag: "pick" | "reject" | null) =>
    storeInFile(name, (b) => {
      const out = writePick(b, name, flag === "pick");
      const rating = readRating(out, name);
      return flag === "reject" ? writeRating(out, name, -1) : rating === -1 ? writeRating(out, name, 0) : out;
    });
  const openFrame = async (name: string) => {
    if (name === photoFile || !onOpenPart) return;
    // A photo with an edit opens its photo in code; one without opens as it is.
    const code = `${stripExt(name)}.img.tsx`;
    const listed = ((await listFiles?.("folder").catch(() => [])) ?? []).some((f) => f.name === code);
    onOpenPart(listed ? code : name, "paint");
  };
  const activeFrame = frames.find((f) => f.id === photoFile);
  const hasPhoto = Object.values(graph.nodes).some((n) => n.type === "photo.raster");
  /** A photo from the folder placed as a raster layer under the adjustments, naming its file; the first one sizes
   *  the canvas. */
  const place = async (name: string) => {
    if (!canEdit) return;
    try {
      const raw = await readSibling(name);
      if (!raw) throw new Error(t("error.missingPixels", { file: name }));
      const { buffer, width, height } = await decodeImageBytes(new Uint8Array(raw));
      const ext = name.split(".").pop()!.toLowerCase();
      let made = "";
      mutate((g0) => {
        const first = !Object.values(g0.nodes).some((n) => n.type === "photo.raster");
        const g = first ? cropDocument(g0, { x: 0, y: 0, width, height }) : g0;
        const r = addRasterLayer(g, { name: stripExt(name), x: 0, y: 0, width, height, __asset: { kind: "file", $file: name, ...(MIME[ext] ? { mime: MIME[ext] } : {}) } } as never, undefined, 0);
        made = r.id;
        return r.graph;
      });
      if (!made) return;
      rasters.current[made] = buffer;
      pixelsFrom.current[made] = name;
      doc.bumpRasters();
      fitted.current = "";
    } catch (e) {
      toastError(e instanceof Error ? e.message : String(e));
    }
  };

  // ── Commands, keys ─────────────────────────────────────────────────────────────────────────────
  const declaredTools = useDeclaredTools({ ids: TOOL_IDS, active: tool, activate: chooseTool, scope: root, group: t("groups.tools") });
  const tools: ToolMode[] = [
    { ...declaredTools.rail("crop"), glyph: <Crop size={16} />, section: "edit", hint: t("hint.crop") },
    { ...declaredTools.rail("hand"), glyph: <Hand size={16} />, section: "navigate", hint: t("hint.hand") },
    { ...declaredTools.rail("zoom"), glyph: <ZoomIn size={16} />, section: "navigate", hint: t("hint.zoom") },
  ];
  const g = { tools: t("groups.tools"), edit: t("groups.edit"), develop: t("groups.develop"), layer: t("groups.layer"), view: t("groups.view"), file: t("groups.file") };
  const commandList: StudioCommand[] = [
    ...declaredTools.commands,
    { id: "edit.undo", label: t("cmd.undo"), group: g.edit, shortcut: "Mod+Z", enabled: store.canUndo && !crop, run: store.undo },
    { id: "edit.redo", label: t("cmd.redo"), group: g.edit, shortcut: "Mod+Shift+Z", enabled: store.canRedo && !crop, run: store.redo },
    { id: "develop.auto", label: ts("auto"), group: g.develop, shortcut: "Mod+Shift+A", enabled: canEdit, run: auto },
    { id: "develop.bw", label: ts("blackAndWhite"), group: g.develop, shortcut: "V", enabled: canEdit, run: () => setDevelop({ ...develop, monochrome: !develop.monochrome }, true) },
    { id: "develop.reset", label: ts("resetEdit"), group: g.develop, enabled: !!developNode, run: () => resetDevelop() },
    { id: "view.before-after", label: ts("beforeAfter"), group: g.view, shortcut: "\\", run: () => setCompare((c) => !c) },
    { id: "crop.done", label: ts("cropDone"), group: g.edit, shortcut: "Enter", enabled: !!crop, palette: false, run: () => (commitCrop(), setTool("hand")) },
    { id: "crop.rotate-left", label: ts("rotateLeft"), group: g.edit, shortcut: "Mod+[", enabled: !!crop, run: () => rotate(-1) },
    { id: "crop.rotate-right", label: ts("rotateRight"), group: g.edit, shortcut: "Mod+]", enabled: !!crop, run: () => rotate(1) },
    { id: "crop.cancel", label: ts("cropCancel"), group: g.edit, shortcut: "Escape", enabled: !!crop, palette: false, run: () => (setCrop(null), setTool("hand")) },
    ...operations.commands,
    ...[0, 1, 2, 3, 4, 5].map((n) => ({ id: `rate.${n}`, label: ts("rateN", { count: n }), group: g.file, shortcut: String(n), enabled: !!photoFile && RATEABLE.test(photoFile ?? ""), palette: n === 0 ? false : true, run: () => photoFile && void rate(photoFile, n) })),
    { id: "rate.reject", label: ts("reject"), group: g.file, shortcut: "X", enabled: !!photoFile && RATEABLE.test(photoFile ?? ""), run: () => photoFile && void setFlag(photoFile, "reject") },
    ...frames.map((f) => ({ id: `file.place.${f.id}`, label: ts("placeName", { name: f.id }), group: g.file, keywords: "place import photo", enabled: canEdit, run: () => void place(f.id) })),
    { id: "view.zoom-in", label: t("cmd.zoomIn"), group: g.view, shortcut: "Mod+=", run: () => view.zoomAt(1.25) },
    { id: "view.zoom-out", label: t("cmd.zoomOut"), group: g.view, shortcut: "Mod+-", run: () => view.zoomAt(0.8) },
    { id: "view.fit", label: t("cmd.fit"), group: g.view, shortcut: "Mod+0", run: view.fit },
    { id: "view.actual", label: t("cmd.actual"), group: g.view, shortcut: "Mod+1", run: () => view.setZoom(1) },
    { id: "panel.edit", label: ts("edit"), group: g.view, shortcut: "D", run: () => chooseTab("edit") },
    { id: "panel.layers", label: ts("layers"), group: g.view, shortcut: "F7", run: () => chooseTab("layers") },
  ];
  const commands = useCommands(commandList, { scope: root });

  // ── Chrome ─────────────────────────────────────────────────────────────────────────────────────
  const rotateButtons = (
    <span className="flex gap-1">
      <button type="button" aria-label={ts("rotateLeft")} title={`${ts("rotateLeft")} (Ctrl+[)`} className="text-text-soft hover:bg-panel-3 hover:text-text grid h-6 w-7 place-items-center rounded-sm" onClick={() => rotate(-1)}>
        <RotateCcw size={14} />
      </button>
      <button type="button" aria-label={ts("rotateRight")} title={`${ts("rotateRight")} (Ctrl+])`} className="text-text-soft hover:bg-panel-3 hover:text-text grid h-6 w-7 place-items-center rounded-sm" onClick={() => rotate(1)}>
        <RotateCw size={14} />
      </button>
    </span>
  );
  const pill = "border-line text-text-soft hover:bg-panel-3 hover:text-text inline-flex h-6 items-center rounded-full border px-2.5 text-[11px]";
  // The Crop tool's strip: its declared option (the aspect), then this crop's own turn (straighten, rotate) and its
  // Reset, Cancel and Done. The turn is the gesture's, not an option the tool keeps.
  const toolbar = !loaded ? null : crop ? (
    <ToolOptionsBar tool={PAINT_TOOLS.crop} value={cropOptions} onChange={(_, v) => setAspect(v)}>
      <OptionsSeparator />
      <OptionField label={ts("straighten")}>
        <NumberField aria-label={ts("straighten")} value={crop.angle} min={-45} max={45} step={0.1} precision={1} unit="°" onChange={straighten} />
      </OptionField>
      {rotateButtons}
      <OptionsSeparator />
      <button type="button" className={pill} onClick={() => resetCrop()}>{ts("reset")}</button>
      <span className="flex-1" />
      <button type="button" className={pill} onClick={() => (setCrop(null), setTool("hand"))}>{ts("cropCancel")}</button>
      <button type="button" className="bg-accent text-accent-ink inline-flex h-6 items-center rounded-full px-3 text-[11px] font-medium" onClick={() => (commitCrop(), setTool("hand"))}>{ts("cropDone")}</button>
    </ToolOptionsBar>
  ) : undefined;

  const editPanel = (
    <Inspector label={ts("edit")}>
      <div className="border-line border-b px-[var(--rdock-inset,14px)] pb-1 pt-2">
        <Histogram data={hist} className="text-text-soft h-20 w-full" label={ts("histogram")} />
        {/* The edit's own actions, as icons at the end of the row under the picture of its tones. */}
        <div className="flex items-center justify-end gap-0.5 pt-1" data-section="edit">
          <IconAction label={ts("auto")} disabled={!canEdit} onClick={auto}>
            <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z" />
              <path d="M19 15v4M17 17h4" />
            </svg>
          </IconAction>
          <IconAction label={ts("bw")} pressed={develop.monochrome} disabled={!canEdit} onClick={() => setDevelop({ ...develop, monochrome: !develop.monochrome }, true)}>
            <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" />
            </svg>
          </IconAction>
          <IconAction label={ts("resetEdit")} disabled={!developNode} onClick={() => resetDevelop()}>
            <KitIcon.Reset size={13} />
          </IconAction>
        </div>
      </div>
      <div className="border-line border-b px-[var(--rdock-inset,14px)] py-1.5">
        <FieldRow label={ts("profile")}>
          <SelectField label={ts("profile")} value={develop.monochrome ? "mono" : "color"} onChange={(v) => setDevelop({ ...develop, monochrome: v === "mono" }, true)} options={[{ value: "color", label: ts("profileColor") }, { value: "mono", label: ts("profileMono") }]} />
        </FieldRow>
      </div>
      <InspectorSection title={ts("light")} id="light" {...switchOf("light")} onReset={developNode ? () => resetDevelop(["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "curve"]) : undefined}>
        <DevelopRows group="light" edit={developEdit} />
        <InspectorSection title={ts("curve")} id="curve" defaultOpen={false}>
          <CurveEditor curve={develop.curve} onChange={(curve) => setDevelop({ ...develop, curve }, false)} onCommit={(curve) => setDevelop({ ...develop, curve }, true)} histogram={hist} />
        </InspectorSection>
      </InspectorSection>
      <InspectorSection title={ts("color")} id="color" {...switchOf("color")} onReset={developNode ? () => resetDevelop(["temperature", "tint", "vibrance", "saturation"]) : undefined}>
        <DevelopRows group="color" edit={developEdit} />
      </InspectorSection>
      <InspectorSection title={ts("effects")} id="effects" {...switchOf("effects")} onReset={developNode ? () => resetDevelop(["texture", "clarity", "dehaze", "vignette", "grain"]) : undefined}>
        <DevelopRows group="effects" edit={developEdit} />
      </InspectorSection>
    </Inspector>
  );
  const hints: Hint[] = crop
    ? [{ keys: ts("keys.drag"), text: ts("hints.cropDrag") }, { keys: "Enter", text: ts("hints.cropDone") }, { keys: "Esc", text: ts("hints.cropCancel") }]
    : tool === "zoom"
      ? [{ keys: ts("keys.click"), text: ts("hints.zoomIn") }, { keys: ts("keys.altClick"), text: ts("hints.zoomOut") }]
      : [{ keys: ts("keys.drag"), text: ts("hints.pan") }, { keys: "\\", text: ts("hints.beforeAfter") }, { keys: "0–5", text: ts("hints.rate") }];

  const ratingControl = activeFrame && RATEABLE.test(activeFrame.id) && (
    <span className="flex items-center gap-0.5" role="group" aria-label={ts("rating")}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          aria-label={ts("rateN", { count: n })}
          aria-pressed={(activeFrame.rating ?? 0) >= n}
          onClick={() => void rate(activeFrame.id, activeFrame.rating === n ? 0 : n)}
          className={(activeFrame.rating ?? 0) >= n ? "text-text" : "text-muted hover:text-text-soft"}
        >
          <KitIcon.Star size={11} filled={(activeFrame.rating ?? 0) >= n} />
        </button>
      ))}
      <button
        type="button"
        aria-label={ts("pick")}
        aria-pressed={activeFrame.flag === "pick"}
        onClick={() => void setFlag(activeFrame.id, activeFrame.flag === "pick" ? null : "pick")}
        className={activeFrame.flag === "pick" ? "text-text ml-1" : "text-muted hover:text-text-soft ml-1"}
      >
        <KitIcon.Flag size={11} />
      </button>
      <button
        type="button"
        aria-label={ts("reject")}
        aria-pressed={activeFrame.flag === "reject"}
        onClick={() => void setFlag(activeFrame.id, activeFrame.flag === "reject" ? null : "reject")}
        className={activeFrame.flag === "reject" ? "text-text ml-1" : "text-muted hover:text-text-soft ml-1"}
      >
        <KitIcon.X size={11} />
      </button>
    </span>
  );

  if (error) {
    return (
      <div className="grid h-full w-full place-items-center">
        <div className="text-bad max-w-sm text-center text-sm">{t("error.open", { fileName, message: error })}</div>
      </div>
    );
  }

  return (
    <div ref={root} className="relative h-full w-full" data-op-root="">
      {operations.panel}
      <FocusFrame
        fileName={fileName}
        kind="Photo"
        onExit={onClose}
        onSave={canEdit ? () => void save() : undefined}
        saveState={store.dirty ? "idle" : "saved"}
        canSave={canEdit}
        toolbar={toolbar}
        modes={loaded ? tools : undefined}
        activeMode={tool}
        onModeChange={chooseTool}
        modeGroups={{ edit: t("groups.edit"), navigate: t("groups.navigate") }}
        onUndo={store.undo}
        onRedo={store.redo}
        canUndo={store.canUndo && !crop}
        canRedo={store.canRedo && !crop}
        menu={[
          ...(canEdit ? [{ label: operations.label("canvasSize"), onSelect: () => operations.open("canvasSize") }] : []),
          { label: operations.label("export"), onSelect: () => operations.open("export") },
        ]}
        rightTabs={loaded ? [
          { id: "edit", label: ts("edit"), icon: "sliders" },
          { id: "layers", label: ts("layers"), icon: "layers" },
        ] : undefined}
        rightActiveTab={rightTab}
        onRightTabChange={chooseTab}
        revealRight={rightTab}
        right={!loaded ? undefined : rightTab === "layers" ? (
          <LayersDock
            ops={OPS}
            graph={graph}
            rasters={rasters.current}
            rasterTick={rasterTick}
            selected={selected}
            onSelect={setSelected}
            mutate={mutate}
            foreground={[1, 1, 1]}
            canEdit={canEdit}
            onAdjust={(type) => operations.open(addId(type))}
            onFilter={(type) => operations.open(addId(type))}
            onCanvasSize={() => operations.open("canvasSize")}
          />
        ) : editPanel}
        bottomDock={loaded && frames.length > 0 ? (
          <Filmstrip
            label={ts("filmstrip")}
            items={frames}
            active={photoFile}
            height={52}
            onActivate={(id) => void openFrame(id)}
            onRate={(id, n) => void rate(id, n)}
            onFlag={(id, flag) => void setFlag(id, flag)}
          />
        ) : undefined}
        status={loaded ? (
          <StatusBar
            zoom={{ value: view.zoom, onChange: view.setZoom, onFit: view.fit }}
            hints={hints}
            facts={[`${size.width} × ${size.height} px`, "RGB/32", ts("layerCount", { count: stackLayers(graph).length })]}
          >
            {ratingControl}
            <button type="button" aria-pressed={compare} onClick={() => setCompare((c) => !c)} className={compare ? "bg-accent-soft text-text-strong h-5 rounded-sm px-1.5" : "text-text-soft hover:text-text h-5 rounded-sm px-1.5"}>
              {ts("beforeAfter")}
            </button>
          </StatusBar>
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
          ) : compare ? (
            <div className="bg-bg grid min-h-0 flex-1 grid-cols-2 gap-3 p-4" data-compare="">
              {([["before", beforeRef], ["after", canvasRef]] as const).map(([k, ref]) => (
                <figure key={k} className="flex min-h-0 flex-col items-stretch gap-1.5">
                  <div className="grid min-h-0 flex-1 place-items-center">
                    <canvas ref={ref} data-before={k === "before" ? "" : undefined} className="max-h-full max-w-full" style={{ aspectRatio: `${size.width} / ${size.height}` }} />
                  </div>
                  <figcaption className="text-text-soft text-[11.5px]">{k === "before" ? ts("before") : ts("after")}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
            <Stage view={view} doc={shownSize} tool={tool === "crop" ? "crop" : tool}>
              <canvas ref={canvasRef} className="block h-full w-full" />
              {crop && <CropFrame rect={crop.rect} zoom={view.zoom} aspect={aspectOf(aspect)} onChange={(rect) => setCrop((c) => (c ? { ...c, rect: insideTurned(rect, bounds, c.angle) } : c))} />}
            </Stage>
              {!hasPhoto && canEdit && (
                <div className="bg-bg/80 absolute inset-0 grid place-items-center p-4" data-place="">
                  <div className="flex max-w-full flex-col items-center gap-3 text-center">
                    <p className="text-text-soft text-[12.5px]">{frames.length ? ts("placeTitle") : ts("placeNone")}</p>
                    <div className="flex max-w-full flex-wrap justify-center gap-2">
                      {frames.slice(0, 12).map((f) => (
                        <button key={f.id} type="button" aria-label={ts("placeName", { name: f.id })} title={f.id} onClick={() => void place(f.id)} className="border-line hover:border-accent bg-panel flex w-28 flex-col gap-1 overflow-hidden rounded-sm border p-1 text-left">
                          <span className="bg-panel-2 block h-16 w-full overflow-hidden">{f.thumb}</span>
                          <span className="text-text-soft truncate text-[10.5px]">{f.id}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          <ToolSearch commands={commands} />
        </div>
      </FocusFrame>
    </div>
  );
}

/** A raster's angle as quarter turns and a straighten (±45°). */
function split(a: number): { quarter: number; angle: number } {
  const q = Math.round(a / 90);
  return { quarter: ((q % 4) + 4) % 4, angle: Math.round((a - q * 90) * 10) / 10 };
}

/** A crop frame kept where a photo turned by `angle` still covers it (an empty corner is never cropped in). */
function insideTurned(r: CropRect, bounds: CropRect, angle: number): CropRect {
  if (!angle) return r;
  const safe = straightenedCrop({ x: 0, y: 0, width: bounds.width, height: bounds.height }, angle);
  const x0 = Math.max(r.x, safe.x), y0 = Math.max(r.y, safe.y);
  const x1 = Math.min(r.x + r.width, safe.x + safe.width), y1 = Math.min(r.y + r.height, safe.y + safe.height);
  return { x: x0, y: y0, width: Math.max(16, x1 - x0), height: Math.max(16, y1 - y0) };
}

/** Every raster turned to `angle` degrees (straighten turns the whole photograph). */
function withAngle(g: OpGraph, angle: number): OpGraph {
  const nodes = { ...g.nodes };
  for (const n of Object.values(g.nodes)) {
    if (n.type !== "photo.raster") continue;
    const { angle: _, ...inputs } = n.inputs;
    const a = Math.round(angle * 10) / 10;
    nodes[n.id] = { ...n, inputs: a ? { ...inputs, angle: a } : inputs };
  }
  return { ...g, nodes };
}

/** A filmstrip frame: the picture made small. */
async function thumbnail(bytes: Uint8Array): Promise<string> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const h = 104, w = Math.max(1, Math.round((bitmap.width / bitmap.height) * h));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.8);
}
