// The MODEL SYSTEM — a modular, streaming model interface plus one real (transparent, if simplified)
// model. Models are NOT a generic job platform: a model takes a resolved context (events + baseline
// datasets + parameters), and YIELDS progress + partial outputs so the UI can stream a simulation. Every
// number it emits is derived from a stated transmission chain with named parameters — never a random
// fill. Adding a model = register a runtime here + author its manifest, a `<name>.geomodel.tsx`.

import { greatCircleDistanceM } from "@commandagi/geo-core/wgs84";
import type { ModelInput } from "./inputs";
import type { DatasetData, EventData, ModelData, SimulationData } from "./schemas";
import { countryName, entityLocation } from "./world";
import { PLANNING_MODELS } from "./planning/runtimes";

export type SimulationOutput = NonNullable<SimulationData["output"]>;

export interface ModelExecutionContext {
  events: EventData[];
  params: Record<string, number>;
  baselineDate: string;
  horizon: { start: string; end: string };
  /** Resolve a dataset the model declares, by its role (`GeoModel.inputs`). Asking records the read. */
  getDataset(role: string): DatasetData | null;
  /** Records which rows of a place dataset the model used (`InputReads.cite`): a run cites the tracts it counted. */
  cite?(role: string, entities: readonly string[]): void;
  seed: number;
  /** The bounds of each parameter, as the model's file declares them (a planning model draws within them). */
  bounds?: Readonly<Record<string, { min: number; max: number }>>;
  /** Cooperative cancellation. */
  signal?: AbortSignal;
}

export interface ModelUpdate {
  progress: number; // 0..1
  message?: string;
  warnings?: string[];
  partial?: Partial<SimulationOutput>;
}

