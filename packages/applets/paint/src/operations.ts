/**
 * PAINT'S AND PHOTO'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md).
 *
 * One app, two documents: a painting (`.paint.tsx`, the agent's `paint_*` tools, messages `editors.paint`) and a photo
 * (`.img.tsx`, `photo_*`, `editors.photo`). Each is a surface below: its operations and its agent. The tools (the
 * painting's brushes, selections, fills, shapes, move and crop; the photo's crop is the same Crop tool) are the app's,
 * settings.json keys `paint.tools.<tool>.<option>`.
 *
 * What an operation takes is declared once, as a TypeScript type in the module that performs it: an adjustment's
 * fields in photo/adjust.ts (`Levels`, `Hsl` …), a filter's in photo/filters.ts, the canvas size and the export in
 * canvas.ts. Their JSON Schema is generated (scripts/workbench/schemas.mjs); the op panel's form, the palette entry,
 * the agent tool (`paint_add_levels`, `photo_add_gaussian_blur`, `paint_add_gaussian_blur`, `photo_export` …) and the
 * Worker's handler read it. A filter is one declaration for both documents.
 *
 * Pure: no React. The api Worker runs an operation on the graph it loaded; the editors run it on their store, one step
 * of their history (`ImageOperationContext.commit`).
 */
import { defineOperation, defineTool, operationMessages, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument, type Tool } from "@commandagi/appkit-ui/operations/define";
import type { OpGraph } from "@commandagi/document/graph/types";
import adjustmentSchemas from "./photo/adjustment-schemas.json";
import filterSchemas from "./photo/filter-schemas.json";
import canvasSchemas from "./canvas.schemas.json";
import { canvasRect, type CanvasSizeOptions, type ExportOptions } from "./canvas";
import { addAdjustmentLayer as addPaintAdjustment, addFilter as addPaintFilter, docParams as paintSize } from "./document";
import { cropPainting } from "./edit";
import { addAdjustmentLayer as addPhotoAdjustment, addFilter as addPhotoFilter, cropDocument, docParams as photoSize } from "./photo/document";
import type { Adjustment, AdjustmentType } from "./photo/adjust";
import type { Filter, FilterType } from "./photo/filters";
import { DEFAULT_TOLERANCE } from "./select";
import paintEn from "../messages/en/editors.paint.json";
import photoEn from "../messages/en/editors.photo.json";

const ADJUSTMENTS = adjustmentSchemas as unknown as SchemaDocument;
const FILTERS = filterSchemas as unknown as SchemaDocument;
const CANVAS = canvasSchemas as unknown as SchemaDocument;

/** What an image operation needs from where it runs: the editor's store, or the graph the Worker loaded. */
export interface ImageOperationContext {
  /** The document now. */
  graph(): OpGraph;
  /** The document changed as one step; `made` is the layer the step added, or a layer's new top (the editor selects it). */
  commit(next: OpGraph, made?: string): void;
  /** A new layer's name for an adjustment or a filter type ("Levels 2"): the editor's language, the Worker's English. */
  layerName(type: string): string;
  /** The flattened picture as a file: the editor downloads it, the Worker returns it. */
  export(options: ExportOptions): unknown;
  /** A painting's selection now: a new adjustment layer takes it (the editor's session state; absent in the Worker). */
  selection?(): unknown;
}

export type ImageOperation = Operation<Params, ImageOperationContext, unknown>;

/** The adjustments a person sets before the layer is added. Curves and Invert are added as they are (Curves is drawn
 *  on its layer's curve; Invert has nothing to set): their operations have no form, their agent tools stay. */
export const FORM_ADJUSTMENTS = ["exposure", "levels", "hsl", "vibrance", "colorBalance", "blackWhite", "threshold", "posterize"] as const satisfies readonly AdjustmentType[];
/** Every adjustment an operation adds; the photo's develop is its Edit panel's, not an operation. */
export const ADDED_ADJUSTMENTS = [...FORM_ADJUSTMENTS, "curves", "invert"] as const satisfies readonly AdjustmentType[];
export const ADDED_FILTERS = ["gaussianBlur", "unsharpMask", "sharpen", "noise"] as const satisfies readonly FilterType[];

