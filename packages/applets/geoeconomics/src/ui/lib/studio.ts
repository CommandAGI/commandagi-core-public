/**
 * **Geo as an experiment studio** — the projection between the file-backed project and the shared
 * `StudioDocument` (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Geo is the studio whose domain state is genuinely a FOLDER OF FILES: datasets, layers, models,
 * scenarios, simulations, views and reports are all real documents you can open, edit, share and link.
 * That is a good property and this conversion does not take it away. The `.geo.tsx` manifest stays the
 * project, the files stay the source of truth, and what changes is only the surface:
 *
 *   scenario file  →  a TRIAL
 *   its latest run →  that trial's STATE
 *   layers/camera  →  the grid's display state
 *
 * So the studio document Geo hands the shell is a **projection**, rebuilt from the store, and the
 * shell's edits are interpreted back onto files. Six left tabs and four right tabs collapse without a
 * single file moving:
 *
 *  - **Files** was the project folder — which is the file tier of the Data tab's pin cascade.
 *  - **Scenarios** are the trials.
 *  - **Models** was a document-level picker; the model is a trial parameter now, which is what makes
 *    "same events, two models" one experiment rather than two projects.
 *  - **Layers**, **Configure** and **Views** change what is drawn, never what is computed, so they are
 *    display controls in the grid toolbar.
 *  - **Inspect** is the Entity tab — it is the canonical one, and an atom and a country are the same
 *    question asked of different domains.
 *  - **Scenario** splits: authoring its events is a trial parameter; the run's results are Trial
 *    details. **Activity** is that trial's run log, which is its provenance.
 *
 * ## What a TILE is
 *
 * A tile is a TRIAL, and trials run distinct dynamics — that is what the grid is for, and geo used to
 * violate it: trials were projected one-per-scenario-file and every tile drew the same store-owned globe,
 * so eight tiles showed eight copies of one map differing only in which data you happened to be reading
 * off them. Three things were conflated, and they are now separate:
 *
 *   - the **trial** — what is computed: its events, its model, its horizon, its engaged dynamics;
 *   - its **data source** — which layer it reads. A property OF the trial, and deliberately not unique:
 *     "the same territory under two dynamics" is the comparison a cohort exists to make, so two trials
 *     naming one source is normal rather than a mistake to deduplicate;
 *   - its **view mode** — globe / map / chart / table. Display state on the DOCUMENT, and per tile through
 *     the shell's tile-scope overrides (`components/studio/tileView.ts`), so one source can be shown two
 *     ways side by side.
 *
 * None of the three is forced to be unique, and the tile's identity is the pair (trial, its view mode).
 *
 * Pure — no React, no store import. The component supplies the file listing it reads.
 */
import {
  StudioEnv,
  type StudioDocument,
  type StudioParamGroup,
  type StudioReadout,
  type StudioTrial,
} from "@commandagi/primitives";
// The deep path, not the `@/components/studio` barrel: that barrel re-exports React components, and this
// module is pure by contract (and tested in a node environment).
import { PARAM_DEFAULTS_KEY, experimentDefaults } from "@commandagi/appkit-ui/studio/paramScope";
import { formatDate, formatNumber, type FormatContext } from "@commandagi/primitives/format";
import { seriesReadouts, type GeoSeriesSummary } from "@commandagi/app-geoeconomics/series";
import { GEO_DYNAMICS_OPTIONS, type GeoDynamics } from "@commandagi/app-geoeconomics/stageGraph";
import { geoTypeForPath } from "@commandagi/app-geoeconomics/schemas";
import {
  territoryLayer,
  territoryPalette,
  type TerritoryLayer,
  type TerritoryPalette,
} from "@commandagi/app-geoeconomics/territoryColors";

/** Whether a path is a scenario of a geo project: its code, `<name>.scenario.tsx` (or `.py`, `.rs`). */
export const isScenarioPath = (path: string): boolean => geoTypeForPath(path) === "scenario";

/** The trial id the BASELINE occupies. Baseline is a real trial, not an absence of one: it is the thing
 *  every other trial is a delta against, and hiding it behind "no scenario selected" is what made the
 *  old impact overlay a toggle instead of a comparison. */
export const BASELINE_TRIAL = "baseline";

