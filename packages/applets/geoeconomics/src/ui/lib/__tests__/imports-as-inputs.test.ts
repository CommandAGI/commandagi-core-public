/**
 * THE IMPORTS A MODEL READS (docs/operations-and-tools.md § geoeconomics, "What a model reads").
 *
 * The fixtures in `fixtures/imports/` are slices copied from the real upstreams (`fixtures/imports/README.md` names each
 * one). The project's files are made by the declared import operations, the way an agent makes them, with the
 * upstreams' HTTP answers as the only fake (third parties we cannot run). Each case then runs a model over those
 * files and changes the imported numbers to see the result follow them.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readOperationCall } from "@commandagi/appkit-ui/operations/define";
import { GEO_AGENT, geoOperation } from "@commandagi/app-geoeconomics/operations";
import { addShockTarget } from "@commandagi/app-geoeconomics/project-operations";
import { makeGeoFile, serializeGeoFile } from "@commandagi/app-geoeconomics/schemas";
import { createGeoStore, type GeoProject } from "../store";
import { MemIO } from "./mem-io";

const ROOT = "studies/imports";
const PROJECT = `${ROOT}/Imports.geo.tsx`;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/imports/${name}`, import.meta.url), "utf8");

/** The keyed sources' answers (EIA, Comtrade), by what the request asks for. */
const keyed = {
  has: () => true,
  async get(_service: string, url: (key: string) => string) {
    const u = url("KEY");
    if (u.includes("api.eia.gov")) {
      const file = u.includes("productId][]=53")
        ? "eia-petroleum-production-2022.json"
        : u.includes("activityId][]=1")
          ? "eia-primary-energy-production-2022.json"
          : "eia-primary-energy-consumption-2022.json";
      return new Response(fixture(file));
    }
    return new Response(fixture("comtrade-merchandise-exports-2022.json"));
  },
};

/** The keyless sources' answers (World Bank, USGS), through `fetch`. */
function stubKeyless() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("NY.GDP.MKTP.CD")) return new Response(fixture("worldbank-gdp.json"));
      if (u.includes("NV.IND.TOTL.CD")) return new Response(fixture("worldbank-industry.json"));
      if (u.includes("sciencebase.gov")) return new Response(fixture("usgs-mcs2025-rare-earths.csv"));
      throw new Error(`no fixture for ${u}`);
    }),
  );
}

async function call(io: MemIO, id: string, args: Record<string, unknown>) {
  const op = geoOperation(id)!;
  const read = readOperationCall(op, GEO_AGENT, { project: PROJECT, ...args });
  if (!read.ok) throw new Error(read.message);
  return (await op.run(read.params, { io, root: ROOT, keyed })) as Record<string, any>;
}

/** A project with every import, and a project-authored exposure dataset (no upstream publishes one). */
async function project() {
  stubKeyless();
  const io = new MemIO();
  await call(io, "importWorldbank", { indicator: "NY.GDP.MKTP.CD" });
  await call(io, "importWorldbank", { indicator: "NV.IND.TOTL.CD" });
  await call(io, "importEnergy", { series: "petroleum-production" });
  await call(io, "importEnergy", { series: "primary-energy-production" });
  await call(io, "importEnergy", { series: "primary-energy-consumption" });
  await call(io, "importTrade", { series: "merchandise-exports" });
  await call(io, "importMinerals", { commodity: "rare-earths" });
  const exposure = {
    units: "idx",
    entityKind: "country",
    temporalResolution: "none",
    provenance: { source: "authored for this test" },
    observations: [
      { entity: "JP", value: 65 },
      { entity: "DE", value: 50 },
      { entity: "KR", value: 60 },
    ],
  };
  await io.writeFile(
    `${ROOT}/datasets/exposure.dataset`,
    serializeGeoFile({ ...makeGeoFile("dataset", "exposure.dataset", "ds_exposure", exposure as never, io.now()), metadata: { role: "input-exposure" } }),
  );
  return io;
}

async function runShock(io: MemIO, name: string, event: Record<string, unknown>) {
  const created = await call(io, "createScenario", { name, baselineDate: "2023-01", events: [{ start: "2023-01", ...event }] });
  const run = await call(io, "runScenario", { scenario: created.path });
  return { created, run, sim: io.json(run.simulation).data };
}

/** Change one imported number in place, as a re-import with a different figure would. */
function setValue(io: MemIO, dataset: string, entity: string, value: number) {
  const file = io.json(dataset);
  const row = file.data.observations.find((o: { entity: string }) => o.entity === entity);
  expect(row, `${entity} in ${dataset}`).toBeTruthy();
  row.value = value;
  io.files.set(dataset, JSON.stringify(file));
}

const delta = (sim: any, entity: string, variable: string) =>
  sim.output.deltas.find((d: { entity: string; variable: string }) => d.entity === entity && d.variable === variable);

afterEach(() => vi.unstubAllGlobals());

