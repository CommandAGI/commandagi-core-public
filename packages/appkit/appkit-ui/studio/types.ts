"use client";

/**
 * **The StudioDefinition** — everything a domain has to supply to BE an experiment studio
 * (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Human Body, Chemistry and Geo were three implementations of one surface: a scrolling grid of live
 * views, a trial list, a data browser, a details pane, an entity pane and an agent. They had five, six
 * and six sidebar tabs respectively, three different words for "trial", and three separate viewport
 * chromes. This descriptor is the whole difference between them; `StudioShell` is everything they share.
 *
 * The rules a definition encodes, so they cannot drift back apart:
 *
 *  - **`paramGroups` are experimental variables.** Anything a studio puts here changes what a trial
 *    COMPUTES, and it renders in the Parameters panel — at the experiment's default scope on top, and
 *    inside each trial's box as that trial's override. If it only changes what you see it belongs in
 *    {@link StudioDefinition.displayControls}, which renders in the SAME panel at the same two scopes,
 *    and stays on `document.view` so it can never appear in Compare as a difference between trials.
 *  - **The model is a param.** Every studio names its model as an ordinary `select` param on the trial,
 *    so holding it constant or varying it across trials is expressible everywhere.
 *  - **`renderTrial` gets a box and nothing else.** No overlay cards, no floating name plate — the tile
 *    owns its pill and its caption strip, so every studio's viewport reads the same and nothing sits on
 *    top of the thing the user is looking at.
 */
import type { OpGraph } from "@commandagi/document/graph";
import type { StageCtx } from "@commandagi/document/stage";
import type { ReactNode } from "react";

import type { PanelAction } from "../regions/panelActions";

import type {
  StudioDocument,
  StudioEntity,
  StudioEnv,
  StudioFact,
  StudioKind,
  StudioLighting,
  StudioParamGroup,
  StudioReadout,
  StudioRecord,
  StudioSkybox,
  StudioTrial,
} from "@commandagi/primitives";

/**
 * The resolved state of a display flag: what the document says, or the control's declared default when
 * the experiment has never touched it. Written as one function so the toolbar, the View modal and the
 * studio's own renderer cannot disagree about whether a layer is on.
 */
export function displayToggle(doc: StudioDocument, id: string, defaultOn = false): boolean {
  return doc.view.toggles[id] ?? defaultOn;
}

/** The resolved value of a display SELECT (`view.options[id]`), falling back to a declared default. */
export function displayOption(doc: StudioDocument, id: string, fallback: string): string {
  return doc.view.options[id] ?? fallback;
}

/**
 * Which environment knobs a studio OFFERS, and what it pins the rest to.
 *
 * Not every studio has an environment. A molecule has no room and no floor — it is a few Ångström across
 * and the only honest backdrop is nothing at all — so offering it a warehouse skybox and a ground plane
 * is offering a control whose every setting is wrong. And where a knob does apply, the choices are still
 * domain-specific: a planet belongs in space, a human subject belongs in a room, and the two lists have
 * no business being the same list.
 *
 * DECLARING a capability states the whole of it: an omitted list means the knob is NOT offered, and
 * `fixed` says what it is instead. A studio that declares nothing gets every knob — which is the right
 * default for a studio nobody has thought about yet, and the wrong one for a studio that has thought
 * about three knobs and forgotten the fourth.
 */
export interface StudioEnvCapability {
  lighting?: readonly StudioLighting[];
  skybox?: readonly StudioSkybox[];
  ground?: boolean;
  ortho?: boolean;
  /** What the studio pins the knobs it does not offer to. Merged over the document's own env. */
  fixed?: Partial<StudioEnv>;
}

/** The env a studio's renderers actually see: the document's, overridden by whatever the studio pins. */
export function effectiveEnv(doc: StudioDocument, capability?: StudioEnvCapability): StudioEnv {
  return { ...doc.view.env, ...(capability?.fixed ?? {}) };
}

/** What a studio's renderer is handed for one trial's view. */
export interface TrialViewProps {
  trial: StudioTrial;
  /**
   * The document AS THIS TILE SEES IT. Identical to the real one unless the tile has its own view config
   * (see ./tileView.ts), in which case `doc.view` is the document's view with that tile's overrides
   * applied. Read display state from here and per-tile settings work with no change to a definition.
   */
  doc: StudioDocument;
  /** True when this trial is the selected one (drives the studio's own highlight, if it wants one). */
  selected: boolean;
  /** True while this tile is presented full-screen — a renderer may raise its detail level. */
  fullscreen: boolean;
  /** Bumped when the user hits Reframe on this tile's pill. */
  resetNonce: number;
  /** The RESOLVED environment — the document's, with whatever this studio pins applied over it. */
  env: StudioEnv;
  /** The current selection when it belongs to THIS trial — what the view draws its outline around. */
  entity: StudioEntity | null;
  /** The studio reports a pick inside its view; the shell routes it to the Entity tab. */
  onPick: (entity: StudioEntity | null) => void;
}

