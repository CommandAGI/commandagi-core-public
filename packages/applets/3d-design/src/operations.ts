/**
 * THE 3D APP'S OPERATIONS: one per feature type, declared once (docs/operations-and-tools.md).
 *
 * A feature operation writes one element into the part's code: `<extrude profile={…} distance={10} … />`. The SDK's
 * `commandagi/design` reads that element's attributes as the feature's fields, by the same name, and those fields are
 * declared once, as the `Feature` types of `@commandagi/3d-core/types`. Their JSON Schema is generated from those
 * types (the SDK's `THREED_SCHEMA`, scripts/workbench/schemas.mjs), so the op panel's form, the agent tool
 * (`threed_add_<type>`, tools.ts) and the Worker's handler read the fields the SDK writes, and nothing restates them.
 *
 * `form: false`: a mode of the editor authors that feature (a sketch, a mesh, a trace), so it has no op panel; an agent
 * still adds it through its tool.
 *
 * Pure: no React, no kernel. The api Worker runs these operations on a document (`applyThreeDOperation`); the editor
 * runs them on its store through its own context.
 */
import { PANEL_FORMS } from "./panel-forms";
import { defineOperation, defineTool, messageIn, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import { addFeature } from "@commandagi/3d-core/document";
import { bodyStateAt } from "@commandagi/3d-core/feature-graph";
import { newId } from "@commandagi/3d-core/ids";
import type { Feature, FeatureType, ThreeDDocument } from "@commandagi/3d-core/types";
import en from "../messages/en/editors.3d-design.json";
import { SKETCH_OPERATION_IDS, THREED_EDITOR_OPERATIONS, THREED_EXCLUSIVE } from "./editor-operations";

const FEATURES: SchemaDocument = THREED_SCHEMA;

/** A feature as an operation adds it: its type and fields; the place it is added gives its id and name. */
export type FeatureDraft = { type: FeatureType } & Params;

/** What a 3D operation needs from where it runs: the editor's store, or a document in the Worker. */
export interface ThreeDOperationContext {
  /** Add the feature to the part; → its id. */
  addFeature(feature: FeatureDraft): string;
  /** Whether the part has a body yet (a first solid is a new body; a later one adds to the others). */
  hasBodies(): boolean;
  /**
   * Draw what adding the feature would make, as a preview, without changing the part (the editor's live preview
   * before Apply); → when it is drawn. Absent where nothing is drawn (a Worker, an agent's call).
   */
  previewFeature?(feature: FeatureDraft): Promise<unknown>;
}

export type ThreeDOperation = Operation<Params, ThreeDOperationContext, string>;

/** FeatureBase's fields: the place an operation adds the feature at decides them, not its params. */
const PLACED = ["type", "id", "name", "suppressed", "error", "consumes", "declaredBy"];

/** FeatureBase's fields a person sets on a feature that exists: the inspector's own, in every feature's schema. */
const INSPECTED = ["name", "suppressed"];

type Group = "create" | "modify" | "features" | "primitives" | "pattern" | "sheetMetal" | "weldment" | "surface";
/**
 * Each feature type's place in the editor: its group (the toolbar's), its icon (lucide), or no form. `inspect`: the
 * fields of a feature a mode authors that its inspector edits (the others are the mode's: a trace's points).
 */
const PRESENTATION: Record<FeatureType, { group?: Group; icon?: string; form?: false; inspect?: readonly string[] }> = {
  extrude: { group: "create", icon: "Box" },
  revolve: { group: "create", icon: "RotateCw" },
  sweep: { group: "features", icon: "Spline" },
  curve: { group: "features", icon: "Spline" },
  rod: { group: "features", icon: "Cable" },
  loft: { group: "features", icon: "Layers" },
  coil: { group: "features", icon: "RotateCw" },
  rib: { group: "features", icon: "Frame" },
  fillet: { group: "modify", icon: "Circle" },
  chamfer: { group: "modify", icon: "Scissors" },
  shell: { group: "modify", icon: "Slice" },
  draft: { group: "features", icon: "TriangleRight" },
  hole: { group: "features", icon: "CircleDashed" },
  thread: { group: "features", icon: "Bolt" },
  dome: { group: "features", icon: "Circle" },
  datumPlane: { group: "features", icon: "SquareDashed" },
  datumAxis: { group: "features", icon: "Slash" },
  datumPoint: { group: "features", icon: "Crosshair" },
  offsetFaces: { group: "modify", icon: "Move3d" },
  thicken: { group: "modify", icon: "Layers" },
  trimSurface: { group: "surface", icon: "Scissors" },
  untrimSurface: { group: "surface", icon: "SquareDashed" },
  extendSurface: { group: "surface", icon: "MoveUpRight" },
  stitch: { group: "surface", icon: "Combine" },
  replaceFace: { group: "surface", icon: "Replace" },
  offsetSurface: { group: "surface", icon: "Copy" },
  deleteFace: { group: "modify", icon: "Eraser" },
  fullRound: { group: "modify", icon: "Circle" },
  split: { group: "modify", icon: "SplitSquareHorizontal" },
  scale: { group: "modify", icon: "Maximize" },
  combine: { group: "modify", icon: "Shapes" },
  transform: { group: "modify", icon: "Move3d" },
  copyBody: { group: "modify", icon: "Copy" },
  sheetMetal: { group: "sheetMetal", icon: "Ruler" },
  sheetCorner: { group: "sheetMetal", icon: "SquareDashed" },
  sheetConvert: { group: "sheetMetal", icon: "Box" },
  sheetRefold: { group: "sheetMetal", icon: "FoldVertical" },
  sheetBase: { group: "sheetMetal", icon: "Square" },
  sheetFlange: { group: "sheetMetal", icon: "CornerDownRight" },
  sheetHem: { group: "sheetMetal", icon: "Undo2" },
  sheetFold: { group: "sheetMetal", icon: "FoldVertical" },
  sheetForm: { group: "sheetMetal", icon: "Waves" },
  unfold: { group: "sheetMetal", icon: "Frame" },
  frameMember: { group: "weldment", icon: "Construction" },
  endCap: { group: "weldment", icon: "SquareStack" },
  linearPattern: { group: "pattern", icon: "Grid3x3" },
  circularPattern: { group: "pattern", icon: "CircleDot" },
  pathPattern: { group: "pattern", icon: "Spline" },
  mirror: { group: "pattern", icon: "FlipHorizontal2" },
  box: { group: "primitives", icon: "Box" },
  cylinder: { group: "primitives", icon: "Cylinder" },
  sphere: { group: "primitives", icon: "Circle" },
  cone: { group: "primitives", icon: "Cone" },
  makeHuman: { group: "primitives", icon: "PersonStanding" },
  sketch: { form: false },
  code: { form: false },
  import: { form: false },
  externalPart: { form: false },
  wrapText: { form: false, inspect: ["depth", "mode"] },
  subdivBody: { form: false },
  meshBody: { form: false },
  meshModifier: { form: false },
  generate: { form: false },
  pointCloud: { form: false },
  gaussianSplat: { form: false },
  molecule: { form: false },
  skeleton: { form: false },
  volume: { form: false },
  graph: { form: false },
  pcbTrace: { form: false, inspect: ["rule", "bias", "width"] },
  generateVia: { form: false, inspect: ["drillMm", "padDiameterMm"] },
  platedHole: { form: false, inspect: ["drillMm", "padDiameterMm"] },
  copperPour: { form: false },
};

const ROOT = "editors.3d-design";

function featureOperation(type: FeatureType): ThreeDOperation {
  const shown = PRESENTATION[type];
  const params = rootSchema(FEATURES, type, { omit: PLACED });
  // A solid that combines with others is a new body when it is the first one; the schema's default says "new".
  const combines = (params.properties?.operation?.$ref ?? "").endsWith("/BooleanMode") && params.properties?.operation?.default === "new";
  return defineOperation<Params, ThreeDOperationContext, string>({
    id: type,
    label: `${ROOT}.operations.${type}.label`,
    ...(shown.group ? { group: `${ROOT}.toolbar.groups.${shown.group}` } : {}),
    ...(shown.icon ? { icon: shown.icon } : {}),
    ...(shown.form === false ? { form: false } : {}),
    exclusive: THREED_EXCLUSIVE,
    params,
    ...(combines ? { defaults: (ctx: ThreeDOperationContext) => ({ operation: ctx.hasBodies() ? "add" : "new" }) } : {}),
    // THE LIVE PREVIEW: the panel's values built as they change, at the next frame, and drawn before Apply.
    preview: (p, ctx) => ctx.previewFeature?.({ ...p, type }),
    previewAfter: "frame",
    run: (p, ctx) => ctx.addFeature({ ...p, type }),
  });
}

/** Every feature type of the 3D document, as an operation, in the order of `Feature`. */
export const THREED_OPERATIONS: readonly ThreeDOperation[] = Object.keys(FEATURES.roots).map((type) => featureOperation(type as FeatureType));

export const threeDOperation = (id: string): ThreeDOperation | undefined => THREED_OPERATIONS.find((op) => op.id === id);

/** What the inspector of a selected feature draws (LiveSchemaForm), each from the feature's one schema. */
export interface FeatureInspector {
  /** Its name and whether it is suppressed: `<ROOT>.inspector.params.<field>`. */
  base: JsonSchema;
  /** The fields its operation's panel sets, or the `inspect` fields of a feature a mode authors; null: none. */
  params: JsonSchema | null;
  /** The message prefix of `params`: the operation's, so a field has one name in the panel and in the inspector. */
  prefix: string;
}

export const INSPECTOR_PREFIX = `${ROOT}.inspector`;

const only = (schema: JsonSchema, fields: readonly string[]): JsonSchema => ({
  ...schema,
  properties: Object.fromEntries(fields.flatMap((f) => (schema.properties?.[f] ? [[f, schema.properties[f]!]] : []))),
  required: (schema.required ?? []).filter((f) => fields.includes(f)),
});

const inspectors = new Map<string, FeatureInspector>();

/** The inspector of a feature type: the same declaration as the operation that adds it. */
export function featureInspector(type: FeatureType): FeatureInspector | undefined {
  const op = threeDOperation(type);
  if (!op) return undefined;
  let made = inspectors.get(type);
  if (!made) {
    const inspect = PRESENTATION[type].inspect;
    made = {
      base: only(rootSchema(FEATURES, type), INSPECTED),
      params: op.form !== false ? op.params : inspect ? only(op.params, inspect) : null,
      prefix: `${ROOT}.operations.${type}`,
    };
    inspectors.set(type, made);
  }
  return made;
}

/**
 * A mesh modifier's own fields by its kind (the variant of `MeshModifierSpec` in the feature's `modifier`), for its
 * inspector; they are named `<ROOT>.operations.meshModifier.params.<field>`.
 */
export function meshModifierParams(kind: string): JsonSchema | null {
  const variant = (FEATURES.$defs.MeshModifierSpec?.anyOf ?? []).find((v) => v.properties?.kind?.const === kind);
  if (!variant) return null;
  return only(variant, Object.keys(variant.properties ?? {}).filter((f) => f !== "kind"));
}

/** The forms with no operation's panel behind them: each feature's inspector, a mesh modifier's fields, the panels'. */
const THREED_FORMS = [
  ...PANEL_FORMS,
  ...Object.keys(FEATURES.roots).flatMap((type) => {
    const inspector = featureInspector(type as FeatureType)!;
    return [
      { schema: inspector.base, labels: { root: ROOT, prefix: INSPECTOR_PREFIX, fields: "params" } },
      ...(inspector.params ? [{ schema: inspector.params, labels: { root: ROOT, prefix: inspector.prefix, fields: "params" } }] : []),
    ];
  }),
  ...(FEATURES.$defs.MeshModifierSpec?.anyOf ?? []).map((variant) => ({
    schema: meshModifierParams(variant.properties?.kind?.const as string)!,
    labels: { root: ROOT, prefix: `${ROOT}.operations.meshModifier`, fields: "params" },
  })),
];

/** A new feature's name in the feature list: its operation's English name ("Extrude"), as the file keeps it. */
export const featureName = (type: string): string => messageIn(en as unknown as MessageTreeLike, ROOT, `${ROOT}.operations.${type}.label`) ?? type;

/** How an agent adds a feature: `threed_add_<type> { fileId, at?, feature: { id?, name?, …its fields } }`. */
export const THREED_AGENT: AgentSurface = {
  prefix: "threed_add",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: {
      fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
      at: { type: "integer", minimum: 0, description: "Where the feature goes in the feature list (default: the end)" },
    },
    required: ["fileId"],
  },
  nest: {
    key: "feature",
    extra: {
      id: { type: "string", pattern: "^[A-Za-z0-9_.-]+$", description: "The feature's id (default: a new one); later features and parameter bindings name it" },
      name: { type: "string", description: "The feature's name in the feature list (default: its type)" },
    },
  },
  note: "The feature is written into the file's code as its element. No geometry is rebuilt on the server: the 3D kernel rebuilds the solid when the file is opened. Returns the feature's id.",
};

