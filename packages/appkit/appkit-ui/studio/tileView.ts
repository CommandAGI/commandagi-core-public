/**
 * **One trial's own view** — its display settings, stored as a DIFF against the experiment's.
 *
 * A studio's view config is document-level by law 1 (docs/product/EXPERIMENT_STUDIOS.md): it changes what
 * you see, never what a trial computes, so it lives on `document.view` and not in `trial.params`. Wanting
 * one trial lit differently, or drawn with a different stratum, does not change that — it is still a
 * display choice, so it stays on `document.view` and is keyed by trial rather than being smuggled into
 * the trial's parameters, where it would silently become an experimental variable and start appearing in
 * Compare as a difference between trials.
 *
 * ## "Tile" scope and "trial" scope are ONE scope, edited from two surfaces
 *
 * The keys are named `tile:` because the first surface to write them was the gear on a tile. There is
 * exactly one tile per visible trial and it is keyed by trial id, so "this tile's layers" and "this
 * trial's layers" were never two facts — a second per-trial display store would be the same value under
 * a second name, and the two would disagree within a day.
 *
 * They cannot collide because the FIELDS are disjoint by control group, not by luck:
 *
 * | surface | writes |
 * | --- | --- |
 * | the Parameters panel, inside a trial's box | every `group: "layers"` control (`mode`, `o:…`, `t:…`) |
 * | the tile's gear (⚙ → View · one trial) | every `group: "view"` control, plus `e:…` environment |
 *
 * One marker (`tile:<id>`) says "this trial's view has settings of its own" for both, and clearing the
 * last field of either surface drops it again.
 *
 * ## The storage rule: a tile that has never been customised stores NOTHING
 *
 * The obvious shape — `trial.view: StudioView` — is the one that rots. Every trial would carry a full
 * copy of the defaults the moment it existed, the file would fill with redundant records of the current
 * default, and changing the experiment's lighting would move nothing, because every tile would already be
 * holding its own stale copy of the old value.
 *
 * So an override is a SPARSE, FLAT DIFF in the two records `StudioView` already carries:
 *
 * ```
 *   toggles["tile:<id>"]            the tile has its own view config at all ("Use default" unchecked)
 *   options["tile:<id>:mode"]       its display mode
 *   options["tile:<id>:o:<ctrl>"]   one display select
 *   options["tile:<id>:e:lighting"] one environment select   (…:e:skybox likewise)
 *   toggles["tile:<id>:t:<ctrl>"]   one display flag
 *   toggles["tile:<id>:e:ground"]   one environment flag     (…:e:ortho likewise)
 * ```
 *
 * Only keys the user actually changed exist. Everything else resolves through to the document, so
 * changing the experiment's default still moves every tile that is on "use default" **and** every field a
 * customised tile has not personally overridden. Re-checking "use default" deletes the tile's keys, which
 * returns the document byte-for-byte to the state it had before the tile was ever touched.
 *
 * Resolution returns the document's own `view` OBJECT (identity, not a copy) whenever there is nothing to
 * apply, so a studio stepping a solver at 60fps allocates nothing for a feature it is not using.
 */
import type { StudioDocument, StudioView } from "@commandagi/primitives";
import type { StudioDisplayControl } from "./types";

/** Namespace every per-tile key sits under. Nothing else in `view.toggles`/`view.options` may use it. */
const TILE = "tile:";

const markerKey = (trialId: string) => `${TILE}${trialId}`;
const fieldKey = (trialId: string, field: string) => `${TILE}${trialId}:${field}`;

/** Environment knobs that are selects (stored in `options`) and flags (stored in `toggles`). */
const ENV_SELECTS = ["lighting", "skybox"] as const;
const ENV_FLAGS = ["ground", "ortho"] as const;

/** What a scope-aware surface (the View sheet, a tile's gear) is editing. */
export type StudioViewScope =
  | { kind: "document" }
  | { kind: "tile"; trialId: string; trialName: string };

/** Whether this tile has its own view config — i.e. "Use default" is UNCHECKED. */
export function tileHasOwnView(view: StudioView, trialId: string): boolean {
  return view.toggles[markerKey(trialId)] === true;
}