export interface GeoTrialParams {
  /** Project-relative path of the scenario file this trial runs, or "" for the baseline. */
  scenario: string;
  /** Path of the model's `.geomodel.tsx` — PER TRIAL, so model comparison is one experiment. */
  model: string;
  /** Forecast horizon in months. */
  horizonMonths: number;
  /** Trade elasticity the run is parameterised with. */
  elasticity: number;
  /**
   * The trial's DATA SOURCE: the project-relative path of the `.geolayer.tsx` it reads, or "" for the project's
   * shared layer stack (what the Layers tab switches on).
   *
   * Shared by design. Two trials naming one source is the ordinary case — the same territory studied under
   * two sets of dynamics — so nothing here deduplicates them, and nothing requires a trial to own a source
   * nobody else reads.
   */
  source: string;
  /**
   * The dynamics this trial engages — what actually RUNS over its entities, and the reason two tiles are
   * two tiles. Chained in the order the stage graph declares (flow → impact → game).
   */
  dynamics: GeoDynamics[];
  /**
   * The strategic complementarity λ the `game` dynamic is settled at — the ONE behavioural parameter geo
   * asks a user to declare, and the reason it is a parameter rather than a constant is that there is no
   * calibrated value for it anywhere in this repo.
   *
   * `0` is the honest seed and a real statement, not a placeholder: with no complementarity each player's
   * equilibrium effort is exactly its own declared stake, and the network structure has no influence. Turn
   * it up and you are declaring how much one player's effort raises another's marginal return. The interior
   * equilibrium exists only while λ·ρ(G) < 1; past that the solver refuses out loud rather than returning a
   * partial sum.
   */
  complementarity: number;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// View modes — the DISPLAY half of a tile's identity
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How one tile presents its trial. Every mode reads the same trial and the same source; they differ only
 * in what you can see of it, which is why this is display state and never a parameter.
 *
 * VALUES ONLY, and that is the point: these are DOCUMENT values (`doc.view.mode`, persisted in the
 * display record and read back by {@link isGeoViewMode}), not words. The words belong to the shell's
 * view-mode control and are worded once at the render site, where a translator exists — carrying a second
 * labelled copy here made the label the library's and left the rendered control's list to agree with it by
 * coincidence.
 */
export const GEO_VIEW_MODES = ["globe", "map", "chart", "table"] as const;

export type GeoViewMode = (typeof GEO_VIEW_MODES)[number];

export function isGeoViewMode(value: string): value is GeoViewMode {
  return (GEO_VIEW_MODES as readonly string[]).includes(value);
}

/** What a grid that has never named a mode draws. */
export const DEFAULT_VIEW_MODE: GeoViewMode = "globe";

/**
 * The view mode a tile draws in.
 *
 * Geo declares ONE view-mode control (`view.mode`) and the shell makes it per-tile: a tile that has its
 * own view config overrides `mode` in `view.options["tile:<id>:mode"]`, and `tileDocument` hands
 * `renderTrial` a document whose `view` already has that applied. So a tile reads `doc.view.mode` and gets
 * either the experiment's choice or its own — which is why this takes a DOCUMENT and not a trial id, and
 * why "show this source as a table" can never be mistaken for a different computation: it is the same
 * control, resolved at a narrower scope.
 *
 * An unrecognised value resolves to {@link DEFAULT_VIEW_MODE} rather than rendering an empty tile — a
 * document written by a build that draws a mode this one does not still has to open.
 */
export function geoViewMode(doc: StudioDocument): GeoViewMode {
  const mode = doc.view.mode;
  return mode && isGeoViewMode(mode) ? mode : DEFAULT_VIEW_MODE;
}

/**
 * What a trial's LIVE SIMULATION is, projected into the trial's state.
 *
 * `stages` is here in full — running and not — because a dynamic that is declared and not executing is the
 * honest state of a trial whose project has no data for it, and it has to be visible in the same place the
 * numbers are. A pane that shows three signals and silently omits the two dynamics that produced nothing
 * reads as "this model has three outputs".
 *
 * `series` are SUMMARIES, not the per-member values: the per-member frame lives in the store (it is large,
 * and it changes every tick), while what a readout and Compare need is one number per quantity with enough
 * provenance attached to say what kind of number it is.
 */
export interface GeoSimTrialState {
  /** Model time elapsed, in rate periods. */
  periods: number;
  /** What one period is called. */
  periodLabel: string;
  stages: Array<{ id: string; label: string; level: string; executing: boolean; reason: string }>;
  /**
   * Every declared exchange, delivering or not — for the same reason `stages` carries the ones that are
   * not executing. A coupling the runtime could not resolve is invisible from every number on the screen.
   */
  couplings: Array<{
    id: string;
    quantity: string;
    label: string;
    delivering: boolean;
    reason: string;
  }>;
  /** One summary per simulated quantity. */
  series: GeoSeriesSummary[];
}

export interface GeoTrialState {
  /** Path of the latest `.simulation` for this trial. */
  simulation?: string;
  status?: "queued" | "running" | "complete" | "failed" | "cancelled";
  progress?: number;
  /** Headline aggregates read off the run's output, so Compare never re-derives them differently. */
  deltaGdpPct?: number;
  activeRoutes?: number;
  affectedEntities?: number;
  finishedAt?: string;
  warnings?: string[];
  /** The live stage-graph simulation — what this trial is computing right now. */
  sim?: GeoSimTrialState;
  /** One summary per quantity this trial is READING from an input dataset. */
  measured?: GeoSeriesSummary[];
}

export function geoSeedParams(): Record<string, unknown> {
  return asRecord({
    scenario: "",
    model: "",
    horizonMonths: 12,
    elasticity: 0.6,
    source: "",
    dynamics: [],
    complementarity: 0,
  });
}

/**
 * Read one trial's parameters, filling every default.
 *
 * A geo document authored before a parameter existed simply does not carry it, and that must open and mean
 * something: an old trial has no `source` (it read the shared layer stack, which is what "" means) and no
 * `dynamics` (it engaged none, which is what an empty set means). Both defaults are the old behaviour
 * stated explicitly rather than a new behaviour applied retroactively.
 */
export function paramsOf(trial: StudioTrial): GeoTrialParams {
  return paramsFrom(trial.params);
}

/**
 * The same read, from a bare parameter record.
 *
 * The ROSTER (`GeoTrialRecord`) holds parameters before the projection has turned them into a
 * `StudioTrial`, and the studio needs to know what a trial computes in order to BUILD that projection —
 * so the read cannot require the thing it is an input to.
 */
export function paramsFrom(params: Record<string, unknown>): GeoTrialParams {
  const p = params as Partial<GeoTrialParams>;
  return {
    scenario: typeof p.scenario === "string" ? p.scenario : "",
    model: typeof p.model === "string" ? p.model : "",
    horizonMonths: typeof p.horizonMonths === "number" ? p.horizonMonths : 12,
    elasticity: typeof p.elasticity === "number" ? p.elasticity : 0.6,
    source: typeof p.source === "string" ? p.source : "",
    dynamics: Array.isArray(p.dynamics)
      ? (p.dynamics.filter((d) => typeof d === "string") as GeoDynamics[])
      : [],
    complementarity:
      typeof p.complementarity === "number" && Number.isFinite(p.complementarity)
        ? p.complementarity
        : 0,
  };
}

function asRecord(params: GeoTrialParams): Record<string, unknown> {
  return params as unknown as Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The trial ROSTER — which trials are on the bench
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One trial as the project persists it (the `.workspace` sidecar's `metadata.studio`).
 *
 * The roster has to be its own record because a geo trial is no longer a scenario FILE. Projecting one
 * trial per scenario file made the file the trial's identity, which is exactly what forbade the two
 * things the grid is for: two trials over one scenario (differing in model, horizon or dynamics) and two
 * trials over one source. A scenario file is an INPUT a trial names, like its model — it is not the trial.
 *
 * `state` is deliberately absent: a run's status and results are read off the `.simulation` files every
 * time the document is projected, so the roster can never disagree with the runs on disk.
 */
export interface GeoTrialRecord {
  id: string;
  name: string;
  visible: boolean;
  params: Record<string, unknown>;
}

/**
 * The roster a document with no persisted one gets: the baseline, plus one trial per scenario file.
 *
 * This IS the migration. It reproduces exactly what the old projection built — same ids (the baseline
 * constant and the scenario path), same names, same one-trial-per-scenario cohort — so a geo project
 * authored under the old assumption opens showing what it showed before, and the new freedoms (a second
 * trial over the same scenario, a shared source, a per-tile view mode) are things the user then adds.
 */
export function seedTrialRoster(
  scenarioPaths: readonly string[],
  /** What the baseline trial is called — `app.geo.studio.trials.baselineName`, worded by the caller. */
  baselineName: string,
): GeoTrialRecord[] {
  return [
    { id: BASELINE_TRIAL, name: baselineName, visible: true, params: geoSeedParams() },
    ...scenarioPaths.map((path) => ({
      id: path,
      name: scenarioName(path),
      visible: true,
      params: asRecord({ ...(geoSeedParams() as unknown as GeoTrialParams), scenario: path }),
    })),
  ];
}

/**
 * Read a persisted roster out of an arbitrary JSON value, or `null` when there is none.
 *
 * Returns null — not an empty roster — for anything unreadable, because "this document has never had a
 * roster" and "this document has an empty cohort" are different facts: the first is migrated from the
 * project's scenario files, the second is an experiment whose trials the user deleted and must stay empty.
 *
 * A record whose `name` is missing keeps `""` — the SAME convention as {@link SHARED_STACK_SOURCE}: the
 * absence is carried, and the word for it (`app.geo.studio.trials.untitled`) is the render site's, because
 * this runs in the store, where no translator exists and none can be given one.
 */
export function parseTrialRoster(value: unknown): GeoTrialRecord[] | null {
  if (!Array.isArray(value)) return null;
  const out: GeoTrialRecord[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Partial<GeoTrialRecord>;
    if (typeof r.id !== "string" || !r.id) continue;
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : "",
      visible: r.visible !== false,
      params:
        r.params && typeof r.params === "object"
          ? (r.params as Record<string, unknown>)
          : geoSeedParams(),
    });
  }
  return out;
}

/** The roster the shell's edited document implies — what gets persisted after every add/rename/hide/edit. */
export function trialRecords(trials: readonly StudioTrial[]): GeoTrialRecord[] {
  return trials.map((t) => ({
    id: t.id,
    name: t.name,
    visible: t.visible,
    params: asRecord(paramsOf(t)),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The grid's display state — one record, kept beside the roster
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Everything the grid shows that no geo FILE already owns: density, the default view mode, the display
 * toggles and selects (territory fill, borders, outline, per-tile view modes) and the backdrop.
 *
 * The layer stack, the camera, the timeline and the selection are NOT here — they are already the geo
 * store's, persisted in the `.workspace` sidecar's own typed fields, and a second copy of them here is the
 * drift this applet's store doctrine forbids.
 */
export interface GeoDisplayState {
  columns: number;
  /** Whether the cross-trial Compare pane is open. */
  compareOpen: boolean;
  /** The grid-wide default view mode; a tile may override it (see {@link geoViewMode}). */
  mode: string;
  toggles: Record<string, boolean>;
  options: Record<string, string>;
  env: StudioEnv;
  /**
   * THE EXPERIMENT-WIDE PARAMETER DEFAULTS — `doc.meta["params:defaults"]`, round-tripped.
   *
   * `components/studio/paramScope.ts` splits a parameter into an experiment default and a SPARSE per-trial
   * override: a trial that has never touched a parameter stores nothing for it and follows the default, so
   * moving the default moves it. That only works if the default is persisted. Geo's projection carried the
   * roster and the display record and dropped `meta` on the floor, so setting an experiment-wide default
   * appeared to work, was written into a document nobody read back, and vanished on the next render — with
   * every trial silently falling back to the studio's own seed value.
   *
   * It rides in the display record because it is neither a trial's parameter nor a file on disk, and the
   * display record is the one thing already persisted beside the roster.
   */
  paramDefaults: Record<string, unknown>;
}

export function defaultGeoDisplay(): GeoDisplayState {
  return {
    columns: 2,
    compareOpen: false,
    mode: DEFAULT_VIEW_MODE,
    toggles: {},
    options: {},
    env: StudioEnv.parse({}),
    paramDefaults: {},
  };
}

/** Read a persisted display record, or `null` when the document has never had one. Unknown keys inside
 *  `toggles`/`options` are kept: they belong to controls this build may not declare, and dropping them
 *  would silently reset a colleague's newer document. */
export function parseGeoDisplay(value: unknown): GeoDisplayState | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<GeoDisplayState>;
  const toggles: Record<string, boolean> = {};
  for (const [k, on] of Object.entries(v.toggles ?? {}))
    if (typeof on === "boolean") toggles[k] = on;
  const options: Record<string, string> = {};
  for (const [k, opt] of Object.entries(v.options ?? {}))
    if (typeof opt === "string") options[k] = opt;
  const env = StudioEnv.safeParse(v.env);
  // Parameter defaults are DOMAIN values whose shape only the studio's own param groups know, so they are
  // kept whole rather than narrowed here: dropping a key this build does not declare would silently reset
  // a colleague's newer document, exactly as it would for `toggles` and `options`.
  const paramDefaults =
    v.paramDefaults && typeof v.paramDefaults === "object" && !Array.isArray(v.paramDefaults)
      ? (v.paramDefaults as Record<string, unknown>)
      : {};
  return {
    columns:
      typeof v.columns === "number" && v.columns >= 1 && v.columns <= 4 ? Math.round(v.columns) : 2,
    compareOpen: v.compareOpen === true,
    mode: typeof v.mode === "string" && isGeoViewMode(v.mode) ? v.mode : DEFAULT_VIEW_MODE,
    toggles,
    options,
    env: env.success ? env.data : StudioEnv.parse({}),
    paramDefaults,
  };
}

/**
 * THE PARAMETER-DEFAULTS ROUND TRIP, both halves in one place so neither can exist without the other.
 *
 * `geoDocumentMeta` is what the projection puts on `doc.meta`; `geoParamDefaults` is what the shell's
 * edited document gives back. They were not a pair before: the projection never wrote the key and
 * `onChange` never read it, so `setExperimentDefaults` wrote an experiment-wide default onto a document
 * that was rebuilt from the store microseconds later. The value was discarded with no error, no log and no
 * visible change other than every trial quietly following the studio's seed value instead.
 */
export function geoDocumentMeta(display: GeoDisplayState): Record<string, unknown> {
  return { [PARAM_DEFAULTS_KEY]: display.paramDefaults };
}

/** The experiment-wide parameter defaults an edited studio document carries. `{}` when it has none. */
export function geoParamDefaults(doc: StudioDocument): Record<string, unknown> {
  return experimentDefaults(doc);
}

export function stateOf(trial: StudioTrial): GeoTrialState {
  return (trial.state ?? {}) as GeoTrialState;
}

/** The human name of a scenario path — its folder, which is what the author actually named. */
export function scenarioName(path: string): string {
  const dir = path.slice(0, path.lastIndexOf("/"));
  return (dir.split("/").pop() ?? "scenario").replace(/-/g, " ");
}

/** The project's shared layer stack, as a source option. Not an absence of a source — it is the stack the
 *  Layers tab switches on, which is a real, named thing every trial can read. */
export const SHARED_STACK_SOURCE = "";

/**
 * THE WORDS the parameter groups need — `app.geo.studio.params.*`, plus the shared-stack source name and
 * the dynamics family words (which are the stage graph's, `app.geo.stageGraph.dynamics.*.label`).
 *
 * Resolved strings and closures, never a translator: a `t` handed to a library is invisible to the
 * catalog's freshness gate, so every key it touched would be reported as an orphan. See
 * `GeoGraphCopy` in `./stageGraph` for the same contract on the graph side.
 */
export interface GeoParamsCopy {
  groups: { scenario: string; source: string; dynamics: string; model: string };
  notes: {
    scenarioBaseline: string;
    scenario: string;
    source: string;
    dynamics: string;
    model: string;
  };
  fields: {
    events: string;
    source: string;
    engaged: string;
    complementarity: string;
    model: string;
    horizon: string;
    /** The unit suffix on the horizon slider — " mo". */
    horizonUnit: string;
    elasticity: string;
  };
  placeholders: { scenario: string; source: string; model: string };
  /** What the project's shared layer stack is called, as a source option. */
  sharedStack: string;
  /** What one dynamics family is called. */
  dynamics: (id: string) => string;
}

/** The experimental variables of one geo trial. */
export function geoParamGroups(
  trial: StudioTrial,
  options: {
    scenarios: Array<{ value: string; label: string }>;
    models: Array<{ value: string; label: string }>;
    /** The `.geolayer.tsx` files a trial can read, plus whatever virtual layers the project offers. */
    sources: Array<{ value: string; label: string }>;
    copy: GeoParamsCopy;
  },
): StudioParamGroup[] {
  const copy = options.copy;
  const isBaseline = trial.id === BASELINE_TRIAL;
  return [
    {
      id: "scenario",
      label: copy.groups.scenario,
      note: isBaseline ? copy.notes.scenarioBaseline : copy.notes.scenario,
      params: isBaseline
        ? []
        : [
            {
              kind: "select",
              key: "scenario",
              label: copy.fields.events,
              options: options.scenarios,
              placeholder: copy.placeholders.scenario,
            },
          ],
    },
    {
      id: "source",
      label: copy.groups.source,
      // Sharing is the point, not a compromise: this is how "the same territory under two dynamics"
      // becomes two tiles of one experiment instead of two projects.
      note: copy.notes.source,
      params: [
        {
          kind: "select",
          key: "source",
          label: copy.fields.source,
          options: [{ value: SHARED_STACK_SOURCE, label: copy.sharedStack }, ...options.sources],
          placeholder: copy.placeholders.source,
        },
      ],
    },
    {
      id: "dynamics",
      label: copy.groups.dynamics,
      note: copy.notes.dynamics,
      params: [
        {
          kind: "multi",
          key: "dynamics",
          label: copy.fields.engaged,
          options: GEO_DYNAMICS_OPTIONS.map((d) => ({
            value: d.value,
            label: copy.dynamics(d.value),
          })),
        },
        // The one behavioural parameter geo asks for, on the trial because there is no calibrated value
        // for it: two trials differing only in λ are the comparison that says what the assumption is worth.
        {
          kind: "range",
          key: "complementarity",
          label: copy.fields.complementarity,
          min: 0,
          max: 0.95,
          step: 0.05,
        },
      ],
    },
    {
      id: "model",
      label: copy.groups.model,
      note: copy.notes.model,
      params: [
        {
          kind: "select",
          key: "model",
          label: copy.fields.model,
          options: options.models,
          placeholder: copy.placeholders.model,
        },
        {
          kind: "range",
          key: "horizonMonths",
          label: copy.fields.horizon,
          min: 1,
          max: 60,
          step: 1,
          unit: copy.fields.horizonUnit,
        },
        {
          kind: "range",
          key: "elasticity",
          label: copy.fields.elasticity,
          min: 0,
          max: 2,
          step: 0.05,
        },
      ],
    },
  ];
}

/**
 * The batch RUN's headline aggregates. Every one of them is model output, so every one of them is
 * labelled as such: `ΔGDP` off a `.simulation` file is a modelled delta, not a measured one, and the two
 * would otherwise be a column of identical-looking percentages.
 */
/** The labels of the run-derived readouts — `app.geo.studio.readouts.*`. */
export interface GeoReadoutsCopy {
  deltaGdp: string;
  routes: string;
  affected: string;
  warnings: string;
}

function runReadouts(s: GeoTrialState, ctx: FormatContext, copy: GeoReadoutsCopy): StudioReadout[] {
  const out: StudioReadout[] = [];
  if (s.deltaGdpPct !== undefined) {
    out.push({
      id: "sim:run:delta-gdp",
      label: copy.deltaGdp,
      value: `${s.deltaGdpPct > 0 ? "+" : ""}${s.deltaGdpPct.toFixed(2)}%`,
      numeric: s.deltaGdpPct,
      // Semantic, not decorative: a contraction and an expansion are different facts about the world.
      tone: s.deltaGdpPct < -0.05 ? "bad" : s.deltaGdpPct > 0.05 ? "good" : undefined,
    });
  }
  if (s.activeRoutes !== undefined) {
    out.push({
      id: "sim:run:routes",
      label: copy.routes,
      value: formatNumber(s.activeRoutes, ctx, "integer"),
      numeric: s.activeRoutes,
    });
  }
  return out;
}

/**
 * The caption strip: at most three scalars, live simulation first.
 *
 * The trial's own clock outranks a batch run here because it is the thing that is moving while you look at
 * the grid, and a caption whose numbers never change under a running transport reads as a frozen studio.
 */
export function geoCaptionReadouts(
  trial: StudioTrial,
  ctx: FormatContext,
  copy: GeoReadoutsCopy,
): StudioReadout[] {
  const s = stateOf(trial);
  return [...seriesReadouts(s.sim?.series ?? []), ...runReadouts(s, ctx, copy)].slice(0, 3);
}

/**
 * Every sentence {@link geoCaptionMeta} can say, as a code — `app.geo.studio.caption.*`.
 *
 * A VALUE rather than a bare type, because the renderer has to tell a caption code from a run STATUS
 * (`app.geo.studio.status.*`): both unions reach it on one field, exactly as a plan line and a forwarded
 * parse diagnostic do in `app/cloud/lib/plan.ts`, which is the pattern this follows.
 */
export const GEO_CAPTION_CODES = {
  advancing: true,
  declaredNotExecuting: true,
  notRun: true,
  running: true,
  completeAt: true,
  complete: true,
} as const;

export type GeoCaptionCode = keyof typeof GEO_CAPTION_CODES;

/** A run's status, as the caption and the Status fact both name it. */
export type GeoRunStatus = NonNullable<GeoTrialState["status"]>;

/**
 * What a tile's caption says about this trial, as a CODE plus its arguments.
 *
 * Not a sentence. The wording is the render site's — `caption.*` for a code in
 * {@link GEO_CAPTION_CODES}, `status.*` for anything else, which is a run status passed through. This
 * used to assemble English here ("2 declared, not executing", "running 62%"), in a pure library with no
 * translator, and the tests then asserted those sentences — which locked the copy to the logic and made
 * every wording edit a test failure that proved nothing.
 */
export interface GeoCaptionMeta {
  code: GeoCaptionCode | GeoRunStatus;
  args?: Record<string, string | number>;
}

export function geoCaptionMeta(trial: StudioTrial, ctx: FormatContext): GeoCaptionMeta {
  const s = stateOf(trial);
  const sim = s.sim;
  if (sim && sim.stages.length) {
    const running = sim.stages.filter((st) => st.executing).length;
    if (running > 0) {
      return {
        code: "advancing",
        args: {
          running,
          total: sim.stages.length,
          periods: sim.periods,
          // A dataset's own name for its rate period, and "period" is the unnamed one — a caption reading
          // "t+4period" says nothing the "t+" did not.
          period: sim.periodLabel === "period" ? "" : sim.periodLabel,
        },
      };
    }
    // The honest state, said in the caption rather than only in the Graph pane: the dynamics are declared
    // and nothing is stepping them, which is a fact about this project's data and not about the run log.
    return { code: "declaredNotExecuting", args: { count: sim.stages.length } };
  }
  if (!s.status) return { code: "notRun" };
  if (s.status === "running")
    return { code: "running", args: { percent: Math.round((s.progress ?? 0) * 100) } };
  if (s.status === "complete")
    return s.finishedAt
      ? { code: "completeAt", args: { date: formatDate(s.finishedAt, ctx) } }
      : { code: "complete" };
  return { code: s.status };
}

/**
 * EVERY scalar this trial emits — the Trial pane and Compare read this one function, so a cohort table can
 * never show a different number than the details pane, and can never show a simulated quantity and a
 * measured one on the same row (`seriesReadouts` namespaces the ids by provenance).
 */
export function geoReadouts(
  trial: StudioTrial,
  ctx: FormatContext,
  copy: GeoReadoutsCopy,
): StudioReadout[] {
  const s = stateOf(trial);
  const out: StudioReadout[] = [
    ...seriesReadouts(s.sim?.series ?? []),
    ...runReadouts(s, ctx, copy),
    ...seriesReadouts(s.measured ?? []),
  ];
  if (s.affectedEntities !== undefined) {
    out.push({
      id: "sim:run:affected",
      label: copy.affected,
      value: formatNumber(s.affectedEntities, ctx, "integer"),
      numeric: s.affectedEntities,
    });
  }
  if (s.warnings?.length)
    out.push({
      id: "warnings",
      label: copy.warnings,
      value: String(s.warnings.length),
      numeric: s.warnings.length,
      tone: "warn",
    });
  return out;
}

/** The words a trial's definition facts are made of — `app.geo.studio.facts.*` and `status.*`. */
export interface GeoFactsCopy {
  scenario: string;
  scenarioBaseline: string;
  source: string;
  /** The project's shared layer stack, named as a source. Shared with {@link GeoParamsCopy}. */
  sharedStack: string;
  dynamics: string;
  dynamicsNone: string;
  /** What one dynamics family is called — `app.geo.stageGraph.dynamics.*.label`. */
  dynamicsLabel: (id: string) => string;
  model: string;
  modelUnset: string;
  horizon: string;
  /** Pluralised at the render site, where ICU lives. */
  horizonMonths: (count: number) => string;
  elasticity: string;
  complementarity: string;
  simulated: string;
  simulatedValue: (a: { periods: number; period: string }) => string;
  stageAdvancing: (a: { level: string }) => string;
  run: string;
  status: string;
  statusValue: (status: GeoRunStatus) => string;
}

export function geoDefinitionFacts(
  trial: StudioTrial,
  copy: GeoFactsCopy,
): Array<{ label: string; value: string }> {
  const p = paramsOf(trial);
  const s = stateOf(trial);
  const facts: Array<{ label: string; value: string }> = [
    {
      label: copy.scenario,
      value: p.scenario ? scenarioName(p.scenario) : copy.scenarioBaseline,
    },
    {
      label: copy.source,
      value: p.source ? (p.source.split("/").pop() ?? p.source) : copy.sharedStack,
    },
    {
      label: copy.dynamics,
      value: p.dynamics.length
        ? p.dynamics.map((d) => copy.dynamicsLabel(d)).join(" → ")
        : copy.dynamicsNone,
    },
    { label: copy.model, value: p.model ? (p.model.split("/").pop() ?? p.model) : copy.modelUnset },
    { label: copy.horizon, value: copy.horizonMonths(p.horizonMonths) },
    { label: copy.elasticity, value: p.elasticity.toFixed(2) },
    { label: copy.complementarity, value: p.complementarity.toFixed(2) },
  ];
  // What the LIVE simulation is doing, stage by stage. A dynamic that is engaged and not running is named
  // here with its reason — the alternative is a trial whose "Dynamics" line says "Shock propagation" while
  // nothing propagates anything, which is the exact impression this pane exists to prevent.
  if (s.sim) {
    facts.push({
      label: copy.simulated,
      value: copy.simulatedValue({ periods: s.sim.periods, period: s.sim.periodLabel }),
    });
    for (const stage of s.sim.stages) {
      facts.push({
        label: stage.label,
        value: stage.executing ? copy.stageAdvancing({ level: stage.level }) : stage.reason,
      });
    }
    // A declared exchange that delivers nothing is exactly as silent as a stage that does not execute, and
    // the cross-rung one is in that state by construction — so it is named here rather than left to be
    // inferred from a number that never moves.
    for (const link of s.sim.couplings ?? []) facts.push({ label: link.label, value: link.reason });
  }
  // The run that produced these numbers is named, because a result whose inputs you cannot find again
  // is not evidence.
  if (s.simulation)
    facts.push({ label: copy.run, value: s.simulation.split("/").pop() ?? s.simulation });
  if (s.status) facts.push({ label: copy.status, value: copy.statusValue(s.status) });
  return facts;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Territory rendering — display state, resolved in ONE place
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The four territory controls, and what each answers. All display state by law 1: none of them changes a
 * number any trial computes, and every one of them changes what the map says at a glance.
 *
 *   - **palette** — the tones the fill is drawn in (`none` = the neutral land fill).
 *   - **fill layer** — which territorial partition gets a tone (see `territoryColors.ts`).
 *   - **borders** — whether territory borders are drawn AT ALL. Independent of the palette: a reader who
 *     wants an uncoloured map with borders, or a coloured one without them, could previously get neither,
 *     because the single palette control decided both.
 *   - **outline layer** — which territorial partition's boundaries those borders are.
 */
export const TERRITORY_PALETTE_CONTROL = "territories";
export const TERRITORY_FILL_CONTROL = "territory-fill";
export const TERRITORY_OUTLINE_CONTROL = "territory-outline";
export const TERRITORY_BORDERS_CONTROL = "territory-borders";
/** Borders are on by default: a map whose territories have no edges is a colour field, not a map. */
export const TERRITORY_BORDERS_DEFAULT_ON = true;

export interface GeoTerritoryDisplay {
  palette: TerritoryPalette;
  /** The partition the FILL colours by. */
  fill: TerritoryLayer;
  /** Whether borders are drawn. */
  borders: boolean;
  /** The partition whose boundaries are STROKED — independent of {@link GeoTerritoryDisplay.fill}. */
  outline: TerritoryLayer;
}

/**
 * Resolve the territory display state once, so the Layers tab, the map and any test read the same answer.
 *
 * The unset values are read the way the shell reads its own controls (`view.options[id]` falling to the
 * control's first option, `view.toggles[id]` falling to the declared default), which is why each control's
 * first option below is the same value these resolvers return for an untouched document.
 */
export function geoTerritoryDisplay(doc: { view: { options: Readonly<Record<string, string>>; toggles: Readonly<Record<string, boolean>> } }): GeoTerritoryDisplay {
  return {
    palette: territoryPalette(doc.view.options[TERRITORY_PALETTE_CONTROL]),
    fill: territoryLayer(doc.view.options[TERRITORY_FILL_CONTROL]),
    borders: doc.view.toggles[TERRITORY_BORDERS_CONTROL] ?? TERRITORY_BORDERS_DEFAULT_ON,
    outline: territoryLayer(doc.view.options[TERRITORY_OUTLINE_CONTROL]),
  };
}

// Geo's templates seed FILES rather than trials, so they live beside the seeder that writes them.
export {
  GEO_TEMPLATES,
  seedGeoTemplate,
  type GeoTemplateId,
  type GeoTemplateTranslations,
} from "./templates";
