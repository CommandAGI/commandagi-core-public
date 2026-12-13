import { describe, expect, it } from "vitest";
import { StudioDocument, StudioTrial, emptyStudioDocument } from "@commandagi/primitives";
import {
  BASELINE_TRIAL,
  DEFAULT_VIEW_MODE,
  GEO_CAPTION_CODES,
  TERRITORY_BORDERS_CONTROL,
  TERRITORY_FILL_CONTROL,
  TERRITORY_OUTLINE_CONTROL,
  TERRITORY_PALETTE_CONTROL,
  defaultGeoDisplay,
  geoCaptionMeta,
  geoCaptionReadouts,
  geoDefinitionFacts,
  geoDocumentMeta,
  geoParamDefaults,
  geoParamGroups,
  geoReadouts,
  geoSeedParams,
  geoTerritoryDisplay,
  geoViewMode,
  parseGeoDisplay,
  parseTrialRoster,
  paramsOf,
  scenarioName,
  seedTrialRoster,
  stateOf,
  trialRecords,
  type GeoFactsCopy,
  type GeoParamsCopy,
  type GeoReadoutsCopy,
} from "./studio";
// The shell's per-tile view overrides — geo declares ONE view-mode control and the grid resolves it at
// tile scope, so the relationship under test is geo's resolution over a REAL tile document.
import { patchTileView, tileDocument } from "@commandagi/appkit-ui/studio/tileView";
// The parameter cascade itself — the thing geo has to round-trip for an experiment default to mean anything.
import {
  experimentDefaults,
  resolveTrialParams,
  setExperimentDefaults,
} from "@commandagi/appkit-ui/studio/paramScope";

/**
 * The viewer the readouts below format for. Pinned rather than ambient — `en-GB`/UTC — so a grouping
 * separator or a month order can never depend on the machine running the suite (.old/docs/product/I18N.md §4).
 */
const FMT = { locale: "en-GB", timeZone: "UTC" } as const;

/**
 * SENTINEL COPY — deliberately not the words the product ships.
 *
 * These functions take their prose from a `copy` bag the caller resolves from the catalog, so a test that
 * asserted the shipped English would be asserting the catalog through a second copy of it: it would pass
 * for a build that ignored the bag entirely, and fail on a wording edit that broke nothing. Every string
 * below is a marker instead, so an assertion that matches proves the value came from THIS bag, and the
 * assertions about behaviour (what a fact is worth, which caption a state produces) stay about behaviour.
 */
