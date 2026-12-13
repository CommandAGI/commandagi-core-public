/**
 * **Experiment studios — the ONE document shape behind every live-simulation app**
 * (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Human Body, Chemistry and Geo each grew their own document, their own word for the same thing, and
 * their own sidebar. They are the same surface: a file is **not an object** — it is an EXPERIMENT holding
 * **trials**. A trial is one independently-advancing state with its own parameters and its own view; the
 * body mesh, the molecular geometry and the border polygon are each just one signal a trial emits, and
 * most of the high-dimensional defining data comes from a dataset or an API rather than from the file.
 *
 * That is why there is no `.moleculex` or `.bodyx` "instance" format anywhere in the platform. There is a
 * studio document, and it holds trials:
 *
 * ```
 *   StudioDocument { kind, trials[], view, sources }
 *      └─ StudioTrial { id, name, color, visible, params, state? }
 * ```
 *
 * `params` is a free-form per-domain record because the *parameters* are the domain (a subject's build, a
 * SMILES string, a tariff schedule); `StudioParamGroup` describes how a studio's UI GROUPS them, which is
 * presentation metadata a studio declares, not something this module interprets.
 *
 * ## Two laws this shape encodes
 *
 * 1. **A display choice belongs to the grid; an experimental variable belongs to the trial.** Anything
 *    that changes what the simulation COMPUTES is a `trial.params` entry. Anything that only changes what
 *    you SEE is `document.view` — one record for the whole grid. This is what collapses the twelve left
 *    tabs the three apps carried to two.
 * 2. **The model is a per-trial parameter, not an app setting.** Every studio declares its model as an
 *    ordinary `select` param on the trial, so cross-trial model comparison is expressible everywhere by
 *    construction rather than by each studio remembering to allow it.
 *
 * Pure types + helpers only — no I/O, no React. The shell lives in `deployments/platform/cloudflare/web-app-worker/src/components/studio/`,
 * per-domain descriptors live with each studio, and the file extensions stay per-app (`.humanx`,
 * `.molx`, `.geo.tsx`) because that is how the app shell routes an address to a surface.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import type { InteractionTarget } from "./interaction";

// ─── Kinds ────────────────────────────────────────────────────────────────────

/**
 * The studios that exist today. Open by extension: adding one is a new entry here plus a
 * `StudioDefinition` in app code — never a change to the document shape.
 */
export const STUDIO_KINDS = [
  "human-body",
  "chemistry",
  "geo",
  // The three added when the domains were separated (2026-08-18). Each is a studio for the same reason
  // the first three are: the file is an EXPERIMENT holding trials, and the interesting state is a
  // simulation the trial advances rather than an object the file contains.
  //
  // PHYSICS IS ITS OWN STUDIO, not a tab inside Chemistry. They were one app because they were built
  // together, not because a mechanics experiment and a molecular one share a document: their trials
  // carry different parameters, run different solver families, and are read against different
  // literatures. One app forced a reader to decide which half a control belonged to on every screen.
  "physics",
  // CELL biology, distinct from `human-body` — that studio is anatomy at organ scale, this one is
  // populations of cells with their own mechanics and chemistry. Different rungs of the same ladder,
  // which is exactly the distinction the scale ladder exists to keep honest.
  "biology",
  // Neural dynamics. Named for the organ rather than for a method, because the studio outlives whichever
  // model class is fashionable in it.
  "brain",
] as const;
export type StudioKind = (typeof STUDIO_KINDS)[number];

/** The document extension each studio's experiments are stored under (the app-shell routing key). */
export const STUDIO_EXTENSIONS: Record<StudioKind, string> = {
  "human-body": "humanx",
  chemistry: "molx",
  // The geo studio opens its project manifest, which is code (docs/formats.md § the ontology's files).
  geo: "geo.tsx",
  physics: "physx",
  biology: "biox",
  brain: "brainx",
};

/** The studio a file extension addresses, or null when the extension belongs to no studio. */
export function studioForExtension(ext: string): StudioKind | null {
  const want = ext.replace(/^\./, "").toLowerCase();
  for (const kind of STUDIO_KINDS) if (STUDIO_EXTENSIONS[kind] === want) return kind;
  return null;
}

