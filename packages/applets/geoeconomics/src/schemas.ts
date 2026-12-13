import type { NodeType } from "@commandagi/primitives";
import { resolveNodeKind } from "@commandagi/node-kinds";
// Geoeconomics — the FILE-TYPE SUBSTRATE. Everything meaningful in the applet is a typed file, and this
// module is the single source of truth for what those files are, how they validate, and how the applet's
// generic machinery (the file tree, the "open a file → do the right thing" router, the dependency graph)
// discovers them. Nothing here touches React or the host platform — it is pure, versioned, server-safe
// domain schema so the same definitions could back an agent, a test, or the UI.
//
// Design rules (mirrors the host platform's "everything is a file" model):
//   • Every domain object is held as a `GeoeconomicsFile<type, data>`: a stable id, a human name, a
//     `schemaVersion`, a typed `data` payload, and cross-file `references` by path.
//   • A DOCUMENT a person or an agent writes is code (docs/formats.md § the ontology's files): the project's
//     `<name>.geo.tsx`, a shock's `<name>.shock.tsx`, a scenario's `<name>.scenario.tsx`, a model's manifest
//     `<name>.geomodel.tsx`, a parameter set's `<name>.geoparams.tsx`, a layer's `<name>.geolayer.tsx`, a formula's
//     `<name>.geoformula.tsx`, a saved view's `<name>.geoview.tsx`, a report's `<name>.georeport.tsx` and a graph's
//     `<name>.geograph.tsx`. Running one gives this envelope, and
//     an edit of the envelope is written back into the code (`./code-files.ts`). The code holds no times: the
//     file's own say when it changed, so `createdAt` and `updatedAt` are absent from what code declares.
//   • A RECORD a run or an import writes stays JSON: a `.simulation` (a run's result) and a `.dataset` (an
//     import's rows). So does the studio's `.workspace`: what the studio records of where a person left off (its
//     tabs, open files, camera and scrubber), written whole when the pane closes.
//   • Files reference one another by PATH (adapter-resolved), never by embedding. A layer points at a
//     `.dataset`; a scenario points at its shocks, models and parameter sets; a `.simulation` records the
//     exact input files it ran against.
//   • Adding a new file type = add a schema here + one row in FILE_TYPES. No other code changes shape.

import { VALUE_GRADES, type ValueGrade } from "@commandagi/geo-core/observation";
import { z } from "zod";

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Base envelope + shared value types
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A cross-file reference: another file addressed by path (relative to the referrer or project-absolute)
 *  with a role so the dependency graph knows WHY it is referenced (a layer's source dataset, a scenario's
 *  model, …). Resolution is the host adapter's job — this layer only records the edge. */
export const fileReferenceSchema = z.object({
  role: z.string(),
  path: z.string(),
  /** Optional content hash captured at reference time — a simulation freezes its inputs this way. */
  hash: z.string().optional(),
});
export type FileReference = z.infer<typeof fileReferenceSchema>;

/** The base envelope every geoeconomics file shares. Concrete files intersect this with a literal `type`
 *  and a typed `data`. */
export const baseFileSchema = z.object({
  type: z.string(),
  schemaVersion: z.string(),
  id: z.string(),
  name: z.string(),
  // Absent from a document in code: its times are the file's own.
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  references: z.array(fileReferenceSchema).optional(),
  metadata: z.record(z.unknown()).optional(),
});

/**
 * Whether a displayed value is measured, modelled, or missing — surfaced in every legend + the Sources
 * tab so a user never mistakes a forecast for an observation.
 *
 * The VOCABULARY is `@commandagi/geo-core`'s {@link ValueGrade} and this file no longer restates it.
 * It was written here first and the substrate copied it verbatim, which is precisely the state in
 * which two lists drift: the next grade — `withheld`, say, for a source that has the number and will
 * not publish it — would be added to whichever file its author happened to be in, and a `.dataset`
 * carrying it would then validate in the studio and fail to parse in the substrate, or the reverse.
 * Deriving the zod enum from the substrate's tuple makes a one-sided addition a compile error at
 * every render site that switches on this type, instead of a runtime parse failure in one direction.
 *
 * What did NOT move is the SCHEMA. `geo-core` is zero-dependency by construction and cannot hold a
 * zod object; the applet's files are zod-validated documents. So the grade list has one owner and the
 * validator stays here, which is the split the two packages' constraints actually allow.
 */
