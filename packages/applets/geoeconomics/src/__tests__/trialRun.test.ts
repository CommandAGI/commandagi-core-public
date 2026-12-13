/**
 * A trial's RUN beside the design it was saved as (`../trialRun`): the workbench's own run of that design.
 *
 * The test is the press a person makes — "Record the run" in a trial pane — and the file a replay reads afterwards:
 * the pane writes `<name>/<name>.3d.tsx` and, beside it, `runs/<id>/` with `run.json`, the run's members and the
 * `sim` stream's `data.bin`. The frames in that file are the frames the SAVED DESIGN's engine produces, so a swapped
 * scene, a wrong layout, a lost horizon or a run that is not a simulation fails here. A pane that cannot say who is
 * acting, and a read-only project, write nothing and say why.
 */
import { describe, expect, it } from "vitest";
import { readDesign } from "@commandagi/world/designs.js";
import { sceneOf, simEncoding, simLayout } from "@commandagi/world/sim.js";
import { validateRun } from "@commandagi/world/streams.js";
import { decodeFrames } from "@commandagi/world/bytes.js";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { GeoFlowNetwork } from "../flowNetwork";
import { GEO_LEVELS, GEO_QUANTITIES, type GeoGraphCopy } from "../stageGraph";
import { trialScene, trialDesignPath } from "../trialDesign";
import { makeGeoProjectCode } from "../newProject";
import { WorkbenchGeoHost } from "../ui/lib/host";
import { createGeoStore } from "../ui/lib/store";

/** Every word is the id it words (the sentinel copy the engine tests use). */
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

const NAME = "A strait disruption";
const PATH = trialDesignPath([NAME], 0);
const REPLICA = "browser-test01";
/** The trial's horizon in this test: six rate periods. */
const STEPS = 6;

/** A geo project in a pane, with the pane's two facts: who acts and which replica it is. */
function project({
  writable = true,
  page = true,
}: { writable?: boolean; page?: boolean } = {}) {
  const files = new Map<string, string | Uint8Array>();
  const surface = {
    source: { read: async () => new TextEncoder().encode(makeGeoProjectCode("Straits", "2026-10-24T00:00:00.000Z")) },
    onSave: async (data: string | Uint8Array) => void files.set("straits.geo.tsx", String(data)),
    ...(writable
      ? {
          writeSibling: async (rel: string, data: string | Uint8Array | ArrayBuffer) => {
            files.set(
              rel,
              typeof data === "string"
                ? data
                : data instanceof ArrayBuffer
                  ? new Uint8Array(data)
                  : new Uint8Array(data as Uint8Array),
            );
          },
        }
      : {}),
    listFiles: async () => [],
    readFileById: async (path: string) => {
      const file = files.get(path);
      return file === undefined ? null : typeof file === "string" ? new TextEncoder().encode(file) : file;
    },
    ...(page ? { studies: { principal: () => "person:tester", replica: REPLICA } } : {}),
  };
  const host = new WorkbenchGeoHost(() => surface as never, "straits.geo.tsx", "", async (i) => runCodeSource(i));
  return { files, store: createGeoStore(), host };
}

async function opened({ writable = true, page = true }: { writable?: boolean; page?: boolean } = {}) {
  const made = project({ writable, page });
  await made.store.getState().init({
    nodeId: "straits.geo.tsx",
    name: "straits.geo.tsx",
    path: "straits.geo.tsx",
    root: "",
    foreign: !writable,
    host: made.host,
  });
  return made;
}

/** The design's scene as the file declares it — what the run must be the run OF. */
function sceneOfFile(files: Map<string, string | Uint8Array>) {
  const text = files.get(PATH);
  expect(typeof text).toBe("string");
  const doc = readDesign(runCodeSource({ path: PATH.split("/").pop()!, source: text as string, inputs: {} }).graph, `local://test/home/p/${PATH}`);
  return sceneOf(doc);
}

const bytes = (files: Map<string, string | Uint8Array>, path: string) => {
  const file = files.get(path);
  expect(file, `${path} was not written`).toBeInstanceOf(Uint8Array);
  return file as Uint8Array;
};

const text = (files: Map<string, string | Uint8Array>, path: string) => {
  const file = files.get(path);
  expect(file, `${path} was not written`).toBeDefined();
  return typeof file === "string" ? file : new TextDecoder().decode(file);
};