// ─── Trials ───────────────────────────────────────────────────────────────────

/**
 * The neutral swatch every trial carries, used for the caption dot, the compare series and the tile
 * accent. Deliberately GRAYS, not a colour wheel: `docs/product/DESIGN.md` keeps non-status colour out of
 * the UI, and a trial's identity is its position in the cohort, not a hue. A studio that genuinely needs
 * to encode a status uses `good`/`warn`/`bad` tokens in its readouts instead.
 */
export const TRIAL_SWATCHES = [
  "#8b8b95",
  "#6f6f78",
  "#a3a3ac",
  "#5a5a63",
  "#b6b6bf",
  "#4c4c55",
] as const;

/** The swatch for the nth trial in a cohort — stable, wraps, never random. */
export function trialSwatch(index: number): string {
  return TRIAL_SWATCHES[
    ((index % TRIAL_SWATCHES.length) + TRIAL_SWATCHES.length) % TRIAL_SWATCHES.length
  ]!;
}

/**
 * ONE trial: an independently advancing state with its own parameters and its own view in the grid.
 *
 * `params` and `state` are opaque records rather than a per-domain union because the studio owns their
 * meaning entirely — this module never reads inside them, it only carries, clones and diffs them. Keeping
 * them opaque is what lets a new studio ship without touching core.
 */
export const StudioTrial = lazySchema(() => z.object({
  id: z.string().min(1),
  name: z.string().default("Trial"),
  /** Cohort swatch (see {@link trialSwatch}); stored so reordering never re-colours a running cohort. */
  color: z.string().default(TRIAL_SWATCHES[0]),
  /** Whether this trial renders a view in the grid. Hidden trials keep advancing and keep comparing. */
  visible: z.boolean().default(true),
  /** The EXPERIMENTAL VARIABLES — everything that changes what this trial computes. Domain-owned. */
  params: z.record(z.string(), z.unknown()).default({}),
  /** The live/serialized simulation state, if this studio persists one. Domain-owned. */
  state: z.record(z.string(), z.unknown()).optional(),
  /** Free-form per-trial notes the author writes; never interpreted. */
  note: z.string().optional(),
  createdAt: z.number().optional(),
}));
export type StudioTrial = z.infer<typeof StudioTrial>;

// ─── The document ─────────────────────────────────────────────────────────────

/**
 * How a studio's viewports are LIT and what sits behind them. Purely how the picture is made — no trial
 * reads any of it — so it lives on the document's view beside the grid density, and every studio gets the
 * same three knobs rather than each inventing an "Environment" panel.
 */
export const STUDIO_LIGHTING = ["studio", "clinical", "inspection", "soft", "dramatic"] as const;
export type StudioLighting = (typeof STUDIO_LIGHTING)[number];

/** `auto` follows the app's light/dark theme; `none` leaves the canvas transparent over the app surface. */
export const STUDIO_SKYBOX = [
  "auto",
  "none",
  "studio",
  "natural",
  "home",
  "store",
  "warehouse",
  "factory",
  "space",
] as const;
export type StudioSkybox = (typeof STUDIO_SKYBOX)[number];

export const StudioEnv = lazySchema(() => z.object({
  lighting: z.enum(STUDIO_LIGHTING).default("studio"),
  skybox: z.enum(STUDIO_SKYBOX).default("auto"),
  /** A shadow-catching floor plane under the subject. Off by default — most trials float. */
  ground: z.boolean().default(false),
  /** Orthographic projection instead of perspective. */
  ortho: z.boolean().default(false),
}));
export type StudioEnv = z.infer<typeof StudioEnv>;

/**
 * The grid's DISPLAY state — one record for the whole experiment, never per trial. Anything here changes
 * only what you see; if it changed what a trial computes it would belong in `trial.params` instead.
 */