/** True when nothing anywhere in this document is per-tile — the fast path for the common case. */
function noTileKeys(view: StudioView): boolean {
  for (const k in view.toggles) if (k.startsWith(TILE)) return false;
  for (const k in view.options) if (k.startsWith(TILE)) return false;
  return true;
}

function withoutTileKeys<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k in record) if (!k.startsWith(TILE)) out[k] = record[k]!;
  return out;
}

/**
 * The view ONE tile is drawn with: the document's, with that tile's overrides applied over it.
 *
 * The per-tile keys are stripped from the result, so a studio's renderer sees an ordinary `StudioView`
 * and can never read another tile's settings by accident.
 */
export function resolveTileView(view: StudioView, trialId: string): StudioView {
  if (noTileKeys(view)) return view;

  const own = tileHasOwnView(view, trialId);
  const toggles = withoutTileKeys(view.toggles);
  const options = withoutTileKeys(view.options);
  if (!own) return { ...view, toggles, options };

  const prefix = `${TILE}${trialId}:`;
  const env = { ...view.env };
  let mode = view.mode;

  for (const key in view.options) {
    if (!key.startsWith(prefix)) continue;
    const field = key.slice(prefix.length);
    const value = view.options[key]!;
    if (field === "mode") mode = value;
    else if (field.startsWith("o:")) options[field.slice(2)] = value;
    else if (field === "e:lighting") env.lighting = value as StudioView["env"]["lighting"];
    else if (field === "e:skybox") env.skybox = value as StudioView["env"]["skybox"];
  }
  for (const key in view.toggles) {
    if (!key.startsWith(prefix)) continue;
    const field = key.slice(prefix.length);
    const value = view.toggles[key]!;
    if (field.startsWith("t:")) toggles[field.slice(2)] = value;
    else if (field === "e:ground") env.ground = value;
    else if (field === "e:ortho") env.ortho = value;
  }

  return { ...view, mode, toggles, options, env };
}

/** The document a tile's renderer is handed: identical to the real one unless this tile diverges. */
export function tileDocument(doc: StudioDocument, trialId: string): StudioDocument {
  const view = resolveTileView(doc.view, trialId);
  return view === doc.view ? doc : { ...doc, view };
}

/** Drop every key belonging to this tile — the "Use default" box going back on. */
function clearTile(view: StudioView, trialId: string): StudioView {
  const prefix = `${TILE}${trialId}`;
  const keep = (k: string) => !(k === prefix || k.startsWith(`${prefix}:`));
  const toggles: Record<string, boolean> = {};
  for (const k in view.toggles) if (keep(k)) toggles[k] = view.toggles[k]!;
  const options: Record<string, string> = {};
  for (const k in view.options) if (keep(k)) options[k] = view.options[k]!;
  return { ...view, toggles, options };
}

/**
 * Check / uncheck "Use the experiment's view settings" for one tile.
 *
 * Unchecking writes ONE key — the marker. The tile still draws exactly as it did, because it has
 * overridden nothing yet; it simply now has a scope of its own to put an override in.
 */
export function setTileUsesDefault(
  doc: StudioDocument,
  trialId: string,
  usesDefault: boolean,
): StudioDocument {
  if (usesDefault) return { ...doc, view: clearTile(doc.view, trialId) };
  if (tileHasOwnView(doc.view, trialId)) return doc;
  return {
    ...doc,
    view: { ...doc.view, toggles: { ...doc.view.toggles, [markerKey(trialId)]: true } },
  };
}

/** One field of one tile's view. Writing any of these implies the tile has its own view config. */
export type TileViewPatch =
  | { kind: "mode"; value: string }
  | { kind: "option"; id: string; value: string }
  | { kind: "toggle"; id: string; value: boolean }
  | { kind: "env"; field: (typeof ENV_SELECTS)[number]; value: string }
  | { kind: "envFlag"; field: (typeof ENV_FLAGS)[number]; value: boolean };

