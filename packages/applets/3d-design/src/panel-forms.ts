/**
 * THE 3D PANELS' OWN FORMS: what each panel mounts (LiveSchemaForm) with no operation behind it, each a part of the
 * document's schema and the labels it reads. Pure, so `DECLARED` names them and check-catalog-freshness counts exactly
 * the message keys they read.
 */
import { LOGISTICS_KINDS } from "@commandagi/world/logistics.js";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import type { JsonSchema, SchemaLabels } from "@commandagi/appkit-ui/operations/define";
import type { DesignCheck } from "@commandagi/3d-core/check-elements";

export const ROOT = "editors.3d-design";
const DEFS = THREED_SCHEMA.$defs;

export const ENGINEERING_PREFIX = `${ROOT}.engineeringPanel`;
export const ENGINEERING_LABELS: SchemaLabels = { root: ROOT, prefix: ENGINEERING_PREFIX, fields: "params" };

/**
 * `PartEngineering` as the panel shows it, so a field another change adds to the vocabulary (a logistics facet)
 * shows here with no edit of this panel. The grade is left to the panel's own row (a row of a materials table, not
 * free text), and every other field is the kit's: a field that is an object of its own (a mass, how it is made) is the
 * form's group widget, and one that is a record of names (a process's parameters) is its record widget.
 */
export function engineeringSchema(): JsonSchema {
  const own = DEFS.PartEngineering!;
  return {
    ...own,
    properties: Object.fromEntries(Object.entries(own.properties ?? {}).filter(([field]) => field !== "material")),
    required: [],
    $defs: DEFS,
  };
}

const DRAWINGS_PREFIX = `${ROOT}.drawingsPanel`;
export const DRAWING_SHEET_LABELS: SchemaLabels = { root: ROOT, prefix: DRAWINGS_PREFIX, fields: "params" };
export const DRAWING_TITLE_LABELS: SchemaLabels = { root: ROOT, prefix: DRAWINGS_PREFIX, fields: "items.title" };
const SHEET_FIELDS = ["name", "size", "scale", "projection", "hiddenLines", "holeCallouts", "overallDimensions", "partsList"];
export const SHEET_SCHEMA: JsonSchema = {
  type: "object",
  properties: Object.fromEntries(SHEET_FIELDS.map((f) => [f, DEFS.DrawingSheet!.properties![f]!])),
  required: [],
  $defs: DEFS,
};
export const TITLE_SCHEMA: JsonSchema = { ...DEFS.DrawingTitle!, required: [], $defs: DEFS };

const DECLARED_CHECK = `${ROOT}.checksPanel.declared`;
export const CHECK_LIMITS_LABELS: SchemaLabels = { root: ROOT, prefix: DECLARED_CHECK, fields: "params" };
export const CHECK_OPTIONS_LABELS: SchemaLabels = { root: ROOT, prefix: DECLARED_CHECK, fields: "options" };
const CHECK_SCHEMA = DEFS.DesignCheck!;

/**
 * The geometric kinds the checks function runs, and the limits each reads (docs/formats.md § design checks). A
 * manufacturability kind reads a device definition's process limits and, to mill, the setup's tools: its `options`.
 */
const GEOMETRIC_KINDS: Record<string, { limits: readonly (keyof DesignCheck)[]; options?: readonly ("device" | "tools")[] }> = {
  interference: { limits: ["minVolume"] },
  clearance: { limits: ["min"] },
  holes: { limits: ["maxRadius"] },
  fasteners: { limits: [] },
  edges: { limits: ["angle", "breakWidth"] },
  symmetry: { limits: ["plane", "tolerance"] },
  printability: { limits: [], options: ["device"] },
  mill: { limits: [], options: ["device", "tools"] },
};

/**
 * Every kind a 3D design declares here: the geometric ones, then a logistics kind (docs/formats.md § logistics), which
 * reads the document's parts and their own data, not its geometry, so it has no limit of its own. A logistics kind's
 * `options` (a cost check's quantities and target) are its code's.
 */
export const CHECK_KINDS: typeof GEOMETRIC_KINDS = {
  ...GEOMETRIC_KINDS,
  ...Object.fromEntries(LOGISTICS_KINDS.map((kind) => [kind, { limits: [] }])),
};

/** The fields of one kind's check the form shows: its limits, then its severity and the bodies it reads. */
export function kindSchema(kind: string): JsonSchema {
  const fields = [...(CHECK_KINDS[kind]?.limits ?? []), "severity", "bodies"];
  return { type: "object", properties: Object.fromEntries(fields.map((f) => [f, CHECK_SCHEMA.properties![f]!])), required: [] };
}

/** A manufacturability check's options: the device definition by its ref, and the tools of a mill's setup. */
export const OPTIONS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    device: { type: "string", description: "A device definition by its ref: its process limits are the check's." },
    tools: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, "x-unit": "mm", description: "The setup's tool diameters (the smallest makes the corners)." },
  },
  required: [],
};

export const PANEL_FORMS: readonly { schema: JsonSchema; labels: SchemaLabels }[] = [
  { schema: engineeringSchema(), labels: ENGINEERING_LABELS },
  { schema: SHEET_SCHEMA, labels: DRAWING_SHEET_LABELS },
  { schema: TITLE_SCHEMA, labels: DRAWING_TITLE_LABELS },
  ...Object.keys(CHECK_KINDS).map((kind) => ({ schema: kindSchema(kind), labels: CHECK_LIMITS_LABELS })),
  { schema: OPTIONS_SCHEMA, labels: CHECK_OPTIONS_LABELS },
];
