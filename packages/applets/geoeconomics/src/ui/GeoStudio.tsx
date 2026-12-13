"use client";

/**
 * **Geoeconomics** as an experiment studio (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Geo had the most tabs of the three — six left, four right, one bottom — and the most defensible
 * reason for them: its domain state really is a folder of files, so every file family had grown a
 * browser. What it did not have was a place to say "these are the runs I am comparing", so the
 * comparison lived in an impact-overlay toggle that showed one scenario at a time.
 *
 * The grid shows one view per trial, side by side, which is what the overlay was approximating. The files
 * do not move: the studio document is a PROJECTION over the store, and the shell's edits are interpreted
 * back onto the project's roster and workspace state.
 *
 * **A tile is a TRIAL, and a trial is not a scenario file.** Projecting one trial per scenario file made
 * the file the trial's identity, which forbade the two things the grid exists for: two trials over one
 * scenario (differing in model, horizon or engaged dynamics) and two trials over one data source. A
 * scenario is an INPUT a trial names, like its model. So the roster is its own record, a trial's `source`
 * is an ordinary shareable parameter, and each tile carries its own view mode — the tile's identity is the
 * pair (trial, view mode), and none of trial, source or mode has to be unique. See `lib/studio.ts`.
 *
 * Everything else follows from the two laws. Files is the Data tab's file tier. Models became a
 * per-trial parameter, which is what makes "same events, two models" one experiment. Layers, Configure
 * and Views change what is drawn and never what is computed, so they are toolbar controls. Inspect is
 * the Entity tab. Activity is a trial's own run log, which is its provenance.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslations } from "./intl";
import { Icons, LogoLoader } from "@commandagi/ui";
import { InspectorSubhead } from "@commandagi/appkit-ui/studio/creative";
import {
  StudioDocument,
  StudioTrial,
  emptyStudioDocument,
  trialSwatch,
  type StudioEntity,
} from "@commandagi/primitives";
import { StudioShell, type StudioDefinition, type StudioDisplayControl } from "@commandagi/studio";
import type { StudioLibrary } from "@commandagi/appkit-ui/studio/DataPanel";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { toastError } from "@commandagi/appkit-ui/host";
import { useFormatContext } from "./intl";
import { useGeo } from "./lib/store";
import { ReportView } from "./components/ReportView";
import { GraphView } from "./components/GraphView";
import { Timeline } from "./components/Timeline";
import { ChartsDock } from "./components/ChartsDock";
import { TrialView } from "./components/TrialView";
import { GeoFileLayers } from "./components/GeoFileLayers";
import { OperationsBar, useGeoOperationContext } from "./components/OperationsBar";
import { TERRITORY_LAYERS, TERRITORY_PALETTES } from "@commandagi/app-geoeconomics/territoryColors";
import { IMPACT_LAYER } from "@commandagi/app-geoeconomics/layers";
import { geoTypeForPath } from "@commandagi/app-geoeconomics/schemas";
import { geoFileName } from "@commandagi/app-geoeconomics/code-files";
import {
  GEO_LEVELS,
  GEO_QUANTITIES,
  geoLevelOptions,
  geoStageGraph,
  type GeoGraphCopy,
  type GeoGraphOptions,
  type GeoLevel,
  type GeoQuantity,
} from "@commandagi/app-geoeconomics/stageGraph";
import { GEO_POINT_LEVELS } from "@commandagi/app-geoeconomics/rungs";
import { useTree } from "./components/useTree";
import { useResolvedLayers, type ResolvedLayer } from "./components/useResolvedLayers";
import { GEO_SOLVER_KINDS } from "@commandagi/app-geoeconomics/flowNetwork";
import { trialDesignPath } from "@commandagi/app-geoeconomics/trialDesign";
import { geoNetworkFromSources, type GeoNetworkNote } from "@commandagi/app-geoeconomics/network";
import {
  GeoCohortSimulation,
  geoTrialSignature,
  type GeoCouplingReason,
  type GeoStageReason,
  type GeoTrialSimulationInput,
} from "@commandagi/app-geoeconomics/simulation";
import {
  measuredSeries,
  simulatedSeries,
  summarizeAll,
  type GeoSeriesCopy,
} from "@commandagi/app-geoeconomics/series";
import {
  BASELINE_TRIAL,
  isScenarioPath,
  TERRITORY_BORDERS_CONTROL,
  TERRITORY_BORDERS_DEFAULT_ON,
  TERRITORY_FILL_CONTROL,
  TERRITORY_OUTLINE_CONTROL,
  TERRITORY_PALETTE_CONTROL,
  defaultGeoDisplay,
  seedGeoTemplate,
  type GeoTemplateTranslations,
  seedTrialRoster,
  trialRecords,
  type GeoDisplayState,
  type GeoTemplateId,
  GEO_CAPTION_CODES,
  geoCaptionMeta,
  geoCaptionReadouts,
  geoDefinitionFacts,
  geoDocumentMeta,
  geoParamDefaults,
  geoParamGroups,
  geoReadouts,
  geoSeedParams,
  paramsFrom,
  paramsOf,
  scenarioName,
  stateOf,
  type GeoFactsCopy,
  type GeoParamsCopy,
  type GeoReadoutsCopy,
  type GeoTrialState,
} from "./lib/studio";

/** How often the cohort's transport ticks. Each tick advances every trial by `speed` rate periods. */
const TRANSPORT_MS = 250;

/**
 * The transport's stops, in rate periods per tick.
 *
 * Periods rather than a wall-clock multiplier because geo's step is a MODEL period, not a frame: "4" here
 * means four days of declared crude flow per quarter-second, which is a statement about the model, and
 * "4×" would have been a statement about the animation.
 */
const SPEED_PRESETS = [0, 1, 2, 4, 8];

/** The two d3-geo projection ids the store speaks — machine names, not words on a screen. */
const MAP_PROJECTION = "mercator";
const GLOBE_PROJECTION = "orthographic";

