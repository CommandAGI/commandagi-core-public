/**
 * A GEO PROJECT'S OPERATIONS, from an agent's call to the files (docs/operations-and-tools.md § geoeconomics).
 *
 * Each case goes the whole way an agent's call goes: the published tool's schema, `readOperationCall` (the same read
 * the op panel does of its form), the declared operation's `run`, and the files it leaves in the project's folder.
 * The file IO is in memory; the one fake is the World Bank's HTTP answer (a third party we cannot run).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readOperationCall, validate } from "@commandagi/appkit-ui/operations/define";
import { calibrate, backtest, episodesFor } from "@commandagi/app-geoeconomics/calibration";
import { modelManifest } from "@commandagi/app-geoeconomics/models";
import { GEO_AGENT, GEO_OPERATIONS, geoOperation, type GeoEditorContext } from "@commandagi/app-geoeconomics/operations";
import type { GeoOperationEvent } from "@commandagi/app-geoeconomics/project-operations";
import { TOOLS } from "@commandagi/app-geoeconomics/tools";
import { seedDemoProject, type DemoProjectTranslations } from "../demo";
import { MemIO } from "./mem-io";

const DEMO_WORDS = new Proxy({}, { get: (_t, key) => String(key) }) as DemoProjectTranslations;

const ROOT = "studies/trade";
const PROJECT = `${ROOT}/Trade.geo.tsx`;

/** One agent call, as the api Worker makes it: the arguments read against the declaration, then the operation run. */
async function call(io: MemIO, id: string, args: Record<string, unknown>, more: Partial<GeoEditorContext> = {}) {
  const op = geoOperation(id)!;
  const tool = TOOLS.find((t) => t.name === `geo_${id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`)!;
  const read = readOperationCall(op, GEO_AGENT, { project: PROJECT, ...args });
  // The published schema and the handler's read agree on what fits.
  expect(validate(tool.inputSchema, { project: PROJECT, ...args }).length === 0).toBe(read.ok);
  if (!read.ok) return { refused: read.message };
  return { result: (await op.run(read.params, { io, root: ROOT, ...more })) as Record<string, any> };
}

