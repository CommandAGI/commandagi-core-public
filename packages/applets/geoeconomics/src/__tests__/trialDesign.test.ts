/**
 * A trial saved as a design (`../trialDesign`): the design the studio writes is the one the workbench reads.
 *
 * The test is the round trip a person gets: build the design from a compiled trial, write it as `<name>.3d.tsx` with
 * the 3D app's writer, run that text with the one code runner, and check the design it declares is that design — one
 * whose scene is the trial's, its places where the bundled world puts them, and whose engine steps
 * to the same numbers the live cohort steps to. A second serializer, an invalid entity, a lost `period` or a swapped
 * latitude/longitude each fail here.
 */
import { describe, expect, it } from "vitest";
import { readDesign } from "@commandagi/world/designs.js";
import { sceneOf, validateSim } from "@commandagi/world/sim.js";
import { simGraph } from "@commandagi/world/sim-entities.js";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { GeoFlowNetwork } from "../flowNetwork";
import { GEO_LEVELS, GEO_QUANTITIES, geoStageGraph, type GeoGraphCopy } from "../stageGraph";
import { GeoTrialSimulation } from "../simulation";
import {
  trialScene,
  trialDesign,
  trialDesignPath,
  trialDesignSlug,
  trialDesignText,
  trialDesignUnplaced,
} from "../trialDesign";
import { makeGeoProjectCode } from "../newProject";
import { WorkbenchGeoHost } from "../ui/lib/host";
import { createGeoStore } from "../ui/lib/store";

/** Every word is the id it words (the sentinel copy the other engine tests use). */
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
    coupleAcross: (a) => `${a.from} → ${a.to}`,
    map: "map",
  },
  routerCase: (a) => `${a.dynamics} at ${a.level}`,
  rungs: Object.fromEntries(GEO_LEVELS.map((l) => [l, l])) as GeoGraphCopy["rungs"],
  pointKinds: { port: "port", chokepoint: "chokepoint", facility: "facility", mine: "mine" },
  quantities: Object.fromEntries(GEO_QUANTITIES.map((q) => [q, q])) as GeoGraphCopy["quantities"],
  levels: { blocHint: "bloc-hint", stagedHint: "staged-hint", unstagedHint: (a) => `unstaged-hint:${a.level}` },
};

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

/** A three-family trial over three nations and a boundary, stepped in days. */
const TRIAL = {
  graph: {
    copy: COPY,
    levels: ["nation" as const],
    countries: ["SA", "CN", "JP"],
    dynamics: ["flow", "impact", "game"] as ("flow" | "impact" | "game")[],
    solver: { network: network(), game: { complementarity: 0.2 } },
  },
  period: { seconds: 86_400, symbol: "day" },
};

const PATH = "strait/strait.3d.tsx";

/** The design's text, run by the one code runner, as the design the workbench reads at `PATH`. */
async function written(world = trialDesign(TRIAL, { name: "A strait disruption" })) {
  const text = trialDesignText(world, PATH);
  const run = runCodeSource({ path: "strait.3d.tsx", source: text, inputs: {} });
  expect(run.document).toBeUndefined();
  const doc = readDesign(run.graph, `local://test/home/p/${PATH}`);
  return { text, doc, world };
}