export function GeoStudio({
  fileId,
  fileName,
  ownerScope,
  surface,
}: {
  fileId: string;
  fileName: string;
  ownerScope?: string;
  /** The pane's library and its doors to files by ref (EditorSurfaceProps). */
  surface?: Pick<EditorSurfaceProps, "mountLibrary" | "refTo" | "readSibling">;
}) {
  const t = useTranslations("app.geo.studio");
  /**
   * The STAGE GRAPH's words.
   *
   * `lib/stageGraph.ts` and `lib/studio.ts` are pure libraries with no translator, and they must never be
   * handed one: the catalog's freshness gate binds a key by following the translator VARIABLE back to its
   * factory call, so a `t` that arrives as a function parameter makes every key it touches invisible and
   * reports it as an orphan. So this component resolves every word those libraries need and passes plain
   * STRINGS and closures down — which is what the `copy` bags below are.
   */
  const tg = useTranslations("app.geo.stageGraph");
  /** What the RUNTIME says about a stage or an exchange — `lib/simulation.ts` emits codes, not prose. */
  const tsim = useTranslations("app.geo.simulation");
  /** What a SERIES is called, and what grade of number it carries — `lib/series.ts`'s words. */
  const tser = useTranslations("app.geo.series");
  /** Template translations — passed to seedGeoTemplate for i18n support. */
  const tgeo = useTranslations("app.geo");
  const fmt = useFormatContext();
  const ready = useGeo((s) => s.ready);
  const error = useGeo((s) => s.error);
  const sims = useGeo((s) => s.sims);
  const activeScenario = useGeo((s) => s.activeScenario);
  const projection = useGeo((s) => s.projection);
  const setProjection = useGeo((s) => s.setProjection);
  const openScenario = useGeo((s) => s.openScenario);
  const runScenario = useGeo((s) => s.runScenario);
  const saveTrialAsSimulation = useGeo((s) => s.saveTrialAsSimulation);
  const recordTrialRun = useGeo((s) => s.recordTrialRun);
  const saveOpeningView = useGeo((s) => s.saveOpeningView);
  const logActivity = useGeo((s) => s.logActivity);
  const selection = useGeo((s) => s.selection);
  const { files, reload } = useTree();
  const host = useGeo((s) => s.host);
  const project = useGeo((s) => s.project);
  const datasetRefs = useGeo((s) => s.datasetRefs);
  const addDatasetRef = useGeo((s) => s.addDatasetRef);
  // The Data tab is the shell's library; a file taken from it is named in the manifest's code by its ref from the
  // manifest's folder (`<reference role="dataset" path="…">`) and read where it is.
  const library = useMemo<StudioLibrary>(
    () => ({
      mount: surface?.mountLibrary,
      refs: datasetRefs,
      ...(project && !project.foreign
        ? {
            add: (address: string) =>
              void addDatasetRef(surface?.refTo ? surface.refTo(address) : address).catch((e: unknown) =>
                toastError(e instanceof Error ? e.message : String(e)),
              ),
          }
        : {}),
      read: async (ref: string) => (surface ? surface.readSibling(ref) : null),
    }),
    [surface, datasetRefs, addDatasetRef, project],
  );
  const roster = useGeo((s) => s.trials);
  const setTrials = useGeo((s) => s.setTrials);
  const storedDisplay = useGeo((s) => s.display);
  const setDisplay = useGeo((s) => s.setDisplay);
  const enabledLayers = useGeo((s) => s.enabledLayers);
  const simFrames = useGeo((s) => s.simFrames);
  const setSimFrames = useGeo((s) => s.setSimFrames);
  const simSpeed = useGeo((s) => s.simSpeed);
  const setSimSpeed = useGeo((s) => s.setSimSpeed);

  // ── The copy bags ─────────────────────────────────────────────────────────────────────────────────
  //
  // Every word the pure libraries put on a node, a parameter, a readout or a fact, resolved HERE. The ids
  // stay ids on the other side (a rung is `nation`, a family is `impact`, a quantity is `supply-loss`);
  // these tables are how each is SAID, which is why the libraries no longer title-case an identifier to
  // generate English at render time.
  const graphCopy = useMemo<GeoGraphCopy>(
    () => ({
      dynamics: {
        impact: tg("dynamics.impact.label"),
        flow: tg("dynamics.flow.label"),
        game: tg("dynamics.game.label"),
      },
      groups: {
        entities: tg("groups.entities"),
        "entities/nations": tg("groups.nations"),
        "entities/points": tg("groups.points"),
        "entities/project": tg("groups.project"),
        "entities/blocs": tg("groups.blocs"),
        resolution: tg("groups.resolution"),
        structure: tg("groups.structure"),
        logic: tg("groups.logic"),
        dynamics: tg("groups.dynamics"),
        coupling: tg("groups.coupling"),
        output: tg("groups.output"),
      },
      nodes: {
        regionGroup: (a) => tg("nodes.regionGroup", a),
        nations: (a) => tg("nodes.nations", a),
        pointKind: (a) => tg("nodes.pointKind", a),
        projectLevel: (a) => tg("nodes.projectLevel", a),
        entities: tg("nodes.entities"),
        blocs: (a) => tg("nodes.blocs", a),
        world: tg("nodes.world"),
        rungPlaces: (a) => tg("nodes.rungPlaces", a),
        inStructureAt: (a) => tg("nodes.inStructureAt", a),
        coverage: tg("nodes.coverage"),
        census: tg("nodes.census"),
        router: tg("nodes.router"),
        stage: (a) => tg("nodes.stage", a),
        couple: (a) => tg("nodes.couple", a),
        coupleAcross: (a) => tg("nodes.coupleAcross", a),
        map: tg("nodes.map"),
      },
      routerCase: (a) => tg("router.case", a),
      rungs: Object.fromEntries(
        GEO_LEVELS.map((level) => [level, tg(`rungs.${level}`)]),
      ) as GeoGraphCopy["rungs"],
      pointKinds: Object.fromEntries(
        Object.keys(GEO_POINT_LEVELS).map((kind) => [kind, tg(`pointKinds.${kind}`)]),
      ) as GeoGraphCopy["pointKinds"],
      quantities: Object.fromEntries(
        GEO_QUANTITIES.map((quantity) => [quantity, tg(`quantities.${quantity}`)]),
      ) as GeoGraphCopy["quantities"],
      levels: {
        blocHint: tg("levels.blocHint"),
        stagedHint: tg("levels.stagedHint"),
        unstagedHint: (a) => tg("levels.unstagedHint", a),
      },
    }),
    [tg],
  );

  /**
   * The SERIES' words — what a simulated quantity is called, and what grade of number it is.
   *
   * One bag for both surfaces that build series: the readouts and Compare (assembled here, from the
   * cohort's frames) and the tile itself (`TrialView`, which draws the same series as layers). It is
   * passed to the tile as a prop rather than re-resolved there, so a quantity cannot be named one thing
   * on the caption strip and another in the table column beside it.
   */
  const seriesCopy = useMemo<GeoSeriesCopy>(
    () => ({
      quality: {
        observed: tser("quality.observed"),
        estimated: tser("quality.estimated"),
        interpolated: tser("quality.interpolated"),
        forecast: tser("quality.forecast"),
        simulated: tser("quality.simulated"),
        missing: tser("quality.missing"),
        mixed: tser("quality.mixed"),
      },
      quantities: {
        inflow: tser("quantities.inflow"),
        outflow: tser("quantities.outflow"),
        stock: tser("quantities.stock"),
        withheld: tser("quantities.withheld"),
        output: tser("quantities.output"),
        finalDemand: tser("quantities.finalDemand"),
        effort: tser("quantities.effort"),
        stake: tser("quantities.stake"),
      },
      latestRun: tser("latestRun"),
      readout: (a) => {
        switch (a.stat) {
          case "total":
            return tser("readout.total", { label: a.label, quality: a.quality });
          case "mean":
            return tser("readout.mean", { label: a.label, quality: a.quality });
        }
      },
      seriesName: (a) => tser("seriesName", { label: a.label, quality: a.quality }),
    }),
    [tser],
  );

  /**
   * The runtime's own statements, worded.
   *
   * `lib/simulation.ts` returns a CODE and its arguments for every stage and every exchange — the shape
   * `app/cloud/lib/plan.ts` uses — and this is the one place they become sentences. The solver and the
   * quantity arrive as IDS and are looked up in the stage graph's tables, so the sentence about a stage
   * and the label on that stage's node in the Graph pane cannot use two different words for it.
   */
  const stageReasonText = useCallback(
    (reason: GeoStageReason): string => {
      const solver = (id: string) => graphCopy.dynamics[id as keyof GeoGraphCopy["dynamics"]] ?? id;
      switch (reason.code) {
        case "unsatisfiable":
          return tsim("stage.unsatisfiable", { error: reason.error });
        case "executing":
          return tsim("stage.executing", { steps: reason.steps, period: reason.period });
        case "noStageParams":
          return tsim("stage.noStageParams", { solver: solver(reason.solver) });
        case "nothingToDo":
          return tsim("stage.nothingToDo", { solver: solver(reason.solver) });
        case "noMembers":
          return tsim("stage.noMembers");
        case "noFactory":
          return tsim("stage.noFactory", { solver: solver(reason.solver) });
        case "noInstance":
          return tsim("stage.noInstance");
        case "phaseDisabled":
          return tsim("stage.phaseDisabled");
        case "drivenNatively":
          return tsim("stage.drivenNatively");
        case "declared":
          return tsim("stage.declared");
      }
    },
    [graphCopy, tsim],
  );

  const couplingReasonText = useCallback(
    (reason: GeoCouplingReason): string => {
      const quantity = (id: string) =>
        graphCopy.quantities[id as keyof GeoGraphCopy["quantities"]] ?? id;
      switch (reason.code) {
        case "exchanging":
          return tsim("coupling.exchanging", {
            quantity: quantity(reason.quantity),
            count: reason.members,
          });
        case "ambiguousLineage":
          return tsim("coupling.ambiguousLineage", {
            quantity: quantity(reason.quantity),
            count: reason.across,
          });
        case "tooFewGoverningAcross":
          return tsim("coupling.tooFewGoverningAcross", {
            quantity: quantity(reason.quantity),
            count: reason.across,
          });
        case "tooFewGoverning":
          return tsim("coupling.tooFewGoverning");
        case "mixedScale":
          return tsim("coupling.mixedScale");
        case "crossLadder":
          return tsim("coupling.crossLadder");
        case "endsNotLive":
          return tsim("coupling.endsNotLive");
        case "dropped":
          return tsim("coupling.dropped", { reason: reason.reason });
      }
    },
    [graphCopy, tsim],
  );

  const paramsCopy = useMemo<GeoParamsCopy>(
    () => ({
      groups: {
        scenario: t("params.scenario.label"),
        source: t("params.source.label"),
        dynamics: t("params.dynamics.label"),
        model: t("params.model.label"),
      },
      notes: {
        scenarioBaseline: t("params.scenario.baselineNote"),
        scenario: t("params.scenario.note"),
        source: t("params.source.note"),
        dynamics: t("params.dynamics.note"),
        model: t("params.model.note"),
      },
      fields: {
        events: t("params.scenario.events"),
        source: t("params.source.field"),
        engaged: t("params.dynamics.engaged"),
        complementarity: t("params.dynamics.complementarity"),
        model: t("params.model.field"),
        horizon: t("params.model.horizon"),
        horizonUnit: t("params.model.horizonUnit"),
        elasticity: t("params.model.elasticity"),
      },
      placeholders: {
        scenario: t("params.scenario.placeholder"),
        source: t("params.source.placeholder"),
        model: t("params.model.placeholder"),
      },
      sharedStack: t("sharedStack"),
      // A dynamics family is named once, by the stage graph's catalog — the Dynamics parameter and the
      // graph's own stage nodes must never drift into two different words for one computation.
      dynamics: (id) => graphCopy.dynamics[id as keyof GeoGraphCopy["dynamics"]] ?? id,
    }),
    [graphCopy, t],
  );

  const factsCopy = useMemo<GeoFactsCopy>(
    () => ({
      scenario: t("facts.scenario"),
      scenarioBaseline: t("facts.scenarioBaseline"),
      source: t("facts.source"),
      sharedStack: t("sharedStack"),
      dynamics: t("facts.dynamics"),
      dynamicsNone: t("facts.dynamicsNone"),
      dynamicsLabel: (id) => graphCopy.dynamics[id as keyof GeoGraphCopy["dynamics"]] ?? id,
      model: t("facts.model"),
      modelUnset: t("facts.modelUnset"),
      horizon: t("facts.horizon"),
      horizonMonths: (count) => t("facts.horizonMonths", { count }),
      elasticity: t("facts.elasticity"),
      complementarity: t("facts.complementarity"),
      simulated: t("facts.simulated"),
      simulatedValue: (a) => t("facts.simulatedValue", a),
      stageAdvancing: (a) => t("facts.stageAdvancing", a),
      run: t("facts.run"),
      status: t("facts.status"),
      statusValue: (status) => t(`status.${status}`),
    }),
    [graphCopy, t],
  );

  const readoutsCopy = useMemo<GeoReadoutsCopy>(
    () => ({
      deltaGdp: t("readouts.deltaGdp"),
      routes: t("readouts.routes"),
      affected: t("readouts.affected"),
      warnings: t("readouts.warnings"),
    }),
    [t],
  );

  const scenarioFiles = useMemo(
    () => files.filter((f) => isScenarioPath(f.name)),
    [files],
  );
  const modelFiles = useMemo(() => files.filter((f) => geoTypeForPath(f.name) === "model"), [files]);
  const layerFiles = useMemo(() => files.filter((f) => geoTypeForPath(f.name) === "layer"), [files]);
  const simulationFiles = useMemo(
    () => files.filter((f) => f.name.endsWith(".simulation")),
    [files],
  );
  const operations = useGeoOperationContext(scenarioFiles, modelFiles);

  /**
   * The trial ROSTER. A document that has never had one is migrated from its scenario files — the baseline
   * plus one trial per scenario file, which is exactly the cohort the old one-trial-per-file projection
   * produced, so an old project opens showing what it showed before.
   */
  const trials = useMemo(() => {
    const records =
      roster ??
      seedTrialRoster(
        scenarioFiles.map((f) => f.path),
        t("trials.baselineName"),
      );
    // A persisted record that carries no name keeps `""` through the store (which has no translator), and
    // is worded here — the one place a trial's name is read for the screen.
    return records.map((r) => (r.name ? r : { ...r, name: t("trials.untitled") }));
  }, [roster, scenarioFiles, t]);

  /** The grid's display state. Persisted beside the roster; `defaultGeoDisplay` is a fresh grid. */
  const display = useMemo<GeoDisplayState>(
    () => storedDisplay ?? defaultGeoDisplay(),
    [storedDisplay],
  );

  // ── The trials' data, resolved once ───────────────────────────────────────────────────────────────
  //
  // ONE hook call over the UNION of every trial's source plus the project's shared stack, then partitioned
  // per trial. A hook cannot be called per trial (the cohort's length changes), and resolving inside each
  // tile would put a trial's data out of reach of everything a tile does not render — the readouts, the
  // Compare matrix, and above all the SIMULATION, which has to advance a hidden trial too.
  const sourcePaths = useMemo(() => {
    const paths = new Set<string>(enabledLayers);
    for (const record of trials) {
      const source = paramsFrom(record.params).source;
      if (source) paths.add(source);
    }
    return [...paths];
  }, [enabledLayers, trials]);
  const resolved = useResolvedLayers(sourcePaths);
  const byPath = useMemo(() => new Map(resolved.map((l) => [l.path, l])), [resolved]);
  /** A trial's own sources: the layer it names, or the project's shared stack when it names none. */
  const sourcesFor = useCallback(
    (source: string): ResolvedLayer[] =>
      (source ? [source] : enabledLayers)
        .map((p) => byPath.get(p))
        .filter((l): l is ResolvedLayer => !!l),
    [byPath, enabledLayers],
  );

  /** Which economic rungs the Layers tab has switched on — read off the display record, not the document,
   *  because the document is built from this. */
  const levels = useMemo<GeoLevel[]>(() => {
    const on = GEO_LEVELS.filter((l) => display.toggles[`level:${l}`] === true);
    return on.length ? on : ["nation"];
  }, [display.toggles]);

  // ── What each trial SIMULATES ─────────────────────────────────────────────────────────────────────
  //
  // One entry per trial: its stage graph, the structure that graph's solvers run on, and the notes saying
  // how that structure was built (or why it could not be). Nothing here is synthesised — a project with no
  // bilateral flows builds no network, its stages get no payload, and the runtime reports them as
  // declared-not-executing. Inventing a gravity matrix out of centroids would be inventing the economy
  // these solvers are supposed to read.
  const trialSims = useMemo(() => {
    return trials.map((record) => {
      const p = paramsFrom(record.params);
      const build = geoNetworkFromSources(sourcesFor(p.source));
      const graph: GeoGraphOptions = {
        levels,
        dynamics: p.dynamics,
        docId: fileId,
        // ONE bag, set once: the Graph pane draws `geoStageGraph(graph)` and the cohort's runtime steps
        // the same options, so neither can word a stage differently from the other.
        copy: graphCopy,
        // Places the PROJECT brings, staged at the rung its own data declares — a trial over several
        // buildings or one person is this list, and nothing here is national.
        ...(build.members.length ? { members: build.members } : {}),
        // ONLY the fallback rung, for a trial with no structure at all. With a network, `geoStageGraph`
        // reads the rungs off that network's own nodes and builds one stage per family PER RUNG — so a
        // route table naming both countries and chokepoints computes at both, instead of the modal rung
        // computing and the other being drawn and governed by nothing. What you look at (`levels`, the
        // Layers tab) and what you compute are still different choices.
        ...(build.level ? { dynamicsLevel: build.level } : {}),
        ...(build.network
          ? { solver: { network: build.network, game: { complementarity: p.complementarity } } }
          : {}),
      };
      const input: GeoTrialSimulationInput = { graph, period: build.period };
      return { trialId: record.id, input, notes: build.notes };
    });
  }, [fileId, graphCopy, levels, sourcesFor, trials]);

  /** The stage graph the Graph pane draws for a trial — the SAME options the runtime is stepping. */
  const graphOptions = useMemo(
    () => new Map(trialSims.map((e) => [e.trialId, e.input.graph])),
    [trialSims],
  );
  const notesById = useMemo(() => new Map(trialSims.map((e) => [e.trialId, e.notes])), [trialSims]);

  // The cohort advances as ONE thing: a hidden trial keeps advancing and stays in Compare, so what steps
  // cannot be something a tile owns. It is created once and re-synced when a trial's COMPUTATION changes —
  // never re-created to advance, which is what would reset every trial's clock on every tick.
  const cohortRef = useRef<GeoCohortSimulation | null>(null);
  const entriesRef = useRef(trialSims);
  entriesRef.current = trialSims;
  const cohortSignature = useMemo(
    () => trialSims.map((e) => `${e.trialId}#${geoTrialSignature(e.input)}`).join("|"),
    [trialSims],
  );

  useEffect(() => {
    const cohort = (cohortRef.current ??= new GeoCohortSimulation());
    cohort.sync(entriesRef.current.map(({ trialId, input }) => ({ trialId, input })));
    setSimFrames(cohort.frames());
  }, [cohortSignature, setSimFrames]);

  useEffect(() => () => cohortRef.current?.dispose(), []);

  useEffect(() => {
    if (simSpeed <= 0) return;
    const timer = window.setInterval(() => {
      const cohort = cohortRef.current;
      if (!cohort) return;
      cohort.advance(simSpeed);
      setSimFrames(cohort.frames());
    }, TRANSPORT_MS);
    return () => window.clearInterval(timer);
  }, [simSpeed, setSimFrames]);

  /** What each trial is READING — summarised the same way, so both provenances reach the same surfaces. */
  const measuredByTrial = useMemo(
    () =>
      new Map(
        trials.map((r) => [
          r.id,
          summarizeAll(
            measuredSeries(sourcesFor(paramsFrom(r.params).source), seriesCopy),
            seriesCopy,
          ),
        ]),
      ),
    [seriesCopy, sourcesFor, trials],
  );

  /**
   * The studio document, PROJECTED. The roster says which trials are on the bench and with what parameters;
   * the FILES say what happened when each one ran and the LIVE COHORT says what each is computing now, and
   * both of those halves are re-derived on every render rather than cached, because the runs on disk and
   * the running solvers are the truth about them.
   */
  const doc = useMemo<StudioDocument>(() => {
    const base = emptyStudioDocument("geo");
    const studioTrials: StudioTrial[] = trials.map((record, index) => {
      const scenario = typeof record.params.scenario === "string" ? record.params.scenario : "";
      const key = scenario
        ? (scenario.slice(0, scenario.lastIndexOf("/")).split("/").pop() ?? "")
        : "";
      // The leading slash is added for a project at its drive's root, whose paths start with `simulations/`.
      const runs = key
        ? simulationFiles.filter((r) => `/${r.path}`.includes(`/simulations/${key}/`))
        : [];
      const latest = runs[runs.length - 1];
      const live = latest ? sims[latest.path] : undefined;
      const frame = simFrames[record.id];
      const state: GeoTrialState = {
        simulation: latest?.path,
        status: live?.status,
        progress: live?.progress,
        ...(frame
          ? {
              sim: {
                periods: frame.periods,
                periodLabel: frame.periodLabel,
                // The runtime's codes become sentences HERE — the trial's state carries words, because
                // `geoDefinitionFacts` prints them and has no translator of its own.
                stages: frame.stages.map((s) => ({
                  id: s.id,
                  label: s.label,
                  level: s.level,
                  executing: s.executing,
                  reason: stageReasonText(s.reason),
                })),
                // Declared exchanges, delivering or not — the cross-rung one is not, by construction.
                // A link's label is the QUANTITY it moves: its id (`couple_supply-loss_nation`) is a
                // machine name, and it was going onto the screen as a fact label.
                couplings: frame.couplings.map((c) => ({
                  id: c.id,
                  quantity: c.quantity,
                  label: graphCopy.quantities[c.quantity as GeoQuantity] ?? c.quantity,
                  delivering: c.delivering,
                  reason: couplingReasonText(c.reason),
                })),
                series: summarizeAll(simulatedSeries(frame, seriesCopy), seriesCopy),
              },
            }
          : {}),
        measured: measuredByTrial.get(record.id) ?? [],
      };
      return StudioTrial.parse({
        id: record.id,
        name: record.name,
        color: trialSwatch(index),
        visible: record.visible,
        params: record.params,
        state: state as unknown as Record<string, unknown>,
      });
    });

    return StudioDocument.parse({
      ...base,
      trials: studioTrials,
      // THE EXPERIMENT'S PARAMETER DEFAULTS. `components/studio/paramScope.ts` keeps one default per
      // parameter on the document and only the OVERRIDES on each trial, so a trial that never touched a
      // parameter follows the default and moving the default moves it. That contract needs both halves of
      // the round trip: this projects the persisted defaults in, and `onChange` reads them back out.
      meta: { ...base.meta, ...geoDocumentMeta(display) },
      view: {
        ...base.view,
        // The experiment's view mode. A tile may override it in its own scope
        // (`view.options["tile:<id>:mode"]`, `components/studio/tileView.ts`), which is how one data
        // source is shown as a map and as a chart at the same time.
        mode: display.mode,
        toggles: display.toggles,
        options: display.options,
        env: display.env,
        // THE COHORT'S TRANSPORT, in rate periods per tick. It is the shell's own speed pill — geo does not
        // get a second play button — and it is deliberately NOT part of the persisted display record, so an
        // experiment always opens paused rather than starting to advance (and autosave) when it is opened.
        speed: simSpeed,
        columns: display.columns,
        compareOpen: display.compareOpen,
      },
      sources: files.map((f) => f.path),
    });
  }, [
    couplingReasonText,
    display,
    files,
    graphCopy,
    measuredByTrial,
    seriesCopy,
    simFrames,
    simSpeed,
    simulationFiles,
    sims,
    stageReasonText,
    trials,
  ]);

  /**
   * Interpret the shell's edits back onto the store.
   *
   * Both halves round-trip now. The ROSTER carries every trial edit — add, rename, hide, and every
   * parameter including the data source and the engaged dynamics — which is what makes two trials over one
   * scenario, or two over one source, expressible at all. The DISPLAY record carries the grid's own state.
   * Neither writes a geo file: a trial names its scenario, and editing that scenario's events is still done
   * by opening it, never by a sidebar slider silently rewriting a document on disk.
   */
  const onChange = useCallback(
    (next: StudioDocument) => {
      const records = trialRecords(next.trials);
      if (JSON.stringify(records) !== JSON.stringify(trials)) setTrials(records);

      const nextDisplay: GeoDisplayState = {
        columns: next.view.columns,
        compareOpen: next.view.compareOpen,
        mode: next.view.mode ?? display.mode,
        toggles: next.view.toggles,
        options: next.view.options,
        env: next.view.env,
        // `next.meta` was the half of the round trip this callback never read, and the failure was
        // completely silent: setting an experiment-wide default wrote it onto a document that was rebuilt
        // from the store on the next render, so the value disappeared and every trial fell back to the
        // studio's seed. Nothing errored, nothing logged, and the control looked like it worked.
        paramDefaults: geoParamDefaults(next),
      };
      if (JSON.stringify(nextDisplay) !== JSON.stringify(display)) setDisplay(nextDisplay);

      // The transport rides the store, not the display record — see the `speed` note in the projection.
      if (next.view.speed !== simSpeed) setSimSpeed(next.view.speed);

      // The store's projection is the same choice under another name (the agent's `set_camera` tool sets
      // it), so the two are kept in step rather than allowed to disagree about what the grid is drawing.
      const wanted =
        next.view.mode === "map"
          ? MAP_PROJECTION
          : next.view.mode === "globe"
            ? GLOBE_PROJECTION
            : null;
      if (wanted && wanted !== projection) setProjection(wanted);
    },
    [display, projection, setDisplay, setProjection, setSimSpeed, setTrials, simSpeed, trials],
  );

  // A country picked on any globe fills the Entity tab. The store already owns the selection so the
  // legend, the charts and the globes all agree on it; the studio just surfaces it.
  const entity = useMemo<StudioEntity | null>(() => {
    if (!selection) return null;
    return {
      trialId: activeScenario ?? BASELINE_TRIAL,
      id: selection.id,
      label: selection.id,
      kind: selection.kind,
      facts: [{ label: t("entity.kindLabel"), value: selection.kind }],
      provenance: t("entity.provenance"),
    };
  }, [activeScenario, selection, t]);

  /** Every data source a trial can name: the project's `.geolayer.tsx` files, plus the run-derived impact layer. */
  const sourceOptions = useMemo(
    () => [
      ...layerFiles.map((f) => ({ value: f.path, label: geoFileName(f.name) })),
      { value: IMPACT_LAYER, label: t("sources.impactLabel") },
    ],
    [layerFiles, t],
  );

  const definition = useMemo<StudioDefinition>(() => {
    const controls: StudioDisplayControl[] = [
      {
        /**
         * The view mode — how the picture is made, not what is in it. Globe and Map are the same data
         * projected two ways; Chart and Table are the same data read rather than located.
         *
         * One control, editable at TWO SCOPES: ⋯ → View sets it for the experiment, a tile's own gear sets
         * it for that tile alone (`components/studio/tileView.ts`). That is what makes the tile's identity
         * the pair (trial, view mode) — two trials sharing one data source can be a map and a table side
         * by side — without the mode ever becoming a trial parameter and showing up in Compare as a
         * difference between two computations.
         */
        kind: "mode",
        id: "view-mode",
        label: t("controls.view.label"),
        group: "view",
        options: [
          { value: "globe", label: t("controls.view.options.globe") },
          { value: "map", label: t("controls.view.options.map") },
          { value: "chart", label: t("controls.view.options.chart") },
          { value: "table", label: t("controls.view.options.table") },
        ],
      },
      {
        // The ECONOMIC ladder — which rung the scenario is resolved at. A layer, because it changes what
        // the map is showing you rather than what any trial computes; the DYNAMICS that run over it are
        // the trial parameter.
        kind: "multi",
        id: "level",
        label: t("controls.resolution.label"),
        defaultOn: false,
        options: geoLevelOptions(graphCopy),
      },
      {
        // What the territories look like when NOTHING is encoded into them. A world of identical grey
        // polygons is legible as "land" and useless for telling one country from the next; this is a real
        // graph colouring over the border adjacency, so no two neighbours share a tone.
        kind: "select",
        id: TERRITORY_PALETTE_CONTROL,
        label: t("controls.palette.label"),
        note: t("controls.palette.note"),
        options: TERRITORY_PALETTES.map((p) => ({
          value: p.id,
          label: t(`controls.palette.options.${p.id}`),
        })),
      },
      {
        // WHICH territories the colouring is about. Fill and outline ask the same question independently:
        // filling by region while outlining nations says "these countries are one bloc, and here are its
        // members", which one combined control could never say.
        kind: "select",
        id: TERRITORY_FILL_CONTROL,
        label: t("controls.fill.label"),
        note: t("controls.fill.note"),
        options: TERRITORY_LAYERS.map((l) => ({
          value: l.id,
          label: t(`controls.territoryLayers.${l.id}.label`),
          hint: t(`controls.territoryLayers.${l.id}.note`),
        })),
      },
      {
        // Borders are their own stratum, independent of the fill: an uncoloured map with borders and a
        // coloured one without them are both legitimate, and a single palette control could offer neither.
        kind: "toggle",
        id: TERRITORY_BORDERS_CONTROL,
        label: t("controls.borders.label"),
        defaultOn: TERRITORY_BORDERS_DEFAULT_ON,
        hint: t("controls.borders.hint"),
      },
      {
        kind: "select",
        id: TERRITORY_OUTLINE_CONTROL,
        label: t("controls.outline.label"),
        note: t("controls.outline.note"),
        options: TERRITORY_LAYERS.map((l) => ({
          value: l.id,
          label: t(`controls.territoryLayers.${l.id}.label`),
          hint: t(`controls.territoryLayers.${l.id}.note`),
        })),
      },
      {
        /**
         * The manifest is the project's, the view is the person's: `persistWorkspace` keeps this camera and
         * date range in the workspace, and this action is the one deliberate way they become the project's
         * own defaults (written into its `.geo.tsx`). A `PanelAction` owns no view field — it acts.
         */
        id: "opening-view",
        kind: "action",
        label: t("controls.openingView.label"),
        hint: t("controls.openingView.hint"),
        icon: <Icons.Pin className="h-3.5 w-3.5" />,
        disabled: !!project?.foreign,
        onSelect: () =>
          void saveOpeningView().catch((e: unknown) =>
            logActivity({
              kind: "warning",
              message: t("controls.openingView.failed", { error: e instanceof Error ? e.message : String(e) }),
            }),
          ),
      },
    ];

    return {
      kind: "geo",
      trialNoun: { singular: t("trialSingular"), plural: t("trialPlural") },
      icon: <Icons.Fork className="h-3.5 w-3.5" />,
      paramGroups: (trial) =>
        geoParamGroups(trial, {
          scenarios: scenarioFiles.map((f) => ({ value: f.path, label: scenarioName(f.path) })),
          models: modelFiles.map((f) => ({ value: f.path, label: f.name.replace(/\.model$/, "") })),
          sources: sourceOptions,
          copy: paramsCopy,
        }),
      displayControls: () => controls,
      /**
       * A globe hangs in SPACE. The backdrops offered are the ones a planet is seen against; a warehouse
       * or a shop floor belongs to a human subject and is not offered here. There is no 3D rig and no
       * floor to catch a shadow — the map is drawn, not lit — so lighting, ground and projection are not
       * offered at all rather than shown as controls that do nothing.
       */
      env: {
        skybox: ["auto", "none", "space", "natural"],
        ground: false,
        ortho: false,
        fixed: { lighting: "studio", ground: false, ortho: false },
      },
      // Geo's layers are FILES, so they render under the declared ones in the shared Layers tab rather
      // than in a tab of their own.
      renderLayerExtras: () => <GeoFileLayers layerFiles={layerFiles} />,
      /**
       * The trial's stage graph on the ECONOMIC ladder. `nation` and `region` are backed by the bundled
       * world data; the rungs below are declared and not staged, and the Graph pane reports that per
       * member rather than drawing an empty box that reads like a running model.
       *
       * It is built from THE SAME options the cohort is stepping (`graphOptions`), so the diagram in the
       * Graph pane and the thing actually advancing cannot describe two different models — including the
       * per-trial structure, which is why this is a lookup rather than a rebuild from the document.
       */
      stageGraph: (_d, trial) => ({
        graph: geoStageGraph(
          (trial && graphOptions.get(trial.id)) ?? { levels, docId: fileId, copy: graphCopy },
        ),
        ctx: {},
        // Spread the constant rather than restating it: importing it is what registers the factories, so
        // the declaration and the registration cannot drift. Note this is a claim about FAMILIES, not
        // about data — a project with no route dataset registers these solvers and still hands them no
        // network, and the runtime reports that stage as `no-stage-params`.
        executes: [...GEO_SOLVER_KINDS],
        // What runs them is the one simulation engine: each family is one of its system kinds.
        registered: [...GEO_SOLVER_KINDS],
      }),
      // One tile = one trial, in that tile's own view mode, over that trial's own data source — and over
      // whatever its own simulation is emitting, which is the other half of what a tile draws.
      renderTrial: ({ trial, doc: d, resetNonce, env }) => (
        <TrialView trial={trial} doc={d} resetNonce={resetNonce} env={env} copy={seriesCopy} />
      ),
      captionReadouts: (trial) => geoCaptionReadouts(trial, fmt, readoutsCopy),
      /**
       * The caption's one line of prose, worded HERE from the code the library returns.
       *
       * Two catalogs meet on that one field, exactly as a plan line and a forwarded parse diagnostic do
       * in `app/cloud/components/bottom/PlanPanel.tsx`: a caption code is a sentence about the live
       * simulation (`caption.*`), and anything else is a batch run's STATUS passed straight through
       * (`status.*`) — which used to be printed as the raw enum, so a failed run said "failed".
       */
      captionMeta: (trial) => {
        const meta = geoCaptionMeta(trial, fmt);
        return meta.code in GEO_CAPTION_CODES
          ? t(`caption.${meta.code}`, meta.args)
          : t(`status.${meta.code}`, meta.args);
      },
      readouts: (trial) => geoReadouts(trial, fmt, readoutsCopy),
      definitionFacts: (trial) => geoDefinitionFacts(trial, factsCopy),
      // Geo counts MODEL PERIODS, not seconds, and the rail is fine with that: it needs a clock that
      // only goes forward, not one that counts anybody's time. A scenario that has not run has none.
      clock: (trial) => stateOf(trial).sim?.periods ?? null,
      renderTrialExtras: (trial) => (
        <TrialExtras
          trial={trial}
          notes={notesById.get(trial.id) ?? []}
          onOpen={() => {
            const path = paramsOf(trial).scenario;
            if (path) void openScenario(path);
          }}
          onRun={() => {
            const path = paramsOf(trial).scenario;
            if (path) void runScenario(path);
          }}
          // The trial as a FILE: its scene, compiled as the cohort compiles it, written as a design in this project's
          // folder, where the workbench's globe, graph, charts and run replay read it.
          onSaveSimulation={() => {
            const input = trialSims.find((e) => e.trialId === trial.id)?.input;
            if (input)
              void saveTrialAsSimulation(
                input,
                trial.name,
                trialDesignPath(
                  trials.map((r) => r.name),
                  trials.findIndex((r) => r.id === trial.id),
                ),
              );
          }}
          // The trial's RUN beside that design: the trial's own horizon, stepped on the one engine and recorded with
          // the principal this pane says is acting, so a replay of the design needs no second press anywhere.
          onRecordRun={() => {
            const input = trialSims.find((e) => e.trialId === trial.id)?.input;
            if (input)
              void recordTrialRun(
                input,
                trial.name,
                trialDesignPath(
                  trials.map((r) => r.name),
                  trials.findIndex((r) => r.id === trial.id),
                ),
                paramsOf(trial).horizonMonths,
              );
          }}
        />
      ),
      /**
       * THE DATA DATE — which is not the simulation clock, and the two are deliberately different things.
       *
       * The speed pill advances every trial's SOLVERS by a rate period per tick. This scrubber picks the
       * date each dataset is evaluated AT: it moves what the trials are reading, and every layer, chart and
       * legend re-evaluates against it. They are both time and they are not the same time, so one is the
       * shell's transport and the other is a dock — a strip that is part of the picture, always visible,
       * with the bottom pane sliding in underneath rather than over.
       */
      bottomDock: () => <Timeline />,
      data: {
        exts: ["csv", "json", "geojson", "topojson", "parquet", "nc", "tif"],
      },
      seedParams: geoSeedParams,
    };
  }, [
    factsCopy,
    fileId,
    fmt,
    graphCopy,
    graphOptions,
    layerFiles,
    levels,
    logActivity,
    modelFiles,
    notesById,
    openScenario,
    paramsCopy,
    project?.foreign,
    readoutsCopy,
    runScenario,
    saveOpeningView,
    seriesCopy,
    scenarioFiles,
    sourceOptions,
    t,
  ]);

  if (error) {
    return (
      <div className="grid h-[calc(100dvh-var(--cagi-header-h,var(--cagi-header-row-h)))] place-items-center px-6 text-center">
        <div className="flex max-w-md flex-col items-center gap-2">
          <Icons.Info className="text-muted h-8 w-8" />
          <h1 className="text-text-strong text-base font-semibold">
            {t("error.title", { fileName })}
          </h1>
          {/* Two catalogs on one field: our own sentence for a manifest we could not READ, and the
              schema layer's own text forwarded verbatim for one we could not PARSE. */}
          <p className="text-text-soft text-sm">
            {error.code === "unreadable"
              ? t("error.unreadable", { name: error.name })
              : t("error.invalid", { detail: error.detail })}
          </p>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div
        role="status"
        aria-label={t("loading")}
        className="grid h-[calc(100dvh-var(--cagi-header-h,var(--cagi-header-row-h)))] min-h-[45vh] place-items-center"
      >
        <LogoLoader size={36} className="text-brand" />
      </div>
    );
  }

  return (
    // The operations' panels belong to this element (`data-op-root`): they float over the studio and stay in it.
    <div data-op-root="" className="relative flex h-full min-h-0 min-w-0 flex-col">
      <OperationsBar ctx={operations.ctx} pick={operations.pick} canEdit={!project?.foreign} />
      <div className="min-h-0 flex-1">
      <StudioShell
        definition={definition}
        doc={doc}
        onChange={onChange}
        canEdit
        fileId={fileId}
        fileName={fileName}
        ownerScope={ownerScope}
        speedPresets={SPEED_PRESETS}
        entity={entity}
        library={library}
        onApplyTemplate={async (template) => {
          if (!project) return;
          // A geo template writes real scenario/dataset/model FILES into the project folder — the
          // applet's own rule that a demo is not fake frontend state. The grid picks the new trials up
          // from the next listing.
          // Inline rather than a `buildGeoTemplateTranslations(t)` helper: passing the translator
          // into a helper hides every one of these keys from `check-catalog-freshness`, which
          // then reports them as orphans and the next cleanup deletes them. That is exactly how
          // this subtree was lost once already.
          const translations: GeoTemplateTranslations = {
            energyOilProductionSource: tgeo("demo.datasets.energyOilProductionSource"),
            energyImportDependencySource: tgeo("demo.datasets.energyImportDependencySource"),
            industrialOutputSource: tgeo("demo.datasets.industrialOutputSource"),
            gdpSource: tgeo("demo.datasets.gdpSource"),
            semiconductorExposureSource: tgeo("demo.datasets.semiconductorExposureSource"),
            chopointthroughputSource: tgeo("demo.datasets.chopointthroughputSource"),
            oilFlowsSource: tgeo("demo.datasets.oilFlowsSource"),
            fabCapacitySource: tgeo("demo.datasets.fabCapacitySource"),
            mineralOutputSource: tgeo("demo.datasets.mineralOutputSource"),
            inflationSource: tgeo("demo.datasets.inflationSource"),
            rareEarthExposureSource: tgeo("demo.datasets.rareEarthExposureSource"),
            gdpShare: tgeo("demo.units.gdpShare"),
            hormuzClosureNote: tgeo("demo.scenarios.hormuzClosureNote"),
            rareEarthExportControlsNote: tgeo("demo.scenarios.rareEarthExportControlsNote"),
            usChinaTariffsNote: tgeo("demo.scenarios.usChinaTariffsNote"),
            regionalEnergyShockNote: tgeo("demo.scenarios.regionalEnergyShockNote"),
            severityPackNote: tgeo("templates.severityPackNote"),
          };
          await seedGeoTemplate(host, project.root, template.id as GeoTemplateId, translations);
          reload();
        }}
      />
      </div>
      {/* A `.georeport.tsx` or `.geograph.tsx` opened from the Data tab still composes over the workspace. */}
      <ReportView />
      <GraphView />
    </div>
  );
}

