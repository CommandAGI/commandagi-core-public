// PARAMETERS — a 3D document's named numeric values and the FEATURE fields they drive.
//
// A parameter is a named number that drives one or more fields on the document's features, addressed by a
// {@link ParamBinding}: a feature id + a dot-path `field` ("radius", "size.2", "transform.x"). `applyParameters`
// (below) writes each bound value before the rebuild.
//
// This is the 3D document's own mechanism, not the op-graph's: an op graph's parametric values are its
// INPUTS (`@commandagi/document/graph` `inputs.ts`), wired like any other value. Pure — no DOM.
import type { Feature, ThreeDDocument } from "./types";
import { resolveExpressions } from "./expressions";

/** A parameter drives a numeric field on a TARGET, addressed by target id + a dot-path field. */
export interface ParamBinding {
  /** The id of the feature whose field this drives. */
  target: string;
  /** Dot-path to the numeric field within the target (e.g. "radius", "size.2", "transform.x"). */
  field: string;
}

/** A named numeric value that (optionally) drives bound fields. Unbound → inert metadata. */
export interface Parameter {
  name: string;
  value: number;
  /**
   * Its value as arithmetic of other parameters (`width / 2 + 3 mm`; `./expressions.ts`). When set, the value is the
   * expression's, evaluated before every rebuild; `value` holds the last evaluation, for a reader without expressions.
   */
  expression?: string;
  /** Display unit (UI only — "mm", "px", "s", "dB", …). */
  unit?: string;
  /** Human note shown as a tooltip. */
  comment?: string;
  /** Optional UI range/step for the editor input; do not clamp `value` in the model. */
  min?: number;
  max?: number;
  step?: number;
  /** Its tolerance: deviations, an ISO 286 class or basic (`./tolerances.ts`). A fit or a stack-up check names it by its name. */
  tolerance?: import("./tolerances").DimensionTolerance;
  /**
   * Fields this parameter drives. `applyParameters` (below)
   * writes `value` into each before evaluation. Absent → the parameter is inert (valid, just not wired).
   */
  bindings?: ParamBinding[];
}

/** A document's parameters, keyed by {@link Parameter.name} (the name is the stable identity). */
export type ParameterMap = Record<string, Parameter>;

// ── naming a parameter ───────────────────────────────────────────────────────────────────────────────

/**
 * The document's fields a `.3d.tsx` holds in a `<slot name="…">` (`docs/formats.md` § the 3D document's body): every
 * field of `ThreeDDocument` that has neither an element nor an attribute of its own. The SDK's reader refuses a
 * `<slot>` named for the other fields (`NOT_SLOTS`, `sdk/typescript/src/design/threed.ts`). A field added to
 * `ThreeDDocument` holds a slot unless it has an element, so it belongs in this list.
 */
export const SLOT_FIELDS: ReadonlySet<string> = new Set([
  "standardParts",
  "environment",
  "sceneConstraints",
  "assembly",
  "graph",
  "decals",
  "animation",
  "armatures",
  "skins",
  "fabrication",
  "optimization",
  "annotations",
  "dynamics",
  "lighting",
]);

/** A parameter name as the SDK reads it from `<parameter name>`: letters, digits, `_`, `.`, `-`. */
const PARAM_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * Why `name` cannot be a parameter of `doc`, or null. A parameter's name is a node id, and a node id is used once: a
 * document field held in a `<slot>` of that name, a feature or a plane already called it writes a file the SDK
 * refuses ("the id "environment" is both parameter "environment" and the document's environment"). Refused where the
 * parameter is added, so the person hears it before anything is saved.
 */
export function parameterNameProblem(
  doc: { planes?: Record<string, unknown>; features?: Record<string, unknown> },
  name: string,
): string | null {
  if (!name) return "a parameter needs a name";
  if (!PARAM_NAME.test(name))
    return `${JSON.stringify(name)} is not a parameter name: letters, digits, _ and - (and . between them)`;
  if (SLOT_FIELDS.has(name))
    return `the document's own ${name} is written as a <slot name="${name}">, and a parameter's name is used once: choose another name`;
  if (doc.features?.[name]) return `a feature is already called ${JSON.stringify(name)}`;
  if (doc.planes?.[name]) return `a plane is already called ${JSON.stringify(name)}`;
  return null;
}

// ── dot-path field access ─────────────────────────────────────────────────────────────────────────────

