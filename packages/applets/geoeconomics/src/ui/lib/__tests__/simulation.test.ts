/**
 * **A geo trial SIMULATES** — the whole path, from a project's datasets to a number on a readout.
 *
 * The bug this suite exists to keep dead: geo compiled a stage graph, registered three real solvers, drew
 * a diagram of them, and then advanced nothing. Every quantity a trial displayed came from reading an
 * input dataset. So the assertions here are deliberately end-to-end — a trial's numbers must MOVE, they
 * must be attributable to the solver that produced them, and they must arrive at every surface carrying
 * that fact — rather than unit-testing each seam and leaving the seam between them untested.
 *
 * Two controls run beside every positive claim, because both failure modes are silent:
 *   • a dynamic with no data must report DECLARED-NOT-EXECUTING, never emit a world of zeros;
 *   • a simulated series and a measured one must never merge, at any surface, including Compare.
 */
import { describe, expect, it } from "vitest";
import { StudioTrial, compareMatrix } from "@commandagi/primitives";
import {
  GEO_RATE_PERIODS,
  geoNetworkFromSources,
  type GeoNetworkSource,
} from "@commandagi/app-geoeconomics/network";
import {
  GeoCohortSimulation,
  GeoTrialSimulation,
  geoTrialSignature,
  type GeoStageStatus,
} from "@commandagi/app-geoeconomics/simulation";
import {
  geoSeriesLayer,
  measuredSeries,
  seriesReadouts,
  simulatedSeries,
  summarizeAll,
  type GeoSeriesCopy,
} from "@commandagi/app-geoeconomics/series";
import {
  geoReadouts,
  geoCaptionMeta,
  geoDefinitionFacts,
  type GeoFactsCopy,
  type GeoReadoutsCopy,
} from "../studio";
import {
  GEO_LEVELS,
  GEO_QUANTITIES,
  type GeoGraphCopy,
} from "@commandagi/app-geoeconomics/stageGraph";
import type { DatasetData, ValueQuality } from "@commandagi/app-geoeconomics/schemas";
import type { EntityValue } from "@commandagi/app-geoeconomics/layers";

/**
 * The viewer the readouts below format for. Pinned rather than ambient — `en-GB`/UTC — so a grouping
 * separator or a month order can never depend on the machine running the suite (.old/docs/product/I18N.md §4).
 */
const FMT = { locale: "en-GB", timeZone: "UTC" } as const;

/**
 * SENTINEL COPY — the words the graph builder and the trial pane are given here.
 *
 * Both take their prose from the caller now (`GeoGraphCopy`, `GeoFactsCopy`), so a test that spelled the
 * shipped English would be checking the catalog through a second copy of it: it would still pass for a
 * build that ignored the bag, and it would fail on a wording edit that broke nothing. Each id is worded
 * as ITSELF, which keeps every assertion below about structure — which stage, which rung, which state —
 * and none of them about the words.
 */
const COPY: GeoGraphCopy = {
  dynamics: { impact: "impact", flow: "flow", game: "game" },
  groups: {
    entities: "entities",
    "entities/nations": "entities/nations",
    "entities/points": "entities/points",
    "entities/project": "entities/project",
    "entities/blocs": "entities/blocs",
    resolution: "resolution",
    structure: "structure",
    logic: "logic",
    dynamics: "dynamics",
    coupling: "coupling",
    output: "output",
  },
  nodes: {
    regionGroup: (a) => `${a.region} · ${a.count}`,
    nations: (a) => `nations · ${a.count}`,
    pointKind: (a) => `${a.kind} · ${a.count} (${a.level})`,
    projectLevel: (a) => `project ${a.level} · ${a.count}`,
    entities: "entities",
    blocs: (a) => `blocs · ${a.count}`,
    world: "world",
    rungPlaces: (a) => `${a.level} places`,
    inStructureAt: (a) => `structure · ${a.level} · ${a.count}`,
    coverage: "coverage",
    census: "census",
    router: "router",
    stage: (a) => `${a.dynamics} · ${a.level}`,
    couple: (a) => `${a.quantity} · ${a.level}`,
    coupleAcross: (a) => `${a.quantity} · ${a.from} → ${a.to}`,
    map: "map",
  },
  routerCase: (a) => `${a.dynamics} at ${a.level}`,
  rungs: Object.fromEntries(GEO_LEVELS.map((l) => [l, l])) as GeoGraphCopy["rungs"],
  pointKinds: { port: "port", chokepoint: "chokepoint", facility: "facility", mine: "mine" },
  quantities: Object.fromEntries(GEO_QUANTITIES.map((q) => [q, q])) as GeoGraphCopy["quantities"],
  levels: {
    blocHint: "bloc-hint",
    stagedHint: "staged-hint",
    unstagedHint: (a) => `unstaged-hint:${a.level}`,
  },
};