export const valueQualitySchema = z.enum(VALUE_GRADES);
export type ValueQuality = ValueGrade;

export const provenanceSchema = z.object({
  source: z.string(),
  sourceUrl: z.string().optional(),
  license: z.string().optional(),
  retrievedAt: z.string().optional(),
  /** Human-readable lineage of transforms applied since the raw source. */
  transformations: z.array(z.string()).optional(),
});
export type Provenance = z.infer<typeof provenanceSchema>;

const isoDate = z.string(); // ISO-8601; kept loose so partial dates ("2028") are allowed.
export const temporalCoverageSchema = z.object({ start: isoDate, end: isoDate });
export type TemporalCoverage = z.infer<typeof temporalCoverageSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// .dataset — a table of values keyed by (entity, date), with units + coverage + provenance
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One observation: a value for an entity (ISO country code / port id / …) at a point in time. Kept
 *  denormalised + explicit so a dataset is human-readable and diff-able. */
export const observationSchema = z.object({
  entity: z.string(),
  date: isoDate.optional(),
  value: z.number().nullable(),
  quality: valueQualitySchema.optional(),
  /** Optional per-observation uncertainty (± in the value's units). */
  stdev: z.number().optional(),
});
export type Observation = z.infer<typeof observationSchema>;

export const datasetDataSchema = z.object({
  units: z.string(),
  /** What each `entity` id refers to — drives which geometry the layer binds to. */
  entityKind: z.enum([
    "country",
    "region",
    "city",
    "port",
    "chokepoint",
    "facility",
    "mine",
    "route",
    "commodity",
    /** A point anywhere: each entity is a place the dataset's `places` names (a census tract's centre of
     *  population, a power plant), not one of the built-in world's. */
    "place",
  ]),
  temporalResolution: z.enum(["none", "annual", "quarterly", "monthly", "daily"]).default("none"),
  temporalCoverage: temporalCoverageSchema.optional(),
  provenance: provenanceSchema,
  /** Inline observations. (Large datasets would reference host object storage via `storageRef`; inline
   *  is used here so demo + user files travel as one readable artifact.) */
  observations: z.array(observationSchema),
  storageRef: z.string().optional(),
  /**
   * Where the dataset's own entities are, when the built-in world does not place them (`entityKind: "place"`):
   * each id's point and what the source says about it (a plant's fuel, a tract's county). A planning model reads
   * them to find what lies in a shock's footprint (`planning/places.ts`).
   */
  places: z
    .record(
      z.object({
        lat: z.number(),
        lng: z.number(),
        name: z.string().optional(),
        country: z.string().optional(),
        attributes: z.record(z.union([z.string(), z.number()])).optional(),
      }),
    )
    .optional(),
});
export type DatasetData = z.infer<typeof datasetDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.geoformula.tsx — a derived quantity computed from other datasets/formulas
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const formulaDataSchema = z.object({
  /** Named inputs → the dataset/formula path each resolves to. */
  inputs: z.record(z.string()),
  /** A restricted arithmetic expression over the input names (see lib/formula.ts for the evaluator). */
  expression: z.string(),
  outputUnit: z.string(),
  missingValue: z.enum(["propagate", "zero", "skip"]).default("propagate"),
});
export type FormulaData = z.infer<typeof formulaDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.geolayer.tsx — how a dataset/formula is rendered on the map (configuration, never duplicated data)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const colorStopSchema = z.object({ t: z.number(), color: z.string() });

export const layerScaleSchema = z.object({
  kind: z.enum(["linear", "log", "quantile", "diverging"]).default("linear"),
  domain: z.tuple([z.number(), z.number()]).optional(), // auto when absent
  ramp: z.array(colorStopSchema).default([]),
});
export type LayerScale = z.infer<typeof layerScaleSchema>;