/** `levels` → `addLevels`: the operation that adds an adjustment or a filter of that type. */
export const addId = (type: string) => `add${type[0]!.toUpperCase()}${type.slice(1)}`;

const PAINT_ROOT = "editors.paint";
const PHOTO_ROOT = "editors.photo";

function op<P extends object>(root: string, o: Omit<Operation<P, ImageOperationContext, unknown>, "label">): ImageOperation {
  return defineOperation({ ...o, label: `${root}.operations.${o.id}.label` }) as unknown as ImageOperation;
}

type AddAdjustment = (g: OpGraph, type: AdjustmentType, opts: { name: string; adjustment: Adjustment }) => { graph: OpGraph; id: string };

function adjustmentOperations(root: string, add: AddAdjustment): ImageOperation[] {
  return ADDED_ADJUSTMENTS.map((type) =>
    op<Params>(root, {
      id: addId(type),
      icon: "SlidersHorizontal",
      group: `${root}.operations.groups.adjustments`,
      params: rootSchema(ADJUSTMENTS, type, { omit: ["type"] }),
      ...((FORM_ADJUSTMENTS as readonly string[]).includes(type) ? {} : { form: false as const }),
      run: (p, ctx) => {
        const selection = ctx.selection?.();
        const adjustment = { ...p, type, ...(selection ? { selection } : {}) } as unknown as Adjustment;
        const r = add(ctx.graph(), type, { name: ctx.layerName(type), adjustment });
        ctx.commit(r.graph, r.id);
        return { layerId: r.id };
      },
    }),
  );
}

function canvasSizeOperation(root: string, size: (g: OpGraph) => { width: number; height: number }, crop: (g: OpGraph, rect: ReturnType<typeof canvasRect>) => OpGraph): ImageOperation {
  return op<CanvasSizeOptions>(root, {
    id: "canvasSize",
    icon: "Crop",
    group: `${root}.operations.groups.image`,
    params: rootSchema(CANVAS, "CanvasSizeOptions"),
    defaults: (ctx) => {
      const { width, height } = size(ctx.graph());
      return { width, height };
    },
    run: (p, ctx) => {
      const g = ctx.graph();
      const before = size(g);
      ctx.commit(crop(g, canvasRect(before, p)));
      return { width: p.width, height: p.height, before };
    },
  });
}

function exportOperation(root: string): ImageOperation {
  return op<ExportOptions>(root, {
    id: "export",
    icon: "Download",
    group: `${root}.operations.groups.file`,
    readOnly: true,
    params: rootSchema(CANVAS, "ExportOptions"),
    run: (p, ctx) => ctx.export(p),
  });
}

/** A filter's fields and the layer it goes on (picked: the selected layer). */
function filterParams(type: FilterType): JsonSchema {
  const own = rootSchema(FILTERS, type, { omit: ["type"] });
  return {
    ...own,
    properties: { layer: { type: "string", description: "The id of the pixel layer the filter goes on", "x-pick": "layer" }, ...own.properties },
    required: ["layer", ...(own.required ?? [])],
  };
}

type AddFilter = (g: OpGraph, layer: string, filter: Filter) => { graph: OpGraph; id: string };

/** One `add<Type>` per filter: the photo's filters, on a photo's pixel layer or on a painting's. */
function filterOperations(root: string, add: AddFilter): ImageOperation[] {
  return ADDED_FILTERS.map((type) =>
    op<Params & { layer: string }>(root, {
      id: addId(type),
      icon: "Wand",
      group: `${root}.operations.groups.filters`,
      params: filterParams(type),
      run: ({ layer, ...p }, ctx) => {
        const r = add(ctx.graph(), layer, { ...p, type } as unknown as Filter);
        // The filter is the layer's place in the stack now: the editor keeps the layer selected by it.
        ctx.commit(r.graph, r.id);
        return { filterId: r.id, layerId: layer };
      },
    }),
  );
}

// ── The painting ─────────────────────────────────────────────────────────────────────────────────────────────────