const FACTS_COPY: GeoFactsCopy = {
  scenario: "«scenario»",
  scenarioBaseline: "«baseline»",
  source: "«source»",
  sharedStack: "«sharedStack»",
  dynamics: "«dynamics»",
  dynamicsNone: "«none»",
  dynamicsLabel: (id) => `«dyn:${id}»`,
  model: "«model»",
  modelUnset: "«unset»",
  horizon: "«horizon»",
  horizonMonths: (count) => `«${count}mo»`,
  elasticity: "«elasticity»",
  complementarity: "«lambda»",
  simulated: "«simulated»",
  simulatedValue: (a) => `«t+${a.periods}${a.period}»`,
  stageAdvancing: (a) => `«advancing:${a.level}»`,
  run: "«run»",
  status: "«status»",
  statusValue: (status) => `«status:${status}»`,
};

const READOUTS_COPY: GeoReadoutsCopy = {
  deltaGdp: "«deltaGdp»",
  routes: "«routes»",
  affected: "«affected»",
  warnings: "«warnings»",
};

/**
 * The SERIES' sentinel words. Every quantity and every value grade is worded as itself, so the
 * provenance assertions below check that the grade travelled to that surface rather than checking the
 * English the catalog happens to hold — which would pass for a build that ignored the bag entirely.
 */
const SERIES_COPY: GeoSeriesCopy = {
  quality: {
    observed: "«measured»",
    estimated: "«estimated»",
    interpolated: "«interpolated»",
    forecast: "«forecast»",
    simulated: "«simulated»",
    missing: "«missing»",
    mixed: "«mixed»",
  },
  quantities: {
    inflow: "«q:inflow»",
    outflow: "«q:outflow»",
    stock: "«q:stock»",
    withheld: "«q:withheld»",
    output: "«q:output»",
    finalDemand: "«q:finalDemand»",
    effort: "«q:effort»",
    stake: "«q:stake»",
  },
  latestRun: "«latestRun»",
  readout: (a) => `«${a.stat}» ${a.label} · ${a.quality}`,
  seriesName: (a) => `${a.label} · ${a.quality}`,
};

/**
 * What `GeoStudio.tsx` does with a runtime reason CODE, in one line.
 *
 * The trial state that reaches `geoDefinitionFacts` carries resolved strings — the runtime emits
 * `{ code, …args }` and the render site words it (`app.geo.simulation.stage.*`). Wording the code as
 * itself here keeps the assertions about WHICH state a stage is in.
 */
function stageStates(stages: readonly GeoStageStatus[]) {
  return stages.map((s) => ({
    id: s.id,
    label: s.label,
    level: s.level,
    executing: s.executing,
    reason: `«${s.reason.code}»`,
  }));
}

// ── Fixtures: a small project that carries REAL-SHAPED data ─────────────────────────────────────────
//
// Bilateral crude flows between three countries plus per-entity attributes, exactly the shape a geo
// project's `.dataset` files have. Nothing here is synthesised inside the code under test.

function dataset(entityKind: DatasetData["entityKind"], units: string): DatasetData {
  return {
    units,
    entityKind,
    temporalResolution: "none",
    provenance: { source: "test fixture" },
    observations: [],
  };
}