const corner = (distance: number): JsonSchema => ({ type: "number", "x-unit": "mm", minimum: 0.01, "x-step": 0.5, default: distance });
const noOptions: JsonSchema = { type: "object", properties: {} };

/**
 * The sketch's drawing tools, in the order of the sketch ribbon; `sketchTool` is the store's name of each. Three have
 * options of their own (the polygon's sides, the corner tools' distances); the others show no options bar. The
 * shortcut keys are a sketcher's: S, L, R, C, A.
 */
/** A sketch tool's ways to draw (its variants), the first the default: model/sketch/variants.ts draws them. */
const modeOption = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values], default: values[0], "x-widget": "segmented" });
const modes = (values: readonly string[]): JsonSchema => ({ type: "object", properties: { mode: modeOption(values) } });

export const SKETCH_TOOLS = (
  [
    ["select", "MousePointer2", "S", noOptions],
    ["line", "Minus", "L", noOptions],
    ["rectangle", "Square", "R", modes(["corner", "center", "threePoint"])],
    ["circle", "Circle", "C", modes(["center", "twoPoint", "threePoint", "twoTangent", "threeTangent"])],
    ["arc", "Spline", "A", modes(["center", "tangent"])],
    ["arc3", "Triangle", undefined, noOptions],
    ["ellipse", "Egg", undefined, modes(["full", "arc"])],
    ["polygon", "Hexagon", undefined, { type: "object", properties: { sides: { type: "integer", minimum: 3, maximum: 64, default: 6 }, mode: modeOption(["inscribed", "circumscribed", "edge"]) } }],
    ["slot", "Pill", undefined, modes(["centerToCenter", "overall", "centerPoint", "threePointArc", "centerPointArc"])],
    ["spline", "Pencil", undefined, modes(["fit", "controlPoints"])],
    // A conic's shape: 0.5 a parabola, less an ellipse's arc, more a hyperbola's.
    ["conic", "Rainbow", undefined, { type: "object", properties: { rho: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1, "x-step": 0.05, default: 0.5 } } }],
    ["trim", "Scissors", undefined, noOptions],
    ["extend", "MoveUpRight", undefined, noOptions],
    ["split", "SplitSquareHorizontal", undefined, noOptions],
    ["break", "Unlink2", undefined, noOptions],
    ["divide", "Split", undefined, { type: "object", properties: { count: { type: "integer", minimum: 2, maximum: 100, default: 4 } } }],
    ["blend", "Merge", undefined, noOptions],
    ["fillet", "CornerUpLeft", undefined, { type: "object", properties: { radius: corner(5) } }],
    [
      "chamfer",
      "Slice",
      undefined,
      {
        type: "object",
        properties: {
          mode: modeOption(["equal", "twoDistances", "distanceAngle"]),
          distance: corner(5),
          distance2: { ...corner(5), "x-showIf": { mode: "twoDistances" } },
          angle: { type: "number", "x-unit": "rad", exclusiveMinimum: 0, exclusiveMaximum: Math.PI, "x-step": Math.PI / 36, default: Math.PI / 4, "x-showIf": { mode: "distanceAngle" } },
        },
      },
    ],
    // The smart dimension decides from the picks; the others are an ordinate from a datum, a line's angle to the x
    // axis and a chamfer's distance (model/sketch/dimension-pick.ts).
    ["dimension", "Ruler", undefined, modes(["smart", "ordinate", "angleToAxis", "chamfer"])],
    // Text placed by a click: its baseline starts there (the Text operation places it by coordinates).
    [
      "text",
      "Type",
      undefined,
      {
        type: "object",
        properties: {
          text: { type: "string", default: "Text" },
          // A bundled face's id, or a font file in the design's folder (ui/sketchFonts.ts lists them and adds one).
          font: { type: "string", pattern: "\\S", default: "liberation-sans", "x-widget": "select" },
          size: { type: "number", "x-unit": "mm", exclusiveMinimum: 0, "x-step": 1, default: 10 },
          angle: { type: "number", "x-unit": "rad", "x-step": Math.PI / 36, default: 0 },
        },
      },
    ],
  ] as const satisfies readonly (readonly [string, string, string | undefined, JsonSchema])[]
).map(([sketchTool, icon, shortcut, options]) => ({
  ...defineTool({ app: "3d", id: `sketch-${sketchTool}`, label: `${ROOT}.tools.sketch-${sketchTool}.label`, icon, ...(shortcut ? { shortcut } : {}), options }),
  sketchTool,
}));

