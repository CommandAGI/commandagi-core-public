/**
 * **The geo stage graph has internal structure, and the structure is geo's own.**
 *
 * The bug this suite exists to keep dead is not a crash. It is a graph that COMPILES and says nothing: one
 * group holding every country and every chokepoint in one flat list, N resolution nodes, a chain of at most
 * three solvers, all pinned to a single rung chosen in TypeScript. Everything below therefore asserts the
 * COMPILED PLAN — which stages exist, which rung each governs, which couplings survive compilation, and
 * what the population operators actually derived — because those are the only facts a reader of the
 * document could otherwise not check.
 *
 * Two failure modes are silent and each gets a MUST-FAIL CONTROL beside its positive claim:
 *   • a coupling dropped as `mixed-scale` (which already bit this file once): the picture shows a coupled
 *     multi-stage model and the simulation moves nothing between the stages;
 *   • a cross-rung flow quietly deleted by narrowing a network to one rung: the ledger still balances,
 *     because the flow is gone from both sides.
 */
import { describe, expect, it } from "vitest";
import {
  ECONOMIC_SCALES,
  STAGE_REGISTRY,
  stagePlan,
  type Bundle,
} from "@commandagi/document/stage";
import { evaluateGraph, type GraphNode } from "@commandagi/document/graph";
import { GeoTrialSimulation } from "../simulation";
import { COUNTRIES, POINTS } from "../world";
import {
  GEO_BLOC_FAMILIES,
  GEO_DYNAMICS_ARE_SOLVED,
  GEO_DYNAMICS_OPTIONS,
  GEO_LEVELS,
  GEO_POINT_LEVELS,
  GEO_QUANTITIES,
  GEO_SOLVER_KINDS,
  exchangedQuantities,
  geoBlocKey,
  geoBlocNetwork,
  geoNetworkAtLevel,
  geoStageGraph as buildGeoStageGraph,
  isStaged,
  stagedLevels,
  type GeoGraphCopy,
  type GeoGraphOptions,
} from "../stageGraph";
import { geoMemberIdOf } from "../rungs";
import type { GeoFlowNetwork, GeoSolverParams } from "../flowNetwork";

/**
 * SENTINEL COPY — every word is the ID it words.
 *
 * The builder no longer holds any English: a rung, a family, a point kind and a coupled quantity are
 * document VALUES, and how each is said comes from the caller (`GeoGraphCopy`, resolved in
 * `GeoStudio.tsx` from `app.geo.stageGraph.*`). Wording each id as itself keeps every assertion in this
 * file about STRUCTURE — which rung a node names, how many members it holds — rather than about copy,
 * which would pass for a build that ignored the bag and break on a wording edit that broke nothing.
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

/** The builder under test, with the sentinel copy applied — every call site below reads unchanged. */
const geoStageGraph = (opts: Omit<GeoGraphOptions, "copy"> = {}) =>
  buildGeoStageGraph({ ...opts, copy: COPY });

const plan = (opts: Parameters<typeof geoStageGraph>[0]) => stagePlan(geoStageGraph(opts), {});

/** The bundle a named node put on its `out` port — how a test reads what a population operator derived. */
function bundleAt(opts: Parameters<typeof geoStageGraph>[0], nodeId: string): Bundle {
  const graph = geoStageGraph(opts);
  const { outputs, errors } = evaluateGraph(graph, STAGE_REGISTRY, {});
  expect(errors[nodeId]).toBeUndefined();
  return outputs[nodeId]?.out as Bundle;
}

function groupsOf(opts: Parameters<typeof geoStageGraph>[0]): GraphNode[] {
  return Object.values(geoStageGraph(opts).nodes).filter((n) => n.type === "group");
}

// ── The ladder, and the kinds of thing on it ────────────────────────────────────────────────────────