function values(
  rows: Record<string, number>,
  quality: ValueQuality = "observed",
): Map<string, EntityValue> {
  return new Map(Object.entries(rows).map(([entity, value]) => [entity, { value, quality }]));
}

function source(
  over: Partial<GeoNetworkSource> & Pick<GeoNetworkSource, "path" | "name" | "units" | "values">,
): GeoNetworkSource {
  return { dataset: null, loading: false, ...over };
}

/** A `route`-kind dataset: `"ORIGIN>DEST"` observations, which are directed edges and nothing else. */
const FLOWS = source({
  path: "layers/energy/crude-flows.geolayer.tsx",
  name: "crude-flows",
  units: "mb/d",
  ratePeriod: "day",
  dataset: dataset("route", "mb/d"),
  values: values({ "US>CN": 2, "CN>DE": 1, "DE>US": 1 }),
});

/** A per-entity dataset that DECLARES what it is in the model. Nothing infers this. */
const FINAL_DEMAND = source({
  path: "layers/energy/final-demand.geolayer.tsx",
  name: "final-demand",
  units: "mb/d",
  role: "final-demand",
  dataset: dataset("country", "mb/d"),
  values: values({ US: 4, CN: 3, DE: 1.5 }),
});

const STAKES = source({
  path: "layers/policy/stakes.geolayer.tsx",
  name: "stakes",
  units: "index",
  role: "stake",
  dataset: dataset("country", "index"),
  values: values({ US: 0.3, CN: 0.25, DE: 0.2 }),
});

/** An ordinary measured layer: drawn, and — because it declares no role — no part of any model. */
const PRODUCTION = source({
  path: "layers/energy/oil-production.geolayer.tsx",
  name: "oil-production",
  units: "mb/d",
  dataset: dataset("country", "mb/d"),
  values: values({ US: 12.9, CN: 4.1, DE: 0.04 }),
});

const DAY = GEO_RATE_PERIODS.day!;

function simulationOf(
  sources: readonly GeoNetworkSource[],
  dynamics: Array<"flow" | "impact" | "game">,
  complementarity = 0.1,
) {
  const build = geoNetworkFromSources(sources);
  return {
    build,
    sim: new GeoTrialSimulation({
      graph: {
        levels: ["nation"],
        dynamics,
        countries: ["US", "CN", "DE"],
        copy: COPY,
        ...(build.network ? { solver: { network: build.network, game: { complementarity } } } : {}),
      },
      period: build.period,
    }),
  };
}

// ── The structure a trial simulates over ────────────────────────────────────────────────────────────

describe("the structure comes from what a project DECLARES", () => {
  it("reads a route dataset as edges and a role-declaring dataset as node attributes", () => {
    const { network, period, notes } = geoNetworkFromSources([FLOWS, FINAL_DEMAND, STAKES]);
    expect(network).toBeTruthy();
    expect(network!.unit).toBe("mb/d");
    expect(network!.edges).toHaveLength(3);
    expect(network!.nodes.map((n) => n.id).sort()).toEqual(["nation:CN", "nation:DE", "nation:US"]);
    expect(network!.nodes.find((n) => n.id === "nation:US")!.finalDemand).toBe(4);
    expect(network!.nodes.find((n) => n.id === "nation:US")!.stake).toBe(0.3);
    expect(period).toEqual(DAY);
    // Asserted on the CODE + its arguments, not on a rendered sentence: the wording lives in the
    // catalog now, and a copy edit in any of three locales must not fail a structural test.
    expect(notes).toContainEqual({
      code: "flowsFrom",
      args: { sources: "crude-flows", unit: "mb/d" },
    });
  });

  it("CONTROL: an undeclared per-entity dataset takes NO part in the model", () => {
    // The bug this replaces treated every non-route layer as a node `stock`, so an inflation series in
    // % YoY and a GDP figure in USD bn were summed into a ledger denominated in barrels. A dataset's role
    // in a model is a statement its author makes, never something inferred from its shape.
    const { network } = geoNetworkFromSources([FLOWS, PRODUCTION]);
    expect(network!.nodes.every((n) => n.stock === undefined)).toBe(true);
    expect(network!.nodes.every((n) => n.finalDemand === undefined)).toBe(true);
  });

  it("rejects a declared attribute denominated in the wrong unit, and says so", () => {
    const wrong = source({ ...FINAL_DEMAND, path: "x.geolayer.tsx", name: "gdp", units: "USD bn" });
    const { network, notes } = geoNetworkFromSources([FLOWS, wrong]);
    expect(network!.nodes.every((n) => n.finalDemand === undefined)).toBe(true);
    expect(
      notes.some(
        (n) =>
          n.code === "roleUnitMismatch" &&
          n.args.source === "gdp" &&
          n.args.units === "USD bn",
      ),
    ).toBe(true);
  });

  it("builds NO network at all from a project with no bilateral flows", () => {
    // The ordinary case for most geo projects, and not an error: the trial has a map and no structure.
    const { network, notes } = geoNetworkFromSources([PRODUCTION]);
    expect(network).toBeNull();
    expect(notes.map((n) => n.code)).toContain("noFlows");
  });
});