const VOLUME_OPTIONS: Record<string, JsonSchema> = {
  render: { type: "string", enum: ["slices", "iso"], default: "slices", "x-widget": "segmented", "x-document": true },
  iso: { type: "number", minimum: 0, maximum: 1, "x-step": 0.02, default: 0.5, "x-document": true, "x-showIf": { render: "iso" } },
};

/**
 * The 3D editor's modal tools: their options are settings.json keys `3d.tools.<tool>.<option>`, but for an option of
 * the open document (`x-document`: the selected volume's display).
 */
export const THREED_TOOLS = [
  defineTool({
    app: "3d",
    id: "sculpt",
    label: `${ROOT}.tools.sculpt.label`,
    icon: "Brush",
    options: {
      type: "object",
      properties: {
        brush: { type: "string", enum: ["grab", "draw", "smooth", "inflate", "pinch", "flatten"], default: "grab", "x-widget": "segmented" },
        radius: { type: "number", "x-unit": "mm", minimum: 2, maximum: 120, "x-step": 1, default: 12 },
        // Stored as a fraction; shown as a percent.
        strength: { type: "number", "x-unit": "%", minimum: 0.05, maximum: 1, "x-step": 0.05, default: 0.5 },
        invert: { type: "boolean", default: false },
      },
    },
  }),
  defineTool({
    app: "3d",
    id: "paint",
    label: `${ROOT}.tools.paint.label`,
    icon: "Paintbrush",
    options: {
      type: "object",
      properties: {
        tool: { type: "string", enum: ["move", "brush", "line", "rect", "ellipse", "text", "sticker", "eraser"], default: "brush", "x-widget": "segmented" },
        color: { type: "string", "x-widget": "color", pattern: "^#[0-9a-fA-F]{6}$", default: "#e23b3b", "x-showIf": { tool: ["brush", "line", "rect", "ellipse", "text"] } },
        // A fraction of the texture's width; people read it as a percent.
        width: { type: "number", "x-unit": "%", minimum: 0.002, maximum: 0.06, "x-step": 0.001, default: 0.01, "x-showIf": { tool: ["brush", "line", "rect", "ellipse", "text", "eraser"] } },
        fill: { type: "boolean", default: false, "x-showIf": { tool: ["rect", "ellipse"] } },
        text: { type: "string", default: "Label", "x-showIf": { tool: "text" } },
      },
    },
  }),
  // How the selected volume is shown. Both options are fields of that `<volume>` in the file (`x-document`), not
  // settings: the strip writes them into the document.
  defineTool({
    app: "3d",
    id: "volume",
    label: `${ROOT}.tools.volume.label`,
    icon: "Boxes",
    options: { type: "object", properties: VOLUME_OPTIONS },
  }),
  ...SKETCH_TOOLS,
];