describe("geo's economic ladder", () => {
  it("routes to rungs of the ECONOMIC ladder, never the physical one", () => {
    // A firm is not "finer than" an organ in any sense that means anything. If a geo level ever leaked
    // onto the physical ladder, the at-most policy would start comparing incommensurable rungs.
    for (const level of GEO_LEVELS) expect(ECONOMIC_SCALES as readonly string[]).toContain(level);
  });

  it("resolves countries at national scale without touching their border geometry", () => {
    // Every country member carries BOTH a national account (economic ladder) and a border mesh
    // (physical). Asking for "no finer than nation" must select the account and have no opinion at all
    // about the mesh — this is the cross-ladder guard, exercised through the real graph.
    const p = plan({ levels: ["nation"], countries: ["US", "CN", "DE"] });
    expect(Object.entries(p.errors)).toEqual([]);
    const tap = p.outputs[0];
    expect(tap).toBeTruthy();
    const nations = tap!.members.filter((m) => m.id.startsWith("nation:"));
    expect(nations.length).toBe(3);
    for (const m of nations) expect(m.representation.level).toBe("nation");
  });

  it("says which rungs are staged, DERIVED from the bundled world rather than listed", () => {
    // The ladder is real; the data behind its lower rungs is not. An agency layer that silently resolved
    // to nothing would read as "there are no agencies", which is a different and false statement.
    expect(stagedLevels()).toEqual(["bloc", "nation", "region", "firm"]);
    // CONTROL: the rungs with no bundled source stay unstaged. If this ever passes for everything, the
    // function has stopped being derived from the data and started asserting the ladder.
    for (const level of ["agency", "household", "individual"] as const)
      expect(isStaged(level)).toBe(false);
  });

  it("puts an establishment at `firm` and infrastructure at `region` — one table, three modules", () => {
    // A fab and a mine are ESTABLISHMENTS: one site, one operator, one production decision. A port and a
    // strait are not. Staging all four at `region` (which shipped) put a fab and the Strait of Hormuz in
    // one population, so a trial whose dynamics were over establishments got a strait in the set.
    const tap = plan({ levels: ["firm", "region"] }).outputs[0]!;
    const ids = new Set(tap.members.map((m) => m.id));
    expect(ids.has("firm:fab-tsmc-hsinchu")).toBe(true);
    expect(ids.has("firm:mine-baotou")).toBe(true);
    expect(ids.has("region:cp-hormuz")).toBe(true);
    // CONTROL: the member the OLD table would have declared does not exist. A publication keyed
    // `region:fab-…` would land on nothing, and nothing anywhere would report it.
    expect(ids.has("region:fab-tsmc-hsinchu")).toBe(false);
    // …and the entity→member map agrees, which is the whole reason the table moved to one module.
    expect(geoMemberIdOf("fab-tsmc-hsinchu")).toBe("firm:fab-tsmc-hsinchu");
    expect(geoMemberIdOf("cp-hormuz")).toBe("region:cp-hormuz");
    expect(geoMemberIdOf("US")).toBe("nation:US");
  });
});

// ── The places, as structure rather than a lump ─────────────────────────────────────────────────────

describe("entities are grouped by WHAT THEY ARE, not gathered into one list", () => {
  it("declares one group per world region and one per kind of point, and no group holds everything", () => {
    const groups = groupsOf({ levels: ["nation", "region", "firm"] });
    const declaring = groups.filter((g) =>
      Array.isArray((g.inputs as { members?: unknown[] }).members),
    );
    const counts = declaring.map(
      (g) => ((g.inputs as { members: unknown[] }).members ?? []).length,
    );
    const total = counts.reduce((a, b) => a + b, 0);

    const regions = new Set(COUNTRIES.map((c) => c.region));
    // One group per world region…
    for (const region of regions)
      expect(groups.some((g) => g.id === `group_region_${geoBlocKey(region)}`)).toBe(true);
    // …and one per kind of point.
    for (const kind of new Set(POINTS.map((p) => p.kind)))
      expect(groups.some((g) => g.id === `group_${kind}`)).toBe(true);
    // Every bundled place is declared exactly once, across those groups and no others.
    expect(total).toBe(COUNTRIES.length + POINTS.length);
    // CONTROL — the whole point of the change: no single group holds the lot. The largest world region is
    // a fraction of the world, which is the difference between "Entities · 63" and a document that says
    // what is in it.
    expect(Math.max(...counts)).toBeLessThan(total);
  });

  it("labels every group with its own count, so the dock reads as a census", () => {
    const groups = groupsOf({ levels: ["nation"] });
    for (const kind of new Set(POINTS.map((p) => p.kind))) {
      const node = groups.find((g) => g.id === `group_${kind}`)!;
      const n = POINTS.filter((p) => p.kind === kind).length;
      expect(node.label).toContain(`· ${n}`);
      expect(node.label).toContain(GEO_POINT_LEVELS[kind]);
    }
  });

  it("stages a project's own places at the rung their data declares, in a group of their own", () => {
    const members = [
      { entity: "bldg-a", name: "Building A", level: "firm" as const },
      { entity: "bldg-b", name: "Building B", level: "firm" as const },
      { entity: "hh-1", name: "Household 1", level: "household" as const },
    ];
    const groups = groupsOf({ levels: ["firm", "household"], members });
    expect(
      (groups.find((g) => g.id === "group_declared_firm")!.inputs as { members: unknown[] })
        .members,
    ).toHaveLength(2);
    expect(
      (groups.find((g) => g.id === "group_declared_household")!.inputs as { members: unknown[] })
        .members,
    ).toHaveLength(1);
  });
});