// ── A selection of places at ANY scale ──────────────────────────────────────────────────────────────

describe("the rung a trial computes at is a DATA question, not a code one", () => {
  // Three buildings on a site, with metered heat between them. Nothing about these entities exists in
  // `@commandagi/app-geoeconomics`, and no code below knows they are buildings — the datasets say so.
  const SITE_FLOWS = source({
    path: "layers/site/heat-transfer.geolayer.tsx",
    name: "heat-transfer",
    units: "kW",
    ratePeriod: "hour",
    entityLevel: "firm",
    dataset: dataset("route", "kW"),
    values: values({ "bldg-a>bldg-b": 40, "bldg-b>bldg-c": 25, "bldg-c>bldg-a": 15 }),
  });
  const SITE_DEMAND = source({
    path: "layers/site/heat-demand.geolayer.tsx",
    name: "heat-demand",
    units: "kW",
    role: "final-demand",
    entityLevel: "firm",
    dataset: dataset("facility", "kW"),
    values: values({ "bldg-a": 60, "bldg-b": 45, "bldg-c": 30 }),
  });

  it("stages places the bundled world has never heard of, at the rung their data declares", () => {
    const build = geoNetworkFromSources([SITE_FLOWS, SITE_DEMAND]);
    expect(build.level).toBe("firm");
    expect(build.members.map((m) => m.entity).sort()).toEqual(["bldg-a", "bldg-b", "bldg-c"]);
    expect(build.network!.nodes.map((n) => n.id).sort()).toEqual([
      "firm:bldg-a",
      "firm:bldg-b",
      "firm:bldg-c",
    ]);
  });

  it("advances them, with the dynamics governing THEIR rung rather than the national one", () => {
    const build = geoNetworkFromSources([SITE_FLOWS, SITE_DEMAND]);
    const sim = new GeoTrialSimulation({
      graph: {
        // The map is still drawing nations; the computation is not about nations. Two different choices.
        levels: ["nation"],
        dynamics: ["flow", "impact"],
        members: build.members,
        dynamicsLevel: build.level!,
        copy: COPY,
        solver: { network: build.network! },
      },
      period: build.period,
    });
    expect(sim.plan.stages.map((s) => s.level)).toEqual(["firm", "firm"]);
    sim.advance(4);
    const frame = sim.frame();
    expect(frame.stages.every((s) => s.executing)).toBe(true);
    const inflow = frame.signals.find((s) => s.id === "flow@firm:inflow")!;
    expect(inflow.values["firm:bldg-b"]).toBeCloseTo(40, 9);
    // And the requirements calculation runs over the same three buildings.
    expect(
      Object.keys(frame.signals.find((s) => s.id === "impact@firm:output")!.values),
    ).toHaveLength(3);
  });

  it("CONTROL: an unplaceable entity whose dataset declares no rung is DROPPED, not guessed at", () => {
    const undeclared = source({ ...SITE_FLOWS, entityLevel: undefined });
    const build = geoNetworkFromSources([undeclared]);
    expect(build.network).toBeNull();
    expect(build.notes.map((n) => n.code)).toContain("noEdges");
  });
});

