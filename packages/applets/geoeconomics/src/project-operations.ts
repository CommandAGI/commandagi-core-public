// A GEO PROJECT'S OPERATIONS, PERFORMED (docs/operations-and-tools.md § geoeconomics).
//
// Each operation's options are a TypeScript type here; `scripts/workbench/schemas.mjs` generates their JSON Schema
// (`project-operations.schemas.json`), and `operations.ts` declares the operations from it. The functions below do the
// work over a file IO: the editor gives the pane's files, the api Worker gives the Drive. Every path they write is
// under the project's folder (the folder of its `.geo.tsx`). No React, no store, no browser.

import { isDirectory, type NodeType } from "@commandagi/primitives";
import { keyRequirement } from "@commandagi/geo-core/availability";
import { calibrate } from "./calibration";
import {
  CENSUS_SERIES,
  COMTRADE_SERIES,
  EIA_SERIES,
  MINERAL_COMMODITIES,
  WB_INDICATORS,
  buildDataset,
  buildEIADataset,
  buildMineralDataset,
  buildTradeDataset,
  fetchCensus,
  fetchComtrade,
  fetchEIA,
  fetchUSGS,
  fetchWorldBank,
  type KeyedGet,
} from "./ingest";
import { InputReads, citationsOf, type RoleDataset } from "./inputs";
import { getModelRuntime, modelManifest, type SimulationOutput } from "./models";
import {
  makeGeoFile,
  parseGeoFile,
  serializeGeoFile,
  type DatasetData,
  type EventData,
  type EventType,
  type GeoFile,
  type LayerData,
  type ModelData,
  type ParamsData,
  type ScenarioData,
  type SimulationData,
} from "./schemas";
import { GEO_SOURCES, GEO_SOURCE_READINESS, type GeoSourceId } from "./sources";
import { entityLocation } from "./world";
import { comparisonOf, type Comparison } from "./planning/compare";
import { buildCenpopDataset, buildGppdDataset, buildPortwatchDatasets, fetchCenpop, fetchGppd, fetchPortwatch, type PlanningGet } from "./planning/ingest";
import { geoUri, joinGeoUris, parseGeoUri } from "./planning/places";
import { PLANNING_DATA_ROLES, planningTemplate } from "./planning/templates";

// ── what each operation takes ────────────────────────────────────────────────────────────────────────────────────

/** One shock of a scenario. */
export interface ScenarioEventOptions {
  /** What kind of shock it is. It decides the model the scenario binds. */
  eventType: EventType;
  /**
   * The places it acts on: country codes (ISO alpha-2, such as US) or point ids (such as cp-hormuz).
   * @minItems 1
   */
  targets: string[];
  /**
   * The month it starts, as YYYY-MM.
   * @pattern ^\d{4}-(0[1-9]|1[0-2])$
   */
  start: string;
  /**
   * How long it lasts, in whole months. 0: a permanent step.
   * @unit months
   * @integer
   * @minimum 0
   * @default 0
   */
  durationMonths?: number;
  /**
   * Its size as a signed fraction: -0.3 removes 30 % of the targeted supply, 0.25 is a 25 % tariff.
   * @step 0.01
   */
  magnitude: number;
}

export interface CreateScenarioOptions {
  /** The scenario's name. Its folder is this name in lower case with dashes. */
  name: string;
  /**
   * The month the scenario departs from the baseline, as YYYY-MM.
   * @pattern ^\d{4}-(0[1-9]|1[0-2])$
   */
  baselineDate: string;
  /**
   * The last month the scenario covers, as YYYY-MM. Absent: 24 months after the baseline.
   * @pattern ^\d{4}-(0[1-9]|1[0-2])$
   */
  horizonEnd?: string;
  /**
   * The shocks: one `.shock.tsx` file each.
   * @minItems 1
   */
  events: ScenarioEventOptions[];
}

export interface RunScenarioOptions {
  /**
   * The scenario to run: the path of its `.scenario.tsx` file.
   * @pick scenario
   */
  scenario: string;
}

export interface CalibrateModelOptions {
  /**
   * The model to fit: the path of its `.geomodel.tsx` file.
   * @pick model
   */
  model: string;
}


export interface ImportWorldBankOptions {
  /**
   * The World Bank indicator code: NY.GDP.MKTP.CD (GDP), NY.GDP.PCAP.CD (GDP per person), FP.CPI.TOTL.ZG (inflation),
   * SP.POP.TOTL (population), NV.IND.TOTL.CD (industry value added, the output the energy and input models read), or any other.
   * @pattern ^[A-Za-z0-9]+(\.[A-Za-z0-9]+)+$
   * @default "NY.GDP.MKTP.CD"
   */
  indicator: string;
}

