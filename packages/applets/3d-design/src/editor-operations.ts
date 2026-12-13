/**
 * THE 3D EDITOR'S OWN OPERATIONS: the parameterized verbs that are not one feature, declared once
 * (docs/operations-and-tools.md). Their parameters are the types of `editor-operation-types.ts`. The editor's store
 * performs them through `ThreeDEditorContext`; a host without the editor performs them on the file's document
 * (`editor-operation-document.ts`), where the sketch and its entities are arguments of the agent's tool (the editor's
 * sketch selection), the font is fetched, and the edges of the rebuilt bodies come from a headless kernel.
 *
 * Pure: no React, no kernel.
 */
import { defineOperation, rootSchema, type Operation, type Params, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import schemas from "./editor-operation-types.schemas.json";
import type {
  ChamferAllEdgesOptions,
  EmbossTextOptions,
  FilletAllEdgesOptions,
  SketchCircularPatternOptions,
  SketchGridPatternOptions,
  SketchMoveOptions,
  SaveViewOptions,
  SketchOffsetOptions,
  SketchTextOptions,
  SketchScaleOptions,
  SketchEquationOptions,
  SketchInsertDrawingOptions,
} from "./editor-operation-types";
import type { ThreeDOperationContext } from "./operations";

const TYPES = schemas as unknown as SchemaDocument;
const ROOT = "editors.3d-design";

/**
 * ONE OP PANEL AT A TIME IN A 3D DOCUMENT (`Operation.exclusive`; docs/operations-and-tools.md § the 3D editor). Every
 * 3D operation is in this group. Their forms take what is picked in the one viewport selection, and a feature applied
 * changes the faces and edges another open form picked, so a second panel would hold picks of a body that is gone.
 * Starting an operation ends the one before it, as in Fusion and Onshape.
 */
export const THREED_EXCLUSIVE = "document";

/** What the editor gives its operations: the feature context, and the editor's own work. */
export interface ThreeDEditorContext extends ThreeDOperationContext {
  /** Whether a sketch is being edited. */
  sketchActive(): boolean;
  embossText(p: EmbossTextOptions): Promise<void>;
  filletAllEdges(p: FilletAllEdgesOptions): void | Promise<void>;
  chamferAllEdges(p: ChamferAllEdgesOptions): void | Promise<void>;
  sketchOffset(p: SketchOffsetOptions): void;
  sketchMove(p: SketchMoveOptions): void;
  sketchPattern(p: SketchGridPatternOptions): void;
  sketchCircularPattern(p: SketchCircularPatternOptions): void;
  sketchText(p: SketchTextOptions): Promise<void>;
  sketchScale(p: SketchScaleOptions): void;
  sketchEquation(p: SketchEquationOptions): void;
  /** The equation curve the sketch selection names (its record), for its panel to change; undefined: none. */
  selectedEquation?(): SketchEquationOptions | undefined;
  sketchInsertDrawing(p: SketchInsertDrawingOptions): void;
  /** The name a new saved view starts with ("View 3"; in the editor, in the person's language). */
  nextViewName(): string;
  /** What the viewport's camera rides now (a new saved view keeps it), or undefined: the editor's; an agent's call names it. */
  currentRide?(): SaveViewOptions["ride"];
  saveView(p: SaveViewOptions): void;
}

export type ThreeDEditorOperation = Operation<Params, ThreeDEditorContext, unknown>;

function editorOperation<P extends object>(
  id: string,
  type: string,
  group: string,
  icon: string,
  when: (ctx: ThreeDEditorContext) => boolean,
  run: (p: P, ctx: ThreeDEditorContext) => unknown,
  defaults?: (ctx: ThreeDEditorContext) => Partial<P>,
  form?: false,
): ThreeDEditorOperation {
  return defineOperation<Params, ThreeDEditorContext, unknown>({
    ...(form === false ? { form } : {}),
    id,
    label: `${ROOT}.operations.${id}.label`,
    group,
    icon,
    params: rootSchema(TYPES, type),
    exclusive: THREED_EXCLUSIVE,
    when,
    ...(defaults ? { defaults: (ctx: ThreeDEditorContext) => defaults(ctx) as Params } : {}),
    run: (p, ctx) => run(p as P, ctx),
  });
}

const MODEL = `${ROOT}.toolbar.groups`;
const SKETCH = `${ROOT}.sketchToolbar.groups`;
const sketching = (ctx: ThreeDEditorContext) => ctx.sketchActive();

/** The model's operations, the sketch's (they act on the entities of the sketch being edited that they are given: picked in it, or selected), the view's. */
export const THREED_EDITOR_OPERATIONS: readonly ThreeDEditorOperation[] = [
  editorOperation<EmbossTextOptions>("embossText", "EmbossTextOptions", `${MODEL}.features`, "Type", () => true, (p, ctx) => ctx.embossText(p)),
  editorOperation<FilletAllEdgesOptions>("filletAllEdges", "FilletAllEdgesOptions", `${MODEL}.modify`, "Circle", (ctx) => ctx.hasBodies(), (p, ctx) => ctx.filletAllEdges(p)),
  editorOperation<ChamferAllEdgesOptions>("chamferAllEdges", "ChamferAllEdgesOptions", `${MODEL}.modify`, "Scissors", (ctx) => ctx.hasBodies(), (p, ctx) => ctx.chamferAllEdges(p)),
  editorOperation<SketchOffsetOptions>("sketchOffset", "SketchOffsetOptions", `${SKETCH}.modify`, "MoveUpRight", sketching, (p, ctx) => ctx.sketchOffset(p)),
  editorOperation<SketchMoveOptions>("sketchMove", "SketchMoveOptions", `${SKETCH}.modify`, "Move", sketching, (p, ctx) => ctx.sketchMove(p)),
  editorOperation<SketchGridPatternOptions>("sketchPattern", "SketchGridPatternOptions", `${SKETCH}.modify`, "Grid3x3", sketching, (p, ctx) => ctx.sketchPattern(p)),
  editorOperation<SketchCircularPatternOptions>("sketchCircularPattern", "SketchCircularPatternOptions", `${SKETCH}.modify`, "CircleDot", sketching, (p, ctx) => ctx.sketchCircularPattern(p)),
  editorOperation<SketchTextOptions>("sketchText", "SketchTextOptions", `${SKETCH}.modify`, "Type", (ctx) => ctx.sketchActive(), (p, ctx) => ctx.sketchText(p)),
  editorOperation<SketchScaleOptions>("sketchScale", "SketchScaleOptions", `${SKETCH}.modify`, "Scaling", sketching, (p, ctx) => ctx.sketchScale(p)),
  editorOperation<SketchEquationOptions>("sketchEquation", "SketchEquationOptions", `${SKETCH}.modify`, "SquareFunction", sketching, (p, ctx) => ctx.sketchEquation(p), (ctx) => ctx.selectedEquation?.() ?? {}),
  // No panel: in the editor a file picked is the drawing (its content is no field to type); an agent passes the text.
  editorOperation<SketchInsertDrawingOptions>("sketchInsertDrawing", "SketchInsertDrawingOptions", `${SKETCH}.modify`, "FileInput", sketching, (p, ctx) => ctx.sketchInsertDrawing(p), undefined, false),
  editorOperation<SaveViewOptions>("saveView", "SaveViewOptions", `${ROOT}.viewCube.viewsButton`, "Bookmark", () => true, (p, ctx) => ctx.saveView(p), (ctx) => {
    const ride = ctx.currentRide?.();
    return { name: ctx.nextViewName(), ...(ride ? { ride } : {}) };
  }),
];

/** The sketch's own operations: offered while a sketch is being edited, and only then. */
export const SKETCH_OPERATION_IDS: ReadonlySet<string> = new Set(["sketchOffset", "sketchMove", "sketchPattern", "sketchCircularPattern", "sketchText", "sketchScale", "sketchEquation", "sketchInsertDrawing"]);

/** The operations of the view: offered while modelling and while sketching. */
export const VIEW_OPERATION_IDS: ReadonlySet<string> = new Set(["saveView"]);

export const threeDEditorOperation = (id: string): ThreeDEditorOperation | undefined => THREED_EDITOR_OPERATIONS.find((op) => op.id === id);