// ── A trial advances ────────────────────────────────────────────────────────────────────────────────

describe("a trial ADVANCES and produces observations", () => {
  it("moves its numbers when it is stepped, and does not before", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow"]);
    const before = sim.frame();
    const inflow = (frame: ReturnType<typeof sim.frame>) =>
      frame.signals.find((s) => s.quantity === "inflow")!.values["nation:US"]!;
    const stock = (frame: ReturnType<typeof sim.frame>) =>
      frame.signals.find((s) => s.quantity === "stock")!.values["nation:US"]!;
    // Step 0: nothing has moved (the position is where it was declared), and the rates are the declared ones —
    // the one engine reports the flows as they stand at t0 rather than zeros, which a supply loss would read as 100%.
    expect(stock(before)).toBe(0);
    expect(inflow(before)).toBeCloseTo(1, 12);
    expect(before.periods).toBe(0);

    sim.advance(10);
    const after = sim.frame();
    // US receives 1 mb/d from DE. The rate leaves the solver in the network's own rate unit, so this is
    // the declared rate rather than a per-second number wearing a per-day label.
    expect(inflow(after)).toBeCloseTo(1, 12);
    expect(after.periods).toBe(10);
    // Its POSITION is the integral: ten days of +1 in and −2 out.
    const position = after.signals.find((s) => s.quantity === "stock")!.values["nation:US"]!;
    expect(position).toBeCloseTo(-10, 9);
  });

  it("keeps advancing rather than restarting — the clock belongs to the trial", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow"]);
    sim.advance(5);
    sim.advance(5);
    expect(sim.frame().periods).toBe(10);
  });

  it("runs all three dynamics, in the graph's own order", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow", "impact", "game"]);
    expect(sim.order()).toEqual(["flow@nation", "impact@nation", "game@nation"]);
    sim.advance(20);
    expect(sim.frame().stages.every((s) => s.executing)).toBe(true);
  });
});

describe("a signal is traceable to the solver that produced it", () => {
  it("names the stage and carries that solver's own semantics on every signal", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow", "impact", "game"]);
    sim.advance(20);
    const byStage = new Map(sim.frame().signals.map((s) => [s.id, s]));

    expect(byStage.get("flow@nation:inflow")!.semantics).toBe("structural-accounting-identity");
    expect(byStage.get("impact@nation:output")!.semantics).toBe("structural-leontief-requirements");
    expect(byStage.get("game@nation:effort")!.semantics).toBe(
      "structural-equilibrium-of-declared-payoffs",
    );
    // Not one of them claims to be a forecast or a measurement.
    for (const signal of sim.frame().signals) expect(signal.semantics).toMatch(/^structural-/);
  });

  it("carries that attribution all the way onto the series a surface draws", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["impact"]);
    sim.advance(20);
    const output = simulatedSeries(sim.frame(), SERIES_COPY).find(
      (s) => s.id === "impact@nation:output",
    )!;
    // The stage's own name, whatever it is called — the words come from the copy bag now, so this
    // asserts that the attribution is CARRIED rather than asserting the catalog a second time.
    expect(output.origin).toContain(COPY.nodes.stage({ dynamics: "impact", level: "nation" }));
    expect(output.origin).toContain("structural-leontief-requirements");
    // Member ids become entity ids exactly once, so a simulated value lands on the polygon a measured
    // value would land on.
    expect([...output.values.keys()].sort()).toEqual(["CN", "DE", "US"]);
    expect(output.values.get("US")).toBeGreaterThan(0);
  });

  it("marks exactly one headline quantity per stage — a choropleth draws one value", () => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow", "impact", "game"]);
    sim.advance(5);
    const byStage = new Map<string, number>();
    for (const s of sim.frame().signals)
      if (s.headline) byStage.set(s.stageId, (byStage.get(s.stageId) ?? 0) + 1);
    expect([...byStage.values()]).toEqual([1, 1, 1]);
  });
});

