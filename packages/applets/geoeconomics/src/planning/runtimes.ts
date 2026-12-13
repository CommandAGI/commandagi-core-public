// THE PLANNING MODELS: what follows a change at a place, against the baseline without it, with its uncertainty.
//
// Each is a geo model runtime (`models.ts` registers them), so a planning question is an ordinary scenario of a geo
// project: its shocks are `.shock.tsx` files, its model a `.geomodel.tsx`, its run a `.simulation` that records every
// row it read and the source of each. What a planning model adds to the three country models:
//
//   • its targets may be any place, an RFC 5870 `geo:` URI (`places.ts`), and it reads datasets whose entities are
//     places (`DatasetData.places`): census tracts' centres of population, power plants, chokepoints' transits;
//   • it draws its uncertain parameters (`uncertainty.ts`) and reports each number as a median with its 10th and 90th
//     percentiles (`low`, `high`), in the row's own unit;
//   • every row compares the baseline (the place without the change) with the scenario (with it).
//
// Every number is computed from a stated chain of named parameters over the rows read; nothing is filled at random.
// A row whose number comes from the data alone (a count of people in a radius) has no spread: it is what the data
// says, and the data's own limits are said in the model's limitations.
//
// Pure: no files, no network, no clock.

import type { ModelExecutionContext, ModelUpdate, SimulationOutput } from "../models";
import type { ModelInput } from "../inputs";
import type { DatasetData, EventData, ModelData } from "../schemas";
import { entityLocation } from "../world";
import { formatNumber } from "./compare";
import { goesAround, lanesThrough, pathNm } from "./lanes";
import { distanceKm, distanceToSegmentKm, parseGeoUri, placesWithin, type GeoUri } from "./places";
import { drawParams, spread, triangular, type Bounds } from "./uncertainty";

type Delta = SimulationOutput["deltas"][number];
type Causal = SimulationOutput["causal"][number];

export interface PlanningModel {
  runtime: string;
  label: string;
  inputs: ModelInput[];
  /** The parameters drawn for the uncertainty; the others are choices the question makes. */
  uncertain: readonly string[];
  manifest: ModelData;
  execute(ctx: ModelExecutionContext): AsyncIterable<ModelUpdate>;
}

const DAYS_PER_MONTH = 30.44;

/** The days a shock lasts: its months, or a year for a permanent one (each model says which it reports). */
function shockDays(e: EventData): { days: number; permanent: boolean } {
  return e.durationMonths > 0 ? { days: e.durationMonths * DAYS_PER_MONTH, permanent: false } : { days: 365, permanent: true };
}

function boundsOf(ctx: ModelExecutionContext, manifest: ModelData): Record<string, Bounds> {
  return Object.fromEntries(Object.entries(ctx.bounds ?? manifest.parameterSchema).map(([k, v]) => [k, { min: v.min, max: v.max }]));
}

function draws(ctx: ModelExecutionContext, model: PlanningModel) {
  const n = Math.max(1, Math.min(5000, Math.round(ctx.params.draws ?? 400)));
  return drawParams(ctx.params, boundsOf(ctx, model.manifest), model.uncertain, n, ctx.seed);
}

/** A comparison row: the baseline, the scenario's median, and its 10th and 90th percentiles when it was drawn. */
function row(entity: string, variable: string, unit: string, baseline: number, scenario: number | readonly number[], label?: string): Delta {
  const s = typeof scenario === "number" ? null : spread(scenario);
  const mid = s ? s.p50 : (scenario as number);
  return {
    entity,
    variable,
    unit,
    baseline: round(baseline),
    scenario: round(mid),
    deltaPct: baseline ? round((mid - baseline) / Math.abs(baseline)) : 0,
    ...(s && s.p90 - s.p10 > 0 ? { low: round(s.p10), high: round(s.p90) } : {}),
    ...(label ? { label } : {}),
  };
}

