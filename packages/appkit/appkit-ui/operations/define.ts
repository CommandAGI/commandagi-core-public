/**
 * OPERATIONS AND TOOLS, DECLARED ONCE (docs/operations-and-tools.md).
 *
 * An operation is a parameterized one-shot verb of an editor (extrude, fillet, autoroute). A tool is a modal state of
 * the pointer with options (the track tool, the sculpt brush). Each is declared once, with `defineOperation` or
 * `defineTool`, and that declaration is read by everything that offers it:
 *
 *   the op panel's form      SchemaForm renders `params`; OperationPanelBody applies it
 *   the tool options strip   ToolOptionsBar renders `options`; each option is a settings.json key
 *   the command palette      operationCommand / toolCommand (StudioCommand → the pane → the shell's palette)
 *   the agent and MCP        operationAppTool → the app's tools.ts; readOperationCall → the Worker's handler
 *
 * Pure: no React, no DOM. The api Worker and the bundler import this file (`@commandagi/appkit-ui/operations/define`).
 *
 * Messages. A declaration names its label by message key, and every other key follows from it, in the app's own
 * catalog (`<root>` is its namespace, `editors.3d-design`):
 *   <root>.operations.<id>.label | .description | .params.<field> | .values.<field>.<value>
 *   <root>.tools.<id>.label | .options.<option> | .values.<option>.<value>
 *   <root>.values.<Definition>.<value>   an enum that is a named definition (BooleanMode), shared by every field of it
 * `scripts/checks/check-operations.mjs` holds every declared key to en, es and zh-Hans.
 */
import type { StudioCommand } from "../studio/creative/useCommands";
import { defaultsOf, documentOption, reachedDefs, refName, resolve, shown, snake, typeOf, visibleValue, withoutFormKeywords, type JsonSchema } from "./schema";
import { describeIssue, validate, type Issue } from "./validate";

export * from "./schema";
export * from "./validate";

export type Params = Record<string, unknown>;

export interface Operation<P extends object = Params, C = unknown, R = unknown, Q = unknown> {
  /** Unique within its app: `extrude`, `linearPattern`, `fillZones`. */
  id: string;
  /** The message key of its name: `<root>.operations.<id>.label`. */
  label: string;
  /** An icon name the editor maps to its icon set. */
  icon?: string;
  /** The message key of its group (the palette's category, the ribbon group). */
  group?: string;
  /** What it takes: an object schema. */
  params: JsonSchema;
  /** It reads the document and writes nothing (its agent tool needs `view`, not `configure`). */
  readOnly?: boolean;
  /**
   * False: no op panel and no palette command, because a mode of the editor authors these params (a sketch, a mesh);
   * the agent tool and its handler still come from this declaration.
   */
  form?: boolean;
  /**
   * It makes, widens or moves authority (a standing grant, a pairing, an owner): a person's own act (AGENTS.md §
   * autonomy). Its panel and its palette entry stay; its agent tool refuses a caller that is not a human principal.
   */
  authority?: boolean;
  /**
   * The name of a group of which one panel is open at a time in an editor: opening this operation's panel closes the
   * open panel of another operation of the group (`<OpPanel exclusive>`). For operations that take what is picked in
   * one shared view (a part's features: two forms would read one selection, and the first applied changes what the
   * second picked). Absent: its panel opens beside the others.
   */
  exclusive?: string;
  /** Whether it can run now (a body exists, a board is open). Absent: always. */
  when?(ctx: C): boolean;
  /**
   * Values that depend on the document (the boolean mode of a first solid), over the schema's defaults. `given` is
   * what is set already (a call's arguments, what is picked, the panel's values): a default that depends on one of
   * them reads it (a source's levels are the source's that is given).
   */
  defaults?(ctx: C, given?: Partial<P>): Partial<P>;
  /**
   * The fields the defaults depend on. When the panel changes one, the defaults are read again for the new value and
   * replace what the form shows of them (choose another source: its levels are shown).
   */
  defaultsFrom?: readonly (keyof P & string)[];
  /**
   * True: its panel stays open after Apply, with the values it has, so the person applies again (Find and replace).
   * The panel shows each result through its `aside`. Absent: Apply closes the panel.
   */
  keepOpen?: boolean;
  /**
   * What Apply would do with these params, made without changing the document (the compressed file and its size, the
   * number of matches). The panel makes it for the values shown, hands it to its `aside`, and Apply gives it back to
   * `run` as `previewed`, so the work is done once. An agent's call has no preview.
   */
  preview?(params: P, ctx: C): Q | PromiseLike<Q>;
  /** How long after a change its preview is made: ms, or "frame" (the next frame). Default 250 ms (`PREVIEW_AFTER_MS`). */
  previewAfter?: number | "frame";
  /**
   * Do it. `params` fits `params` (validated, hidden fields removed). `previewed` is `preview`'s result for exactly
   * these params and this document, when the panel has one; absent, `run` does all the work itself.
   */
  run(params: P, ctx: C, previewed?: Q): R;
}

