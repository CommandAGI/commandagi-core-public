/**
 * **Parameter scopes** — one experiment-wide default, one SPARSE per-trial override, for the
 * experimental variables (docs/product/EXPERIMENT_STUDIOS.md §2).
 *
 * This is the same mechanism `./tileView.ts` already implements for display state, applied to the other
 * half of the Parameters panel. Read that file first: the storage rule is identical and deliberately so,
 * because two override mechanisms with two different rot-modes is exactly what one panel is meant to
 * stop.
 *
 * ## The storage rule: a trial that has never overridden a parameter stores NOTHING for it
 *
 * `trial.params` stops being "this trial's parameters" and becomes "the parameters this trial states
 * DIFFERENTLY from the experiment". The experiment's own values live once, on the document:
 *
 * ```
 *   doc.meta["params:defaults"]   the experiment-wide default for every parameter
 *   trial.params                  the sparse diff — only keys this trial personally set
 * ```
 *
 * A trial that has overridden nothing has `params: {}`, and every value it computes with comes from the
 * default — so moving the default moves it, which is the entire point. A trial that overrides one field
 * of a nested group (`body.gender`) stores that one field and still follows the default for its
 * siblings, which is why the merge is DEEP for plain objects. Arrays replace wholesale: a `multi` param
 * is one value that happens to be a set, and half-inheriting a set is not a thing a user can reason
 * about.
 *
 * Resolution returns the trial (and the document) by IDENTITY when there is nothing to apply, so a
 * studio stepping a solver at 60fps allocates nothing for a feature it is not using.
 *
 * ## Why `meta` and not a first-class field
 *
 * `StudioDocument` in `packages/domain/core/src/studio.ts` has no `defaults` slot, and `meta` is exactly the
 * record it keeps for "studio-level state that is neither one trial's parameter nor a display choice".
 * An experiment default is precisely that: it is not any trial's value until a trial fails to override
 * it. Promoting it to a declared field is a two-line change in core the day core is being edited
 * anyway; nothing here has to move when it happens, because every reader goes through
 * {@link experimentDefaults}.
 */
import { updateTrial, type StudioDocument, type StudioTrial } from "@commandagi/primitives";

/** Where the experiment's parameter defaults sit inside `doc.meta`. */
export const PARAM_DEFAULTS_KEY = "params:defaults";

/** One frozen empty record, so "no defaults" is a stable identity and never a fresh allocation. */
const NO_DEFAULTS: Record<string, unknown> = Object.freeze({});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The experiment-wide parameter defaults — the values every trial inherits until it says otherwise. */
export function experimentDefaults(doc: StudioDocument): Record<string, unknown> {
  const raw = doc.meta[PARAM_DEFAULTS_KEY];
  return isPlainObject(raw) ? raw : NO_DEFAULTS;
}

/** True when this experiment has no defaults at all — the fast path, and the state a new file is in. */
function noDefaults(doc: StudioDocument): boolean {
  for (const _ in experimentDefaults(doc)) return false;
  return true;
}

/**
 * The default record with `patch` merged in, one key deep — `patch` is what {@link patchPath} produces,
 * so a nested edit arrives as `{ body: { …everything the default already had…, gender: 0.2 } }`.
 */
export function setExperimentDefaults(
  doc: StudioDocument,
  patch: Record<string, unknown>,
): StudioDocument {
  const next = { ...experimentDefaults(doc), ...patch };
  return { ...doc, meta: { ...doc.meta, [PARAM_DEFAULTS_KEY]: next } };
}

/** Drop one default. Every trial that was not overriding it falls back to the studio's own fallback. */
export function clearExperimentDefault(doc: StudioDocument, key: string): StudioDocument {
  const next = omitPath(experimentDefaults(doc), key);
  return { ...doc, meta: { ...doc.meta, [PARAM_DEFAULTS_KEY]: next } };
}

/** Deep-merge for parameter records: plain objects compose, everything else (arrays included) replaces. */
function mergeParams(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const key in over) {
    const b = out[key];
    const o = over[key];
    out[key] = isPlainObject(b) && isPlainObject(o) ? mergeParams(b, o) : o;
  }
  return out;
}

/**
 * The parameters one trial actually computes with: the experiment's defaults, with that trial's own
 * overrides applied over them. Returns the trial ITSELF when the experiment has no defaults.
 */
