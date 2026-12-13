/**
 * The declared network a geo trial runs on, the bridge from the observations geo's data already has, and what a
 * trial compiles to: ONE `.sim.json` scene of the one simulation format (docs/formats.md § simulations, entities),
 * stepped by the one engine. The families' arithmetic — the conserved ledger, the Leontief solve, the network
 * game's equilibrium — is judged against its external anchors in tests/workbench/sim-entities.test.mjs, where the
 * kernels now live; here: that geo's plan reaches them intact.
 */
import { describe, expect, it } from "vitest";
import { validateSim } from "@commandagi/world/sim.js";
import { geoFlowNetworkFromObservations, geoMemberIdOf, type GeoFlowNetwork } from "../flowNetwork";
import { GeoTrialSimulation, geoSimScene } from "../simulation";
import { stagePlan } from "@commandagi/document/stage";
import { geoStageGraph, type GeoGraphCopy, GEO_LEVELS, GEO_QUANTITIES } from "../stageGraph";

/** Every word is the id it words (the same sentinel copy as stageGraph.test.ts). */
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

describe("geoFlowNetworkFromObservations — the bridge from the data geo already has", () => {
  it("turns `A>B` route observations into directed edges over member ids", () => {
    const net = geoFlowNetworkFromObservations({
      unit: "mb/d",
      flows: [
        { entity: "RU>CN", value: 2.2 },
        { entity: "SA>CN", value: 1.8 },
        { entity: "SA>JP", value: 1.0 },
      ],
      stocks: [{ entity: "SA", value: 100 }],
    });
    expect(net.edges).toContainEqual({ from: "nation:RU", to: "nation:CN", rate: 2.2 });
    expect(net.nodes.map((n) => n.id).sort()).toEqual(["nation:CN", "nation:JP", "nation:RU", "nation:SA"]);
    expect(net.nodes.find((n) => n.id === "nation:SA")!.stock).toBe(100);
  });

  it("drops rows whose entity resolves to nothing, and never imputes a missing value", () => {
    const net = geoFlowNetworkFromObservations({
      unit: "mb/d",
      flows: [
        { entity: "SA>CN", value: 1 },
        { entity: "ZZ>CN", value: 5 },
        { entity: "SA>JP", value: null },
      ],
    });
    expect(net.edges).toHaveLength(1);
    expect(net.nodes.map((n) => n.id).sort()).toEqual(["nation:CN", "nation:SA"]);
  });

  it("routes a chokepoint to the region rung and a country to the nation rung", () => {
    expect(geoMemberIdOf("US")).toBe("nation:US");
    expect(geoMemberIdOf("cp-hormuz")).toBe("region:cp-hormuz");
    expect(geoMemberIdOf("not-a-place")).toBeNull();
  });

  it("keeps declared boundary ids out of the node set", () => {
    const net = geoFlowNetworkFromObservations({
      unit: "mb/d",
      flows: [{ entity: "SA>rest-of-world", value: 3 }],
      boundary: ["rest-of-world"],
    });
    expect(net.nodes.map((n) => n.id)).toEqual(["nation:SA"]);
    expect(net.boundary).toEqual(["rest-of-world"]);
  });
});

function network(): GeoFlowNetwork {
  return {
    unit: "mb/d",
    nodes: [
      { id: "nation:SA", stock: 100, finalDemand: 50, stake: 1 },
      { id: "nation:CN", stock: 10, finalDemand: 80, stake: 0.5 },
      { id: "nation:JP", stock: 5, finalDemand: 40, stake: 0.5 },
    ],
    boundary: ["rest-of-world"],
    edges: [
      { from: "nation:SA", to: "nation:CN", rate: 2 },
      { from: "nation:SA", to: "nation:JP", rate: 1 },
      { from: "nation:CN", to: "rest-of-world", rate: 0.5 },
      { from: "rest-of-world", to: "nation:JP", rate: 0.3 },
      { from: "nation:CN", to: "nation:SA", rate: 0.2 },
    ],
  };
}
const trialGraph = (dynamics: ("flow" | "impact" | "game")[]) => ({
  copy: COPY,
  levels: ["nation" as const],
  countries: ["SA", "CN", "JP"],
  dynamics,
  solver: { network: network(), game: { complementarity: 0.2 } },
});