// ── The bloc rung: a derived population with real lineage ───────────────────────────────────────────

describe("the `bloc` rung is AGGREGATED from a declaration the data already carries", () => {
  it("derives one bloc per world region and records the nations it was built from", () => {
    const bundle = bundleAt(
      { levels: ["nation", "bloc"], countries: ["US", "CN", "DE"] },
      "agg_blocs",
    );
    const byId = new Map(bundle.members.map((m) => [m.id, m]));
    expect([...byId.keys()].sort()).toEqual(["bloc:americas", "bloc:asia", "bloc:europe"]);
    // LINEAGE is the whole reason this is an `aggregate` and not a hand-built group: the parts are recorded
    // on the member, which is what makes a coarse↔fine correspondence a fact rather than a naming
    // convention.
    expect(byId.get("bloc:americas")!.lineage?.parts).toEqual(["nation:US"]);
    expect(byId.get("bloc:asia")!.lineage?.parts).toEqual(["nation:CN"]);
    expect(byId.get("bloc:europe")!.lineage?.node).toBe("agg_blocs");
    for (const m of byId.values()) expect(m.active.level).toBe("bloc");
  });

  it("CONTROL: a declared member carries NO lineage, so nothing can be linked by pretending it does", () => {
    // `aggregate` REPLACED the nations on its own branch; the nations that reach the map came the other way
    // and were declared, not derived. If a declared member ever grew a lineage, `couple` would start
    // matching pairs nobody stated.
    const bundle = bundleAt({ levels: ["nation"], countries: ["US"] }, "entities");
    const us = bundle.members.find((m) => m.id === "nation:US")!;
    expect(us.lineage).toBeUndefined();
  });

  it("both descriptions reach the map: a bloc and its nations are two rungs, not two versions", () => {
    const tap = plan({ levels: ["bloc", "nation"], countries: ["US", "CN", "DE"] }).outputs[0]!;
    const ids = new Set(tap.members.map((m) => m.id));
    expect(ids.has("bloc:europe")).toBe(true);
    expect(ids.has("nation:DE")).toBe(true);
  });
});

// ── Narrowing the structure to one rung, without losing a declared flow ─────────────────────────────

/** Crude moving from a producer, through a strait, to a consumer: a structure that spans two rungs. */
function crossRungNetwork(): GeoFlowNetwork {
  return {
    unit: "mb/d",
    nodes: [
      { id: "nation:SA", stock: 100, finalDemand: 5, stake: 0.4 },
      { id: "nation:CN", stock: 50, finalDemand: 4, stake: 0.3 },
      { id: "region:cp-hormuz", stock: 10 },
    ],
    // Deliberately UNEQUAL: with the same rate in and out, each rung's boundary account nets to exactly
    // zero and a test of "the cross-rung flow was booked, not dropped" would pass either way.
    edges: [
      { from: "nation:SA", to: "region:cp-hormuz", rate: 2 },
      { from: "region:cp-hormuz", to: "nation:CN", rate: 1.5 },
    ],
  };
}

describe("a network narrowed to one rung keeps every declared flow", () => {
  it("books the other rung's endpoint to the BOUNDARY rather than dropping the edge", () => {
    const at = geoNetworkAtLevel(crossRungNetwork(), "nation");
    expect(at.nodes.map((n) => n.id).sort()).toEqual(["nation:CN", "nation:SA"]);
    // CONTROL, and the point of the whole mechanism: both edges survive. Dropping the cross-rung ones would
    // leave a ledger that balances perfectly around trade that was declared and is not there.
    expect(at.edges).toHaveLength(2);
    expect(at.boundary).toEqual(["region:cp-hormuz"]);
  });

  it("is the identity when every node already sits at the requested rung", () => {
    const net = crossRungNetwork();
    const nations: GeoFlowNetwork = {
      ...net,
      nodes: net.nodes.filter((n) => n.id.startsWith("nation:")),
    };
    expect(geoNetworkAtLevel(nations, "nation")).toBe(nations);
  });

  it("leaves out an edge with NEITHER end at this rung — it is another rung's business", () => {
    const net: GeoFlowNetwork = {
      unit: "mb/d",
      nodes: [{ id: "nation:SA" }, { id: "region:cp-hormuz" }, { id: "region:cp-suez" }],
      edges: [
        { from: "region:cp-hormuz", to: "region:cp-suez", rate: 1 },
        { from: "nation:SA", to: "region:cp-hormuz", rate: 2 },
      ],
    };
    const at = geoNetworkAtLevel(net, "nation");
    expect(at.edges).toEqual([{ from: "nation:SA", to: "region:cp-hormuz", rate: 2 }]);
  });
});