export const layerDataSchema = z.object({
  /** Which registered renderer draws this layer (choropleth / symbol / arc / point / …). */
  renderer: z.string(),
  category: z.string(),
  /** Source is EITHER a dataset path (`sourceDataset`) OR an inline formula path. */
  sourceDataset: z.string().optional(),
  sourceFormula: z.string().optional(),
  /** For arc renderers: a dataset of origin→dest flows lives in `sourceDataset` with special entity ids. */
  scale: layerScaleSchema,
  opacity: z.number().min(0).max(1).default(0.9),
  visible: z.boolean().default(true),
  /** Legend + provenance surfacing. */
  units: z.string().optional(),
  /** Optional value filter (only render entities whose value is within [min,max]). */
  filter: z.tuple([z.number(), z.number()]).optional(),
  /** Normalise each value by another dataset (ratio map) — path to the denominator dataset. */
  normalizeBy: z.string().optional(),
  zoomRange: z.tuple([z.number(), z.number()]).optional(),
});
export type LayerData = z.infer<typeof layerDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.shock.tsx — one scenario intervention / exogenous shock (its envelope type is `geoeconomics/event`)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const eventTypeSchema = z.enum([
  "tariff",
  "sanction",
  "export-control",
  "port-closure",
  "route-disruption",
  "pipeline-disruption",
  "production-shock",
  "demand-shock",
  "commodity-shock",
  "infrastructure",
  "capacity-expansion",
  "interest-rate",
  "currency",
  "tax",
  "subsidy",
  "trade-agreement",
  "political-crisis",
  "conflict",
  "ceasefire",
  "migration-policy",
  "natural-disaster",
  "technology-adoption",
  "productivity",
  "reserve-accumulation",
  "reserve-release",
  "supply-chain-relocation",
]);
export type EventType = z.infer<typeof eventTypeSchema>;

export const eventDataSchema = z.object({
  eventType: eventTypeSchema,
  /** Entities (country/port/commodity ids) or geometry this event targets. */
  targets: z.array(z.string()),
  start: isoDate,
  /** Duration in months (0 = permanent step change). */
  durationMonths: z.number().default(0),
  /** Shock magnitude as a signed fraction (−0.3 = 30% reduction) unless the event type says otherwise. */
  magnitude: z.number(),
  probability: z.number().min(0).max(1).default(1),
  implementationLagMonths: z.number().default(0),
  enabled: z.boolean().default(true),
  /** Which model variables this event perturbs + through what transmission channels (informational; the
   *  model decides the actual math, but authoring these makes the causal trace legible). */
  affectedVariables: z.array(z.string()).default([]),
  transmissionChannels: z.array(z.string()).default([]),
  notes: z.string().optional(),
});
export type EventData = z.infer<typeof eventDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.geomodel.tsx / <name>.geoparams.tsx — a model manifest + a reusable parameter set
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const modelDataSchema = z.object({
  /** The registered runtime that executes this model (see lib/models.ts). */
  runtime: z.string(),
  version: z.string(),
  /** Event types this model knows how to respond to. */
  compatibleEvents: z.array(eventTypeSchema),
  /**
   * The parameters this model takes, by name — the bounds `calibration.ts` grid-searches and the
   * defaults a run starts from.
   *
   * `label` is OPTIONAL, and no first-party model writes one. It was required, which forced every
   * seeder to author an English display name for a field nothing renders: the only readers of this
   * record are `calibrate` / `buildGrid` (min, default, max) and the default-parameter map in
   * `project-operations.ts`, none of which look at `label`. A required display string that no surface
   * displays is a translation obligation with no user on the other end, so it stays available for a
   * document that genuinely carries one and is never demanded of a document that does not.
   */
  parameterSchema: z.record(
    z.object({
      label: z.string().optional(),
      default: z.number(),
      min: z.number(),
      max: z.number(),
    }),
  ),
  assumptions: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
  citations: z.array(z.string()).default([]),
  /** Calibration result — fitted parameters + fit metrics from backtesting against historical episodes.
   *  Absent until the model is calibrated. */
  validation: z
    .object({
      calibratedAt: z.string(),
      params: z.record(z.number()),
      mae: z.number(),
      directionAccuracy: z.number(),
      episodes: z.array(z.string()),
    })
    .optional(),
});
export type ModelData = z.infer<typeof modelDataSchema>;

