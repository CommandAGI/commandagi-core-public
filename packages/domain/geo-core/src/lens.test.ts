// Lenses on real data (docs/matrix/lenses.md): each reader against a slice of the real file it reads (fixtures/lenses,
// cut 2026-11-26 from CommandAGI's production Drive and the public upstreams), the regions against Natural Earth's
// 1:50m countries (world-atlas 2.0.2, the file the Drive keeps), and the engine's invariants: equal-area cells that
// wrap at the antimeridian, a legend that holds every value, the Explorer, the linked selection and the place card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  EMPTY_SELECTION, classOf, colorOf, defaultPeriodOf, emphasisOf, explorerScatter, explorerTable, formatNumber, hexAreaKm2, hexCellOf, hexCentre, hexOutline,
  legendOf, lensFileOf, placeCard, pointsNear, regionIndexOf, selectRegion, valuesAt, type LensDefinition,
} from "./lens.js";
import { LENSES, lensById } from "./lens-catalog.js";
import { RegionLookup, countryIdOf, regionsOfTopology, type Topology } from "./lens-regions.js";
import {
  corporationOf, currencyChangePct, eonetPoints, issuerPoints, femaStateYears, gppdPoints, issuerPlaces, ofacCountryCounts, ourAirportsPoints, portwatchChokepoints, portwatchPorts, seriesRegions, unhcrPairs, usgsQuakePoints, worldEventPoints,
} from "./lens-readers.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/lenses/${name}`, import.meta.url), "utf8");
const json = (name: string) => JSON.parse(fixture(name));
// The countries file the Drive keeps is world-atlas 2.0.2's (a dev dependency here).
const atlas = createRequire(import.meta.url);
const countries = regionsOfTopology(atlas("world-atlas/countries-50m.json") as Topology, "countries", countryIdOf);
const lookup = new RegionLookup(countries);

test("Natural Earth's countries decode to ISO alpha-3 regions that hold their cities", () => {
  assert.equal(countries.length, 241);
  const named = countries.filter((c) => c.id.startsWith("iso3:"));
  assert.equal(named.length, 237, "four polygons ISO gives no code are drawn, never coloured");
  assert.equal(lookup.regionAt(48.8566, 2.3522)?.id, "iso3:FRA", "Paris");
  assert.equal(lookup.regionAt(-33.8688, 151.2093)?.id, "iso3:AUS", "Sydney");
  assert.equal(lookup.regionAt(64.0, -21.94)?.id, "iso3:ISL", "Reykjavík's coast");
  assert.equal(lookup.regionAt(42.6629, 21.1655)?.id, "iso3:XKX", "Pristina: Kosovo by its name");
  assert.equal(lookup.regionAt(65.0, 179.0)?.id, "iso3:RUS", "Chukotka, east of the antimeridian's cut");
  assert.equal(lookup.regionAt(0, -30), null, "the Atlantic is no country");
});

test("a World Bank series reads one value per country and year, the newest read winning, aggregates left off the map", () => {
  const { regions, count } = seriesRegions(fixture("wdi-ny.gdp.pcap.cd.csv"), "wdi:NY.GDP.PCAP.CD");
  assert.equal(regions["iso3:USA"]?.["2024"], 86169.6641581917);
  assert.equal(count.rows, 44);
  const def = lensById("economy.gdp-per-capita")!;
  const file = lensFileOf(def, { regions, reads: [], builtAt: "2026-11-26T00:00:00Z", regionsOf: countries.length, regionIds: new Set(countries.map((c) => c.id)) });
  assert.equal(file.regions["iso3:EUU"], undefined, "the EU aggregate has no polygon");
  assert.equal(file.defaultPeriod, "2025", "2025 is held for the three countries");
  assert.deepEqual(file.periods.slice(0, 2), ["2015", "2016"]);
  assert.equal(file.coverage.regionsWithValue, 3);
  assert.ok(valuesAt(file, "2024").get("iso3:IND")! < valuesAt(file, "2024").get("iso3:USA")!);
  assert.equal(file.legend.log, true);
});

test("WRI's power plants are placed in the country that holds them, sized by MW, rolled into cells and countries", () => {
  const { points } = gppdPoints(fixture("gppd-che.csv"), lookup);
  const gorges = points.find((p) => p.name.startsWith("Three Gorges Dam"))!;
  assert.equal(gorges.v, 22500);
  assert.equal(gorges.region, "iso3:CHN");
  assert.equal(gorges.c, 1, "hydro is renewable");
  const def = lensById("energy.power-plants")!;
  const file = lensFileOf(def, { points, reads: [], builtAt: "2026-11-26T00:00:00Z", regionsOf: countries.length });
  // WRI's country stands: seven Swiss plants on border rivers read as Germany, Italy or Austria at 1:50m.
  assert.ok(Math.abs(file.regions["iso3:CHE"]!.all! - 13_118) < 1e-6, "Switzerland's 13,118 MW");
  assert.equal(lookup.regionAt(47.5908, 8.1295)?.id, "iso3:DEU", "Albbruck's point, on the Rhine, is Germany's at 1:50m");
  const cells = file.hex!["2"]!;
  assert.equal(cells.reduce((a, c) => a + c.n, 0), points.length, "every plant is in exactly one cell");
  assert.ok(Math.abs(cells.reduce((a, c) => a + c.v, 0) - points.reduce((a, p) => a + p.v, 0)) < 1);
});