export interface GeoModel {
  runtime: string;
  label: string;
  /** What this model reads, by role, and the import roles that satisfy each (`./inputs`). */
  inputs: ModelInput[];
  execute(ctx: ModelExecutionContext): AsyncIterable<ModelUpdate>;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// commodity-shock — an energy supply-shock → price → industrial-output propagation model
// ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// Transmission chain (each link is an explicit, parameterised step, surfaced in the causal trace):
//   supply shock (events) → global oil supply loss → short-run price rise (inverse elasticity)
//   → per-importer energy cost shock (scaled by energy-import-dependency)
//   → industrial-output contraction (cost pass-through).

const commodityShock: GeoModel = {
  runtime: "commodity-shock",
  label: "Commodity shock propagation",
  inputs: [
    { role: "oil-production", kind: "energy", from: ["eia-petroleum-production"] },
    { role: "industrial-output", kind: "macro", from: ["industrial-output"] },
    // Import dependence is a dataset of its own, or (1 - production / consumption) of two energy imports.
    { role: "energy-import-dependency", kind: "energy", optional: true, from: [] },
    { role: "energy-production", kind: "energy", optional: true, from: ["eia-primary-energy-production"] },
    { role: "energy-consumption", kind: "energy", optional: true, from: ["eia-primary-energy-consumption"] },
  ],
  async *execute(ctx): AsyncIterable<ModelUpdate> {
    const warnings: string[] = [];
    const production = ctx.getDataset("oil-production");
    const output = ctx.getDataset("industrial-output");
    const dependency = ctx.getDataset("energy-import-dependency") ?? importDependence(ctx, warnings);
    if (!production || !dependency || !output) {
      yield {
        progress: 1,
        warnings: [
          ...warnings,
          "Missing a required baseline dataset (oil production, industrial output, and import dependence or the energy production and consumption it comes from) — model produced no output.",
        ],
        partial: { deltas: [], causal: [], series: [] },
      };
      return;
    }

    const P0 = ctx.params.baselinePrice ?? 80; // $/bbl
    const elasticity = ctx.params.priceElasticity ?? 0.3; // short-run supply elasticity
    const passThrough = ctx.params.costPassThrough ?? 0.25; // price → output contraction coefficient
    const enforcement = ctx.params.enforcementEffectiveness ?? 1;
    const uncertaintyPct = ctx.params.uncertaintyPct ?? 0.2;

    yield { progress: 0.1, message: "Resolving baseline supply + dependency" };

    const totalSupply = sum(production.observations.map((o) => o.value ?? 0)) || 1;

    // 1) Aggregate the supply loss the events imply.
    let lostFraction = 0;
    const shockEvents = ctx.events.filter(
      (e) =>
        e.enabled &&
        [
          "commodity-shock",
          "production-shock",
          "port-closure",
          "route-disruption",
          "pipeline-disruption",
          "export-control",
        ].includes(e.eventType),
    );
    for (const e of shockEvents) {
      // magnitude is a signed fraction of the targeted supply removed; port/route closures act on the
      // share of global supply that transits the target (approximated by targeted producers' share).
      const targetShare = supplyShareOf(production, e.targets, totalSupply);
      const removed =
        Math.abs(e.magnitude) * enforcement * Math.max(targetShare, e.targets.length ? 0.02 : 0);
      lostFraction += removed;
    }
    lostFraction = Math.min(lostFraction, 0.9);
    if (lostFraction === 0) warnings.push("No supply-affecting events — price path is flat.");

    yield { progress: 0.3, message: `Global supply loss ≈ ${(lostFraction * 100).toFixed(1)}%` };

    // 2) Short-run price rise from inverse elasticity: %ΔP = %Δsupply / elasticity.
    const priceRisePct = elasticity > 0 ? lostFraction / elasticity : 0;
    const peakPrice = P0 * (1 + priceRisePct);

    // 3) Per-importer output contraction, scaled by energy-import-dependency.
    const depByEntity = new Map(dependency.observations.map((o) => [o.entity, o.value ?? 0]));
    const outByEntity = new Map(output.observations.map((o) => [o.entity, o.value ?? 0]));

    const deltas: SimulationOutput["deltas"] = [];
    const series: SimulationOutput["series"] = [];
    const months = monthsBetween(ctx.horizon.start, ctx.horizon.end);
    const rng = mulberry32(ctx.seed);

    // Timing: use the earliest event's lag + duration to shape the price path.
    const primary = shockEvents[0];
    const lag = primary?.implementationLagMonths ?? 0;
    const dur = primary?.durationMonths ?? 0; // 0 = permanent

    let i = 0;
    for (const [entity, baseOut] of outByEntity) {
      if (ctx.signal?.aborted) return;
      const dep = depByEntity.get(entity) ?? 0;
      const scenarioOut = baseOut * (1 - passThrough * dep * priceRisePct);
      const deltaPct = baseOut ? (scenarioOut - baseOut) / baseOut : 0;
      deltas.push({
        entity,
        variable: "industrial-output",
        baseline: round(baseOut),
        scenario: round(scenarioOut),
        deltaPct: round(deltaPct),
      });

      // Monthly path: ramp in over the lag, hold (or decay if the shock is temporary), recover after.
      const pts = months.map((m, idx) => {
        const active = shockFactor(idx, lag, dur, months.length);
        const noise = 1 + (rng() - 0.5) * uncertaintyPct * 0.1;
        return {
          date: m,
          value: round(baseOut * (1 - passThrough * dep * priceRisePct * active) * noise),
        };
      });
      series.push({ entity, variable: "industrial-output", points: pts });

      i++;
      if (i % 8 === 0)
        yield {
          progress: 0.3 + 0.6 * (i / outByEntity.size),
          message: `Propagating to ${countryName(entity)}`,
        };
    }

    // Oil price series (the driver) — emitted as a pseudo-entity "COMMODITY:oil".
    series.push({
      variable: "oil-price",
      entity: "COMMODITY:oil",
      points: months.map((m, idx) => ({
        date: m,
        value: round(P0 * (1 + priceRisePct * shockFactor(idx, lag, dur, months.length))),
      })),
    });
    // Emit the price rise as a DELTA too — the model's cleanly-MEASURABLE output (an energy-supply shock's
    // effect on the oil price is shock-dominated in real data, unlike the confounded downstream output), so
    // calibration can fit the supply→price elasticity to a real measured price series (EIA Brent).
    deltas.push({
      entity: "COMMODITY:oil",
      variable: "oil-price",
      baseline: round(P0),
      scenario: round(peakPrice),
      deltaPct: round(priceRisePct),
    });

    // 4) The causal trace — ordered, with each link's contribution.
    const causal: SimulationOutput["causal"] = [
      {
        step: `Supply loss of ${(lostFraction * 100).toFixed(1)}% from ${shockEvents.length} event(s)`,
        contribution: round(lostFraction),
        via: "supply",
        model: "commodity-shock",
      },
      {
        step: `Short-run price rise to $${peakPrice.toFixed(0)}/bbl (+${(priceRisePct * 100).toFixed(0)}%)`,
        contribution: round(priceRisePct),
        via: "price (inverse elasticity)",
        model: "commodity-shock",
      },
      {
        step: "Energy-cost shock scaled by import dependency",
        contribution: round(passThrough),
        via: "cost pass-through",
        model: "commodity-shock",
      },
      {
        step: "Industrial-output contraction (import-dependent economies hit hardest)",
        contribution: round(-passThrough * priceRisePct),
        via: "output",
        model: "commodity-shock",
      },
    ];

    yield { progress: 1, message: "Complete", warnings, partial: { deltas, series, causal } };
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// input-output-propagation — a constrained-input shock propagated to downstream industrial output
// ─────────────────────────────────────────────────────────────────────────────────────────────────
//   export controls / production cut on a critical INPUT (rare earths, chips, …) → input scarcity →
//   downstream output contraction, scaled by each economy's exposure to that input and its cost share.
//   Substitution recovers part of the shock over time.

const ioPropagation: GeoModel = {
  runtime: "input-output-propagation",
  label: "Input-output supply-chain propagation",
  inputs: [
    { role: "input-exposure", kind: "macro", from: [] },
    { role: "industrial-output", kind: "macro", from: ["industrial-output"] },
    // Where the constrained input is mined: a control by the places that mine it removes their share of the world's.
    { role: "mineral-production", kind: "minerals", optional: true, from: ["usgs-*"] },
  ],
  async *execute(ctx): AsyncIterable<ModelUpdate> {
    const exposure = ctx.getDataset("input-exposure");
    const output = ctx.getDataset("industrial-output");
    const mined = ctx.getDataset("mineral-production");
    if (!exposure || !output) {
      yield {
        progress: 1,
        warnings: ["Missing input-exposure / industrial-output dataset."],
        partial: { deltas: [], causal: [], series: [] },
      };
      return;
    }
    const costShare = ctx.params.inputCostShare ?? 0.15;
    const substitution = ctx.params.substitution ?? 0.3;
    const enforcement = ctx.params.enforcementEffectiveness ?? 1;

    const evs = ctx.events.filter(
      (e) =>
        e.enabled &&
        [
          "export-control",
          "production-shock",
          "supply-chain-relocation",
          "commodity-shock",
        ].includes(e.eventType),
    );
    let lost = 0;
    const warnings: string[] = [];
    // With the mined quantities, a control removes its magnitude of what its targets mine, as a share of the world's.
    const world = mined ? sum(mined.observations.map((o) => o.value ?? 0)) : 0;
    for (const e of evs) {
      if (!mined) {
        lost += Math.abs(e.magnitude) * enforcement;
        continue;
      }
      const share = supplyShareOf(mined, e.targets, world);
      if (share === 0) warnings.push(`No target of the ${e.eventType} mines the input: it removes none of the world's supply.`);
      lost += Math.abs(e.magnitude) * enforcement * share;
    }
    lost = Math.min(lost, 0.95);
    const scarcity = lost; // scarcity premium proportional to lost supply
    yield { progress: 0.2, message: `Input supply loss ≈ ${(lost * 100).toFixed(0)}%` };

    // Emit the constrained input's OWN supply decline for the controlling country — a directly-MEASURABLE
    // quantity (e.g. China's rare-earth export VOLUME collapse under an export quota; value is confounded
    // by the price spike, volume is the clean signal). Lets calibration fit the shock magnitude to real
    // trade data (Comtrade) instead of the confounded downstream output.
    const ioDeltas: SimulationOutput["deltas"] = [];
    const controller = evs
      .flatMap((e) => e.targets)
      .find((t) => entityLocation(t)?.kind === "country");
    if (controller)
      ioDeltas.push({
        entity: controller,
        variable: "constrained-input-supply",
        baseline: 100,
        scenario: round(100 * (1 - lost)),
        deltaPct: round(-lost),
      });

    const expBy = new Map(exposure.observations.map((o) => [o.entity, (o.value ?? 0) / 100]));
    const outBy = new Map(output.observations.map((o) => [o.entity, o.value ?? 0]));
    const months = monthsBetween(ctx.horizon.start, ctx.horizon.end);
    const lag = evs[0]?.implementationLagMonths ?? 1;
    const deltas: SimulationOutput["deltas"] = [];
    const series: SimulationOutput["series"] = [];
    let i = 0;
    for (const [entity, baseOut] of outBy) {
      if (ctx.signal?.aborted) return;
      const exp = expBy.get(entity) ?? 0;
      const impact = costShare * exp * scarcity;
      const scenOut = baseOut * (1 - impact);
      deltas.push({
        entity,
        variable: "industrial-output",
        baseline: round(baseOut),
        scenario: round(scenOut),
        deltaPct: baseOut ? round((scenOut - baseOut) / baseOut) : 0,
      });
      series.push({
        entity,
        variable: "industrial-output",
        points: months.map((m, idx) => ({
          date: m,
          value: round(baseOut * (1 - impact * ioFactor(idx, lag, months.length, substitution))),
        })),
      });
      if (++i % 8 === 0)
        yield {
          progress: 0.2 + 0.7 * (i / outBy.size),
          message: `Propagating to ${countryName(entity)}`,
        };
    }
    const causal: SimulationOutput["causal"] = [
      {
        step: `Input supply loss of ${(lost * 100).toFixed(0)}% from ${evs.length} control(s)`,
        contribution: round(lost),
        via: "export controls",
        model: "input-output-propagation",
      },
      {
        step: "Scarcity premium on the constrained input",
        contribution: round(scarcity),
        via: "input market",
        model: "input-output-propagation",
      },
      {
        step: `Downstream cost/availability shock (input cost share ${costShare})`,
        contribution: round(costShare),
        via: "input-output linkage",
        model: "input-output-propagation",
      },
      {
        step: "Industrial-output contraction weighted by input exposure (substitution eases it over time)",
        contribution: round(-costShare * scarcity),
        via: "output",
        model: "input-output-propagation",
      },
    ];
    yield {
      progress: 1,
      message: "Complete",
      warnings,
      partial: { deltas: [...deltas, ...ioDeltas], series, causal },
    };
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// trade-gravity — a gravity model of bilateral trade; tariffs/agreements re-price flows → export shifts
// ─────────────────────────────────────────────────────────────────────────────────────────────────
//   baseline flow_ij ∝ (GDP_i·GDP_j) / distance_ij^δ; a tariff raises trade cost on affected flows
//   (flow multiplier = (1+rate)^-elasticity), a trade agreement lowers it. Reports each country's export
//   change (index, baseline = 100) and the implied output effect.

const tradeGravity: GeoModel = {
  runtime: "trade-gravity",
  label: "Trade gravity",
  inputs: [
    { role: "gdp", kind: "macro", from: ["gdp"] },
    // Observed exports (USD) put the re-priced flows in dollars; without them the exports are an index of 100.
    { role: "trade-flows", kind: "trade", optional: true, from: ["comtrade-merchandise-exports"] },
  ],
  async *execute(ctx): AsyncIterable<ModelUpdate> {
    const gdp = ctx.getDataset("gdp");
    const observed = ctx.getDataset("trade-flows");
    if (!gdp) {
      yield {
        progress: 1,
        warnings: ["Missing gdp dataset."],
        partial: { deltas: [], causal: [], series: [] },
      };
      return;
    }
    const elasticity = ctx.params.tradeElasticity ?? 1.5;
    const distExp = ctx.params.distanceExponent ?? 1;
    const nodes = gdp.observations
      .filter((o) => o.value != null && entityLocation(o.entity))
      .map((o) => ({ iso: o.entity, gdp: o.value! }));
    yield { progress: 0.2, message: `Gravity over ${nodes.length} economies` };

    const tariffs = ctx.events.filter(
      (e) =>
        e.enabled &&
        ["tariff", "trade-agreement", "sanction", "export-control"].includes(e.eventType),
    );
    const costMult = (a: string, b: string): number => {
      let m = 1;
      for (const e of tariffs) {
        if (!e.targets.includes(a) && !e.targets.includes(b)) continue;
        const rate =
          e.eventType === "trade-agreement" ? -Math.abs(e.magnitude) : Math.abs(e.magnitude);
        m *= Math.pow(1 + Math.max(rate, -0.9), -elasticity);
      }
      return m;
    };

    const baseExp = new Map<string, number>();
    const scenExp = new Map<string, number>();
    for (let i = 0; i < nodes.length; i++) {
      for (let j = 0; j < nodes.length; j++) {
        if (i === j) continue;
        const A = nodes[i]!;
        const B = nodes[j]!;
        const d = distanceKm(A.iso, B.iso);
        if (!d) continue;
        const base = (A.gdp * B.gdp) / Math.pow(d, distExp);
        baseExp.set(A.iso, (baseExp.get(A.iso) ?? 0) + base);
        scenExp.set(A.iso, (scenExp.get(A.iso) ?? 0) + base * costMult(A.iso, B.iso));
      }
      if (i % 5 === 0)
        yield {
          progress: 0.2 + 0.7 * (i / nodes.length),
          message: `Re-pricing flows from ${countryName(nodes[i]!.iso)}`,
        };
    }
    const deltas: SimulationOutput["deltas"] = [];
    for (const [iso, base] of baseExp) {
      const scen = scenExp.get(iso) ?? base;
      const dp = base ? (scen - base) / base : 0;
      deltas.push({
        entity: iso,
        variable: "exports",
        baseline: 100,
        scenario: round(100 * (1 + dp)),
        deltaPct: round(dp),
      });
    }
    // The same change on the exports the country was observed to ship, in the dataset's units.
    for (const o of observed?.observations ?? []) {
      const base = baseExp.get(o.entity);
      if (!base || o.value === null) continue;
      const dp = (scenExp.get(o.entity)! - base) / base;
      deltas.push({
        entity: o.entity,
        variable: "exports-observed",
        baseline: round(o.value),
        scenario: round(o.value * (1 + dp)),
        deltaPct: round(dp),
      });
    }
    // Emit the tariffed BILATERAL flow deltas (entity "A>B") — the cleanly-MEASURABLE quantity a tariff
    // moves (a country's TOTAL exports are confounded by global trade growth, but the specific bilateral
    // flow between the tariffing pair is the tariff's direct, measurable effect — e.g. US↔China trade).
    for (const e of tariffs) {
      const pair = e.targets.filter((t) => nodes.some((n) => n.iso === t));
      for (const a of pair)
        for (const b of pair)
          if (a !== b) {
            const dp = costMult(a, b) - 1;
            deltas.push({
              entity: `${a}>${b}`,
              variable: "bilateral-exports",
              baseline: 100,
              scenario: round(100 * (1 + dp)),
              deltaPct: round(dp),
            });
          }
    }
    const causal: SimulationOutput["causal"] = [
      {
        step: `${tariffs.length} trade measure(s) re-price affected bilateral flows`,
        contribution: round(tariffs.reduce((s, e) => s + Math.abs(e.magnitude), 0)),
        via: "trade cost",
        model: "trade-gravity",
      },
      {
        step: `Gravity re-solves flows (elasticity ${elasticity})`,
        contribution: round(elasticity),
        via: "gravity",
        model: "trade-gravity",
      },
      {
        step: "Exporters into the tariffed market lose the most; third countries gain via diversion",
        contribution: 0,
        via: "trade diversion",
        model: "trade-gravity",
      },
    ];
    yield { progress: 1, message: "Complete", partial: { deltas, series: [], causal } };
  },
};

const RUNTIMES = new Map<string, GeoModel>(
  [commodityShock, ioPropagation, tradeGravity, ...PLANNING_MODELS].map((m) => [m.runtime, m]),
);
export function getModelRuntime(runtime: string): GeoModel | undefined {
  return RUNTIMES.get(runtime);
}
export function listModelRuntimes(): GeoModel[] {
  return Array.from(RUNTIMES.values());
}

/**
 * Each runtime's manifest: what `models/<runtime>.geomodel.tsx` declares when a project first names the model (a new
 * scenario binds one; the demonstration project writes all three). Names, bounds and defaults, no display labels.
 */
const MODEL_MANIFESTS: Readonly<Record<string, ModelData>> = {
  "commodity-shock": {
    runtime: "commodity-shock",
    version: "1.0",
    compatibleEvents: [
      "commodity-shock",
      "production-shock",
      "port-closure",
      "route-disruption",
      "pipeline-disruption",
      "export-control",
    ],
    parameterSchema: {
      baselinePrice: { default: 80, min: 40, max: 150 },
      priceElasticity: { default: 0.3, min: 0.1, max: 1 },
      costPassThrough: { default: 0.25, min: 0, max: 1 },
      enforcementEffectiveness: { default: 1, min: 0, max: 1 },
      uncertaintyPct: { default: 0.2, min: 0, max: 1 },
    },
    assumptions: [
      "Short-run oil demand is inelastic; price adjusts to clear the lost supply.",
      "Industrial output responds to energy cost in proportion to net-import dependence.",
      "No inter-country substitution or monetary-policy response is modelled in v1.",
    ],
    limitations: [
      "Energy-specific: non-energy shocks (e.g. rare earths) are approximated only.",
      "No general-equilibrium feedback.",
    ],
    citations: ["Simplified from standard commodity-shock / cost-pass-through literature."],
  },
  "input-output-propagation": {
    runtime: "input-output-propagation",
    version: "1.0",
    compatibleEvents: ["export-control", "production-shock", "supply-chain-relocation", "commodity-shock"],
    parameterSchema: {
      inputCostShare: { default: 0.15, min: 0, max: 1 },
      substitution: { default: 0.3, min: 0, max: 1 },
      enforcementEffectiveness: { default: 1, min: 0, max: 1 },
    },
    assumptions: [
      "Downstream output depends on the constrained input in proportion to exposure × cost share.",
      "Substitution eases the shock over ~12 months.",
    ],
    limitations: ["Single-input Leontief approximation; no full I-O matrix or price feedback."],
    citations: ["Simplified input-output / Leontief propagation."],
  },
  "trade-gravity": {
    runtime: "trade-gravity",
    version: "1.0",
    compatibleEvents: ["tariff", "trade-agreement", "sanction", "export-control"],
    parameterSchema: {
      tradeElasticity: { default: 1.5, min: 0.5, max: 4 },
      distanceExponent: { default: 1, min: 0.5, max: 2 },
      tradeToOutput: { default: 0.2, min: 0, max: 1 },
    },
    assumptions: ["Bilateral trade ∝ (GDP·GDP)/distance^δ.", "Tariffs raise trade cost; agreements lower it."],
    limitations: ["No sectoral detail; export index is relative, not USD."],
    citations: ["Standard gravity model of international trade (Tinbergen)."],
  },
};
export function modelManifest(runtime: string): ModelData {
  const manifest = MODEL_MANIFESTS[runtime] ?? PLANNING_MODELS.find((m) => m.runtime === runtime)?.manifest;
  if (!manifest) throw new Error(`no model runtime ${runtime}`);
  return structuredClone(manifest);
}

// ── helpers ──
/**
 * Import dependence from two energy datasets: 1 - production / consumption, held to 0..1, for the countries that have
 * both in the same units. Null (with the reason) when either is missing or they differ in units.
 */
function importDependence(ctx: ModelExecutionContext, warnings: string[]): DatasetData | null {
  const produced = ctx.getDataset("energy-production");
  const consumed = ctx.getDataset("energy-consumption");
  if (!produced || !consumed) return null;
  if (produced.units !== consumed.units) {
    warnings.push(`Energy production (${produced.units}) and consumption (${consumed.units}) differ in units: import dependence not derived.`);
    return null;
  }
  const made = new Map(produced.observations.map((o) => [o.entity, o.value]));
  const observations = consumed.observations.flatMap((o) => {
    const p = made.get(o.entity);
    if (p === undefined || p === null || !o.value) return [];
    return [{ entity: o.entity, value: Math.min(1, Math.max(0, 1 - p / o.value)), quality: "estimated" as const }];
  });
  return { ...consumed, units: "frac", observations };
}

function supplyShareOf(production: DatasetData, targets: string[], total: number): number {
  // A target can be a producer country (its production share) or a chokepoint (approximate the share of
  // supply transiting it — here, the summed production of Gulf producers when Hormuz is targeted).
  const gulf = ["SA", "IR", "IQ", "AE", "QA", "KW"];
  let s = 0;
  for (const t of targets) {
    if (t.startsWith("cp-hormuz"))
      s += sum(
        production.observations.filter((o) => gulf.includes(o.entity)).map((o) => o.value ?? 0),
      );
    else s += production.observations.find((o) => o.entity === t)?.value ?? 0;
  }
  return total ? s / total : 0;
}

/** Input-shock time factor: ramps in over the lag, then eases toward the substituted floor over ~12 mo. */
function ioFactor(idx: number, lag: number, _n: number, substitution: number): number {
  if (idx < lag) return (idx / Math.max(lag, 1)) * 0.5;
  const eased = Math.min(1, (idx - lag) / 12) * substitution;
  return 1 - eased;
}

/**
 * Great-circle distance (km) between two entity centroids, floored at 50 km.
 *
 * The haversine is `@commandagi/geo-core`'s, on the IUGG mean radius (6 371 008.77 m) rather than the
 * rounded 6 371 km this file used to carry — a 1.4e-6 relative change, four orders below the gravity
 * model's own parameter uncertainty, and worth taking because the arcs this applet DRAWS
 * (`projection.ts`) and the distances it PRICES are now the same sphere. Two great-circle
 * implementations under one map is how a flow gets drawn along one path and costed along another.
 *
 * The 50 km FLOOR stays here, because it is a modelling statement and not geometry: a gravity term
 * divides by `distance ^ exponent`, and two centroids that happen to be a few kilometres apart —
 * Singapore and Malaysia, the Netherlands and Germany — would otherwise dominate every other pair by
 * several orders of magnitude. It says "no two economies are closer than 50 km for trade-cost
 * purposes", which is a claim about trade, not about the earth.
 */
function distanceKm(a: string, b: string): number {
  const A = entityLocation(a);
  const B = entityLocation(b);
  if (!A || !B) return 0;
  const metres = greatCircleDistanceM({ lon: A.lng, lat: A.lat }, { lon: B.lng, lat: B.lat });
  return Math.max(metres / 1000, 50);
}

function shockFactor(idx: number, lag: number, dur: number, n: number): number {
  if (idx < lag) return (idx / Math.max(lag, 1)) * 0.4; // ramp-in
  if (dur > 0 && idx > lag + dur) {
    const recovered = Math.min(1, (idx - lag - dur) / 6);
    return 1 - recovered; // recovery over ~6 months
  }
  return 1;
}

function monthsBetween(start: string, end: string): string[] {
  const s = new Date(start + (start.length <= 7 ? "-01" : ""));
  const e = new Date(end + (end.length <= 7 ? "-01" : ""));
  const out: string[] = [];
  const d = new Date(s);
  while (d <= e && out.length < 120) {
    out.push(d.toISOString().slice(0, 7));
    d.setMonth(d.getMonth() + 1);
  }
  return out.length ? out : [start.slice(0, 7)];
}

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}
function round(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}
/** Deterministic PRNG so runs with the same seed reproduce exactly (spec §13 reproducibility). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
