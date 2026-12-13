import { isDirectory } from "@commandagi/node-kinds";
// The applet STATE STORE — the single home for the four state families the spec separates (§22):
//   • ephemeral (hover, drag)                 — transient, never persisted
//   • workspace UI (tabs, camera, timeline)   — persisted into .workspace / .view files
//   • file-backed domain state                — lives in files; mirrored here as a read-through cache
//   • simulation execution state              — a run manifest + streamed updates
// Domain state is NEVER duplicated as canonical react state: files are the source of truth, and the cache
// is invalidated by adapter watch events. Components read via selectors; writes go through the adapter.

import { createContext, createElement, useContext, useEffect, type ReactNode } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { NoGeoHost, type GeoeconomicsHostAdapter } from "./host";
import {
  makeGeoFile,
  parseGeoFile,
  serializeGeoFile,
  type Camera,
  type DatasetData,
  type EventData,
  type GeoFile,
  type ModelData,
  type ParamsData,
  type ScenarioData,
  type SimulationData,
  type TimelineState,
  type ViewData,
  type WorkspaceData,
} from "@commandagi/app-geoeconomics/schemas";
import { addShockTarget, runScenario, type GeoOperationContext, type GeoOperationEvent } from "@commandagi/app-geoeconomics/project-operations";
import { entityLocation } from "@commandagi/app-geoeconomics/world";
import type { Projection } from "@commandagi/app-geoeconomics/projection";
import { IMPACT_LAYER } from "@commandagi/app-geoeconomics/layers";
import { seedDemoProject, type DemoProjectTranslations } from "./demo";
import { parseGeoProject, GEO_PROJECT } from "@commandagi/app-geoeconomics/newProject";

import { localId } from "@commandagi/app-geoeconomics/format";
import type { GeoSimFrame, GeoTrialSimulationInput } from "@commandagi/app-geoeconomics/simulation";
import { trialDesign, trialDesignText, trialDesignUnplaced } from "@commandagi/app-geoeconomics/trialDesign";
import { recordTrialRun as writeTrialRun } from "@commandagi/app-geoeconomics/trialRun";
import {
  defaultGeoDisplay,
  parseGeoDisplay,
  parseTrialRoster,
  type GeoDisplayState,
  type GeoTrialRecord,
} from "./studio";

/**
 * The project the applet is mounted on — built from the `.geo.tsx` node `/app/geoeconomics/<node…>` resolved.
 * There is no ambient project and no default folder: a geo surface exists only for a node in the path
 * (docs/product/APP_URLS.md §1.1), so every path below is relative to THIS document's folder.
 */
export interface GeoProject {
  /** The Drive node id in the URL — the shareable address of this project. */
  nodeId: string;
  /** The manifest's file name, e.g. `Trade war.geo.tsx`. */
  name: string;
  /** Full drive path of the manifest, e.g. `geoeconomics/Trade war.geo.tsx`. */
  path: string;
  /** The folder containing the manifest — the project ROOT every other geo file resolves against. */
  root: string;
  /** The SPACE the project lives in, from the resolved node. Every other geo file is addressed by
   *  path, and a path names no owner, so without this a project opened by anyone but its owner
   *  resolved against the VIEWER's drive and found nothing. */
  ownerType?: string;
  ownerId?: string;
  /** True when the resolver reported this node as somebody else's (`shared`) — an org's project, a
   *  shared one, or a public one opened by a stranger. */
  foreign?: boolean;
  /** Where the project's files are read and written (the workbench pane's files). */
  host: GeoeconomicsHostAdapter;
}

/** Join a project-relative path onto a root, tolerating a project that lives at the drive root. */
export function joinRoot(root: string, rel: string): string {
  return root ? `${root}/${rel}` : rel;
}

/**
 * A path inside the OPEN project. Throws when nothing is open rather than inventing a folder: an
 * action that needs a project and has none is a bug in the caller, and a silent default is exactly how
 * files used to end up scattered in a hard-coded `geoeconomics/` directory nobody chose.
 */
export function projectPath(rel: string, store: GeoStore = activeGeoStore()): string {
  return projectPathIn(store.getState().project, rel);
}
/** The refs a manifest's `<reference role="dataset">` elements name, in order. */
function datasetRefsOf(body: string): string[] {
  try {
    const refs = (JSON.parse(body) as { references?: unknown }).references;
    return Array.isArray(refs)
      ? refs.flatMap((r) => (r && typeof r === "object" && (r as { role?: unknown }).role === "dataset" && typeof (r as { path?: unknown }).path === "string" ? [(r as { path: string }).path] : []))
      : [];
  } catch {
    return [];
  }
}