test("OurAirports keeps Iceland's large and medium airports", () => {
  const { points } = ourAirportsPoints(fixture("ourairports-is.csv"), lookup);
  assert.equal(points.length, 13);
  assert.equal(points.filter((p) => p.c === 0).length, 2, "Keflavík and Akureyri are large");
  assert.ok(points.every((p) => p.region === "iso3:ISL"));
  assert.equal(lookup.regionAt(65.656573, -18.072018)?.id, "iso3:ISL", "Akureyri: Chukotka's unwrapped ring holds nothing across the globe");
});

test("PortWatch's ports and chokepoints", () => {
  const ports = portwatchPorts([json("portwatch-ports-nld.json")], lookup).points;
  assert.equal(ports.length, 9);
  const rotterdam = ports.find((p) => p.name.startsWith("Rotterdam"))!;
  assert.equal(rotterdam.v, 32584);
  assert.equal(rotterdam.region, "iso3:NLD");
  const chokes = portwatchChokepoints(json("portwatch-chokepoints.json")).points;
  assert.equal(chokes.length, 28);
  assert.ok(chokes.some((p) => p.name === "Suez Canal" && p.v > 10_000));
});

test("the USGS feed and NASA's EONET as day points", () => {
  const quakes = usgsQuakePoints(json("usgs-2.5_month.json"), lookup);
  assert.equal(quakes.points.length + quakes.count.skipped, 25);
  assert.ok(quakes.points.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.t!) && p.v >= 2.45), "the M2.5 feed rounds to M2.5");
  const eonet = eonetPoints(json("eonet-open.json"), lookup).points;
  assert.equal(eonet.length, 15);
  assert.ok(eonet.some((p) => p.c !== 0), "a storm or ice event besides the fires");
  const near = pointsNear(quakes.points, quakes.points[0]!.lat, quakes.points[0]!.lon, 1);
  assert.equal(near[0]!.id, quakes.points[0]!.id);
});

test("FEMA counts a disaster once per state and year, however many counties it names", () => {
  const { regions, count } = femaStateYears([json("openfema-declarations.json")]);
  assert.equal(count.kept, 226);
  assert.equal(regions["iso3166-2:US-OK"]?.["2025"], 15);
});

test("OFAC's country programmes, and the thematic ones left uncounted", () => {
  const { regions, unplaced } = ofacCountryCounts(fixture("ofac-sdn-entries.csv"), "2026-11-12");
  assert.ok((regions["iso3:CUB"]?.["2026-11-12"] ?? 0) > 0);
  assert.ok(unplaced > 0, "SDGT and the narcotics programmes name no country");
});

test("UNHCR's pairs are flows from the country fled to the country hosting", () => {
  const { flows } = unhcrPairs([json("unhcr-pairs-2024-p1.json")]);
  assert.equal(flows.length, 15);
  assert.deepEqual(flows[0], { from: "iso3:AFG", to: "iso3:IRN", v: 3477082, t: "2024" });
});

test("world events are placed at their most specific place; Wikidata places the issuers", () => {
  const { points } = worldEventPoints([json("world-events-security-2026-11-25.json")], lookup);
  assert.equal(points.length, 20);
  assert.ok(points.every((p) => p.t === "2026-11-25" && p.c === 0));
  assert.equal(points[0]!.region, "iso3:ARE", "Dubai, the event's subdivision");
  const places = issuerPlaces(json("wikidata-issuers.json"));
  const apple = places.find((p) => p.cik === "0000320193")!;
  assert.equal(apple.exchange, 0, "Nasdaq, though Wikidata lists Tokyo too");
  assert.equal(lookup.regionAt(apple.lat, apple.lon)?.id, "iso3:USA");
  // The deep company's own script names its CIK (working/home+user-commandagi/entities/corporations/apple, 2026-11-26).
  const script = 'import { Corporation } from "../corporation.tsx";\n\nexport default () => <Corporation cik="0000320193" ticker="AAPL" name="Apple" />;\n';
  assert.deepEqual(corporationOf(script), { cik: "0000320193", ticker: "AAPL", name: "Apple" });
  const [p] = issuerPoints(places, [corporationOf(script)!], lookup).points;
  assert.equal(p!.name, "Apple (AAPL)");
  assert.equal(p!.region, "iso3:USA");
});

test("a currency's year against the dollar, either way it is quoted", () => {
  const days = new Map([["2025-11-20", 150], ["2026-11-20", 140]]);
  assert.equal(currencyChangePct(days, "per-usd")!.pct, 7.143, "fewer yen a dollar: the yen gained");
  assert.equal(currencyChangePct(new Map([["2025-11-20", 1.0], ["2026-11-20", 1.1]]), "usd-per")!.pct, 10);
});