export type EnergySeries =
  | "petroleum-production"
  | "petroleum-consumption"
  | "natural-gas-production"
  | "primary-energy-production"
  | "primary-energy-consumption";

export interface ImportEnergyOptions {
  /**
   * The series of the U.S. EIA International Energy Statistics.
   * @default "petroleum-production"
   */
  series: EnergySeries;
}

export type TradeSeriesId = "merchandise-exports" | "merchandise-imports";

export interface ImportTradeOptions {
  /**
   * Each country's total exports to, or imports from, the world (UN Comtrade).
   * @default "merchandise-exports"
   */
  series: TradeSeriesId;
}

export type UsTradeSeries = "us-exports-by-partner" | "us-imports-by-partner";

export interface ImportUsTradeOptions {
  /**
   * What the United States sells to, or buys from, each partner country (U.S. Census Bureau).
   * @default "us-exports-by-partner"
   */
  series: UsTradeSeries;
}

export type MineralCommodityId =
  | "rare-earths"
  | "lithium"
  | "cobalt"
  | "copper"
  | "nickel"
  | "graphite"
  | "manganese"
  | "platinum-group"
  | "bauxite"
  | "niobium"
  | "gallium"
  | "antimony";

export interface ImportMineralsOptions {
  /**
   * The mineral whose mine production per country is imported (USGS Mineral Commodity Summaries).
   * @default "rare-earths"
   */
  commodity: MineralCommodityId;
}

// ── where an operation runs ──────────────────────────────────────────────────────────────────────────────────────

/** The files an operation reads and writes: the pane's files in the editor, the Drive in the api Worker. */
export interface GeoFileIO {
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, body: string): Promise<void>;
  listDirectory(path: string): Promise<{ path: string; name: string; type: NodeType }[]>;
  now(): string;
  id(prefix: string): string;
}

/** The services whose accounts hold the keyed sources' keys (docs/services.md): EIA's key is an account of `data-gov`. */
export type GeoKeyedService = "data-gov" | "comtrade" | "census";

/**
 * The keyed sources, where the operation itself calls them (the api Worker): whether an account of a service holds a
 * key, and one GET with an account's key. The keys stay with the place that holds them.
 */
export interface GeoKeyed {
  has(service: GeoKeyedService): boolean;
  get(service: GeoKeyedService, url: (key: string) => string): Promise<Response>;
}

/** What an operation tells the place it runs in, so an editor can follow it on screen. */
export type GeoOperationEvent =
  | { kind: "scenario"; path: string; name: string; events: number }
  | { kind: "run"; simulation: string; scenario: string; status: SimulationData["status"]; progress: number; message?: string }
  | { kind: "import"; dataset: string; layer: string; name: string; countries: number }
  | { kind: "calibrated"; model: string; runtime: string; mae: number; baselineMae: number; directionAccuracy: number };

