/**
 * THE FORM'S MODEL: what a form of an object schema shows and does, with no framework and no markup
 * (docs/operations-and-tools.md § the form). The kit's React `SchemaForm` and `OperationPanelBody` and the shell's
 * plain-JavaScript form (workbench/op-panel.js) draw from it, each with its own fields; the rules are here once:
 *
 *   formFields      which fields show for these values, each one's widget, whether it has a checkbox that sets it,
 *                   its pick source and the choices that source gives for these values, its issues
 *   pickArming      a pick armed in the editor's view: one at a time, Escape cancels it and nothing else
 *   switchOn        an optional field's checkbox ticked; takeSelection: a picked field's "Use selection"
 *   formState       an operation's form as it runs: its values, the check, Apply (a promise is awaited), the failure,
 *                   the preview of the values shown, a panel that stays open after Apply
 *
 * Pure but for the window's key listener while a pick is armed.
 */
import { checkParams, type Params } from "./define";
import { displayOf, resolve, shown, typeOf, type Defs, type JsonSchema } from "./schema";
import { issueField, type Issue } from "./validate";

export interface PickOption {
  value: unknown;
  label: string;
  /** What a list row says on hover when its label is short for it (an address). */
  title?: string;
}

/**
 * What the editor can pick for a field with `x-pick` (a face, an edge, a sketch, a net): the editor gives one source
 * per kind. The form never reads the viewport itself.
 */
export interface PickSource {
  /** The selection now as this field's value (an array when the field takes several); undefined: nothing fitting. */
  value?(multiple: boolean): unknown;
  /**
   * The value a field takes when nothing fitting is selected, which a pick in turn still asks to replace (a revolve's
   * axis is the sketch's vertical axis until an edge is picked). Undefined: the field has no value until it is picked.
   */
  fallback?(multiple: boolean): unknown;
  /**
   * Values the person can choose without picking (the sketches, the datum planes, the nets). `values` are the form's
   * values now: a list may follow another field (a venue's times in force).
   */
  options?(values: Readonly<Record<string, unknown>>): readonly PickOption[];
  /** A short text for a value: "2 edges", "Sketch1". */
  describe?(value: unknown): string | undefined;
  /**
   * A value typed by hand, for a list whose options do not hold every value there is (a reference to a person this
   * page cannot list); undefined: the text is not a value. With it, a list of several has a field that adds one.
   */
  parse?(text: string): unknown;
  /**
   * Arm a pick in the editor's view, for a field set with nothing fitting selected: the next thing picked there is
   * given to `take`. `end` is called once when the pick is over, taken or cancelled by either side. → cancel it; null:
   * the editor cannot arm a pick now.
   */
  arm?(multiple: boolean, take: (value: unknown) => void, end: () => void): (() => void) | null;
  /** What the field says while its pick is armed: "Pick a face…". */
  prompt?: string;
  /** What the field says with nothing picked, when that means something here ("from your settings"). */
  none?: string;
  /**
   * Open the editor's own chooser for this kind (a file of the folder) and answer with the value chosen, or undefined
   * when the person chose nothing. The field's button is then "Choose…" instead of "Use selection". `from` says where
   * it was asked: the form's values now, the button pressed, the field's name.
   */
  choose?(multiple: boolean, current: unknown, from: { values: Readonly<Record<string, unknown>>; anchor: HTMLElement | null; field: string }): Promise<unknown>;
}
export type PickContext = Readonly<Record<string, PickSource | undefined>>;

export type Widget = "pick" | "checkbox" | "segmented" | "select" | "number" | "slider" | "datetime" | "color" | "text" | "multiline" | "list" | "items" | "vector" | "vectors" | "group" | "record" | "json";

/** A text field's input kind the form's `x-widget` may name. */
export const TEXT_KINDS: readonly string[] = ["password", "date", "time", "email", "tel", "url"];
export const AXES: readonly string[] = ["X", "Y", "Z", "W"];
/** Above this many rows a list of several has a field that narrows it. */
export const FILTER_ABOVE = 8;
/** A preview is made this long after the last change of a value, so typing does not start one per key. */
export const PREVIEW_AFTER_MS = 250;