describe("the studio's action: the trial's run lands beside its design", () => {
  it("records the frames the saved design's engine produces, in runs/ beside the design", async () => {
    const { files, store } = await opened();
    const runFile = await store.getState().recordTrialRun(TRIAL, NAME, PATH, STEPS);
    expect(runFile).toMatch(new RegExp(`^a-strait-disruption/runs/[^/]+/run\\.json$`));
    // The design is there first: a run of a design that was never saved would name a file nobody can open.
    expect(files.has(PATH)).toBe(true);

    const run = JSON.parse(text(files, runFile!));
    expect(() => validateRun(run)).not.toThrow();
    expect(run).toMatchObject({ reality: "simulation", of: "../../a-strait-disruption.3d.tsx", title: `${NAME} (simulation)` });
    expect(run.simulator).toMatchObject({ driver: "sim" });
    expect(typeof run.ended).toBe("string");

    // Who ran it: the run's members say, so the file does not leave the principal in memory only.
    const members = text(files, runFile!.replace(/run\.json$/, "members.jsonl"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(members.map((m) => [m.event, m.person])).toEqual([
      ["join", "tester"],
      ["leave", "tester"],
    ]);

    // The state stream's layout is THE SAVED DESIGN's scene layout, not a second compile of the trial.
    const scene = sceneOfFile(files);
    const layout = simLayout(scene);
    const folder = runFile!.replace(/\/run\.json$/, "");
    const stream = `${folder}/streams/sim@${REPLICA}/stream.json`;
    const meta = JSON.parse(text(files, stream));
    expect(meta.encoding).toEqual(simEncoding(scene));

    const data = bytes(files, `${folder}/streams/sim@${REPLICA}/data.bin`);
    expect(data.length).toBe(STEPS * layout.fields.length * 8);
    const decoded = decodeFrames(meta.encoding, data);
    expect(decoded.problems).toEqual([]);
    expect(decoded.frames).toHaveLength(STEPS);

    // And the frames are the engine's: the design's own scene, stepped the same number of times, lands on the same
    // numbers — the run replays what the file computes.
    const engine = new SimEngine(scene as never);
    const expected = engine.run(STEPS, { record: true }).at(-1)!;
    expect(decoded.frames.at(-1)).toEqual(Array.from(expected));
  });

  it("says in the activity log what it recorded and where", async () => {
    const { store } = await opened();
    const runFile = await store.getState().recordTrialRun(TRIAL, NAME, PATH, STEPS);
    expect(runFile).not.toBeNull();
    const [entry] = store.getState().activity;
    expect(entry).toMatchObject({ kind: "info", path: runFile });
    expect(entry?.message).toContain(String(STEPS));
  });

  it("a pane that does not say who is acting records nothing, and says so", async () => {
    const { files, store } = await opened({ page: false });
    const runFile = await store.getState().recordTrialRun(TRIAL, NAME, PATH, STEPS);
    expect(runFile).toBeNull();
    // Not even the design: the refusal comes before the first write, so a half-act leaves no file behind.
    expect([...files.keys()]).toEqual([]);
    expect(store.getState().activity[0]).toMatchObject({ kind: "warning" });
    expect(store.getState().activity[0]?.message).toMatch(/who is acting/);
  });

  it("a read-only project records nothing, and says why", async () => {
    const { files, store } = await opened({ writable: false });
    const runFile = await store.getState().recordTrialRun(TRIAL, NAME, PATH, STEPS);
    expect(runFile).toBeNull();
    expect([...files.keys()]).toEqual([]);
    expect(store.getState().activity[0]).toMatchObject({ kind: "warning" });
  });
});

describe("the run is the same computation as the studio's", () => {
  it("advances the trial's own horizon, one frame per rate period", async () => {
    const { files, store } = await opened();
    const runFile = (await store.getState().recordTrialRun(TRIAL, NAME, PATH, 3))!;
    const folder = runFile.replace(/\/run\.json$/, "");
    const meta = JSON.parse(text(files, `${folder}/streams/sim@${REPLICA}/stream.json`));
    const decoded = decodeFrames(meta.encoding, bytes(files, `${folder}/streams/sim@${REPLICA}/data.bin`));
    // Three periods asked for, three frames recorded, and the clock at the third period — the rate is the trial's,
    // never a default.
    expect(decoded.frames).toHaveLength(3);
    const scene = trialScene(TRIAL);
    const engine = new SimEngine(scene as never);
    expect(decoded.frames.at(-1)![0]).toBe(engine.run(3, { record: true }).at(-1)![0]);
    expect(simLayout(scene).fields[0]).toBe("t");
  });
});