describe("a trial is ONE scene of the one simulation format", () => {
  it("compiles every executing stage to a system over its own entities, and the scene validates as a .sim.json", () => {
    const { scene, live } = geoSimScene(stagePlan(geoStageGraph(trialGraph(["flow", "impact", "game"])), {}), 1);
    expect(() => validateSim(scene)).not.toThrow();
    expect(live.map((l) => l.stage.id)).toEqual(["flow@nation", "impact@nation", "game@nation"]);
    const systems = (scene as unknown as { systems: { id: string; kind: string }[] }).systems;
    expect(systems.map((y) => y.kind)).toEqual(["ledger", "leontief", "game"]);
    const entities = (scene as unknown as { entities: { id: string; label: string; boundary?: boolean }[] }).entities;
    // Each stage keeps its own entities, labelled by member id; the boundary is an account outside the model.
    expect(entities.filter((e) => e.label === "nation:SA")).toHaveLength(3);
    expect(entities.filter((e) => e.boundary).map((e) => e.label)).toEqual(["rest-of-world", "rest-of-world", "rest-of-world"]);
  });

  it("the ledger conserves through the engine, boundary account included", () => {
    const sim = new GeoTrialSimulation({ graph: trialGraph(["flow"]) });
    const total0 = sim.read("flow@nation", "total")!;
    sim.advance(50);
    expect(Math.abs(sim.read("flow@nation", "total")! - total0)).toBeLessThan(1e-9);
    expect(sim.read("flow@nation", "ledger", "rest-of-world")).toBeCloseTo(0.5 * 50 - 0.3 * 50, 9);
    expect(sim.read("flow@nation", "stock", "nation:SA")).toBeCloseTo(100 - 3 * 50 + 0.2 * 50, 9);
    sim.dispose();
  });

  it("an exchange the plan declared is an entity's equation: the game's effort restricts the ledger", () => {
    const sim = new GeoTrialSimulation({ graph: trialGraph(["flow", "game"]) });
    sim.advance(9);
    // A stage reads what the other published on the previous step (the old bus's timing).
    const effort = sim.read("game@nation", "effort", "nation:SA")!,
      loss = sim.read("flow@nation", "supply_loss", "nation:CN")!;
    sim.advance(1);
    expect(effort).toBeGreaterThan(0);
    expect(sim.read("flow@nation", "withheld", "nation:SA")).toBeCloseTo(Math.min(1, effort), 9);
    // …and the ledger's supply loss cuts the game's stake: CN's inflow from SA was withheld.
    expect(loss).toBeGreaterThan(0);
    expect(sim.read("game@nation", "stake", "nation:CN")).toBeCloseTo(0.5 * (1 - loss), 9);
    expect(Math.abs(sim.read("flow@nation", "residual")!)).toBeLessThan(1e-9);
    sim.dispose();
  });

  it("CONTROL: with no counterpart stage nothing is withheld", () => {
    const sim = new GeoTrialSimulation({ graph: trialGraph(["flow"]) });
    sim.advance(10);
    for (const m of ["nation:SA", "nation:CN", "nation:JP"]) expect(sim.read("flow@nation", "withheld", m)).toBe(0);
    sim.dispose();
  });

  it("refuses an edge endpoint that is neither a node nor a declared boundary, naming it", () => {
    const net = network();
    net.edges.push({ from: "nation:SA", to: "nation:XX", rate: 1 });
    expect(() => new GeoTrialSimulation({ graph: { ...trialGraph(["flow"]), solver: { network: net } } })).toThrow(/nation:XX/);
  });
});