export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** How the form shows a field (resolved schema): the one decision every renderer and the tests read. */
export function widgetOf(s: JsonSchema, defs: Defs = {}): Widget {
  const type = typeOf(s);
  if (s["x-pick"]) return "pick";
  if (type === "boolean") return "checkbox";
  if (s.enum && s.enum.every((v) => typeof v === "string" || typeof v === "number"))
    return s["x-widget"] === "select" || (s.enum.length > 4 && s["x-widget"] !== "segmented") ? "select" : "segmented";
  // An instant stored as epoch milliseconds, shown as the viewer's local date and time.
  if ((type === "number" || type === "integer") && s["x-widget"] === "datetime") return "datetime";
  if (type === "number" || type === "integer") return s["x-widget"] === "slider" && s.minimum !== undefined && s.maximum !== undefined ? "slider" : "number";
  if (type === "string") return s["x-widget"] === "color" ? "color" : s["x-widget"] === "multiline" ? "multiline" : "text";
  // Texts in one line with a comma between them (domains, number prefixes).
  if (type === "array" && !s.prefixItems && typeOf(resolve(s.items ?? {}, defs)) === "string" && !resolve(s.items ?? {}, defs).enum) return "list";
  if (type === "array" && s.items && s.minItems !== undefined && s.minItems === s.maxItems && s.minItems <= 4 && ["number", "integer"].includes(typeOf(resolve(s.items, defs)) ?? ""))
    return "vector";
  // A list of objects: one small form per item, with Add and Remove (a scenario's shocks).
  if (type === "array" && s.items) {
    const items = resolve(s.items, defs);
    if (typeOf(items) === "object" && items.properties) return "items";
    // A list of points: one row of numbers per point, with Add and Remove (a hole's places).
    if (vectorLength(items, defs) !== null) return "vectors";
  }
  // An object of named fields: its own small form under the field's row (a hole's tolerance).
  if (type === "object" && s.properties && Object.keys(s.properties).length) return "group";
  // A record: names the person chooses, each with a value (a process's parameters): a row of name and value each.
  if (type === "object" && !(s.properties && Object.keys(s.properties).length) && s.additionalProperties && typeof s.additionalProperties === "object") return "record";
  return "json";
}

/** A record's entries in name order, as its rows show them. */
export const recordEntries = (value: unknown): readonly [string, unknown][] =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)) : [];

/** A record's value as its text field shows it: a text as it is, anything else as JSON. */
export const recordText = (v: unknown): string => (typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v));

/**
 * What a record's value typed as text holds, by the kinds its schema allows: true and false are booleans, a text
 * that reads as a number is one, and anything else is the text typed. A record mixes kinds freely (a process's
 * layer height is a number, its infill pattern a text), so the schema is the only word on which is which.
 */
export function readRecordValue(text: string, s: JsonSchema | undefined, defs: Defs = {}): unknown {
  const allowed = new Set<string>();
  for (const one of s?.anyOf ?? (s ? [s] : [])) {
    const t = typeOf(resolve(one, defs));
    if (t) allowed.add(t);
  }
  const trimmed = text.trim();
  if (allowed.has("boolean") && (trimmed === "true" || trimmed === "false")) return trimmed === "true";
  if (allowed.has("number") || allowed.has("integer")) {
    const n = Number(trimmed.replace(",", "."));
    if (trimmed !== "" && Number.isFinite(n)) return allowed.has("integer") ? Math.round(n) : n;
  }
  return text;
}

/** The record `value` with `name` set to `v`; a name that is empty is no entry. */
export function withRecordEntry(value: unknown, name: string, v: unknown): Record<string, unknown> {
  const out = { ...(value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}) };
  if (name === "") delete out[name];
  else out[name] = v;
  return out;
}

/** The record `value` without its `name` entry. */
export function withoutRecordEntry(value: unknown, name: string): Record<string, unknown> {
  const out = { ...(value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}) };
  delete out[name];
  return out;
}

/**
 * The record `value` with the entry `from` renamed to `to` (its value kept, and its order of insertion with it); an
 * empty name removes it. A name another entry already holds is not taken: the old entry stays under its name.
 */