/**
 * The trial details footer: what this trial is running on, then the file actions.
 *
 * `notes` is the build log of the trial's STRUCTURE — which dataset became the flows, which declared a role,
 * and which was rejected and why. It sits above everything else because a trial whose dynamics are all
 * declared-not-executing has exactly one question worth answering, and it is this one.
 */
function TrialExtras({
  trial,
  notes,
  onOpen,
  onRun,
  onSaveSimulation,
  onRecordRun,
}: {
  trial: StudioTrial;
  notes: GeoNetworkNote[];
  onOpen: () => void;
  onRun: () => void;
  onSaveSimulation: () => void;
  onRecordRun: () => void;
}) {
  const t = useTranslations("app.geo.studio");
  // The structure build log. `lib/network.ts` emits CODES; the wording is here, because that library
  // has no viewer — and because a `notes.push("…")` argument is invisible to the copy gate, which is
  // how eleven English sentences survived every earlier pass.
  const tNet = useTranslations("app.geo.network");
  const p = paramsOf(trial);
  const s = stateOf(trial);
  const running = s.status === "running";
  // The details pane reads THIS trial's source, exactly as its tile does — a chart under trial B that
  // plotted trial A's data would be the same bug the grid had, moved to the sidebar.
  const sources = useMemo(() => (p.source ? [p.source] : undefined), [p.source]);
  const layers = useResolvedLayers(sources);

  const structure = p.dynamics.length ? (
    <div className="flex flex-col gap-1">
      <InspectorSubhead>{t("trial.structureLabel")}</InspectorSubhead>
      <ul className="text-text-soft flex flex-col gap-0.5 text-xs leading-4">
        {notes.map((note, i) => (
          // `note.args` is undefined for the codes that take none; next-intl accepts that.
          <li key={`${note.code}-${i}`}>
            {/* A template HOLE, not a bare variable: `check-catalog-freshness` resolves
                `note.${x}` as a pattern, while `tNet(note.code)` is a computed key it reports as
                unresolvable — which makes the orphan half of the check unprovable for the whole
                catalog, not just for these eleven. */}
            {tNet(`note.${note.code}`, "args" in note ? note.args : undefined)}
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  // The trial as a FILE the rest of the workbench reads. Offered for the baseline too: it computes, and its world
  // is the same file with no events applied.
  const saveSimulation = (
    <button
      type="button"
      onClick={onSaveSimulation}
      title={t("trial.saveSimulationHint")}
      className="border-line bg-surface text-text-strong hover:border-muted flex w-full items-center justify-center gap-1.5 rounded-2xl border py-1.5 text-xs font-medium transition"
    >
      <Icons.Globe className="h-3.5 w-3.5" /> {t("trial.saveSimulation")}
    </button>
  );

  // The run beside that world: the trial steps its own horizon on the one engine, and the workbench's run replay has
  // the frames without anybody opening the world and pressing simulate.
  const recordRun = (
    <button
      type="button"
      onClick={onRecordRun}
      title={t("trial.recordRunHint", { periods: p.horizonMonths })}
      className="border-line bg-surface text-text-strong hover:border-muted flex w-full items-center justify-center gap-1.5 rounded-2xl border py-1.5 text-xs font-medium transition"
    >
      <Icons.Play className="h-3.5 w-3.5" /> {t("trial.recordRun")}
    </button>
  );

  if (!p.scenario) {
    return (
      <>
        {structure}
        <p className="text-muted text-xs leading-4">{t("trial.baselineNote")}</p>
        {saveSimulation}
        {recordRun}
      </>
    );
  }

  return (
    <>
      {structure}
      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={onOpen}
          className="border-line bg-surface text-text-strong hover:border-muted flex flex-1 items-center justify-center gap-1.5 rounded-2xl border py-1.5 text-xs font-medium transition"
        >
          <Icons.Pencil className="h-3.5 w-3.5" /> {t("trial.editEvents")}
        </button>
        <button
          type="button"
          disabled={running}
          onClick={onRun}
          className="border-line bg-surface text-text-strong hover:border-muted flex flex-1 items-center justify-center gap-1.5 rounded-2xl border py-1.5 text-xs font-medium transition disabled:opacity-60"
        >
          {running ? (
            <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Icons.Play className="h-3.5 w-3.5" />
          )}
          {running
            ? t("trial.runProgress", { percent: Math.round((s.progress ?? 0) * 100) })
            : t("trial.run")}
        </button>
      </div>
      {saveSimulation}
      {recordRun}
      {s.warnings?.length ? (
        <ul className="text-warn flex list-disc flex-col gap-0.5 pl-4 text-xs leading-4">
          {s.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {/* The charts + table react to the shared selection and the timeline, so they belong to the trial
          they describe rather than to a region of their own. */}
      <div className="border-line h-56 overflow-hidden rounded-2xl border">
        <ChartsDock layers={layers} />
      </div>
    </>
  );
}
