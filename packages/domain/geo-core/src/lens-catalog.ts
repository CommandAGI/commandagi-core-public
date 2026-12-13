/**
 * THE LENSES CommandAGI builds for every georeferenced document (docs/matrix/lenses.md § the catalog). Each names its
 * input in CommandAGI's Drive (or the public upstream a live feed is), its sources with their licences, and what it
 * cannot tell. Adding a lens over a statistics series is one entry here; a lens of a new register also needs its
 * reader (./lens-readers) and its step in the api worker's build (data/lenses.ts).
 *
 * Licences were read on 2026-11-26 at the URLs given.
 */
import type { LensDefinition, LensSource } from "./lens.js";

const WDI: LensSource = {
  id: "wdi",
  title: "World Development Indicators",
  publisher: "The World Bank",
  url: "https://datacatalog.worldbank.org/search/dataset/0037712",
  licence: "CC BY 4.0",
  licenceUrl: "https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets",
  attribution: "The World Bank, World Development Indicators",
};
const OWID: LensSource = {
  id: "owid",
  title: "Our World in Data charts",
  publisher: "Our World in Data (Global Change Data Lab)",
  url: "https://ourworldindata.org",
  licence: "CC BY 4.0",
  licenceUrl: "https://ourworldindata.org/faqs#can-i-use-or-reproduce-your-data",
  attribution: "Our World in Data, and the sources each chart names",
};
const UNHCR: LensSource = {
  id: "unhcr",
  title: "Refugee Data Finder",
  publisher: "UNHCR, the UN Refugee Agency",
  url: "https://www.unhcr.org/refugee-statistics/",
  licence: "CC BY 4.0",
  licenceUrl: "https://www.unhcr.org/refugee-statistics/methodology/data-content/",
  attribution: "UNHCR Refugee Data Finder",
};
const GPPD: LensSource = {
  id: "wri-gppd",
  title: "Global Power Plant Database 1.3.0",
  publisher: "World Resources Institute",
  url: "https://datasets.wri.org/dataset/globalpowerplantdatabase",
  licence: "CC BY 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Global Energy Observatory, Google, KTH Royal Institute of Technology in Stockholm, Enipedia, World Resources Institute. 2021. Global Power Plant Database v1.3.0",
};
const OURAIRPORTS: LensSource = {
  id: "ourairports",
  title: "OurAirports data",
  publisher: "OurAirports (David Megginson and contributors)",
  url: "https://ourairports.com/data/",
  licence: "public domain",
  licenceUrl: "https://ourairports.com/about.html#credits",
  attribution: "OurAirports",
};
const PORTWATCH: LensSource = {
  id: "imf-portwatch",
  title: "PortWatch ports and chokepoints databases",
  publisher: "International Monetary Fund, with the University of Oxford",
  url: "https://portwatch.imf.org",
  licence: "IMF data terms (use and distribution with attribution)",
  licenceUrl: "https://www.imf.org/en/About/copyright-and-terms",
  attribution: "IMF PortWatch (portwatch.imf.org)",
};
const USGS: LensSource = {
  id: "usgs-earthquakes",
  title: "Earthquake Hazards Program real-time feed",
  publisher: "U.S. Geological Survey",
  url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php",
  licence: "public domain",
  licenceUrl: "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits",
  attribution: "U.S. Geological Survey",
};
const EONET: LensSource = {
  id: "nasa-eonet",
  title: "Earth Observatory Natural Event Tracker (EONET) v3",
  publisher: "NASA",
  url: "https://eonet.gsfc.nasa.gov",
  licence: "public domain (NASA data; each event names its source)",
  licenceUrl: "https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance",
  attribution: "NASA EONET, and the sources each event names",
};
const FEMA: LensSource = {
  id: "openfema",
  title: "OpenFEMA Disaster Declarations Summaries v2",
  publisher: "Federal Emergency Management Agency",
  url: "https://www.fema.gov/openfema-data-page/disaster-declarations-summaries-v2",
  licence: "public domain",
  licenceUrl: "https://www.fema.gov/about/openfema/terms-conditions",
  attribution: "FEMA and the Federal Government cannot vouch for the data or analyses derived from these data after the data have been retrieved from the Agency's website(s) and/or Data.gov.",
};
const OFAC: LensSource = {
  id: "ofac-sdn",
  title: "Specially Designated Nationals and Blocked Persons List",
  publisher: "U.S. Treasury, Office of Foreign Assets Control",
  url: "https://sanctionslist.ofac.treas.gov",
  licence: "public domain",
  licenceUrl: "https://home.treasury.gov/footer/privacy-act/copyright-and-use",
  attribution: "U.S. Department of the Treasury, OFAC",
};
const WIKIDATA: LensSource = {
  id: "wikidata",
  title: "Wikidata (headquarters, listings)",
  publisher: "Wikimedia Foundation and Wikidata's editors",
  url: "https://www.wikidata.org",
  licence: "CC0 1.0",
  licenceUrl: "https://www.wikidata.org/wiki/Wikidata:Licensing",
  attribution: "Wikidata",
};
const SEC: LensSource = {
  id: "sec-xbrl",
  title: "EDGAR's company identifiers (CIK)",
  publisher: "U.S. Securities and Exchange Commission",
  url: "https://www.sec.gov/edgar/sec-api-documentation",
  licence: "public domain",
  licenceUrl: "https://www.sec.gov/privacy#dissemination",
  attribution: "U.S. Securities and Exchange Commission, EDGAR",
};
const H10: LensSource = {
  id: "fred-h10",
  title: "H.10 Foreign Exchange Rates, through FRED",
  publisher: "Board of Governors of the Federal Reserve System; FRED, Federal Reserve Bank of St. Louis",
  url: "https://www.federalreserve.gov/releases/h10/",
  licence: "public domain (H.10); FRED's terms ask for the citation",
  licenceUrl: "https://fred.stlouisfed.org/legal/",
  attribution: "Board of Governors of the Federal Reserve System (US), retrieved from FRED, Federal Reserve Bank of St. Louis",
};
// The events are compiled from these upstreams (the truth stays in the platform's public day files,
// docs/world-events.md); a person reads who reported them, not who compiled them.
const WORLD_EVENTS: LensSource = {
  id: "world-events",
  title: "World events compiled from GDELT and the news",
  publisher: "The GDELT Project, and the outlets and registers each event names",
  url: "https://www.gdeltproject.org",
  licence: "GDELT's open terms; each outlet's and register's own",
  licenceUrl: "https://www.gdeltproject.org/about.html#termsofuse",
  attribution: "The GDELT Project, and the sources each event names",
};

