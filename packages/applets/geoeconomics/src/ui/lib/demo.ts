// The DEMONSTRATION PROJECT — a realistic geoeconomics project written through the SAME adapter + schemas
// user content uses (spec §20: demo is not fake frontend state, it is real files). Numbers are
// order-of-magnitude realistic public figures used to exercise the full path (layers → scenario → model
// → simulation → comparison); they are illustrative, not a data feed.
//
// It is written into an EXISTING project's folder, only when a user asks for it. It used to seed itself
// on first visit into a hard-coded `geoeconomics/` directory — the same create-on-visit reflex the URL
// migration exists to kill (docs/product/APP_URLS.md §4). The `.geo.tsx` manifest is the document the route
// resolved, so this never writes one.

import {
  makeGeoFile,
  serializeGeoFile,
  type DataForKey,
  type GeoFileTypeKey,
} from "@commandagi/app-geoeconomics/schemas";
import { modelManifest } from "@commandagi/app-geoeconomics/models";
import { geoFileName } from "@commandagi/app-geoeconomics/code-files";
import type { GeoeconomicsHostAdapter } from "./host";

let seq = 0;

/** Translations needed for demo project generation. */
export interface DemoProjectTranslations {
  /** Dataset provenance sources */
  energyOilProductionSource: string;
  energyImportDependencySource: string;
  industrialOutputSource: string;
  gdpSource: string;
  semiconductorExposureSource: string;
  chopointthroughputSource: string;
  oilFlowsSource: string;
  fabCapacitySource: string;
  mineralOutputSource: string;
  inflationSource: string;
  rareEarthExposureSource: string;
  /** Output units */
  gdpShare: string;
  /** Scenario event notes */
  hormuzClosureNote: string;
  rareEarthExportControlsNote: string;
  usChinaTariffsNote: string;
  regionalEnergyShockNote: string;
}

/** Write one typed file at `path` through the adapter. */
async function put<K extends GeoFileTypeKey>(
  host: GeoeconomicsHostAdapter,
  key: K,
  path: string,
  data: DataForKey<K>,
  now: string,
  extra?: {
    role?: string;
    references?: { role: string; path: string }[];
    /** The dataset's part in a trial's flow network, and the rate's own denominator — see `lib/network.ts`. */
    networkRole?: string;
    ratePeriod?: string;
  },
) {
  const file = makeGeoFile(key, geoFileName(path), `demo_${key}_${++seq}`, data, now);
  if (extra?.role || extra?.networkRole || extra?.ratePeriod) {
    file.metadata = {
      ...(extra.role ? { role: extra.role } : {}),
      ...(extra.networkRole ? { networkRole: extra.networkRole } : {}),
      ...(extra.ratePeriod ? { ratePeriod: extra.ratePeriod } : {}),
    };
  }
  if (extra?.references) file.references = extra.references;
  await host.writeFile(path, serializeGeoFile(file));
}

/** A dataset of {entity: value} at one date (or undated). */
function obs(map: Record<string, number>, date?: string) {
  return Object.entries(map).map(([entity, value]) => ({ entity, date, value }));
}