export const paramsDataSchema = z.object({
  forModel: z.string(),
  values: z.record(z.number()),
});
export type ParamsData = z.infer<typeof paramsDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.scenario.tsx — a user scenario: shocks + models + parameters, optionally branched from a parent
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const scenarioDataSchema = z.object({
  baselineDate: isoDate,
  timeHorizon: temporalCoverageSchema,
  parentScenario: z.string().nullable().default(null),
  events: z.array(z.string()).default([]), // paths to .shock.tsx files
  models: z.array(z.string()).default([]), // paths to .geomodel.tsx files
  parameterSets: z.array(z.string()).default([]), // paths to .geoparams.tsx files
  tags: z.array(z.string()).default([]),
});
export type ScenarioData = z.infer<typeof scenarioDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// .simulation — an immutable run manifest with streamed outputs: a record, so JSON
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const simulationDataSchema = z.object({
  scenarioPath: z.string(),
  scenarioHash: z.string(),
  /** The exact input files + hashes this run consumed (reproducibility). */
  inputs: z.array(fileReferenceSchema),
  seed: z.number(),
  status: z.enum(["queued", "running", "complete", "failed", "cancelled"]),
  progress: z.number().min(0).max(1).default(0),
  startedAt: isoDate,
  finishedAt: isoDate.optional(),
  warnings: z.array(z.string()).default([]),
  /** Structured, model-emitted outputs (deltas per entity + a causal trace). Kept inline so a run is a
   *  self-contained, openable artifact. */
  output: z
    .object({
      /** Per-entity delta rows vs baseline: { entity, variable, baseline, scenario, deltaPct }. */
      deltas: z.array(
        z.object({
          entity: z.string(),
          variable: z.string(),
          baseline: z.number(),
          scenario: z.number(),
          deltaPct: z.number(),
          /** The scenario's 10th and 90th percentiles over the run's draws, when the model draws its uncertain
           *  parameters (a planning model does); `scenario` is then the median. */
          low: z.number().optional(),
          high: z.number().optional(),
          /** The unit of `baseline` and `scenario`, when the model states it. */
          unit: z.string().optional(),
          /** The entity in words, when the data names it (a plant's name). */
          label: z.string().optional(),
        }),
      ),
      /** A causal trace: ordered propagation steps the model attributed the result to. */
      causal: z.array(
        z.object({
          step: z.string(),
          contribution: z.number(),
          via: z.string(),
          model: z.string(),
        }),
      ),
      /** Time series per (entity, variable): [{ date, value }]. */
      series: z.array(
        z.object({
          entity: z.string(),
          variable: z.string(),
          points: z.array(z.object({ date: isoDate, value: z.number() })),
        }),
      ),
    })
    .optional(),
  /** The datasets the model read, by the role it asked for, with the rows it was given and where they came from. */
  reads: z
    .array(
      z.object({
        role: z.string(),
        path: z.string(),
        source: z.string(),
        sourceUrl: z.string().optional(),
        license: z.string().optional(),
        retrievedAt: z.string().optional(),
        units: z.string(),
        rows: z.array(z.object({ entity: z.string(), date: z.string(), value: z.number() })),
      }),
    )
    .default([]),
  /** One line per read: the source, its address, its licence, when it was retrieved and how many rows were read. */
  citations: z.array(z.string()).default([]),
  /** The model's assumptions and what it does not know, as its manifest said them when the run ran, so a run read
   *  later says what it assumed even after the model's file changes. */
  assumptions: z.array(z.string()).optional(),
  limitations: z.array(z.string()).optional(),
  /** How many draws of the uncertain parameters the run made (a planning model's Monte Carlo). */
  draws: z.number().optional(),
});
export type SimulationData = z.infer<typeof simulationDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.geoview.tsx / .workspace — a saved view (a document) and the studio's own state (a record)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const cameraSchema = z.object({
  centerLng: z.number(),
  centerLat: z.number(),
  scale: z.number(),
});
export type Camera = z.infer<typeof cameraSchema>;

export const timelineStateSchema = z.object({
  current: isoDate,
  range: temporalCoverageSchema,
  playing: z.boolean().default(false),
});
export type TimelineState = z.infer<typeof timelineStateSchema>;

export const selectionSchema = z.object({ kind: z.string(), id: z.string() }).nullable();
export type Selection = z.infer<typeof selectionSchema>;

export const viewDataSchema = z.object({
  camera: cameraSchema,
  enabledLayers: z.array(z.string()).default([]), // layer paths, in draw order
  layerOverrides: z
    .record(z.object({ opacity: z.number().optional(), visible: z.boolean().optional() }))
    .default({}),
  selection: selectionSchema.default(null),
  timeline: timelineStateSchema,
  comparison: z
    .object({ enabled: z.boolean(), scenarioPath: z.string().nullable() })
    .default({ enabled: false, scenarioPath: null }),
});
export type ViewData = z.infer<typeof viewDataSchema>;