describe("the bloc network is the national one summed over the declared partition", () => {
  const blocOf = (id: string): string | null =>
    id === "nation:SA" ? "bloc:middle-east" : id === "nation:CN" ? "bloc:asia" : null;

  it("adds the extensive quantities and merges the edges between two blocs", () => {
    const net: GeoFlowNetwork = {
      unit: "mb/d",
      nodes: [
        { id: "nation:SA", stock: 100, finalDemand: 5, totalOutput: 12 },
        { id: "nation:CN", stock: 50, finalDemand: 4, totalOutput: 9 },
      ],
      edges: [
        { from: "nation:SA", to: "nation:CN", rate: 2 },
        { from: "nation:SA", to: "nation:CN", rate: 3 },
      ],
    };
    const bloc = geoBlocNetwork(net, blocOf);
    expect(bloc.nodes.map((n) => n.id).sort()).toEqual(["bloc:asia", "bloc:middle-east"]);
    expect(bloc.nodes.find((n) => n.id === "bloc:middle-east")!.stock).toBe(100);
    expect(bloc.nodes.find((n) => n.id === "bloc:middle-east")!.totalOutput).toBe(12);
    expect(bloc.edges).toEqual([{ from: "bloc:middle-east", to: "bloc:asia", rate: 5 }]);
  });

  it("REFUSES to carry a stake or a restriction up: an index and a fraction do not add", () => {
    // This is the refusal that keeps `game` off the bloc rung. Summing two countries' dimensionless
    // marginal returns produces a number with no referent, and a fixed point of made-up payoffs looks
    // exactly like a fixed point of measured ones.
    const net: GeoFlowNetwork = {
      unit: "mb/d",
      nodes: [
        { id: "nation:SA", stake: 0.4, restriction: 0.5 },
        { id: "nation:CN", stake: 0.3, restriction: 0.1 },
      ],
      edges: [{ from: "nation:SA", to: "nation:CN", rate: 1 }],
    };
    const bloc = geoBlocNetwork(net, blocOf);
    for (const node of bloc.nodes) {
      expect(node.stake).toBeUndefined();
      expect(node.restriction).toBeUndefined();
    }
    expect(GEO_BLOC_FAMILIES).toEqual(["flow", "impact"]);
    expect(GEO_BLOC_FAMILIES).not.toContain("game");
  });

  it("makes an intra-bloc flow a self-loop rather than deleting it", () => {
    const net: GeoFlowNetwork = {
      unit: "mb/d",
      nodes: [
        { id: "nation:SA", stock: 1 },
        { id: "nation:CN", stock: 1 },
      ],
      edges: [{ from: "nation:SA", to: "nation:CN", rate: 1 }],
    };
    const bloc = geoBlocNetwork(net, () => "bloc:one");
    expect(bloc.edges).toEqual([{ from: "bloc:one", to: "bloc:one", rate: 1 }]);
  });
});

// ── What actually runs ───────────────────────────────────────────────────────────────────────────────

/** A small, real-shaped network on the member ids `geoStageGraph` declares. */
function network(): GeoFlowNetwork {
  return {
    unit: "USD bn",
    nodes: [
      { id: "nation:US", stock: 1000, finalDemand: 400, stake: 0.3 },
      { id: "nation:CN", stock: 800, finalDemand: 300, stake: 0.3 },
      { id: "nation:DE", stock: 400, finalDemand: 150, stake: 0.3 },
    ],
    edges: [
      { from: "nation:US", to: "nation:CN", rate: 2 },
      { from: "nation:CN", to: "nation:DE", rate: 1 },
      { from: "nation:DE", to: "nation:US", rate: 1 },
    ],
  };
}

function solverParams(): GeoSolverParams {
  return { network: network(), game: { complementarity: 0.1 } };
}

/** The trial as the one engine runs it (`../simulation` compiles the plan into one `.sim.json` scene). */
function runtimeFor(opts: Parameters<typeof geoStageGraph>[0]): {
  plan: ReturnType<typeof stagePlan>;
  runtime: GeoTrialSimulation;
} {
  const runtime = new GeoTrialSimulation({ graph: { ...opts, copy: COPY } });
  return { plan: runtime.plan, runtime };
}

const TRIAL: Parameters<typeof geoStageGraph>[0] = {
  levels: ["nation"],
  countries: ["US", "CN", "DE"],
};