export function renameRecordEntry(value: unknown, from: string, to: string): Record<string, unknown> {
  const name = to.trim();
  const had = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (from === name) return { ...had };
  if (name !== "" && name in had) return { ...had };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(had)) {
    if (k === from) {
      if (name !== "") out[name] = v;
    } else out[k] = v;
  }
  return out;
}

/** How many numbers a vector's schema holds (at most 4), or null when the schema is not a vector's. */
export function vectorLength(s: JsonSchema, defs: Defs = {}): number | null {
  if (typeOf(s) !== "array" || !s.items || s.minItems === undefined || s.minItems !== s.maxItems || s.minItems > 4) return null;
  return ["number", "integer"].includes(typeOf(resolve(s.items, defs)) ?? "") ? s.minItems : null;
}

/** The schema of one item of a list of objects, with the definitions its fields refer to. */
export const itemSchema = (s: JsonSchema, defs: Defs): JsonSchema => ({ ...resolve(s.items!, defs), $defs: defs });

/** A new item of a list of objects: each field's default. */
export function newItem(schema: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, raw] of Object.entries(schema.properties ?? {})) {
    const d = resolve(raw, schema.$defs ?? {}).default;
    if (d !== undefined) out[field] = structuredClone(d);
  }
  return out;
}

/** The schema of an object field's own form, with the definitions its fields refer to. */
export const groupSchema = (s: JsonSchema, defs: Defs): JsonSchema => ({ ...s, $defs: defs });

/** The issues of an object field's own fields, with paths in its own form. */
export const groupIssues = (issues: readonly Issue[], field: string): Issue[] => issues.filter((x) => x.path.startsWith(`${field}/`)).map((x) => ({ ...x, path: x.path.slice(field.length + 1) }));

/** The issues of item `index` of the list `field`, with paths in the item's own form. */
export const itemIssues = (issues: readonly Issue[], field: string, index: number): Issue[] => {
  const at = `${field}/${index}/`;
  return issues.filter((x) => x.path.startsWith(at)).map((x) => ({ ...x, path: x.path.slice(at.length) }));
};

/**
 * A choice's values as a select or segments hold them (texts), with the words a person reads: a text value through
 * `word`, a number with its unit (MIDI's 480, a 0.2 mm width). `read` gives the schema's value back.
 */
export function choiceOptions(s: JsonSchema, word: (v: string) => string): { options: { value: string; label: string }[]; read(picked: string): unknown; current(value: unknown): string } {
  const unit = displayOf(s).unit;
  const values = (s.enum ?? []) as (string | number)[];
  return {
    options: values.map((v) => ({ value: String(v), label: typeof v === "string" ? word(v) : `${v}${unit ? ` ${unit}` : ""}` })),
    read: (picked) => values.find((e) => String(e) === picked),
    current: (value) => String(values.includes(value as string | number) ? value : values[0]),
  };
}

/**
 * A number of any magnitude typed in full (`x-widget: "scientific"`: the edge of a pulse in seconds, a conductivity in
 * siemens per metre), read from its text: an empty or unreadable text is no value, so the form says it is required or
 * out of bounds. The studio's number field rounds to its step's decimals, which loses 0.00001.
 */
export function readScientific(text: string): number | undefined {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && Number.isFinite(n) ? n : undefined;
}

/** The parts of a list typed as one text, separated by commas. */
export const listParts = (text: string): string[] => text.split(",").map((x) => x.trim()).filter(Boolean);

/** The value an optional field starts from when it is switched on. */
export function starting(s: JsonSchema, defs: Defs = {}): unknown {
  const t = typeOf(s);
  if (s.enum) return s.enum[0];
  // An instant starts at this minute: 1970 helps nobody.
  if ((t === "number" || t === "integer") && s["x-widget"] === "datetime") return Math.floor(Date.now() / 60000) * 60000;
  if (t === "number" || t === "integer") return s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 0);
  if (t === "string") return "";
  if (t === "array") {
    const items = s.items ? resolve(s.items, defs) : {};
    return s.minItems && typeOf(items) === "number" ? Array(s.minItems).fill(0) : [];
  }
  if (t === "object") return {};
  return null;
}