export const workspaceDataSchema = z.object({
  lhsTab: z.string().default("files"),
  rhsTab: z.string().default("inspect"),
  view: viewDataSchema,
  openFiles: z.array(z.string()).default([]),
  activeScenario: z.string().nullable().default(null),
});
export type WorkspaceData = z.infer<typeof workspaceDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// <name>.geo.tsx (the manifest) / <name>.georeport.tsx / <name>.geograph.tsx
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export const projectDataSchema = z.object({
  defaultWorkspace: z.string().optional(),
  defaultDateRange: temporalCoverageSchema,
  defaultCamera: cameraSchema,
  description: z.string().optional(),
});
export type ProjectData = z.infer<typeof projectDataSchema>;

export const reportBlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("markdown"), text: z.string() }),
  z.object({
    kind: z.literal("ref"),
    refType: z.string(),
    path: z.string(),
    frozen: z.boolean().default(false),
    title: z.string().optional(),
    /** When frozen: the rendered summary + source hash captured at freeze time (live refs ignore these). */
    snapshot: z.string().optional(),
    hash: z.string().optional(),
  }),
]);
export const reportDataSchema = z.object({ blocks: z.array(reportBlockSchema).default([]) });
export type ReportData = z.infer<typeof reportDataSchema>;

export const graphDataSchema = z.object({
  nodes: z.array(z.object({ id: z.string(), label: z.string(), kind: z.string().optional() })),
  edges: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      weight: z.number().optional(),
      label: z.string().optional(),
    }),
  ),
});
export type GraphData = z.infer<typeof graphDataSchema>;

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The file-type REGISTRY — one row per type. Adding a type is adding a row here.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface GeoFileTypeDef<D = unknown> {
  /** Canonical `type` string stored in the file envelope, e.g. "geoeconomics/layer". */
  type: string;
  /** Stored filesystem type; independent of the domain envelope discriminator. */
  nodeType: NodeType;
  /** The name ending of a new file (no dot): `shock.tsx` for a document in code, `simulation` for a record. */
  ext: string;
  label: string;
  /** Semantic icon key (@commandagi/ui Icons.*). */
  icon: string;
  /** Zod schema for the `data` payload. */
  schema: z.ZodType<D>;
}

function def<D>(d: GeoFileTypeDef<D>): GeoFileTypeDef<D> {
  return d;
}

export const FILE_TYPES = {
  project: def({
    type: "geoeconomics/project",
    nodeType: "geo-project",
    ext: "geo.tsx",
    label: "Project",
    icon: "Rocket",
    schema: projectDataSchema,
  }),
  dataset: def({
    type: "geoeconomics/dataset",
    nodeType: "ext:geo-dataset",
    ext: "dataset",
    label: "Dataset",
    icon: "Layers",
    schema: datasetDataSchema,
  }),
  formula: def({
    type: "geoeconomics/formula",
    nodeType: "geo-formula",
    ext: "geoformula.tsx",
    label: "Formula",
    icon: "Code",
    schema: formulaDataSchema,
  }),
  layer: def({
    type: "geoeconomics/layer",
    nodeType: "geo-layer",
    ext: "geolayer.tsx",
    label: "Layer",
    icon: "Globe",
    schema: layerDataSchema,
  }),
  event: def({
    type: "geoeconomics/event",
    nodeType: "geo-shock",
    ext: "shock.tsx",
    label: "Shock",
    icon: "Flame",
    schema: eventDataSchema,
  }),
  model: def({
    type: "geoeconomics/model",
    nodeType: "geo-model",
    ext: "geomodel.tsx",
    label: "Model",
    icon: "Wrench",
    schema: modelDataSchema,
  }),
  params: def({
    type: "geoeconomics/params",
    nodeType: "geo-params",
    ext: "geoparams.tsx",
    label: "Parameters",
    icon: "Settings",
    schema: paramsDataSchema,
  }),
  scenario: def({
    type: "geoeconomics/scenario",
    nodeType: "geo-scenario",
    ext: "scenario.tsx",
    label: "Scenario",
    icon: "Fork",
    schema: scenarioDataSchema,
  }),
  simulation: def({
    type: "geoeconomics/simulation",
    nodeType: "ext:geo-simulation",
    ext: "simulation",
    label: "Simulation",
    icon: "Play",
    schema: simulationDataSchema,
  }),
  view: def({
    type: "geoeconomics/view",
    nodeType: "geo-view",
    ext: "geoview.tsx",
    label: "View",
    icon: "Crosshair",
    schema: viewDataSchema,
  }),
  workspace: def({
    type: "geoeconomics/workspace",
    nodeType: "ext:geo-workspace",
    ext: "workspace",
    label: "Workspace",
    icon: "Grid",
    schema: workspaceDataSchema,
  }),
  report: def({
    type: "geoeconomics/report",
    nodeType: "geo-report",
    ext: "georeport.tsx",
    label: "Report",
    icon: "FileText",
    schema: reportDataSchema,
  }),
  graph: def({
    type: "geoeconomics/graph",
    nodeType: "geo-graph",
    ext: "geograph.tsx",
    label: "Graph",
    icon: "Graph",
    schema: graphDataSchema,
  }),
} as const;