// ── The honest state ────────────────────────────────────────────────────────────────────────────────

describe("a dynamic with no data reports NOT-EXECUTING rather than producing zeros", () => {
  it("reports every stage as declared-not-executing when the project has no flows", () => {
    const { sim } = simulationOf([PRODUCTION], ["flow", "impact", "game"]);
    sim.advance(10);
    const frame = sim.frame();
    expect(frame.stages).toHaveLength(3);
    expect(frame.stages.every((s) => !s.executing)).toBe(true);
    // A CODE, not a sentence: `app.geo.simulation.stage.*` is worded at the render site, and asserting
    // the assembled English here would tie a state check to a copy edit.
    for (const stage of frame.stages) expect(stage.reason.code).toBe("noStageParams");
    // The load-bearing half: NO signals. A stage that reported "not executing" and still emitted a world
    // of exactly-zero values would be read as a finding.
    expect(frame.signals).toEqual([]);
  });

  it("names the missing input per dynamic when the flows exist and the attributes do not", () => {
    // Flows and nothing else: the ledger has work to do, the requirements calculation and the game do not.
    const { sim, build } = simulationOf([FLOWS], ["flow", "impact", "game"]);
    sim.advance(10);
    const frame = sim.frame();
    expect(frame.stages.filter((s) => s.executing).map((s) => s.id)).toEqual(["flow@nation"]);
    for (const id of ["impact@nation", "game@nation"]) {
      // The structure REACHED the stage and holds nothing it reads — a different fact from "no
      // structure at all", and the two have different codes so the two sentences cannot merge.
      expect(frame.stages.find((s) => s.id === id)!.reason).toEqual({
        code: "nothingToDo",
        solver: id.slice(0, id.indexOf("@")),
      });
    }
    // And no `impact:*` or `game:*` signal exists at all — not a zero-valued one.
    expect(frame.signals.every((s) => s.stageId === "flow@nation")).toBe(true);
    expect(build.notes.map((n) => n.code)).toContain("noFinalDemand");
    expect(build.notes.map((n) => n.code)).toContain("noStakes");
  });

  it("says so in the CAPTION too, not only in the Graph pane", () => {
    const { sim } = simulationOf([PRODUCTION], ["flow", "impact"]);
    const trial = StudioTrial.parse({
      id: "t",
      params: { dynamics: ["flow", "impact"] },
      state: {
        sim: {
          periods: 0,
          periodLabel: "period",
          stages: stageStates(sim.frame().stages),
          series: [],
        },
      },
    });
    // A CODE and its count, not a sentence: the caption's wording is `GeoStudio.tsx`'s, from
    // `app.geo.studio.caption.*`, and asserting the assembled English here would tie this state check to
    // a copy edit while proving nothing about the state.
    expect(geoCaptionMeta(trial, FMT)).toEqual({
      code: "declaredNotExecuting",
      args: { count: 2 },
    });
    // …and the reason is in the trial's own definition facts, per stage.
    const facts = geoDefinitionFacts(trial, FACTS_COPY);
    expect(
      facts.find((f) => f.label === COPY.nodes.stage({ dynamics: "flow", level: "nation" }))?.value,
    ).toBe("«noStageParams»");
  });
});

// ── Provenance, at every surface ────────────────────────────────────────────────────────────────────