export const StudioView = lazySchema(() => z.object({
  /** Views per row in the grid (1–4). The user's density choice, persisted with the document. */
  columns: z.number().int().min(1).max(4).default(2),
  /** The studio's own display mode key (e.g. "surface" | "atlas", "bonds" | "electrons"). */
  mode: z.string().optional(),
  /** Studio-declared display toggles by id (turntable, grid, impact overlay, live dynamics, …). */
  toggles: z.record(z.string(), z.boolean()).default({}),
  /**
   * Studio-declared display SELECTS by id → chosen value (the bonds representation, a clothing set). A
   * studio has more than one closed display axis and `mode` is only one slot; a second axis would
   * otherwise have to be encoded as a family of mutually-exclusive toggles, which nothing enforces.
   */
  options: z.record(z.string(), z.string()).default({}),
  /** How the viewports are lit and what is behind them (see {@link StudioEnv}). */
  env: StudioEnv.default({}),
  /**
   * Wall-clock speed multiplier for every live trial (0 = paused). Not a physical parameter — a studio
   * whose temperature is a trial param keeps that separate, so pausing freezes motion without touching
   * the physics.
   *
   * **Defaults to PAUSED.** A studio that persists its solver state into `trial.state` would otherwise
   * start advancing the moment a file opened, and the autosave would write that within seconds — so
   * merely LOOKING at a saved experiment would change it. An experiment opens in the state you left it
   * in; press play to advance.
   */
  speed: z.number().min(0).max(64).default(0),
  /** Whether the cross-trial compare pane (the bottom region) is open. */
  compareOpen: z.boolean().default(false),
  /** Saved camera bookmarks, by name → studio-owned camera record. */
  cameras: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
}));
export type StudioView = z.infer<typeof StudioView>;

/**
 * A studio experiment document. Serialized as the whole file body for `.humanx` / `.molx` (a geo project is its manifest in code, `.geo.tsx`).
 *
 * `sources` records the datasets this experiment leans on so a shared file states its provenance without
 * the reader having to re-derive it — a studio's data usually comes from a library or an API, not from
 * the file, and a file that hides that is a file you cannot check.
 */
export const StudioDocument = lazySchema(() => z.object({
  v: z.literal(1).default(1),
  kind: z.enum(STUDIO_KINDS),
  trials: z.array(StudioTrial).default([]),
  view: StudioView.default({}),
  /** Dataset references this experiment reads (library category ids, drive paths, mount prefixes, urls). */
  sources: z.array(z.string()).default([]),
  /** Studio-level metadata that is neither a trial parameter nor a display choice (safety acks, notes). */
  meta: z.record(z.string(), z.unknown()).default({}),
}));
export type StudioDocument = z.infer<typeof StudioDocument>;

/** An empty experiment of `kind` — the shape a brand-new studio file is created with. */
export function emptyStudioDocument(kind: StudioKind): StudioDocument {
  return StudioDocument.parse({ kind, trials: [], view: {}, sources: [], meta: {} });
}

/** Parse a studio document body; THROWS on a malformed file rather than substituting an empty one — an
 *  unreadable experiment must be stated, never silently replaced with a blank grid the user might save. */
export function parseStudioDocument(text: string, kind: StudioKind): StudioDocument {
  const parsed = StudioDocument.parse(JSON.parse(text));
  if (parsed.kind !== kind) {
    throw new Error(`this file is a ${parsed.kind} experiment, not ${kind}`);
  }
  return parsed;
}

/** Serialize a studio document (stable, pretty — it is user-readable over WebDAV and in Files). */
export function serializeStudioDocument(doc: StudioDocument): string {
  return JSON.stringify(StudioDocument.parse(doc), null, 2) + "\n";
}

// ─── Trial operations (pure; every studio shares them) ────────────────────────

/** A trial by id, or null. */
export function findTrial(doc: StudioDocument, id: string): StudioTrial | null {
  return doc.trials.find((t) => t.id === id) ?? null;
}

/** The trial the grid should focus when `id` is absent or gone — the first VISIBLE trial, else the first. */
export function defaultTrialId(doc: StudioDocument, id?: string | null): string | null {
  if (id && doc.trials.some((t) => t.id === id)) return id;
  return doc.trials.find((t) => t.visible)?.id ?? doc.trials[0]?.id ?? null;
}

/**
 * Append a trial. A new trial DUPLICATES the params of `fromId` (or of the last trial) rather than
 * starting blank: an experiment is a set of controlled perturbations, so "same as that one, then change
 * one thing" is the operation people actually perform. `state` is deliberately NOT copied — a new trial
 * starts at t=0 even when its inputs match.
 */