function projectPathIn(project: GeoProject | null, rel: string): string {
  if (!project)
    throw new Error(
      "geo: no project is open — the store is initialised from the route's .geo.tsx file",
    );
  return joinRoot(project.root, rel);
}

/** Where this document's workspace state persists — one per manifest, so two projects never collide. */
function workspacePathFor(project: GeoProject): string {
  const base = project.name.replace(GEO_PROJECT, "") || "project";
  return joinRoot(project.root, `workspaces/${base}.workspace`);
}

export type Selection = { kind: string; id: string } | null;

export interface ActivityEntry {
  id: string;
  at: string;
  kind: "file-change" | "sim" | "warning" | "info";
  message: string;
  path?: string;
}

/**
 * WHY the project would not open, as a CODE — never as a sentence.
 *
 * This store is a zustand slice with no translator and must never be given one (a `t` crossing a
 * library boundary makes every key it touches read as an orphan to the catalog's freshness gate), and
 * `GeoStudio.tsx` renders this straight into its error surface. So the two cases are named and worded
 * there, the way a plan line and a forwarded parse diagnostic are in `app/cloud`. `invalid` FORWARDS
 * the schema layer's own text, which belongs to `@commandagi/app-geoeconomics` rather than to this applet.
 */
export type GeoLoadError =
  | { code: "unreadable"; name: string }
  | { code: "invalid"; detail: string };

/** A parsed-or-invalid cache entry. */
export type CacheEntry =
  | { ok: true; file: GeoFile }
  | { ok: false; error: string }
  | { loading: true };

interface GeoState {
  host: GeoeconomicsHostAdapter;
  /** The `.geo.tsx` document this surface is mounted on. `null` until {@link GeoState.init} resolves it. */
  project: GeoProject | null;
  ready: boolean;
  /** A manifest we could not read — rendered as an explicit surface, never as an empty globe. */
  error: GeoLoadError | null;
  /** The datasets the manifest names by ref (`<reference role="dataset" path="…">`): paths from its folder, or
   *  addresses on another drive. The studio's measured references are read from these files where they are. */
  datasetRefs: string[];

  // ── file cache + tree ──
  cache: Record<string, CacheEntry>;
  /** monotonically bumped whenever the fs changes → cheap invalidation signal for tree/listeners. */
  fsVersion: number;

  // ── workspace UI state (persisted to .workspace) ──
  lhsTab: string;
  rhsTab: string;
  camera: Camera;
  projection: Projection;
  timeline: TimelineState;
  selection: Selection;
  /**
   * The shock (its `.shock.tsx`) a click on the globe adds its place to. Null: a click only selects. Not persisted:
   * it is a mode of the pointer, and the shock's targets are what the file holds.
   */
  shockEvent: string | null;
  /** Enabled layer file paths, in draw order (bottom→top). */
  enabledLayers: string[];
  layerOverrides: Record<string, { opacity?: number; visible?: boolean }>;
  activeScenario: string | null;
  comparison: { enabled: boolean; scenarioPath: string | null };
  /**
   * The studio's TRIAL ROSTER — which trials are on the bench, with their parameters.
   *
   * `null` means this document has never had one, which is how a project authored before trials became
   * first-class is recognised and migrated (see `seedTrialRoster`). It is NOT the same as an empty
   * roster: an experiment whose trials were all deleted must stay empty rather than re-growing one per
   * scenario file every time it is opened.
   *
   * It lives here rather than in a scenario file because a trial is not a scenario: it NAMES one
   * (like it names a model and a data source), and two trials may name the same one.
   */
  trials: GeoTrialRecord[] | null;
  /** The grid's display state (density, view modes, territory fill/borders). `null` = never set. */
  display: GeoDisplayState | null;
  /** Center analytical charts/table dock open. */
  chartsOpen: boolean;
  /** Path of a .report open in the center composer (null = none). */
  openReport: string | null;
  /** Path of a .graph open in the center graph viewer (null = none). */
  openGraph: string | null;
  openFiles: string[];

  // ── ephemeral ──
  hover: Selection;

