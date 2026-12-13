import { describe, it, expect } from "vitest";
import { parseGeoFile, serializeGeoFile, makeGeoFile, geoTypeForNodeType, geoTypeForPath } from "../schemas";
import { compileFormula, evalFormula } from "../formula";
import { resolveScale, DIVERGING_RAMP } from "../scales";
import { getModelRuntime, type SimulationOutput } from "../models";
import {
  buildDataset,
  WB_INDICATORS,
  normalizeEIA,
  buildEIADataset,
  EIA_SERIES,
  normalizeComtrade,
  normalizeCensus,
  buildTradeDataset,
  CENSUS_SERIES,
  normalizeUSGS,
  buildMineralDataset,
  MINERAL_COMMODITIES,
} from "../ingest";
import { buildProjection, projectPt } from "../projection";
import { evalDataset, type EntityValue } from "../layers";
import { HISTORICAL_EPISODES, backtest, calibrate } from "../calibration";
import type { DatasetData, EventData } from "../schemas";

describe("file schemas", () => {
  it("resolves stored node types independently of filenames", () => {
    expect(geoTypeForNodeType("geo-scenario")).toBe("scenario");
    expect(geoTypeForPath("scenarios/gulf/gulf.scenario.tsx")).toBe("scenario");
    expect(geoTypeForPath("scenarios/gulf/shocks/cut.shock.py")).toBe("event");
    expect(geoTypeForPath("models/trade-gravity.geomodel.tsx")).toBe("model");
    expect(geoTypeForNodeType("geo-layer")).toBe("layer");
    expect(geoTypeForPath("layers/energy/oil.geolayer.tsx")).toBe("layer");
    expect(geoTypeForPath("reports/impact.georeport.rs")).toBe("report");
    expect(geoTypeForPath("datasets/gdp.dataset")).toBe("dataset");
    expect(geoTypeForPath("workspaces/Gulf.workspace")).toBe("workspace");
    expect(geoTypeForNodeType("text")).toBeNull();
  });

  it("round-trips a valid file and rejects malformed data", () => {
    const f = makeGeoFile(
      "layer",
      "id1",
      "a",
      {
        renderer: "choropleth",
        category: "X",
        scale: { kind: "linear", ramp: [] },
        opacity: 0.8,
        visible: true,
      },
      "2026-01-01T00:00:00Z",
    );
    const parsed = parseGeoFile(serializeGeoFile({ ...f, name: "renamed.txt" }));
    expect(parsed.ok).toBe(true);
    expect((parsed.file?.data as { renderer: string }).renderer).toBe("choropleth");
    const bad = parseGeoFile(
      JSON.stringify({
        type: "geoeconomics/layer",
        schemaVersion: "1.0",
        id: "x",
        name: "a",
        createdAt: "",
        updatedAt: "",
        data: { renderer: 5 },
      }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/Invalid Layer data/);
  });
});

describe("formula evaluator", () => {
  it("honours precedence and parentheses", () => {
    expect(compileFormula("a / b + 1")({ a: 10, b: 2 })).toBe(6);
    expect(compileFormula("(a - b) * c")({ a: 5, b: 2, c: 3 })).toBe(9);
  });
  it("evaluates per entity and skips entities missing an input", () => {
    const ind = new Map<string, EntityValue>([
      ["US", { value: 3800, quality: "observed" }],
      ["CN", { value: 4800, quality: "observed" }],
    ]);
    const gdp = new Map<string, EntityValue>([
      ["US", { value: 27000, quality: "observed" }],
      ["XX", { value: 1, quality: "observed" }],
    ]);
    const out = evalFormula(
      {
        inputs: { industrial: "x", gdp: "y" },
        expression: "industrial / gdp",
        outputUnit: "share",
        missingValue: "skip",
      },
      { industrial: ind, gdp },
    );
    expect(out.size).toBe(1);
    expect(out.get("US")!.value).toBeCloseTo(3800 / 27000, 6);
  });
});

describe("scales", () => {
  it("diverging scale maps loss→low, gain→high, zero→mid", () => {
    const s = resolveScale(
      { kind: "diverging", domain: [-0.3, 0.3], ramp: DIVERGING_RAMP },
      [-0.3, 0, 0.3],
    );
    expect(s.norm(-0.3)).toBeLessThan(0.1);
    expect(s.norm(0.3)).toBeGreaterThan(0.9);
    expect(s.norm(0)).toBeCloseTo(0.5, 1);
  });
});

describe("projection", () => {
  it("culls the far hemisphere on the globe", () => {
    const vp = {
      width: 800,
      height: 600,
      scale: 320,
      centerLng: 40,
      centerLat: 25,
      projection: "orthographic" as const,
    };
    const proj = buildProjection(vp);
    expect(projectPt([56, 26], proj, vp).visible).toBe(true); // near center
    expect(projectPt([-120, 40], proj, vp).visible).toBe(false); // opposite side
  });
});

describe("ingestion", () => {
  it("builds a real .dataset from World Bank rows (no network)", () => {
    const rows = [
      { iso2: "US", value: 2.78e13, date: "2023" },
      { iso2: "CN", value: 1.83e13, date: "2022" },
    ];
    const ds = buildDataset(WB_INDICATORS[0]!, rows);
    expect(ds.provenance.source).toBe("World Bank Open Data");
    expect(ds.observations).toHaveLength(2);
    expect(ds.temporalCoverage).toEqual({ start: "2022", end: "2023" });
  });

  it("normalizes a real EIA International response → latest value per country, alpha-3→alpha-2, drops aggregates", () => {
    // Verbatim shape from api.eia.gov/v2/international/data (petroleum production, TBPD). Includes a
    // real country (USA/SAU), an un-placed alpha-3 (ABW = Aruba, not in COUNTRIES), and a null value.
    const upstream = {
      response: {
        data: [
          { countryRegionId: "USA", period: "2022", value: "20394.57", unit: "TBPD" },
          { countryRegionId: "USA", period: "2023", value: "21981.60", unit: "TBPD" },
          { countryRegionId: "SAU", period: "2023", value: "11412.93", unit: "TBPD" },
          { countryRegionId: "ABW", period: "2023", value: 0, unit: "TBPD" },
          { countryRegionId: "WORL", period: "2023", value: "80000", unit: "TBPD" },
          { countryRegionId: "SAU", period: "2021", value: null, unit: "TBPD" },
        ],
      },
    };
    const { rows, unmapped, excluded } = normalizeEIA(upstream);
    const byIso = Object.fromEntries(rows.map((r) => [r.iso2, r]));
    expect(byIso.US!.date).toBe("2023"); // latest year wins
    expect(byIso.US!.value).toBeCloseTo(21981.6, 1);
    expect(byIso.SA!.value).toBeCloseTo(11412.93, 1);
    expect(rows.some((r) => r.iso2 === "AW")).toBe(false); // Aruba is not a placed country
    expect(rows.every((r) => r.iso2.length === 2)).toBe(true); // WORL aggregate dropped, all alpha-2
    // THE TWO ANSWERS THAT USED TO BE ONE. `WORL` is an aggregate the crosswalk declares it drops;
    // `ABW` is Aruba — a real country our table has no row for. Before `geo-core/crosswalk.ts` both
    // went down the same `if (!iso2) continue` and the studio could not tell a deliberate exclusion
    // from a gap in its own table.
    expect([...excluded]).toEqual(["WORL"]);
    expect([...unmapped]).toEqual(["ABW"]);
    const series = EIA_SERIES.find((s) => s.id === "petroleum-production")!;
    const dataset = buildEIADataset(series, rows, { retrievedAt: "2026-08-29T00:00:00Z", unmapped });
    expect(dataset.units).toBe("TBPD"); // units come from the data itself
    expect(dataset.provenance.source).toBe("U.S. EIA — International Energy Statistics");
    expect(dataset.entityKind).toBe("country");
    // `retrievedAt` was the literal `undefined` at every build site until 2026-08-29, so no dataset
    // could be aged. It is a parameter, never a clock read, so the builder stays replayable.
    expect(dataset.provenance.retrievedAt).toBe("2026-08-29T00:00:00Z");
    // And the gap travels WITH the data rather than living in a log the file never sees.
    expect(dataset.provenance.transformations!.some((t) => t.includes("ABW"))).toBe(true);
  });

  it("normalizes a real UN Comtrade response → USD per country (Comtrade codes → alpha-2, aggregates dropped)", () => {
    // Verbatim api shape: reporterCode is Comtrade's own code (842=USA, 251=France, 490=Taiwan), plus a
    // non-country (344=Hong Kong SAR, not placed) and a non-positive value that must be dropped.
    const upstream = {
      data: [
        { reporterCode: 842, primaryValue: 2062089832731.0 },
        { reporterCode: 251, primaryValue: 633000000000.0 },
        { reporterCode: 490, primaryValue: 478000000000.0 },
        { reporterCode: 344, primaryValue: 609000000000.0 },
        { reporterCode: 682, primaryValue: 0 },
      ],
    };
    const { rows, unmapped } = normalizeComtrade(upstream, "2022");
    const byIso = Object.fromEntries(rows.map((r) => [r.iso2, r]));
    expect(byIso.US!.value).toBeCloseTo(2062089832731, 0);
    expect(byIso.FR).toBeTruthy();
    expect(byIso.TW).toBeTruthy(); // 490 "Other Asia, nes" → Taiwan
    expect(rows.some((r) => r.iso2 === "HK")).toBe(false); // Hong Kong not a placed entity
    expect(rows.some((r) => r.iso2 === "SA")).toBe(false); // zero value dropped
    expect(rows.every((r) => r.unit === "USD" && r.date === "2022")).toBe(true);
    // 344 (Hong Kong SAR) is a real reporter with no row in our table — a GAP, now named. 682 (Saudi
    // Arabia) is mapped and was dropped for a zero value, which is a different thing again and must
    // not appear here.
    expect([...unmapped]).toEqual(["344"]);
  });

  it("normalizes a real US Census response (array-of-arrays) → USD per partner, Census code → alpha-2", () => {
    const upstream = [
      ["CTY_CODE", "CTY_NAME", "GEN_VAL_YR", "time"],
      ["-", "TOTAL FOR ALL COUNTRIES", "3200000000000", "2023-12"],
      ["0003", "EUROPEAN UNION", "500000000000", "2023-12"], // regional aggregate → dropped
      ["5700", "CHINA", "427000000000", "2023-12"],
      ["2010", "MEXICO", "473000000000", "2023-12"],
      ["1220", "CANADA", "418000000000", "2023-12"],
    ];
    const series = CENSUS_SERIES.find((s) => s.id === "us-imports-by-partner")!;
    const { rows, unmapped, excluded } = normalizeCensus(upstream, series, "2023");
    const byIso = Object.fromEntries(rows.map((r) => [r.iso2, r]));
    expect(byIso.CN!.value).toBeCloseTo(4.27e11, -8);
    expect(byIso.MX).toBeTruthy();
    expect(byIso.CA).toBeTruthy();
    expect(rows).toHaveLength(3);
    // Both dropped codes are DECLARED aggregates here, so nothing is unmapped — which is what a
    // healthy ingest looks like, and is distinguishable from the EIA case above only because the
    // three answers exist.
    expect([...excluded].sort()).toEqual(["-", "0003"]);
    expect([...unmapped]).toEqual([]);
    const ds = buildTradeDataset("census", series.name, "x", rows, { unmapped });
    expect(ds.units).toBe("USD");
    expect(ds.provenance.source).toBe("U.S. Census Bureau — International Trade");
  });

  it("normalizes a real USGS MCS CSV → mine production per country (TYPE filter, name→alpha-2, aggregates dropped)", () => {
    // Verbatim MCS shape: copper has BOTH mine + refinery TYPEs (must keep mine), a qualified variant
    // ("Chile (concentrate)" → CL), an un-placed country (Peru), and a "World total" aggregate to drop.
    const csv =
      "SOURCE,COMMODITY,COUNTRY,TYPE,UNIT_MEAS,PROD_2023,PROD_EST_ 2024,PROD_NOTES\n" +
      'MCS,Copper ,China,"Mine production, recoverable copper content",thousand metric tons,1820,1800,"a, b"\n' +
      'MCS,Copper ,China,"Refinery production, copper",thousand metric tons,12000,12000,"refined"\n' +
      "MCS,Copper ,Chile (concentrate),Mine production,thousand metric tons,5250,5300,\n" +
      "MCS,Copper ,Peru,Mine production,thousand metric tons,2600,2600,\n" +
      "MCS,Copper ,World total (rounded),Mine production,thousand metric tons,22000,23000,\n";
    const { rows, unmapped, excluded } = normalizeUSGS(csv, "copper");
    const byIso = Object.fromEntries(rows.map((r) => [r.iso2, r]));
    expect(byIso.CN!.value).toBe(1800); // MINE (1800), NOT refinery (12000)
    expect(byIso.CN!.date).toBe("2024"); // 2024 estimate preferred
    expect(byIso.CL!.value).toBe(5300); // "Chile (concentrate)" → CL via qualifier strip
    expect(rows.some((r) => r.iso2 === "PE")).toBe(false); // Peru not a placed country
    expect(rows).toHaveLength(2); // China + Chile; Peru + World-total dropped
    // The SAME two-row drop, now with two different reasons: "world total (rounded)" is a declared
    // aggregate and never reaches `unmapped`; Peru is a country whose row we are missing and does.
    expect([...unmapped]).toEqual(["peru"]);
    expect([...excluded]).toEqual(["world total (rounded)"]);
    const c = MINERAL_COMMODITIES.find((m) => m.id === "copper")!;
    const ds = buildMineralDataset(c, rows, { unmapped });
    expect(ds.provenance.source).toBe("U.S. Geological Survey — Mineral Commodity Summaries 2025");
    expect(ds.observations.every((o) => o.quality === "estimated")).toBe(true); // 2024 est → estimated
  });
});

// ── models: run each over a small fixture ──
function ds(
  units: string,
  kind: DatasetData["entityKind"],
  obs: Record<string, number>,
): DatasetData {
  return {
    units,
    entityKind: kind,
    temporalResolution: "none",
    provenance: { source: "test" },
    observations: Object.entries(obs).map(([entity, value]) => ({ entity, value })),
  };
}
async function runModel(
  runtime: string,
  events: EventData[],
  roles: Record<string, DatasetData>,
  params: Record<string, number> = {},
): Promise<SimulationOutput> {
  const m = getModelRuntime(runtime)!;
  let out: SimulationOutput = { deltas: [], causal: [], series: [] };
  for await (const u of m.execute({
    events,
    params,
    baselineDate: "2028-01",
    horizon: { start: "2028-01", end: "2028-06" },
    getDataset: (r) => roles[r] ?? null,
    seed: 1,
  })) {
    if (u.progress === 1 && u.partial)
      out = {
        deltas: u.partial.deltas ?? [],
        causal: u.partial.causal ?? [],
        series: u.partial.series ?? [],
      };
  }
  return out;
}
const ev = (p: Partial<EventData>): EventData => ({
  eventType: "production-shock",
  targets: ["SA"],
  start: "2028-01",
  durationMonths: 0,
  magnitude: -0.4,
  probability: 1,
  implementationLagMonths: 0,
  enabled: true,
  affectedVariables: [],
  transmissionChannels: [],
  ...p,
});

// ── calibration: measured ground truth (each model validated on the ONE shock-dominated series it emits) ──
describe("calibration (measured ground truth)", () => {
  it("each episode targets a MEASURED series delta the model actually emits, at 100% direction accuracy", async () => {
    for (const ep of HISTORICAL_EPISODES) {
      // Observed magnitudes are the measured deltas (see calibration.ts header): oil +42.4%, US↔CN
      // −18.1%/−11.1%, China REE volume −59.4%.
      const r = await backtest(ep.runtime, ep, {});
      // The model emits every observed (entity, variable) — none is a silently-zero (missing) prediction.
      expect(r.rows.length).toBe(ep.observed.length);
      expect(r.rows.every((row) => row.predicted !== 0)).toBe(true);
      // Direction of every shock-dominated signal is reproduced.
      expect(r.directionAccuracy).toBe(1);
    }
  });

  it("the trade-gravity fit measurably improves MAE over default params against the measured bilateral", async () => {
    const schema = {
      tradeElasticity: { default: 1.5, min: 0.5, max: 4 },
      distanceExponent: { default: 1, min: 0.5, max: 2 },
    } as never;
    const c = await calibrate("trade-gravity", schema);
    expect(c).toBeTruthy();
    expect(c!.directionAccuracy).toBe(1);
    expect(c!.mae).toBeLessThan(c!.baselineMae); // fitting to the measured US↔China collapse beats defaults
  });
});

describe("models", () => {
  it("commodity-shock: import-dependent economies contract", async () => {
    const out = await runModel(
      "commodity-shock",
      [ev({ eventType: "production-shock", targets: ["SA"], magnitude: -0.4 })],
      {
        "oil-production": ds("mb/d", "country", { SA: 10, US: 12 }),
        "energy-import-dependency": ds("frac", "country", { JP: 0.9, US: 0.1 }),
        "industrial-output": ds("bn", "country", { JP: 900, US: 3800 }),
      },
    );
    const jp = out.deltas.find((d) => d.entity === "JP")!;
    const us = out.deltas.find((d) => d.entity === "US")!;
    expect(jp.deltaPct).toBeLessThan(0);
    expect(Math.abs(jp.deltaPct)).toBeGreaterThan(Math.abs(us.deltaPct)); // higher dependency hit harder
  });

  it("input-output-propagation: exposure scales the impact", async () => {
    const out = await runModel(
      "input-output-propagation",
      [ev({ eventType: "export-control", targets: ["mine"], magnitude: -0.3 })],
      {
        "input-exposure": ds("idx", "country", { TW: 70, IN: 10 }),
        "industrial-output": ds("bn", "country", { TW: 180, IN: 500 }),
      },
    );
    const tw = out.deltas.find((d) => d.entity === "TW")!;
    const inn = out.deltas.find((d) => d.entity === "IN")!;
    expect(tw.deltaPct).toBeLessThan(inn.deltaPct); // more exposed → more negative
  });

  it("trade-gravity: tariff cuts the targeted countries' exports hardest", async () => {
    const out = await runModel(
      "trade-gravity",
      [ev({ eventType: "tariff", targets: ["US", "CN"], magnitude: 0.25 })],
      { gdp: ds("bn", "country", { US: 27000, CN: 18000, DE: 4500, JP: 4200 }) },
    );
    const cn = out.deltas.find((d) => d.entity === "CN")!;
    const de = out.deltas.find((d) => d.entity === "DE")!;
    expect(cn.deltaPct).toBeLessThan(0);
    expect(cn.deltaPct).toBeLessThan(de.deltaPct); // targeted hit harder than un-targeted
  });
});