/** A number field's display: the stored value times `scale`, its unit, its bounds and step as shown. */
export function numberDisplay(s: JsonSchema): { scale: number; unit: string | undefined; integer: boolean; min: number | undefined; max: number | undefined; minOpen: boolean; maxOpen: boolean; step: number; read(shown: number): number } {
  const { scale, unit } = displayOf(s);
  const integer = typeOf(s) === "integer";
  const bound = (b: number | undefined) => (b === undefined ? undefined : b * scale);
  return {
    scale,
    unit,
    integer,
    min: bound(s.minimum ?? s.exclusiveMinimum),
    max: bound(s.maximum ?? s.exclusiveMaximum),
    // An exclusive bound: the field's value may come near it, never to it (a fillet's radius above 0).
    minOpen: s.minimum === undefined && s.exclusiveMinimum !== undefined,
    maxOpen: s.maximum === undefined && s.exclusiveMaximum !== undefined,
    step: s["x-step"] !== undefined ? s["x-step"] * scale : integer || scale !== 1 ? 1 : 0.5,
    read: (n) => (integer ? Math.round(n) : n / scale),
  };
}

/**
 * Whether a choice's words fit as segments in the control column of a 300 px panel (about 160 px). Choices whose
 * words run longer are a list, in any language, so none is cut (Extrude's New, Join, Cut, Intersect).
 */
export const segmentsFit = (labels: readonly string[]): boolean => labels.reduce((n, l) => n + l.length * 6.5 + 14, 0) <= 160;

const two = (n: number) => String(n).padStart(2, "0");

/** Epoch milliseconds as the local wall-clock text a `datetime-local` field shows; "" when it is not an instant. */
export function localDateTime(ms: unknown): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The inverse: the field's text read as local time, or undefined while it is not a whole date and time. */
export function epochOf(text: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text.trim());
  if (!m) return undefined;
  const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

/** An issue's `expected` or `actual` as words. */
export const issueWord = (v: unknown): string => (v === undefined ? "" : Array.isArray(v) ? v.join(", ") : String(v));

/** One field of a form, as it is for the values now. */
export interface FormField {
  field: string;
  /** The property as written, and resolved through `$ref`. */
  raw: JsonSchema;
  schema: JsonSchema;
  widget: Widget;
  /** It has a checkbox that sets it or leaves it out: not required, no default, not a switch. */
  optional: boolean;
  value: unknown;
  /** The field takes several values (an array). */
  multiple: boolean;
  /**
   * A picked text that can also be typed in (a path, an address): its source has a chooser and no list, or its
   * kind has no source here. A source with a list keeps its list (and its "Choose…" beside it).
   */
  typed: boolean;
  /** Its `x-pick` kind, or `x-suggest`: a typed text that a source can also fill. */
  kind: string | undefined;
  source: PickSource | undefined;
  /** What the source lets a person choose from, for the form's values now. */
  options: readonly PickOption[];
  issues: Issue[];
  /** Its pick is armed in the editor's view. */
  picking: boolean;
}

/**
 * The fields a form shows for `value`, in the schema's order. A field with `x-showIf` is there only while its
 * condition holds. A field with `x-required` is required while it is shown (the type leaves it optional), so it has
 * no checkbox.
 */
export function formFields(schema: JsonSchema, value: Readonly<Record<string, unknown>>, { pick, issues = [], armed = null }: { pick?: PickContext; issues?: readonly Issue[]; armed?: string | null } = {}): FormField[] {
  const defs: Defs = schema.$defs ?? {};
  const required = new Set(schema.required ?? []);
  const out: FormField[] = [];
  for (const [field, raw] of Object.entries(schema.properties ?? {})) {
    if (!shown(raw, value, schema, defs)) continue;
    const s: JsonSchema = resolve(raw, defs);
    const kind = s["x-pick"] ?? s["x-suggest"];
    const source = kind ? pick?.[kind] : undefined;
    out.push({
      field,
      raw,
      schema: s,
      widget: widgetOf(s, defs),
      optional: !required.has(field) && s["x-required"] !== true && s.default === undefined && typeOf(s) !== "boolean",
      value: value[field],
      multiple: typeOf(s) === "array",
      typed: !!s["x-pick"] && typeOf(s) === "string" && (!source || (!!source.choose && !source.options)),
      kind,
      source,
      options: source?.options?.(value) ?? [],
      // A list of objects shows an item's issues in that item's own form.
      issues: issues.filter((i) => (["items", "group"].includes(widgetOf(s, defs)) ? i.path === field : issueField(i) === field)),
      picking: armed === field,
    });
  }
  return out;
}