export interface GeoOperationContext {
  io: GeoFileIO;
  /** The project's folder (`""` at a drive's root): the folder of its `.geo.tsx`. */
  root: string;
  /**
   * The keyed sources. Given (the api Worker): a service with no key refuses the import by name. Absent (the editor):
   * the import goes through the platform's ingest route, which holds the keys.
   */
  keyed?: GeoKeyed;
  follow?(event: GeoOperationEvent): void;
  /** A signal that stops the run of `simulation` (the editor's cancel). */
  cancel?(simulation: string): AbortSignal;
  /** Where the planning models' sources are read, for a host with a door of its own (the Matrix app's site). */
  planningGet?: PlanningGet;
  /** What the editor lists for a picked field, by `@pick` kind: the project's scenario and model files. */
  files?(kind: "scenario" | "model"): readonly { path: string; label: string }[];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
const under = (root: string, rel: string) => (root ? `${root}/${rel}` : rel);
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A reference of a geo file: relative to the file's folder when it starts with a dot, else a path as written. */
export function resolveRel(baseDir: string, rel: string): string {
  if (!rel.startsWith(".")) return rel.replace(/^\/+/, "");
  const parts = baseDir ? baseDir.split("/") : [];
  for (const seg of rel.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

export function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

async function readGeo(io: GeoFileIO, path: string): Promise<GeoFile | null> {
  return (await readGeoAsWritten(io, path))?.file ?? null;
}

/**
 * A geo file checked (`file`, its schema's defaults filled in) and as its file says it (`written`). An edit is made
 * on `written`, so it writes back only what it changes: a document in code gains no attribute it did not have.
 */
async function readGeoAsWritten(io: GeoFileIO, path: string): Promise<{ file: GeoFile; written: GeoFile } | null> {
  const body = await io.readFile(path);
  if (body === null) return null;
  const r = parseGeoFile(body);
  return r.ok && r.file ? { file: r.file, written: JSON.parse(body) as GeoFile } : null;
}

function addMonths(ym: string, months: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const at = y * 12 + (m - 1) + months;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
}

// ── create a scenario ────────────────────────────────────────────────────────────────────────────────────────────

/** The model runtime whose transmission chain fits a scenario's shocks. */
export function runtimeForEvents(types: readonly string[]): string {
  if (types.some((t) => t === "tariff" || t === "trade-agreement")) return "trade-gravity";
  if (types.some((t) => t === "export-control" || t === "supply-chain-relocation")) return "input-output-propagation";
  return "commodity-shock";
}

export interface CreateScenarioResult {
  path: string;
  model: string;
  events: number;
}

/**
 * Writes a scenario as code under `scenarios/<slug>/`: one `shocks/shock-<n>.shock.tsx` per shock and the
 * `<slug>.scenario.tsx` that names them and the model. The model's manifest is written when the project does not have it yet, so a scenario of an empty
 * project can run. A scenario of that name is refused: its events are files a person may have edited.
 */
export async function createScenario(ctx: GeoOperationContext, o: CreateScenarioOptions): Promise<CreateScenarioResult> {
  return writeScenario(ctx, o, runtimeForEvents(o.events.map((e) => e.eventType)));
}

/** A scenario's files, bound to `runtime`: what `createScenario` writes, and what a planning template writes. */
async function writeScenario(
  ctx: GeoOperationContext,
  o: CreateScenarioOptions,
  runtime: string,
  extra: { tags?: string[]; notes?: string } = {},
): Promise<CreateScenarioResult> {
  const { io, root } = ctx;
  const folder = slug(o.name);
  if (!folder) throw new Error("the name needs a letter or a digit");
  const horizonEnd = o.horizonEnd ?? addMonths(o.baselineDate, 24);
  if (horizonEnd < o.baselineDate) throw new Error(`the horizon (${horizonEnd}) ends before the baseline (${o.baselineDate})`);
  const dir = under(root, `scenarios/${folder}`);
  const path = `${dir}/${folder}.scenario.tsx`;
  if ((await io.readFile(path)) !== null) throw new Error(`${path} exists: choose another name, or edit that scenario's files`);
  const now = io.now();

  const model = under(root, `models/${runtime}.geomodel.tsx`);
  if ((await io.readFile(model)) === null)
    await io.writeFile(model, serializeGeoFile(makeGeoFile("model", runtime, io.id("model"), modelManifest(runtime), now)));

  const eventPaths: string[] = [];
  for (const [i, e] of o.events.entries()) {
    // What the shock says, and nothing the schema's defaults would add: its code is what a person reads.
    const data = {
      eventType: e.eventType,
      targets: e.targets,
      start: e.start,
      durationMonths: e.durationMonths ?? 0,
      magnitude: e.magnitude,
      ...(extra.notes ? { notes: extra.notes } : {}),
    } as EventData;
    const rel = `shocks/shock-${i + 1}.shock.tsx`;
    await io.writeFile(`${dir}/${rel}`, serializeGeoFile(makeGeoFile("event", `${o.name}: shock ${i + 1}`, io.id("shock"), data, now)));
    eventPaths.push(`./${rel}`);
  }
  const scenario = {
    baselineDate: o.baselineDate,
    timeHorizon: { start: o.baselineDate, end: horizonEnd },
    events: eventPaths,
    models: [model],
    ...(extra.tags?.length ? { tags: extra.tags } : {}),
  } as ScenarioData;
  await io.writeFile(path, serializeGeoFile(makeGeoFile("scenario", o.name, io.id("scen"), scenario, now)));
  ctx.follow?.({ kind: "scenario", path, name: o.name, events: eventPaths.length });
  return { path, model, events: eventPaths.length };
}

// ── a shock's target ────────────────────────────────────────────────────────────────────────────────────────────

export interface AddShockTargetResult {
  /** The `.shock.tsx` file written. */
  event: string;
  /** Its targets after the add. */
  targets: string[];
  /** The id was already a target: nothing was written. */
  already: boolean;
}

/**
 * Adds a place to a shock's `targets`, in the shock's own file (the studio calls it for a click on the globe). `place`
 * is an id of the built-in world (a country's alpha-2 code, `cp-hormuz`, a port, a mine); a place the world does not
 * know is refused, so a typo is not a target that quietly matches nothing.
 */
export async function addShockTarget(ctx: GeoOperationContext, o: { event: string; place: string }): Promise<AddShockTargetResult> {
  const { io } = ctx;
  const read = await readGeoAsWritten(io, o.event);
  if (!read || read.file.type !== "geoeconomics/event") throw new Error(`${o.event} is not a shock of this project`);
  if (!entityLocation(o.place)) throw new Error(`${o.place} is not a place this studio knows`);
  const data = read.file.data as EventData;
  if (data.targets.includes(o.place)) return { event: o.event, targets: data.targets, already: true };
  const targets = [...data.targets, o.place];
  // The one field the click changes: in a shock's code, its `targets` attribute is the whole edit.
  await io.writeFile(o.event, serializeGeoFile({ ...read.written, data: { ...read.written.data, targets } }));
  return { event: o.event, targets, already: false };
}

// ── run a scenario ───────────────────────────────────────────────────────────────────────────────────────────────

/** The project's datasets that declare a role (`metadata.role`), each with its path. */
async function datasetsByRole(io: GeoFileIO, root: string): Promise<RoleDataset[]> {
  const out: RoleDataset[] = [];
  const walk = async (dir: string) => {
    for (const e of await io.listDirectory(dir)) {
      if (isDirectory(e.type)) await walk(e.path);
      else if (e.name.endsWith(".dataset")) {
        const f = await readGeo(io, e.path);
        const role = f?.metadata?.role as string | undefined;
        if (f && role) out.push({ path: e.path, role, data: f.data as DatasetData });
      }
    }
  };
  await walk(under(root, "datasets"));
  return out;
}

export interface RunScenarioResult {
  simulation: string;
  status: SimulationData["status"];
  deltas: number;
  warnings: string[];
}

/**
 * Runs a scenario's first runnable model over its events, its parameter sets and the project's datasets (by the role
 * each declares), and writes the run as a `.simulation` under `simulations/<the scenario's folder>/`: once when it
 * starts, so the run is listed while it works, and once with its result (complete, cancelled or failed).
 */
export async function runScenario(ctx: GeoOperationContext, o: RunScenarioOptions): Promise<RunScenarioResult> {
  const { io, root } = ctx;
  const path = o.scenario;
  const scen = await readGeo(io, path);
  if (!scen || scen.type !== "geoeconomics/scenario") throw new Error(`${path} is not a scenario of this project`);
  const scenario = scen.data as ScenarioData;
  const dir = folderOf(path);

  const events: EventData[] = [];
  for (const rel of scenario.events) {
    const f = await readGeo(io, resolveRel(dir, rel));
    if (f) events.push(f.data as EventData);
  }
  let model: ModelData | undefined;
  let runtime: ReturnType<typeof getModelRuntime>;
  for (const rel of scenario.models) {
    const f = await readGeo(io, resolveRel(dir, rel));
    const rt = f ? getModelRuntime((f.data as ModelData).runtime) : undefined;
    if (f && rt) {
      model = f.data as ModelData;
      runtime = rt;
      break;
    }
  }
  if (!runtime || !model) throw new Error(`${path} names no model that can run (${scenario.models.join(", ") || "none"})`);
  const params: Record<string, number> = Object.fromEntries(Object.entries(model.parameterSchema).map(([k, v]) => [k, v.default]));
  for (const rel of scenario.parameterSets) {
    const f = await readGeo(io, resolveRel(dir, rel));
    if (f) Object.assign(params, (f.data as ParamsData).values);
  }
  const reads = new InputReads(runtime.inputs, await datasetsByRole(io, root));

  const started = io.now();
  const name = `run-${started.replace(/[:.]/g, "").slice(0, 15)}Z.simulation`;
  const simulation = under(root, `simulations/${dir.split("/").pop() || "run"}/${name}`);
  const seed = Math.floor(Math.abs(hashString(path + started)) % 1e6);
  const sim: SimulationData = {
    scenarioPath: path,
    scenarioHash: String(hashString(JSON.stringify(scenario))),
    inputs: [...scenario.events.map((e) => ({ role: "event", path: resolveRel(dir, e) })), { role: "model", path: model.runtime }],
    seed,
    status: "running",
    progress: 0,
    startedAt: started,
    warnings: [],
    output: { deltas: [], causal: [], series: [] },
    reads: [],
    citations: [],
    ...(model.assumptions.length ? { assumptions: model.assumptions } : {}),
    ...(model.limitations.length ? { limitations: model.limitations } : {}),
    ...(params.draws !== undefined ? { draws: Math.max(1, Math.min(5000, Math.round(params.draws))) } : {}),
  };
  const file = makeGeoFile("simulation", name, io.id("sim"), sim, started);
  const write = () => io.writeFile(simulation, serializeGeoFile({ ...file, data: sim, updatedAt: io.now() }));
  const tell = (message?: string) =>
    ctx.follow?.({ kind: "run", simulation, scenario: path, status: sim.status, progress: sim.progress, ...(message ? { message } : {}) });
  await write();
  tell();

  const signal = ctx.cancel?.(simulation);
  const output: SimulationOutput = sim.output!;
  try {
    for await (const u of runtime.execute({
      events,
      params,
      baselineDate: scenario.baselineDate,
      horizon: scenario.timeHorizon,
      getDataset: (role) => reads.get(role),
      cite: (role, entities) => reads.cite(role, entities),
      seed,
      bounds: model.parameterSchema,
      ...(signal ? { signal } : {}),
    })) {
      if (signal?.aborted) break;
      sim.progress = u.progress;
      if (u.partial) {
        output.deltas = u.partial.deltas ?? output.deltas;
        output.causal = u.partial.causal ?? output.causal;
        output.series = u.partial.series ?? output.series;
      }
      if (u.warnings) sim.warnings = [...sim.warnings, ...u.warnings];
      tell(u.message);
    }
    sim.status = signal?.aborted ? "cancelled" : "complete";
    if (sim.status === "complete") {
      sim.progress = 1;
      sim.finishedAt = io.now();
    }
  } catch (e) {
    sim.status = "failed";
    sim.warnings = [...sim.warnings, e instanceof Error ? e.message : String(e)];
  }
  // What the model read, whether it finished or not: the rows and where they came from.
  sim.reads = reads.reads();
  sim.citations = citationsOf(sim.reads);
  sim.inputs = [...sim.inputs, ...sim.reads.map((r) => ({ role: `dataset:${r.role}`, path: r.path }))];
  await write();
  tell();
  return { simulation, status: sim.status, deltas: output.deltas.length, warnings: sim.warnings };
}

// ── imports ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ImportResult {
  dataset: string;
  layer: string;
  countries: number;
  /** Upstream codes our crosswalk has no row for: the countries whose numbers a scenario would compute without. */
  unmapped?: readonly string[];
}

/**
 * Writes one imported series as two files: the `.dataset` (with the role a model or a layer binds it by) and a
 * choropleth `.geolayer.tsx` over it, so the import is on the map of whoever opens the project.
 */
async function writeImport(ctx: GeoOperationContext, o: { file: string; role: string; name: string; data: DatasetData; countries: number; unmapped?: readonly string[] }): Promise<ImportResult> {
  const { io, root } = ctx;
  const now = io.now();
  const dataset = under(root, `datasets/imported/${o.file}.dataset`);
  await io.writeFile(dataset, serializeGeoFile({ ...makeGeoFile("dataset", `${o.file}.dataset`, io.id("ds"), o.data, now), metadata: { role: o.role } }));
  const layer = under(root, `layers/imported/${o.file}.geolayer.tsx`);
  const data: LayerData = {
    renderer: "choropleth",
    category: "Imported",
    sourceDataset: dataset,
    // A share reads on a linear ramp; a magnitude that spans orders (GDP, tonnes) reads on a logarithmic one.
    scale: { kind: o.data.units.includes("%") ? "linear" : "log", ramp: [] },
    opacity: 0.82,
    visible: true,
    units: o.data.units,
  };
  await io.writeFile(layer, serializeGeoFile(makeGeoFile("layer", o.file, io.id("layer"), data, now)));
  ctx.follow?.({ kind: "import", dataset, layer, name: o.name, countries: o.countries });
  return { dataset, layer, countries: o.countries, ...(o.unmapped?.length ? { unmapped: o.unmapped } : {}) };
}

/**
 * The GET of a keyed source where this code calls the source itself, or the refusal: the source's own KEY REQUIRED
 * sentence, which names the source and the variable (`geo-core`'s `mustDisplay`). With no `keyed` the call goes
 * through the platform's ingest route, which holds the key.
 */
function keyedGet(ctx: GeoOperationContext, id: GeoSourceId, service: GeoKeyedService): KeyedGet | undefined {
  const keyed = ctx.keyed;
  if (!keyed) return undefined;
  const missing = keyRequirement(GEO_SOURCES[id], GEO_SOURCE_READINESS[id], { credentialPresent: keyed.has(service) });
  if (missing) throw new Error(missing.mustDisplay);
  return (url) => keyed.get(service, url);
}

const noRows = (what: string) => new Error(`${what}: the source returned no value for a country this studio places`);

export async function importWorldBank(ctx: GeoOperationContext, o: ImportWorldBankOptions): Promise<ImportResult> {
  const ind = WB_INDICATORS.find((i) => i.id === o.indicator) ?? { id: o.indicator, name: o.indicator, units: "" };
  const rows = await fetchWorldBank(ind.id);
  if (!rows.length) throw noRows(ind.name);
  return writeImport(ctx, {
    file: slug(ind.id),
    role: ind.role ?? `wb-${ind.id}`,
    name: ind.name,
    data: buildDataset(ind, rows, { retrievedAt: ctx.io.now() }),
    countries: rows.length,
  });
}

export async function importEnergy(ctx: GeoOperationContext, o: ImportEnergyOptions): Promise<ImportResult> {
  const series = EIA_SERIES.find((s) => s.id === o.series);
  if (!series) throw new Error(`no EIA series ${o.series}`);
  const { rows, unmapped } = await fetchEIA(series.id, { get: keyedGet(ctx, "eia", "data-gov") });
  if (!rows.length) throw noRows(series.name);
  return writeImport(ctx, {
    file: `eia-${series.id}`,
    role: `eia-${series.id}`,
    name: series.name,
    data: buildEIADataset(series, rows, { retrievedAt: ctx.io.now(), unmapped }),
    countries: rows.length,
    unmapped,
  });
}

export async function importTrade(ctx: GeoOperationContext, o: ImportTradeOptions): Promise<ImportResult> {
  const series = COMTRADE_SERIES.find((s) => s.id === o.series);
  if (!series) throw new Error(`no Comtrade series ${o.series}`);
  const { rows, unmapped } = await fetchComtrade(series.id, { get: keyedGet(ctx, "un-comtrade", "comtrade") });
  if (!rows.length) throw noRows(series.name);
  return writeImport(ctx, {
    file: `comtrade-${series.id}`,
    role: `comtrade-${series.id}`,
    name: series.name,
    data: buildTradeDataset("comtrade", series.name, "https://comtradeplus.un.org/", rows, { retrievedAt: ctx.io.now(), unmapped }),
    countries: rows.length,
    unmapped,
  });
}

export async function importUsTrade(ctx: GeoOperationContext, o: ImportUsTradeOptions): Promise<ImportResult> {
  const series = CENSUS_SERIES.find((s) => s.id === o.series);
  if (!series) throw new Error(`no Census series ${o.series}`);
  const { rows, unmapped } = await fetchCensus(series.id, { get: keyedGet(ctx, "us-census", "census") });
  if (!rows.length) throw noRows(series.name);
  return writeImport(ctx, {
    file: `census-${series.id}`,
    role: `census-${series.id}`,
    name: series.name,
    data: buildTradeDataset("census", series.name, "https://www.census.gov/foreign-trade/data/", rows, { retrievedAt: ctx.io.now(), unmapped }),
    countries: rows.length,
    unmapped,
  });
}

export async function importMinerals(ctx: GeoOperationContext, o: ImportMineralsOptions): Promise<ImportResult> {
  const commodity = MINERAL_COMMODITIES.find((m) => m.id === o.commodity);
  if (!commodity) throw new Error(`no mineral commodity ${o.commodity}`);
  const { rows, unmapped } = await fetchUSGS(commodity.id);
  if (!rows.length) throw noRows(commodity.name);
  return writeImport(ctx, {
    file: `usgs-${commodity.id}`,
    role: `usgs-${commodity.id}`,
    name: commodity.name,
    data: buildMineralDataset(commodity, rows, { retrievedAt: ctx.io.now(), unmapped }),
    countries: rows.length,
    unmapped,
  });
}

// ── calibrate a model ────────────────────────────────────────────────────────────────────────────────────────────

export interface CalibrateModelResult {
  mae: number;
  directionAccuracy: number;
  baselineMae: number;
  /** The `.geoparams.tsx` file that holds the fitted values. */
  preset: string;
}

/**
 * Fits a model's parameters to its documented historical episodes (a grid search: the direction of the shock first,
 * then the size of the error), writes the fit onto the model's `validation` (its `.geomodel.tsx`) and the fitted
 * values as `model-presets/<runtime>-calibrated.geoparams.tsx`.
 */
export async function calibrateModel(ctx: GeoOperationContext, o: CalibrateModelOptions): Promise<CalibrateModelResult> {
  const { io, root } = ctx;
  const read = await readGeoAsWritten(io, o.model);
  if (!read || read.file.type !== "geoeconomics/model") throw new Error(`${o.model} is not a model of this project`);
  const model = read.file.data as ModelData;
  const result = await calibrate(model.runtime, model.parameterSchema);
  if (!result) throw new Error(`${model.runtime} has no historical episode to fit`);
  const now = io.now();
  const validation: ModelData["validation"] = { calibratedAt: now, params: result.params, mae: result.mae, directionAccuracy: result.directionAccuracy, episodes: result.episodes };
  await io.writeFile(o.model, serializeGeoFile({ ...read.written, data: { ...read.written.data, validation } }));
  const preset = under(root, `model-presets/${model.runtime}-calibrated.geoparams.tsx`);
  await io.writeFile(preset, serializeGeoFile(makeGeoFile("params", `${model.runtime} calibrated`, io.id("params"), { forModel: model.runtime, values: result.params }, now)));
  ctx.follow?.({ kind: "calibrated", model: o.model, runtime: model.runtime, mae: result.mae, baselineMae: result.baselineMae, directionAccuracy: result.directionAccuracy });
  return { mae: result.mae, directionAccuracy: result.directionAccuracy, baselineMae: result.baselineMae, preset };
}

// ── planning: a what-if at a place, against its baseline ───────────────────────────────────────────────────────────

/** The planning questions (planning/templates.ts): one a segment. */
export type PlanningQuestion = "chokepoint-closure" | "site-catchment" | "plant-outage" | "hazard-exposure" | "infrastructure-link";

/** The data a planning model reads, each one import. */
export type PlanningDataKind = "chokepoint-transits" | "population-centers" | "power-plants";

export interface PlanWhatIfOptions {
  /**
   * The question: a chokepoint closed (logistics), a site's catchment (retail and real estate), a plant lost (energy),
   * a hazard's exposure (insurance), a road or rail line added (government).
   * @default "chokepoint-closure"
   */
  template: PlanningQuestion;
  /** The scenario's name. Its folder is this name in lower case with dashes. */
  name: string;
  /**
   * Where it happens: a chokepoint's id (cp-suez) for a closure, else places as RFC 5870 geo: URIs (geo:30.2672,-97.7431;u=8000,
   * where u= is the radius in metres); a link takes its two ends.
   * @minItems 1
   */
  targets: string[];
  /**
   * How big: what it means depends on the question (a closure's share of transits, a hazard's severity 0 to 1, a link's
   * speed in km/h). Absent: the question's usual value.
   * @step 0.01
   */
  magnitude?: number;
  /**
   * How long it lasts, in whole months. 0: permanent (reported for a year). Absent: the question's usual length.
   * @unit months
   * @integer
   * @minimum 0
   */
  durationMonths?: number;
  /**
   * The month it starts, as YYYY-MM. Absent: this month.
   * @pattern ^\d{4}-(0[1-9]|1[0-2])$
   */
  start?: string;
}

export interface ImportPlanningDataOptions {
  /**
   * The data: IMF PortWatch's chokepoint transits, the U.S. Census Bureau's tract centres of population, or WRI's Global
   * Power Plant Database.
   * @default "chokepoint-transits"
   */
  data: PlanningDataKind;
}

export interface PlanningImportResult {
  datasets: string[];
  rows: number;
}

/** The project's datasets that play one of these roles. */
async function datasetsPlaying(ctx: GeoOperationContext, roles: readonly string[]): Promise<RoleDataset[]> {
  return (await datasetsByRole(ctx.io, ctx.root)).filter((d) => roles.includes(d.role));
}

async function writePlanningDataset(ctx: GeoOperationContext, file: string, role: string, data: DatasetData): Promise<string> {
  const path = under(ctx.root, `datasets/imported/${file}.dataset`);
  await ctx.io.writeFile(path, serializeGeoFile({ ...makeGeoFile("dataset", `${file}.dataset`, ctx.io.id("ds"), data, ctx.io.now()), metadata: { role } }));
  return path;
}

/** Imports one kind of planning data into `datasets/imported/` (with the role its model reads it by). */
export async function importPlanningData(ctx: GeoOperationContext, o: ImportPlanningDataOptions): Promise<PlanningImportResult> {
  const now = ctx.io.now();
  if (o.data === "chokepoint-transits") {
    const rows = await fetchPortwatch(now.slice(0, 10), ctx.planningGet);
    const built = buildPortwatchDatasets(rows, now);
    if (!built.transits.observations.length) throw new Error("IMF PortWatch returned no row for a chokepoint this studio places");
    const datasets = [
      await writePlanningDataset(ctx, "portwatch-transits", "portwatch-transits", built.transits),
      await writePlanningDataset(ctx, "portwatch-capacity", "portwatch-capacity", built.capacity),
    ];
    return { datasets, rows: built.transits.observations.length };
  }
  if (o.data === "population-centers") {
    const data = buildCenpopDataset(await fetchCenpop(ctx.planningGet), now);
    if (!data.observations.length) throw new Error("the Census file had no tract");
    return { datasets: [await writePlanningDataset(ctx, "census-population-centers", "census-population-centers", data)], rows: data.observations.length };
  }
  if (o.data === "power-plants") {
    const data = buildGppdDataset(await fetchGppd(ctx.planningGet), now);
    if (!data.observations.length) throw new Error("the Global Power Plant Database file had no plant");
    return { datasets: [await writePlanningDataset(ctx, "gppd-power-plants", "gppd-power-plants", data)], rows: data.observations.length };
  }
  throw new Error(`no planning data ${String((o as { data: unknown }).data)}`);
}

export interface PlanWhatIfResult {
  scenario: string;
  simulation: string;
  status: SimulationData["status"];
  /** The datasets imported for it (none when the project had them). */
  imported: string[];
  comparison: Comparison;
}

/**
 * Asks a what-if: writes the question's scenario (its shock at the places named, bound to the question's model),
 * imports the data the model needs when the project lacks it, runs it, and answers the run as a comparison of the
 * baseline and the scenario with each number's spread, its sources, the assumptions and what the model does not know.
 */
export async function planWhatIf(ctx: GeoOperationContext, o: PlanWhatIfOptions): Promise<PlanWhatIfResult> {
  const t = planningTemplate(o.template);
  if (!t) throw new Error(`no planning question ${o.template}`);
  if (!o.targets.length) throw new Error(`name where it happens: ${t.targets}`);
  const targets = joinGeoUris(o.targets).map((x) => {
    const g = parseGeoUri(x);
    if (g) return g.radiusM === undefined && t.radiusM !== undefined ? geoUri({ ...g, radiusM: t.radiusM }) : x;
    if (!entityLocation(x)) throw new Error(`${x} is not a place: give a geo: URI (geo:<lat>,<lon>;u=<metres>) or an id of the studio's world`);
    return x;
  });
  const imported: string[] = [];
  for (const need of t.needs) {
    if ((await datasetsPlaying(ctx, PLANNING_DATA_ROLES[need])).length) continue;
    imported.push(...(await importPlanningData(ctx, { data: need })).datasets);
  }
  const start = o.start ?? ctx.io.now().slice(0, 7);
  const created = await writeScenario(
    ctx,
    { name: o.name, baselineDate: start, events: [{ eventType: t.eventType, targets, start, durationMonths: o.durationMonths ?? t.durationMonths, magnitude: o.magnitude ?? t.magnitude.usual }] },
    t.runtime,
    { tags: ["planning", t.id, t.segment], notes: t.question },
  );
  const run = await runScenario(ctx, { scenario: created.path });
  const sim = await readGeo(ctx.io, run.simulation);
  if (!sim) throw new Error(`${run.simulation} was not written`);
  return { scenario: created.path, simulation: run.simulation, status: run.status, imported, comparison: comparisonOf(sim.data as SimulationData, run.simulation) };
}

export interface CompareRunOptions {
  /**
   * The run to read: the path of its `.simulation` file (under the project's simulations/).
   * @minLength 1
   */
  simulation: string;
}

/** A run read as a comparison: the baseline beside the scenario, with spreads, sources, assumptions and unknowns. */
export async function compareRun(ctx: GeoOperationContext, o: CompareRunOptions): Promise<Comparison> {
  const f = await readGeo(ctx.io, o.simulation);
  if (!f || f.type !== "geoeconomics/simulation") throw new Error(`${o.simulation} is not a run of this project`);
  return comparisonOf(f.data as SimulationData, o.simulation);
}