  // ── simulation execution ──
  sims: Record<string, { progress: number; status: SimulationData["status"]; message?: string }>;
  /**
   * The LIVE stage-graph simulation, one frame per trial — what each trial is computing right now, with
   * per-member values. Ephemeral by construction: it is never written to the workspace file, so opening a
   * project never resurrects a half-advanced cohort and reading one never edits it for everybody it is
   * shared with (docs/product/EXPERIMENT_STUDIOS.md: "a studio opens PAUSED").
   *
   * It lives in the store rather than in `trial.state` because the frames are per-member and change on
   * every tick, while a trial's state is a projection the shell diffs and persists.
   */
  simFrames: Record<string, GeoSimFrame>;
  /**
   * The cohort transport, in steps per tick. `0` is paused, and it is where every project opens.
   *
   * NOT part of {@link GeoState.display}: the display record is persisted into the workspace, and a
   * persisted speed would mean a shared experiment started advancing (and autosaving) the moment somebody
   * opened it.
   */
  simSpeed: number;

  // ── activity ──
  activity: ActivityEntry[];

  // actions
  init(project: GeoProject): Promise<void>;
  /** Write the demonstration project into THIS project's folder. Explicit, user-invoked, never on visit. */
  seedDemo(translations: DemoProjectTranslations): Promise<void>;
  loadFile(path: string): Promise<CacheEntry>;
  writeFile(path: string, file: GeoFile): Promise<void>;
  setLhsTab(id: string): void;
  setRhsTab(id: string): void;
  setCamera(camera: Partial<Camera>): void;
  setProjection(p: Projection): void;
  setTime(current: string): void;
  setPlaying(playing: boolean): void;
  select(sel: Selection): void;
  armShockEvent(path: string | null): void;
  setHover(sel: Selection): void;
  toggleLayer(path: string): void;
  toggleCharts(): void;
  setOpenReport(path: string | null): void;
  setOpenGraph(path: string | null): void;
  setLayerOverride(path: string, o: { opacity?: number; visible?: boolean }): void;
  reorderLayer(path: string, dir: -1 | 1): void;
  setTrials(next: GeoTrialRecord[]): void;
  setDisplay(next: GeoDisplayState): void;
  setSimFrames(next: Record<string, GeoSimFrame>): void;
  setSimSpeed(next: number): void;
  openScenario(path: string): Promise<void>;
  /** Runs a scenario (the declared Run scenario operation, on this project) and gives its `.simulation` path. */
  runScenario(path: string): Promise<string | null>;
  /**
   * One trial as a design in this project's folder (`../trialDesign`): its scene, its places, in code the workbench
   * reads. The studio is the trial's source, so saving again replaces the file with the trial as it is now.
   * → the design's path, or null when the folder cannot take it (said in the activity log).
   */
  saveTrialAsSimulation(input: GeoTrialSimulationInput, name: string, path: string): Promise<string | null>;
  /**
   * Save the trial as a design and record its simulated run beside it, in `runs/` under the design (`../trialRun`):
   * the trial's own horizon, stepped on the one engine, recorded with the principal this pane says is acting.
   * → the run's `run.json` path, or null when nothing could be written (said in the activity log).
   */
  recordTrialRun(input: GeoTrialSimulationInput, name: string, path: string, steps: number): Promise<string | null>;
  cancelRun(simPath: string): void;
  /** What a declared operation runs on in this studio: this project's files, and what the studio shows of its work. */
  operations(): GeoOperationContext;
  saveView(name: string): Promise<string>;
  /** The camera and date range on screen become the project's own: written into its `.geo.tsx` (docs/formats.md
   *  § the ontology's files). The manifest's two defaults are the only part of it the studio writes. */
  saveOpeningView(): Promise<void>;
  /** Name a dataset by its ref in the manifest's code (`<reference role="dataset" path={ref}>`); once each. */
  addDatasetRef(ref: string): Promise<void>;
  restoreView(view: ViewData): void;
  persistWorkspace(): Promise<void>;
  logActivity(e: Omit<ActivityEntry, "id" | "at">): void;
}

function nowIso(): string {
  return new Date().toISOString();
}

export type GeoStore = UseBoundStore<StoreApi<GeoState>>;