/**
 * Where a display control is edited.
 *
 *  - **`layers`** — WHAT STRATUM OF THE SUBJECT you are looking at. The electron cloud, the nuclei, the
 *    bond representation, an anatomical system, what the subject is wearing, a choropleth over the map.
 *    These are the same kind of thing as a map layer, and they are answered per trial as often as any
 *    parameter is — so they live in the **Parameters** panel, beside the variables, at both of its
 *    scopes: the experiment's default on top, one trial's own inside its box.
 *  - **`view`** — HOW THE PICTURE IS MADE, independent of what is in it: the projection, the lighting, the
 *    backdrop, whether the camera turns. Set once, then looked at; lives in ⋯ → View (whole experiment)
 *    or the gear on a tile (that trial's view).
 *
 * Defaults to `layers`, because the overwhelming majority of a studio's display controls are strata.
 *
 * The split is also what keeps the two editing surfaces from writing the same key: a trial's view scope
 * is ONE store (`./tileView.ts`), and each control belongs to exactly one surface of it.
 */
export type StudioControlGroup = "layers" | "view";

/** A DISPLAY control. Never changes what a trial computes. */
export type StudioDisplayControl =
  /** A small closed set rendered as a segmented pill (view mode, active layer family). */
  | {
      kind: "mode";
      id: string;
      label: string;
      group?: StudioControlGroup;
      options: Array<{ value: string; label: string; hint?: string }>;
    }
  /**
   * An on/off display flag (turntable, impact overlay, the electron cloud). `defaultOn` is what an
   * experiment that has never touched the flag shows — a layer whose whole point is that you see it
   * should not require finding a switch first.
   */
  | {
      kind: "toggle";
      id: string;
      label: string;
      icon?: ReactNode;
      group?: StudioControlGroup;
      defaultOn?: boolean;
      hint?: string;
    }
  /**
   * An independent SET of display flags behind one chip — map layers, visible anatomy families. A
   * variable-length set is what pushed Geo's "Layers" into a sidebar tab in the first place; giving the
   * toolbar a control shaped like the data keeps it where it belongs. Each option's state is stored as
   * `view.toggles["<id>:<value>"]`.
   */
  | {
      kind: "multi";
      id: string;
      label: string;
      icon?: ReactNode;
      group?: StudioControlGroup;
      defaultOn?: boolean;
      options: Array<{ value: string; label: string; hint?: string }>;
    }
  /**
   * A second (third, fourth…) closed display axis, stored as `view.options["<id>"]`. `mode` is one slot
   * and a studio routinely has more than one such axis — the bond representation AND what the subject is
   * wearing — so a select is the honest shape rather than a family of toggles nothing keeps exclusive.
   */
  | {
      kind: "select";
      id: string;
      label: string;
      group?: StudioControlGroup;
      options: Array<{ value: string; label: string; hint?: string }>;
      note?: string;
    }
  /**
   * A one-shot button (open a sheet, save the camera) — **THE** shared control descriptor
   * ({@link PanelAction}, docs/architecture/platform/APPLET_SPEC.md §8), not a second spelling of it.
   *
   * Only this variant collapses, and that is the whole finding. The other four are not toolbar controls
   * that happen to look different: they carry `options`, `defaultOn`, and a state contract that lives in
   * the DOCUMENT (`view.toggles["<id>:<value>"]`, `view.options["<id>"]`, resolved by `displayToggle` /
   * `displayOption`) and is edited at two scopes — the experiment's default and one trial's override.
   * A `PanelAction` has no business holding any of that; it does not know what a document is. `mode`
   * looks closest to the new `PanelChoice` and still is not one, for the same reason: a `PanelChoice`
   * owns its value through `onChange`, while a `mode` names a KEY that two different editing surfaces
   * write and a renderer reads. Collapsing it would move a studio's persistence into the toolbar.
   */
  | PanelAction;

/**
 * The controls the **Parameters** panel owns — everything that says what stratum is drawn, at either
 * scope. Everything else is either a header action or a ⋯ → View control.
 */
export function isLayerControl(control: StudioDisplayControl): boolean {
  // `PanelAction`'s discriminant is OPTIONAL (a bare `{ id, label, icon, onSelect }` is still a button),
  // so the test has to normalize it rather than compare the raw field.
  if ((control.kind ?? "action") === "action") return false;
  return (control.group ?? "layers") === "layers";
}