export const PAINT_OPERATIONS: readonly ImageOperation[] = [
  canvasSizeOperation(PAINT_ROOT, paintSize, cropPainting),
  ...adjustmentOperations(PAINT_ROOT, addPaintAdjustment),
  ...filterOperations(PAINT_ROOT, addPaintFilter),
  exportOperation(PAINT_ROOT),
];

/** How an agent runs a painting's operation: `paint_<id> { fileId, …its params }`. */
export const PAINT_AGENT: AgentSurface = {
  prefix: "paint",
  root: PAINT_ROOT,
  messages: paintEn as unknown as MessageTreeLike,
  target: { properties: { fileId: { type: "string", description: "Drive id of the .paint.tsx file" } }, required: ["fileId"] },
  note: "Runs on the server over the painting's code; an operation that changes the painting writes it back.",
};

// ── The photo ────────────────────────────────────────────────────────────────────────────────────────────────────

export const PHOTO_OPERATIONS: readonly ImageOperation[] = [
  canvasSizeOperation(PHOTO_ROOT, photoSize, cropDocument),
  ...adjustmentOperations(PHOTO_ROOT, addPhotoAdjustment),
  ...filterOperations(PHOTO_ROOT, addPhotoFilter),
  exportOperation(PHOTO_ROOT),
];

/** How an agent runs a photo's operation: `photo_<id> { fileId, …its params }`. */
export const PHOTO_AGENT: AgentSurface = {
  prefix: "photo",
  root: PHOTO_ROOT,
  messages: photoEn as unknown as MessageTreeLike,
  target: { properties: { fileId: { type: "string", description: "Drive id of the .img.tsx file" } }, required: ["fileId"] },
  note: "Non-destructive: it adds a layer or a filter the person can re-tune, re-order or delete; the photograph's pixels are never changed. Runs on the server over the photo's code and writes it back.",
};

// ── The tools ────────────────────────────────────────────────────────────────────────────────────────────────────

const tool = (id: string, options: Record<string, JsonSchema>, shortcut?: string): Tool<Params> =>
  defineTool({ app: "paint", id, label: `${PAINT_ROOT}.tools.${id}.label`, ...(shortcut ? { shortcut } : {}), options: { type: "object", properties: options } });

const percent = (dflt: number, minimum = 0.01): JsonSchema => ({ type: "number", "x-unit": "%", "x-step": 0.01, minimum, maximum: 1, default: dflt });
const px = (dflt: number, minimum: number, maximum: number): JsonSchema => ({ type: "number", "x-unit": "px", "x-step": 1, minimum, maximum, default: dflt });
const color = (dflt: string): JsonSchema => ({ type: "string", "x-widget": "color", pattern: "^#[0-9a-fA-F]{6}$", default: dflt });
const mode: JsonSchema = { type: "string", enum: ["new", "add", "subtract", "intersect"], "x-widget": "segmented", default: "new" };
const feather = px(0, 0, 250);
const tolerance: JsonSchema = { type: "integer", minimum: 0, maximum: 255, default: DEFAULT_TOLERANCE };
const symmetry: JsonSchema = { type: "boolean", default: false };
/** A shape layer's paints: a fill that can be none, and a stroke that can be dashed (its pattern is `../shape.ts`). */
const fillStyle: JsonSchema = { type: "string", enum: ["color", "none"], "x-widget": "select", default: "color" };
const strokeStyle: JsonSchema = { type: "string", enum: ["solid", "dashed", "dotted"], "x-widget": "select", default: "solid" };
const shapeOptions = { fill: color("#000000"), fillStyle, stroke: color("#000000"), strokeStyle, strokeWidth: px(0, 0, 500) };

export const BRUSH_PRESETS = ["round", "soft", "flat", "dryInk", "texture"] as const;

/**
 * Every tool of the rails, keyed by the id the editors hold as their active tool, each with its key (Photoshop's).
 * This is the one place a tool's name and key are said: the rail, Ctrl+K and the key handler read it
 * (studio/useDeclaredTools.ts). Tools with one key are a group, in this order: the key chooses the group's tool used
 * last (its first at the start) and Shift+key the next. A tool without options declares none.
 */
