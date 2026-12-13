// A RUN READ AS A COMPARISON: the baseline beside the scenario, each number with its spread, its unit and its
// sources, what the model assumed and what it does not know. The one reader of a planning run for every surface:
// the studio's comparison, the api's and the MCP tool's answer, the Matrix app's panel (docs/matrix/planning.md).
//
// Pure: no files.

import type { SimulationOutput } from "../models";
import type { SimulationData } from "../schemas";
import { entityLocation } from "../world";
import { parseGeoUri } from "./places";

export interface ComparisonRow {
  entity: string;
  /** The entity in words: a place's name, else its id. */
  place: string;
  variable: string;
  unit: string;
  baseline: number;
  /** The scenario's median (its only value when the model drew nothing for it). */
  scenario: number;
  low?: number;
  high?: number;
  /** scenario − baseline. */
  change: number;
  /** The change as a fraction of the baseline; absent when the baseline is 0. */
  changePct?: number;
}

/** A source the run read, for a person: its name, licence, address, when it was read and how many rows it used. */
export interface ComparisonSource {
  source: string;
  license?: string;
  url?: string;
  retrievedAt?: string;
  rows: number;
}

export interface Comparison {
  simulation?: string;
  scenario: string;
  status: SimulationData["status"];
  rows: ComparisonRow[];
  /** One line per dataset read: source, address, licence, when it was read, how many rows. */
  sources: string[];
  /** The same, as fields (no file paths: what a person outside the project reads). */
  read: ComparisonSource[];
  assumptions: string[];
  /** What the model does not know (its limitations), and the run's warnings. */
  unknowns: string[];
  warnings: string[];
  /** The draws the spread is over; 1 means a point estimate. */
  draws: number;
  /** The steps the model attributes the result to. */
  causal: SimulationOutput["causal"];
}

const placeName = (entity: string): string => {
  const g = entity.startsWith("geo:") ? parseGeoUri(entity) : null;
  if (g) return `${g.lat.toFixed(4)}, ${g.lng.toFixed(4)}`;
  if (entity.startsWith("link:")) return entity.slice(5).split(">").map(placeName).join(" to ");
  const [kind, rest] = entity.includes(":") && !entity.startsWith("geo:") ? [entity.slice(0, entity.indexOf(":")), entity.slice(entity.indexOf(":") + 1)] : ["", entity];
  if (kind === "lane") return `lane ${rest}`;
  if (kind === "country") return rest;
  return entityLocation(entity)?.name ?? entity;
};

export function comparisonOf(sim: SimulationData, simulationPath?: string): Comparison {
  const rows = (sim.output?.deltas ?? []).map((d) => {
    const change = d.scenario - d.baseline;
    return {
      entity: d.entity,
      place: d.label ?? placeName(d.entity),
      variable: d.variable,
      unit: d.unit ?? "",
      baseline: d.baseline,
      scenario: d.scenario,
      ...(d.low !== undefined ? { low: d.low } : {}),
      ...(d.high !== undefined ? { high: d.high } : {}),
      change,
      ...(d.baseline ? { changePct: change / Math.abs(d.baseline) } : {}),
    };
  });
  return {
    ...(simulationPath ? { simulation: simulationPath } : {}),
    scenario: sim.scenarioPath,
    status: sim.status,
    rows,
    sources: sim.citations ?? [],
    read: (sim.reads ?? []).map((r) => ({ source: r.source, ...(r.license ? { license: r.license } : {}), ...(r.sourceUrl ? { url: r.sourceUrl } : {}), ...(r.retrievedAt ? { retrievedAt: r.retrievedAt } : {}), rows: r.rows.length })),
    assumptions: sim.assumptions ?? [],
    unknowns: sim.limitations ?? [],
    warnings: sim.warnings ?? [],
    draws: sim.draws ?? 1,
    causal: sim.output?.causal ?? [],
  };
}

/**
 * A number for a person, in the English the planning words are written in: thousands grouped by commas, about three
 * significant figures. Written here, not read from the environment's locale, so a Worker and a page say it alike.
 */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  const [whole, frac = ""] = a.toFixed(digits).split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const tail = frac.replace(/0+$/, "");
  return `${v < 0 && Number(a.toFixed(digits)) !== 0 ? "-" : ""}${grouped}${tail ? `.${tail}` : ""}`;
}

/** The comparison as Markdown: what an agent hands a person, and what a report embeds. */
export function comparisonMarkdown(c: Comparison): string {
  const out: string[] = [];
  out.push(`| place | quantity | unit | baseline | scenario | 10th–90th percentile |`, `|---|---|---|---:|---:|---|`);
  for (const r of c.rows)
    out.push(`| ${r.place} | ${quantityWords(r.variable)} | ${r.unit} | ${formatNumber(r.baseline)} | ${formatNumber(r.scenario)} | ${r.low !== undefined && r.high !== undefined ? `${formatNumber(r.low)} to ${formatNumber(r.high)}` : "no spread"} |`);
  out.push("", `Spread over ${c.draws} draw${c.draws === 1 ? "" : "s"} of the uncertain parameters. A row with no spread is the data's own number, or follows from it with no uncertain parameter.`);
  const list = (title: string, xs: readonly string[]) => (xs.length ? ["", `**${title}**`, ...xs.map((x) => `- ${x}`)] : []);
  out.push(...list("Sources", c.sources), ...list("Assumptions", c.assumptions), ...list("What the model does not know", c.unknowns), ...list("Warnings", c.warnings));
  return out.join("\n");
}

/** Each quantity a planning model reports, in words a person reads (the row's `variable` is its key). */
export const QUANTITY_WORDS: Readonly<Record<string, string>> = {
  "transits-per-day": "Vessels through it a day",
  "capacity-per-day": "Deadweight tonnage through it a day",
  "voyage-length": "Voyage length",
  "added-days-per-voyage": "Days added to a diverted voyage",
  "added-vessel-days-per-day": "Vessel-days added each day",
  "added-cost": "Added cost of the detours",
  "added-cost-per-year": "Added cost of the detours, a year",
  "stranded-vessel-transits": "Voyages stranded",
  "stranded-vessel-transits-per-year": "Voyages stranded, a year",
  "stranded-capacity": "Tonnage stranded",
  "stranded-capacity-per-year": "Tonnage stranded, a year",
  "catchment-population": "People in the catchment",
  "population-within-3-km": "People within 3 km",
  "catchment-tracts": "Census tracts in the catchment",
  "annual-sales": "Sales a year",
  "sales-per-catchment-person": "Sales per person of the catchment",
  capacity: "Capacity",
  "fleet-capacity": "The country's fleet",
  "energy-lost": "Energy lost",
  "energy-lost-per-year": "Energy lost, a year",
  "replacement-cost": "Cost to replace it",
  "replacement-cost-per-year": "Cost to replace it, a year",
  "people-exposed": "People in the footprint",
  "people-harmed": "People harmed",
  "plants-exposed": "Power plants in the footprint",
  "capacity-exposed": "Generating capacity in the footprint",
  "capacity-out": "Generating capacity knocked out",
  "end-to-end-trip": "End-to-end trip",
  "people-served": "People near the line",
  "person-hours-saved": "Hours saved a year",
  "time-saved-value": "Value of the time saved",
};

/** A quantity in words: its own, else its key with spaces. */
export const quantityWords = (variable: string): string => QUANTITY_WORDS[variable] ?? variable.replace(/-/g, " ");