export const SCULPT_TOOL = THREED_TOOLS[0]!;
export const PAINT_TOOL = THREED_TOOLS[1]!;
export const VOLUME_TOOL = THREED_TOOLS[2]!;

const FILE = THREED_AGENT.target.properties.fileId!;
const SKETCH: JsonSchema = { type: "string", description: "The id of the sketch feature whose geometry it edits, as the file's code names it" };
const editorAgent = (properties: Record<string, JsonSchema>, note: string): AgentSurface => ({
  prefix: "threed",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: { properties: { fileId: FILE, ...properties }, required: ["fileId", ...Object.keys(properties)] },
  note,
});

/**
 * How an agent runs the editor's own operations (editor-operations.ts): `threed_emboss_text { fileId, …its fields }`,
 * `threed_fillet_all_edges`, `threed_chamfer_all_edges`. The two over every edge rebuild the part in a headless kernel.
 */
export const THREED_MODEL_AGENT = editorAgent({}, "The features it makes are written into the file's code as their elements.");
/**
 * `threed_sketch_text { fileId, sketch, text, size }`, `threed_sketch_offset { fileId, sketch, entities, distance }`: the sketch is an
 * argument (in the editor: the one being edited); the entities are a field of the operation (`@pick sketchEntities`).
 */
export const THREED_SKETCH_AGENT = editorAgent({ sketch: SKETCH }, "The sketch's new geometry is written into the file's code.");