export interface Tool<O extends object = Params> {
  /** The workbench app it belongs to (apps.json `name`): its options are settings.json keys `<app>.tools.<id>.<option>`. */
  app: string;
  /** Lower case words joined by `-`: `track`, `sculpt-brush`. */
  id: string;
  /** The message key of its name: `<root>.tools.<id>.label`. */
  label: string;
  icon?: string;
  /** "Mod+Shift+Z", "B" (studio/creative/keys.ts). */
  shortcut?: string;
  /** Its options: an object schema whose every option is a number, a boolean or a string (a choice), with a default. */
  options: JsonSchema;
  /** Phantom: the options' type. */
  readonly __options?: O;
}

const OP_LABEL = /^(.+)\.operations\.([a-z][A-Za-z0-9]*)\.label$/;
const TOOL_LABEL = /^(.+)\.tools\.([a-z][a-z0-9-]*)\.label$/;

/** The app namespace and the operation's own message prefix: `editors.3d-design`, `editors.3d-design.operations.extrude`. */
export function operationMessages(op: Pick<Operation, "id" | "label">): { root: string; prefix: string } {
  const m = OP_LABEL.exec(op.label);
  if (!m || m[2] !== op.id) throw new Error(`operation ${op.id}: its label is the message key <root>.operations.${op.id}.label (${op.label})`);
  return { root: m[1]!, prefix: `${m[1]}.operations.${op.id}` };
}

export function toolMessages(tool: Pick<Tool, "id" | "label">): { root: string; prefix: string } {
  const m = TOOL_LABEL.exec(tool.label);
  if (!m || m[2] !== tool.id) throw new Error(`tool ${tool.id}: its label is the message key <root>.tools.${tool.id}.label (${tool.label})`);
  return { root: m[1]!, prefix: `${m[1]}.tools.${tool.id}` };
}

function objectSchema(what: string, schema: JsonSchema): void {
  if (typeOf(schema) !== "object" || !schema.properties) throw new Error(`${what}: an object schema with properties`);
}

export function defineOperation<P extends object = Params, C = unknown, R = unknown, Q = unknown>(op: Operation<P, C, R, Q>): Operation<P, C, R, Q> {
  operationMessages(op);
  objectSchema(`operation ${op.id} params`, op.params);
  return Object.freeze(op);
}

/** The settings model keeps numbers, booleans and texts (settingsFromJson); a tool option is one of those. */
function optionKind(schema: JsonSchema): "number" | "bool" | "text" | "choice" {
  if (schema.enum) return "choice";
  const t = typeOf(schema);
  if (t === "number" || t === "integer") return "number";
  if (t === "boolean") return "bool";
  if (t === "string") return "text";
  throw new Error(`a tool option is a number, a boolean, a text or a choice (${JSON.stringify(schema).slice(0, 80)})`);
}