describe("a trial saved as a design", () => {
  it("writes a design the workbench reads: one whose scene is the trial's, in code that runs", async () => {
    const { text, doc, world } = await written();
    expect(text).toContain("<part");
    expect(text).not.toContain("<world");
    expect(doc.units).toEqual([]);
    // The same scene the studio steps — same entities, relations and systems, in the same order.
    const scene = sceneOf(doc) as unknown as {
      entities: { id: string; label: string; at?: number[] }[];
      relations: unknown[];
      systems: { id: string; kind: string }[];
    };
    const compiled = world.scene as unknown as typeof scene;
    // The systems' member ids do not move; a place the tables know is named for a person ("Saudi Arabia").
    const raw = trialScene(TRIAL) as unknown as typeof scene;
    expect(scene.entities.map((e) => e.id)).toEqual(raw.entities.map((e) => e.id));
    const placed = scene.entities.find((e) => e.id === raw.entities.find((c) => c.label === "nation:SA")!.id)!;
    expect(placed.label).toBe("Saudi Arabia");
    expect(scene.relations).toEqual(compiled.relations);
    expect(scene.systems).toEqual(compiled.systems);
    expect(scene.systems.map((s) => s.kind)).toEqual(["ledger", "leontief", "game"]);
    // And it is a valid scene in its own right, under the design's name.
    expect(() => validateSim(sceneOf(doc))).not.toThrow();
    // What the workbench's graph explorer reads (`{ "from": "sim", path: <design> }`): the trial's entities as nodes,
    // placed and carrying their declared state, and its relations as edges — with no run needed.
    const graph = simGraph(sceneOf(doc));
    const node = graph.nodes.find((n) => n.label === "Saudi Arabia")!;
    expect(node.data).toMatchObject({ lat: 23.9, lon: 45.1, stock: 100, final_demand: 50 });
    expect(graph.nodes.filter((n) => n.data.boundary === true).map((n) => n.label)).toContain("rest-of-world");
    expect(graph.edges.filter((e) => e.kind === "s0")).toHaveLength(network().edges.length);
  });

  it("places each entity where the bundled world puts it, and places nothing it would have to invent", async () => {
    const { doc } = await written();
    const scene = sceneOf(doc) as unknown as {
      entities: { id: string; label: string; at?: number[]; boundary?: boolean }[];
    };
    const at = (label: string) => scene.entities.find((e) => e.label === label)?.at;
    // [latitude, longitude]: Saudi Arabia at Riyadh's latitude, east of Greenwich.
    expect(at("Saudi Arabia")).toEqual([23.9, 45.1]);
    expect(at("Japan")).toEqual([36.2, 138.3]);
    // A boundary account is outside the model and outside the map: no coordinate, and no invented one.
    const boundary = scene.entities.filter((e) => e.label === "rest-of-world");
    expect(boundary.length).toBeGreaterThan(0);
    for (const b of boundary) expect(b.at).toBeUndefined();
    // Placing names the place; the ids the systems name do not move.
    expect(scene.entities.map((e) => e.id)).toEqual(((doc.scene as unknown as typeof scene).entities).map((e) => e.id));
  });

  it("reports the members the map draws nowhere: a place the tables do not know is counted, never guessed", async () => {
    // A nation the bundled place tables do not carry. It is a member of the trial, so it is in the design — and it
    // is on no map, because a coordinate this applet does not have is one it would have to invent.
    const net = network();
    const trial = {
      ...TRIAL,
      graph: {
        ...TRIAL.graph,
        countries: ["SA", "CN", "JP", "ZZ"],
        solver: {
          ...TRIAL.graph.solver,
          network: { ...net, nodes: [...net.nodes, { id: "nation:ZZ", stock: 1, finalDemand: 1, stake: 0.25 }] },
        },
      },
    };
    const world = trialDesign(trial, { name: "A strait disruption" });
    const scene = world.scene as unknown as {
      entities: { label: string; at?: number[]; boundary?: boolean }[];
    };
    const zz = scene.entities.filter((e) => e.label === "nation:ZZ");
    expect(zz.length).toBeGreaterThan(0);
    for (const e of zz) expect(e.at).toBeUndefined();
    // And the save says so: the person who pressed it learns what the globe leaves off, instead of finding it later.
    const unplaced = trialDesignUnplaced(world);
    expect(unplaced.filter((l) => l.startsWith("nation:"))).toEqual(["nation:ZZ"]);
    // A boundary account is outside the model on purpose, so it is not reported as a place gone missing.
    expect(unplaced).not.toContain("rest-of-world");
  });

  it("steps to the numbers the live cohort steps to — the saved trial is the same computation", async () => {
    const { doc } = await written();
    const cohort = new GeoTrialSimulation({ graph: TRIAL.graph, period: TRIAL.period });
    const saved = new SimEngine(sceneOf(doc) as never);
    // The ledger is the same system, reached by its own id in both scenes.
    const systems = (cohort.scene as unknown as { systems: { id: string; kind: string }[] }).systems;
    const ledger = systems.find((s) => s.kind === "ledger")!;
    const member = (cohort.scene as unknown as { entities: { id: string; label: string }[] }).entities.find(
      (e) => e.label === "nation:CN",
    )!.id;
    for (let i = 0; i < 5; i += 1) saved.step();
    cohort.advance(5);
    expect(saved.read(`${ledger.id}.${member}.stock`)).toBeCloseTo(
      cohort.read("flow@nation", "stock", "nation:CN")!,
      9,
    );
    expect(saved.read(`${ledger.id}.total`)).toBeCloseTo(cohort.read("flow@nation", "total")!, 9);
  });

  it("names the design's folder after the trial, uniquely, and says in the file where its source is", async () => {
    expect(trialDesignSlug("A Strait · Disruption #2")).toBe("a-strait-disruption-2");
    expect(trialDesignSlug("  Ärger & Söhne  ")).toBe("arger-sohne");
    expect(trialDesignSlug("***")).toBe("trial");
    const names = ["Hormuz", "Hormuz", "Hormuz"];
    expect([0, 1, 2].map((i) => trialDesignPath(names, i))).toEqual([
      "hormuz/hormuz.3d.tsx",
      "hormuz-2/hormuz-2.3d.tsx",
      "hormuz-3/hormuz-3.3d.tsx",
    ]);
    expect(trialDesignPath(["Only"], 0)).toBe("only/only.3d.tsx");
    const { world, doc } = await written(trialDesign(TRIAL, { name: "Hormuz" }));
    expect(doc.description).toBe(world.description);
    expect(world.name).toBe("Hormuz");
    expect(world.description).toMatch(/never a calibrated forecast/);
    expect(world.description).toMatch(/save it again from the studio/);
  });
});