/** The World Bank's answer for one indicator: `[paging, rows]`, an aggregate (`1W`) among the countries. */
function worldBank(values: Record<string, number>) {
  const rows = Object.entries(values).map(([id, value]) => ({ country: { id }, value, date: "2023" }));
  return vi.fn(async (url: string | URL) => {
    expect(String(url)).toContain("api.worldbank.org");
    return new Response(JSON.stringify([{ page: 1 }, [...rows, { country: { id: "1W" }, value: 1e14, date: "2023" }]]));
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("a geo project's operations, from the call to the files", () => {
  it("an empty project: import GDP, author a tariff scenario, run it, fit its model", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", worldBank({ US: 27.7e12, CN: 17.8e12, DE: 4.5e12, JP: 4.2e12, MX: 1.8e12, VN: 0.43e12 }));

    const imported = (await call(io, "importWorldbank", { indicator: "NY.GDP.MKTP.CD" })).result!;
    expect(imported).toMatchObject({ dataset: `${ROOT}/datasets/imported/ny-gdp-mktp-cd.dataset`, layer: `${ROOT}/layers/imported/ny-gdp-mktp-cd.geolayer.tsx`, countries: 6 });
    // The role is the one the trade-gravity model reads, and the aggregate row is not a country.
    expect(io.json(imported.dataset).metadata).toEqual({ role: "gdp" });
    expect(io.json(imported.dataset).data.observations.map((o: { entity: string }) => o.entity)).not.toContain("1W");
    expect(io.json(imported.layer).data.sourceDataset).toBe(imported.dataset);

    const created = (
      await call(io, "createScenario", {
        name: "US China tariffs",
        baselineDate: "2025-01",
        events: [{ eventType: "tariff", targets: ["US", "CN"], start: "2025-03", magnitude: 0.25 }],
      })
    ).result!;
    expect(created).toEqual({ path: `${ROOT}/scenarios/us-china-tariffs/us-china-tariffs.scenario.tsx`, model: `${ROOT}/models/trade-gravity.geomodel.tsx`, events: 1 });
    expect(io.json(created.path).data).toMatchObject({ timeHorizon: { start: "2025-01", end: "2027-01" }, events: ["./shocks/shock-1.shock.tsx"] });
    // A scenario and its shock are code: the shock's file says what the call gave, and no default it did not.
    const shock = `${ROOT}/scenarios/us-china-tariffs/shocks/shock-1.shock.tsx`;
    expect(io.files.get(shock)).toMatch(/<shock\s+id="shock_/);
    expect(io.files.get(shock)).toContain(`targets={["US", "CN"]}`);
    expect(io.files.get(shock)).not.toContain("enabled");
    expect(io.json(shock).data).toEqual({ eventType: "tariff", targets: ["US", "CN"], start: "2025-03", durationMonths: 0, magnitude: 0.25 });
    // An empty project had no model: the scenario's model came with it.
    expect(io.json(created.model).data.runtime).toBe("trade-gravity");

    const seen: GeoOperationEvent[] = [];
    const run = (await call(io, "runScenario", { scenario: created.path }, { follow: (e) => seen.push(e) })).result!;
    expect(run.status).toBe("complete");
    expect(run.simulation.startsWith(`${ROOT}/simulations/us-china-tariffs/run-`)).toBe(true);
    const sim = io.json(run.simulation).data;
    expect(sim).toMatchObject({ status: "complete", progress: 1, scenarioPath: created.path });
    // The tariffed pair's bilateral flow falls: (1 + 0.25)^-1.5 - 1.
    const pair = sim.output.deltas.find((d: { entity: string }) => d.entity === "US>CN");
    expect(pair.deltaPct).toBeCloseTo(Math.pow(1.25, -1.5) - 1, 3);
    expect(seen[0]).toMatchObject({ kind: "run", status: "running", progress: 0 });
    expect(seen.at(-1)).toMatchObject({ kind: "run", status: "complete", simulation: run.simulation });

    const fit = (await call(io, "calibrateModel", { model: created.model })).result!;
    expect(fit.preset).toBe(`${ROOT}/model-presets/trade-gravity-calibrated.geoparams.tsx`);
    // The fit is one attribute of the model's code: its parameters' elements are as they were.
    expect(io.files.get(created.model)).toMatch(/validation=\{\{/);
    expect(io.json(created.model).data.validation.params).toEqual(io.json(fit.preset).data.values);
    expect(io.json(created.model).data.validation.episodes.length).toBeGreaterThan(0);
  });

  it("the demonstration project: a route disruption binds the commodity model and moves output", async () => {
    const io = new MemIO();
    await seedDemoProject(io, ROOT, io.now(), DEMO_WORDS);
    const created = (
      await call(io, "createScenario", {
        name: "agent test",
        baselineDate: "2028-03",
        events: [{ eventType: "route-disruption", targets: ["cp-hormuz"], start: "2028-03", durationMonths: 6, magnitude: -0.7 }],
      })
    ).result!;
    expect(created.model).toBe(`${ROOT}/models/commodity-shock.geomodel.tsx`);
    const run = (await call(io, "runScenario", { scenario: created.path })).result!;
    expect(run.deltas).toBeGreaterThan(0);
    expect(run.warnings).toEqual([]);
  });

  it("a model that lacks its dataset completes with no deltas and says so", async () => {
    const io = new MemIO();
    const created = (await call(io, "createScenario", { name: "No data", baselineDate: "2025-01", events: [{ eventType: "tariff", targets: ["US"], start: "2025-01", magnitude: 0.1 }] })).result!;
    const run = (await call(io, "runScenario", { scenario: created.path })).result!;
    expect(run).toMatchObject({ status: "complete", deltas: 0, warnings: ["Missing gdp dataset."] });
  });

  it("a call that does not fit is refused for its field, and nothing is written", async () => {
    const io = new MemIO();
    const event = { eventType: "tariff", targets: ["US"], start: "2025-01", magnitude: 0.1 };
    for (const [args, where] of [
      [{ name: "x", baselineDate: "January 2025", events: [event] }, "baselineDate"],
      [{ name: "x", baselineDate: "2025-01", events: [] }, "events"],
      [{ name: "x", baselineDate: "2025-01", events: [{ ...event, eventType: "meteor" }] }, "events/0/eventType"],
      [{ name: "x", baselineDate: "2025-01", events: [{ ...event, targets: [] }] }, "events/0/targets"],
      [{ name: "x", baselineDate: "2025-01", events: [event], model: "mine" }, "model"],
    ] as const) {
      const out = await call(io, "createScenario", args);
      expect(out.refused, JSON.stringify(args)).toContain(`${where}:`);
    }
    expect((await call(io, "importEnergy", { series: "coal" })).refused).toContain("series:");
    expect(io.files.size).toBe(0);
  });

  it("a scenario is not written over, and a run or a fit of a file that is not one says so", async () => {
    const io = new MemIO();
    const args = { name: "Twice", baselineDate: "2025-01", events: [{ eventType: "tariff", targets: ["US"], start: "2025-01", magnitude: 0.1 }] };
    const created = (await call(io, "createScenario", args)).result!;
    const before = new Map(io.files);
    await expect(call(io, "createScenario", args)).rejects.toThrow(/exists/);
    await expect(call(io, "runScenario", { scenario: created.model })).rejects.toThrow(/is not a scenario/);
    await expect(call(io, "calibrateModel", { model: created.path })).rejects.toThrow(/is not a model/);
    expect(io.files).toEqual(before);
  });

  it("a keyed source without its key is refused by the source's own sentence, before any request", async () => {
    const io = new MemIO();
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const keyed = { has: (service: string) => service === "census", get: fetched };
    await expect(call(io, "importEnergy", { series: "petroleum-production" }, { keyed })).rejects.toThrow(/SVC__DATA_GOV__MAIN__API_KEY/);
    await expect(call(io, "importTrade", { series: "merchandise-exports" }, { keyed })).rejects.toThrow(/SVC__COMTRADE__MAIN__API_KEY/);
    expect(fetched).not.toHaveBeenCalled();
    expect(io.files.size).toBe(0);
  });

  it("a cancelled run is written as cancelled", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", worldBank({ US: 27.7e12, CN: 17.8e12 }));
    await call(io, "importWorldbank", { indicator: "NY.GDP.MKTP.CD" });
    const created = (await call(io, "createScenario", { name: "Stop", baselineDate: "2025-01", events: [{ eventType: "tariff", targets: ["US", "CN"], start: "2025-01", magnitude: 0.1 }] })).result!;
    const run = (await call(io, "runScenario", { scenario: created.path }, { cancel: () => AbortSignal.abort() })).result!;
    expect(run.status).toBe("cancelled");
    expect(io.json(run.simulation).data.status).toBe("cancelled");
  });

  it("every operation is published once as its tool, on a project", () => {
    for (const op of GEO_OPERATIONS) {
      const name = `geo_${op.id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`;
      const tools = TOOLS.filter((t) => t.name === name);
      expect(tools.length, name).toBe(1);
      expect((tools[0]!.inputSchema as { required: string[] }).required).toContain("project");
    }
    expect(TOOLS.map((t) => t.name)).toContain("geo_list_entities");
  });
});

describe("model calibration", () => {
  const RUNTIMES = ["commodity-shock", "input-output-propagation", "trade-gravity"];

  it("fitting gets the shock direction right and reports a baseline to compare against", async () => {
    for (const rt of RUNTIMES) {
      expect(episodesFor(rt).length).toBeGreaterThan(0);
      const result = await calibrate(rt, modelManifest(rt).parameterSchema);
      expect(result!.directionAccuracy).toBeGreaterThanOrEqual(0.5);
      expect(Number.isFinite(result!.baselineMae)).toBe(true);
    }
  });

  it("a single backtest returns per-observation predicted vs observed", async () => {
    const ep = episodesFor("trade-gravity")[0]!;
    const r = await backtest("trade-gravity", ep, { tradeElasticity: 1.5, distanceExponent: 1, tradeToOutput: 0.2 });
    expect(r.rows.length).toBe(ep.observed.length);
    expect(r.rows[0]).toHaveProperty("predicted");
  });
});