export function defineTool<O extends object = Params>(tool: Tool<O>): Tool<O> {
  toolMessages(tool);
  if (!/^[a-z0-9-]+$/.test(tool.app)) throw new Error(`tool ${tool.id}: app is an apps.json name (${tool.app})`);
  objectSchema(`tool ${tool.id} options`, tool.options);
  for (const [name, s] of Object.entries(tool.options.properties!)) {
    if (!/^[a-zA-Z0-9-]+$/.test(name)) throw new Error(`tool ${tool.id}: option ${name} is letters, digits and -`);
    const r = resolve(s, tool.options.$defs);
    optionKind(r);
    if (r.default === undefined || validate(r, r.default, tool.options.$defs).length)
      throw new Error(`tool ${tool.id}: option ${name} needs a default that fits it`);
  }
  return Object.freeze(tool);
}

// ── messages ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The key of one value of an enum field: shared by the definition it names, else the field's own. */
export function valueKey(root: string, prefix: string, field: string, schema: JsonSchema, value: unknown): string {
  const def = refName(schema);
  return def ? `${root}.values.${def}.${String(value)}` : `${prefix}.values.${field}.${String(value)}`;
}

function enumKeys(root: string, prefix: string, field: string, schema: JsonSchema, defs: JsonSchema["$defs"]): string[] {
  const r = resolve(schema, defs);
  return (r.enum ?? []).filter((v) => typeof v === "string").map((v) => valueKey(root, prefix, field, schema, v));
}

/** How the form names fields and enum values: full message keys (operationLabels / toolLabels give them). */
export interface SchemaLabels {
  /** The app's namespace (`editors.3d-design`) and the declaration's prefix (`editors.3d-design.operations.extrude`). */
  root: string;
  prefix: string;
  /**
   * `params` for an operation, `options` for a tool, `items.<field>` for the fields of one item of a list of objects or
   * of an object field.
   */
  fields: "params" | "options" | `items.${string}`;
}

/**
 * Every message key a form of `schema` reads: each field, each value of an enum field, and the fields of a list of
 * objects or of an object field (`<prefix>.items.<field>.<its field>`), as deep as the form draws them. A picked or a
 * derived list has no such form.
 */
export function formMessageKeys(schema: JsonSchema, { root, prefix, fields }: SchemaLabels, defs = schema.$defs, seen = new Set<string>()): string[] {
  const keys: string[] = [];
  seen.add(fields);
  for (const [field, s] of Object.entries(schema.properties ?? {})) {
    keys.push(`${prefix}.${fields}.${field}`, ...enumKeys(root, prefix, field, s, defs));
    const r = resolve(s, defs);
    const item = typeOf(r) === "array" && r.items && !r["x-pick"] && !r["x-derived"] ? resolve(r.items, defs) : typeOf(r) === "object" && !r["x-pick"] ? r : undefined;
    const inner = `items.${field}` as const;
    if (item && typeOf(item) === "object" && item.properties && !item["x-pick"] && !seen.has(inner)) keys.push(...formMessageKeys(item, { root, prefix, fields: inner }, defs, seen));
  }
  return keys;
}

/** Every message key an operation's panel, palette entry and agent tool read. */
export function operationMessageKeys(op: Operation<any, any, any>): string[] {
  const { root, prefix } = operationMessages(op);
  const keys = [op.label, `${prefix}.description`, ...(op.group ? [op.group] : [])];
  if (op.form === false) return keys;
  return [...keys, ...formMessageKeys(op.params, { root, prefix, fields: "params" })];
}

/** Every message key a tool's options strip and palette entry read. */
export function toolMessageKeys(tool: Tool<any>): string[] {
  const { root, prefix } = toolMessages(tool);
  const keys = [tool.label];
  for (const [option, s] of Object.entries(tool.options.properties ?? {})) {
    keys.push(`${prefix}.options.${option}`, ...enumKeys(root, prefix, option, s, tool.options.$defs));
  }
  return keys;
}

/** A catalog as its JSON is written (i18n.ts MessageTree, without importing the translator). */
export type MessageTreeLike = { readonly [key: string]: string | MessageTreeLike };