/** The agent surface of one of the editor's own operations. */
export const threeDEditorAgent = (id: string): AgentSurface =>
  SKETCH_OPERATION_IDS.has(id) ? THREED_SKETCH_AGENT : THREED_MODEL_AGENT;

/**
 * What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations): the
 * feature operations and the tools, then the editor's own operations (editor-operations.ts) by their agent surface.
 */
export const DECLARED = [
  { operations: THREED_OPERATIONS, tools: THREED_TOOLS, forms: THREED_FORMS, agent: THREED_AGENT },
  ...[THREED_MODEL_AGENT, THREED_SKETCH_AGENT].map((agent) => ({
    operations: THREED_EDITOR_OPERATIONS.filter((op) => threeDEditorAgent(op.id) === agent),
    tools: [],
    agent,
  })),
];

/**
 * Run a 3D operation on a document: its feature is added with the id and name asked for (else a new id and its
 * type), at `at` in the feature list. A feature that reads the bodies before it records them (`addFeature`).
 */
export function applyThreeDOperation(
  doc: ThreeDDocument,
  op: ThreeDOperation,
  params: Params,
  place: { id?: string; name?: string; at?: number } = {},
): { doc: ThreeDDocument; id: string } {
  let next = doc;
  const id = op.run(params, {
    hasBodies: () => bodyStateAt(next).length > 0,
    addFeature: (draft) => {
      const fid = place.id ?? newId("feat");
      if (next.features[fid]) throw new Error(`the part already has a feature ${fid}`);
      next = addFeature(next, { ...draft, id: fid, name: place.name ?? draft.type } as Feature, place.at);
      return fid;
    },
  });
  return { doc: next, id };
}
