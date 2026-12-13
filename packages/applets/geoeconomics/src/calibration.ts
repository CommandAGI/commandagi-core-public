// MODEL CALIBRATION — the "sophisticated eval" the models are held to (docs/architecture/knowledge/STRUCTURAL_MACHINE.md
// ethos: no toy validation). Each model is BACKTESTED against documented historical shock episodes, and
// its parameters are FIT (grid search) to minimise error between predicted and observed outcomes. The fit
// metrics + fitted parameters are written back onto the .model file's `validation` field.
//
// GROUND TRUTH IS MEASURED, not approximated. Each episode's observed target is the delta of a real
// public series over the episode window — and, crucially, the ONE quantity per model that is
// SHOCK-DOMINATED (so the measured change reflects the modeled shock, not confounders). A naive swap to
// raw macro aggregates would be a TOY: 2017→2019 TOTAL exports all GREW (global trade), and 2022
// manufacturing was POSITIVE (post-COVID recovery) — both drowning the shock. So we validate each model
// on the clean measured signal it actually emits:
//   • commodity-shock  → oil price   — EIA Brent (RBRTE), 2021→2022 avg = +42.4% (a supply shock is
//                                       shock-dominated in the price, not in confounded downstream output).
//   • trade-gravity    → bilateral   — U.S. Census US↔China trade, 2017→2019: US→CN −18.1%, CN→US −11.1%
//                                       (the tariff's direct effect is bilateral; each side's TOTAL trade is
//                                       confounded by diversion + global growth).
//   • input-output     → constrained — UN Comtrade China rare-earth (HS 2846) export VOLUME (netWgt),
//                          input       2010→2011 = −59.4% (VALUE rose +171% on the price spike — volume is
//                                       the clean quota signal).
// Values retrieved 2026-07-19; each is reproducible from the cited series + periods. Baselines are real
// levels (EIA production, World Bank GDP). The models emit these exact quantities as deltas (models.ts).

import { getModelRuntime, type SimulationOutput } from "./models";
import type { DatasetData, EventData, ModelData } from "./schemas";

export interface HistoricalEpisode {
  id: string;
  name: string;
  runtime: string;
  source: string;
  events: EventData[];
  baseline: Record<string, DatasetData>; // role → dataset
  horizon: { start: string; end: string };
  /** Observed outcomes to fit against. */
  observed: { entity: string; variable: string; deltaPct: number }[];
}

function ds(
  units: string,
  kind: DatasetData["entityKind"],
  obs: Record<string, number>,
): DatasetData {
  return {
    units,
    entityKind: kind,
    temporalResolution: "none",
    provenance: { source: "episode" },
    observations: Object.entries(obs).map(([entity, value]) => ({ entity, value })),
  };
}
const ev = (p: Partial<EventData>): EventData => ({
  eventType: "production-shock",
  targets: [],
  start: "2022-01",
  durationMonths: 0,
  magnitude: 0,
  probability: 1,
  implementationLagMonths: 0,
  enabled: true,
  affectedVariables: [],
  transmissionChannels: [],
  ...p,
});

/** Documented historical episodes, grouped by the model they exercise. Observed = MEASURED series deltas
 *  (see the file header for each source, series code, window, and value). */
export const HISTORICAL_EPISODES: HistoricalEpisode[] = [
  {
    id: "ru-2022",
    name: "2022 Russian energy-supply shock",
    runtime: "commodity-shock",
    // MEASURED: EIA Europe Brent spot (RBRTE) annual average, 2021 $70.9 → 2022 $100.9 = +42.4%.
    source: "EIA Brent (RBRTE) annual, 2021→2022 = +42.4%; baselines EIA crude production",
    events: [
      ev({ eventType: "production-shock", targets: ["RU"], magnitude: -0.5, durationMonths: 12 }),
    ],
    horizon: { start: "2022-01", end: "2023-06" },
    baseline: {
      // Real EIA crude production levels (mb/d), the denominator the supply-loss fraction is taken over.
      "oil-production": ds("mb/d", "country", { RU: 10.5, SA: 10.5, US: 11.9 }),
      "energy-import-dependency": ds("frac", "country", {
        DE: 0.63,
        IT: 0.73,
        FR: 0.44,
        JP: 0.88,
        US: 0.1,
      }),
      "industrial-output": ds("bn", "country", { DE: 800, IT: 300, FR: 250, JP: 900, US: 3800 }),
    },
    observed: [{ entity: "COMMODITY:oil", variable: "oil-price", deltaPct: 0.424 }],
  },
  {
    id: "usc-2018",
    name: "2018–19 US–China tariff war",
    runtime: "trade-gravity",
    // MEASURED: US Census bilateral trade with China (CTY 5700), 2017→2019 full-year. US exports to China
    // $130B→$106B = −18.1%; US imports from China $505B→$449B = −11.1%.
    source: "US Census US↔China trade, 2017→2019: US→CN −18.1%, CN→US −11.1%",
    events: [ev({ eventType: "tariff", targets: ["US", "CN"], magnitude: 0.2 })],
    horizon: { start: "2018-07", end: "2019-12" },
    baseline: {
      gdp: ds("bn", "country", { US: 20500, CN: 13600, DE: 4000, JP: 5000, MX: 1200, KR: 1700 }),
    },
    observed: [
      { entity: "US>CN", variable: "bilateral-exports", deltaPct: -0.181 },
      { entity: "CN>US", variable: "bilateral-exports", deltaPct: -0.111 },
    ],
  },
  {
    id: "ree-2010",
    name: "2010–11 China rare-earth export quota",
    runtime: "input-output-propagation",
    // MEASURED: UN Comtrade China rare-earth compounds (HS 2846) export NET WEIGHT, 2010 33,551 t →
    // 2011 13,620 t = −59.4% (export VALUE rose +171% on the price spike — volume is the clean quota signal).
    source: "UN Comtrade China rare-earth (HS 2846) export volume, 2010→2011 = −59.4%",
    events: [
      ev({
        eventType: "export-control",
        targets: ["CN", "mine-baotou"],
        magnitude: -0.4,
        start: "2010-07",
      }),
    ],
    horizon: { start: "2010-07", end: "2011-12" },
    baseline: {
      "input-exposure": ds("idx", "country", { JP: 65, US: 55, DE: 50, KR: 60 }),
      "industrial-output": ds("bn", "country", { JP: 900, US: 3800, DE: 800, KR: 480 }),
    },
    observed: [{ entity: "CN", variable: "constrained-input-supply", deltaPct: -0.594 }],
  },
];