export function addTrial(
  doc: StudioDocument,
  input: { name?: string; fromId?: string; params?: Record<string, unknown> },
): { doc: StudioDocument; trial: StudioTrial } {
  const base = input.fromId
    ? findTrial(doc, input.fromId)
    : (doc.trials[doc.trials.length - 1] ?? null);
  const index = doc.trials.length;
  const trial = StudioTrial.parse({
    id: `t${index + 1}-${Math.random().toString(36).slice(2, 8)}`,
    name: input.name ?? `Trial ${index + 1}`,
    color: trialSwatch(index),
    visible: true,
    params: { ...(base?.params ?? {}), ...(input.params ?? {}) },
  });
  return { doc: { ...doc, trials: [...doc.trials, trial] }, trial };
}

/** Replace one trial by id (no-op when it is gone). Pure. */
export function updateTrial(
  doc: StudioDocument,
  id: string,
  patch: (t: StudioTrial) => StudioTrial,
): StudioDocument {
  let changed = false;
  const trials = doc.trials.map((t) => {
    if (t.id !== id) return t;
    changed = true;
    return patch(t);
  });
  return changed ? { ...doc, trials } : doc;
}

/** Merge into one trial's params. Pure. */
export function setTrialParams(
  doc: StudioDocument,
  id: string,
  params: Record<string, unknown>,
): StudioDocument {
  return updateTrial(doc, id, (t) => ({ ...t, params: { ...t.params, ...params } }));
}

/** Remove a trial. Removing the LAST trial is allowed — an empty experiment is a real, openable state. */
export function removeTrial(doc: StudioDocument, id: string): StudioDocument {
  return { ...doc, trials: doc.trials.filter((t) => t.id !== id) };
}

/** Toggle a trial's grid visibility. A hidden trial still advances and still appears in Compare. */
export function toggleTrialVisible(doc: StudioDocument, id: string): StudioDocument {
  return updateTrial(doc, id, (t) => ({ ...t, visible: !t.visible }));
}

/** The trials that render a view, in document order. */
export function visibleTrials(doc: StudioDocument): StudioTrial[] {
  return doc.trials.filter((t) => t.visible);
}

// ─── Parameter descriptors (how a studio GROUPS its variables) ────────────────

/**
 * One editable experimental variable inside an expanded trial row. This is presentation metadata a studio
 * DECLARES; core never interprets a value, it only knows how to render the control and where to write.
 */
export type StudioParam =
  /** A bounded continuous variable — rendered as a labelled slider with its formatted value. */
  | {
      kind: "range";
      key: string;
      label: string;
      min: number;
      max: number;
      step?: number;
      unit?: string;
      format?: (v: number) => string;
    }
  /** A small closed set — rendered as a chip row (the condition presets, the event kind). */
  | {
      kind: "choice";
      key: string;
      label: string;
      options: Array<{ value: string; label: string; hint?: string }>;
    }
  /** An open or long set — rendered as a picker that opens a sheet (the model catalog, a SMILES entry). */
  | {
      kind: "select";
      key: string;
      label: string;
      options: Array<{ value: string; label: string; group?: string }>;
      placeholder?: string;
    }
  /** A free string (a SMILES structure, a note). */
  | { kind: "text"; key: string; label: string; placeholder?: string; mono?: boolean }
  /** An on/off experimental variable (NOT a display toggle — those live in the grid toolbar). */
  | { kind: "toggle"; key: string; label: string; hint?: string }
  /** A set of independent flags (visible atlas layers as an INPUT, included species, …). */
  | { kind: "multi"; key: string; label: string; options: Array<{ value: string; label: string }> };

/** The key a param writes into `trial.params`. */
export function paramKey(p: StudioParam): string {
  return p.key;
}

/** A titled group of params inside an expanded trial row (Subject / Conditions / Environment / Model). */
export interface StudioParamGroup {
  id: string;
  label: string;
  params: StudioParam[];
  /** Optional one-line explanation under the group header. */
  note?: string;
}

// ─── Readouts (what a tile caption and the compare pane show) ─────────────────

/**
 * The band a readout is READ AGAINST when the studio can declare one — a physiological normal range, a
 * published tolerance, a spec limit.
 *
 * It is optional and it is the STUDIO's claim, never core's: a peak field strength and a HOMO–LUMO gap
 * have no normal, and inventing one for them would be the worst kind of false precision. Where a band is
 * absent the Trial pane simply drops the reference column rather than showing an empty one.
 */