export function resolveTrialParams(doc: StudioDocument, trial: StudioTrial): StudioTrial {
  if (noDefaults(doc)) return trial;
  return { ...trial, params: mergeParams(experimentDefaults(doc), trial.params) };
}

/**
 * The document every READER is handed: identical to the real one unless the experiment has defaults, in
 * which case every trial carries its resolved parameters.
 *
 * Writers must keep using the raw document. Folding the resolved values back into the file is the one
 * failure this design exists to prevent: it would copy the default onto every trial, after which moving
 * the default would move nothing.
 */
export function resolveDocumentParams(doc: StudioDocument): StudioDocument {
  if (noDefaults(doc)) return doc;
  return { ...doc, trials: doc.trials.map((t) => resolveTrialParams(doc, t)) };
}

/** Whether this trial states its own value for `key` (a dot path) rather than following the experiment. */
export function hasTrialOverride(trial: StudioTrial, key: string): boolean {
  return hasPath(trial.params, key);
}

/** How many of `keys` this trial overrides — what the trial's scope line counts. */
export function countTrialOverrides(trial: StudioTrial, keys: string[]): number {
  let n = 0;
  for (const key of keys) if (hasPath(trial.params, key)) n++;
  return n;
}

/** Put one parameter back on the experiment's default by DELETING the trial's copy of it. */
export function clearTrialOverride(
  doc: StudioDocument,
  trialId: string,
  key: string,
): StudioDocument {
  return updateTrial(doc, trialId, (t) => ({ ...t, params: omitPath(t.params, key) }));
}

// ─── Dot paths ────────────────────────────────────────────────────────────────
//
// A param key may be a DOT PATH into a nested params object (`body.gender`). Domains genuinely have
// grouped inputs — a subject's body form, a scenario's horizon — and flattening them into `body_gender`
// would make the serialized experiment worse to read for the sake of the control layer. Reading,
// patching and DELETING that path is the scope layer's own job, so neither core nor the shell has to
// understand the shape of any domain's parameters.

/** The value at `key`, or undefined. */
export function readPath(values: Record<string, unknown>, key: string): unknown {
  if (!key.includes(".")) return values[key];
  let cursor: unknown = values;
  for (const segment of key.split(".")) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/** Whether `key` is PRESENT — the difference between "overrides it with undefined" and "does not". */
export function hasPath(values: Record<string, unknown>, key: string): boolean {
  const segments = key.split(".");
  let cursor: unknown = values;
  for (const segment of segments) {
    if (!isPlainObject(cursor) || !(segment in cursor)) return false;
    cursor = cursor[segment];
  }
  return true;
}

/** The minimal patch that sets `key` to `value`, rooted at the path's FIRST segment. */
export function patchPath(
  values: Record<string, unknown>,
  key: string,
  value: unknown,
): Record<string, unknown> {
  if (!key.includes(".")) return { [key]: value };
  const [head, ...rest] = key.split(".");
  const existing = values[head!];
  const base = isPlainObject(existing) ? { ...existing } : {};
  let cursor = base;
  for (let i = 0; i < rest.length - 1; i++) {
    const segment = rest[i]!;
    const child = cursor[segment];
    cursor[segment] = isPlainObject(child) ? { ...child } : {};
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[rest[rest.length - 1]!] = value;
  return { [head!]: base };
}

/**
 * `values` without `key`. Emptied ancestors are dropped too, so putting a trial's last overridden field
 * back on the default leaves `params: {}` rather than `params: { body: {} }` — a record of nothing,
 * which is how a "stores nothing" invariant quietly stops being true.
 */
export function omitPath(values: Record<string, unknown>, key: string): Record<string, unknown> {
  const [head, ...rest] = key.split(".");
  if (!(head! in values)) return values;
  if (rest.length === 0) {
    const { [head!]: _dropped, ...keep } = values;
    return keep;
  }
  const child = values[head!];
  if (!isPlainObject(child)) return values;
  const next = omitPath(child, rest.join("."));
  if (next === child) return values;
  if (Object.keys(next).length === 0) {
    const { [head!]: _dropped, ...keep } = values;
    return keep;
  }
  return { ...values, [head!]: next };
}
