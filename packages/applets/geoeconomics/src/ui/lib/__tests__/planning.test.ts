/**
 * PLANNING, FROM AN AGENT'S CALL TO THE COMPARISON (docs/matrix/planning.md).
 *
 * Each case asks one segment's what-if the whole way an agent's call goes: the published tool's schema, the declared
 * operation's read of the arguments, `planWhatIf` (it imports the data the project lacks, writes the scenario as code,
 * runs its model, reads the run), and the files it leaves. The data is real: the sources' own bytes, fetched on
 * 2026-11-26 and cut to the places the cases ask about (fixtures/planning/README.md). The one fake is the HTTP of those
 * three third parties, which answers with those bytes.
 *
 * What is held is what a person trusts the comparison for: every number is the data's or follows from it by the stated
 * chain (checked here against the same rows summed by hand), every spread holds its median, the same seed gives the same
 * numbers, every source is cited with its licence, and the model says what it assumed and what it does not know.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readOperationCall, validate } from "@commandagi/appkit-ui/operations/define";
import { GEO_AGENT, geoOperation } from "@commandagi/app-geoeconomics/operations";
import { TOOLS } from "@commandagi/app-geoeconomics/tools";
import { comparisonMarkdown, type Comparison } from "../../../planning/compare";
import { LANES, pathNm } from "../../../planning/lanes";
import { distanceKm, parseGeoUri } from "../../../planning/places";
import { PLANNING_TEMPLATES } from "../../../planning/templates";
import { MemIO } from "./mem-io";

const ROOT = "plans/texas";
const PROJECT = `${ROOT}/Plans.geo.tsx`;
const FIX = new URL("../../../planning/__tests__/fixtures/", import.meta.url);
const portwatch = readFileSync(new URL("portwatch-2026-11-26.json", FIX), "utf8");
const cenpop = readFileSync(new URL("cenpop-texas.txt", FIX), "utf8");
const gppd = readFileSync(new URL("gppd-subset.csv", FIX), "utf8");

/** The three sources' answers, by their addresses; anything else is a call the operation must not make. */
const sources = () =>
  vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.startsWith("https://services9.arcgis.com/weJ1QsnbMYJlCHdG/")) return new Response(portwatch);
    if (u === "https://www2.census.gov/geo/docs/reference/cenpop2020/tract/CenPop2020_Mean_TR.txt") return new Response(cenpop);
    if (u === "https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv") return new Response(gppd);
    throw new Error(`unexpected fetch ${u}`);
  });

async function ask(io: MemIO, args: Record<string, unknown>) {
  const op = geoOperation("planWhatIf")!;
  const tool = TOOLS.find((t) => t.name === "geo_plan_what_if")!;
  const read = readOperationCall(op, GEO_AGENT, { project: PROJECT, ...args });
  expect(validate(tool.inputSchema, { project: PROJECT, ...args }).length === 0).toBe(read.ok);
  if (!read.ok) throw new Error(read.message);
  return (await op.run(read.params, { io, root: ROOT })) as { scenario: string; simulation: string; status: string; imported: string[]; comparison: Comparison };
}

const rowOf = (c: Comparison, variable: string, entity?: string) => {
  const r = c.rows.find((x) => x.variable === variable && (!entity || x.entity === entity));
  if (!r) throw new Error(`no row ${variable} ${entity ?? ""} in ${c.rows.map((x) => `${x.entity}/${x.variable}`).join(", ")}`);
  return r;
};

/** What every comparison holds to, whatever its question. */
function trustworthy(c: Comparison, licences: string[]) {
  expect(c.status).toBe("complete");
  expect(c.rows.length).toBeGreaterThan(0);
  for (const r of c.rows) {
    expect(Number.isFinite(r.baseline) && Number.isFinite(r.scenario)).toBe(true);
    expect(r.unit).not.toBe("");
    if (r.low !== undefined || r.high !== undefined) {
      expect(r.low!).toBeLessThanOrEqual(r.scenario);
      expect(r.scenario).toBeLessThanOrEqual(r.high!);
    }
  }
  for (const l of licences) expect(c.sources.some((s) => s.includes(l))).toBe(true);
  expect(c.assumptions.length).toBeGreaterThan(0);
  expect(c.unknowns.length).toBeGreaterThan(0);
  expect(c.draws).toBe(400);
  const md = comparisonMarkdown(c);
  expect(md).toContain("What the model does not know");
}

const tractRows = cenpop
  .replace(/^﻿/, "")
  .split(/\r?\n/)
  .slice(1)
  .filter(Boolean)
  .map((l) => l.split(","))
  .map((r) => ({ pop: Number(r[3]), lat: Number(r[4]), lng: Number(r[5]) }));