export const PAINT_TOOLS = {
  move: tool("move", { autoSelect: { type: "boolean", default: false } }, "V"),
  marquee: tool("marquee", { mode, feather }, "M"),
  ellipseMarquee: tool("ellipse-marquee", { mode, feather }, "M"),
  lasso: tool("lasso", { mode, feather }, "L"),
  polygonLasso: tool("polygon-lasso", { mode, feather }, "L"),
  wand: tool("wand", { mode, tolerance, contiguous: { type: "boolean", default: true } }, "W"),
  crop: tool("crop", { aspect: { type: "string", enum: ["original", "free", "1:1", "4:5", "3:2", "16:9"], "x-widget": "select", default: "free" } }, "C"),
  brush: tool(
    "brush",
    {
      preset: { type: "string", enum: BRUSH_PRESETS, "x-widget": "select", default: "round" },
      size: px(28, 1, 1000),
      hardness: { ...percent(0.85, 0), "x-showIf": { preset: "round" } },
      opacity: percent(1),
      flow: percent(0.85),
      symmetry,
    },
    "B",
  ),
  smudge: tool("smudge", { size: px(28, 1, 1000), strength: percent(0.5), symmetry }, "R"),
  eraser: tool("eraser", { size: px(28, 1, 1000), hardness: percent(0.85, 0), opacity: percent(1), flow: percent(0.85), symmetry }, "E"),
  gradient: tool("gradient", { shape: { type: "string", enum: ["linear", "radial"], default: "linear" }, opacity: percent(1) }, "G"),
  bucket: tool("bucket", { tolerance, contiguous: { type: "boolean", default: true }, opacity: percent(1) }, "G"),
  rect: tool("rect", shapeOptions, "U"),
  ellipse: tool("ellipse", shapeOptions, "U"),
  polygon: tool("polygon", { ...shapeOptions, sides: { type: "integer", minimum: 3, maximum: 100, default: 5 } }, "U"),
  line: tool("line", { color: color("#000000"), weight: px(6, 1, 500), strokeStyle }, "U"),
  eyedropper: tool("eyedropper", {}, "I"),
  type: tool("type", {}, "T"),
  hand: tool("hand", {}, "H"),
  zoom: tool("zoom", {}, "Z"),
} as const;

export type PaintToolId = keyof typeof PAINT_TOOLS;

/** A crop's aspect as a ratio (width / height); null: free. `original` is the canvas's (or the photograph's) own. */
export function aspectRatio(aspect: string, original: number): number | null {
  if (aspect === "original") return original;
  const m = /^(\d+):(\d+)$/.exec(aspect);
  return m ? Number(m[1]) / Number(m[2]) : null;
}

/** What a layer's inspector draws for an adjustment or a filter that exists: its operation's fields and their names. */
export interface InspectorForm {
  schema: JsonSchema;
  /** The operation's message root and prefix (`editors.photo.operations.addHsl`): one name per field, panel and inspector. */
  labels: { root: string; prefix: string };
}

/**
 * The inspector of an adjustment or a filter: the same declaration as the operation that adds it (`add<Type>`), less
 * the layer a filter is put on. The names are the photo's, which a painting's layers dock shows too. → null: no
 * operation adds that type (the photo's develop).
 */
export function inspectorForm(type: AdjustmentType | FilterType): InspectorForm | null {
  const operation = PHOTO_OPERATIONS.find((o) => o.id === addId(type));
  if (!operation) return null;
  const { layer: _layer, ...properties } = operation.params.properties ?? {};
  return {
    schema: { ...operation.params, properties, required: (operation.params.required ?? []).filter((f) => f !== "layer") },
    labels: operationMessages(operation),
  };
}

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations):
 *  one entry per document, each with its own agent; the tools are the app's, declared with the painting's. */
export const DECLARED = [
  { operations: PAINT_OPERATIONS, tools: Object.values(PAINT_TOOLS), agent: PAINT_AGENT },
  { operations: PHOTO_OPERATIONS, tools: [], agent: PHOTO_AGENT },
];