export interface StudioBand {
  lo: number;
  hi: number;
  /** What this band IS, for the pane's footer ("Teaching reference range", "IPC-2221 class 2"). */
  source?: string;
}

/** One scalar a studio derives from a trial for the caption strip, the details tiles and Compare. */
export interface StudioReadout {
  id: string;
  label: string;
  /** Formatted for display — a studio formats its own units; core never guesses. */
  value: string;
  /** The raw number when there is one, so Compare can sort/chart across trials. */
  numeric?: number;
  unit?: string;
  /** Semantic status, the ONLY colour a readout may carry (docs/product/DESIGN.md). */
  tone?: "good" | "warn" | "bad";
  /**
   * The SECTION this readout belongs to, as the studio's own word for it ("Cardiovascular", "Composition").
   *
   * Grouping is not decoration: Human Body emits 25 probes and every one of them already declares the
   * physiological system it belongs to, so a flat list was throwing away structure the data carried. A
   * readout with no group sorts before every group, in the order the studio emitted it.
   */
  group?: string;
  /** The range this readout is normally read against, when the studio declares one. */
  band?: StudioBand;
}

/**
 * One fact about a trial's DEFINITION — what model ran, what it was calibrated to, what it refuses to do.
 *
 * `note` is the whole reason this is a named type rather than an inline `{label, value}`: some of these
 * values are SENTENCES, not numbers (biology's population-ceiling caveat is 140 characters), and a
 * sentence set in a right-aligned tabular mono column is unreadable however wide the column is. A note
 * takes the pane's full width under its own label, in the sans face. Nothing is ever truncated either
 * way — there are no character limits in this pane.
 */
export interface StudioFact {
  label: string;
  value: string;
  /** Render full-width in the body face: this value is prose, not a measurement. */
  note?: boolean;
}

/**
 * Build the cross-trial comparison matrix the bottom pane renders: one row per readout id, one column per
 * trial, in document order. Trials that do not emit a readout leave a hole rather than a zero — a missing
 * observable and a zero observable are different facts and must not render the same.
 */
export function compareMatrix(
  trials: StudioTrial[],
  readoutsFor: (t: StudioTrial) => StudioReadout[],
): {
  columns: StudioTrial[];
  rows: Array<{ id: string; label: string; unit?: string; cells: Array<StudioReadout | null> }>;
} {
  const byTrial = trials.map((t) => new Map(readoutsFor(t).map((r) => [r.id, r])));
  const order: string[] = [];
  const labels = new Map<string, { label: string; unit?: string }>();
  for (const m of byTrial) {
    for (const [id, r] of m) {
      if (!labels.has(id)) {
        labels.set(id, { label: r.label, unit: r.unit });
        order.push(id);
      }
    }
  }
  return {
    columns: trials,
    rows: order.map((id) => ({
      id,
      label: labels.get(id)!.label,
      unit: labels.get(id)!.unit,
      cells: byTrial.map((m) => m.get(id) ?? null),
    })),
  };
}

// ─── The record (a trial's own timeline) ──────────────────────────────────────

/**
 * **What a trial has recorded of itself** — the extent of its timeline, not the samples.
 *
 * The Trial pane needs three numbers to draw a rail and address a moment on it, and it must never need
 * the samples themselves: a studio's record can be twenty-five probes over an hour, and handing that
 * through a render prop every frame to draw a 3px line would be absurd. So the studio answers "how far
 * does this run go, and how densely" here, and answers "what were the values AT t" through the `at`
 * argument to {@link StudioDefinition.readouts}.
 *
 * A studio that keeps NO record returns null and gets no rail — physics and biology hold one observation
 * for the current session, which is a moment, not a timeline, and drawing a rail over it would claim a
 * history they cannot show.
 */
export interface StudioRecord {
  /** First recorded instant, in the studio's own time unit (whatever its clock counts). */
  t0: number;
  /** Latest recorded instant. Equal to `t0` when only the opening sample exists. */
  t1: number;
  /** How many samples lie between them — the rail's resolution, and an honest density readout. */
  count: number;
  /**
   * The record is BOUNDED and has already dropped its oldest samples, so `t0` is not where the run
   * began. The pane says so rather than presenting a truncated record as a whole one.
   */
  truncated?: boolean;
}