describe("a model reads the project's imports by role", () => {
  it("the energy model reads EIA production, EIA energy balances and industry output, cites them, and follows their numbers", async () => {
    const io = await project();
    const { sim, run } = await runShock(io, "Saudi cut", { eventType: "production-shock", targets: ["SA"], magnitude: -0.5 });
    expect(run.warnings).toEqual([]);

    // The roles the model asked for, each found by the role its import declares.
    expect(sim.reads.map((r: { role: string }) => r.role)).toEqual(["oil-production", "industrial-output", "energy-production", "energy-consumption"]);
    const production = sim.reads[0];
    expect(production.path).toBe(`${ROOT}/datasets/imported/eia-petroleum-production.dataset`);
    // The rows it read are the upstream's: Saudi Arabia 2022, 12 347 thousand barrels a day.
    expect(production.rows.find((r: { entity: string }) => r.entity === "SA")).toMatchObject({ date: "2022", value: expect.closeTo(12347.11, 1) });
    expect(production.rows).toHaveLength(11); // Kuwait is in the upstream slice, and not a country this studio places
    expect(sim.inputs.map((i: { role: string }) => i.role)).toContain("dataset:oil-production");
    expect(sim.citations[0]).toMatch(/^U\.S\. EIA — International Energy Statistics, https:\/\/.*, retrieved .*: 11 rows as oil-production \(/);
    expect(sim.citations.some((c: string) => c.includes("World Bank"))).toBe(true);

    // Import dependence comes from the two energy imports: Japan produces 44 of the 414 Mtoe it uses.
    const japan = delta(sim, "JP", "industrial-output");
    expect(japan).toBeTruthy();
    expect(japan.deltaPct).toBeLessThan(0);
    const saudi = delta(sim, "SA", "industrial-output");

    // Change the imported numbers: the result follows them.
    const price = delta(sim, "COMMODITY:oil", "oil-price").deltaPct;
    setValue(io, `${ROOT}/datasets/imported/eia-petroleum-production.dataset`, "SA", 1000);
    const lessSaudi = await runShock(io, "Saudi cut, less output", { eventType: "production-shock", targets: ["SA"], magnitude: -0.5 });
    expect(delta(lessSaudi.sim, "COMMODITY:oil", "oil-price").deltaPct).toBeLessThan(price);

    setValue(io, `${ROOT}/datasets/imported/eia-primary-energy-production.dataset`, "JP", 4.4);
    setValue(io, `${ROOT}/datasets/imported/eia-primary-energy-consumption.dataset`, "JP", 414.4);
    const dependent = await runShock(io, "Saudi cut, Japan imports more", { eventType: "production-shock", targets: ["SA"], magnitude: -0.5 });
    expect(delta(dependent.sim, "JP", "industrial-output").deltaPct).toBeLessThan(delta(lessSaudi.sim, "JP", "industrial-output").deltaPct);
    expect(delta(dependent.sim, "SA", "industrial-output").deltaPct).toBe(delta(lessSaudi.sim, "SA", "industrial-output").deltaPct);
    expect(saudi).toBeTruthy();
  });

  it("the trade model reads GDP and Comtrade exports and puts the tariff's effect on the observed dollars", async () => {
    const io = await project();
    const tariff = { eventType: "tariff", targets: ["US", "CN"], magnitude: 0.25 };
    const first = await runShock(io, "Tariff", tariff);
    expect(first.sim.reads.map((r: { role: string }) => r.role)).toEqual(["gdp", "trade-flows"]);
    const exportsUs = delta(first.sim, "US", "exports-observed");
    const comtradeUs = io.json(`${ROOT}/datasets/imported/comtrade-merchandise-exports.dataset`).data.observations.find((o: { entity: string }) => o.entity === "US").value;
    // The baseline is the figure Comtrade reported (USD, 2022), and the scenario applies the model's change to it.
    expect(exportsUs.baseline).toBeCloseTo(comtradeUs, -3);
    expect(exportsUs.scenario / (exportsUs.baseline * (1 + exportsUs.deltaPct))).toBeCloseTo(1, 3); // deltaPct is rounded to 4 places
    expect(first.sim.citations.some((c: string) => c.includes("UN Comtrade"))).toBe(true);

    // A different reported export figure moves the dollars; a different GDP moves the share.
    setValue(io, `${ROOT}/datasets/imported/comtrade-merchandise-exports.dataset`, "US", comtradeUs / 2);
    const halved = await runShock(io, "Tariff, half the exports", tariff);
    expect(delta(halved.sim, "US", "exports-observed").scenario).toBeCloseTo(exportsUs.scenario / 2, -7);
    // Japan sells to China, so a smaller Chinese economy leaves less of Japan's trade under the tariff.
    const japan = delta(first.sim, "JP", "exports-observed").deltaPct;
    setValue(io, `${ROOT}/datasets/imported/ny-gdp-mktp-cd.dataset`, "CN", 1e9);
    const smallChina = await runShock(io, "Tariff, tiny China", tariff);
    expect(delta(smallChina.sim, "JP", "exports-observed").deltaPct).toBeGreaterThan(japan);
  });

  it("the input model removes the targets' share of what USGS says is mined, and nothing when the import is gone", async () => {
    const io = await project();
    const control = { eventType: "export-control", targets: ["CN"], magnitude: -0.5 };
    const first = await runShock(io, "Rare earth control", control);
    expect(first.sim.reads.map((r: { role: string }) => r.role)).toEqual(["input-exposure", "industrial-output", "mineral-production"]);
    expect(first.sim.citations.some((c: string) => c.includes("Mineral Commodity Summaries"))).toBe(true);
    // China mined 270 000 t of the 390 000 t the fixture holds across countries with a figure; the loss is half its share.
    const rows: { entity: string; value: number }[] = first.sim.reads[2].rows;
    const share = rows.find((r) => r.entity === "CN")!.value / rows.reduce((a, r) => a + r.value, 0);
    expect(delta(first.sim, "CN", "constrained-input-supply").deltaPct).toBeCloseTo(-0.5 * share, 3);

    setValue(io, `${ROOT}/datasets/imported/usgs-rare-earths.dataset`, "CN", 27000);
    const smaller = await runShock(io, "Rare earth control, less mined", control);
    expect(delta(smaller.sim, "CN", "constrained-input-supply").deltaPct).toBeGreaterThan(delta(first.sim, "CN", "constrained-input-supply").deltaPct);

    io.files.delete(`${ROOT}/datasets/imported/usgs-rare-earths.dataset`);
    const none = await runShock(io, "Rare earth control, no import", control);
    expect(none.sim.reads.map((r: { role: string }) => r.role)).toEqual(["input-exposure", "industrial-output"]);
    expect(delta(none.sim, "CN", "constrained-input-supply").deltaPct).toBe(-0.5);
  });
});

describe("a click on the globe adds a shock's target to its file", () => {
  it("writes the place into the event, once, and refuses a place the world does not know", async () => {
    const io = await project();
    const created = await call(io, "createScenario", { name: "Gulf", baselineDate: "2023-01", events: [{ eventType: "production-shock", targets: ["SA"], start: "2023-01", magnitude: -0.3 }] });
    const event = `${ROOT}/scenarios/gulf/shocks/shock-1.shock.tsx`;
    const alone = io.json((await call(io, "runScenario", { scenario: created.path })).simulation).data;

    expect(await addShockTarget({ io, root: ROOT }, { event, place: "IQ" })).toEqual({ event, targets: ["SA", "IQ"], already: false });
    expect(io.json(event).data.targets).toEqual(["SA", "IQ"]);
    expect(await addShockTarget({ io, root: ROOT }, { event, place: "IQ" })).toMatchObject({ already: true });
    await expect(addShockTarget({ io, root: ROOT }, { event, place: "ZZ-nowhere" })).rejects.toThrow(/not a place/);
    await expect(addShockTarget({ io, root: ROOT }, { event: created.path, place: "IQ" })).rejects.toThrow(/not a shock/);

    // The new target is in the next run's supply loss, from Iraq's imported production.
    const both = io.json((await call(io, "runScenario", { scenario: created.path })).simulation).data;
    expect(delta(both, "COMMODITY:oil", "oil-price").deltaPct).toBeGreaterThan(delta(alone, "COMMODITY:oil", "oil-price").deltaPct);
  });
});

describe("the studio's globe", () => {
  it("adds a clicked place to the armed shock, and only while a shock is armed", async () => {
    const io = await project();
    await call(io, "createScenario", { name: "Gulf", baselineDate: "2023-01", events: [{ eventType: "production-shock", targets: ["SA"], start: "2023-01", magnitude: -0.3 }] });
    const event = `${ROOT}/scenarios/gulf/shocks/shock-1.shock.tsx`;
    const store = createGeoStore();
    store.setState({ host: io, ready: true, project: { nodeId: PROJECT, name: "Imports.geo.tsx", path: PROJECT, root: ROOT } as unknown as GeoProject });
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const before = io.files.get(event)!;

    store.getState().select({ kind: "country", id: "KR" });
    await settle();
    expect(io.files.get(event)).toBe(before);

    store.getState().armShockEvent(event);
    store.getState().select({ kind: "country", id: "IQ" });
    store.getState().select({ kind: "chokepoint", id: "cp-hormuz" });
    await vi.waitFor(() => expect(io.json(event).data.targets).toEqual(["SA", "IQ", "cp-hormuz"]));
    // The shock is code, and the clicks are one attribute of it: its `targets` literal, rewritten in place.
    expect(io.files.get(event)).toBe(before.replace(`targets={["SA"]}`, `targets={["SA", "IQ", "cp-hormuz"]}`));

    store.getState().armShockEvent(null);
    store.getState().select({ kind: "country", id: "RU" });
    await settle();
    expect(io.json(event).data.targets).toEqual(["SA", "IQ", "cp-hormuz"]);
  });
});