/** Read a numeric field at a dot path ("radius", "size.2"); undefined if the path isn't a number. */
export function getFieldPath(obj: any, path: string): number | undefined {
  let cur = obj;
  for (const key of path.split(".")) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return typeof cur === "number" ? cur : undefined;
}

/** Immutably set a numeric field at a dot path, returning a shallow-cloned object (arrays cloned too). */
export function setFieldPath<T>(obj: T, path: string, value: number): T {
  const keys = path.split(".");
  const root: any = Array.isArray(obj) ? [...(obj as any)] : { ...obj };
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    cur[k] = Array.isArray(cur[k]) ? [...cur[k]] : { ...cur[k] };
    cur = cur[k];
  }
  cur[keys[keys.length - 1]!] = value;
  return root;
}

// ── the bound document ───────────────────────────────────────────────────────────────────────────────

/**
 * Return a document whose bound feature fields carry their parameters' current values. A no-op (returns
 * the same doc) when no parameter has bindings, so unparametrized docs pay nothing.
 */
export function applyParameters(doc: ThreeDDocument): ThreeDDocument {
  const params = doc.parameters;
  if (!params) return doc;
  let features = doc.features;
  let cloned = false;
  // A parameter written as an expression drives its fields with the expression's value now.
  const anyExpression = Object.values(params).some((p) => p.expression);
  const values = anyExpression ? resolveExpressions(params).values : null;
  for (const p of Object.values(params)) {
    if (!p.bindings?.length) continue;
    const value = values?.[p.name] ?? p.value;
    for (const b of p.bindings) {
      const f = features[b.target];
      if (!f) continue;
      // A code part's `inputs.<name>` are what its file runs with (3d-design `codeInputsOf`), not a field of what it
      // declared: a host code part's STEP output is a placed file, whose own `inputs` would name another document.
      if (f.declaredBy && f.id === f.declaredBy.id && b.field.startsWith("inputs.")) continue;
      if (!cloned) {
        features = { ...features };
        cloned = true;
      }
      features[b.target] = setFieldPath(f, b.field, value) as Feature;
    }
  }
  return cloned ? { ...doc, features } : doc;
}

/**
 * The document with its expression parameters' `value` set to what their expressions give now (a parameter whose
 * expression fails keeps its value). The same document when nothing changes. The editor commits this, so the file's
 * `value` agrees with its `expression`.
 */
export function evaluatedParameters<D extends { parameters?: Record<string, Parameter> }>(doc: D): D {
  const params = doc.parameters;
  if (!params || !Object.values(params).some((p) => p.expression)) return doc;
  const { values } = resolveExpressions(params);
  let next: Record<string, Parameter> | null = null;
  for (const [name, p] of Object.entries(params))
    if (p.expression && values[name] !== p.value) (next ??= { ...params })[name] = { ...p, value: values[name]! };
  return next ? { ...doc, parameters: next } : doc;
}

/**
 * Return a document whose fields a host code part binds carry the numbers of its last run's JSON outputs
 * (`<code host={{ bind }}>`; 3d-design `ui/model/code-parts.ts`). Its run's values are held on what it declared
 * (`declaredBy.hostRun`), never written. A no-op (the same doc) when no host code part binds anything.
 */
export function applyHostBindings(doc: ThreeDDocument): ThreeDDocument {
  let features = doc.features;
  let cloned = false;
  for (const f of Object.values(doc.features)) {
    const by = f.declaredBy as (NonNullable<Feature["declaredBy"]> & { hostRun?: { json: Record<string, unknown> } }) | undefined;
    if (!by?.host?.bind?.length || !by.hostRun || f.id !== by.id) continue;
    for (const b of by.host.bind) {
      const value = getFieldPath(by.hostRun.json[b.output], b.key);
      const target = features[b.target];
      if (value === undefined || !target) continue;
      if (!cloned) {
        features = { ...features };
        cloned = true;
      }
      features[b.target] = setFieldPath(target, b.field, value) as Feature;
    }
  }
  return cloned ? { ...doc, features } : doc;
}

/**
 * The document as it is built: its parameters' values, then its host code parts' bound numbers, in their fields. Every
 * reader that acts on a field a binding may drive reads this one: the rebuild, and the linking of placed files
 * (`./linked-parts.ts`), which composes a placement into its file's members before any rebuild runs.
 */
export const boundDocument = (doc: ThreeDDocument): ThreeDDocument => applyHostBindings(applyParameters(doc));

// ── resolve ─────────────────────────────────────────────────────────────────────────────────────────