describe("the geo stages EXECUTE rather than being declared-not-executing", () => {
  it("every family the studio offers is a system the one engine runs", () => {
    // `flow` is a `ledger`, `impact` a `leontief`, `game` a `game` of the one simulation format; a graph that
    // named a family the engine cannot run is the drift the Graph pane's cross-check exists to catch.
    expect([...GEO_SOLVER_KINDS]).toEqual(["flow", "impact", "game"]);
    expect(GEO_DYNAMICS_ARE_SOLVED).toBe(true);
  });

  it("instantiates one stage per engaged family, in the graph's own order, named for its rung", () => {
    const { plan: p, runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "impact", "game"],
      solver: solverParams(),
    });
    expect(p.stages.map((s) => s.id)).toEqual(["flow@nation", "impact@nation", "game@nation"]);
    expect(runtime.order()).toEqual(["flow@nation", "impact@nation", "game@nation"]);
    expect(runtime.declaredNotExecuting()).toEqual([]);
  });

  it("orders shock propagation before strategic response", () => {
    // An agent best-responds to the shock it has already absorbed. Reversing these is a different model,
    // and a flat "which solvers are on" table could not have said which one you meant.
    const p = plan({ levels: ["nation"], dynamics: ["impact", "game"] });
    const impact = p.stages.findIndex((s) => s.solver === "impact");
    const game = p.stages.findIndex((s) => s.solver === "game");
    expect(impact).toBeGreaterThanOrEqual(0);
    expect(game).toBeGreaterThan(impact);
  });

  it("is a map and not a simulation until a dynamic is engaged — and the ROUTER says so", () => {
    const p = plan({ levels: ["nation"] });
    expect(p.stages).toEqual([]);
    expect(p.couplings).toEqual([]);
    expect(p.outputs.length).toBe(1);
    // The stages are PRESENT and switched off, which is a thing a reader can see and question. A builder
    // that simply did not instantiate them leaves a document that cannot show what it is not doing.
    const decision = p.routing.find((r) => r.node === "router")!;
    expect(decision.on).toEqual([]);
    expect(decision.off).toEqual(
      expect.arrayContaining(["flow@nation", "impact@nation", "game@nation"]),
    );
    for (const c of decision.cases) expect(c.matched).toBe(false);
  });

  it("every offered dynamic actually adds a stage", () => {
    // A control offering a value the graph builder ignores is a control that lies.
    for (const option of GEO_DYNAMICS_OPTIONS) {
      const p = plan({ levels: ["nation"], dynamics: [option.value] });
      expect(
        p.stages.map((s) => s.solver),
        `${option.value} routed to nothing`,
      ).toContain(option.value);
    }
  });

  it("compiles every rung combination without an unsatisfiable route", () => {
    const p = plan({ levels: [...GEO_LEVELS], dynamics: GEO_DYNAMICS_OPTIONS.map((o) => o.value) });
    // An unstaged rung must resolve to an EMPTY selection, not to an error — nothing declared a member
    // there, so there is nothing unsatisfiable about it. The error case is asking for a rung a member
    // claims and cannot produce, which is covered in the stage-graph suite.
    expect(Object.entries(p.errors)).toEqual([]);
    expect(p.outputs.length).toBe(1);
  });

  it("a trial that declared no structure is declared-not-executing, not silently empty", () => {
    // The honest state for a shock-propagation stage that was handed nothing to propagate through. There
    // is deliberately no synthesised fallback network.
    const { runtime } = runtimeFor({ ...TRIAL, dynamics: ["flow", "impact", "game"] });
    expect(runtime.order()).toEqual([]);
    expect(runtime.declaredNotExecuting().map((s) => s.reason)).toEqual([
      "no-stage-params",
      "no-stage-params",
      "no-stage-params",
    ]);
  });

  it("distinguishes 'no payload reached me' from 'the payload had no network in it'", () => {
    const { runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "impact", "game"],
      solver: { game: { complementarity: 0.1 } },
    });
    expect(runtime.declaredNotExecuting().map((s) => s.reason)).toEqual([
      "nothing-to-do",
      "nothing-to-do",
      "nothing-to-do",
    ]);
  });

  it("declines a `game` stage with a network but no declared payoff", () => {
    // There is no default λ: a defaulted behavioural parameter would be an invented number wearing a
    // solver's authority. No declared payoff, no game — said out loud rather than assumed.
    const { runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "game"],
      solver: { network: network() },
    });
    expect(runtime.order()).toEqual(["flow@nation"]);
    expect(runtime.declaredNotExecuting()).toEqual([
      { stageId: "game@nation", solver: "game", reason: "nothing-to-do" },
    ]);
  });
});

// ── Dynamics at more than one rung ──────────────────────────────────────────────────────────────────