/** The definition one domain supplies. Everything else is the shell. */
export interface StudioDefinition {
  kind: StudioKind;
  /** Short human name used in empty states and confirmations ("molecule", "subject", "scenario").
   *  Both forms are pre-translated by the caller (its own `t()`) — the shell only ever picks between
   *  them by count, never inflects one into the other, because "add an s" is not how every language
   *  pluralizes a noun (and Chinese doesn't mark plural on the noun at all). */
  trialNoun: { singular: string; plural: string };
  /** Icon for the trial swatch in the LHS list and the app header. */
  icon: ReactNode;

  /** The experimental variables of ONE trial, grouped. Rendered inside its expanded row. */
  paramGroups: (trial: StudioTrial, doc: StudioDocument) => StudioParamGroup[];
  /** Effective values from the app's canonical parameter reader, including implicit engine defaults.
   * Display only: edits still target the sparse document record. */
  parameterValues?: (trial: StudioTrial, doc: StudioDocument) => Record<string, unknown>;

  /** The grid toolbar's display controls. */
  displayControls: (doc: StudioDocument) => StudioDisplayControl[];

  /** One trial's live view. Gets a plain box; the tile owns all chrome. */
  renderTrial: (props: TrialViewProps) => ReactNode;

  /** The scalars shown in this trial's caption strip (keep it to 2–4 — the strip is one line). */
  captionReadouts: (trial: StudioTrial, doc: StudioDocument) => StudioReadout[];

  /** The one-line status shown beside the trial name in the caption ("exercise · t+04:12"). */
  captionMeta: (trial: StudioTrial, doc: StudioDocument) => string;

  /**
   * Every readout this trial emits — the Trial datasheet and the Compare pane read this.
   *
   * `at` addresses a moment on the trial's own recorded timeline ({@link StudioDefinition.record}): the
   * pane passes it while the time rail is scrubbed away from the live end, and the studio answers with
   * the values AT that instant. A studio that keeps no record ignores it, and one that keeps a sparse
   * record answers with its nearest sample rather than interpolating — a value between two samples is a
   * number nothing computed.
   */
  readouts: (trial: StudioTrial, doc: StudioDocument, at?: number) => StudioReadout[];

  /**
   * What time this trial is at, in its own clock's unit — seconds for every studio that has one today.
   *
   * Declaring it is what makes the trial RECORD: the shell samples the readouts whenever this number
   * moves and appends them to the trial's own recording, from frame 0, uncapped. A studio that
   * declares no clock has no timeline and gets no rail — which is the truth about it, not a limitation
   * of the recorder.
   *
   * There is no second way to declare a record. Every studio kept its own before this — capped, private,
   * incompatible — and one recording that everything reads is the whole point.
   */
  clock?: (trial: StudioTrial, doc: StudioDocument) => number | null;

  /**
   * **Samples this trial has produced since the last call**, for a studio whose kernel records at its
   * own rate — and DESTRUCTIVELY: what is handed over must not be handed over again.
   *
   * `clock` lets the shell sample a trial whenever its clock moves, which is as often as the grid
   * re-renders. That is enough for a heart rate and far too coarse for an ECG: a kernel stepping at
   * 20 Hz and a surface drawing at 4 Hz means four fifths of the run never reaches the recording. A
   * studio that already holds every step declares this instead, and its recording is what the solver
   * actually computed rather than a sampling of it.
   *
   * Declaring it REPLACES the clock-sampling for that studio — two sources appending to one recording
   * would interleave two rates into one timeline. `clock` may still be declared and is then unused for
   * recording; the shell prefers this.
   */
  drainSamples?: (
    trial: StudioTrial,
    doc: StudioDocument,
  ) => Array<{ t: number; values: Record<string, number> }>;

  /**
   * How far this trial's recording runs — SUPPLIED BY THE SHELL, never by a studio.
   *
   * It is on this interface because the pane reads it off the definition it is handed, and the shell
   * hands the pane a definition wrapped around the recorder. A studio that sets this is declaring a
   * second recording, which is the thing that was just deleted; the shell's wrapper overwrites it.
   */
  record?: (trial: StudioTrial, doc: StudioDocument) => StudioRecord | null;

  /**
   * The last `count` recorded values of one readout — SUPPLIED BY THE SHELL like {@link record}.
   *
   * A studio pane that wants to draw the recent past (a sparkline, a strip chart) asks the RECORDING
   * for it. Human Body drew one from a 240-sample ring it kept on the subject and wrote into its
   * document, which made the file a second and shorter account of a run; that is what this exists to
   * make unnecessary. A studio that sets this is declaring a second recording — the shell's wrapper
   * overwrites it.
   *
   * Instants where the readout emitted nothing are absent rather than zero, so a shorter answer than
   * `count` is ordinary.
   */
  series?: (trial: StudioTrial, readoutId: string, count: number) => number[];