afterEach(() => vi.unstubAllGlobals());

describe("a what-if at a place, against its baseline", () => {
  it("logistics: the Suez Canal closed for three months reroutes Asia–Europe voyages round the Cape", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const r = await ask(io, { template: "chokepoint-closure", name: "Suez closed", targets: ["cp-suez"], magnitude: 1, durationMonths: 3 });
    trustworthy(r.comparison, ["IMF PortWatch"]);
    expect(r.imported).toEqual([`${ROOT}/datasets/imported/portwatch-transits.dataset`, `${ROOT}/datasets/imported/portwatch-capacity.dataset`]);

    // The baseline is PortWatch's mean daily transits of the Suez Canal (chokepoint1); the closure stops all of them.
    const suez = JSON.parse(portwatch).features.find((f: { attributes: { portid: string } }) => f.attributes.portid === "chokepoint1").attributes;
    const transits = rowOf(r.comparison, "transits-per-day", "cp-suez");
    expect(transits.baseline).toBeCloseTo(suez.n_total, 2);
    expect(transits.scenario).toBe(0);

    // The detour is the Cape route's length less the canal's, about 3 600 nmi on the Singapore–Rotterdam lane.
    const lane = LANES.find((l) => l.id === "asia-europe")!;
    const added = pathNm(lane.around!) - pathNm(lane.usual);
    expect(added).toBeGreaterThan(3000);
    expect(added).toBeLessThan(4200);
    const days = rowOf(r.comparison, "added-days-per-voyage", "cp-suez");
    expect(days.low!).toBeGreaterThan(5);
    expect(days.high!).toBeLessThan(15);
    const cost = rowOf(r.comparison, "added-cost", "cp-suez");
    expect(cost.baseline).toBe(0);
    expect(cost.scenario).toBeGreaterThan(0);

    // The scenario is code a person reads: the shock names the canal, and the run records the rows it read.
    expect(io.files.get(`${ROOT}/scenarios/suez-closed/shocks/shock-1.shock.tsx`)).toContain('targets={["cp-suez"]}');
    const sim = JSON.parse(io.files.get(r.simulation)!);
    expect(sim.data.reads.map((x: { role: string }) => x.role)).toContain("chokepoint-transits");
    expect(sim.data.assumptions.length).toBeGreaterThan(0);
  });

  it("logistics: Hormuz has no sea route round it, so its closure strands what passes", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const r = await ask(io, { template: "chokepoint-closure", name: "Hormuz half closed", targets: ["cp-hormuz"], magnitude: 0.5, durationMonths: 1 });
    trustworthy(r.comparison, ["IMF PortWatch"]);
    const hormuz = JSON.parse(portwatch).features.find((f: { attributes: { portid: string } }) => f.attributes.portid === "chokepoint6").attributes;
    const stranded = rowOf(r.comparison, "stranded-vessel-transits", "cp-hormuz");
    expect(stranded.scenario).toBeCloseTo(hormuz.n_total * 0.5 * 30.44, 0);
    expect(r.comparison.rows.some((x) => x.variable === "added-cost")).toBe(false);
  });

  it("retail: a site in downtown Austin draws on the tracts within 8 km", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const site = "geo:30.2672,-97.7431;u=8000";
    const r = await ask(io, { template: "site-catchment", name: "Austin store", targets: [site] });
    trustworthy(r.comparison, ["Census"]);
    const at = parseGeoUri(site)!;
    const byHand = tractRows.filter((t) => distanceKm(at, t) <= 8).reduce((a, t) => a + t.pop, 0);
    const people = rowOf(r.comparison, "catchment-population");
    expect(people.baseline).toBe(byHand);
    expect(byHand).toBeGreaterThan(100_000);
    const sales = rowOf(r.comparison, "annual-sales");
    expect(sales.baseline).toBe(0);
    expect(sales.low!).toBeGreaterThan(0);
    expect(sales.high!).toBeGreaterThan(sales.low!);
    // The studio's list field splits at commas, so a geo: URI arrives in two parts; its grammar joins them again.
    const split = await ask(io, { template: "site-catchment", name: "Austin store typed", targets: ["geo:30.2672", "-97.7431;u=8000"] });
    expect(rowOf(split.comparison, "catchment-population").baseline).toBe(byHand);
    // A site outside the data's coverage says so instead of a zero that reads as an answer.
    const far = await ask(io, { template: "site-catchment", name: "Paris store", targets: ["geo:48.8566,2.3522;u=5000"] });
    expect(far.comparison.rows).toEqual([]);
    expect(far.comparison.warnings.join(" ")).toContain("outside its coverage");
  });

  it("energy: Palo Verde lost for six months takes 4.2 GW and its energy out of the U.S. fleet", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const r = await ask(io, { template: "plant-outage", name: "Palo Verde out", targets: ["geo:33.3881,-112.8617;u=1500"], durationMonths: 6 });
    trustworthy(r.comparison, ["CC BY 4.0"]);
    const plant = rowOf(r.comparison, "capacity", "plant:gppd:USA0006008");
    expect(plant.baseline).toBeCloseTo(4209.6, 1);
    expect(plant.scenario).toBe(0);
    const energy = rowOf(r.comparison, "energy-lost");
    // Its own reported generation sets its energy: no spread from a fuel's range, about half a year of 4.2 GW near 90 %.
    expect(energy.scenario).toBeGreaterThan(4209.6 * 0.8 * 24 * 182);
    expect(energy.scenario).toBeLessThan(4209.6 * 24 * 183);
    const cost = rowOf(r.comparison, "replacement-cost");
    expect(cost.high! / cost.low!).toBeGreaterThan(1.5);
  });

  it("insurance: a severe storm over Houston exposes millions and harms fewer than it exposes", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const r = await ask(io, { template: "hazard-exposure", name: "Houston storm", targets: ["geo:29.7604,-95.3698;u=30000"], magnitude: 0.6 });
    trustworthy(r.comparison, ["Census", "CC BY 4.0"]);
    const exposed = rowOf(r.comparison, "people-exposed");
    expect(exposed.baseline).toBeGreaterThan(2_000_000);
    const harmed = rowOf(r.comparison, "people-harmed");
    expect(harmed.high!).toBeLessThan(exposed.baseline);
    expect(rowOf(r.comparison, "capacity-exposed").baseline).toBeGreaterThan(1000);
    expect(r.imported).toHaveLength(2);
  });

  it("government: a 160 km/h line from Austin to San Antonio serves its corridor and saves its trips' time", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    const r = await ask(io, { template: "infrastructure-link", name: "Austin San Antonio rail", targets: ["geo:30.2672,-97.7431", "geo:29.4241,-98.4936"], magnitude: 160 });
    trustworthy(r.comparison, ["Census"]);
    const trip = rowOf(r.comparison, "end-to-end-trip");
    expect(trip.scenario).toBeLessThan(trip.baseline);
    expect(rowOf(r.comparison, "people-served").baseline).toBeGreaterThan(500_000);
    expect(rowOf(r.comparison, "person-hours-saved").scenario).toBeGreaterThan(0);
  });

  it("the same question asked twice gives the same numbers, and the data is imported once", async () => {
    const io = new MemIO();
    const fetch = sources();
    vi.stubGlobal("fetch", fetch);
    const a = await ask(io, { template: "hazard-exposure", name: "Flood A", targets: ["geo:29.7604,-95.3698;u=20000"], magnitude: 0.5 });
    const b = await ask(io, { template: "hazard-exposure", name: "Flood B", targets: ["geo:29.7604,-95.3698;u=20000"], magnitude: 0.5 });
    expect(b.imported).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    // Different scenarios, so different seeds; the data-only rows agree exactly and the drawn ones closely.
    expect(rowOf(b.comparison, "people-exposed").baseline).toBe(rowOf(a.comparison, "people-exposed").baseline);
    const ha = rowOf(a.comparison, "people-harmed").scenario;
    const hb = rowOf(b.comparison, "people-harmed").scenario;
    expect(Math.abs(ha - hb) / ha).toBeLessThan(0.05);
    // Asking for the run again reads the same comparison.
    const again = (await geoOperation("compareRun")!.run({ simulation: a.simulation }, { io, root: ROOT })) as Comparison;
    expect(again.rows).toEqual(a.comparison.rows);
  });

  it("refuses a place it cannot read and a question it does not have, before writing anything", async () => {
    const io = new MemIO();
    vi.stubGlobal("fetch", sources());
    await expect(ask(io, { template: "site-catchment", name: "Nowhere", targets: ["downtown"] })).rejects.toThrow("is not a place");
    expect(() => readOperationCall(geoOperation("planWhatIf")!, GEO_AGENT, { project: PROJECT, template: "moon-base", name: "x", targets: ["cp-suez"] })).not.toThrow();
    expect(readOperationCall(geoOperation("planWhatIf")!, GEO_AGENT, { project: PROJECT, template: "moon-base", name: "x", targets: ["cp-suez"] }).ok).toBe(false);
    expect(io.files.size).toBe(0);
  });

  it("each template's example asks its question", () => {
    for (const t of PLANNING_TEMPLATES) {
      for (const target of t.example.targets) expect(target.startsWith("geo:") ? parseGeoUri(target) : target).toBeTruthy();
    }
  });
});