// ─── Reference (what the Trial pane's right column compares against) ──────────

/**
 * **What the right column of the Trial datasheet is measured against.**
 *
 * Calling that column NORMAL only works where a normal exists and is universal — physiology, loosely
 * geo. A peak field strength, a mean shape index or a HOMO–LUMO gap has no normal; what it has is a
 * DISTRIBUTION, and which distribution is the reader's call, not ours. So the column names the reference
 * it is using and the reference is a control, with one rule that is not negotiable:
 *
 * > A value is never marked as unusual against a reference the reader did not choose and cannot see.
 *
 * That is why every resolved column carries its own header and why the pane states the reference in a
 * footer strap. A σ over six trials is descriptive of six trials; a percentile is only as good as the
 * dataset it came from, and both must say so where the number is.
 */
export type StudioReference =
  /** No comparison — the column is dropped entirely. */
  | { kind: "none" }
  /** Each readout's own declared band ({@link StudioBand}). The only kind needing nothing chosen. */
  | { kind: "band" }
  /** Δ against another trial in this experiment, at the same instant. */
  | { kind: "trial"; trialId: string }
  /** z against the cohort itself — mean ± σ over every trial, hidden ones included. */
  | { kind: "cohort" }
  /** Percentile within a mounted dataset's column of the same name. */
  | { kind: "dataset"; path: string };

/** The default: compare against whatever each readout declares, which costs the reader no decision. */
export const DEFAULT_STUDIO_REFERENCE: StudioReference = { kind: "band" };

/** One cell of the reference column. */
export interface StudioReferenceCell {
  /** What the column shows — "60–100", "+74", "+2.1 σ", "p88". Already formatted. */
  text: string;
  /**
   * The value sits outside what this reference calls ordinary — outside a declared band, or |z| ≥ 2.
   * A delta and a percentile never set it: a difference is not a deviation, and a percentile is a
   * position, not a verdict.
   */
  out?: boolean;
}

/** Everything a reference may need beyond the trial's own readouts. */
export interface StudioReferenceContext {
  /** Every trial's readouts, hidden ones included — a comparison that silently drops trials is a lie. */
  cohort?: Array<{ trialId: string; readouts: StudioReadout[] }>;
  /** Measured samples per readout id, when the reference is a mounted dataset. */
  samples?: Record<string, number[]>;
  /** How to render a number in the column. Defaults to a magnitude-aware compact form. */
  format?: (n: number) => string;
}

/**
 * Compact, magnitude-aware default formatting — the same shape the studios use for their own values.
 *
 * An INTEGER prints as an integer, and that rule comes first: a normal band of 60–100 bpm is stated in
 * whole beats, and rendering it "60.0–100" invents a precision the source never claimed. Digits are for
 * numbers that have them.
 */
function compact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const m = Math.abs(n);
  if (m !== 0 && (m >= 1e5 || m < 1e-3)) return n.toExponential(2);
  if (Number.isInteger(n)) return String(n);
  if (m >= 100) return n.toFixed(0);
  if (m >= 10) return n.toFixed(1);
  if (m >= 1) return n.toFixed(2);
  return n.toFixed(3);
}

/** A signed number, with a real minus sign rather than a hyphen. */
function signed(n: number, format: (v: number) => string): string {
  if (n === 0) return format(0);
  return (n > 0 ? "+" : "−") + format(Math.abs(n));
}

/**
 * Resolve the reference column for one trial's readouts.
 *
 * Returns a cell per readout id — ABSENT rather than empty where the reference cannot say anything, so a
 * pane can tell "this reference has no opinion here" from "this reference says zero". An empty result
 * means the column should not be drawn at all.
 */