  /**
   * Ordered facts about the trial's DEFINITION (model, horizon, provenance) under the readouts.
   *
   * A fact whose value is a SENTENCE rather than a measurement sets `note` and is given the pane's full
   * width in the body face — biology's population-ceiling caveat is the case this exists for. Nothing is
   * ever truncated either way.
   */
  definitionFacts: (trial: StudioTrial, doc: StudioDocument) => StudioFact[];

  /**
   * Why this studio has nothing to pick, when that is the truth.
   *
   * Physics draws a continuum slice and Biology a kernel field — no click in either can ever resolve to
   * an object, so the Entity tab's stock "click an atom, an organ, a country" is the pane promising an
   * interaction it does not have. A studio that CAN pick leaves this undeclared.
   */
  unpickable?: (doc: StudioDocument) => string | undefined;

  /**
   * Optional extra content at the bottom of the Trial details tab (a chart, a run log, a disclaimer).
   *
   * `series` reads this trial's own recording ({@link StudioDefinition.series}), bound to the trial and
   * already resolved against whatever the shell recorded. It is passed IN rather than reached for
   * because this callback is a closure the studio built, which cannot see the recording-backed
   * definition the shell wraps around it — and a pane that cannot reach the recording is a pane that
   * keeps its own copy, which is the defect this argument exists to remove.
   */
  renderTrialExtras?: (
    trial: StudioTrial,
    doc: StudioDocument,
    series: (readoutId: string, count: number) => number[],
  ) => ReactNode;

  /**
   * An optional strip docked to the BOTTOM OF THE MAIN CONTENT AREA — not the bottom region.
   *
   * The distinction is deliberate. The bottom REGION is "open the hood": Compare, a terminal, the things
   * you go and get. A dock is part of the picture itself — a transport that every tile in the grid is
   * showing the state of at that instant, and hiding it behind a pane toggle would mean the grid was
   * showing a moment you could not see or move. So the dock stays visible and the bottom pane slides in
   * BELOW it rather than over it.
   */
  bottomDock?: (doc: StudioDocument) => ReactNode;

  /** Which environment knobs ⋯ → View offers, and what the studio pins the rest to. */
  env?: StudioEnvCapability;

  /**
   * The trial's **stage graph** — what it is made of, at which fidelity, and what runs over it
   * (`@commandagi/document/stage`). Rendered read-only in the bottom region's Graph pane.
   *
   * This is where multi-level resolution lives. A bundle member is a physical thing carrying every
   * representation of itself; a `resolution` node picks the live one. A studio that supplies this gets
   * the hood, and the Parameters panel's layer controls can project the resolution choice instead of
   * inventing their own.
   */
  stageGraph?: (doc: StudioDocument, trial: StudioTrial | null) => StudioStageGraph | null;

  /**
   * Extra content at the foot of the **Parameters** panel's experiment-defaults section — a studio whose
   * layers are FILES rather than declarations (geo's `.layer` folder, with a legend and an opacity each)
   * renders that list here, under its declared layer controls.
   *
   * It sits at the EXPERIMENT scope and not inside a trial's box on purpose: a file-backed layer is a
   * document of the project with its own stored settings, so "which of them is drawn" is one fact for
   * the whole experiment, not a diff any trial could hold. A studio that genuinely wants a file layer
   * per trial declares it as a `multi` control instead, and gets both scopes for free.
   */
  renderLayerExtras?: (doc: StudioDocument) => ReactNode;

  /** The endings (no dot) of the files the Data tab takes from the library (docs/regions.md § the library). */
  data: { exts: string[] };

  /** A new trial's starting parameters when the experiment is empty (later trials copy their sibling). */
  seedParams: () => Record<string, unknown>;

  /** Starter trials offered on an empty experiment, so the grid is never a dead end. */
  starters?: Array<{ label: string; params: Record<string, unknown> }>;
}

export interface StudioStageGraph {
  /** The derived graph. */
  graph: OpGraph;
  /** Everything `stagePlan` needs to compile it — for now, the 3D document the members live in. */
  ctx: StageCtx;
  /**
   * Solver families this studio actually steps, by stage `solver` id. REQUIRED: a studio that has not
   * said what it steps cannot have its plan drawn honestly, and an omitted list would silently read as
   * "nothing runs". A stage naming anything else is reported as declared-not-executing rather than
   * drawn as if it were running, and a family named here with no registered solver factory is reported
   * as an unsupported claim.
   */
  executes: readonly string[];
  /** The families this studio can actually build (its own factory table). A family declared in
   *  {@link executes} and missing here is reported as an unsupported claim. */
  registered?: readonly string[];
}