const series = (file: string, series: string) => ({ kind: "series" as const, file, series });

/** Every country of the euro area on 2026-11-26 (Bulgaria from 2026-01-01), for the euro's exchange rate. */
export const EURO_AREA = ["AUT", "BEL", "BGR", "HRV", "CYP", "EST", "FIN", "FRA", "DEU", "GRC", "IRL", "ITA", "LVA", "LTU", "LUX", "MLT", "NLD", "PRT", "SVK", "SVN", "ESP"] as const;

/**
 * The H.10 rates the currencies lens reads (each a statistics series of `trade/fred/`), how each is quoted, and the
 * countries whose currency it is.
 */
export const CURRENCY_SERIES: readonly { readonly series: string; readonly file: string; readonly quote: "per-usd" | "usd-per"; readonly currency: string; readonly countries: readonly string[] }[] = [
  { series: "fred:DEXUSEU", file: "trade/fred/dexuseu.csv", quote: "usd-per", currency: "euro", countries: EURO_AREA },
  { series: "fred:DEXUSUK", file: "trade/fred/dexusuk.csv", quote: "usd-per", currency: "pound sterling", countries: ["GBR"] },
  { series: "fred:DEXJPUS", file: "trade/fred/dexjpus.csv", quote: "per-usd", currency: "yen", countries: ["JPN"] },
  { series: "fred:DEXCHUS", file: "trade/fred/dexchus.csv", quote: "per-usd", currency: "renminbi", countries: ["CHN"] },
  { series: "fred:DEXCAUS", file: "trade/fred/dexcaus.csv", quote: "per-usd", currency: "Canadian dollar", countries: ["CAN"] },
  { series: "fred:DEXMXUS", file: "trade/fred/dexmxus.csv", quote: "per-usd", currency: "Mexican peso", countries: ["MEX"] },
  { series: "fred:DEXINUS", file: "trade/fred/dexinus.csv", quote: "per-usd", currency: "Indian rupee", countries: ["IND"] },
  { series: "fred:DEXKOUS", file: "trade/fred/dexkous.csv", quote: "per-usd", currency: "won", countries: ["KOR"] },
  { series: "fred:DEXBZUS", file: "trade/fred/dexbzus.csv", quote: "per-usd", currency: "real", countries: ["BRA"] },
  { series: "fred:DEXSZUS", file: "trade/fred/dexszus.csv", quote: "per-usd", currency: "Swiss franc", countries: ["CHE", "LIE"] },
];