const PARAMS_COPY: GeoParamsCopy = {
  groups: {
    scenario: "«g.scenario»",
    source: "«g.source»",
    dynamics: "«g.dyn»",
    model: "«g.model»",
  },
  notes: {
    scenarioBaseline: "«n.baseline»",
    scenario: "«n.scenario»",
    source: "«n.source»",
    dynamics: "«n.dyn»",
    model: "«n.model»",
  },
  fields: {
    events: "«f.events»",
    source: "«f.source»",
    engaged: "«f.engaged»",
    complementarity: "«f.lambda»",
    model: "«f.model»",
    horizon: "«f.horizon»",
    horizonUnit: "«f.mo»",
    elasticity: "«f.elasticity»",
  },
  placeholders: { scenario: "«p.scenario»", source: "«p.source»", model: "«p.model»" },
  sharedStack: "«sharedStack»",
  dynamics: (id) => `«dyn:${id}»`,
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

const trial = (id: string, params: Record<string, unknown> = {}, state?: Record<string, unknown>) =>
  StudioTrial.parse({ id, name: "T", params, state });

/** A document with these trials and this display state — the shape the studio hands the shell. */
const docOf = (trials: StudioTrial[], view: Partial<StudioDocument["view"]> = {}) =>
  StudioDocument.parse({
    ...emptyStudioDocument("geo"),
    trials,
    view: { ...emptyStudioDocument("geo").view, ...view },
  });

describe("scenarioName", () => {
  it("names a scenario by its FOLDER, which is what the author actually named", () => {
    expect(scenarioName("geo/scenarios/hormuz-closure/hormuz-closure.scenario.tsx")).toBe(
      "hormuz closure",
    );
  });
});

describe("params", () => {
  it("seeds a trial with no scenario, no model, no source and no dynamics", () => {
    expect(geoSeedParams()).toEqual({
      scenario: "",
      model: "",
      horizonMonths: 12,
      elasticity: 0.6,
      source: "",
      dynamics: [],
      complementarity: 0,
    });
  });

  it("fills every default so a hand-edited projection still renders", () => {
    expect(paramsOf(trial("x"))).toEqual({
      scenario: "",
      model: "",
      horizonMonths: 12,
      elasticity: 0.6,
      source: "",
      dynamics: [],
      complementarity: 0,
    });
  });

  it("reads a trial authored before sources and dynamics existed as the behaviour it had", () => {
    // The old document carries neither key. "" is the project's shared layer stack — what it drew — and an
    // empty dynamics set is what it engaged. Neither default invents a new behaviour for an old file.
    const old = paramsOf(
      trial("s.scenario.tsx", {
        scenario: "s.scenario.tsx",
        model: "m.geomodel.tsx",
        horizonMonths: 24,
        elasticity: 0.9,
      }),
    );
    expect(old.source).toBe("");
    expect(old.dynamics).toEqual([]);
    expect(old.horizonMonths).toBe(24);
  });

  it("keeps a source ALIVE across the round trip so two trials can name the same one", () => {
    const a = trial("a", { source: "layers/energy/oil.geolayer.tsx" });
    const b = trial("b", { source: "layers/energy/oil.geolayer.tsx" });
    expect(paramsOf(a).source).toBe(paramsOf(b).source);
    // Nothing deduplicates a shared source: studying one territory under two dynamics is the point.
    expect(trialRecords([a, b]).map((r) => r.params.source)).toEqual([
      "layers/energy/oil.geolayer.tsx",
      "layers/energy/oil.geolayer.tsx",
    ]);
  });

  it("drops non-string entries from a hand-edited dynamics list rather than passing them to the graph", () => {
    expect(paramsOf(trial("a", { dynamics: ["impact", 7, null, "game"] })).dynamics).toEqual([
      "impact",
      "game",
    ]);
  });
});

describe("parameter groups", () => {
  const options = {
    scenarios: [{ value: "s.scenario.tsx", label: "s" }],
    models: [{ value: "m.geomodel.tsx", label: "m" }],
    sources: [{ value: "layers/a.geolayer.tsx", label: "a" }],
    copy: PARAMS_COPY,
  };

  it("puts the DATA SOURCE and the DYNAMICS on the trial — what it reads and what runs over it", () => {
    const keys = geoParamGroups(trial("s.scenario.tsx"), options).flatMap((g) =>
      g.params.map((p) => p.key),
    );
    expect(keys).toContain("source");
    expect(keys).toContain("dynamics");
  });

  it("offers the shared layer stack as a NAMED source rather than as a blank", () => {
    const source = geoParamGroups(trial("s"), options)
      .flatMap((g) => g.params)
      .find((p) => p.key === "source");
    expect(source?.kind).toBe("select");
    // Named from the caller's copy, not from a word this library holds.
    expect(source && "options" in source ? source.options[0] : null).toEqual({
      value: "",
      label: PARAMS_COPY.sharedStack,
    });
  });

  it("gives the baseline a source and dynamics too — it is a trial, not an absence of one", () => {
    const keys = geoParamGroups(trial(BASELINE_TRIAL), options).flatMap((g) =>
      g.params.map((p) => p.key),
    );
    expect(keys).toContain("source");
    expect(keys).toContain("dynamics");
  });

  it("keeps the VIEW MODE out of the parameters — what you can see is never what is computed", () => {
    const keys = geoParamGroups(trial("s"), options).flatMap((g) => g.params.map((p) => p.key));
    for (const display of ["view", "viewMode", "territories", "borders"])
      expect(keys).not.toContain(display);
  });

  it("puts the model on the TRIAL — this is what makes same-events-two-models one experiment", () => {
    const keys = geoParamGroups(trial("s.scenario.tsx"), options).flatMap((g) =>
      g.params.map((p) => p.key),
    );
    expect(keys).toContain("model");
    expect(keys).toContain("horizonMonths");
  });

  it("offers no scenario picker on the BASELINE — it is the run with no events, by definition", () => {
    const keys = geoParamGroups(trial(BASELINE_TRIAL), options).flatMap((g) =>
      g.params.map((p) => p.key),
    );
    expect(keys).not.toContain("scenario");
    expect(keys).toContain("model");
  });

  it("keeps every display concern out of the parameters", () => {
    const keys = geoParamGroups(trial("s"), options).flatMap((g) => g.params.map((p) => p.key));
    for (const display of ["projection", "impact", "layers"]) expect(keys).not.toContain(display);
  });
});

describe("readouts", () => {
  it("signs ΔGDP and tones a contraction and an expansion differently — they are different facts", () => {
    const loss = geoCaptionReadouts(trial("a", {}, { deltaGdpPct: -1.8 }), FMT, READOUTS_COPY)[0]!;
    const gain = geoCaptionReadouts(trial("b", {}, { deltaGdpPct: 1.2 }), FMT, READOUTS_COPY)[0]!;
    expect(loss.value).toBe("-1.80%");
    expect(loss.tone).toBe("bad");
    expect(gain.value).toBe("+1.20%");
    expect(gain.tone).toBe("good");
    // The label is the caller's word for it, so this readout cannot grow a second, untranslated name.
    expect(loss.label).toBe(READOUTS_COPY.deltaGdp);
  });

  it("leaves a near-zero delta untoned rather than colouring noise", () => {
    expect(
      geoCaptionReadouts(trial("a", {}, { deltaGdpPct: 0 }), FMT, READOUTS_COPY)[0]!.tone,
    ).toBeUndefined();
  });

  it("emits nothing for a trial that has not run — missing is not zero", () => {
    expect(geoCaptionReadouts(trial("a"), FMT, READOUTS_COPY)).toEqual([]);
    expect(geoReadouts(trial("a"), FMT, READOUTS_COPY)).toEqual([]);
  });

  it("surfaces a run's warnings as a toned count rather than burying them", () => {
    const r = geoReadouts(
      trial("a", {}, { deltaGdpPct: 0, warnings: ["missing 2019", "clamped"] }),
      FMT,
      READOUTS_COPY,
    );
    const warn = r.find((x) => x.id === "warnings");
    expect(warn?.value).toBe("2");
    expect(warn?.tone).toBe("warn");
  });
});

// The caption returns a CODE and its arguments, never a sentence — the wording is `GeoStudio.tsx`'s, from
// `caption.*` / `status.*`. Asserted that way here for the same reason `lib/cloudArchitect.test.ts` is:
// these are checks on which state the trial is in, and an assertion on assembled English would tie every
// one of them to a copy edit while proving nothing about the state machine.
describe("caption meta", () => {
  it("says not run before anything has run", () => {
    expect(geoCaptionMeta(trial("a"), FMT)).toEqual({ code: "notRun" });
  });

  it("reports live progress while a run is in flight", () => {
    expect(geoCaptionMeta(trial("a", {}, { status: "running", progress: 0.62 }), FMT)).toEqual({
      code: "running",
      args: { percent: 62 },
    });
  });

  it("passes a failure through verbatim instead of smoothing it to 'complete'", () => {
    // A run STATUS, not a caption code — which is how the renderer knows to word it from `status.*`.
    expect(geoCaptionMeta(trial("a", {}, { status: "failed" }), FMT)).toEqual({ code: "failed" });
    expect("failed" in GEO_CAPTION_CODES).toBe(false);
  });

  it("names the live simulation ahead of a batch run, and counts what is advancing", () => {
    const state = {
      status: "complete",
      sim: {
        periods: 4,
        periodLabel: "day",
        stages: [
          { id: "flow@nation", label: "L", level: "nation", executing: true, reason: "" },
          { id: "game@nation", label: "L", level: "nation", executing: false, reason: "r" },
        ],
        couplings: [],
        series: [],
      },
    };
    expect(geoCaptionMeta(trial("a", {}, state), FMT)).toEqual({
      code: "advancing",
      args: { running: 1, total: 2, periods: 4, period: "day" },
    });
  });

  it("says DECLARED-NOT-EXECUTING when the dynamics are declared and nothing steps them", () => {
    const stage = { id: "flow@nation", label: "L", level: "nation", executing: false, reason: "r" };
    const state = {
      sim: { periods: 0, periodLabel: "period", stages: [stage, stage], couplings: [], series: [] },
    };
    expect(geoCaptionMeta(trial("a", {}, state), FMT)).toEqual({
      code: "declaredNotExecuting",
      args: { count: 2 },
    });
  });

  it("drops the unnamed rate period rather than saying 't+4period'", () => {
    const state = {
      sim: {
        periods: 4,
        periodLabel: "period",
        stages: [{ id: "f", label: "L", level: "nation", executing: true, reason: "" }],
        couplings: [],
        series: [],
      },
    };
    expect(geoCaptionMeta(trial("a", {}, state), FMT).args?.period).toBe("");
  });
});

describe("definition facts", () => {
  const factsOf = (t: StudioTrial) => geoDefinitionFacts(t, FACTS_COPY);

  it("names the baseline as the run with no events rather than as a blank field", () => {
    const facts = factsOf(trial(BASELINE_TRIAL));
    expect(facts.find((f) => f.label === FACTS_COPY.scenario)?.value).toBe(
      FACTS_COPY.scenarioBaseline,
    );
  });

  it("names the RUN that produced the numbers — a result whose inputs you cannot find is not evidence", () => {
    const facts = factsOf(
      trial("s", { model: "models/gravity.geomodel.tsx" }, { simulation: "sims/x/run-3.simulation" }),
    );
    // The file names are DATA, read off the paths — the only thing the copy bag words is the label.
    expect(facts.find((f) => f.label === FACTS_COPY.run)?.value).toBe("run-3.simulation");
    expect(facts.find((f) => f.label === FACTS_COPY.model)?.value).toBe("gravity.geomodel.tsx");
  });

  it("says a model is not set rather than rendering an empty cell", () => {
    expect(factsOf(trial("s")).find((f) => f.label === FACTS_COPY.model)?.value).toBe(
      FACTS_COPY.modelUnset,
    );
  });

  it("words a run's STATUS instead of printing the raw enum it is stored as", () => {
    // `status: "queued"` reached the pane verbatim before, which is a machine value on a human's screen.
    expect(
      factsOf(trial("s", {}, { status: "queued" })).find((f) => f.label === FACTS_COPY.status)
        ?.value,
    ).toBe("«status:queued»");
  });
});

describe("state access", () => {
  it("reads an absent state as empty rather than throwing mid-render", () => {
    expect(stateOf(trial("a"))).toEqual({});
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A tile is (trial, view mode); the data source is a shareable trial property
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("the trial roster", () => {
  const scenarios = [
    "geo/scenarios/hormuz-closure/s.scenario.tsx",
    "geo/scenarios/tariff-round/s.scenario.tsx",
  ];

  it("migrates a document that has never had a roster to exactly the cohort it used to show", () => {
    // The old projection was baseline + one trial per scenario file, keyed by the file path. Reproducing
    // it exactly is what makes an old geo project open meaning the same thing.
    const seeded = seedTrialRoster(scenarios, "«baselineName»");
    expect(seeded.map((t) => t.id)).toEqual([BASELINE_TRIAL, ...scenarios]);
    // The baseline is NAMED by the caller; a scenario trial is named by its own folder, which is data.
    expect(seeded[0]!.name).toBe("«baselineName»");
    expect(seeded[1]!.name).toBe("hormuz closure");
    expect(seeded[1]!.params.scenario).toBe(scenarios[0]);
    expect(seeded[0]!.params.scenario).toBe("");
  });

  it("distinguishes 'never had a roster' from 'the cohort is empty'", () => {
    // A migration must not re-grow a trial per scenario file every time a deliberately emptied experiment
    // is opened, so the two cases cannot both be an empty array.
    expect(parseTrialRoster(undefined)).toBeNull();
    expect(parseTrialRoster({ trials: [] })).toBeNull();
    expect(parseTrialRoster([])).toEqual([]);
  });

  it("carries a persisted roster back with its parameters, names and visibility intact", () => {
    const roster = parseTrialRoster([
      {
        id: "t1",
        name: "Under sanctions",
        visible: false,
        params: { source: "layers/a.geolayer.tsx", dynamics: ["impact"] },
      },
      { id: "t2", params: {} },
    ]);
    expect(roster).toHaveLength(2);
    expect(roster![0]).toMatchObject({ id: "t1", name: "Under sanctions", visible: false });
    expect(roster![0]!.params.source).toBe("layers/a.geolayer.tsx");
    // A hidden trial is still on the bench: hiding is not deleting.
    expect(roster![1]!.visible).toBe(true);
  });

  it("skips a record with no id rather than inventing one that no tile could address", () => {
    expect(parseTrialRoster([{ name: "nameless" }, { id: "ok" }])!.map((t) => t.id)).toEqual([
      "ok",
    ]);
  });

  it("carries an unnamed record's ABSENCE of a name rather than inventing an English one", () => {
    // This runs in the store, where there is no translator and none can be given one, so "" is the
    // absence and `GeoStudio.tsx` words it from `trials.untitled` — the same convention as a trial whose
    // source is "" reading the project's shared layer stack.
    expect(parseTrialRoster([{ id: "t1" }, { id: "t2", name: "" }])!.map((t) => t.name)).toEqual([
      "",
      "",
    ]);
  });

  it("lets TWO trials share ONE scenario and ONE source, differing only in dynamics", () => {
    // This is the shape the old one-trial-per-file projection made impossible, and it is the whole reason
    // the roster exists: same territory, same events, two computations.
    const shared = {
      scenario: "geo/scenarios/hormuz-closure/s.scenario.tsx",
      source: "layers/energy/oil.geolayer.tsx",
    };
    const records = trialRecords([
      trial("t1", { ...shared, dynamics: ["impact"] }),
      trial("t2", { ...shared, dynamics: ["impact", "game"] }),
    ]);
    expect(records.map((r) => r.params.scenario)).toEqual([shared.scenario, shared.scenario]);
    expect(records.map((r) => r.params.source)).toEqual([shared.source, shared.source]);
    expect(records[0]!.params.dynamics).not.toEqual(records[1]!.params.dynamics);
  });
});

describe("per-tile view mode", () => {
  it("draws the experiment's mode when a tile has not overridden it", () => {
    const doc = docOf([trial("a")], { mode: "table" });
    expect(geoViewMode(tileDocument(doc, "a"))).toBe("table");
  });

  it("falls to the globe only when nothing anywhere has named a mode", () => {
    expect(geoViewMode(docOf([trial("a")]))).toBe(DEFAULT_VIEW_MODE);
  });

  it("shows ONE source two ways: two trials over the same source, one a map and one a table", () => {
    // The pair (trial, view mode) is the tile's identity, and neither half has to be unique: these two
    // trials read the same layer and differ only in how they are drawn.
    const source = "layers/energy/oil.geolayer.tsx";
    const a = trial("a", { source });
    const b = trial("b", { source });
    let doc = docOf([a, b], { mode: "globe" });
    doc = patchTileView(doc, "a", { kind: "mode", value: "map" });
    doc = patchTileView(doc, "b", { kind: "mode", value: "table" });

    expect(paramsOf(a).source).toBe(paramsOf(b).source);
    expect(geoViewMode(tileDocument(doc, "a"))).toBe("map");
    expect(geoViewMode(tileDocument(doc, "b"))).toBe("table");
  });

  it("keeps a tile's mode out of its trial — switching a view never edits the experiment", () => {
    let doc = docOf([trial("a", { source: "layers/a.geolayer.tsx" })], { mode: "globe" });
    const before = trialRecords(doc.trials);
    doc = patchTileView(doc, "a", { kind: "mode", value: "chart" });
    // The parameters are byte-identical: a display choice is not an experimental variable, so Compare can
    // never report two tiles of one cohort as differing computations because one of them is a table.
    expect(trialRecords(doc.trials)).toEqual(before);
  });

  it("moves an un-overridden tile when the experiment's mode moves, and leaves an overridden one", () => {
    let doc = docOf([trial("a"), trial("b")], { mode: "globe" });
    doc = patchTileView(doc, "a", { kind: "mode", value: "table" });
    doc = { ...doc, view: { ...doc.view, mode: "map" } };
    expect(geoViewMode(tileDocument(doc, "a"))).toBe("table");
    expect(geoViewMode(tileDocument(doc, "b"))).toBe("map");
  });

  it("ignores a mode value this build cannot draw rather than rendering an empty tile", () => {
    const doc = patchTileView(docOf([trial("a")], { mode: "chart" }), "a", {
      kind: "mode",
      value: "hologram",
    });
    expect(geoViewMode(tileDocument(doc, "a"))).toBe(DEFAULT_VIEW_MODE);
  });
});

describe("territory display state", () => {
  it("defaults to no palette, national fill, borders ON and national borders", () => {
    const t = geoTerritoryDisplay(docOf([]));
    expect(t.palette.id).toBe("none");
    expect(t.fill.id).toBe("nation");
    expect(t.borders).toBe(true);
    expect(t.outline.id).toBe("nation");
  });

  it("chooses the fill layer and the border layer INDEPENDENTLY", () => {
    // "These countries are one bloc, and here are its members" — a single territory control could not say it.
    const t = geoTerritoryDisplay(
      docOf([], {
        options: { [TERRITORY_FILL_CONTROL]: "region", [TERRITORY_OUTLINE_CONTROL]: "nation" },
      }),
    );
    expect(t.fill.id).toBe("region");
    expect(t.outline.id).toBe("nation");
  });

  it("hides borders without touching the fill palette, and vice versa", () => {
    const noBorders = geoTerritoryDisplay(
      docOf([], {
        toggles: { [TERRITORY_BORDERS_CONTROL]: false },
        options: { [TERRITORY_PALETTE_CONTROL]: "mono" },
      }),
    );
    expect(noBorders.borders).toBe(false);
    expect(noBorders.palette.id).toBe("mono");

    const noFill = geoTerritoryDisplay(
      docOf([], { options: { [TERRITORY_PALETTE_CONTROL]: "none" } }),
    );
    expect(noFill.borders).toBe(true);
    expect(noFill.palette.colors).toHaveLength(0);
  });
});

describe("grid display state", () => {
  it("reads a document that has never had one as null, not as a default it would then persist", () => {
    expect(parseGeoDisplay(undefined)).toBeNull();
    expect(parseGeoDisplay("{}")).toBeNull();
  });

  it("keeps per-tile view modes and territory choices across a save/open round trip", () => {
    const saved = {
      ...defaultGeoDisplay(),
      mode: "map",
      options: { "tile:t1:mode": "table", [TERRITORY_FILL_CONTROL]: "region" },
      toggles: { [TERRITORY_BORDERS_CONTROL]: false },
    };
    const read = parseGeoDisplay(JSON.parse(JSON.stringify(saved)))!;
    expect(read.mode).toBe("map");
    expect(read.options["tile:t1:mode"]).toBe("table");
    expect(read.toggles[TERRITORY_BORDERS_CONTROL]).toBe(false);
  });

  it("keeps keys it does not recognise — they belong to controls a newer build declares", () => {
    const read = parseGeoDisplay({
      ...defaultGeoDisplay(),
      options: { "tile:t9:o:unknown-control": "x" },
      toggles: { "level:firm": true },
    })!;
    expect(read.options["tile:t9:o:unknown-control"]).toBe("x");
    expect(read.toggles["level:firm"]).toBe(true);
  });

  it("refuses a view mode it cannot render and states the default instead", () => {
    expect(parseGeoDisplay({ ...defaultGeoDisplay(), mode: "hologram" })!.mode).toBe(
      DEFAULT_VIEW_MODE,
    );
  });
});

// ── The experiment's parameter defaults ─────────────────────────────────────────────────────────────
//
// `components/studio/paramScope.ts` splits a parameter into ONE experiment-wide default on the document
// and a SPARSE per-trial override, so a trial that never touched a parameter follows the default and moving
// the default moves it. That contract needs both halves of a round trip, and geo only ever had one: the
// projection never wrote `doc.meta` and the studio's `onChange` never read `next.meta`, so setting an
// experiment default wrote a value onto a document that was rebuilt from the store on the next render. It
// vanished with no error, no log and no visible symptom other than every trial quietly computing with the
// studio's seed value instead of the one the user set.

describe("the experiment's parameter defaults survive the projection round trip", () => {
  it("projects a persisted default onto `doc.meta` where the parameter cascade reads it", () => {
    const display = {
      ...defaultGeoDisplay(),
      paramDefaults: { elasticity: 0.9, complementarity: 0.4 },
    };
    const doc = StudioDocument.parse({
      ...emptyStudioDocument("geo"),
      meta: geoDocumentMeta(display),
    });
    expect(experimentDefaults(doc)).toEqual({ elasticity: 0.9, complementarity: 0.4 });
    // …and a trial that overrides nothing computes with it, which is the whole point of the cascade.
    const t = trial("t", {});
    expect(paramsOf(resolveTrialParams(doc, t)).elasticity).toBe(0.9);
  });

  it("reads an edited document's defaults back out, which is the half `onChange` was missing", () => {
    const before = StudioDocument.parse({
      ...emptyStudioDocument("geo"),
      meta: geoDocumentMeta(defaultGeoDisplay()),
    });
    const edited = setExperimentDefaults(before, { horizonMonths: 36 });
    expect(geoParamDefaults(edited)).toEqual({ horizonMonths: 36 });
    // The round trip closes: what came back out goes into the display record and projects to the same doc.
    const persisted = { ...defaultGeoDisplay(), paramDefaults: geoParamDefaults(edited) };
    expect(
      experimentDefaults(
        StudioDocument.parse({ ...emptyStudioDocument("geo"), meta: geoDocumentMeta(persisted) }),
      ),
    ).toEqual({
      horizonMonths: 36,
    });
  });

  it("CONTROL: without carrying `meta`, the default is discarded and the trial falls back to the seed", () => {
    // This is the exact bug, reproduced: project the document WITHOUT the defaults and a trial that
    // overrode nothing silently computes with 0.6 rather than the 0.9 the experiment was set to.
    const edited = setExperimentDefaults(emptyStudioDocument("geo"), { elasticity: 0.9 });
    const dropped = StudioDocument.parse({ ...emptyStudioDocument("geo"), meta: {} });
    expect(paramsOf(resolveTrialParams(edited, trial("t", {}))).elasticity).toBe(0.9);
    expect(paramsOf(resolveTrialParams(dropped, trial("t", {}))).elasticity).toBe(
      geoSeedParams().elasticity,
    );
  });

  it("survives the WORKSPACE round trip, so it is still there when the project is reopened", () => {
    const saved = {
      ...defaultGeoDisplay(),
      paramDefaults: { elasticity: 0.75, body: { nested: true } },
    };
    const read = parseGeoDisplay(JSON.parse(JSON.stringify(saved)))!;
    expect(read.paramDefaults).toEqual({ elasticity: 0.75, body: { nested: true } });
    // A document written before defaults were persisted reads as "no defaults", not as a crash.
    expect(parseGeoDisplay({ mode: "map" })!.paramDefaults).toEqual({});
  });

  it("a trial's own override still wins over the experiment's default", () => {
    const display = { ...defaultGeoDisplay(), paramDefaults: { elasticity: 0.9 } };
    const doc = StudioDocument.parse({
      ...emptyStudioDocument("geo"),
      meta: geoDocumentMeta(display),
    });
    expect(paramsOf(resolveTrialParams(doc, trial("t", { elasticity: 0.2 }))).elasticity).toBe(0.2);
  });
});
