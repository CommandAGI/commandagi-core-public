/**
 * The JSON Schema subset an operation's params and a tool's options are written in, and the reads the form, the app
 * tool and the handler share. Pure: no React, no DOM, so the api Worker and the build read it too.
 *
 * The keywords: type (string, number, integer, boolean, array, object, null), enum, const, pattern, properties, required,
 * additionalProperties, items, prefixItems, minItems, maxItems, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
 * anyOf, oneOf, $ref (to `#/$defs/<name>`), $defs, default, description; and the form's own: x-unit, x-pick, x-widget,
 * x-step, x-showIf, x-required, x-suggest, x-document (docs/operations-and-tools.md § the schema).
 */

import { reachedDefs, refName, resolve, type Defs, type JsonSchema as SdkSchema, type SchemaDocument, type SchemaType } from "commandagi/src/design/schema";

export { reachedDefs, refName, resolve, type Defs, type SchemaDocument, type SchemaType };

/**
 * The SDK's subset, and the keywords only a form reads:
 * - `x-document` (a tool option): an option that belongs to the open document (the text the next click places). The
 *   editor holds it while it is open, and it is not a setting.
 * - `x-required`: the field is required while it is shown (`x-showIf`); the type leaves it optional (a limit order's
 *   price). The form draws it with no checkbox, and `checkParams` refuses the values without it.
 * - `x-suggest`: a typed text that a pick source of this kind can also fill (a list the host gives: a browser's tabs).
 */
export type JsonSchema = SdkSchema & { "x-document"?: boolean; "x-required"?: boolean; "x-suggest"?: string };

/** A tool option the editor holds (x-document, or picked from the document: a net, a layer of this board): no setting. */
export const documentOption = (s: JsonSchema): boolean => s["x-document"] === true || !!s["x-pick"];

/**
 * A root of a generated schema document as a self-contained schema: the root's definition with `omit`ted properties
 * removed and every definition it reaches carried in its `$defs`.
 */
export function rootSchema(doc: SchemaDocument, root: string, { omit = [] }: { omit?: readonly string[] } = {}): JsonSchema {
  const name = doc.roots[root];
  if (!name) throw new Error(`no schema root ${root}`);
  const def = doc.$defs[name];
  if (!def) throw new Error(`schema root ${root} names no definition (${name})`);
  const properties = Object.fromEntries(Object.entries(def.properties ?? {}).filter(([k]) => !omit.includes(k)));
  const required = (def.required ?? []).filter((k) => !omit.includes(k));
  const own: JsonSchema = { ...def, properties, ...(required.length ? { required } : {}) };
  if (!required.length) delete (own as { required?: unknown }).required;
  const reached = reachedDefs(own, doc.$defs);
  return Object.keys(reached).length ? { ...own, $defs: reached } : own;
}

/**
 * The schema without the form's keywords (x-*): x-unit and x-required go into the description, where an agent reads
 * them ("required when type is \"limit\""). A derived
 * value (x-derived) keeps only its description: an agent does not write it, so its structure is not sent.
 */
export function withoutFormKeywords(schema: JsonSchema): JsonSchema {
  if (schema["x-derived"]) return { description: `${schema.description ? `${schema.description} ` : ""}(built by the editor)` };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k.startsWith("x-")) continue;
    if (k === "properties" || k === "$defs") out[k] = Object.fromEntries(Object.entries(v as Record<string, JsonSchema>).map(([p, s]) => [p, withoutFormKeywords(s)]));
    else if (k === "items" || (k === "additionalProperties" && typeof v === "object")) out[k] = withoutFormKeywords(v as JsonSchema);
    else if (k === "prefixItems" || k === "anyOf" || k === "oneOf") out[k] = (v as JsonSchema[]).map(withoutFormKeywords);
    else out[k] = v;
  }
  const notes: string[] = [];
  const unit = schema["x-unit"];
  if (unit) notes.push(unit === "rad" ? "radians" : unit);
  if (schema["x-required"]) {
    const when = Object.entries(schema["x-showIf"] ?? {}).map(([name, want]) => `${name} is ${(Array.isArray(want) ? want : [want]).map((v) => (v === null ? "absent" : JSON.stringify(v))).join(" or ")}`);
    notes.push(`required${when.length ? ` when ${when.join(" and ")}` : ""}`);
  }
  if (notes.length) out.description = `${schema.description ? `${schema.description} ` : ""}(${notes.join("; ")})`;
  return out as JsonSchema;
}

/**
 * How a number is shown: an angle stored in radians in degrees, a fraction stored as a fraction in percent. `scale`
 * multiplies the stored value; `unit` is what the field shows after it.
 */
export function displayOf(schema: JsonSchema): { scale: number; unit: string | undefined } {
  const unit = schema["x-unit"];
  if (unit === "rad") return { scale: 180 / Math.PI, unit: "°" };
  if (unit === "turn") return { scale: 360, unit: "°" };
  if (unit === "%") return { scale: 100, unit: "%" };
  return { scale: 1, unit };
}

/** The first type a schema names. */
export function typeOf(schema: JsonSchema): SchemaType | undefined {
  return Array.isArray(schema.type) ? schema.type[0] : (schema.type as SchemaType | undefined);
}

/**
 * Whether a field is shown (and read) for this value of its object: every field its x-showIf names has one of the
 * values listed there (null: absent). A boolean that is absent reads as its default, or false.
 */
export function shown(field: JsonSchema, value: Readonly<Record<string, unknown>>, object: JsonSchema, defs: Defs = object.$defs ?? {}): boolean {
  const cond = field["x-showIf"];
  if (!cond) return true;
  return Object.entries(cond).every(([name, want]) => {
    let have = value[name];
    if (have === undefined) {
      const s = object.properties?.[name];
      const r = s ? resolve(s, defs) : undefined;
      have = r?.default !== undefined ? r.default : typeOf(r ?? {}) === "boolean" ? false : undefined;
    }
    const wants = Array.isArray(want) ? want : [want];
    return wants.some((w) => (w === null ? have === undefined : w === have));
  });
}

/**
 * The value with every optional field that is not shown removed: what is validated and applied. A required field
 * keeps its value when hidden (the type needs it; the condition says only that it does not matter now).
 */
export function visibleValue(object: JsonSchema, value: Readonly<Record<string, unknown>>, defs: Defs = object.$defs ?? {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const required = new Set(object.required ?? []);
  for (const [k, v] of Object.entries(value)) {
    const field = object.properties?.[k];
    if (v === undefined) continue;
    if (field && !required.has(k) && !shown(field, value, object, defs)) continue;
    out[k] = v;
  }
  return out;
}

/** Each property's `default`, for the properties that declare one. */
export function defaultsOf(object: JsonSchema, defs: Defs = object.$defs ?? {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(object.properties ?? {})) {
    const d = resolve(s, defs).default;
    if (d !== undefined) out[k] = structuredClone(d);
  }
  return out;
}

/** Every `x-pick` kind in an object's properties (and the items of its arrays), for the pick sources an editor gives. */
export function pickKinds(object: JsonSchema, defs: Defs = object.$defs ?? {}): string[] {
  const kinds = new Set<string>();
  for (const s of Object.values(object.properties ?? {})) {
    const r = resolve(s, defs);
    const k = r["x-pick"] ?? (r.items ? resolve(r.items, defs)["x-pick"] : undefined);
    if (k) kinds.add(k);
  }
  return [...kinds];
}

/** `linearPattern` → `linear_pattern`: an id as an agent tool name segment. */
export function snake(id: string): string {
  return id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/-/g, "_");
}