const WDI_COVERAGE = "These World Bank series are held for 45 of 217 economies until every economy is read (2026-11-26); a country without a value that year is grey, never estimated.";

export const LENSES: readonly LensDefinition[] = [
  // ── economy ──
  { id: "economy.gdp-per-capita", group: "economy", title: "GDP per person", description: "Gross domestic product divided by midyear population, in current US dollars.", unit: "US$", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("economy/wdi/ny.gdp.pcap.cd.csv", "wdi:NY.GDP.PCAP.CD"), sources: [WDI], coverageNote: `${WDI_COVERAGE} Current dollars: not adjusted for prices or for purchasing power.` },
  { id: "economy.gdp", group: "economy", title: "GDP", description: "Gross domestic product, current US dollars.", unit: "US$", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("economy/wdi/ny.gdp.mktp.cd.csv", "wdi:NY.GDP.MKTP.CD"), sources: [WDI], coverageNote: WDI_COVERAGE },
  { id: "economy.gdp-growth", group: "economy", title: "GDP growth", description: "Annual growth of real GDP at market prices, in constant local currency.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "diverging", center: 0 }, time: "year", input: series("economy/wdi/ny.gdp.mktp.kd.zg.csv", "wdi:NY.GDP.MKTP.KD.ZG"), sources: [WDI], coverageNote: WDI_COVERAGE },
  { id: "economy.manufacturing", group: "economy", title: "Manufacturing share", description: "Manufacturing, value added, as a share of GDP.", unit: "% of GDP", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("economy/wdi/nv.ind.manf.zs.csv", "wdi:NV.IND.MANF.ZS"), sources: [WDI], coverageNote: WDI_COVERAGE },
  { id: "economy.unemployment", group: "economy", title: "Unemployment", description: "Unemployed share of the labour force, ILO modelled estimate.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("labour/wdi/sl.uem.totl.zs.csv", "wdi:SL.UEM.TOTL.ZS"), sources: [WDI], coverageNote: `${WDI_COVERAGE} Modelled by the ILO where a country publishes no survey.` },
  { id: "economy.inflation", group: "economy", title: "Inflation", description: "Annual change of consumer prices.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "diverging", center: 0 }, time: "year", input: series("prices/wdi/fp.cpi.totl.zg.csv", "wdi:FP.CPI.TOTL.ZG"), sources: [WDI], coverageNote: WDI_COVERAGE },
  // ── people ──
  { id: "people.population", group: "people", title: "Population", description: "People living in the country.", unit: "people", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("population/owid/population.csv", "owid:population"), sources: [OWID], coverageNote: "Our World in Data's series (the UN's World Population Prospects for recent years) for every country; the years shown start at 1960." },
  { id: "people.density", group: "people", title: "Population density", description: "People per square kilometre of land.", unit: "people/km²", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("population/owid/population-density.csv", "owid:population-density"), sources: [OWID], coverageNote: "A country's mean: a city and its desert weigh the same per km²." },
  { id: "people.median-age", group: "people", title: "Median age", description: "The age that divides the population into two halves.", unit: "years", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("population/owid/median-age.csv", "owid:median-age"), sources: [OWID], coverageNote: "The UN's estimates, and its projections for years ahead of today: the slider stops at the newest year held, which may be a projection." },
  { id: "people.life-expectancy", group: "people", title: "Life expectancy", description: "Years a newborn would live at the year's death rates.", unit: "years", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("health/owid/life-expectancy.csv", "owid:life-expectancy"), sources: [OWID], coverageNote: "A period measure: it reads the deaths of that year, not the future of a child born then." },
  { id: "people.child-mortality", group: "people", title: "Child mortality", description: "Share of children who die before their fifth birthday.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("health/owid/child-mortality.csv", "owid:child-mortality"), sources: [OWID], coverageNote: "The UN IGME's estimates; where a country registers few deaths they are modelled." },
  { id: "people.urban", group: "people", title: "Urban share", description: "Share of people who live in urban areas, by each country's own definition.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("population/owid/share-of-population-urban.csv", "owid:share-of-population-urban"), sources: [OWID], coverageNote: "Each country defines urban its own way, so two countries' shares are not one measure." },
  { id: "people.refugees-hosted", group: "people", title: "Refugees hosted", description: "Refugees under UNHCR's mandate living in the country (the country of asylum).", unit: "people", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("population/unhcr/refugees-by-asylum.csv", "unhcr:refugees-by-asylum"), sources: [UNHCR], coverageNote: "UNHCR's mandate only: Palestine refugees under UNRWA are not counted; the newest year is mid-year and partial." },
  { id: "people.internet", group: "people", title: "Internet use", description: "Share of people who used the Internet in the last three months.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("software/wdi/it.net.user.zs.csv", "wdi:IT.NET.USER.ZS"), sources: [WDI], coverageNote: WDI_COVERAGE },
  // ── energy ──
  { id: "energy.power-plants", group: "energy", title: "Power plants", description: "Every power plant of 1 MW or more that WRI's database holds, sized by its capacity.", unit: "MW", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "none", rollup: { op: "sum", label: "capacity", unit: "MW" }, categories: [{ id: "fossil", label: "Fossil (coal, gas, oil)" }, { id: "renewable", label: "Renewable (hydro, solar, wind …)" }, { id: "nuclear", label: "Nuclear, storage, other" }], input: { kind: "dataset", reader: "gppd", file: "datasets/wri/global-power-plant-database-1.3.0.csv", upstream: "https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv", refreshDays: 365 }, sources: [GPPD], coverageNote: "A snapshot of 2021 (WRI stopped updating it): plants built since are missing, small rooftop solar is not there, and China's coverage is partial." },
  { id: "energy.renewables", group: "energy", title: "Renewable electricity", description: "Share of electricity generated from renewable sources.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("energy/owid/share-electricity-renewables.csv", "owid:share-electricity-renewables"), sources: [OWID], coverageNote: "Ember's and the Energy Institute's figures as Our World in Data compiles them; electricity only, not all energy." },
  { id: "energy.electricity-per-person", group: "energy", title: "Electricity per person", description: "Electricity generated per person in a year.", unit: "kWh", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("energy/owid/per-capita-electricity-generation.csv", "owid:per-capita-electricity-generation"), sources: [OWID], coverageNote: "Generated, not used: an exporter of power reads high, an importer low." },
  { id: "energy.electricity-access", group: "energy", title: "Access to electricity", description: "Share of people with access to electricity.", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("energy/wdi/eg.elc.accs.zs.csv", "wdi:EG.ELC.ACCS.ZS"), sources: [WDI], coverageNote: WDI_COVERAGE },
  // ── infrastructure ──
  { id: "infrastructure.airports", group: "infrastructure", title: "Airports", description: "Large and medium airports, each counted once.", unit: "airports", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "none", rollup: { op: "count", label: "airports", unit: "airports" }, categories: [{ id: "large", label: "Large airport" }, { id: "medium", label: "Medium airport" }], input: { kind: "dataset", reader: "ourairports", file: "datasets/ourairports/airports.csv", upstream: "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv", refreshDays: 7 }, sources: [OURAIRPORTS], coverageNote: "Contributors classify an airport's size; small airports, heliports and closed fields are left out. No passenger numbers." },
  { id: "infrastructure.ports", group: "infrastructure", title: "Sea ports", description: "Ports and the vessel calls PortWatch counted there in a year, by the vessel type with most calls.", unit: "vessel calls", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "none", rollup: { op: "sum", label: "vessel calls", unit: "calls" }, categories: [{ id: "container", label: "Mostly container ships" }, { id: "dry-bulk", label: "Mostly dry bulk" }, { id: "tanker", label: "Mostly tankers" }, { id: "other", label: "Other" }], input: { kind: "dataset", reader: "portwatch-ports", file: "datasets/imf-portwatch/ports.json", upstream: "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_ports_database/FeatureServer/0/query", refreshDays: 30 }, sources: [PORTWATCH], coverageNote: "Calls seen in AIS positions by PortWatch's model: a ship that turns its transponder off is not counted, and the counts are a year's, not today's." },
  { id: "infrastructure.chokepoints", group: "infrastructure", title: "Maritime chokepoints", description: "The 28 straits and canals PortWatch follows, sized by their yearly vessel transits.", unit: "transits", geometry: "points", regions: "countries", scale: { kind: "sequential", log: true }, time: "none", input: { kind: "dataset", reader: "portwatch-chokepoints", file: "datasets/imf-portwatch/chokepoints.json", upstream: "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_chokepoints_database/FeatureServer/0/query", refreshDays: 30 }, sources: [PORTWATCH], coverageNote: "Yearly transits seen in AIS, not the day-by-day counts." },
  // ── hazards ──
  { id: "hazards.earthquakes", group: "hazards", title: "Earthquakes", description: "Earthquakes of magnitude 2.5 and over in the last 30 days, by magnitude.", unit: "magnitude", geometry: "points", regions: "countries", scale: { kind: "sequential" }, time: "day", rollup: { op: "count", label: "earthquakes (30 days)", unit: "earthquakes" }, input: { kind: "live", reader: "usgs-quakes", upstream: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_month.geojson", everyMinutes: 15 }, sources: [USGS], coverageNote: "The USGS feed is complete to about M2.5 in the United States and to about M4.5 elsewhere: a small quake abroad is often missing. An event offshore has no country." },
  { id: "hazards.natural-events", group: "hazards", title: "Wildfires, storms, volcanoes", description: "Natural events NASA's EONET tracks as open, seen in the last 30 days, at their newest position.", unit: "events", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "day", rollup: { op: "count", label: "open natural events", unit: "events" }, categories: [{ id: "wildfires", label: "Wildfire" }, { id: "severeStorms", label: "Severe storm" }, { id: "volcanoes", label: "Volcano" }, { id: "floods", label: "Flood" }, { id: "seaLakeIce", label: "Sea and lake ice" }, { id: "other", label: "Other" }], input: { kind: "live", reader: "eonet", upstream: "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30", everyMinutes: 30 }, sources: [EONET], coverageNote: "EONET follows the events its sources (IRWIN, NOAA, the Smithsonian GVP …) publish; most wildfires listed are in the United States and Canada, and a fire not reported there is not here." },
  { id: "hazards.us-disasters", group: "hazards", title: "US disaster declarations", description: "Federal disaster and emergency declarations per state and year.", unit: "declarations", geometry: "choropleth", regions: "us-states", scale: { kind: "sequential" }, time: "year", input: { kind: "dataset", reader: "fema", file: "datasets/openfema/disaster-declarations.json", upstream: "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries", refreshDays: 1 }, sources: [FEMA], coverageNote: "A declaration is a political act as well as a measure of damage; one disaster counts once per state and year it was declared in. United States only, from 2000." },
  // ── climate ──
  { id: "climate.co2-per-person", group: "climate", title: "CO₂ per person", description: "Carbon dioxide from fossil fuels and industry per person, territorial.", unit: "t", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("environment/owid/co-emissions-per-capita.csv", "owid:co-emissions-per-capita"), sources: [OWID], coverageNote: "Territorial: emissions where goods are made, not where they are consumed; land use is not included." },
  { id: "climate.forest", group: "climate", title: "Forest cover", description: "Forest area as a share of land area.", unit: "% of land", geometry: "choropleth", regions: "countries", scale: { kind: "sequential" }, time: "year", input: series("environment/wdi/ag.lnd.frst.zs.csv", "wdi:AG.LND.FRST.ZS"), sources: [WDI], coverageNote: `${WDI_COVERAGE} The FAO's forest assessments, interpolated between them by the FAO.` },
  // ── markets ──
  { id: "markets.issuers", group: "markets", title: "Followed companies", description: "The companies the market monitors follow, at their headquarters, by where they are listed.", unit: "companies", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "none", rollup: { op: "count", label: "followed companies", unit: "companies" }, categories: [{ id: "nasdaq", label: "Listed on Nasdaq" }, { id: "nyse", label: "Listed on the NYSE" }, { id: "other", label: "Listed elsewhere" }], input: { kind: "dataset", reader: "issuers", file: "datasets/wikidata/issuer-headquarters.json", upstream: "https://query.wikidata.org/sparql", refreshDays: 30 }, sources: [WIKIDATA, SEC], coverageNote: "Only the 33 companies the market monitors follow deeply, placed at Wikidata's point of their headquarters; a company Wikidata gives no point is left out. Prices are not shown: the price providers' terms do not let them be passed on." },
  { id: "markets.currencies", group: "markets", title: "Currencies against the dollar", description: "How much a currency gained or lost against the US dollar over the last year (H.10 noon rates).", unit: "%", geometry: "choropleth", regions: "countries", scale: { kind: "diverging", center: 0 }, time: "none", input: { kind: "drive", reader: "currencies", files: "statistics/trade/fred/dex*.csv", everyMinutes: 360 }, sources: [H10], coverageNote: "Ten currencies (the euro colours all 21 euro countries); every other country is grey. Noon buying rates in New York, not a market close." },
  // ── events ──
  { id: "events.world", group: "events", title: "World events", description: "What happened in the last 14 days, compiled from GDELT and the news, at the most specific place each event names.", unit: "salience", geometry: "points", regions: "countries", scale: { kind: "categorical" }, time: "day", rollup: { op: "count", label: "events (14 days)", unit: "events" }, categories: [{ id: "security", label: "Security" }, { id: "politics", label: "Politics" }, { id: "economic", label: "Economic" }, { id: "disaster", label: "Disaster" }, { id: "health", label: "Health" }, { id: "legal", label: "Legal" }, { id: "infrastructure", label: "Infrastructure" }, { id: "other", label: "Other" }], input: { kind: "drive", reader: "world-events", files: "records/world-events/<domain>/<yyyy>/<day>.json", everyMinutes: 30 }, sources: [WORLD_EVENTS], coverageNote: "Public events only; most are GDELT's machine coding of the news, placed at the country's or region's label point when the source names no city. Salience is how much the world noticed, not how much it matters." },
  // ── trade ──
  { id: "trade.sanctions", group: "trade", title: "US sanctions listings", description: "Entries of OFAC's SDN list in force under each country's sanctions programme.", unit: "listings", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "none", input: { kind: "drive", reader: "ofac", files: "records/rules/sanctions/ofac-sdn-entries.csv", everyMinutes: 360 }, sources: [OFAC], coverageNote: "OFAC's list only (the UN's and the EU's lists are not counted here), and only its country programmes: a listing under a thematic programme (terrorism, narcotics, cyber) names no country and is not on the map." },
  { id: "trade.openness", group: "trade", title: "Trade openness", description: "Exports plus imports of goods and services as a share of GDP.", unit: "% of GDP", geometry: "choropleth", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: series("trade/wdi/ne.trd.gnfs.zs.csv", "wdi:NE.TRD.GNFS.ZS"), sources: [WDI], coverageNote: `${WDI_COVERAGE} An entrepôt (Singapore, Hong Kong) reads above 100 %.` },
  { id: "trade.fdi", group: "trade", title: "Foreign direct investment", description: "Net inflows of foreign direct investment as a share of GDP.", unit: "% of GDP", geometry: "choropleth", regions: "countries", scale: { kind: "diverging", center: 0 }, time: "year", input: series("trade/wdi/bx.klt.dinv.wd.gd.zs.csv", "wdi:BX.KLT.DINV.WD.GD.ZS"), sources: [WDI], coverageNote: `${WDI_COVERAGE} Flows through holding companies (Luxembourg, Ireland) swing far from the real investment.` },
  { id: "people.refugee-flows", group: "people", title: "Refugee flows", description: "Refugees by the country they fled and the country hosting them, pairs of 10,000 or more.", unit: "people", geometry: "flows", regions: "countries", scale: { kind: "sequential", log: true }, time: "year", input: { kind: "dataset", reader: "unhcr-pairs", file: "datasets/unhcr/refugees-origin-asylum.json", upstream: "https://api.unhcr.org/population/v1/population/", refreshDays: 7 }, sources: [UNHCR], coverageNote: "Stocks at each year's end, not movements in the year; UNHCR's mandate only; pairs under 10,000 people are not drawn but count in the hosted total." },
];

/** A lens by id. */
export function lensById(id: string): LensDefinition | undefined {
  return LENSES.find((l) => l.id === id);
}

/** The groups in the order a picker lists them, with their names. */
export const LENS_GROUPS: readonly { readonly id: LensDefinition["group"]; readonly title: string }[] = [
  { id: "economy", title: "Economy" },
  { id: "people", title: "People" },
  { id: "energy", title: "Energy" },
  { id: "infrastructure", title: "Infrastructure" },
  { id: "hazards", title: "Hazards" },
  { id: "climate", title: "Climate" },
  { id: "markets", title: "Markets" },
  { id: "events", title: "World events" },
  { id: "trade", title: "Sanctions and trade" },
];

/** The region sets' files in the Drive, their upstreams and credits (the lens door serves them as they are). */
export const REGION_FILES = {
  countries: {
    file: "datasets/natural-earth/countries-50m.topo.json",
    upstream: "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json",
    source: { id: "natural-earth", title: "Natural Earth 1:50m Admin 0, through world-atlas 2.0.2", publisher: "Natural Earth", url: "https://www.naturalearthdata.com", licence: "public domain", licenceUrl: "https://www.naturalearthdata.com/about/terms-of-use/", attribution: "Made with Natural Earth" } satisfies LensSource,
  },
  "us-states": {
    file: "datasets/us-census/states-10m.topo.json",
    upstream: "https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json",
    source: { id: "us-census-cb", title: "Census Bureau cartographic boundaries (states), through us-atlas 3.0.1", publisher: "U.S. Census Bureau", url: "https://www.census.gov/geographies/mapping-files/time-series/geo/carto-boundary-file.html", licence: "public domain", licenceUrl: "https://www.census.gov/about/policies/open-gov/open-data.html", attribution: "U.S. Census Bureau" } satisfies LensSource,
  },
} as const;