describe("simulated and measured stay distinguishable at every surface", () => {
  const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow", "impact"]);
  sim.advance(20);
  const frame = sim.frame();
  const simulated = simulatedSeries(frame, SERIES_COPY);
  const measured = measuredSeries(
    [
      { ...PRODUCTION, legend: { quality: "observed" } },
      { ...FINAL_DEMAND, legend: { quality: "observed" } },
    ],
    SERIES_COPY,
  );

  it("labels the LEGEND of a simulated layer as simulated, and a measured one as observed", () => {
    const layer = geoSeriesLayer(simulated[0]!, SERIES_COPY);
    expect(layer.legend.quality).toBe("simulated");
    // Every mark inherits it, which is how the map and the table are correct without knowing about this.
    expect([...layer.values.values()].every((v) => v.quality === "simulated")).toBe(true);
  });

  it("names the provenance in the COLUMN HEADING a table and a chart read", () => {
    expect(geoSeriesLayer(simulated[0]!, SERIES_COPY).name).toContain(
      SERIES_COPY.quality.simulated,
    );
  });

  it("says which it is on every READOUT, in words", () => {
    for (const readout of seriesReadouts(summarizeAll(simulated, SERIES_COPY)))
      expect(readout.label).toContain(SERIES_COPY.quality.simulated);
    for (const readout of seriesReadouts(summarizeAll(measured, SERIES_COPY)))
      expect(readout.label).toContain(SERIES_COPY.quality.observed);
  });

  it("never merges the two into one COMPARE row, even for the same underlying quantity", () => {
    // The precise failure this namespacing exists to prevent: `compareMatrix` keys its rows on the readout
    // id, so a simulated final demand and the measured table it was built from would otherwise land on one
    // row and be read as the same quantity for different trials.
    const state = {
      sim: {
        periods: frame.periods,
        periodLabel: frame.periodLabel,
        stages: stageStates(frame.stages),
        series: summarizeAll(simulated, SERIES_COPY),
      },
      measured: summarizeAll(measured, SERIES_COPY),
    };
    const trial = StudioTrial.parse({ id: "t", params: {}, state });
    const matrix = compareMatrix([trial], (t) => geoReadouts(t, FMT, READOUTS_COPY));
    const simRows = matrix.rows.filter((r) => r.id.startsWith("sim:"));
    const dataRows = matrix.rows.filter((r) => r.id.startsWith("data:"));
    expect(simRows.length).toBeGreaterThan(0);
    expect(dataRows.length).toBeGreaterThan(0);
    // No id collides across provenances, so no row can carry both kinds.
    expect(new Set(matrix.rows.map((r) => r.id)).size).toBe(matrix.rows.length);
    // Every row says which KIND of number it is, in words, at the end of its label. The grades are the
    // sentinel ones, so this asserts the grade reached the label rather than asserting the catalog.
    const grades = Object.values(SERIES_COPY.quality);
    for (const row of matrix.rows)
      expect(grades.some((grade) => row.label.endsWith(grade))).toBe(true);
  });

  it("keeps a BATCH RUN's aggregates on their own PROVENANCE-NAMESPACED id and label", () => {
    // A `.simulation` file's ΔGDP is model output. It sat in the readouts as a bare "ΔGDP" beside data.
    // The "· modelled" is in `app.geo.studio.readouts.deltaGdp` now, so what is checkable here is that
    // this readout takes the run's own label rather than a series one, under the `sim:run:` id.
    const trial = StudioTrial.parse({ id: "t", params: {}, state: { deltaGdpPct: -1.8 } });
    const readout = geoReadouts(trial, FMT, READOUTS_COPY).find(
      (r) => r.id === "sim:run:delta-gdp",
    )!;
    expect(readout.label).toBe(READOUTS_COPY.deltaGdp);
    expect(readout.value).toBe("-1.80%");
  });

  it("calls a run-derived layer simulated wherever it is stored", () => {
    // Where a number is kept says nothing about what kind of number it is: the virtual "Scenario impact"
    // layer lives in the layer stack and is model output.
    const impact = measuredSeries(
      [
        {
          path: "__impact__",
          name: "Scenario impact",
          units: "% Δ",
          values: values({ US: -3 }, "simulated"),
          legend: { quality: "simulated" },
          loading: false,
        },
      ],
      SERIES_COPY,
    );
    expect(impact[0]!.provenance).toBe("simulated");
    // …and it says WHERE it came from, from the copy bag rather than from a sentence built in here.
    expect(impact[0]!.origin).toBe(SERIES_COPY.latestRun);
    expect(seriesReadouts(summarizeAll(impact, SERIES_COPY))[0]!.id.startsWith("sim:")).toBe(true);
  });

  it("sums a quantity and averages a fraction, and says which it did", () => {
    // Summing a withheld fraction across forty countries is a number with no referent, and it is exactly
    // the kind of number that gets quoted.
    const summaries = summarizeAll(simulated, SERIES_COPY);
    expect(summaries.find((s) => s.id === "flow@nation:withheld")!.stat).toBe("mean");
    expect(summaries.find((s) => s.id === "flow@nation:inflow")!.stat).toBe("total");
    // …and the readout says which reduction it did, through the copy bag's own wording of it.
    expect(seriesReadouts(summaries).map((r) => r.label)).toContain(
      SERIES_COPY.readout({
        stat: "mean",
        label: SERIES_COPY.quantities.withheld,
        quality: SERIES_COPY.quality.simulated,
      }),
    );
  });
});