describe("the studio's action: the trial's design lands in the project's folder", () => {
  /** A geo project in a pane: its manifest on the pane's own door, every other file through `writeSibling`. */
  function project({ writable = true }: { writable?: boolean } = {}) {
    const files = new Map<string, string>();
    const surface = {
      source: { read: async () => new TextEncoder().encode(makeGeoProjectCode("Straits", "2026-10-24T00:00:00.000Z")) },
      onSave: async (data: string | Uint8Array) => void files.set("straits.geo.tsx", String(data)),
      ...(writable
        ? {
            writeSibling: async (rel: string, data: string | Uint8Array) => {
              files.set(rel, typeof data === "string" ? data : new TextDecoder().decode(data));
            },
          }
        : {}),
      listFiles: async () => [],
      readFileById: async () => null,
    };
    const host = new WorkbenchGeoHost(() => surface as never, "straits.geo.tsx", "", async (i) => runCodeSource(i));
    return { files, store: createGeoStore(), host };
  }

  it("writes <name>/<name>.3d.tsx through the pane, and the file it wrote is a design the workbench reads", async () => {
    const { files, store, host } = project();
    await store.getState().init({
      nodeId: "straits.geo.tsx",
      name: "straits.geo.tsx",
      path: "straits.geo.tsx",
      root: "",
      foreign: false,
      host,
    });
    const path = trialDesignPath(["A strait disruption"], 0);
    const written = await store.getState().saveTrialAsSimulation(TRIAL, "A strait disruption", path);
    expect(written).toBe(path);
    expect([...files.keys()]).toContain(path);
    const doc = readDesign(runCodeSource({ path: path.split("/").pop()!, source: files.get(path)!, inputs: {} }).graph, `local://test/home/p/${path}`);
    expect(doc.name).toBe("A strait disruption");
    expect(doc.scene).toBeDefined();
    // The person is told what happened, and where it went — an act with no word is a lost file.
    expect(store.getState().activity[0]).toMatchObject({ path, kind: "info" });
    expect(store.getState().activity[0]?.message).toContain("A strait disruption");
  });

  it("says why when the project cannot take the file, and writes nothing", async () => {
    const { files, store, host } = project({ writable: false });
    await store.getState().init({
      nodeId: "straits.geo.tsx",
      name: "straits.geo.tsx",
      path: "straits.geo.tsx",
      root: "",
      foreign: true,
      host,
    });
    const written = await store
      .getState()
      .saveTrialAsSimulation(TRIAL, "A strait disruption", "a-strait-disruption/a-strait-disruption.3d.tsx");
    expect(written).toBeNull();
    expect([...files.keys()]).toEqual([]);
    expect(store.getState().activity[0]).toMatchObject({ kind: "warning" });
  });
});