/**
 * What a picked field says of its value, before a renderer puts it into words: the armed pick's `prompt`, `nothing`
 * picked (the source's own words for it, when it has them), a `text` (the source's description, the chosen option's
 * label, a value that is itself a text: a path), or a `count` of what is picked.
 */
export type PickSays = { say: "prompt"; text: string | undefined } | { say: "nothing"; text: string | undefined } | { say: "text"; text: string } | { say: "count"; count: number };
export function pickSays(f: FormField): PickSays {
  if (f.picking) return { say: "prompt", text: f.source?.prompt };
  if (f.value === undefined) return { say: "nothing", text: f.source?.none };
  const text = f.source?.describe?.(f.value) ?? f.options.find((o) => sameValue(o.value, f.value))?.label ?? (typeof f.value === "string" && f.value ? f.value : undefined);
  return text !== undefined ? { say: "text", text } : { say: "count", count: Array.isArray(f.value) ? f.value.length : 1 };
}

/**
 * What the first row of a picked field's list stands for once a value is chosen: the field left out again (an optional
 * field), or back at its default when the list does not offer that (a provider's "" is "from your settings"). null:
 * the row stands for nothing, and choosing it changes nothing.
 */
export function pickCleared(f: FormField): { value: unknown } | null {
  if (f.optional) return { value: undefined };
  const d = f.schema.default;
  return d !== undefined && !f.options.some((o) => sameValue(o.value, d)) ? { value: d } : null;
}

/**
 * What is picked now, for a form to open with: each required picked field takes the selection of its kind (the first
 * field of a kind only, so a sweep's path does not repeat its profile). An optional picked field stays unset until
 * the person sets it (an extrude does not go "up to" a face that merely happens to be selected).
 */
export function pickedParams(op: { params: JsonSchema }, pick: PickContext | undefined): Record<string, unknown> {
  return pickPlan(op, pick).values;
}

/**
 * What a form opens with from the selection (`values`: `pickedParams`, and each source's `fallback`), and the required
 * picked fields the selection did not fill, in the schema's order (`ask`): the fields its picks in turn ask for
 * (`FormState.askInTurn`). A later field of a kind already taken is asked for, not filled again.
 */
export function pickPlan(op: { params: JsonSchema }, pick: PickContext | undefined): { values: Record<string, unknown>; ask: string[] } {
  const values: Record<string, unknown> = {};
  const ask: string[] = [];
  const required = new Set(op.params.required ?? []);
  const used = new Set<string>();
  for (const [field, raw] of Object.entries(op.params.properties ?? {})) {
    const s = resolve(raw, op.params.$defs);
    const kind = s["x-pick"];
    if (!kind || !required.has(field)) continue;
    const multiple = typeOf(s) === "array";
    const source = pick?.[kind];
    const v = used.has(kind) ? undefined : source?.value?.(multiple);
    used.add(kind);
    if (v !== undefined) {
      values[field] = v;
      continue;
    }
    const fallback = source?.fallback?.(multiple);
    if (fallback !== undefined) values[field] = fallback;
    ask.push(field);
  }
  return { values, ask };
}

/** `picked` added to a field of several values, each value once. */
function joined(had: unknown, picked: unknown): unknown {
  const all = [...(Array.isArray(had) ? had : []), ...(Array.isArray(picked) ? picked : [picked])];
  return all.filter((v, i) => all.findIndex((w) => sameValue(w, v)) === i);
}

// ── a pick armed in the view ─────────────────────────────────────────────────────────────────────────────────────