/** Write one field of one tile's view, leaving every field it has not touched on the document default. */
export function patchTileView(
  doc: StudioDocument,
  trialId: string,
  patch: TileViewPatch,
): StudioDocument {
  const toggles = { ...doc.view.toggles, [markerKey(trialId)]: true };
  const options = { ...doc.view.options };
  switch (patch.kind) {
    case "mode":
      options[fieldKey(trialId, "mode")] = patch.value;
      break;
    case "option":
      options[fieldKey(trialId, `o:${patch.id}`)] = patch.value;
      break;
    case "toggle":
      toggles[fieldKey(trialId, `t:${patch.id}`)] = patch.value;
      break;
    case "env":
      options[fieldKey(trialId, `e:${patch.field}`)] = patch.value;
      break;
    case "envFlag":
      toggles[fieldKey(trialId, `e:${patch.field}`)] = patch.value;
      break;
  }
  return { ...doc, view: { ...doc.view, toggles, options } };
}

/**
 * The FIELD NAMES one display control occupies in a trial's view scope.
 *
 * The encoding lives here rather than in the panel that calls it: a `multi` is a family of independent
 * flags, so it owns one field per option, and a surface that had to know that would be a second place
 * the key format is written down.
 */
export function displayControlFields(control: StudioDisplayControl): string[] {
  switch (control.kind) {
    case "mode":
      return ["mode"];
    case "select":
      return [`o:${control.id}`];
    case "toggle":
      return [`t:${control.id}`];
    case "multi":
      return control.options.map((o) => `t:${control.id}:${o.value}`);
    case "action":
    // A bare `PanelAction` omits its discriminant, so "no kind" is the action case (which owns no view
    // field — it acts, it does not store).
    case undefined:
      return [];
  }
}

/** Which of this trial's view fields are overridden — what a scope line reads to say "overridden". */
export function tileOverridesField(view: StudioView, trialId: string, field: string): boolean {
  const key = fieldKey(trialId, field);
  return key in view.toggles || key in view.options;
}

/** True when ANY of `fields` is overridden for this trial. */
export function tileOverridesAny(
  view: StudioView,
  trialId: string,
  fields: readonly string[],
): boolean {
  return fields.some((f) => tileOverridesField(view, trialId, f));
}

/**
 * Put these fields back on the experiment's default by deleting the trial's copies of them.
 *
 * Dropping the LAST field also drops the marker, so a trial that has been reset stores nothing at all —
 * the same invariant `setTileUsesDefault(…, true)` holds, reached one field at a time.
 */
export function clearTileFields(
  doc: StudioDocument,
  trialId: string,
  fields: readonly string[],
): StudioDocument {
  const drop = new Set(fields.map((f) => fieldKey(trialId, f)));
  const toggles: Record<string, boolean> = {};
  let changed = false;
  for (const k in doc.view.toggles) {
    if (drop.has(k)) changed = true;
    else toggles[k] = doc.view.toggles[k]!;
  }
  const options: Record<string, string> = {};
  for (const k in doc.view.options) {
    if (drop.has(k)) changed = true;
    else options[k] = doc.view.options[k]!;
  }
  if (!changed) return doc;

  const prefix = `${TILE}${trialId}:`;
  const empty =
    !Object.keys(toggles).some((k) => k.startsWith(prefix)) &&
    !Object.keys(options).some((k) => k.startsWith(prefix));
  if (empty) delete toggles[markerKey(trialId)];
  return { ...doc, view: { ...doc.view, toggles, options } };
}

/**
 * Drop overrides belonging to trials that no longer exist.
 *
 * Removing a trial otherwise leaves its keys behind forever — invisible, un-editable, and re-adopted by
 * the next trial that happened to be given the same id.
 */
export function pruneTileViews(doc: StudioDocument): StudioDocument {
  const live = new Set(doc.trials.map((t) => t.id));
  const orphan = (k: string) => {
    if (!k.startsWith(TILE)) return false;
    const rest = k.slice(TILE.length);
    const id = rest.includes(":") ? rest.slice(0, rest.indexOf(":")) : rest;
    return !live.has(id);
  };
  const toggles: Record<string, boolean> = {};
  let changed = false;
  for (const k in doc.view.toggles) {
    if (orphan(k)) changed = true;
    else toggles[k] = doc.view.toggles[k]!;
  }
  const options: Record<string, string> = {};
  for (const k in doc.view.options) {
    if (orphan(k)) changed = true;
    else options[k] = doc.view.options[k]!;
  }
  return changed ? { ...doc, view: { ...doc.view, toggles, options } } : doc;
}
