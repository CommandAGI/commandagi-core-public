/**
 * THE DRAW EDITOR'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md § draw).
 *
 * An operation's parameters are the options type of the module that performs it (`operate.ts`: `OffsetPathOptions`,
 * `SimplifyOptions`, `DistributeOptions`, `AlignOptions`, `InsertDrawingOptions`, `ExportOptions`); their JSON Schema is generated from those types
 * (`operate.schemas.json`, scripts/workbench/schemas.mjs). The op panel's form, the palette entry, the agent tool
 * (`draw_<id>`, tools.ts) and the Worker's handler all read this declaration.
 *
 * Pure: no React, no DOM. The api Worker runs an operation on the drawing it loaded; the editor runs it on its store.
 */
import { defineOperation, defineTool, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type Params, type SchemaDocument, type Tool } from "@commandagi/appkit-ui/operations/define";
import schemas from "./operate.schemas.json";
import {
  alignOf,
  distributeOf,
  insertDrawingOf,
  offsetPathOf,
  simplifyOf,
  type AlignOptions,
  type DistributeOptions,
  type DrawOperationContext,
  type ExportOptions,
  type InsertDrawingOptions,
  type OffsetPathOptions,
  type SimplifyOptions,
} from "./operate.js";
import { BRUSH_LIBRARY } from "./ui/brush.js";
import { SKETCH_SUB_TOOLS } from "./ui/modes.js";
import type { SketchToolId } from "./ui/sketchTools.js";
import en from "../messages/en/editors.draw.json";

export type { DrawOperationContext } from "./operate.js";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.draw";

export type DrawOperation = Operation<Params, DrawOperationContext, unknown>;

const group = (g: "object" | "file") => `${ROOT}.commands.groups.${g}`;
const options = (name: string) => rootSchema(OPTIONS, name);

function op<P extends object>(o: Omit<Operation<P, DrawOperationContext, unknown>, "label">): DrawOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as DrawOperation;
}

const PATH_TYPES = new Set(["rect", "ellipse", "polygon", "path", "group"]);
const selectedOf = (ctx: DrawOperationContext, types?: ReadonlySet<string>) => {
  const g = ctx.graph();
  return ctx.selection().filter((id) => !types || types.has(g.nodes[id]?.type ?? ""));
};

export const DRAW_OPERATIONS: readonly DrawOperation[] = [
  op<OffsetPathOptions>({
    id: "offsetPath",
    icon: "offsetPath",
    group: group("object"),
    params: options("OffsetPathOptions"),
    when: (ctx) => selectedOf(ctx, PATH_TYPES).length === 1,
    run: (p, ctx) => offsetPathOf(ctx, p),
  }),
  op<SimplifyOptions>({
    id: "simplify",
    icon: "simplify",
    group: group("object"),
    params: options("SimplifyOptions"),
    when: (ctx) => selectedOf(ctx, new Set(["path"])).length === 1,
    run: (p, ctx) => simplifyOf(ctx, p),
  }),
  op<DistributeOptions>({
    id: "distribute",
    icon: "distributeH",
    group: group("object"),
    params: options("DistributeOptions"),
    when: (ctx) => ctx.selection().length > 2,
    run: (p, ctx) => distributeOf(ctx, p),
  }),
  // Properties' six align buttons run this with one click (the edge they name, the rest as below); its panel adds
  // what they align to.
  op<AlignOptions>({
    id: "align",
    icon: "alignLeft",
    group: group("object"),
    params: options("AlignOptions"),
    when: (ctx) => ctx.selection().length > 0,
    run: (p, ctx) => alignOf(ctx, p),
  }),
  op<InsertDrawingOptions>({
    id: "insertDrawing",
    icon: "layers",
    group: group("file"),
    params: options("InsertDrawingOptions"),
    run: (p, ctx) => insertDrawingOf(ctx, p),
  }),
  op<ExportOptions>({
    id: "export",
    icon: "export",
    group: group("file"),
    readOnly: true,
    params: options("ExportOptions"),
    defaults: (ctx) => ({ page: ctx.activePage() + 1 }),
    run: (p, ctx) => ctx.exportPages(p),
  }),
];

export const drawOperation = (id: string): DrawOperation | undefined => DRAW_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a drawing's operation: `draw_<id> { fileId, …its params }`. */
export const DRAW_AGENT: AgentSurface = {
  prefix: "draw",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the .draw.tsx file" } },
    required: ["fileId"],
  },
  note: "Node ids are draw_list_nodes'. An operation that changes the drawing writes its code back.",
};

const tool = <O extends object>(id: string, properties: Record<string, object>) =>
  defineTool<O>({ app: "draw", id, label: `${ROOT}.tools.${id}.label`, options: { type: "object", properties } });

// The draw editor's modal tools that have options: settings.json keys `draw.tools.<tool>.<option>`. Where each sits in
// the rail and its key are `ui/modes.ts`'s (the rail offers every tool, with options or not).
export const POLYGON_TOOL = tool<{ sides: number }>("polygon", {
  sides: { type: "integer", minimum: 3, maximum: 64, default: 6 },
});
export const STAR_TOOL = tool<{ points: number; innerRadius: number }>("star", {
  points: { type: "integer", minimum: 3, maximum: 64, default: 5 },
  // The valleys' distance from the centre as a share of the tips'.
  innerRadius: { type: "number", minimum: 0.05, maximum: 0.95, "x-unit": "%", "x-step": 0.01, default: 0.5 },
});
export const PAINTBRUSH_TOOL = tool<{ brush: string; size: number }>("paintbrush", {
  brush: { type: "string", enum: BRUSH_LIBRARY.map((b) => b.id), "x-widget": "select", default: BRUSH_LIBRARY[0]!.id },
  size: { type: "integer", minimum: 1, maximum: 400, "x-unit": "px", default: 12 },
});
export const ERASER_TOOL = tool<{ size: number }>("eraser", {
  size: { type: "integer", minimum: 1, maximum: 400, "x-unit": "px", default: 16 },
});
export const SKETCH_TOOL = tool<{ shape: SketchToolId }>("sketch", {
  shape: { type: "string", enum: SKETCH_SUB_TOOLS.map((s) => s.id), "x-widget": "select", default: "line" },
});
// The name must exist before the click that places it: an empty name would join every unnamed net on the sheet.
export const NETLABEL_TOOL = tool<{ name: string }>("netlabel", {
  name: { type: "string", default: "" },
});

export const DRAW_TOOLS: readonly Tool<any>[] = [POLYGON_TOOL, STAR_TOOL, PAINTBRUSH_TOOL, ERASER_TOOL, SKETCH_TOOL, NETLABEL_TOOL];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: DRAW_OPERATIONS, tools: DRAW_TOOLS, agent: DRAW_AGENT };