export interface PickArming {
  /** The field whose pick is armed (one at a time), or null. */
  readonly field: string | null;
  /** Arm `source`'s pick for a field; the value picked goes to `take`. False: the editor cannot arm one now. */
  arm(field: string, source: PickSource, multiple: boolean, take: (value: unknown) => void): boolean;
  cancel(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * One armed pick of a form. Escape cancels the pick and nothing else: the panel stays open with its values. The key
 * is taken on the window, before the panel's and the editor's own Escape, because the keyboard may be in the view by
 * then.
 */
export function pickArming(): PickArming {
  let armed: { field: string; cancel: () => void } | null = null;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const l of [...listeners]) l();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !armed) return;
    e.preventDefault();
    e.stopPropagation();
    armed.cancel();
  };
  const set = (next: typeof armed) => {
    if (typeof window !== "undefined") {
      if (next && !armed) window.addEventListener("keydown", onKey, true);
      if (!next && armed) window.removeEventListener("keydown", onKey, true);
    }
    armed = next;
    tell();
  };
  return {
    get field() {
      return armed?.field ?? null;
    },
    arm(field, source, multiple, take) {
      armed?.cancel();
      const cancel = source.arm?.(multiple, take, () => {
        if (armed?.field === field) set(null);
      });
      if (!cancel) return false;
      set({ field, cancel });
      return true;
    },
    cancel() {
      const was = armed;
      was?.cancel();
      // A source that does not call `end` on its own cancel still ends here.
      if (armed === was && was) set(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

type SetField = (field: string, value: unknown) => void;

/**
 * An optional field's checkbox ticked. A picked field is set from the selection (its control stays, to pick or
 * choose); with nothing fitting selected, ticking it arms a pick in the view. Any other field starts from `starting`.
 */
export function switchOn(f: FormField, defs: Defs, arming: PickArming, set: SetField): void {
  if (!f.schema["x-pick"]) return set(f.field, starting(f.schema, defs));
  const v = f.source?.value?.(f.multiple);
  if (v !== undefined || !f.source || !arming.arm(f.field, f.source, f.multiple, (picked) => set(f.field, picked))) set(f.field, v);
}

/** The checkbox unticked: the field is left out, and its armed pick is cancelled. */
export function switchOff(f: FormField, arming: PickArming, set: SetField): void {
  if (arming.field === f.field) arming.cancel();
  set(f.field, undefined);
}

/** "Use selection" on a picked field: the selection now; with nothing fitting selected, a pick armed in the view. */
export function takeSelection(f: FormField, arming: PickArming, set: SetField): void {
  if (!f.source) return;
  const v = f.source.value?.(f.multiple);
  if (v !== undefined) set(f.field, v);
  else arming.arm(f.field, f.source, f.multiple, (picked) => set(f.field, picked));
}

// ── an operation's form as it runs ───────────────────────────────────────────────────────────────────────────────

/** What a form runs: a declared operation, or any object schema with a function (a shell command's `params`). */
export interface FormOperation<C = unknown> {
  params: JsonSchema;
  defaults?(ctx: C, given?: any): Record<string, unknown>;
  defaultsFrom?: readonly string[];
  keepOpen?: boolean;
  preview?(params: any, ctx: C): unknown;
  /**
   * How long after a change the preview is made: ms, or "frame" (at the next frame: a preview that answers in a frame,
   * such as a 3D feature built from its cached state, follows a dragged value). Default `PREVIEW_AFTER_MS`.
   */
  previewAfter?: number | "frame";
  run(params: any, ctx: C, previewed?: any): unknown;
}

/** The preview of the params shown: `pending` while it is made, then its `value`, or why it `failed`. */
export interface FormPreview {
  pending: boolean;
  value?: unknown;
  failed?: string;
}

export interface FormState<C = unknown> {
  /** Counts every change a renderer draws from. */
  readonly version: number;
  readonly value: Readonly<Record<string, unknown>>;
  /** The values as they would be applied (hidden fields removed), and every issue. */
  readonly params: Params;
  readonly issues: readonly Issue[];
  /** Apply is running (an operation that returned a promise). */
  readonly running: boolean;
  /** Why the last run failed. */
  readonly failure: string | null;
  /** What the last Apply answered, in a form that stays (`keepOpen`). */
  readonly result: unknown;
  /** Absent when the operation declares no preview, or while the values do not fit. */
  readonly preview: FormPreview | undefined;
  readonly arming: PickArming;
  fields(pick?: PickContext): FormField[];
  set(field: string, value: unknown): void;
  setValue(next: Readonly<Record<string, unknown>>): void;
  /** Values the place that opened it says, over the form's (a preset): the failure is forgotten. */
  merge(values: Readonly<Record<string, unknown>>): void;
  /** Whether Apply can be pressed now. */
  readonly ready: boolean;
  /**
   * Run the operation with the shown fields, in the caller's own task (a browser's permission prompt needs the
   * gesture). A run that returns a promise is awaited; a failed run says why and the form stays.
   */
  apply(): void;
  /** What the renderer has now: the context, the document the preview is of, who hears a run. */
  update(next: { ctx?: C; revision?: unknown; onApplied?: (result: unknown, params: Params) => void }): void;
  /** The form is drawn (the preview is made); → it is gone (its timer and armed pick go with it). */
  start(): () => void;
  /**
   * THE PICKS IN TURN (a tool first, then its inputs, as in Onshape and Fusion): arm the pick of each of `fields` in
   * the editor's view, one after another (`pickPlan`'s `ask`). Each click there fills the armed field and arms the next;
   * a field of several values that is the last stays armed, and each click adds one. A field set another way (its
   * list, "Use selection") while it is armed ends its pick, and the next is armed. Escape ends the pick armed now.
   */
  askInTurn(pick: PickContext | undefined, fields: readonly string[]): void;
  subscribe(listener: () => void): () => void;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Run `then` after `after` ms, or at the next frame ("frame"; a timer of one frame where there is no window). */
function wait(after: number | "frame", then: () => void): { clear(): void } {
  if (after === "frame" && typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(then);
    return { clear: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(then, after === "frame" ? 16 : after);
  return { clear: () => clearTimeout(id) };
}

/**
 * THE PREVIEW. An operation that declares `preview` has it made for the values shown, a moment after they change.
 * Apply hands that result to `run`, so the engine works once. `revision` is what the preview was made from (the open
 * version of the document): a preview of another revision, or of other values, is never handed to `run`.
 */
export function formState<C>(op: FormOperation<C>, { ctx, initial, revision, onApplied }: { ctx: C; initial: Readonly<Record<string, unknown>>; revision?: unknown; onApplied?: (result: unknown, params: Params) => void }): FormState<C> {
  let value: Record<string, unknown> = { ...initial };
  let checked = checkParams(op, value);
  let running = false;
  let failure: string | null = null;
  let result: unknown;
  // Counts the applies of a form that stays: each changed the document, so the preview is made again.
  let applied = 0;
  let version = 0;
  let started = 0;
  /** The preview's wait: a timeout's handle, or a frame's (`clear` undoes either). */
  let timer: { clear(): void } | null = null;
  /** The fields the picks in turn still ask for (`askInTurn`); the first is the one armed. */
  let turn: string[] = [];
  let turnPick: PickContext | undefined;
  /** A pick in turn is setting its field: `changed` does not read that as the field set another way. */
  let taking = false;
  let previewed: { key: string; revision: unknown; applied: number; pending: boolean; value?: unknown; failed?: string } | null = null;
  const listeners = new Set<() => void>();
  const arming = pickArming();
  const tell = () => {
    version++;
    for (const l of [...listeners]) l();
  };
  arming.subscribe(tell);
  const key = () => JSON.stringify(checked.params);
  const current = () => (previewed && previewed.key === key() && previewed.revision === revision && previewed.applied === applied ? previewed : null);

  function preview() {
    const of = { key: key(), revision, applied };
    const wanted = !!op.preview && !checked.issues.length && started > 0;
    // The preview of exactly these values is made, or being made.
    if (wanted && previewed && previewed.key === of.key && previewed.revision === revision && previewed.applied === applied) return;
    timer?.clear();
    timer = null;
    previewed = null;
    if (!wanted) return;
    const mine = (previewed = { ...of, pending: true });
    timer = wait(op.previewAfter ?? PREVIEW_AFTER_MS, () => {
      timer = null;
      Promise.resolve()
        .then(() => op.preview!(JSON.parse(of.key), ctx))
        .then(
          (v) => {
            if (previewed !== mine) return;
            previewed = { ...of, pending: false, value: v };
            tell();
          },
          (e) => {
            if (previewed !== mine) return;
            previewed = { ...of, pending: false, failed: reason(e) };
            tell();
          },
        );
    });
  }

  function askNext() {
    while (turn.length && started > 0) {
      const name = turn[0]!;
      const f = formFields(op.params, value, { pick: turnPick }).find((x) => x.field === name);
      if (!f?.source?.arm) {
        turn.shift();
        continue;
      }
      // A field of several values that is asked last stays armed: each click adds one (the edges of a fillet).
      const adds = f.multiple && turn.length === 1;
      const armed = arming.arm(name, f.source, f.multiple, (picked) => {
        if (!adds) turn.shift();
        taking = true;
        try {
          setField(name, adds ? joined(value[name], picked) : picked);
        } finally {
          taking = false;
        }
        // After the view has ended this pick: arming the next one inside its `take` would be ended with it.
        queueMicrotask(askNext);
      });
      if (armed) return;
      turn.shift();
    }
  }

  function setField(field: string, v: unknown) {
    const next = { ...value };
    if (v === undefined) delete next[field];
    else next[field] = v;
    changed(next);
  }

  function changed(next: Record<string, unknown>) {
    // A field the defaults depend on changed: what they give is read again for it (operations/define.ts `defaultsFrom`).
    if (op.defaults && op.defaultsFrom?.some((f) => next[f] !== value[f])) {
      const from = Object.fromEntries(op.defaultsFrom.filter((f) => f in next).map((f) => [f, next[f]]));
      next = { ...next, ...op.defaults(ctx, from), ...from };
    }
    // The armed field of the turn set another way (its list, "Use selection"): its pick ends, and the next is armed.
    const armedField = arming.field;
    const setElsewhere = !taking && armedField !== null && turn[0] === armedField && !sameValue(next[armedField], value[armedField]);
    value = next;
    checked = checkParams(op, value);
    preview();
    tell();
    if (setElsewhere) {
      turn.shift();
      arming.cancel();
      queueMicrotask(askNext);
    }
  }

  function done(out: unknown, params: Params) {
    running = false;
    failure = null;
    if (op.keepOpen) {
      result = out;
      applied++;
      preview();
    }
    tell();
    onApplied?.(out, params);
  }

  return {
    get version() {
      return version;
    },
    get value() {
      return value;
    },
    get params() {
      return checked.params;
    },
    get issues() {
      return checked.issues;
    },
    get running() {
      return running;
    },
    get failure() {
      return failure;
    },
    get result() {
      return result;
    },
    get preview() {
      const p = current();
      return p ? (p.pending ? { pending: true } : p.failed !== undefined ? { pending: false, failed: p.failed } : { pending: false, value: p.value }) : undefined;
    },
    get ready() {
      return checked.issues.length === 0 && !running;
    },
    arming,
    fields: (pick) => formFields(op.params, value, { pick, issues: checked.issues, armed: arming.field }),
    set: setField,
    askInTurn(pick, fields) {
      turnPick = pick;
      turn = [...fields];
      askNext();
    },
    setValue: (next) => changed({ ...next }),
    merge(values) {
      failure = null;
      changed({ ...value, ...values });
    },
    apply() {
      if (checked.issues.length || running) return;
      const params = checked.params;
      const p = current();
      let out: unknown;
      try {
        out = p && !p.pending && p.failed === undefined ? op.run(params, ctx, p.value) : op.run(params, ctx);
      } catch (e) {
        failure = reason(e);
        return tell();
      }
      if (out && typeof (out as PromiseLike<unknown>).then === "function") {
        running = true;
        failure = null;
        tell();
        (out as PromiseLike<unknown>).then(
          (v) => done(v, params),
          (e) => {
            running = false;
            failure = reason(e);
            tell();
          },
        );
        return;
      }
      done(out, params);
    },
    update(next) {
      if ("ctx" in next) ctx = next.ctx as C;
      if ("onApplied" in next) onApplied = next.onApplied;
      if ("revision" in next && next.revision !== revision) {
        revision = next.revision;
        preview();
        tell();
      }
    },
    start() {
      started++;
      if (started === 1) {
        preview();
        if (previewed) tell();
      }
      return () => {
        started--;
        if (started) return;
        timer?.clear();
        timer = null;
        previewed = null;
        turn = [];
        arming.cancel();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