// ── Determinism ─────────────────────────────────────────────────────────────────────────────────────

describe("the same trial, the same steps, the same numbers", () => {
  const run = (steps: number): string => {
    const { sim } = simulationOf([FLOWS, FINAL_DEMAND, STAKES], ["flow", "impact", "game"]);
    sim.advance(steps);
    return JSON.stringify(sim.frame());
  };

  it("is byte-for-byte reproducible", () => {
    expect(run(30)).toBe(run(30));
  });

  it("CONTROL: a different number of steps is a different answer, so the equality above is not vacuous", () => {
    expect(run(30)).not.toBe(run(31));
  });
});

// ── The cohort ──────────────────────────────────────────────────────────────────────────────────────

describe("the cohort advances as one thing", () => {
  const entry = (trialId: string, dynamics: Array<"flow" | "impact" | "game">) => {
    const build = geoNetworkFromSources([FLOWS, FINAL_DEMAND, STAKES]);
    return {
      trialId,
      input: {
        graph: {
          levels: ["nation" as const],
          dynamics,
          countries: ["US", "CN", "DE"],
          copy: COPY,
          ...(build.network
            ? { solver: { network: build.network, game: { complementarity: 0.1 } } }
            : {}),
        },
        period: build.period,
      },
    };
  };

  it("advances every trial, including a hidden one — hiding is not deleting", () => {
    const cohort = new GeoCohortSimulation();
    cohort.sync([entry("a", ["flow"]), entry("b", ["flow", "impact"])]);
    cohort.advance(8);
    const frames = cohort.frames();
    expect(frames.a!.periods).toBe(8);
    expect(frames.b!.periods).toBe(8);
    // Two trials over the same world, differing only in what runs over it — which is what the grid is for.
    expect(frames.a!.stages).toHaveLength(1);
    expect(frames.b!.stages).toHaveLength(2);
    cohort.dispose();
  });

  it("keeps a trial's clock when nothing it computes changed, and restarts it when something did", () => {
    const cohort = new GeoCohortSimulation();
    cohort.sync([entry("a", ["flow"])]);
    cohort.advance(6);
    // The same computation, re-synced: the clock survives.
    cohort.sync([entry("a", ["flow"])]);
    expect(cohort.frames().a!.periods).toBe(6);
    // A different computation is a different trial: it starts at t₀ rather than inheriting a clock that
    // was measuring something else.
    cohort.sync([entry("a", ["flow", "impact"])]);
    expect(cohort.frames().a!.periods).toBe(0);
    cohort.dispose();
  });

  it("drops a trial that left the bench", () => {
    const cohort = new GeoCohortSimulation();
    cohort.sync([entry("a", ["flow"]), entry("b", ["flow"])]);
    cohort.sync([entry("a", ["flow"])]);
    expect(Object.keys(cohort.frames())).toEqual(["a"]);
    cohort.dispose();
  });

  it("fingerprints a computation, not a presentation", () => {
    expect(geoTrialSignature(entry("a", ["flow"]).input)).toBe(
      geoTrialSignature(entry("b", ["flow"]).input),
    );
    expect(geoTrialSignature(entry("a", ["flow"]).input)).not.toBe(
      geoTrialSignature(entry("a", ["game"]).input),
    );
  });
});