/**
 * One store per mounted studio. The web app mounted one studio per page, so a module-level store was one per
 * document; in the workbench two panes can show two `.geo.tsx` projects (or the same one) side by side, so each pane
 * makes its own ({@link GeoStoreProvider}) and components read the store of the pane they are in.
 */
export function createGeoStore(): GeoStore {
  /** In-flight run controllers, keyed by simulation path (kept out of reactive state). */
  const runControllers = new Map<string, AbortController>();
  return create<GeoState>((set, get) => {
    const projectPath = (rel: string) => projectPathIn(get().project, rel);
    const scenarioLabel = (path: string) => path.split("/").slice(-2)[0] ?? path;
    /** What happens on screen as an operation runs (`project-operations.ts` tells; nothing here writes a file). */
    const follow = (e: GeoOperationEvent) => {
      switch (e.kind) {
        case "scenario":
          void get().openScenario(e.path);
          get().logActivity({ kind: "info", message: `Authored scenario "${e.name}" (${e.events} event(s))`, path: e.path });
          return;
        case "run": {
          const first = !get().sims[e.simulation];
          set((s) => ({ sims: { ...s.sims, [e.simulation]: { progress: e.progress, status: e.status, ...(e.message ? { message: e.message } : {}) } } }));
          if (first) get().logActivity({ kind: "sim", message: `Running ${scenarioLabel(e.scenario)}`, path: e.simulation });
          if (e.status === "running") return;
          runControllers.delete(e.simulation);
          if (e.status === "complete") {
            // A finished run turns its impact layer on, exactly as loading a dataset turns its layer on — impact
            // is a LAYER now, not a second overlay mechanism sitting beside the layer list.
            set((s) => ({
              comparison: { enabled: true, scenarioPath: e.scenario },
              enabledLayers: s.enabledLayers.includes(IMPACT_LAYER) ? s.enabledLayers : [...s.enabledLayers, IMPACT_LAYER],
            }));
            get().logActivity({ kind: "sim", message: `Completed ${scenarioLabel(e.scenario)}`, path: e.simulation });
          } else get().logActivity({ kind: "warning", message: `${e.status === "cancelled" ? "Cancelled" : "Run failed:"} ${scenarioLabel(e.scenario)}` });
          return;
        }
        case "import":
          if (!get().enabledLayers.includes(e.layer)) get().toggleLayer(e.layer);
          get().logActivity({ kind: "info", message: `Imported ${e.name} (${e.countries} countries)`, path: e.dataset });
          return;
        case "calibrated":
          get().logActivity({
            kind: "info",
            message: `Calibrated ${e.runtime}: MAE ${e.mae.toFixed(3)} (was ${e.baselineMae.toFixed(3)}), direction ${(e.directionAccuracy * 100).toFixed(0)}%`,
            path: e.model,
          });
      }
    };
    let shockWrites: Promise<unknown> = Promise.resolve();
    const operations: GeoOperationContext = {
      io: {
        readFile: (path) => get().host.readFile(path),
        writeFile: (path, body) => get().host.writeFile(path, body),
        listDirectory: (path) => get().host.listDirectory(path),
        now: nowIso,
        id: localId,
      },
      get root() {
        return projectPath("").replace(/\/$/, "");
      },
      follow,
      cancel(simulation) {
        const controller = new AbortController();
        runControllers.set(simulation, controller);
        return controller.signal;
      },
    };
    return {
      host: new NoGeoHost(),
      project: null,
      ready: false,
      error: null,
      datasetRefs: [],
      cache: {},
      fsVersion: 0,
      lhsTab: "files",
      rhsTab: "inspect",
      camera: { centerLng: 40, centerLat: 25, scale: 320 },
      projection: "orthographic",
      timeline: { current: "2027-01", range: { start: "2015-01", end: "2030-01" }, playing: false },
      selection: null,
      shockEvent: null,
      enabledLayers: [],
      layerOverrides: {},
      activeScenario: null,
      comparison: { enabled: false, scenarioPath: null },
      trials: null,
      display: null,
      chartsOpen: false,
      openReport: null,
      openGraph: null,
      openFiles: [],
      hover: null,
      sims: {},
      simFrames: {},
      simSpeed: 0,
      activity: [],

      async init(project) {
        // ONE backend: the pane that opened the document hands its files (WorkbenchGeoHost over the project's
        // plain files). There is no shadow filesystem to fall back to — reaching for one would silently open a
        // different project than the one in the pane.
        const host = project.host;
        set({
          host,
          project,
          ready: false,
          error: null,
          datasetRefs: [],
          // A different document is a different world: never let the previous project's cache, layers,
          // selection or run state bleed into it.
          cache: {},
          fsVersion: 0,
          selection: null,
          shockEvent: null,
          enabledLayers: [],
          layerOverrides: {},
          activeScenario: null,
          comparison: { enabled: false, scenarioPath: null },
          trials: null,
          display: null,
          openReport: null,
          openGraph: null,
          openFiles: [],
          sims: {},
          // A different document is a different cohort: its frames and its transport start from nothing, and
          // it starts PAUSED, so merely opening a project never advances anything.
          simFrames: {},
          simSpeed: 0,
          activity: [],
        });
        await host.ready();

        const body = await host.readFile(project.path).catch(() => null);
        if (body === null) {
          set({ error: { code: "unreadable", name: project.name } });
          return;
        }
        const manifest = parseGeoProject(body);
        if (!manifest.ok) {
          set({ error: { code: "invalid", detail: manifest.error } });
          return;
        }
        set({ datasetRefs: datasetRefsOf(body) });

        // Watch the project folder; invalidate the touched path + bump the version.
        host.watchPath(project.root, (change) => {
          set((s) => {
            const cache = { ...s.cache };
            delete cache[change.path];
            return { cache, fsVersion: s.fsVersion + 1 };
          });
          if (change.kind !== "write")
            get().logActivity({
              kind: "file-change",
              message: `${change.kind}: ${short(change.path)}`,
              path: change.path,
            });
        });

        // Restore the saved workspace when this document has one; otherwise take the manifest's own
        // defaults. The manifest is the document — its camera and date range are what a fresh open shows.
        const ws = await get().loadFile(workspacePathFor(project));
        if ("ok" in ws && ws.ok) {
          const data = ws.file.data as WorkspaceData;
          // The studio's roster + grid display ride in the workspace file's `metadata`, the envelope's own
          // declared extension point (`baseFileSchema.metadata`), because `workspaceDataSchema` is shared with
          // the API and the agent runtime. A document written before trials were first-class carries neither,
          // and reads back as `null` — which is exactly what the projection migrates from its scenario files.
          const studio = (ws.file.metadata?.studio ?? {}) as {
            trials?: unknown;
            display?: unknown;
          };
          set({
            trials: parseTrialRoster(studio.trials),
            display: parseGeoDisplay(studio.display),
          });
          set({
            lhsTab: data.lhsTab,
            rhsTab: data.rhsTab,
            camera: data.view.camera,
            timeline: data.view.timeline,
            selection: data.view.selection,
            enabledLayers: data.view.enabledLayers,
            layerOverrides: data.view.layerOverrides,
            activeScenario: data.activeScenario,
            comparison: data.view.comparison,
            openFiles: data.openFiles,
          });
        } else {
          const range = manifest.data.defaultDateRange;
          set((s) => ({
            camera: manifest.data.defaultCamera,
            timeline: {
              ...s.timeline,
              range,
              // Keep the scrubber inside the project's own window rather than showing a date it has no data for.
              current:
                s.timeline.current >= range.start && s.timeline.current <= range.end
                  ? s.timeline.current
                  : range.end,
            },
          }));
        }
        set({ ready: true });
      },

      async seedDemo(translations) {
        const project = get().project;
        if (!project) throw new Error("geo: seedDemo needs an open project");
        get().logActivity({ kind: "info", message: "Writing the demo project…" });
        await seedDemoProject(get().host, project.root, nowIso(), translations);
        set((s) => ({
          fsVersion: s.fsVersion + 1,
          enabledLayers: [
            joinRoot(project.root, "layers/energy/oil-production.geolayer.tsx"),
            joinRoot(project.root, "layers/trade/semiconductor-exposure.geolayer.tsx"),
            // The bilateral crude flows are on by default because they are the only thing in the demo a trial
            // can SIMULATE over: a `route` dataset is a directed-edge table, and without one in the stack every
            // dynamic a trial engages is correctly — and unhelpfully — declared-not-executing on first open.
            joinRoot(project.root, "layers/trade/oil-flows.geolayer.tsx"),
          ],
        }));
        get().logActivity({ kind: "info", message: "Demo project written", path: project.root });
      },

      async loadFile(path) {
        const cached = get().cache[path];
        if (cached && !("loading" in cached)) return cached;
        set((s) => ({ cache: { ...s.cache, [path]: { loading: true } } }));
        // A document in code that does not run, or declares nothing yet, is read as its reason.
        const body = await get()
          .host.readFile(path)
          .catch((e: unknown) => new Error(e instanceof Error ? e.message : String(e)));
        let entry: CacheEntry;
        if (body instanceof Error) entry = { ok: false, error: body.message };
        else if (body === null) entry = { ok: false, error: "File not found" };
        else {
          const parsed = parseGeoFile(body);
          entry =
            parsed.ok && parsed.file
              ? { ok: true, file: parsed.file }
              : { ok: false, error: parsed.error ?? "Invalid file" };
        }
        set((s) => ({ cache: { ...s.cache, [path]: entry } }));
        return entry;
      },

      async writeFile(path, file) {
        const updated = { ...file, updatedAt: nowIso() };
        await get().host.writeFile(path, serializeGeoFile(updated));
        set((s) => ({ cache: { ...s.cache, [path]: { ok: true, file: updated } } }));
      },

      setLhsTab(id) {
        set({ lhsTab: id });
      },
      setRhsTab(id) {
        set({ rhsTab: id });
      },
      setCamera(camera) {
        set((s) => ({ camera: { ...s.camera, ...camera } }));
      },
      setProjection(p) {
        // The grid's view mode and this flag are the SAME choice under two names — the agent's `set_camera`
        // tool sets the projection, the studio's View control sets the mode — so setting either moves both.
        // Leaving them independent would give the agent a projection switch that changed nothing on screen.
        set((s) => ({
          projection: p,
          display: {
            ...(s.display ?? defaultGeoDisplay()),
            mode: p === "mercator" ? "map" : "globe",
          },
        }));
      },
      setTime(current) {
        set((s) => ({ timeline: { ...s.timeline, current } }));
      },
      setPlaying(playing) {
        set((s) => ({ timeline: { ...s.timeline, playing } }));
      },
      select(sel) {
        set({ selection: sel, rhsTab: sel ? "inspect" : get().rhsTab });
        const event = get().shockEvent;
        // A place of the built-in world (a country, a port, a chokepoint, a facility, a mine) becomes a target of the
        // armed shock, written into its file; anything else the globe selects is only selected.
        if (event && sel && entityLocation(sel.id)) {
          // One click after another is read-modify-write on one file: they queue, so none is lost.
          shockWrites = shockWrites.then(() => addShockTarget(operations, { event, place: sel.id })).then(
            (r) => {
              if (!r.already) get().logActivity({ kind: "info", message: `Added ${entityLocation(sel.id)!.name} to the shock's targets`, path: event });
            },
            (e: unknown) => get().logActivity({ kind: "warning", message: e instanceof Error ? e.message : String(e), path: event }),
          );
        }
      },
      armShockEvent(path) {
        set({ shockEvent: path });
      },
      setHover(sel) {
        set({ hover: sel });
      },
      toggleLayer(path) {
        set((s) =>
          s.enabledLayers.includes(path)
            ? { enabledLayers: s.enabledLayers.filter((p) => p !== path) }
            : { enabledLayers: [...s.enabledLayers, path] },
        );
      },
      toggleCharts() {
        set((s) => ({ chartsOpen: !s.chartsOpen }));
      },
      setOpenReport(path) {
        set({ openReport: path });
      },
      setOpenGraph(path) {
        set({ openGraph: path });
      },
      setLayerOverride(path, o) {
        set((s) => ({
          layerOverrides: { ...s.layerOverrides, [path]: { ...s.layerOverrides[path], ...o } },
        }));
      },
      reorderLayer(path, dir) {
        set((s) => {
          const arr = [...s.enabledLayers];
          const i = arr.indexOf(path);
          const j = i + dir;
          if (i < 0 || j < 0 || j >= arr.length) return {};
          [arr[i], arr[j]] = [arr[j]!, arr[i]!];
          return { enabledLayers: arr };
        });
      },

      setTrials(next) {
        set({ trials: next });
      },
      setDisplay(next) {
        set({ display: next });
      },
      setSimFrames(next) {
        set({ simFrames: next });
      },
      setSimSpeed(next) {
        set({ simSpeed: Math.max(0, next) });
      },

      async openScenario(path) {
        await get().loadFile(path);
        set({ activeScenario: path, rhsTab: "scenario" });
      },

      async runScenario(path) {
        try {
          return (await runScenario(get().operations(), { scenario: path })).simulation;
        } catch (e) {
          get().logActivity({ kind: "warning", message: `Run failed: ${(e as Error).message}` });
          return null;
        }
      },

      async saveTrialAsSimulation(input, name, path) {
        try {
          const design = trialDesign(input, { name });
          await get().host.writeFile(path, trialDesignText(design, path));
          // The map is partial, and the person who pressed save is the one who needs to know: a member the bundled
          // tables do not place is in the file and on no globe, never given an invented coordinate.
          const unplaced = trialDesignUnplaced(design).length;
          get().logActivity({
            kind: "info",
            message:
              `Saved "${name}" as a design` +
              (unplaced
                ? `. The bundled place tables do not know ${unplaced} of its members, so the map draws them nowhere`
                : ""),
            path,
          });
          return path;
        } catch (e) {
          get().logActivity({
            kind: "warning",
            message: `Save as a simulation failed: ${(e as Error).message}`,
          });
          return null;
        }
      },

      async recordTrialRun(input, name, path, steps) {
        const host = get().host;
        // A run records who started it and which replica wrote it. Neither is the applet's to make up: the pane says,
        // or there is no run (`docs/worlds-and-runs.md` § members).
        const principal = host.principal(), replica = host.replica();
        if (!principal || !replica) {
          get().logActivity({
            kind: "warning",
            message: "Record failed: this pane does not say who is acting here",
            path,
          });
          return null;
        }
        try {
          // The run is of the design, so the design is there first: the same press says what the trial computes and
          // what it did, and the run never points at a design that was never saved.
          const saved = await get().saveTrialAsSimulation(input, name, path);
          if (!saved) return null;
          const cut = path.lastIndexOf("/");
          const run = await writeTrialRun(input, {
            folder: cut < 0 ? "" : path.slice(0, cut),
            file: path.slice(cut + 1),
            name,
            principal,
            replica,
            steps,
            files: {
              write: (p, bytes) => host.writeBytes(p, bytes),
              read: (p) => host.readBytes(p),
            },
          });
          get().logActivity({
            kind: "info",
            message: `Recorded ${run.frames} frames of "${name}" in its design's run`,
            path: run.runFile,
          });
          return run.runFile;
        } catch (e) {
          get().logActivity({
            kind: "warning",
            message: `Record the run failed: ${(e as Error).message}`,
            path,
          });
          return null;
        }
      },

      cancelRun(simPath) {
        runControllers.get(simPath)?.abort();
      },

      operations() {
        return operations;
      },

      async saveView(name) {
        const s = get();
        const view: ViewData = {
          camera: s.camera,
          enabledLayers: s.enabledLayers,
          layerOverrides: s.layerOverrides,
          selection: s.selection,
          timeline: s.timeline,
          comparison: s.comparison,
        };
        const path = projectPath(`views/${name.replace(/\s+/g, "-").toLowerCase()}.geoview.tsx`);
        const file = makeGeoFile("view", name, localId("view"), view, nowIso());
        await get()
          .host.createFile(path, serializeGeoFile(file))
          .catch(() => get().host.writeFile(path, serializeGeoFile(file)));
        get().logActivity({ kind: "info", message: `Saved view "${name}"`, path });
        return path;
      },

      /**
       * The project's opening view: the camera and the date range the studio shows now, written into the
       * manifest's code through the pane's own writer (`WorkbenchGeoHost.writeFile` runs the code session, so
       * a value the code computes is refused with its line). A person's own view is the workspace's; this is
       * the one judgement that belongs to the project, so it is the one thing here that is a deliberate act.
       */
      async saveOpeningView() {
        const s = get(), project = s.project;
        if (!project || !s.ready || project.foreign) return;
        const body = await s.host.readFile(project.path);
        if (body === null) throw new Error(`${project.path} could not be read`);
        const manifest = JSON.parse(body) as { data?: { defaultCamera?: Camera; defaultDateRange?: { start: string; end: string }; [k: string]: unknown } };
        manifest.data = {
          ...(manifest.data ?? {}),
          defaultCamera: { ...s.camera },
          defaultDateRange: { start: s.timeline.range.start, end: s.timeline.range.end },
        };
        await s.host.writeFile(project.path, JSON.stringify(manifest));
        s.logActivity({ kind: "info", message: "Saved the opening view", path: project.path });
      },

      async addDatasetRef(ref) {
        const s = get(), project = s.project;
        if (!project || project.foreign) return;
        if (s.datasetRefs.includes(ref)) return;
        const body = await s.host.readFile(project.path);
        if (body === null) throw new Error(`${project.path} could not be read`);
        const manifest = JSON.parse(body) as { references?: { role: string; path: string }[] };
        manifest.references = [...(manifest.references ?? []), { role: "dataset", path: ref }];
        await s.host.writeFile(project.path, JSON.stringify(manifest));
        set({ datasetRefs: datasetRefsOf(JSON.stringify(manifest)) });
        s.logActivity({ kind: "info", message: `Added the dataset ${ref}`, path: project.path });
      },

      restoreView(view) {
        set({
          camera: view.camera,
          enabledLayers: view.enabledLayers,
          layerOverrides: view.layerOverrides,
          selection: view.selection,
          timeline: view.timeline,
          comparison: view.comparison,
        });
      },

      async persistWorkspace() {
        const s = get();
        // Nothing to persist before a document is open (the applet unmounting mid-load hits this), and
        // nothing to persist for somebody else's project: a viewer's camera is not theirs to save, and
        // the write would 403 on every close of a shared or public project.
        if (!s.project || !s.ready || s.project.foreign) return;
        const data: WorkspaceData = {
          lhsTab: s.lhsTab,
          rhsTab: s.rhsTab,
          view: {
            camera: s.camera,
            enabledLayers: s.enabledLayers,
            layerOverrides: s.layerOverrides,
            selection: s.selection,
            timeline: s.timeline,
            comparison: s.comparison,
          },
          openFiles: s.openFiles,
          activeScenario: s.activeScenario,
        };
        const path = workspacePathFor(s.project);
        const file = makeGeoFile(
          "workspace",
          path.split("/").pop()!,
          localId("ws"),
          data,
          nowIso(),
        );
        // The trial roster and the grid's display state travel in the envelope's metadata — see `init`. A
        // document that has neither writes neither, so opening and closing a project never invents a roster.
        if (s.trials || s.display)
          file.metadata = { studio: { trials: s.trials, display: s.display } };
        await s.host.writeFile(path, serializeGeoFile(file));
      },

      logActivity(e) {
        set((s) => ({
          activity: [{ id: localId("act"), at: nowIso(), ...e }, ...s.activity].slice(0, 100),
        }));
      },
    };
  });
}