describe("the dynamics run at EVERY rung the trial's structure names", () => {
  const CROSS: Parameters<typeof geoStageGraph>[0] = {
    levels: ["nation", "region"],
    countries: ["SA", "CN"],
    dynamics: ["flow"],
    solver: { network: crossRungNetwork() },
  };

  it("builds a stage per rung, and NO stage is `mixed`", () => {
    // A stage governing the countries (at `nation`) and the chokepoints (at `region`) at once has no single
    // rung, and every coupling touching it would be dropped as `mixed-scale` — a picture of a coupled
    // model with nothing moving between the stages. More stages, not a wider one.
    const p = plan(CROSS);
    expect(p.stages.map((s) => s.id)).toEqual(["flow@nation", "flow@region"]);
    expect(p.stages.map((s) => s.level)).toEqual(["nation", "region"]);
    for (const s of p.stages) expect(s.level).not.toBe("mixed");
  });

  it("CONTROL: each stage governs only its own rung's places", () => {
    const p = plan(CROSS);
    const at = (id: string) => p.stages.find((s) => s.id === id)!.members.map((m) => m.id);
    expect(at("flow@nation").every((id) => id.startsWith("nation:"))).toBe(true);
    expect(at("flow@region").every((id) => id.startsWith("region:"))).toBe(true);
    expect(at("flow@nation")).toContain("nation:SA");
    expect(at("flow@region")).toContain("region:cp-hormuz");
  });

  it("hands each stage the network narrowed to its rung, and keeps the ledger exact", () => {
    const { plan: p, runtime } = runtimeFor(CROSS);
    const paramsOf = (id: string) =>
      p.stages.find((s) => s.id === id)!.params as unknown as GeoSolverParams;
    expect(
      paramsOf("flow@nation")
        .network!.nodes.map((n) => n.id)
        .sort(),
    ).toEqual(["nation:CN", "nation:SA"]);
    expect(paramsOf("flow@region").network!.nodes.map((n) => n.id)).toEqual(["region:cp-hormuz"]);

    const total0 = new Map(runtime.order().map((id) => [id, runtime.read(id, "total")!]));
    runtime.advance(20);
    for (const id of runtime.order()) {
      // Conservation is the ledger's one guarantee and it holds AT EACH RUNG independently.
      expect(Math.abs(runtime.read(id, "total")! - total0.get(id)!)).toBeLessThan(1e-9);
      // CONTROL: the boundary account carries a real balance. If the cross-rung flows had been dropped
      // instead of booked, each ledger would still balance — around trade that was declared and is not
      // there — and every one of these entries would be exactly zero.
      const ledger = (paramsOf(id).network!.boundary ?? []).map((b) => runtime.read(id, "ledger", b)!);
      expect(ledger.length).toBeGreaterThan(0);
      expect(ledger.some((v) => Math.abs(v) > 0)).toBe(true);
    }
    // …and the flow really left Saudi Arabia and arrived in China, twenty steps of it, through the strait.
    expect(runtime.read("flow@nation", "stock", "nation:SA")).toBeCloseTo(100 - 20 * 2, 9);
    expect(runtime.read("flow@nation", "stock", "nation:CN")).toBeCloseTo(50 + 20 * 1.5, 9);
  });

  it("a rung with places but nothing in the structure never engages", () => {
    // `region` is populated (ports, straits) and the national-only network names none of them, so the
    // document does not draw a region stage that would govern places no model reaches.
    const p = plan({
      ...TRIAL,
      levels: ["nation", "region"],
      dynamics: ["flow"],
      solver: solverParams(),
    });
    expect(p.stages.map((s) => s.id)).toEqual(["flow@nation"]);
  });
});

// ── The exchanges ───────────────────────────────────────────────────────────────────────────────────