/** Seven significant figures: more than any input knows, few enough to read. */
function round(v: number): number {
  return Number.isFinite(v) ? Number(v.toPrecision(7)) : 0;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** A shock's place targets, read as `geo:` URIs; a target that is not one is said in the warnings. */
function placeTargets(e: EventData, warnings: string[]): GeoUri[] {
  const out: GeoUri[] = [];
  for (const t of e.targets) {
    const p = parseGeoUri(t);
    if (p) out.push(p);
    else {
      const known = entityLocation(t);
      if (known) out.push({ lat: known.lat, lng: known.lng });
      else warnings.push(`${t} is not a place (a geo: URI or a place of the built-in world): it was not read.`);
    }
  }
  return out;
}

function done(deltas: Delta[], causal: Causal[], warnings: string[]): ModelUpdate {
  return { progress: 1, warnings, partial: { deltas, causal, series: [] } };
}

function missing(what: string): ModelUpdate {
  return done([], [], [`No dataset plays ${what}: import it first (the template names the import). The model produced no output.`]);
}

const entityOf = (p: GeoUri) => `geo:${p.lat},${p.lng}`;

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// logistics: a chokepoint closed → the voyages that go round, their days and their cost; what is stranded
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const chokepointReroute: PlanningModel = {
  runtime: "chokepoint-reroute",
  label: "Chokepoint closure: reroutes and their cost",
  inputs: [
    { role: "chokepoint-transits", kind: "logistics", from: ["portwatch-transits"] },
    { role: "chokepoint-capacity", kind: "logistics", optional: true, from: ["portwatch-capacity"] },
  ],
  uncertain: ["speedKnots", "vesselDayCostUsd"],
  manifest: {
    runtime: "chokepoint-reroute",
    version: "1.0",
    compatibleEvents: ["route-disruption", "port-closure", "conflict"],
    parameterSchema: {
      speedKnots: { default: 14, min: 11, max: 17 },
      vesselDayCostUsd: { default: 45000, min: 20000, max: 100000 },
      draws: { default: 400, min: 1, max: 5000 },
    },
    assumptions: [
      "A closure's magnitude is the share of the chokepoint's daily transits that stop passing it.",
      "Every vessel that stops passing takes the shortest way around at sea, when there is one; where there is none (Hormuz, the Bosphorus) its cargo is stranded for the shock's length.",
      "A voyage's added length is the difference of two great-circle chains of named waypoints (planning/lanes.ts), averaged over the lanes that pass the chokepoint.",
      "A vessel-day costs the same on the detour as on the usual route (charter, fuel and crew together), drawn between its bounds.",
      "Traffic is the mean daily transits PortWatch counted over the last year; the shock starts at once and lasts its months (a permanent one is reported for a year).",
    ],
    limitations: [
      "Freight rates and insurance premia are not modelled: a closure raises both, so the cost is the vessels' own cost, a lower bound of what shippers pay.",
      "No congestion at the ports and canals the detours load, and no cargo moving to rail, pipelines or air.",
      "PortWatch counts vessels from AIS positions; a vessel with its transponder off is not seen, so the traffic is a lower bound.",
      "The lanes are representative voyages, not every origin and destination: a voyage the lanes do not stand for can be longer or shorter.",
      "The shock's probability is reported, not applied: the numbers are what follows if it happens.",
    ],
    citations: [
      "IMF PortWatch, daily chokepoint transits from AIS (portwatch.imf.org).",
      "Lane lengths: great-circle legs over the waypoints in planning/lanes.ts (geo-core's haversine on the IUGG mean radius).",
    ],
  },
  async *execute(ctx) {
    const warnings: string[] = [];
    const transits = ctx.getDataset("chokepoint-transits");
    if (!transits) {
      yield missing("chokepoint-transits (IMF PortWatch transits)");
      return;
    }
    const capacity = ctx.getDataset("chokepoint-capacity");
    const byId = (d: DatasetData | null) => new Map((d?.observations ?? []).map((o) => [o.entity, o.value ?? 0]));
    const T = byId(transits);
    const C = byId(capacity);
    const ds = draws(ctx, chokepointReroute);
    const deltas: Delta[] = [];
    const causal: Causal[] = [];
    const closures = ctx.events.filter((e) => e.enabled && chokepointReroute.manifest.compatibleEvents.includes(e.eventType));
    if (!closures.length) warnings.push("No closure among the scenario's shocks: nothing changes.");
    yield { progress: 0.2, message: `${ds.length} draws over ${closures.length} closure(s)` };

    for (const e of closures) {
      const share = Math.min(1, Math.abs(e.magnitude));
      const { days, permanent } = shockDays(e);
      for (const cp of e.targets) {
        const name = entityLocation(cp)?.name ?? cp;
        const t = T.get(cp);
        if (t === undefined) {
          warnings.push(`${name}: the transits dataset has no row for it, so its closure was not computed.`);
          continue;
        }
        const stopped = t * share;
        deltas.push(row(cp, "transits-per-day", "vessels/day", t, t - stopped, name));
        const c = C.get(cp);
        if (c !== undefined) deltas.push(row(cp, "capacity-per-day", "dwt/day", c, c - c * share, name));

        const lanes = lanesThrough([cp]);
        const around = lanes.filter((l) => goesAround(l, [cp]));
        for (const l of lanes) {
          const usual = pathNm(l.usual);
          deltas.push(row(`lane:${l.id}`, "voyage-length", "nmi", usual, goesAround(l, [cp]) ? pathNm(l.around!) : usual, l.label));
        }
        if (!around.length) {
          // No sea route round it: what passes is stranded for the shock's length.
          deltas.push(row(cp, permanent ? "stranded-vessel-transits-per-year" : "stranded-vessel-transits", "vessels", 0, stopped * days, name));
          if (c !== undefined) deltas.push(row(cp, permanent ? "stranded-capacity-per-year" : "stranded-capacity", "dwt", 0, c * share * days, name));
          causal.push({ step: `${name} closed to ${Math.round(share * 100)} % of its ${t.toFixed(1)} transits a day`, contribution: share, via: "no sea route around it: the cargo waits or moves by land", model: chokepointReroute.runtime });
          continue;
        }
        const addedNm = sum(around.map((l) => pathNm(l.around!) - pathNm(l.usual))) / around.length;
        const addedDays = ds.map((d) => addedNm / ((d.speedKnots ?? 14) * 24));
        const vesselDays = addedDays.map((a) => a * stopped);
        const cost = ds.map((d, i) => vesselDays[i]! * (d.vesselDayCostUsd ?? 45000) * days);
        deltas.push(row(cp, "added-days-per-voyage", "days", 0, addedDays, name));
        deltas.push(row(cp, "added-vessel-days-per-day", "vessel-days/day", 0, vesselDays, name));
        deltas.push(row(cp, permanent ? "added-cost-per-year" : "added-cost", "USD", 0, cost, name));
        causal.push(
          { step: `${name} closed to ${Math.round(share * 100)} % of ${t.toFixed(1)} transits a day`, contribution: share, via: "IMF PortWatch's mean daily transits", model: chokepointReroute.runtime },
          { step: `each diverted voyage sails ${Math.round(addedNm)} nmi more, via ${[...new Set(around.map((l) => l.aroundVia))].join(" / ")}`, contribution: addedNm, via: `the lanes ${around.map((l) => l.id).join(", ")}`, model: chokepointReroute.runtime },
          { step: `${Math.round(days)} days of detours at a vessel-day's cost`, contribution: spread(cost).p50, via: "vessel-days × cost per vessel-day", model: chokepointReroute.runtime },
        );
      }
      if (e.probability < 1) warnings.push(`The shock's probability is ${e.probability}; the numbers are what follows if it happens, not weighted by it.`);
    }
    yield done(deltas, causal, warnings);
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// retail and real estate: a site opened → its catchment's people and what they may spend there
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const siteCatchment: PlanningModel = {
  runtime: "site-catchment",
  label: "A site's catchment",
  inputs: [{ role: "population-centers", kind: "population", from: ["census-population-centers"] }],
  uncertain: ["spendPerPersonUsd", "captureShare", "decayKm"],
  manifest: {
    runtime: "site-catchment",
    version: "1.0",
    compatibleEvents: ["capacity-expansion", "infrastructure"],
    parameterSchema: {
      spendPerPersonUsd: { default: 1200, min: 500, max: 2500 },
      captureShare: { default: 0.12, min: 0.03, max: 0.3 },
      decayKm: { default: 4, min: 1.5, max: 10 },
      draws: { default: 400, min: 1, max: 5000 },
    },
    assumptions: [
      "The catchment is every census tract whose centre of population lies within the target's radius (its geo: URI's u=, else 10 km).",
      "A person spends a year's spend in the site's category, of which the site captures a share at its door that falls with distance as exp(-d / decay).",
      "The shock's magnitude scales the site's draw (1 is a typical site of its kind).",
    ],
    limitations: [
      "No competitor is read: the capture share stands for the competition, so a site among many rivals draws less than it says.",
      "Straight-line distance, not drive time: a river, a ridge or a motorway changes who comes.",
      "U.S. tracts only (the Census Bureau's 2020 centres of population): a site elsewhere has no catchment data and says so.",
      "Population is the 2020 census count; growth since is not read.",
    ],
    citations: [
      "U.S. Census Bureau, 2020 Census Centers of Population by census tract (public domain).",
      "Distance decay of the Huff gravity model of retail trade (Huff, 1963), here as an exponential.",
    ],
  },
  async *execute(ctx) {
    const warnings: string[] = [];
    const pop = ctx.getDataset("population-centers");
    if (!pop) {
      yield missing("population-centers (Census centres of population)");
      return;
    }
    const ds = draws(ctx, siteCatchment);
    const deltas: Delta[] = [];
    const causal: Causal[] = [];
    for (const e of ctx.events.filter((x) => x.enabled && siteCatchment.manifest.compatibleEvents.includes(x.eventType))) {
      const draw = Math.abs(e.magnitude) || 1;
      for (const site of placeTargets(e, warnings)) {
        const km = (site.radiusM ?? 10000) / 1000;
        const tracts = placesWithin(pop, site, km);
        ctx.cite?.("population-centers", tracts.map((t) => t.id));
        const id = entityOf(site);
        if (!tracts.length) {
          warnings.push(`${id}: no tract's centre of population within ${km} km in the dataset read (${pop.provenance.source}); is the site outside its coverage?`);
          continue;
        }
        const people = sum(tracts.map((t) => t.value));
        const sales = ds.map((d) => draw * sum(tracts.map((t) => t.value * (d.spendPerPersonUsd ?? 1200) * (d.captureShare ?? 0.12) * Math.exp(-t.km / (d.decayKm ?? 4)))));
        const within = (r: number) => sum(tracts.filter((t) => t.km <= r).map((t) => t.value));
        deltas.push(row(id, "catchment-population", "people", people, people));
        deltas.push(row(id, "population-within-3-km", "people", within(3), within(3)));
        deltas.push(row(id, "catchment-tracts", "tracts", tracts.length, tracts.length));
        deltas.push(row(id, "annual-sales", "USD/year", 0, sales));
        deltas.push(row(id, "sales-per-catchment-person", "USD/person/year", 0, sales.map((s) => s / people)));
        causal.push(
          { step: `${tracts.length} tracts, ${formatNumber(Math.round(people))} people within ${km} km`, contribution: people, via: "Census centres of population", model: siteCatchment.runtime },
          { step: "each tract's spend captured at exp(-distance / decay)", contribution: spread(sales).p50, via: "Huff-style distance decay", model: siteCatchment.runtime },
        );
      }
    }
    yield done(deltas, causal, warnings);
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// energy: a plant lost → the capacity and energy gone, the share of its country's fleet, the cost to replace it
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Capacity factors by fuel where a plant has no generation figure: a typical year's range for the fuel. */
const CAPACITY_FACTOR: Readonly<Record<string, { min: number; mode: number; max: number }>> = {
  Nuclear: { min: 0.8, mode: 0.9, max: 0.94 },
  Coal: { min: 0.35, mode: 0.5, max: 0.7 },
  Gas: { min: 0.25, mode: 0.45, max: 0.65 },
  Oil: { min: 0.05, mode: 0.15, max: 0.3 },
  Hydro: { min: 0.3, mode: 0.4, max: 0.55 },
  Wind: { min: 0.25, mode: 0.33, max: 0.42 },
  Solar: { min: 0.15, mode: 0.22, max: 0.3 },
  Geothermal: { min: 0.6, mode: 0.75, max: 0.9 },
  Biomass: { min: 0.4, mode: 0.6, max: 0.75 },
};
const OTHER_CF = { min: 0.2, mode: 0.4, max: 0.6 };

export const plantOutage: PlanningModel = {
  runtime: "plant-outage",
  label: "A power plant lost",
  inputs: [{ role: "power-plants", kind: "energy", from: ["gppd-power-plants"] }],
  uncertain: ["replacementUsdPerMwh", "capacityFactorQuantile"],
  manifest: {
    runtime: "plant-outage",
    version: "1.0",
    compatibleEvents: ["production-shock", "natural-disaster", "conflict", "infrastructure"],
    parameterSchema: {
      replacementUsdPerMwh: { default: 90, min: 40, max: 250 },
      capacityFactorQuantile: { default: 0.5, min: 0, max: 1 },
      draws: { default: 400, min: 1, max: 5000 },
    },
    assumptions: [
      "The plants lost are those within the target's radius (its geo: URI's u=, else 2 km); the magnitude is the share of their capacity lost.",
      "A plant's energy is its newest reported or estimated generation (WRI's Global Power Plant Database), else its capacity at a capacity factor drawn from its fuel's typical range (planning/runtimes.ts CAPACITY_FACTOR).",
      "Lost energy is replaced at a cost per MWh drawn between its bounds (imports, peakers, demand response together).",
      "A permanent loss is reported for one year.",
    ],
    limitations: [
      "No grid model: whether the rest of the fleet can cover the loss at the hour it is needed (reserve margins, transmission limits) is not known here.",
      "The database's newest release is 2021 (v1.3.0): plants built or retired since are missing or still counted.",
      "The country's fleet is the plants the database lists, not its official installed capacity.",
    ],
    citations: ["World Resources Institute, Global Power Plant Database v1.3.0 (CC BY 4.0)."],
  },
  async *execute(ctx) {
    const warnings: string[] = [];
    const plants = ctx.getDataset("power-plants");
    if (!plants) {
      yield missing("power-plants (the Global Power Plant Database)");
      return;
    }
    const ds = draws(ctx, plantOutage);
    const deltas: Delta[] = [];
    const causal: Causal[] = [];
    const fleet = new Map<string, number>();
    for (const o of plants.observations) {
      const c = plants.places?.[o.entity]?.country;
      if (c) fleet.set(c, (fleet.get(c) ?? 0) + (o.value ?? 0));
    }
    for (const e of ctx.events.filter((x) => x.enabled && plantOutage.manifest.compatibleEvents.includes(x.eventType))) {
      const share = Math.min(1, Math.abs(e.magnitude));
      const { days, permanent } = shockDays(e);
      for (const at of placeTargets(e, warnings)) {
        const km = (at.radiusM ?? 2000) / 1000;
        const hit = placesWithin(plants, at, km);
        ctx.cite?.("power-plants", hit.map((p) => p.id));
        if (!hit.length) {
          warnings.push(`${entityOf(at)}: no plant of the dataset within ${km} km.`);
          continue;
        }
        let lostMw = 0;
        const energy = ds.map(() => 0);
        for (const p of hit) {
          const mw = p.value * share;
          lostMw += mw;
          deltas.push(row(`plant:${p.id}`, "capacity", "MW", p.value, p.value - mw, p.name));
          const gwh = Number(p.attributes?.generationGwh);
          const cf = CAPACITY_FACTOR[String(p.attributes?.fuel ?? "")] ?? OTHER_CF;
          // A draw's capacity factor: the plant's own, from its reported energy, else its fuel's typical range.
          ds.forEach((d, i) => {
            const own = Number.isFinite(gwh) && gwh > 0 ? Math.min(1, (gwh * 1000) / (p.value * 8766)) : null;
            const f = own ?? triangular(d.capacityFactorQuantile ?? 0.5, cf.min, cf.mode, cf.max);
            energy[i]! += mw * f * 24 * days;
          });
          if (!(Number.isFinite(gwh) && gwh > 0)) warnings.push(`${p.name ?? p.id}: no generation figure; its energy is its capacity at ${cf.mode} (${p.attributes?.fuel ?? "unknown fuel"}).`);
        }
        const countries = [...new Set(hit.map((p) => p.country).filter(Boolean))] as string[];
        for (const c of countries) {
          const total = fleet.get(c) ?? 0;
          const lostHere = sum(hit.filter((p) => p.country === c).map((p) => p.value * share));
          deltas.push(row(`country:${c}`, "fleet-capacity", "MW", total, total - lostHere));
        }
        deltas.push(row(entityOf(at), permanent ? "energy-lost-per-year" : "energy-lost", "MWh", 0, energy));
        deltas.push(row(entityOf(at), permanent ? "replacement-cost-per-year" : "replacement-cost", "USD", 0, energy.map((m, i) => m * (ds[i]!.replacementUsdPerMwh ?? 90))));
        causal.push(
          { step: `${hit.length} plant(s), ${Math.round(lostMw)} MW lost of ${Math.round(sum(hit.map((p) => p.value)))} MW`, contribution: lostMw, via: "WRI Global Power Plant Database", model: plantOutage.runtime },
          { step: `${Math.round(days)} days of their energy replaced`, contribution: spread(energy).p50, via: "generation or capacity factor × hours", model: plantOutage.runtime },
        );
      }
    }
    yield done(deltas, causal, warnings);
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// insurance: a hazard's footprint → the people and the plants in it, and those it may harm
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const hazardExposure: PlanningModel = {
  runtime: "hazard-exposure",
  label: "A hazard's exposure",
  inputs: [
    { role: "population-centers", kind: "population", from: ["census-population-centers"] },
    { role: "power-plants", kind: "energy", optional: true, from: ["gppd-power-plants"] },
  ],
  uncertain: ["harmAtCentre", "edgeShare"],
  manifest: {
    runtime: "hazard-exposure",
    version: "1.0",
    compatibleEvents: ["natural-disaster", "conflict"],
    parameterSchema: {
      harmAtCentre: { default: 0.25, min: 0.05, max: 0.6 },
      edgeShare: { default: 0.2, min: 0.05, max: 0.5 },
      draws: { default: 400, min: 1, max: 5000 },
    },
    assumptions: [
      "The footprint is a disc: the target's geo: URI and its radius (u=, else 25 km).",
      "The share of what is exposed that is harmed is the magnitude (severity, 0 to 1) × the harm at the centre, falling linearly to edgeShare of it at the edge.",
      "People are census tracts' 2020 counts at their centres of population; plants are the Global Power Plant Database's.",
    ],
    limitations: [
      "No hazard physics: a flood's depth, a storm's wind field and a quake's shaking are not modelled, only a footprint and a severity a person or an agent chose.",
      "No building stock, vulnerability curves or insured values: the harm is a share of people and capacity, not a loss in money.",
      "U.S. tracts only for people; plants worldwide.",
    ],
    citations: [
      "U.S. Census Bureau, 2020 Census Centers of Population by census tract (public domain).",
      "World Resources Institute, Global Power Plant Database v1.3.0 (CC BY 4.0).",
    ],
  },
  async *execute(ctx) {
    const warnings: string[] = [];
    const pop = ctx.getDataset("population-centers");
    if (!pop) {
      yield missing("population-centers (Census centres of population)");
      return;
    }
    const plants = ctx.getDataset("power-plants");
    const ds = draws(ctx, hazardExposure);
    const deltas: Delta[] = [];
    const causal: Causal[] = [];
    for (const e of ctx.events.filter((x) => x.enabled && hazardExposure.manifest.compatibleEvents.includes(x.eventType))) {
      const severity = Math.min(1, Math.abs(e.magnitude));
      for (const at of placeTargets(e, warnings)) {
        const km = (at.radiusM ?? 25000) / 1000;
        const id = entityOf(at);
        const share = (d: Record<string, number>, dk: number) => severity * (d.harmAtCentre ?? 0.25) * (1 - (1 - (d.edgeShare ?? 0.2)) * Math.min(1, dk / km));
        const tracts = placesWithin(pop, at, km);
        ctx.cite?.("population-centers", tracts.map((t) => t.id));
        if (!tracts.length) warnings.push(`${id}: no tract's centre of population within ${km} km in the dataset read; is the footprint outside its coverage?`);
        const people = sum(tracts.map((t) => t.value));
        deltas.push(row(id, "people-exposed", "people", people, people));
        deltas.push(row(id, "people-harmed", "people", 0, ds.map((d) => sum(tracts.map((t) => t.value * share(d, t.km))))));
        causal.push({ step: `${formatNumber(Math.round(people))} people in ${tracts.length} tracts within ${km} km`, contribution: people, via: "Census centres of population", model: hazardExposure.runtime });
        if (plants) {
          const hit = placesWithin(plants, at, km);
          ctx.cite?.("power-plants", hit.map((p) => p.id));
          const mw = sum(hit.map((p) => p.value));
          deltas.push(row(id, "plants-exposed", "plants", hit.length, hit.length));
          deltas.push(row(id, "capacity-exposed", "MW", mw, mw));
          deltas.push(row(id, "capacity-out", "MW", 0, ds.map((d) => sum(hit.map((p) => p.value * share(d, p.km))))));
          causal.push({ step: `${hit.length} plants, ${Math.round(mw)} MW within ${km} km`, contribution: mw, via: "Global Power Plant Database", model: hazardExposure.runtime });
        }
      }
    }
    yield done(deltas, causal, warnings);
  },
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// government: a road or a rail line added between two places → the people it serves and the time they save
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const infrastructureAccess: PlanningModel = {
  runtime: "infrastructure-access",
  label: "A new link's access",
  inputs: [{ role: "population-centers", kind: "population", from: ["census-population-centers"] }],
  uncertain: ["detourFactor", "todaySpeedKmh", "tripsPerPersonYear", "valueOfTimeUsd"],
  manifest: {
    runtime: "infrastructure-access",
    version: "1.0",
    compatibleEvents: ["infrastructure", "capacity-expansion"],
    parameterSchema: {
      corridorKm: { default: 8, min: 1, max: 50 },
      detourFactor: { default: 1.25, min: 1.1, max: 1.6 },
      todaySpeedKmh: { default: 85, min: 55, max: 105 },
      accessKm: { default: 4, min: 0, max: 20 },
      tripsPerPersonYear: { default: 4, min: 1, max: 20 },
      valueOfTimeUsd: { default: 19, min: 12, max: 32 },
      draws: { default: 400, min: 1, max: 5000 },
    },
    assumptions: [
      "The link runs straight between the shock's first two targets (geo: URIs) at the magnitude's speed in km/h (100 a road, 160 a fast rail line), 5 % longer than the straight line.",
      "Today the same trip takes the straight line × a detour factor at today's speed; with the link, a trip adds the access distance at today's speed.",
      "The people served live within the corridor of the line; each makes a number of trips along it a year.",
      "Time saved is valued at a value of travel time per hour (U.S. DOT guidance is about $19 for personal travel), drawn between its bounds.",
    ],
    limitations: [
      "No network model: the trips that switch to the link, induced demand and congestion on the roads it joins are not modelled.",
      "No construction cost, no freight, no emissions.",
      "U.S. tracts only (the Census Bureau's 2020 centres of population).",
    ],
    citations: [
      "U.S. Census Bureau, 2020 Census Centers of Population by census tract (public domain).",
      "U.S. DOT, The Value of Travel Time Savings: Departmental Guidance for Conducting Economic Evaluations (Revision 2, 2016 update).",
    ],
  },
  async *execute(ctx) {
    const warnings: string[] = [];
    const pop = ctx.getDataset("population-centers");
    if (!pop) {
      yield missing("population-centers (Census centres of population)");
      return;
    }
    const ds = draws(ctx, infrastructureAccess);
    const deltas: Delta[] = [];
    const causal: Causal[] = [];
    for (const e of ctx.events.filter((x) => x.enabled && infrastructureAccess.manifest.compatibleEvents.includes(x.eventType))) {
      const ends = placeTargets(e, warnings);
      if (ends.length < 2) {
        warnings.push(`A link needs two places (its two ends); the shock names ${ends.length}.`);
        continue;
      }
      const [a, b] = ends as [GeoUri, GeoUri];
      const speed = Math.abs(e.magnitude) > 1 ? Math.abs(e.magnitude) : 100;
      if (!(Math.abs(e.magnitude) > 1)) warnings.push(`The magnitude (${e.magnitude}) is not a speed in km/h; the link was taken at 100 km/h.`);
      const straight = distanceKm(a, b);
      const corridor = ctx.params.corridorKm ?? 8;
      const access = ctx.params.accessKm ?? 4;
      // The people near the line: tracts within the corridor of the segment (a disc round the midpoint finds them first).
      const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
      const near = placesWithin(pop, mid, straight / 2 + corridor).filter((t) => distanceToSegmentKm(t, a, b).km <= corridor);
      ctx.cite?.("population-centers", near.map((t) => t.id));
      const people = sum(near.map((t) => t.value));
      const id = `link:${entityOf(a)}>${entityOf(b)}`;
      const today = ds.map((d) => (straight * (d.detourFactor ?? 1.4)) / (d.todaySpeedKmh ?? 55));
      const withLink = ds.map((d) => (straight * 1.05) / speed + access / (d.todaySpeedKmh ?? 55));
      const saved = ds.map((d, i) => Math.max(0, today[i]! - withLink[i]!) * people * (d.tripsPerPersonYear ?? 4));
      deltas.push(row(id, "end-to-end-trip", "hours", spread(today).p50, withLink));
      deltas.push(row(id, "people-served", "people", people, people));
      deltas.push(row(id, "person-hours-saved", "person-hours/year", 0, saved));
      deltas.push(row(id, "time-saved-value", "USD/year", 0, saved.map((h, i) => h * (ds[i]!.valueOfTimeUsd ?? 19))));
      if (!near.length) warnings.push(`${id}: no tract's centre of population within ${corridor} km of the line in the dataset read.`);
      causal.push(
        { step: `a ${Math.round(straight)} km link at ${speed} km/h`, contribution: straight, via: "the straight line between its ends", model: infrastructureAccess.runtime },
        { step: `${formatNumber(Math.round(people))} people within ${corridor} km of it`, contribution: people, via: "Census centres of population", model: infrastructureAccess.runtime },
        { step: "their trips along it take less time", contribution: spread(saved).p50, via: "today's detour and speed against the link's", model: infrastructureAccess.runtime },
      );
    }
    yield done(deltas, causal, warnings);
  },
};

export const PLANNING_MODELS: readonly PlanningModel[] = [chokepointReroute, siteCatchment, plantOutage, hazardExposure, infrastructureAccess];