export type GeoFileTypeKey = keyof typeof FILE_TYPES;

/** Select the domain codec using the node's stored filesystem type. */
export function geoTypeForNodeType(type: NodeType): GeoFileTypeKey | null {
  return (Object.keys(FILE_TYPES) as GeoFileTypeKey[]).find((key) => FILE_TYPES[key].nodeType === type) ?? null;
}

/** The file type a path names, by its name (`closure.shock.tsx` is a shock); null for a file of no geo type. */
export function geoTypeForPath(path: string): GeoFileTypeKey | null {
  return geoTypeForNodeType(resolveNodeKind({ name: path.split("/").pop() ?? path }).id);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The on-disk file shape + a validating parser
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A geo file as it is held: the envelope `baseFileSchema` declares, with the `data` of its type. */
export type GeoFile<K extends GeoFileTypeKey = GeoFileTypeKey> = z.infer<typeof baseFileSchema> & { data: DataForKey<K> };

export type DataForKey<K extends GeoFileTypeKey> = z.infer<(typeof FILE_TYPES)[K]["schema"]>;

export const CURRENT_SCHEMA_VERSION = "1.0";

export interface ParseResult<K extends GeoFileTypeKey> {
  ok: boolean;
  key: K | null;
  file: GeoFile<K> | null;
  error: string | null;
}

/** Parse + validate a JSON file body against its type schema. Returns a structured result (never throws)
 *  so the UI can render an explicit invalid-file state. */
export function parseGeoFile(body: string): ParseResult<GeoFileTypeKey> {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (e) {
    return { ok: false, key: null, file: null, error: `Invalid JSON: ${(e as Error).message}` };
  }
  const base = baseFileSchema.safeParse(json);
  if (!base.success)
    return {
      ok: false,
      key: null,
      file: null,
      error: `Malformed file envelope: ${base.error.issues[0]?.message ?? "?"}`,
    };
  const key = (Object.keys(FILE_TYPES) as GeoFileTypeKey[]).find((candidate) => FILE_TYPES[candidate].type === base.data.type);
  if (!key) return { ok: false, key: null, file: null, error: `Unknown geoeconomics envelope type "${base.data.type}"` };
  const dataSchema = FILE_TYPES[key].schema as z.ZodType<DataForKey<GeoFileTypeKey>>;
  const parsed = dataSchema.safeParse((json as { data?: unknown }).data);
  if (!parsed.success)
    return {
      ok: false,
      key,
      file: null,
      error: `Invalid ${FILE_TYPES[key].label} data: ${parsed.error.issues[0]?.path.join(".")} — ${parsed.error.issues[0]?.message}`,
    };
  return { ok: true, key, file: { ...(json as GeoFile), data: parsed.data }, error: null };
}

/** Serialize a geo file to a stable, human-readable JSON body. */
export function serializeGeoFile(file: GeoFile): string {
  return JSON.stringify(file, null, 2);
}

/** Build a fresh file envelope for a given type. `now` is injected (the applet never calls Date.now in
 *  domain code so it stays deterministic under test/fixtures). */
export function makeGeoFile<K extends GeoFileTypeKey>(
  key: K,
  name: string,
  id: string,
  data: DataForKey<K>,
  now: string,
): GeoFile<K> {
  return {
    type: FILE_TYPES[key].type,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    data,
  };
}