const GeoStoreContext = createContext<GeoStore | null>(null);
/** A store for code outside any studio (tests, the agent tool adapter before a studio mounted). */
const standalone = createGeoStore();
/** The store of the studio most recently mounted or interacted with — what the agent tools act on. */
let active: GeoStore = standalone;
export const activeGeoStore = (): GeoStore => active;
/** Marks `store` as the one the agent tools act on (a pane's pointer-down or focus; its mount). */
export function activateGeoStore(store: GeoStore): void {
  active = store;
}

/** Gives the studio beneath it its own store; the most recent one to mount is the active one until another is used. */
export function GeoStoreProvider({ store, children }: { store: GeoStore; children?: ReactNode }) {
  useEffect(() => {
    activateGeoStore(store);
    return () => {
      if (active === store) active = standalone;
    };
  }, [store]);
  return createElement(GeoStoreContext.Provider, { value: store }, children);
}

/** The store of the studio this component is in. */
export function useGeoStore(): GeoStore {
  return useContext(GeoStoreContext) ?? active;
}

/**
 * The studio's state, by selector, from the store of the pane this component is in. The static `getState`,
 * `setState` and `subscribe` act on the active store (for code that is not a component: the agent tools).
 */
export const useGeo = Object.assign(
  function useGeo<T>(selector: (s: GeoState) => T): T {
    return useGeoStore()(selector);
  },
  {
    getState: (): GeoState => active.getState(),
    setState: ((...args: Parameters<GeoStore["setState"]>) =>
      active.setState(...args)) as GeoStore["setState"],
    subscribe: ((...args: Parameters<GeoStore["subscribe"]>) =>
      active.subscribe(...args)) as GeoStore["subscribe"],
  },
);

function short(path: string): string {
  return path.split("/").slice(-2).join("/");
}