describe("the stages exchange named quantities over the coupling bus", () => {
  it("declares a link only for a quantity one family PUBLISHES and another READS", () => {
    expect(exchangedQuantities(["flow", "game"])).toEqual(["restriction", "supply-loss"]);
    // CONTROL: `flow` and `impact` both READ `restriction` and neither publishes it. The version this
    // replaces drew two links here, neither of which could ever move anything.
    expect(exchangedQuantities(["flow", "impact"])).toEqual([]);
    expect(exchangedQuantities(["impact", "game"])).toEqual(["restriction"]);
    expect(exchangedQuantities(["flow"])).toEqual([]);
  });

  it("declares both exchanges and resolves both of them", () => {
    const { plan: p, runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "game"],
      solver: solverParams(),
    });
    expect(p.couplings.map((c) => c.quantity).sort()).toEqual(["restriction", "supply-loss"]);
    expect(runtime.droppedCouplings).toEqual([]);
  });

  it("CONTROL: no coupling is ever dropped as `mixed-scale`, at any rung combination", () => {
    // The failure this file already had once. A single dropped `mixed-scale` link means the Graph pane is
    // drawing a coupled model and the runtime is moving nothing between its stages.
    for (const levels of [
      ["nation"],
      ["nation", "region"],
      ["bloc", "nation"],
      [...GEO_LEVELS],
    ] as const) {
      for (const solver of [
        solverParams(),
        { network: crossRungNetwork(), game: { complementarity: 0.1 } },
      ]) {
        const { runtime } = runtimeFor({
          levels: [...levels],
          dynamics: ["flow", "impact", "game"],
          solver,
        });
        for (const dropped of runtime.droppedCouplings) {
          expect(dropped.reason, `${dropped.id} at ${levels.join("+")}`).not.toBe("mixed-scale");
        }
      }
    }
  });

  it("delivers the game's restriction to the flow ledger", () => {
    const { runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "game"],
      solver: solverParams(),
    });
    const total0 = runtime.read("flow@nation", "total")!;
    runtime.advance(20);
    expect(runtime.read("flow@nation", "withheld", "nation:US")).toBeGreaterThan(0.1);
    // The ledger stays exactly conserved while the coupling moves the restriction around.
    expect(Math.abs(runtime.read("flow@nation", "total")! - total0)).toBeLessThan(1e-9);
  });

  it("CONTROL: with no second stage there is no link, and nothing is withheld", () => {
    // The must-fail control for the coupling itself: the withheld fraction above exists only because a
    // `couple` node put the two stages in contact. Remove the counterpart and it must be exactly zero.
    const { plan: p, runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow"],
      solver: solverParams(),
    });
    expect(p.couplings).toEqual([]);
    runtime.advance(20);
    for (const n of network().nodes) expect(runtime.read("flow@nation", "withheld", n.id)).toBe(0);
  });

  it("delivers the game's restriction to the impact stage when impact is an end of the link", () => {
    const { runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["impact", "game"],
      solver: solverParams(),
    });
    const baseline = runtime.read("impact@nation", "demand", "nation:US")!;
    runtime.advance(30);
    expect(runtime.read("impact@nation", "demand", "nation:US")).toBeLessThan(baseline);
  });

  it("is honest about the middle stage: with all three engaged, nothing is delivered to `impact`", () => {
    // A `CouplingLink` records members, never endpoints, so the compiler re-derives the ends by ranking
    // the governing stages by scale. Geo's three stages tie on one rung, and the stable sort takes the
    // first and last in plan order. This is the plan format's limitation, asserted here so the doc comment
    // above `geoStageGraph` cannot quietly become false.
    const { runtime } = runtimeFor({
      ...TRIAL,
      dynamics: ["flow", "impact", "game"],
      solver: solverParams(),
    });
    const ids = network().nodes.map((n) => n.id);
    const baseline = ids.map((id) => runtime.read("impact@nation", "demand", id)!);
    runtime.advance(30);
    ids.forEach((id, i) => expect(runtime.read("impact@nation", "demand", id)).toBeCloseTo(baseline[i]!, 12));
    // …while the two ENDS did exchange, so the line above is about the middle stage and not a dead exchange.
    expect(ids.some((id) => runtime.read("flow@nation", "withheld", id)! > 0)).toBe(true);
  });

  it("is deterministic end to end", () => {
    const run = (): string => {
      const { runtime } = runtimeFor({
        ...TRIAL,
        dynamics: ["flow", "impact", "game"],
        solver: solverParams(),
      });
      runtime.advance(15);
      return JSON.stringify(runtime.frame());
    };
    expect(run()).toBe(run());
  });
});

// ── The cross-rung exchange, and the gap it exposes ─────────────────────────────────────────────────

