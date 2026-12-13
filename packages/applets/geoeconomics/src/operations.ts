/**
 * THE GEOECONOMICS STUDIO'S OPERATIONS, declared once (docs/operations-and-tools.md § geoeconomics).
 *
 * What each operation takes is its options type in `project-operations.ts`, the module that performs it; its JSON
 * Schema is generated from that type (`project-operations.schemas.json`, scripts/workbench/schemas.mjs). The op
 * panels, the palette, the agent's `geo_<operation>` tools (tools.ts) and the api Worker's handler all read it.
 *
 * The studio has no modal tools: the globe is navigated, and a trial's parameters are an inspector. So `GEO_TOOLS`
 * is empty.
 *
 * Pure: no React. The editor runs an operation over the pane's files and follows it on screen (`ctx.follow`); the api
 * Worker runs it over the Drive.
 */
import { defineOperation, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type Params, type SchemaDocument, type Tool } from "@commandagi/appkit-ui/operations/define";
import schemas from "./project-operations.schemas.json";
import {
  calibrateModel,
  compareRun,
  createScenario,
  importPlanningData,
  planWhatIf,
  importEnergy,
  importMinerals,
  importTrade,
  importUsTrade,
  importWorldBank,
  runScenario,
  type CalibrateModelOptions,
  type CompareRunOptions,
  type CreateScenarioOptions,
  type ImportPlanningDataOptions,
  type PlanWhatIfOptions,
  type GeoOperationContext,
  type ImportEnergyOptions,
  type ImportMineralsOptions,
  type ImportTradeOptions,
  type ImportUsTradeOptions,
  type ImportWorldBankOptions,
  type RunScenarioOptions,
} from "./project-operations";
import en from "../messages/en/editors.geoeconomics.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.geoeconomics";

/** What the editor adds to an operation's context: the month its timeline shows, for a new scenario's dates. */
export interface GeoEditorContext extends GeoOperationContext {
  month?(): string;
}

export type GeoOperation = Operation<Params, GeoEditorContext, Promise<unknown>>;

const options = (name: string) => rootSchema(OPTIONS, name);
const group = (name: "scenarios" | "data" | "models") => `${ROOT}.groups.${name}`;
const has = (kind: "scenario" | "model") => (ctx: GeoEditorContext) => !ctx.files || ctx.files(kind).length > 0;

function op<P extends object>(o: Omit<Operation<P, GeoEditorContext, Promise<unknown>>, "label">): GeoOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as GeoOperation;
}

export const GEO_OPERATIONS: readonly GeoOperation[] = [
  op<CreateScenarioOptions>({
    id: "createScenario",
    icon: "Fork",
    group: group("scenarios"),
    params: options("CreateScenarioOptions"),
    // The panel opens on the month the timeline shows, with one tariff to fill in. An agent names its own.
    defaults: (ctx) => {
      const month = ctx.month?.();
      return month ? { baselineDate: month, events: [{ eventType: "tariff", targets: [], start: month, durationMonths: 0, magnitude: 0.25 }] } : {};
    },
    run: (p, ctx) => createScenario(ctx, p),
  }),
  op<RunScenarioOptions>({
    id: "runScenario",
    icon: "Play",
    group: group("scenarios"),
    params: options("RunScenarioOptions"),
    when: has("scenario"),
    run: (p, ctx) => runScenario(ctx, p),
  }),
  // Planning (docs/matrix/planning.md): a what-if at a place against its baseline, and a run read as a comparison.
  op<PlanWhatIfOptions>({ id: "planWhatIf", icon: "Compass", group: group("scenarios"), params: options("PlanWhatIfOptions"), run: (p, ctx) => planWhatIf(ctx, p) }),
  op<CompareRunOptions>({ id: "compareRun", icon: "Chart", group: group("scenarios"), params: options("CompareRunOptions"), run: (p, ctx) => compareRun(ctx, p) }),
  op<ImportWorldBankOptions>({ id: "importWorldbank", icon: "Download", group: group("data"), params: options("ImportWorldBankOptions"), run: (p, ctx) => importWorldBank(ctx, p) }),
  op<ImportEnergyOptions>({ id: "importEnergy", icon: "Download", group: group("data"), params: options("ImportEnergyOptions"), run: (p, ctx) => importEnergy(ctx, p) }),
  op<ImportTradeOptions>({ id: "importTrade", icon: "Download", group: group("data"), params: options("ImportTradeOptions"), run: (p, ctx) => importTrade(ctx, p) }),
  op<ImportUsTradeOptions>({ id: "importUsTrade", icon: "Download", group: group("data"), params: options("ImportUsTradeOptions"), run: (p, ctx) => importUsTrade(ctx, p) }),
  op<ImportMineralsOptions>({ id: "importMinerals", icon: "Download", group: group("data"), params: options("ImportMineralsOptions"), run: (p, ctx) => importMinerals(ctx, p) }),
  op<ImportPlanningDataOptions>({ id: "importPlanningData", icon: "Download", group: group("data"), params: options("ImportPlanningDataOptions"), run: (p, ctx) => importPlanningData(ctx, p) }),
  op<CalibrateModelOptions>({
    id: "calibrateModel",
    icon: "Wrench",
    group: group("models"),
    params: options("CalibrateModelOptions"),
    when: has("model"),
    run: (p, ctx) => calibrateModel(ctx, p),
  }),
];

export const geoOperation = (id: string): GeoOperation | undefined => GEO_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a geo operation: `geo_<id> { project, …its params }`. Every file it writes is in the project's folder. */
export const GEO_AGENT: AgentSurface = {
  prefix: "geo",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  file: "project",
  target: {
    properties: { project: { type: "string", description: "Drive path of the project's file (<name>.geo.tsx). Its folder holds the project's files." } },
    required: ["project"],
  },
};

export const GEO_TOOLS: readonly Tool[] = [];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: GEO_OPERATIONS, tools: GEO_TOOLS, agent: GEO_AGENT };