/** A message of a catalog tree by its full key, or undefined. */
export function messageIn(tree: MessageTreeLike, root: string, key: string): string | undefined {
  if (!key.startsWith(`${root}.`)) return undefined;
  let node: string | MessageTreeLike | undefined = tree;
  for (const part of key.slice(root.length + 1).split(".")) {
    if (!node || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

// ── the agent ────────────────────────────────────────────────────────────────────────────────────────────────────

/** How an app offers its operations to an agent. */
export interface AgentSurface {
  /** Tool names are `<prefix>_<id in snake case>`: `threed_add_extrude`, `pcb_fill_zones`. */
  prefix: string;
  /** The app's catalog namespace and its English catalog: an agent reads English. */
  root: string;
  messages: MessageTreeLike;
  /** What every tool of the app takes beside the operation's params: the document it acts on. */
  target: { properties: Readonly<Record<string, JsonSchema>>; required?: readonly string[] };
  /** The target argument that names the document, when it is not `fileId` (a geo project's `project`, a Drive path). */
  file?: string;
  /**
   * The params under one key (`feature`) instead of beside the target, with `extra` fields of that object that are not
   * params (a feature's id and name: where it is added says them). Absent: the params sit beside the target.
   */
  nest?: { key: string; extra?: Readonly<Record<string, JsonSchema>> };
  /** A sentence after every description (what the call writes, what it does not). */
  note?: string;
}

/** What every operation tool of the local host says after its description. */
export const HOST_NOTE =
  "Runs on this computer over the file. A change is written into the file, and a file the operation makes is written beside it, each under your files grant and recorded with your principal first; if the file changed while the operation ran, nothing is written.";

/**
 * An app's surface on the local host (`commandagi mcp`), where a document is a file of a drive and not a Drive id: the
 * argument that names it (`fileId`, or the surface's `file`) is `path` there, and the note says how the host writes. Everything else is the app's declaration,
 * so the host's tool has the fields, bounds and defaults of the platform's. The host's sandbox runs Python and Rust
 * too, so a document the app names by its TSX file (`.3d.tsx`) is named in its three languages.
 */
export function hostSurface(app: AgentSurface): AgentSurface {
  const key = app.file ?? "fileId";
  const { [key]: named, ...rest } = app.target.properties;
  if (!named) return { ...app, note: HOST_NOTE };
  const what = String(named.description ?? "the file")
    .replace(/^Drive (?:id|path) of /, "")
    .replace(/(\.[a-z0-9]+)\.tsx\b/g, "$1.tsx, $1.py or $1.rs");
  const path: JsonSchema = { type: "string", description: `${what[0]!.toUpperCase()}${what.slice(1)}: an address, an absolute path, or a path relative to the folder` };
  return { ...app, file: "path", target: { properties: { path, ...rest }, required: (app.target.required ?? []).map((k) => (k === key ? "path" : k)) }, note: HOST_NOTE };
}

/** An app tool as `packages/applets/<id>/src/tools.ts` lists it (`AppAgentTool` in @commandagi/apps-registry). */
export interface OperationAppTool {
  name: string;
  action: "configure" | "view";
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What an authority operation's tool says to an agent: it will be refused, and why. */
export const AUTHORITY_NOTE = "This makes or moves authority: it needs a proven principal, a person or an agent, and is recorded with it.";

export const operationToolName = (op: Pick<Operation, "id">, app: Pick<AgentSurface, "prefix">): string => `${app.prefix}_${snake(op.id)}`;

/**
 * The agent tool of an operation: its params (the form's keywords as words) beside the app's target arguments, or under
 * `nest.key`, with the definitions they refer to in the schema's `$defs` (each written once: a TopoRef inlined at every
 * use doubled the 3D catalog). A field with a default is not required: the handler fills it.
 */
export function operationAppTool(op: Operation<any, any, any>, app: AgentSurface): OperationAppTool {
  const { prefix } = operationMessages(op);
  const params = withoutFormKeywords(op.params);
  const beside = app.nest ? { ...app.nest.extra } : app.target.properties;
  for (const k of Object.keys(params.properties ?? {}))
    if (beside[k]) throw new Error(`operation ${op.id}: param ${k} is also an argument every ${app.prefix} tool takes`);
  const defaults = defaultsOf(op.params);
  const paramsRequired = (params.required ?? []).filter((k) => defaults[k] === undefined);
  const label = messageIn(app.messages, app.root, op.label);
  const description = messageIn(app.messages, app.root, `${prefix}.description`);
  if (!label || !description) throw new Error(`operation ${op.id}: ${op.label} and ${prefix}.description are in the English catalog`);
  const own: JsonSchema = { type: "object", properties: { ...(app.nest?.extra ?? {}), ...params.properties }, ...(paramsRequired.length ? { required: paramsRequired } : {}), additionalProperties: false };
  const required = [...(app.target.required ?? []), ...(app.nest ? [app.nest.key] : paramsRequired)];
  const properties: Record<string, JsonSchema> = app.nest ? { ...app.target.properties, [app.nest.key]: own } : { ...app.target.properties, ...own.properties };
  // Only the definitions still reached: a derived value's structure is left out with everything only it named.
  const defs = reachedDefs({ properties }, params.$defs ?? {});
  return {
    name: operationToolName(op, app),
    action: op.readOnly ? "view" : "configure",
    description: `${label}: ${description}${app.note ? ` ${app.note}` : ""}${op.authority ? ` ${AUTHORITY_NOTE}` : ""}`,
    inputSchema: {
      type: "object",
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
      ...(Object.keys(defs).length ? { $defs: Object.fromEntries(Object.keys(params.$defs ?? {}).filter((k) => defs[k]).map((k) => [k, defs[k]])) } : {}),
    },
  };
}

export type OperationCall<P extends object = Params> =
  | { ok: true; params: P; target: Record<string, unknown>; extra: Record<string, unknown> }
  | { ok: false; issues: Issue[]; message: string };

/**
 * An agent's arguments to an operation's tool, read as the panel reads its form: the target arguments apart, the
 * schema's defaults and the operation's defaults for this document (`ctx`, when the caller has one) under the given
 * params, hidden fields removed, then validated. A call that does not fit says every way it does not (English, for
 * the agent).
 */
export function readOperationCall<P extends object, C>(op: Operation<P, C, any>, app: Pick<AgentSurface, "target" | "nest">, args: Readonly<Record<string, unknown>>, ctx?: C): OperationCall<P> {
  const target: Record<string, unknown> = {};
  let given: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  const issues: Issue[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (app.target.properties[k]) target[k] = v;
    else if (app.nest && k === app.nest.key) {
      if (v && typeof v === "object" && !Array.isArray(v)) given = { ...(v as Record<string, unknown>) };
      else issues.push({ path: k, code: "type", expected: "object", actual: Array.isArray(v) ? "array" : typeof v });
    } else if (app.nest) issues.push({ path: k, code: "additional" });
    else given[k] = v;
  }
  if (app.nest && args[app.nest.key] === undefined) issues.push({ path: app.nest.key, code: "required" });
  const extraSchema = app.nest?.extra ?? {};
  for (const k of Object.keys(given))
    if (extraSchema[k]) {
      extra[k] = given[k];
      delete given[k];
    }
  const at = app.nest ? `${app.nest.key}/` : "";
  const value = { ...defaultsOf(op.params), ...(ctx !== undefined ? (op.defaults?.(ctx, given as Partial<P>) ?? {}) : {}), ...given };
  issues.push(
    ...validate({ type: "object", properties: app.target.properties, required: app.target.required ?? [], additionalProperties: true }, target),
    ...validate({ type: "object", properties: extraSchema, additionalProperties: true }, extra).map((i) => ({ ...i, path: `${at}${i.path}` })),
    ...checkParams(op, value).issues.map((i) => ({ ...i, path: `${at}${i.path}` })),
  );
  if (issues.length) return { ok: false, issues, message: issues.map(describeIssue).join("; ") };
  return { ok: true, params: visibleValue(op.params, value) as P, target, extra };
}

/**
 * The params a form or a call holds, as they would be applied: hidden fields removed; and every issue. A field with
 * `x-required` that is shown and has no value is an issue (`required`): the form and an agent's call hear the same.
 */
export function checkParams(op: Pick<Operation, "params">, value: Readonly<Record<string, unknown>>): { params: Params; issues: Issue[] } {
  const params = visibleValue(op.params, value);
  const issues = validate(op.params, params);
  for (const [field, raw] of Object.entries(op.params.properties ?? {})) {
    if (params[field] !== undefined || (resolve(raw, op.params.$defs) as JsonSchema)["x-required"] !== true || !shown(raw, params, op.params)) continue;
    if (!issues.some((i) => i.path === field && i.code === "required")) issues.push({ path: field, code: "required" });
  }
  return { params, issues };
}

/** The panel's first value: the schema's defaults, then the operation's for this document, then what is picked now. */
export function initialParams<C>(op: Operation<any, C, any>, ctx: C, picked: Readonly<Record<string, unknown>> = {}): Params {
  return { ...defaultsOf(op.params), ...(op.defaults?.(ctx, picked) ?? {}), ...picked };
}

// ── the palette ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The palette entry of an operation: it opens the op panel (`open`), it does not run with values nobody saw. `t`
 * resolves a full message key. An operation without a form has no entry.
 */
export function operationCommand<C>(op: Operation<any, C, any>, { t, ctx, open }: { t: (key: string) => string; ctx: C; open: (op: Operation<any, C, any>) => void }): StudioCommand | null {
  if (op.form === false) return null;
  return {
    id: `operation.${op.id}`,
    label: t(op.label),
    ...(op.group ? { group: t(op.group) } : {}),
    enabled: op.when ? op.when(ctx) : true,
    run: () => open(op),
  };
}

/** The palette entry (and shortcut) of a tool: it makes the tool active. */
export function toolCommand(tool: Tool<any>, { t, activate, enabled = true }: { t: (key: string) => string; activate: (tool: Tool<any>) => void; enabled?: boolean }): StudioCommand {
  return {
    id: `tool.${tool.id}`,
    label: t(tool.label),
    ...(tool.shortcut ? { shortcut: tool.shortcut } : {}),
    enabled,
    run: () => activate(tool),
  };
}

// ── settings ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const toolSettingKey = (tool: Pick<Tool, "app" | "id">, option: string): string => `${tool.app}.tools.${tool.id}.${option}`;

/** One setting as apps.json declares it (packages/appkit/workbench/apps.js settingsFromJson). */
export interface SettingDeclaration {
  type?: "bool" | "text" | "number";
  oneOf?: readonly unknown[];
  default: unknown;
  title: string;
  min?: number;
  max?: number;
  integer?: boolean;
}

/**
 * Each tool option as a settings.json key, declared for the settings model: the bundle adds these to the app's
 * index.json `settings`, which the workbench registers with defineSettings. Titles are the English catalog's. An option
 * of the open document (`documentOption`: a net, the text to place) is held by the editor and is no setting.
 */
export function toolSettings(tools: readonly Tool<any>[], app: Pick<AgentSurface, "root" | "messages">): Record<string, SettingDeclaration> {
  const out: Record<string, SettingDeclaration> = {};
  for (const tool of tools) {
    const { prefix } = toolMessages(tool);
    for (const [option, s] of Object.entries(tool.options.properties ?? {})) {
      const r = resolve(s, tool.options.$defs);
      if (documentOption(r)) continue;
      const name = messageIn(app.messages, app.root, tool.label);
      const optionName = messageIn(app.messages, app.root, `${prefix}.options.${option}`);
      if (!name || !optionName) throw new Error(`tool ${tool.id}: ${tool.label} and ${prefix}.options.${option} are in the English catalog`);
      const title = `${name}: ${optionName.toLowerCase()}`;
      const kind = optionKind(r);
      const bounds = {
        ...(r.minimum !== undefined || r.exclusiveMinimum !== undefined ? { min: r.minimum ?? r.exclusiveMinimum } : {}),
        ...(r.maximum !== undefined || r.exclusiveMaximum !== undefined ? { max: r.maximum ?? r.exclusiveMaximum } : {}),
      };
      out[toolSettingKey(tool, option)] =
        kind === "choice"
          ? { oneOf: r.enum!, default: r.default, title }
          : kind === "number"
            ? { type: "number", default: r.default, title, ...bounds, ...(typeOf(r) === "integer" ? { integer: true } : {}) }
            : { type: kind, default: r.default, title };
    }
  }
  return out;
}