test("hex cells cover equal areas, hold their points and wrap at the antimeridian", () => {
  for (const res of [0, 1, 2, 3]) {
    const id = hexCellOf(37.77, -122.42, res);
    const [lat, lon] = hexCentre(id);
    assert.ok(Math.abs(lat - 37.77) < 20 && Math.abs(lon + 122.42) < 20);
    assert.equal(hexCellOf(lat, lon, res), id, "a cell's centre is in the cell");
    assert.ok(hexOutline(id).length === 6);
  }
  assert.ok(Math.abs(hexAreaKm2(2) - 29_700) < 200, `${hexAreaKm2(2)} km²`);
  // Each side of the antimeridian maps into the grid's columns, never past them.
  for (const lon of [179.99, -179.99]) assert.match(hexCellOf(10, lon, 1), /^h1:(\d+):/);
  const cols = new Set([hexCellOf(0, 179.99, 1), hexCellOf(0, -179.99, 1)].map((id) => Number(id.split(":")[1])));
  assert.ok([...cols].every((c) => c >= 0 && c < 72));
});

test("a legend holds every value, with a colour for each class in light and dark", () => {
  const def = lensById("economy.gdp-growth")!;
  const lg = legendOf(def, [-8, -2, 0, 1, 3, 4, 12]);
  assert.equal(lg.colors.length, lg.breaks.length + 1);
  assert.equal(classOf(lg, 0), 3, "zero growth is the grey midpoint");
  assert.notEqual(colorOf(lg, 12), colorOf(lg, 12, true));
  const seq = legendOf(lensById("people.population")!, [1e3, 1e5, 1e6, 1e7, 1e8, 1e9]);
  assert.ok(seq.breaks.every((b, i) => i === 0 || b > seq.breaks[i - 1]!));
  assert.equal(formatNumber(1_416_000_000), "1.42 B");
  assert.equal(formatNumber(14_000), "14 K", "thousands divide by a thousand");
  assert.equal(formatNumber(6_000), "6,000");
});

test("the Explorer, the linked selection and the place card read one region index", () => {
  const gdp = lensFileOf(lensById("economy.gdp-per-capita")!, { regions: seriesRegions(fixture("wdi-ny.gdp.pcap.cd.csv"), "wdi:NY.GDP.PCAP.CD").regions, reads: [], builtAt: "t", regionsOf: 241 });
  const plants = lensFileOf(lensById("energy.power-plants")!, { points: gppdPoints(fixture("gppd-che.csv"), lookup).points, reads: [], builtAt: "t", regionsOf: 241 });
  const names = new Map(countries.map((c) => [c.id, c.name]));
  const index = regionIndexOf("t", [{ def: lensById("economy.gdp-per-capita")!, file: gdp }, { def: lensById("energy.power-plants")!, file: plants }], names);
  const table = explorerTable(index, ["economy.gdp-per-capita", "energy.power-plants"]);
  assert.equal(table[0]!.region, "iso3:USA", "sorted by GDP per person, highest first");
  assert.equal(table.at(-1)!.values[0], null, "a region with only plants sorts last on GDP");
  const scatter = explorerScatter(index, "economy.gdp-per-capita", "energy.power-plants");
  assert.equal(scatter.points.length, 0, "no fixture country has both");
  let sel = selectRegion(EMPTY_SELECTION, "iso3:USA");
  assert.equal(emphasisOf(sel, "iso3:USA"), "lit");
  assert.equal(emphasisOf(sel, "iso3:IND"), "dim");
  sel = selectRegion(sel, "iso3:IND", true);
  assert.deepEqual(sel.selected, ["iso3:USA", "iso3:IND"]);
  const card = placeCard(index, "iso3:CHE")!;
  assert.equal(card.name, "Switzerland");
  assert.equal(card.rows[0]!.lens, "energy.power-plants");
  assert.deepEqual(card.missing, ["GDP per person"], "a gap is named, never read as zero");
});

test("every lens of the catalog declares its sources, licences and what it cannot tell", () => {
  const ids = new Set<string>();
  for (const l of LENSES as readonly LensDefinition[]) {
    assert.ok(!ids.has(l.id), `${l.id} twice`);
    ids.add(l.id);
    assert.ok(l.sources.length && l.sources.every((s) => s.licence && s.licenceUrl.startsWith("https://") && s.attribution), l.id);
    assert.ok(l.coverageNote.length > 30, `${l.id} says what it cannot tell`);
    if (l.scale.kind === "categorical") assert.ok(l.categories && l.categories.length <= 8, l.id);
  }
  assert.equal(defaultPeriodOf({ a: { "2023": 1, "2024": 1 }, b: { "2023": 1, "2024": 1 }, c: { "2023": 1 }, d: { "2023": 1, "2025": 2 } }), "2024");
});