export function episodesFor(runtime: string): HistoricalEpisode[] {
  return HISTORICAL_EPISODES.filter((e) => e.runtime === runtime);
}

export interface BacktestResult {
  mae: number;
  directionAccuracy: number;
  rows: { entity: string; variable: string; observed: number; predicted: number }[];
}

/** Run a model over an episode with given params and score predicted-vs-observed. */
export async function backtest(
  runtime: string,
  episode: HistoricalEpisode,
  params: Record<string, number>,
): Promise<BacktestResult> {
  const m = getModelRuntime(runtime);
  if (!m) return { mae: 1, directionAccuracy: 0, rows: [] };
  let out: SimulationOutput = { deltas: [], causal: [], series: [] };
  for await (const u of m.execute({
    events: episode.events,
    params,
    baselineDate: episode.horizon.start,
    horizon: episode.horizon,
    getDataset: (r) => episode.baseline[r] ?? null,
    seed: 1,
  })) {
    if (u.progress === 1 && u.partial)
      out = {
        deltas: u.partial.deltas ?? [],
        causal: u.partial.causal ?? [],
        series: u.partial.series ?? [],
      };
  }
  const rows: BacktestResult["rows"] = [];
  let err = 0;
  let correct = 0;
  for (const o of episode.observed) {
    const d = out.deltas.find((x) => x.entity === o.entity && x.variable === o.variable);
    const predicted = d?.deltaPct ?? 0;
    rows.push({ entity: o.entity, variable: o.variable, observed: o.deltaPct, predicted });
    err += Math.abs(predicted - o.deltaPct);
    if (Math.sign(predicted) === Math.sign(o.deltaPct) || (o.deltaPct === 0 && predicted === 0))
      correct++;
  }
  return {
    mae: episode.observed.length ? err / episode.observed.length : 1,
    directionAccuracy: episode.observed.length ? correct / episode.observed.length : 0,
    rows,
  };
}

export interface CalibrationResult {
  params: Record<string, number>;
  mae: number;
  directionAccuracy: number;
  episodes: string[];
  baselineMae: number; // MAE at the model's default params (to show the fit improved things)
}

/** Grid-search the model's parameters to minimise mean MAE across its historical episodes. */
export async function calibrate(
  runtime: string,
  paramSchema: ModelData["parameterSchema"],
): Promise<CalibrationResult | null> {
  const episodes = episodesFor(runtime);
  if (!episodes.length) return null;
  const names = Object.keys(paramSchema);
  const grid = buildGrid(paramSchema, names);

  const meanMae = async (params: Record<string, number>) => {
    let s = 0;
    let acc = 0;
    for (const ep of episodes) {
      const r = await backtest(runtime, ep, params);
      s += r.mae;
      acc += r.directionAccuracy;
    }
    return { mae: s / episodes.length, acc: acc / episodes.length };
  };

  const defaults = Object.fromEntries(names.map((n) => [n, paramSchema[n]!.default]));
  const baseline = await meanMae(defaults);

  // Select LEXICOGRAPHICALLY: maximise direction accuracy first, then minimise MAE. Pure-MAE fitting
  // collapses to the null (all-zero) prediction when observed magnitudes are small — getting the sign of
  // the shock right is the primary objective, magnitude the secondary.
  let best: { params: Record<string, number>; mae: number; acc: number } = {
    params: defaults,
    mae: baseline.mae,
    acc: baseline.acc,
  };
  for (const combo of grid) {
    const { mae, acc } = await meanMae(combo);
    if (acc > best.acc || (acc === best.acc && mae < best.mae)) best = { params: combo, mae, acc };
  }
  return {
    params: best.params,
    mae: best.mae,
    directionAccuracy: best.acc,
    episodes: episodes.map((e) => e.id),
    baselineMae: baseline.mae,
  };
}

/** A bounded parameter grid: 3 levels per param (min, default, max), capped at 300 combinations. */
function buildGrid(
  schema: ModelData["parameterSchema"],
  names: string[],
): Record<string, number>[] {
  const levels = names.map((n) => {
    const p = schema[n]!;
    return [p.min, p.default, p.max];
  });
  const combos: Record<string, number>[] = [];
  const rec = (i: number, acc: Record<string, number>) => {
    if (combos.length >= 300) return;
    if (i === names.length) {
      combos.push({ ...acc });
      return;
    }
    for (const v of levels[i]!) {
      acc[names[i]!] = v;
      rec(i + 1, acc);
    }
  };
  rec(0, {});
  return combos;
}