export function referenceCells(
  reference: StudioReference,
  readouts: StudioReadout[],
  ctx: StudioReferenceContext = {},
): Map<string, StudioReferenceCell> {
  const out = new Map<string, StudioReferenceCell>();
  const format = ctx.format ?? compact;

  switch (reference.kind) {
    case "none":
      return out;

    case "band": {
      for (const r of readouts) {
        if (!r.band) continue;
        const { lo, hi } = r.band;
        const text = lo === hi ? format(lo) : `${format(lo)}–${format(hi)}`;
        const numeric = r.numeric;
        const outside =
          numeric !== undefined && Number.isFinite(numeric) && (numeric < lo || numeric > hi);
        out.set(r.id, outside ? { text, out: true } : { text });
      }
      return out;
    }

    case "trial": {
      const other = ctx.cohort?.find((c) => c.trialId === reference.trialId);
      if (!other) return out;
      const by = new Map(other.readouts.map((r) => [r.id, r]));
      for (const r of readouts) {
        const mine = r.numeric;
        const theirs = by.get(r.id)?.numeric;
        if (mine === undefined || theirs === undefined) continue;
        if (!Number.isFinite(mine) || !Number.isFinite(theirs)) continue;
        out.set(r.id, { text: signed(mine - theirs, format) });
      }
      return out;
    }

    case "cohort": {
      const cohort = ctx.cohort ?? [];
      for (const r of readouts) {
        const mine = r.numeric;
        if (mine === undefined || !Number.isFinite(mine)) continue;
        const values = cohort
          .map((c) => c.readouts.find((x) => x.id === r.id)?.numeric)
          .filter((v): v is number => v !== undefined && Number.isFinite(v));
        // Two trials is the floor for a spread, and a zero spread has no z — both say nothing rather
        // than dividing by zero and reporting an Infinity as if it were a finding.
        if (values.length < 2) continue;
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
        const sd = Math.sqrt(variance);
        if (!(sd > 0)) continue;
        const z = (mine - mean) / sd;
        const cell: StudioReferenceCell = { text: `${signed(z, (v) => v.toFixed(1))} σ` };
        out.set(r.id, Math.abs(z) >= 2 ? { ...cell, out: true } : cell);
      }
      return out;
    }

    case "dataset": {
      const samples = ctx.samples ?? {};
      for (const r of readouts) {
        const mine = r.numeric;
        const column = samples[r.id];
        if (mine === undefined || !Number.isFinite(mine) || !column || column.length === 0)
          continue;
        const finite = column.filter((v) => Number.isFinite(v));
        if (!finite.length) continue;
        const below = finite.filter((v) => v < mine).length;
        const equal = finite.filter((v) => v === mine).length;
        // Mid-rank, so a value equal to every sample lands at p50 rather than at p0 or p100.
        const pct = Math.round(((below + equal / 2) / finite.length) * 100);
        out.set(r.id, { text: `p${pct}` });
      }
      return out;
    }
  }
}

// ─── Entity selection (the RHS Entity tab) ────────────────────────────────────

/**
 * What the user picked INSIDE a trial's view — an atom, an organ, a country, a trade route. The studio
 * resolves its own hit into this shape; the shell only knows there is one selection at a time and that it
 * belongs to exactly one trial.
 */
/** One thing a gesture resolved to, when a gesture resolved to several. */
export interface StudioPick {
  /** Studio-owned id, stable enough to re-select after a rebuild. */
  id: string;
  label: string;
  facts: Array<{ label: string; value: string; mono?: boolean }>;
}

export interface StudioEntity {
  trialId: string;
  /** Studio-owned id of the picked thing, stable enough to re-select after a rebuild. */
  id: string;
  label: string;
  /** A short kind word shown under the label ("Atom", "Chokepoint", "Organ"). */
  kind?: string;
  /** Ordered key/value facts rendered in the Entity tab. */
  facts: Array<{ label: string; value: string; mono?: boolean }>;
  /** Where these facts came from, when the studio can say (a dataset, a provider, a model). */
  provenance?: string;
  /**
   * EVERY thing this gesture resolved to, when it resolved to more than one — a lasso rather than a tap.
   *
   * Present only for a multi-pick, so a studio that only ever taps is untouched. When it is present the
   * fields above describe the SELECTION (a label counting it, and whatever is true of all of it) and
   * these describe its members; the pane renders one section each.
   *
   * A selection is not a list of separate selections: it is one answer to one gesture, which is why it
   * travels as one entity with members rather than as an array of entities. The alternative — several
   * entities and a notion of "the current one" — is a second selection model to keep in step with the
   * first, and the Entity tab shows one thing at a time by construction.
   */
  picks?: StudioPick[];
}