/** Write the demo project's files into `root` — the folder holding the open `.geo.tsx` manifest. */
export async function seedDemoProject(
  host: GeoeconomicsHostAdapter,
  root: string,
  now: string,
  translations: DemoProjectTranslations,
): Promise<void> {
  const t = translations;
  // Every path below is project-relative; a project at the drive root has no prefix at all.
  const R = root ? `${root}/` : "";
  // ── readme ─────────────────────────────────────────────────────────────────────────────────────
  await host.writeFile(
    `${R}README.md`,
    "# Geoeconomics project\n\nEverything here is a file: datasets, layers, formulas, models, scenarios, shocks, simulations, views and reports. Open a layer (`<name>.geolayer.tsx`) to render it on the globe; open a scenario (`<name>.scenario.tsx`) to edit + run it. Scenarios, shocks, models, parameter sets, layers, formulas, views and reports are code; datasets, runs and the studio's workspace are the JSON they record.\n",
  );

  // ── datasets (each tagged with a model `role` where the model consumes it) ────────────────────────
  const prov = (source: string) => ({
    source,
    license: "illustrative",
    transformations: ["order-of-magnitude public figures"],
  });

  const getTrans = <K extends keyof DemoProjectTranslations>(key: K): DemoProjectTranslations[K] =>
    t[key];

  await put(
    host,
    "dataset",
    `${R}datasets/energy/oil-production.dataset`,
    {
      units: "mb/d",
      entityKind: "country",
      temporalResolution: "annual",
      temporalCoverage: { start: "2015", end: "2029" },
      provenance: prov(getTrans("energyOilProductionSource")),
      observations: [
        ...obs(
          {
            US: 12.9,
            SA: 10.5,
            RU: 10.1,
            CA: 4.6,
            IQ: 4.1,
            CN: 4.0,
            AE: 3.2,
            IR: 3.1,
            BR: 3.0,
            NO: 1.7,
          },
          "2029",
        ),
        ...obs(
          {
            US: 9.4,
            SA: 10.2,
            RU: 10.7,
            CA: 3.9,
            IQ: 4.0,
            CN: 4.3,
            AE: 3.0,
            IR: 3.4,
            BR: 2.5,
            NO: 1.6,
          },
          "2015",
        ),
      ],
    },
    now,
    { role: "oil-production" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/energy/energy-import-dependency.dataset`,
    {
      units: "fraction",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("energyImportDependencySource")),
      observations: obs({
        SG: 0.97,
        TW: 0.98,
        JP: 0.88,
        KR: 0.81,
        IT: 0.73,
        ES: 0.68,
        DE: 0.63,
        IN: 0.46,
        TH: 0.45,
        FR: 0.44,
        GB: 0.35,
        CN: 0.21,
      }),
    },
    now,
    { role: "energy-import-dependency" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/macro/industrial-output.dataset`,
    {
      units: "USD bn",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("industrialOutputSource")),
      observations: obs({
        CN: 4800,
        US: 3800,
        JP: 900,
        DE: 800,
        IN: 500,
        KR: 480,
        IT: 300,
        GB: 260,
        FR: 250,
        TW: 180,
        ES: 160,
        TH: 120,
        SG: 90,
      }),
    },
    now,
    { role: "industrial-output" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/macro/gdp.dataset`,
    {
      units: "USD bn",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("gdpSource")),
      observations: obs({
        US: 27000,
        CN: 18000,
        DE: 4500,
        JP: 4200,
        IN: 3700,
        GB: 3300,
        FR: 3000,
        IT: 2100,
        BR: 2100,
        CA: 2100,
        RU: 2000,
        AU: 1700,
        KR: 1700,
        ES: 1600,
        SA: 1100,
        TW: 790,
        NL: 1100,
        ID: 1400,
        TR: 1100,
        SG: 500,
      }),
    },
    now,
    { role: "gdp" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/trade/semiconductor-exposure.dataset`,
    {
      units: "index (0–100)",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("semiconductorExposureSource")),
      observations: obs({
        TW: 100,
        NL: 90,
        US: 85,
        CN: 78,
        JP: 70,
        SG: 65,
        KR: 60,
        MY: 60,
        DE: 55,
        VN: 45,
        IN: 30,
      }),
    },
    now,
    { role: "semiconductor-exposure" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/energy/chokepoint-throughput.dataset`,
    {
      units: "mb/d",
      entityKind: "chokepoint",
      temporalResolution: "none",
      provenance: prov(getTrans("chopointthroughputSource")),
      observations: obs({
        "cp-hormuz": 21,
        "cp-malacca": 16,
        "cp-suez": 9,
        "cp-taiwan": 12,
        "cp-babelmandeb": 6,
        "cp-bosphorus": 3,
        "cp-panama": 1,
      }),
    },
    now,
    { role: "chokepoint-throughput" },
  );

  await put(
    host,
    "dataset",
    `${R}datasets/trade/oil-flows.dataset`,
    {
      units: "mb/d",
      entityKind: "route",
      temporalResolution: "none",
      provenance: prov(getTrans("oilFlowsSource")),
      observations: obs({
        "RU>CN": 2.2,
        "SA>CN": 1.8,
        "RU>IN": 1.5,
        "IR>CN": 1.2,
        "IQ>CN": 1.1,
        "SA>JP": 1.0,
        "AE>JP": 0.9,
        "SA>IN": 0.8,
        "US>KR": 0.5,
      }),
      // `ratePeriod` is what makes this table SIMULABLE rather than only drawable: "mb/d" says the rate's
      // denominator to a reader and nothing at all to an integrator, so it is declared out of band. One
      // solver step is then one day of these flows, and the denominator cancels exactly.
      //
      // The demo declares no `networkRole` on any of its per-entity datasets, and that is deliberate rather
      // than an omission. Oil production is a rate in mb/d and a stock is a quantity; final demand and a
      // stake are not in this project at all. So a trial over the demo runs its stock-and-flow ledger on real
      // bilateral crude, and reports shock propagation and strategic response as declared-not-executing —
      // which is the truth about this data, and what the studio must say instead of a world of zeros.
    },
    now,
    { role: "oil-flows", ratePeriod: "day" },
  );

  // ── formula + a derived layer that renders it ────────────────────────────────────────────────────
  await put(
    host,
    "formula",
    `${R}formulas/output-per-gdp.geoformula.tsx`,
    {
      inputs: {
        industrial: `${R}datasets/macro/industrial-output.dataset`,
        gdp: `${R}datasets/macro/gdp.dataset`,
      },
      expression: "industrial / gdp",
      outputUnit: getTrans("gdpShare"),
      missingValue: "skip",
    },
    now,
  );
  await put(
    host,
    "layer",
    `${R}layers/macro/industrial-share.geolayer.tsx`,
    {
      renderer: "choropleth",
      category: "Macro",
      sourceFormula: `${R}formulas/output-per-gdp.geoformula.tsx`,
      scale: { kind: "linear", ramp: [] },
      opacity: 0.82,
      visible: true,
      units: getTrans("gdpShare"),
    },
    now,
    { references: [{ role: "formula", path: `${R}formulas/output-per-gdp.geoformula.tsx` }] },
  );

  // ── layers ──────────────────────────────────────────────────────────────────────────────────────
  const ramp = [
    { t: 0, color: "#e9e9ec" },
    { t: 0.5, color: "#7a7a82" },
    { t: 1, color: "#141418" },
  ];
  await put(
    host,
    "layer",
    `${R}layers/energy/oil-production.geolayer.tsx`,
    {
      renderer: "proportional-symbol",
      category: "Energy",
      sourceDataset: `${R}datasets/energy/oil-production.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 0.85,
      visible: true,
      units: "mb/d",
    },
    now,
    { references: [{ role: "source", path: `${R}datasets/energy/oil-production.dataset` }] },
  );

  await put(
    host,
    "layer",
    `${R}layers/energy/chokepoints.geolayer.tsx`,
    {
      renderer: "point",
      category: "Energy",
      sourceDataset: `${R}datasets/energy/chokepoint-throughput.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 1,
      visible: true,
      units: "mb/d",
    },
    now,
  );

  await put(
    host,
    "layer",
    `${R}layers/trade/oil-flows.geolayer.tsx`,
    {
      renderer: "arc",
      category: "Trade",
      sourceDataset: `${R}datasets/trade/oil-flows.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 0.9,
      visible: true,
      units: "mb/d",
    },
    now,
  );

  await put(
    host,
    "layer",
    `${R}layers/trade/semiconductor-exposure.geolayer.tsx`,
    {
      renderer: "choropleth",
      category: "Trade",
      sourceDataset: `${R}datasets/trade/semiconductor-exposure.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 0.8,
      visible: true,
      units: "index",
    },
    now,
  );

  await put(
    host,
    "layer",
    `${R}layers/macro/gdp.geolayer.tsx`,
    {
      renderer: "choropleth",
      category: "Macro",
      sourceDataset: `${R}datasets/macro/gdp.dataset`,
      scale: { kind: "log", ramp },
      opacity: 0.8,
      visible: true,
      units: "USD bn",
    },
    now,
  );

  // Tech / semiconductor capacity (point layer over fabs).
  await put(
    host,
    "dataset",
    `${R}datasets/tech/fab-capacity.dataset`,
    {
      units: "capacity index",
      entityKind: "facility",
      temporalResolution: "none",
      provenance: prov(getTrans("fabCapacitySource")),
      observations: obs({
        "fab-tsmc-hsinchu": 100,
        "fab-samsung-pyeongtaek": 72,
        "fab-intel-arizona": 45,
        "fab-asml-veldhoven": 90,
      }),
    },
    now,
    { role: "fab-capacity" },
  );
  await put(
    host,
    "layer",
    `${R}layers/tech/fabs.geolayer.tsx`,
    {
      renderer: "point",
      category: "Technology",
      sourceDataset: `${R}datasets/tech/fab-capacity.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 1,
      visible: true,
      units: "index",
    },
    now,
  );

  // Critical minerals (point layer over mine output).
  await put(
    host,
    "dataset",
    `${R}datasets/resources/mineral-output.dataset`,
    {
      units: "output index",
      entityKind: "mine",
      temporalResolution: "none",
      provenance: prov(getTrans("mineralOutputSource")),
      observations: obs({ "mine-baotou": 100, "mine-salar-atacama": 62, "mine-katanga": 55 }),
    },
    now,
    { role: "mineral-output" },
  );
  await put(
    host,
    "layer",
    `${R}layers/resources/critical-minerals.geolayer.tsx`,
    {
      renderer: "point",
      category: "Resources",
      sourceDataset: `${R}datasets/resources/mineral-output.dataset`,
      scale: { kind: "linear", ramp },
      opacity: 1,
      visible: true,
      units: "index",
    },
    now,
  );

  // Inflation (diverging choropleth).
  await put(
    host,
    "dataset",
    `${R}datasets/macro/inflation.dataset`,
    {
      units: "% YoY",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("inflationSource")),
      observations: obs({
        AR: 120,
        TR: 45,
        RU: 8,
        IN: 5.4,
        BR: 4.2,
        US: 3.1,
        GB: 3.4,
        DE: 2.4,
        FR: 2.5,
        IT: 1.9,
        JP: 2.2,
        CN: 0.6,
        SA: 2.0,
        ZA: 5.3,
        NG: 24,
        EG: 28,
        ID: 3.0,
        KR: 2.6,
        MX: 4.5,
        AU: 3.5,
      }),
    },
    now,
    { role: "inflation" },
  );
  await put(
    host,
    "layer",
    `${R}layers/macro/inflation.geolayer.tsx`,
    {
      renderer: "choropleth",
      category: "Macro",
      sourceDataset: `${R}datasets/macro/inflation.dataset`,
      scale: { kind: "log", ramp },
      opacity: 0.82,
      visible: true,
      units: "% YoY",
    },
    now,
  );

  // ── model + preset ──────────────────────────────────────────────────────────────────────────────
  await put(
    host,
    "model",
    `${R}models/commodity-shock.geomodel.tsx`,
    modelManifest("commodity-shock"),
    now,
  );

  await put(
    host,
    "params",
    `${R}model-presets/severe-disruption.geoparams.tsx`,
    {
      forModel: "commodity-shock",
      values: { enforcementEffectiveness: 0.9, priceElasticity: 0.25, costPassThrough: 0.3 },
    },
    now,
  );

  // Input-output supply-chain propagation model + the rare-earth exposure it reads.
  await put(
    host,
    "dataset",
    `${R}datasets/tech/rare-earth-exposure.dataset`,
    {
      units: "index (0–100)",
      entityKind: "country",
      temporalResolution: "none",
      provenance: prov(getTrans("rareEarthExposureSource")),
      observations: obs({
        TW: 70,
        JP: 65,
        KR: 60,
        US: 55,
        DE: 50,
        NL: 45,
        FR: 40,
        IT: 35,
        GB: 30,
        IN: 25,
        CN: 5,
      }),
    },
    now,
    { role: "input-exposure" },
  );
  await put(
    host,
    "model",
    `${R}models/input-output-propagation.geomodel.tsx`,
    modelManifest("input-output-propagation"),
    now,
  );

  // Trade-gravity model (reads GDP; distances from centroids).
  await put(
    host,
    "model",
    `${R}models/trade-gravity.geomodel.tsx`,
    modelManifest("trade-gravity"),
    now,
  );

  // ── scenarios ───────────────────────────────────────────────────────────────────────────────────
  // (1) maritime chokepoint disruption — Strait of Hormuz.
  await put(
    host,
    "event",
    `${R}scenarios/hormuz-closure/shocks/closure.shock.tsx`,
    {
      eventType: "route-disruption",
      targets: ["cp-hormuz"],
      start: "2028-03",
      durationMonths: 6,
      magnitude: 0.7,
      probability: 0.4,
      implementationLagMonths: 1,
      enabled: true,
      affectedVariables: ["oil-supply", "oil-price"],
      transmissionChannels: ["shipping", "insurance premia"],
      notes: getTrans("hormuzClosureNote"),
    },
    now,
  );
  await put(
    host,
    "event",
    `${R}scenarios/hormuz-closure/shocks/rerouting.shock.tsx`,
    {
      eventType: "infrastructure",
      targets: ["SA", "AE"],
      start: "2028-04",
      durationMonths: 6,
      magnitude: 0.15,
      probability: 0.8,
      implementationLagMonths: 2,
      enabled: true,
      affectedVariables: ["oil-supply"],
      transmissionChannels: ["pipeline bypass"],
      notes: "Partial rerouting via East-West / Fujairah pipelines offsets some loss.",
    },
    now,
  );
  await put(
    host,
    "scenario",
    `${R}scenarios/hormuz-closure/hormuz-closure.scenario.tsx`,
    {
      baselineDate: "2028-03",
      timeHorizon: { start: "2028-03", end: "2030-03" },
      parentScenario: null,
      events: ["./shocks/closure.shock.tsx", "./shocks/rerouting.shock.tsx"],
      models: [`${R}models/commodity-shock.geomodel.tsx`],
      parameterSets: [`${R}model-presets/severe-disruption.geoparams.tsx`],
      tags: ["energy", "shipping", "middle-east"],
    },
    now,
  );
  await host.writeFile(
    `${R}scenarios/hormuz-closure/assumptions.md`,
    "# Assumptions\n\nSix-month partial closure of the Strait of Hormuz with ~90% enforcement and partial pipeline rerouting.\n",
  );

  // (2) critical-mineral export restriction — rare earths (energy-analog in v1; see model limitations).
  await put(
    host,
    "event",
    `${R}scenarios/rare-earth-export-controls/shocks/export-restriction.shock.tsx`,
    {
      eventType: "export-control",
      targets: ["mine-baotou", "CN"],
      start: "2028-06",
      durationMonths: 0,
      magnitude: 0.3,
      probability: 0.5,
      implementationLagMonths: 1,
      enabled: true,
      affectedVariables: ["rare-earth-supply"],
      transmissionChannels: ["export licensing"],
      notes: getTrans("rareEarthExportControlsNote"),
    },
    now,
  );
  await put(
    host,
    "scenario",
    `${R}scenarios/rare-earth-export-controls/rare-earth-export-controls.scenario.tsx`,
    {
      baselineDate: "2028-06",
      timeHorizon: { start: "2028-06", end: "2030-06" },
      parentScenario: null,
      events: ["./shocks/export-restriction.shock.tsx"],
      models: [`${R}models/input-output-propagation.geomodel.tsx`],
      parameterSets: [],
      tags: ["minerals", "china", "technology"],
    },
    now,
  );

  // (4) trade war — US/China tariffs, solved by the gravity model.
  await put(
    host,
    "event",
    `${R}scenarios/us-china-tariffs/shocks/tariff.shock.tsx`,
    {
      eventType: "tariff",
      targets: ["US", "CN"],
      start: "2028-01",
      durationMonths: 0,
      magnitude: 0.25,
      probability: 0.6,
      implementationLagMonths: 0,
      enabled: true,
      affectedVariables: ["bilateral-trade"],
      transmissionChannels: ["customs duties"],
      notes: getTrans("usChinaTariffsNote"),
    },
    now,
  );
  await put(
    host,
    "scenario",
    `${R}scenarios/us-china-tariffs/us-china-tariffs.scenario.tsx`,
    {
      baselineDate: "2028-01",
      timeHorizon: { start: "2028-01", end: "2029-12" },
      parentScenario: null,
      events: ["./shocks/tariff.shock.tsx"],
      models: [`${R}models/trade-gravity.geomodel.tsx`],
      parameterSets: [],
      tags: ["trade", "tariffs", "us-china"],
    },
    now,
  );

  // (3) regional energy-supply shock — Russian production cut.
  await put(
    host,
    "event",
    `${R}scenarios/regional-energy-shock/shocks/production-cut.shock.tsx`,
    {
      eventType: "production-shock",
      targets: ["RU"],
      start: "2028-01",
      durationMonths: 12,
      magnitude: 0.4,
      probability: 0.6,
      implementationLagMonths: 0,
      enabled: true,
      affectedVariables: ["oil-supply", "oil-price"],
      transmissionChannels: ["export volume"],
      notes: getTrans("regionalEnergyShockNote"),
    },
    now,
  );
  await put(
    host,
    "scenario",
    `${R}scenarios/regional-energy-shock/regional-energy-shock.scenario.tsx`,
    {
      baselineDate: "2028-01",
      timeHorizon: { start: "2028-01", end: "2029-12" },
      parentScenario: null,
      events: ["./shocks/production-cut.shock.tsx"],
      models: [`${R}models/commodity-shock.geomodel.tsx`],
      parameterSets: [`${R}model-presets/severe-disruption.geoparams.tsx`],
      tags: ["energy", "russia"],
    },
    now,
  );

  // ── views ───────────────────────────────────────────────────────────────────────────────────────
  await put(
    host,
    "view",
    `${R}views/global-energy.geoview.tsx`,
    {
      camera: { centerLng: 45, centerLat: 25, scale: 340 },
      enabledLayers: [
        `${R}layers/energy/oil-production.geolayer.tsx`,
        `${R}layers/energy/chokepoints.geolayer.tsx`,
        `${R}layers/trade/oil-flows.geolayer.tsx`,
      ],
      layerOverrides: {},
      selection: { kind: "chokepoint", id: "cp-hormuz" },
      timeline: { current: "2029-01", range: { start: "2015-01", end: "2030-01" }, playing: false },
      comparison: { enabled: false, scenarioPath: null },
    },
    now,
  );
  await put(
    host,
    "view",
    `${R}views/semiconductor-dependencies.geoview.tsx`,
    {
      camera: { centerLng: 118, centerLat: 24, scale: 420 },
      enabledLayers: [`${R}layers/trade/semiconductor-exposure.geolayer.tsx`],
      layerOverrides: {},
      selection: { kind: "country", id: "TW" },
      timeline: { current: "2029-01", range: { start: "2015-01", end: "2030-01" }, playing: false },
      comparison: { enabled: false, scenarioPath: null },
    },
    now,
  );

  // ── notes + an empty report shell ─────────────────────────────────────────────────────────────────
  await host.writeFile(
    `${R}notes/methodology.md`,
    "# Methodology\n\nThe commodity-shock model maps supply loss → price → import-weighted industrial-output contraction. See the model file for parameters + assumptions.\n",
  );
  await put(
    host,
    "report",
    `${R}reports/hormuz-impact.georeport.tsx`,
    {
      blocks: [
        {
          kind: "markdown",
          text: "# Hormuz closure — impact summary\n\nRun the Hormuz scenario, then insert its simulation and a comparison view below.",
        },
        // No `title`: a ref block with none is titled by the file it points at
        // (`ReportView.tsx` → `block.title ?? basename`), which names the actual document rather
        // than restating its kind in one language.
        {
          kind: "ref",
          refType: "scenario",
          path: `${R}scenarios/hormuz-closure/hormuz-closure.scenario.tsx`,
          frozen: false,
        },
      ],
    },
    now,
  );
}