describe("a cross-rung exchange compiles with its LINEAGE and is not delivered", () => {
  const CROSS_RUNG: Parameters<typeof geoStageGraph>[0] = {
    levels: ["bloc", "nation"],
    countries: ["US", "CN", "DE"],
    dynamics: ["flow", "impact", "game"],
    solver: solverParams(),
  };

  it("runs the two rungs, and only the additive families at the derived one", () => {
    const p = plan(CROSS_RUNG);
    expect(p.stages.map((s) => s.id)).toEqual([
      "flow@bloc",
      "impact@bloc",
      "flow@nation",
      "impact@nation",
      "game@nation",
    ]);
    // `game@bloc` is absent, and its absence is the refusal in {@link GEO_BLOC_FAMILIES}, not an oversight.
    expect(p.stages.some((s) => s.id === "game@bloc")).toBe(false);
  });

  it("compiles the bloc↔nation link with the aggregate's lineage in `across`", () => {
    const p = plan(CROSS_RUNG);
    const link = p.couplings.find((c) => c.id === "couple_supply-loss_bloc_nation")!;
    expect(link).toBeTruthy();
    expect(link.quantity).toBe("supply-loss");
    // The correspondence IS in the plan, and it is the lineage the aggregate recorded — never an identity
    // claim, because a bloc is not a nation under another name.
    expect(link.across).toEqual(
      expect.arrayContaining([
        { coarse: "bloc:americas", fine: "nation:US" },
        { coarse: "bloc:asia", fine: "nation:CN" },
        { coarse: "bloc:europe", fine: "nation:DE" },
      ]),
    );
    // …and `members` — the IDENTITY intersection — is empty, which is the truth about two different rungs.
    expect(link.members).toEqual([]);
  });

  it("the lineage link RESOLVES and is not dropped — ends come from `across`, not from identity", () => {
    // This test used to assert the opposite, and it was right to: `couplingEndsOf` found a link's ends
    // through `CouplingLink.members` alone, so a link matched only by lineage looked like two stages with
    // nothing in common and was dropped as `too-few-governing`. The runtime now unions `members` with both
    // halves of every `across` pair. The coarse/fine assignment still comes from the RUNG, never from
    // which half of a pair a stage happened to match, which is why widening the membership test is safe.
    const { runtime } = runtimeFor(CROSS_RUNG);
    const dropped = runtime.droppedCouplings.find((d) => d.id === "couple_supply-loss_bloc_nation");
    expect(dropped).toBeUndefined();
  });

  it("CONTROL: the same-rung links beside it DO resolve, so the drop above is about the rungs", () => {
    const { runtime } = runtimeFor(CROSS_RUNG);
    const dropped = new Set(runtime.droppedCouplings.map((d) => d.id));
    expect(dropped.has("couple_restriction_nation")).toBe(false);
    expect(dropped.has("couple_supply-loss_nation")).toBe(false);
  });
});

// ── The derived parameters live in NODES, not in this builder ───────────────────────────────────────

describe("what the trial's structure covers is computed IN THE DOCUMENT", () => {
  const OPTS: Parameters<typeof geoStageGraph>[0] = {
    levels: ["nation", "region"],
    countries: ["US", "CN", "DE"],
    dynamics: ["flow"],
    solver: solverParams(),
  };

  /** The signal a `code` node published, read off its `value` port. */
  function signalAt(
    opts: Parameters<typeof geoStageGraph>[0],
    nodeId: string,
  ): { name: string; value: unknown } {
    const graph = geoStageGraph(opts);
    const { outputs, errors } = evaluateGraph(graph, STAGE_REGISTRY, {});
    expect(errors[nodeId]).toBeUndefined();
    return outputs[nodeId]?.value as { name: string; value: unknown };
  }

  it("counts the places at each rung, and how many of them the structure names", () => {
    const census = signalAt(OPTS, "code_census").value as Record<string, number>;
    // Three countries are on the wire and the network names all three.
    expect(census.present_nation).toBe(3);
    expect(census.named_nation).toBe(3);
    // The ports and straits are present and NAMED BY NOTHING — which is the fact the old graph could not
    // state, and the reason a stage's subject is a wire rather than "every member at this rung".
    expect(census.present_region).toBe(
      POINTS.filter((p) => GEO_POINT_LEVELS[p.kind] === "region").length,
    );
    expect(census.named_region).toBe(0);
    // A rung nobody declared anything at is zero on both counts, not absent.
    expect(census.present_agency).toBe(0);
    expect(census.named_agency).toBe(0);
  });

  it("CONTROL: with no structure at all, nothing is marked as covered", () => {
    const census = signalAt({ ...OPTS, solver: undefined }, "code_census").value as Record<
      string,
      number
    >;
    expect(census.present_nation).toBe(3);
    expect(census.named_nation).toBe(0);
  });

  it("the ENGAGEMENT DECISION is a router reading that census, not an `if` in this builder", () => {
    const router = geoStageGraph(OPTS).nodes.router!;
    const cases = (router.inputs as { cases: { when: string; enable: string[] }[] }).cases;
    // Every case tests the family the user asked for AND the rung's own census — both from the document.
    for (const c of cases) {
      expect(c.when).toMatch(/^params\.(flow|impact|game) && signals\.census\.present_[a-z]+ > 0$/);
    }
    expect(cases.map((c) => c.enable[0])).toEqual(["flow@nation", "impact@nation", "game@nation"]);
  });
});