/**
 * A studio pick as the PLATFORM's model target ({@link InteractionTarget}) — the same shape a 3D
 * viewport, a sheet range and a Draw node resolve a gesture to.
 *
 * The four identity fields of a `StudioEntity` were always an `InteractionTarget` wearing different
 * names; only `facts` and `provenance` are genuinely the studio's. Stating the conversion here is what
 * lets a studio selection reach the deixis channel, and therefore the agent: without it, "what did the
 * user just circle?" answers with a rectangle in screen coordinates in every studio, while every other
 * editor in the product answers with the thing itself.
 *
 * The address is `trial/<trialId>/<entity id>` so it is unique across a cohort — the same atom index in
 * two trials is two different picks, which is the entire point of a cohort.
 */
export function studioEntityTarget(entity: StudioEntity): InteractionTarget {
  return {
    path: `trial/${entity.trialId}/${entity.id}`,
    label: entity.label,
    ...(entity.kind ? { kind: entity.kind } : {}),
  };
}

// ─── Templates ────────────────────────────────────────────────────────────────

/**
 * A TEMPLATE is a named cohort: several trials that differ in exactly one declared variable.
 *
 * It lives here rather than in app code because it is the same idea in every studio and because a
 * template is pure data — a name, a question, and a list of trial params. What each studio contributes
 * is the params, which are the domain.
 *
 * Why templates exist at all: an empty grid asks the user to invent both the protocol and the
 * comparison before they have seen either. The interesting thing about an experiment is the CONTRAST
 * between its trials, so the first screen should show one.
 */
export interface StudioTemplateTrial {
  /**
   * A STABLE id for the trial's name, resolved against `app.studio.template.<template>.trials.<id>`
   * at the surface that seeds the document. It was the literal name until 2026-08-13, which put 24
   * English strings in a locale-free package and baked them into every document a template created.
   */
  nameId: string;
  params: Record<string, unknown>;
}

export interface StudioTemplate {
  /** Stable slug — the `?template=` key, so a template is addressable and shareable. */
  id: string;
  studio: StudioKind;
  /**
   * NOT HERE: `label`, `question` and `varies` — the three sentences a template card shows.
   *
   * They were fields on this interface, which made a locale-free package the source of the gallery's
   * copy: `TemplateGallery` rendered `template.label` verbatim, so a Spanish viewer read "Heat stress
   * ladder". A module-scope registry is evaluated before any locale exists, so they could not be
   * translated where they sat. They are `app.studio.template.<id>.{label,question,varies}` now,
   * resolved by `id` at the gallery — the same stable-id shape the viewer and provider registries use.
   *
   * The gallery builds them into an exhaustive lookup, so a template added without copy is a
   * typecheck error there rather than a raw key on a card.
   */
  trials: StudioTemplateTrial[];
  /** Display state the cohort opens with (a view mode, a toggle). Never a computed parameter. */
  view?: Partial<StudioView>;
  /** A studio whose trials are FILES (geo) seeds them instead of declaring them; this names that path. */
  seed?: "geo-project";
}

/**
 * Build a template's document. Trials get stable, index-derived ids and swatches, so two people creating
 * the same template get byte-identical files — which is what makes a template a shared starting point
 * rather than a snapshot of whoever made it first.
 *
 * `trialName` resolves a trial's `nameId` to a word. The caller supplies it because this package has
 * no locale, and because the name is written INTO the document: seeding it in the creator's language
 * is the same rule the thread-title seeds follow. Byte-identical still holds per locale, which is the
 * property that mattered — two people in the same language get the same file.
 */
export function buildTemplateDocument(
  template: StudioTemplate,
  trialName: (nameId: string) => string,
): StudioDocument {
  const base = emptyStudioDocument(template.studio);
  return StudioDocument.parse({
    ...base,
    trials: template.trials.map((trial, index) =>
      StudioTrial.parse({
        id: `${template.id}-${index + 1}`,
        name: trialName(trial.nameId),
        color: trialSwatch(index),
        params: trial.params,
      }),
    ),
    view: { ...base.view, ...(template.view ?? {}) },
    meta: { ...base.meta, template: template.id },
  });
}
