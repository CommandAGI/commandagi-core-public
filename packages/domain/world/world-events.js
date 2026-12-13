/**
 * World events (docs/world-events.md): one record for each thing that happened in the world, from every source
 * CommandAGI's Drive reads. Two ways in, one shape out:
 *
 *   mappers      a structured source's record (a court opinion, a roll call, a rate decision, a sanction listing, a
 *                ranking's crossing) becomes an event by a program that reads its fields by their grammar
 *                (world-event-mappers.js; AGENTS.md § code: machine records, not people's words);
 *   the extractor  a fixed pipeline groups the news readers' articles by structured fields and asks a model once a
 *                batch what happened, in its own words (world-event-extract.js); an agent reviews its output once a day
 *                (news/event-extractor/README.md).
 *
 * An event has its scope (where it acts) and its reach (how far it was read), its region, its domain and kind, its
 * actors and places as ids with their labels, when it happened and when it was first reported, its status, its sources,
 * a confidence, and the narratives it advances and the series it should move. Its coverage, salience, terms and
 * visibility are derived from its sources (`withDerived`), never judged.
 *
 *   a day file   `records/world-events/<domain>/<yyyy>/<yyyy-mm-dd>.json` (public events) and
 *                `records/world-events/private/<domain>/<yyyy>/<yyyy-mm-dd>.json` (events drawn only from sources whose
 *                terms forbid passing them on): the day it happened. The writers fold into it by key (`foldEvents`), and
 *                two events of one happening are merged into one (`mergeEvents`).
 *   the graph    each event is a node of the world-model graph and its actors, places, regions, reporters, courts,
 *                narratives and series are its edges (`graphTables`).
 *   the day door the public events of one day, compact, for a client that places them itself (`dayShard`).
 *
 * Pure: no clock, no I/O. Nothing here reads an article's words.
 */
import { TERMS } from './terms.js';
import { COUNTRIES } from './countries.js';
import { isPoint, placePoint } from './places.js';
import { mediaProblems, ENRICH_PROGRAM } from './world-event-media.js';
import { buildIndex, indexFolder, keysPath, labelsPath, nodesPath, manifestText } from './table-index.js';
import { INDEX_MANIFEST, INDEX_MANIFEST_PRIVATE } from './world-model-import.js';
import { csvObjects } from './statistics.js';

export const EVENT_CLASS = 'world.event';
export const EVENT_RULE = 'docs/world-events.md § the record';
export const EXTRACTOR_README = 'news/event-extractor/README.md';
/** The news extractor's pipeline: the program that groups the items and asks a model once a batch (world-event-extract.js). */
export const EXTRACTOR_PROGRAM = 'program:api-worker event-extractor pipeline';
export const EVENTS_DIR = 'records/world-events';
export const EVENTS_PRIVATE_DIR = 'records/world-events/private';
export const GRAPH_READER = 'program:api-worker world-events';
/** The world-model datasets the events make: their manifest rows are the api worker's, never an importer's ledger. */
export const EVENT_DATASETS = Object.freeze({ public: 'world-events', private: 'world-events-private' });
/** The world-model manifest a visibility's dataset is a row of. */
export const manifestPathOf = visibility => (visibility === 'public' ? INDEX_MANIFEST : INDEX_MANIFEST_PRIVATE);

/** The extractor's readers: the script folders under these (not the threads that act on them). */
export const READER_ROOTS = Object.freeze(['news/outlets', 'news/countries', 'news/themes', 'news/regions', 'narratives']);
/** The time a reader's record says it was read or carried: the adapter's fetch, GDELT's file, the record's day. */
export const seenOf = r => String(r?.provenance?.fetchedAt ?? r?.data?.added ?? r?.at ?? '');
const isNews = cls => cls.startsWith('news.');
/**
 * The items of one reader's events: its own records seen at or after `since` whose class `keep` takes (the
 * extractor's: `news.*`; the mappers': the classes they map), each with its script, its event's seq and source. A
 * follow's copy names the record it copies, so only records count, once a key.
 */
export function itemsOf(events, { monitor, since, seen = new Set(), keep = isNews }) {
    const out = [];
    for (const e of events) {
        const r = e?.record;
        if (!keep(String(r?.class ?? '')) || seenOf(r) < since || seen.has(r.key)) continue;
        seen.add(r.key);
        out.push({ ...r, monitor, seq: e.seq, source: e.source });
    }
    return out;
}

/** Where an event acts (scope), and how far it was read (reach): the same four levels. */
export const SCOPES = Object.freeze(['global', 'regional', 'national', 'local']);

/**
 * The statuses of a kind's life. A measure (a rate, a tariff, a rule) is announced, then in effect, and may be
 * rescinded. A happening (an attack, a quake) occurred, or is ongoing. A process (an election, a merger, a lawsuit) is
 * announced, goes on, and ends (occurred), or is called off (rescinded).
 */
export const LIFECYCLES = Object.freeze({
    measure: Object.freeze(['announced', 'in-effect', 'rescinded']),
    happening: Object.freeze(['occurred', 'ongoing']),
    process: Object.freeze(['announced', 'ongoing', 'occurred', 'rescinded']),
});
export const STATUSES = Object.freeze([...new Set(Object.values(LIFECYCLES).flat())]);

const k = (title, lifecycle, gdelt = null) => Object.freeze({ title, lifecycle, gdelt });
/**
 * The taxonomy: domain → kind → { title, lifecycle, gdelt }. `gdelt` is the GKG theme a `news/themes/` script reads
 * for it, where GDELT's own list of themes (LOOKUP-GKGTHEMES.TXT, read 2026-11-04) has one (docs/world-events.md § coverage);
 * null where it has none. A code GDELT does not know answers nothing, which reads as quiet news. A kind's title is
 * the plain words a person would use: a client places an event by them (Exocortex's World).
 */
export const TAXONOMY = Object.freeze({
    politics: Object.freeze({
        election: k('An election called or held', 'process', 'ELECTION'),
        'election-result': k('An election\'s result declared', 'happening', 'ELECTION'),
        'government-formation': k('A government formed, or a coalition made or broken', 'process', null),
        'leadership-change': k('A head of state or government, or a minister, takes or leaves office', 'happening', 'LEADER'),
        protest: k('A protest, strike or unrest, called or held', 'process', 'PROTEST'),
        legislation: k('A law passed, signed or repealed', 'measure', 'LEGISLATION'),
        'executive-order': k('An executive order, decree or proclamation by a head of state or government', 'measure', null),
        referendum: k('A referendum called or held', 'process', null),
        coup: k('A coup or an attempted coup', 'happening', 'REBELLION'),
        summit: k('A summit or a state visit', 'process', null),
        'diplomatic-agreement': k('A treaty, accord or joint statement between states', 'measure', null),
        'diplomatic-rupture': k('Relations cut, envoys expelled, or recognition withdrawn', 'happening', null),
    }),
    'local-government': Object.freeze({
        'council-vote': k('A city, county or regional council\'s vote', 'happening', null),
        'ballot-measure': k('A local ballot measure called or decided', 'process', null),
        budget: k('A local budget or tax adopted', 'measure', null),
        appointment: k('A mayor, police chief, school head or other local official appointed or removed', 'happening', null),
    }),
    economic: Object.freeze({
        'rate-decision': k('A central bank\'s policy rate decision', 'measure', 'ECON_CENTRALBANK'),
        'fiscal-measure': k('A budget, tax or spending measure', 'measure', 'ECON_TAXATION'),
        tariff: k('A tariff imposed, changed or lifted', 'measure', 'ECON_TRADE_DISPUTE'),
        sanction: k('A sanction imposed or lifted', 'measure', 'SANCTIONS'),
        'export-control': k('An export control or an entity listing', 'measure', null),
        subsidy: k('A subsidy, grant or state aid', 'measure', 'ECON_SUBSIDIES'),
        'trade-agreement': k('A trade agreement signed, in force or ended', 'measure', 'ECON_FREETRADE'),
        'currency-intervention': k('A currency intervention, peg change or capital control', 'happening', 'ECON_CURRENCY_EXCHANGE_RATE'),
        'sovereign-debt': k('A sovereign default, restructuring or bailout', 'process', 'ECON_DEBT'),
    }),
    markets: Object.freeze({
        halt: k('Trading in a stock or a market halted', 'happening', null),
        'price-move': k('A price moved past a declared threshold in a day', 'happening', null),
        default: k('A company or a bond defaulted', 'happening', null),
        listing: k('A security listed on an exchange', 'happening', null),
        delisting: k('A security delisted from an exchange', 'happening', null),
    }),
    regulation: Object.freeze({
        'proposed-rule': k('A rule proposed by a regulator', 'measure', null),
        'final-rule': k('A final rule adopted', 'measure', null),
        'enforcement-action': k('A regulator\'s fine, order, recall or enforcement action', 'happening', null),
    }),
    legal: Object.freeze({
        ruling: k('A court\'s ruling', 'happening', 'TRIAL'),
        precedent: k('A published appellate opinion that binds later cases', 'happening', null),
        'docket-filing': k('A case filed or a filing made in a court', 'happening', null),
        verdict: k('A verdict or a sentence', 'happening', null),
        settlement: k('A case settled', 'happening', null),
        appeal: k('An appeal filed, heard or decided', 'process', null),
        indictment: k('An indictment, charge or arrest warrant', 'happening', 'ARREST'),
        lawsuit: k('A lawsuit filed, settled or dismissed', 'process', null),
        investigation: k('An official investigation opened or closed', 'process', null),
    }),
    security: Object.freeze({
        'armed-conflict': k('Fighting between armed forces or groups', 'happening', 'ARMEDCONFLICT'),
        'military-move': k('Troops, ships or aircraft moved, an exercise, or a mobilisation', 'happening', 'MILITARY'),
        attack: k('An attack: a strike, a bombing, a shooting', 'happening', 'TERROR'),
        ceasefire: k('A ceasefire or truce agreed, in force or broken', 'measure', 'CEASEFIRE'),
        'cyber-attack': k('A cyber attack', 'happening', 'CYBER_ATTACK'),
        'weapons-test': k('A missile, nuclear or other weapons test', 'happening', 'WMD'),
    }),
    disaster: Object.freeze({
        earthquake: k('An earthquake or a tsunami', 'happening', 'NATURAL_DISASTER_EARTHQUAKE'),
        storm: k('A cyclone, hurricane or typhoon', 'happening', 'NATURAL_DISASTER_HURRICANE'),
        flood: k('A flood', 'happening', 'NATURAL_DISASTER_FLOODS'),
        wildfire: k('A wildfire', 'happening', 'NATURAL_DISASTER_WILDFIRE'),
        drought: k('A drought or a famine', 'happening', 'NATURAL_DISASTER_DROUGHT'),
        'industrial-accident': k('An explosion, a spill, a collapse or a crash', 'happening', 'MANMADE_DISASTER'),
    }),
    health: Object.freeze({
        outbreak: k('A disease outbreak', 'happening', 'HEALTH_PANDEMIC'),
        'health-emergency': k('A health emergency declared or ended', 'measure', null),
        'drug-approval': k('A drug, vaccine or device approved or withdrawn', 'measure', 'HEALTH_VACCINATION'),
    }),
    infrastructure: Object.freeze({
        'chokepoint-disruption': k('A strait, canal or chokepoint closed, attacked or slowed', 'happening', 'MARITIME_INCIDENT'),
        'port-disruption': k('A port closed, struck or congested', 'happening', null),
        outage: k('A power, internet or telecom outage', 'happening', 'POWER_OUTAGE'),
        'supply-disruption': k('A supply of energy, food or parts cut or rationed', 'happening', 'SHORTAGE'),
    }),
    corporate: Object.freeze({
        earnings: k('A company\'s results', 'happening', null),
        'merger-acquisition': k('A merger or an acquisition announced, closed or called off', 'process', null),
        bankruptcy: k('A bankruptcy or insolvency', 'happening', 'ECON_BANKRUPTCY'),
        layoff: k('Layoffs or a plant closure', 'measure', 'UNEMPLOYMENT'),
        ipo: k('A listing or an IPO', 'process', 'ECON_IPO'),
        'executive-change': k('A company\'s chief executive, officer or director joins or leaves', 'happening', null),
    }),
    'science-tech': Object.freeze({
        'ai-model-release': k('An AI model released', 'happening', null),
        'chip-release': k('A chip or a chip process released', 'happening', null),
        'space-launch': k('A launch to space', 'happening', null),
        'research-result': k('A research result published', 'happening', null),
    }),
    culture: Object.freeze({
        release: k('A film, album, book, show or game released', 'happening', null),
        award: k('An award or a prize given', 'happening', null),
        death: k('A public figure died', 'happening', null),
        'sport-result': k('A match, race or tournament decided', 'happening', null),
        'public-dispute': k('A public figure\'s dispute, scandal or feud', 'process', null),
        appearance: k('A tour, a premiere, a festival or a public appearance', 'happening', null),
    }),
    attention: Object.freeze({
        'trend-emerged': k('A subject rose into a public ranking of what people search, read or watch', 'happening', null),
        'trend-peaked': k('A subject reached the top of a public ranking of what people search, read or watch', 'happening', null),
    }),
    media: Object.freeze({
        retraction: k('An outlet retracted or corrected a story', 'happening', null),
        'outlet-closure': k('An outlet closed, was banned or went off the air', 'happening', null),
        'outlet-acquisition': k('An outlet bought, sold or merged', 'process', null),
        'journalist-detained': k('A journalist detained, expelled, hurt or killed', 'happening', null),
    }),
});
export const DOMAINS = Object.freeze(Object.keys(TAXONOMY));

const M = (title, children = [], countries = []) => Object.freeze({ title, children: Object.freeze(children), countries: Object.freeze(countries.split ? countries.split(' ').filter(Boolean) : countries) });
/**
 * UN M49 (unstats.un.org/unsd/methodology/m49): the world, its regions, subregions and intermediate regions, by code,
 * each with its countries (ISO 3166-1 alpha-3). Taiwan is not in M49's list; it is placed in Eastern Asia, where its
 * geography is. Kosovo has no ISO code (XKX is the user-assigned one) and is in Southern Europe.
 */
export const M49 = Object.freeze({
    '001': M('World', ['002', '019', '142', '150', '009']),
    '002': M('Africa', ['015', '202']),
    '015': M('Northern Africa', [], 'DZA EGY LBY MAR SDN TUN ESH'),
    '202': M('Sub-Saharan Africa', ['014', '017', '018', '011']),
    '014': M('Eastern Africa', [], 'IOT BDI COM DJI ERI ETH ATF KEN MDG MWI MUS MYT MOZ REU RWA SYC SOM SSD UGA TZA ZMB ZWE'),
    '017': M('Middle Africa', [], 'AGO CMR CAF TCD COG COD GNQ GAB STP'),
    '018': M('Southern Africa', [], 'BWA SWZ LSO NAM ZAF'),
    '011': M('Western Africa', [], 'BEN BFA CPV CIV GMB GHA GIN GNB LBR MLI MRT NER NGA SHN SEN SLE TGO'),
    '019': M('Americas', ['419', '021']),
    '419': M('Latin America and the Caribbean', ['029', '013', '005']),
    '029': M('Caribbean', [], 'AIA ATG ABW BHS BRB BES VGB CYM CUB CUW DMA DOM GRD GLP HTI JAM MTQ MSR PRI BLM KNA LCA MAF VCT SXM TTO TCA VIR'),
    '013': M('Central America', [], 'BLZ CRI SLV GTM HND MEX NIC PAN'),
    '005': M('South America', [], 'ARG BOL BVT BRA CHL COL ECU FLK GUF GUY PRY PER SGS SUR URY VEN'),
    '021': M('Northern America', [], 'BMU CAN GRL SPM USA'),
    '142': M('Asia', ['143', '030', '035', '034', '145']),
    '143': M('Central Asia', [], 'KAZ KGZ TJK TKM UZB'),
    '030': M('Eastern Asia', [], 'CHN HKG MAC PRK JPN MNG KOR TWN'),
    '035': M('South-eastern Asia', [], 'BRN KHM IDN LAO MYS MMR PHL SGP THA TLS VNM'),
    '034': M('Southern Asia', [], 'AFG BGD BTN IND IRN MDV NPL PAK LKA'),
    '145': M('Western Asia', [], 'ARM AZE BHR CYP GEO IRQ ISR JOR KWT LBN OMN QAT SAU PSE SYR TUR ARE YEM'),
    '150': M('Europe', ['151', '154', '039', '155']),
    '151': M('Eastern Europe', [], 'BLR BGR CZE HUN POL MDA ROU RUS SVK UKR'),
    '154': M('Northern Europe', [], 'ALA DNK EST FRO FIN GGY ISL IRL IMN JEY LVA LTU NOR SJM SWE GBR'),
    '039': M('Southern Europe', [], 'ALB AND BIH HRV GIB GRC VAT ITA MLT MNE MKD PRT SMR SRB SVN ESP XKX'),
    '155': M('Western Europe', [], 'AUT BEL FRA DEU LIE LUX MCO NLD CHE'),
    '009': M('Oceania', ['053', '054', '057', '061']),
    '053': M('Australia and New Zealand', [], 'AUS CXR CCK HMD NZL NFK'),
    '054': M('Melanesia', [], 'FJI NCL PNG SLB VUT'),
    '057': M('Micronesia', [], 'GUM KIR MHL FSM NRU MNP PLW UMI'),
    '061': M('Polynesia', [], 'ASM COK PYF NIU PCN WSM TKL TON TUV WLF'),
});

const AFRICA_STATES = 'DZA EGY LBY MAR SDN TUN ESH BDI COM DJI ERI ETH KEN MDG MWI MUS MOZ RWA SYC SOM SSD UGA TZA ZMB ZWE AGO CMR CAF TCD COG COD GNQ GAB STP BWA SWZ LSO NAM ZAF BEN BFA CPV CIV GMB GHA GIN GNB LBR MLI MRT NER NGA SEN SLE TGO';
const EU = 'AUT BEL BGR HRV CYP CZE DNK EST FIN FRA DEU GRC HUN IRL ITA LVA LTU LUX MLT NLD POL PRT ROU SVK SVN ESP SWE';
const B = (title, members, as_of, note = null) => Object.freeze({ title, members: Object.freeze(members.split(' ')), as_of, note });
/**
 * The blocs that matter, with their members as of the day named (a membership changes: the next change is an event of
 * this taxonomy, `politics.diplomatic-agreement`, and then a line here).
 */
export const BLOCS = Object.freeze({
    eu: B('European Union', EU, '2026-11-04'),
    'euro-area': B('Euro area', 'AUT BEL BGR HRV CYP EST FIN FRA DEU GRC IRL ITA LVA LTU LUX MLT NLD PRT SVK SVN ESP', '2026-11-04', 'Bulgaria adopted the euro on 2026-01-01'),
    asean: B('Association of Southeast Asian Nations', 'BRN KHM IDN LAO MYS MMR PHL SGP THA VNM TLS', '2026-11-04', 'Timor-Leste was admitted on 2025-10-26'),
    gcc: B('Gulf Cooperation Council', 'BHR KWT OMN QAT SAU ARE', '2026-11-04'),
    au: B('African Union', AFRICA_STATES, '2026-11-04', 'members under suspension are members'),
    ecowas: B('Economic Community of West African States', 'BEN CPV CIV GMB GHA GIN GNB LBR NGA SEN SLE TGO', '2026-11-04', 'Burkina Faso, Mali and Niger left on 2025-01-29'),
    sadc: B('Southern African Development Community', 'AGO BWA COM COD SWZ LSO MDG MWI MUS MOZ NAM SYC ZAF TZA ZMB ZWE', '2026-11-04'),
    mercosur: B('Mercosur', 'ARG BRA PRY URY BOL', '2026-11-04', 'Venezuela is suspended (2016) and left out'),
    usmca: B('United States–Mexico–Canada Agreement', 'USA MEX CAN', '2026-11-04'),
    eaeu: B('Eurasian Economic Union', 'ARM BLR KAZ KGZ RUS', '2026-11-04'),
    g7: B('Group of Seven', 'CAN FRA DEU ITA JPN GBR USA', '2026-11-04', 'the EU takes part and is not counted'),
    g20: B('Group of Twenty', 'ARG AUS BRA CAN CHN FRA DEU IND IDN ITA JPN MEX RUS SAU ZAF KOR TUR GBR USA', '2026-11-04', 'the EU and the AU are members as blocs'),
    nato: B('North Atlantic Treaty Organization', 'ALB BEL BGR CAN HRV CZE DNK EST FIN FRA DEU GRC HUN ISL ITA LVA LTU LUX MNE NLD MKD NOR POL PRT ROU SVK SVN ESP SWE TUR GBR USA', '2026-11-04'),
    opec: B('Organization of the Petroleum Exporting Countries', 'DZA COG GNQ GAB IRN IRQ KWT LBY NGA SAU ARE VEN', '2026-11-04'),
    brics: B('BRICS', 'BRA RUS IND CHN ZAF EGY ETH IRN ARE IDN', '2026-11-04', 'Saudi Arabia has not confirmed and is left out'),
    sco: B('Shanghai Cooperation Organisation', 'CHN IND KAZ KGZ PAK RUS TJK UZB IRN BLR', '2026-11-04'),
    apec: B('Asia-Pacific Economic Cooperation', 'AUS BRN CAN CHL CHN HKG IDN JPN KOR MYS MEX NZL PNG PER PHL RUS SGP TWN THA USA VNM', '2026-11-04'),
    quad: B('Quadrilateral Security Dialogue', 'AUS IND JPN USA', '2026-11-04'),
});

/** The chokepoints of shipping: a place id, its states (ISO 3166-1 alpha-3), its M49 subregion and its label point [lat, lon]. */
export const CHOKEPOINTS = Object.freeze({
    'strait-of-hormuz': Object.freeze({ title: 'Strait of Hormuz', states: Object.freeze(['IRN', 'OMN', 'ARE']), m49: '145', at: Object.freeze([26.57, 56.25]) }),
    'bab-el-mandeb': Object.freeze({ title: 'Bab el-Mandeb', states: Object.freeze(['YEM', 'DJI', 'ERI']), m49: '145', at: Object.freeze([12.58, 43.33]) }),
    'suez-canal': Object.freeze({ title: 'Suez Canal', states: Object.freeze(['EGY']), m49: '015', at: Object.freeze([30.42, 32.35]) }),
    'strait-of-malacca': Object.freeze({ title: 'Strait of Malacca', states: Object.freeze(['MYS', 'SGP', 'IDN']), m49: '035', at: Object.freeze([2.5, 101.4]) }),
    'panama-canal': Object.freeze({ title: 'Panama Canal', states: Object.freeze(['PAN']), m49: '013', at: Object.freeze([9.08, -79.68]) }),
    'taiwan-strait': Object.freeze({ title: 'Taiwan Strait', states: Object.freeze(['CHN', 'TWN']), m49: '030', at: Object.freeze([24.0, 119.5]) }),
    'turkish-straits': Object.freeze({ title: 'The Bosporus and the Dardanelles', states: Object.freeze(['TUR']), m49: '145', at: Object.freeze([41.12, 29.07]) }),
    'danish-straits': Object.freeze({ title: 'The Danish straits', states: Object.freeze(['DNK', 'SWE']), m49: '154', at: Object.freeze([55.6, 12.7]) }),
    'strait-of-gibraltar': Object.freeze({ title: 'Strait of Gibraltar', states: Object.freeze(['ESP', 'MAR', 'GIB']), m49: '039', at: Object.freeze([35.97, -5.5]) }),
    'cape-of-good-hope': Object.freeze({ title: 'Cape of Good Hope route', states: Object.freeze(['ZAF']), m49: '018', at: Object.freeze([-34.36, 18.47]) }),
});

/** ISO 3166-1 alpha-3 → its M49 codes from the leaf up to the world (`['145', '142', '001']`). */
export const COUNTRY_M49 = (() => {
    const parent = new Map();
    for (const [code, node] of Object.entries(M49)) for (const c of node.children) parent.set(c, code);
    const out = {};
    for (const [code, node] of Object.entries(M49))
        for (const iso of node.countries) { const chain = [code]; for (let p = parent.get(code); p; p = parent.get(p)) chain.push(p); out[iso] = Object.freeze(chain); }
    return Object.freeze(out);
})();

/**
 * The region ids an event's `region` may name: `m49:<code>`, `bloc:<id>`, `iso3:<code>`, and for a local event
 * `iso3166-2:<CC>-<sub>` or an Open Civic Data division (`ocd-division:country:us/state:ca/place:oakland`).
 */
export function regionKind(id) {
    const s = String(id ?? '');
    if (/^m49:\d{3}$/.test(s)) return M49[s.slice(4)] ? (s === 'm49:001' ? 'world' : 'region') : null;
    if (/^bloc:[a-z0-9-]+$/.test(s)) return BLOCS[s.slice(5)] ? 'region' : null;
    if (/^iso3:[A-Z]{3}$/.test(s)) return COUNTRY_M49[s.slice(5)] ? 'country' : null;
    if (/^iso3166-2:[A-Z]{2}-[A-Z0-9]{1,3}$/.test(s)) return 'subdivision';
    if (/^ocd-division:\S+$/.test(s)) return 'subdivision';
    return null;
}

/** The scope a region kind holds: the world is global, a region or bloc regional, a country national, a subdivision local. */
const SCOPE_OF_REGION = Object.freeze({ world: 'global', region: 'regional', country: 'national', subdivision: 'local' });

/** The regions an event belongs to, for the regional rollup and a client's filter: its region, and the M49 chain and blocs of each country it names. */
export function regionsOf(r) {
    const d = r?.data ?? {}, out = new Set([d.region].filter(Boolean));
    const ids = [d.country, ...(d.places ?? []).map(p => p?.id), ...(d.actors ?? []).map(a => a?.id)];
    const countries = new Set(ids.filter(x => /^iso3:[A-Z]{3}$/.test(String(x ?? ''))).map(x => x.slice(5)));
    for (const id of ids) if (String(id ?? '').startsWith('place:')) for (const s of CHOKEPOINTS[id.slice(6)]?.states ?? []) countries.add(s);
    if (String(d.region ?? '').startsWith('bloc:')) out.add(d.region);
    for (const iso of countries) {
        for (const m of COUNTRY_M49[iso] ?? []) out.add(`m49:${m}`);
        for (const [id, b] of Object.entries(BLOCS)) if (b.members.includes(iso)) out.add(`bloc:${id}`);
    }
    return [...out].sort();
}

/**
 * The series a kind of event moves, where the statistics hold one (statistics/demand.csv): a hint for the extractor,
 * which names the series it judges the event should move. By kind, then by region.
 */
export const SERIES_HINTS = Object.freeze({
    'rate-decision': Object.freeze({
        'iso3:USA': Object.freeze([['fred:DFEDTARU', 'iso3:USA'], ['fred:DFF', 'iso3:USA']]),
        'bloc:euro-area': Object.freeze([['ecb:FM.D.U2.EUR.4F.KR.DFR.LEV', 'geo:euro-area']]),
        'iso3:GBR': Object.freeze([['boe:IUDBEDR', 'iso3:GBR']]),
    }),
    'chokepoint-disruption': Object.freeze({ '*': Object.freeze([['fred:DCOILBRENTEU', 'iso3:USA'], ['fred:DCOILWTICO', 'iso3:USA']]) }),
    'supply-disruption': Object.freeze({ '*': Object.freeze([['fred:DCOILBRENTEU', 'iso3:USA']]) }),
    'armed-conflict': Object.freeze({ '*': Object.freeze([['fred:VIXCLS', 'iso3:USA']]) }),
});

/** The day file of an event: its domain, the day it happened, public or private. */
export const dayOf = r => String(r?.data?.occurredAt ?? '').slice(0, 10);
export const dayFileOf = (domain, day, visibility) => `${visibility === 'public' ? EVENTS_DIR : EVENTS_PRIVATE_DIR}/${domain}/${day.slice(0, 4)}/${day}.json`;
/** A day file's path as its parts: { visibility, domain, day }, or null when it is not one. */
export function parseDayFile(path) {
    const m = /^records\/world-events\/(private\/)?([a-z-]+)\/(\d{4})\/(\d{4}-\d{2}-\d{2})\.json$/.exec(String(path ?? ''));
    if (!m || m[4].slice(0, 4) !== m[3] || !TAXONOMY[m[2]]) return null;
    return { visibility: m[1] ? 'private' : 'public', domain: m[2], day: m[4] };
}

/** Whether a source may be passed on: every term id it names lets its data be redistributed (an id not in the catalog does not). */
export const sourcePublic = s => Array.isArray(s?.terms) && s.terms.length > 0 && s.terms.every(id => (TERMS[id]?.redistribute ?? 'no') !== 'no');
/** An event is public when one of its sources may be passed on; drawn only from private sources, it is private. */
export const visibilityOf = r => ((r?.sources ?? []).some(sourcePublic) ? 'public' : 'private');

/**
 * The kinds of source an event rests on, and how much one of them says that a happening was noticed (salience):
 * an article or a post, a GDELT coded event (with its mentions), a structured record (a filing, a docket, a register
 * entry, a legislature's record, a market record), a ranking (with its rank), a front page that showed it.
 */
export const SOURCE_KINDS = Object.freeze(['article', 'gdelt-event', 'filing', 'docket', 'register-entry', 'legislature-record', 'market-record', 'conflict-record', 'ranking', 'front-page', 'post']);
const STRUCTURED = new Set(['filing', 'docket', 'register-entry', 'legislature-record', 'market-record', 'conflict-record']);

/**
 * Who reported an event and how widely (docs/world-events.md § the record, coverage): the distinct reporters (an
 * outlet, GDELT, or the monitor of a structured record), GDELT's mentions, the front pages that showed it, and the best
 * rank a ranking gave it. Derived from the sources only.
 */
export function coverageOf(r) {
    const sources = r?.sources ?? [];
    const reporters = new Set(sources.filter(s => s?.kind !== 'front-page' && s?.kind !== 'ranking').map(s => (s.kind === 'article' ? `outlet:${s.outlet}` : s.kind === 'gdelt-event' ? 'gdelt' : s.kind === 'post' ? `platform:${s.platform ?? 'unknown'}` : `monitor:${s.monitor}`)));
    const ranks = sources.filter(s => s?.kind === 'ranking' && Number.isFinite(s.rank)).map(s => s.rank);
    return {
        sources: sources.length,
        reporters: [...reporters].sort(),
        outlets: [...new Set(sources.filter(s => s?.kind === 'article').map(s => s.outlet))].sort(),
        mentions: sources.reduce((n, s) => n + (s?.kind === 'gdelt-event' && Number.isFinite(s.mentions) ? s.mentions : 0), 0),
        fronts: sources.filter(s => s?.kind === 'front-page').length,
        ...(ranks.length ? { bestRank: Math.min(...ranks) } : {}),
    };
}

/**
 * How much the world noticed an event, 0 to 1, from its coverage only (never judged): each distinct reporter, GDELT's
 * mentions, each front page and a ranking's best rank add to one sum, and the sum is squashed so that more of the same
 * adds less. A structured record alone (a court's opinion that no one wrote about yet) starts low and rises as coverage
 * merges in, because the fold derives it again every time.
 */
export function salienceOf(r) {
    const c = coverageOf(r), sources = r?.sources ?? [];
    const structured = sources.some(s => STRUCTURED.has(s?.kind)) ? 0.25 : 0;
    const sum = structured + 0.35 * c.reporters.length + 0.15 * Math.log1p(c.mentions) + 0.5 * c.fronts + (c.bestRank ? 1 / Math.sqrt(c.bestRank) : 0);
    return Math.round((1 - Math.exp(-sum / 2)) * 1000) / 1000;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const URL_RE = /^https?:\/\/\S+$/;
const text = v => typeof v === 'string' && v.trim() !== '';
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
/**
 * The ids an actor may have. `person:` names a public office-holder (with `office`); `wikidata:Q…` names a thing or a
 * public figure (with `publicFigure`: the Wikipedia article and the public source that make them one; docs/compliance.md
 * § world events, WE-1). A private person is never an actor.
 */
export const ACTOR = /^(iso3:[A-Z]{3}|bloc:[a-z0-9-]+|org:[a-z0-9][a-z0-9.-]*|person:[a-z0-9][a-z0-9-]*|cik:\d{10}|wikidata:Q\d+|court:[a-z0-9][a-z0-9-]*|outlet:[a-z0-9][a-z0-9.-]*|platform:[a-z0-9][a-z0-9-]*|ocd-division:\S+)$/;
export const PLACE = /^(iso3:[A-Z]{3}|iso3166-2:[A-Z]{2}-[A-Z0-9]{1,3}|place:[a-z0-9-]+|geonames:\d+|ocd-division:\S+|wikidata:Q\d+)$/;
const SERIES = /^[a-z][a-z0-9-]*:\S+$/;
const MARKET = /^(polymarket|kalshi):\S+$/;
const NARRATIVE = /^narratives\/[a-z0-9-]+(\/[a-z0-9-]+)*$/;
/** A source's monitor: the Drive folder of the script that read it. */
const MONITOR = /^[a-z0-9-]+(\/[a-z0-9._-]+)+$/;
const MAPPER = /^[a-z0-9-]+$/;
/** The longest summary: one or two sentences, the words a person places an event by. */
export const SUMMARY_MAX = 320;

/** The key of an event: its day, its domain and kind, and a slug its writer chooses. */
export const eventKeyOf = ({ day, domain, kind, slug }) => `event:${day}:${domain}.${kind}:${slug}`;

/**
 * What is wrong with one world event: [] when it holds its shape. `ctx` may hold `narratives` and `series` (Sets of
 * the narratives' folders and the demand list's series) to check that a link names a thing that exists.
 */
/** The fields the verify step may change (world-event-verify.js), as provenance.verified.changed names them. */
export const VERIFIED_FIELDS = Object.freeze(['occurredAt', 'kind', 'scope', 'region', 'country', 'places']);

export function worldEventProblems(r, ctx = {}) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(why); };
    const d = r?.data ?? {};
    need(r?.class === EVENT_CLASS, `class is ${EVENT_CLASS}`);
    need(text(r?.title) && !r.title.includes('\n'), 'title is one line that says what happened');
    need(d.summary === undefined || (text(d.summary) && d.summary.length <= SUMMARY_MAX), `data.summary, when given, is one or two sentences (at most ${SUMMARY_MAX} characters)`);
    need(DOMAINS.includes(d.domain), `data.domain is one of ${DOMAINS.join(', ')}`);
    const kind = TAXONOMY[d.domain]?.[d.kind];
    need(!!kind, `data.kind is a kind of ${d.domain}: ${Object.keys(TAXONOMY[d.domain] ?? {}).join(', ') || 'none'}`);
    const occurredDay = String(d.occurredAt ?? '').slice(0, 10);
    need(DAY.test(String(d.occurredAt ?? '')) || TIME.test(String(d.occurredAt ?? '')), 'data.occurredAt is the day (or the time) it happened');
    need(TIME.test(String(d.reportedAt ?? '')), 'data.reportedAt is the time of its first report (an ISO time)');
    if (DAY.test(occurredDay) && TIME.test(String(d.reportedAt ?? ''))) need(occurredDay <= String(d.reportedAt).slice(0, 10) || d.status === 'announced', 'it was reported on or after the day it happened (a future day is an announced status)');
    const slug = String(r?.key ?? '').split(':').slice(3).join(':');
    need(r?.key === eventKeyOf({ day: occurredDay, domain: d.domain, kind: d.kind, slug }) && /^[a-z0-9-]+$/.test(slug), 'key is event:<occurred day>:<domain>.<kind>:<slug of a-z, 0-9 and ->');
    need(r?.about === r?.key, 'about is the key: the event is its own node');
    need(r?.at === occurredDay, 'at is the day it happened');
    need(SCOPES.includes(d.scope), `data.scope (where it acts) is one of ${SCOPES.join(', ')}`);
    need(SCOPES.includes(d.reach), `data.reach (how far it was read) is one of ${SCOPES.join(', ')}`);
    const rk = regionKind(d.region);
    need(!!rk, 'data.region is m49:<code>, bloc:<id> (catalogs), iso3:<code>, iso3166-2:<CC>-<sub> or ocd-division:<id>');
    if (rk) need(SCOPE_OF_REGION[rk] === d.scope, `a ${d.scope} event names a ${Object.entries(SCOPE_OF_REGION).find(([, s]) => s === d.scope)?.[0] ?? '?'} as its region, not ${d.region}`);
    if (d.scope === 'local') need(/^iso3:[A-Z]{3}$/.test(String(d.country ?? '')) && COUNTRY_M49[String(d.country).slice(5)], 'a local event names its country (data.country iso3:<code>)');
    if (kind) need(LIFECYCLES[kind.lifecycle].includes(d.status), `data.status of a ${kind.lifecycle} is one of ${LIFECYCLES[kind.lifecycle].join(', ')}`);
    need(Array.isArray(d.actors) && d.actors.every(a => isObj(a) && ACTOR.test(String(a.id ?? '')) && text(a.role) && text(a.label)), 'data.actors lists { id: iso3: | bloc: | org: | person: | cik: | wikidata: | court: | outlet: | platform: | ocd-division:, role, label }');
    for (const a of d.actors ?? []) {
        if (String(a?.id).startsWith('iso3:')) need(!!COUNTRY_M49[a.id.slice(5)], `${a.id} is an ISO 3166-1 country`);
        if (String(a?.id).startsWith('bloc:')) need(!!BLOCS[a.id.slice(5)], `${a.id} is a bloc of the catalog`);
        if (String(a?.id).startsWith('person:')) need(text(a.office), `${a.id}: a person is named only as a public office-holder (office: the office held)`);
        if (a?.human === true) need(String(a.id).startsWith('wikidata:') && isObj(a.publicFigure) && URL_RE.test(String(a.publicFigure.article ?? '')) && URL_RE.test(String(a.publicFigure.source ?? '')), `${a.id}: a person other than an office-holder is named only as a public figure (wikidata:Q…, publicFigure { article: their Wikipedia article, source: the public source that names them as the subject })`);
    }
    need(Array.isArray(d.places) && d.places.every(p => isObj(p) && PLACE.test(String(p.id ?? '')) && text(p.label)), 'data.places lists { id: iso3: | iso3166-2: | place:<chokepoint> | geonames: | ocd-division: | wikidata:, label }');
    for (const p of d.places ?? []) if (String(p?.id).startsWith('place:')) need(!!CHOKEPOINTS[p.id.slice(6)], `${p.id} is a chokepoint of the catalog`);
    for (const p of d.places ?? []) if (p?.at !== undefined) need(isPoint(p.at), `${p.id}: at is its label point [lat, lon]`);
    for (const p of d.places ?? []) if (p?.atFrom !== undefined) need(/^wikidata:Q\d+$/.test(String(p.atFrom)) && isPoint(p.at), `${p.id}: atFrom names the Wikidata item (wikidata:Q…) its at was read from`);
    out.push(...mediaProblems(d.media));
    if (d.court !== undefined) need(/^court:[a-z0-9][a-z0-9-]*$/.test(String(d.court)) && d.domain === 'legal', 'data.court, when given, is court:<id> of a legal event');
    need(d.citation === undefined || text(d.citation), 'data.citation, when given, is the reporter citation');
    need(typeof d.confidence === 'number' && d.confidence > 0 && d.confidence < 1, 'data.confidence is a probability that it happened as stated, between 0 and 1');
    need(text(d.confidenceWhy), 'data.confidenceWhy says what the confidence rests on (the sources and their kind)');
    need(Array.isArray(d.narratives) && d.narratives.every(n => NARRATIVE.test(String(n)) && (!ctx.narratives || ctx.narratives.has(n))), 'data.narratives lists narratives/<folder> paths that exist');
    need(Array.isArray(d.series) && d.series.every(s => isObj(s) && SERIES.test(String(s.series ?? '')) && text(s.subject) && ['up', 'down', 'unchanged', 'move'].includes(s.expect) && (!ctx.series || ctx.series.has(s.series))), 'data.series lists { series, subject, expect: up | down | unchanged | move } of the demand list');
    need(d.markets === undefined || (Array.isArray(d.markets) && d.markets.every(m => MARKET.test(String(m)))), 'data.markets, when given, lists polymarket:<id> or kalshi:<id> series');
    need(Array.isArray(r?.sources) && r.sources.length > 0, 'sources lists what it was read from');
    for (const s of r?.sources ?? []) {
        need(SOURCE_KINDS.includes(s?.kind), `a source is one of ${SOURCE_KINDS.join(', ')}`);
        need(URL_RE.test(String(s?.url ?? '')), 'a source has its URL');
        need(MONITOR.test(String(s?.monitor ?? '')) && text(s?.key), 'a source names its monitor (the Drive folder of the script that read it) and the record\'s key there');
        need(Array.isArray(s?.terms) && s.terms.length > 0, 'a source carries the terms of its record');
        if (s?.kind === 'gdelt-event') need(/^\d+$/.test(String(s.eventId ?? '')) && s.key === `gdelt:${s.eventId}` && (s.mentions === undefined || Number.isInteger(s.mentions)), 'a gdelt-event names its GLOBALEVENTID (key gdelt:<id>) and, when given, its mentions');
        if (s?.kind === 'article') need(text(s.outlet), 'an article names its outlet');
        if (s?.kind === 'post') need(text(s.platform), 'a post names its platform');
        if (s?.kind === 'ranking') need(Number.isInteger(s.rank) && s.rank > 0, 'a ranking names the rank it gave');
        if (STRUCTURED.has(s?.kind) || s?.kind === 'ranking' || s?.kind === 'front-page') need(text(s.class), `a ${s.kind} names its record's class`);
    }
    need(r?.visibility === visibilityOf(r), `visibility is ${visibilityOf(r)}: public when a source may be passed on, else private`);
    need(Array.isArray(r?.terms) && JSON.stringify(r.terms) === JSON.stringify(termsOfSources(r?.sources)), 'terms is the sorted union of its sources\' terms');
    need(JSON.stringify(d.coverage) === JSON.stringify(coverageOf(r)), 'data.coverage is derived from the sources (withDerived)');
    need(d.salience === salienceOf(r), 'data.salience is derived from the coverage (withDerived)');
    const p = r?.provenance ?? {};
    if (p.via === 'agent') {
        need(p.source === 'event-extractor', 'an agent\'s event names provenance.source event-extractor');
        need(/^agent:\S+$/.test(String(p.reader ?? '')), 'provenance.reader is the agent (agent:<id>)');
        need(p.readme === EXTRACTOR_README, `provenance.readme is ${EXTRACTOR_README}`);
    } else if (p.via === 'model') {
        // The pipeline: a program asked a model once a batch, with one fixed prompt and schema (world-event-extract.js).
        need(p.source === 'event-extractor', 'a model\'s event names provenance.source event-extractor');
        need(/^model:\S+$/.test(String(p.reader ?? '')), 'provenance.reader is the model (model:<id>)');
        need(p.program === EXTRACTOR_PROGRAM, `provenance.program is ${EXTRACTOR_PROGRAM}`);
    } else {
        need(p.via === 'program' && /^mapper:/.test(String(p.source ?? '')) && MAPPER.test(String(p.source).slice('mapper:'.length)), 'provenance is { source: event-extractor, via: agent | model } or { source: mapper:<id>, via: program }');
        need(/^program:\S/.test(String(p.reader ?? '')), 'a mapper\'s provenance.reader is the program (program:<…>)');
    }
    need(TIME.test(String(p.extractedAt ?? '')), 'provenance.extractedAt is an ISO time');
    if (p.enriched !== undefined) need(isObj(p.enriched) && TIME.test(String(p.enriched.at ?? '')) && p.enriched.by === ENRICH_PROGRAM && Number.isInteger(p.enriched.sources), `provenance.enriched is { at, by: ${ENRICH_PROGRAM}, sources: the sources it had }`);
    // The verify step's record (world-event-verify.js): the article it read, when, by which model, the quoted day phrase
    // and the fields it changed; never the article's words.
    if (p.verified !== undefined) {
        const v = p.verified;
        need(isObj(v) && URL_RE.test(String(v.url ?? '')) && TIME.test(String(v.at ?? '')) && /^model:\S+$/.test(String(v.model ?? '')) && typeof v.dayPhrase === 'string' && v.dayPhrase.length <= 120 && ['today', 'yesterday', 'weekday', 'date'].includes(v.dayIs) && Array.isArray(v.changed) && v.changed.every(f => VERIFIED_FIELDS.includes(f)), `provenance.verified is { url, at, model: model:<id>, publishedFrom, dayPhrase, dayIs: today | yesterday | weekday | date, changed: [${VERIFIED_FIELDS.join(' | ')}] }`);
        need(p.via === 'model', 'only a model\'s event is verified');
    }
    if (p.merged !== undefined) need(Array.isArray(p.merged) && p.merged.every(k => String(k).startsWith('event:') && k !== r?.key) && text(p.mergedBy), 'provenance.merged lists the keys merged into this one, and provenance.mergedBy who merged them');
    return out;
}

/** The sorted union of the sources' terms. */
export const termsOfSources = sources => [...new Set((sources ?? []).flatMap(s => s?.terms ?? []))].sort();
/**
 * An event with what a program derives set: from its sources its terms, visibility, coverage and salience, and each
 * place's label point (`at`, places.js) where a table knows it and its writer gave none; never its writer's judgment.
 */
export const withDerived = r => {
    const coverage = coverageOf(r);
    const places = (r?.data?.places ?? []).map(p => (p?.at !== undefined ? p : (q => (q ? { ...p, at: [...q] } : p))(placePoint(p?.id, CHOKEPOINTS))));
    const hinted = Array.isArray(r?.data?.series) && !r.data.series.length ? hintedSeries(r.data) : [];
    return { ...r, data: { ...r?.data, ...(r?.data?.places ? { places } : {}), ...(hinted.length ? { series: hinted } : {}), coverage, salience: salienceOf(r) }, terms: termsOfSources(r?.sources), visibility: visibilityOf(r) };
};

/**
 * The series an event of a hinted kind moves when no writer named any (`SERIES_HINTS`, by kind, then by region, else
 * the kind's `*`), each `expect: move`: a rule of closed fields, so no model call is spent on it. The review's own
 * series (`events_link`, with a direction) are kept.
 */
export function hintedSeries(d) {
    const byRegion = SERIES_HINTS[d?.kind];
    const list = byRegion ? (byRegion[d.region] ?? byRegion['*'] ?? []) : [];
    return list.map(([series, subject]) => ({ series, subject, expect: 'move' }));
}

/** What is wrong with a day file: its fields, each record's problems by key, a key used twice, a record of another day, domain or visibility. */
export function worldEventFileProblems(file, ctx = {}) {
    const out = [];
    if (!DAY.test(String(file?.day ?? ''))) out.push('day is <yyyy-mm-dd>');
    if (!DOMAINS.includes(file?.domain)) out.push(`domain is one of ${DOMAINS.join(', ')}`);
    if (file?.rule !== EVENT_RULE) out.push(`rule is ${EVENT_RULE}`);
    if (!['public', 'private'].includes(file?.visibility)) out.push('visibility is public or private');
    if (!Array.isArray(file?.records)) return [...out, 'records lists the events'];
    const keys = new Set();
    for (const r of file.records) {
        for (const p of worldEventProblems(r, ctx)) out.push(`${r?.key ?? '?'}: ${p}`);
        if (keys.has(r?.key)) out.push(`${r.key}: a key is used once`);
        keys.add(r?.key);
        if (dayOf(r) !== file.day) out.push(`${r?.key}: it happened on ${dayOf(r)}, not on ${file.day}`);
        if (r?.data?.domain !== file.domain) out.push(`${r?.key}: a ${r?.data?.domain} event in a ${file.domain} file`);
        if (r?.visibility !== file.visibility) out.push(`${r?.key}: a ${r?.visibility} event in a ${file.visibility} file`);
    }
    return out;
}

/**
 * What is wrong with a batch a writer uploads, `{ rule, records }`: its rule, each record's problems by key, and a key
 * used twice. The fold puts each record in its day file; a batch may hold any days and domains.
 */
export function worldEventBatchProblems(batch, ctx = {}) {
    const out = [];
    if (batch?.rule !== EVENT_RULE) out.push(`rule is ${EVENT_RULE}`);
    if (!Array.isArray(batch?.records) || !batch.records.length) return [...out, 'records lists the events'];
    const keys = new Set();
    for (const r of batch.records) {
        for (const p of worldEventProblems(withDerived(r), ctx)) out.push(`${r?.key ?? '?'}: ${p}`);
        if (keys.has(r?.key)) out.push(`${r.key}: a key is used once`);
        keys.add(r?.key);
    }
    return out;
}

/** The events by visibility: { public, private }. */
export const splitByVisibility = records => ({ public: records.filter(r => visibilityOf(r) === 'public'), private: records.filter(r => visibilityOf(r) !== 'public') });

const byOccurred = (a, b) => String(a.data?.occurredAt).localeCompare(String(b.data?.occurredAt)) || a.key.localeCompare(b.key);
const isNewer = (r, was) => String(r.provenance?.extractedAt ?? '') > String(was.provenance?.extractedAt ?? '');
/** Two lists of sources as one: a source is its script and its key there; the first list's copy is kept. */
const unionSources = (a, b) => {
    const seen = new Set((a ?? []).map(s => `${s.monitor}#${s.key}`));
    return [...(a ?? []), ...(b ?? []).filter(s => !seen.has(`${s.monitor}#${s.key}`) && seen.add(`${s.monitor}#${s.key}`))];
};

/** The held day files (path → file) as a table: key → { path, r }, and each merged key → the key it was merged into. */
function heldIndex(held) {
    const at = new Map(), alias = new Map();
    for (const [path, file] of Object.entries(held ?? {})) for (const r of file?.records ?? []) {
        at.set(r.key, { path, r });
        for (const m of r.provenance?.merged ?? []) alias.set(m, r.key);
    }
    return { at, alias };
}

/** The day files a change touched, whole: [{ path, visibility, file }] (a file left with no event is written empty). */
function writesOf(at, touched) {
    const by = new Map([...touched].map(p => [p, []]));
    for (const { path, r } of at.values()) if (by.has(path)) by.get(path).push(r);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, records]) => {
        const { visibility, domain, day } = parseDayFile(path);
        return { path, visibility, file: { day, domain, rule: EVENT_RULE, visibility, records: records.sort(byOccurred) } };
    });
}

/**
 * Fold events into the held day files (path → file; every day file the events can reach: the days and domains they
 * name, and the keys they were merged into): a key no file holds is added to the file of its domain, its day and its
 * visibility; a held key is replaced by a newer extraction (a later `provenance.extractedAt`: a status that moved, a
 * source added), and an older one never undoes a newer. An event under a key that was merged into another
 * (`mergeEvents`) adds its sources to that event, so a merged duplicate never comes back. Coverage and salience are
 * derived again each time, so an event rises as its coverage merges in. An event whose day, domain or visibility
 * changes moves to that file. → { writes: [{ path, visibility, file }], added, replaced }.
 */
export function foldEvents(held, records) {
    const { at, alias } = heldIndex(held);
    const touched = new Set();
    let added = 0, replaced = 0;
    for (const raw of records) {
        const r = withDerived(raw);
        const key = alias.get(r.key) ?? r.key;
        const was = at.get(key);
        let next = r;
        if (was) {
            if (!isNewer(r, was.r)) continue;
            if (key !== r.key) next = withDerived({ ...was.r, sources: unionSources(was.r.sources, r.sources), provenance: { ...was.r.provenance, extractedAt: r.provenance.extractedAt } });
            else next = keepReview(was.r, r, raw);
            if (JSON.stringify(next) === JSON.stringify(was.r)) continue;
            replaced++;
            touched.add(was.path);
        } else added++;
        const path = dayFileOf(next.data.domain, dayOf(next), next.visibility);
        at.set(key, { path, r: next });
        touched.add(path);
    }
    return { writes: writesOf(at, touched), added, replaced };
}

/**
 * A newer writing of a held key keeps what the review gave the held event: the keys merged into it (with their
 * sources, so the happening keeps its coverage) and its narratives and series when the newer writing names none. A
 * later extraction or mapping of the key replaced the record whole, and a merge or a link was lost with it.
 */
function keepReview(was, r, raw = r) {
    r = keepEnriched(was, r);
    const merged = was.provenance?.merged ?? [];
    // What the writer sent decides: the fold fills an empty list of series with the kind's hints (`hintedSeries`).
    const d = { ...(r.data ?? {}), series: raw.data?.series ?? r.data?.series ?? [] }, w = was.data ?? {};
    const links = {
        ...(!(d.narratives ?? []).length && (w.narratives ?? []).length ? { narratives: w.narratives } : {}),
        ...(!(d.series ?? []).length && (w.series ?? []).length ? { series: w.series } : {}),
    };
    if (!merged.length && !Object.keys(links).length) return r;
    return withDerived({
        ...r,
        data: { ...d, ...links },
        ...(merged.length ? { sources: unionSources(r.sources, was.sources) } : {}),
        provenance: { ...r.provenance, ...(merged.length ? { merged: [...new Set([...(r.provenance.merged ?? []), ...merged])].sort(), mergedBy: was.provenance.mergedBy } : {}), ...(was.provenance?.linkedBy ? { linkedBy: was.provenance.linkedBy } : {}) },
    });
}

/**
 * A newer writing of a held key keeps what the enrich step gave the held event (docs/world-events.md § media and
 * points) when the newer writing has none of its own: its media, the enrich record, and each place's point read from
 * Wikidata (`atFrom`) for a place the newer writing names with no point.
 */
function keepEnriched(was, r) {
    const w = was.data ?? {}, d = r.data ?? {};
    const held = new Map((w.places ?? []).filter(p => p?.atFrom && isPoint(p.at)).map(p => [p.id, p]));
    const media = d.media === undefined && Array.isArray(w.media) ? w.media : undefined;
    const enriched = r.provenance?.enriched === undefined ? was.provenance?.enriched : undefined;
    const placesKept = (d.places ?? []).some(p => !isPoint(p?.at) && held.has(p?.id));
    if (media === undefined && enriched === undefined && !placesKept) return r;
    return withDerived({
        ...r,
        data: {
            ...d,
            ...(placesKept ? { places: d.places.map(p => (!isPoint(p?.at) && held.has(p?.id) ? { ...p, at: held.get(p.id).at, atFrom: held.get(p.id).atFrom } : p)) } : {}),
            ...(media !== undefined ? { media } : {}),
        },
        ...(enriched !== undefined ? { provenance: { ...r.provenance, enriched } } : {}),
    });
}

/**
 * The enrich step's results into the held events (docs/world-events.md § media and points), by key: `media` replaces
 * the event's media, `points` set the `at` (and `atFrom`) of the places they name that have no point, and
 * `provenance.enriched` records when and with how many sources. A key no file holds is passed (merged away since it
 * was read); an update that would make the event wrong is refused by name. → { writes, enriched, refused }.
 */
export function enrichEvents(held, updates, { at }) {
    const { at: index } = heldIndex(held);
    const touched = new Set(), refused = [];
    let enriched = 0;
    for (const u of updates) {
        const was = index.get(u.key);
        if (!was) continue;
        const points = new Map((u.points ?? []).map(p => [p.placeId, p]));
        const next = withDerived({
            ...was.r,
            data: {
                ...was.r.data,
                places: (was.r.data.places ?? []).map(p => (!isPoint(p?.at) && points.has(p.id) ? { ...p, at: points.get(p.id).at, atFrom: points.get(p.id).atFrom } : p)),
                media: u.media ?? was.r.data.media ?? [],
            },
            provenance: { ...was.r.provenance, enriched: { at, by: ENRICH_PROGRAM, sources: (was.r.sources ?? []).length } },
        });
        const problems = worldEventProblems(next);
        if (problems.length) { refused.push(`${u.key}: ${problems.join('; ')}`); continue; }
        index.set(u.key, { path: was.path, r: next });
        touched.add(was.path);
        enriched++;
    }
    return { writes: writesOf(index, touched), enriched, refused };
}

/**
 * Link a held event to the narratives it advances and the series it should move (the daily review's judgment), by
 * its key: `narratives` and `series` replace the event's own when given. `by` is the principal that linked it
 * (`provenance.linkedBy`). → { writes, linked } or { problem }.
 */
export function linkEvent(held, { key, narratives, series, by }) {
    const { at } = heldIndex(held);
    const was = at.get(key);
    if (!was) return { problem: `no day file holds ${key}` };
    const next = withDerived({
        ...was.r,
        data: { ...was.r.data, ...(narratives ? { narratives } : {}), ...(series ? { series } : {}) },
        provenance: { ...was.r.provenance, linkedBy: by },
    });
    const problems = worldEventProblems(next);
    if (problems.length) return { problem: `${key} as linked: ${problems.join('; ')}` };
    if (JSON.stringify(next) === JSON.stringify(was.r)) return { writes: [], linked: next };
    at.set(key, { path: was.path, r: next });
    return { writes: writesOf(at, new Set([was.path])), linked: next };
}

/** The day files a fold of these events may touch (the caller reads them, and the files of every key they name). */
export const dayFilesOf = records => [...new Set(records.flatMap(r => ['public', 'private'].map(v => dayFileOf(r?.data?.domain, dayOf(r), v))))].sort();

/**
 * Merge two events that are one happening (a duplicate): `into` keeps its key and its words, and takes `from`'s
 * sources, the earlier first report, and `from`'s key in `provenance.merged`, so a later extraction under that key
 * folds into it (`foldEvents`). `from` leaves its day file. `by` is the principal that merged them
 * (`provenance.mergedBy`), `mergedAt` the time (the new `extractedAt`). → { writes, merged } or { problem }.
 */
export function mergeEvents(held, { from, into, by, mergedAt }) {
    if (from === into) return { problem: 'from and into name two events' };
    const { at } = heldIndex(held);
    const a = at.get(from), b = at.get(into);
    // A merge asked again (its first answer was lost: production's D1 failed it after the write, 2026-11-23) is done.
    if (!a && b && (b.r.provenance.merged ?? []).includes(from)) return { writes: [], merged: b.r, already: true };
    if (!a) return { problem: `no day file holds ${from}` };
    if (!b) return { problem: `no day file holds ${into}` };
    const merged = withDerived({
        ...b.r,
        data: { ...b.r.data, reportedAt: [a.r.data.reportedAt, b.r.data.reportedAt].sort()[0] },
        sources: unionSources(b.r.sources, a.r.sources),
        provenance: { ...b.r.provenance, extractedAt: mergedAt, merged: [...new Set([...(b.r.provenance.merged ?? []), from, ...(a.r.provenance.merged ?? [])])].sort(), mergedBy: by },
    });
    const problems = worldEventProblems(merged);
    if (problems.length) return { problem: `${into} as merged: ${problems.join('; ')}` };
    at.delete(from);
    const path = dayFileOf(merged.data.domain, dayOf(merged), merged.visibility);
    at.set(into, { path, r: merged });
    return { writes: writesOf(at, new Set([a.path, b.path, path])), merged };
}

/** Counts of events by scope, reach, domain, domain.kind, region, status, visibility and writer. */
export function tally(records) {
    const by = f => records.reduce((t, r) => { const k = f(r); t[k] = (t[k] ?? 0) + 1; return t; }, {});
    return {
        events: records.length,
        scope: by(r => r.data?.scope), reach: by(r => r.data?.reach), domain: by(r => r.data?.domain), kind: by(r => `${r.data?.domain}.${r.data?.kind}`),
        region: by(r => r.data?.region), status: by(r => r.data?.status), visibility: by(r => r.visibility),
        writer: by(r => (r.provenance?.via === 'agent' ? r.provenance.source : r.provenance?.source)),
    };
}

/**
 * One day's public events as a client reads them (the day door, `GET /world/events/<day>.json`; docs/next/world-events.md
 * § Exocortex's World): every public event of the day's files, most salient first, each with the words a client places
 * it by (its title and summary, its kind's title, its actors' and places' labels) and the fields it filters and draws
 * by. Private events are never in it, whatever file they come from. It holds at most `max` events (the door's
 * DAY_DOOR_MAX), so a day of thousands stays a small body; `total` counts the day's public events. With `country`
 * (an ISO alpha-3 code) it holds only that country's events (`ofCountry`): the country shard, so a client keeps a
 * person's local events while it names nothing finer than a country. → { day, country?, rule, total, events: [...] }.
 */
export const DAY_DOOR_MAX = 300;
/** In a country shard, how many of each subdivision's most salient events are kept before the cap. */
export const SUBDIVISION_FLOOR = 5;
/**
 * Whether an event is of a country (`iso3`): it names the country as its region, its `data.country`, a place or an
 * actor, or a place or region inside it (`iso3166-2:<its alpha-2>-…`, `ocd-division:country:<its alpha-2>`). A
 * chokepoint is of its states. The country shard of the day door holds these (`dayShard`'s `country`).
 */
export function ofCountry(r, iso3) {
    const a2 = COUNTRIES[iso3]?.[0];
    if (!a2) return false;
    const d = r?.data ?? {};
    const ids = [d.region, d.country, ...(d.places ?? []).map(p => p?.id), ...(d.actors ?? []).map(a => a?.id)].map(x => String(x ?? ''));
    return ids.some(id => id === `iso3:${iso3}` || id.startsWith(`iso3166-2:${a2}-`) || id.toLowerCase().startsWith(`ocd-division:country:${a2.toLowerCase()}`)
        || (id.startsWith('place:') && (CHOKEPOINTS[id.slice(6)]?.states ?? []).includes(iso3)));
}
export function dayShard(day, files, { max = DAY_DOOR_MAX, country = null } = {}) {
    const events = [];
    for (const file of files) for (const r of file?.records ?? []) {
        if (r?.visibility !== 'public' || dayOf(r) !== day) continue;
        if (country && !ofCountry(r, country)) continue;
        const d = r.data;
        events.push({
            key: r.key, title: r.title, ...(d.summary ? { summary: d.summary } : {}),
            domain: d.domain, kind: d.kind, kindTitle: TAXONOMY[d.domain]?.[d.kind]?.title ?? null, status: d.status,
            occurredAt: d.occurredAt, reportedAt: d.reportedAt, scope: d.scope, reach: d.reach, region: d.region,
            regions: regionsOf(r), salience: d.salience, confidence: d.confidence,
            actors: d.actors.map(a => ({ id: a.id, label: a.label, role: a.role })), places: d.places.map(p => ({ id: p.id, label: p.label, ...(p.at ? { at: p.at } : {}) })),
            coverage: d.coverage, sources: r.sources.map(s => ({ kind: s.kind, url: s.url, ...(s.outlet ? { outlet: s.outlet } : {}) })),
            media: d.media ?? [],
        });
    }
    events.sort((a, b) => b.salience - a.salience || a.key.localeCompare(b.key));
    let kept = events.slice(0, max);
    if (country && events.length > max) {
        // A subdivision's own news is never capped out by the national news: its K most salient come first.
        const a2 = COUNTRIES[country][0], floor = new Set();
        const subdivisionsOf = e => [...new Set([e.region, ...e.places.map(p => p.id), ...e.actors.map(x => x.id)].filter(id => String(id).startsWith(`iso3166-2:${a2}-`) || String(id).toLowerCase().startsWith(`ocd-division:country:${a2.toLowerCase()}/`)))];
        const by = new Map();
        for (const e of events) for (const s of subdivisionsOf(e)) { const l = by.get(s) ?? by.set(s, []).get(s); if (l.length < SUBDIVISION_FLOOR) { l.push(e); floor.add(e.key); } }
        const first = events.filter(e => floor.has(e.key)).slice(0, max);
        const taken = new Set(first.map(e => e.key));
        kept = [...first, ...events.filter(e => !taken.has(e.key)).slice(0, max - first.length)].sort((a, b) => b.salience - a.salience || a.key.localeCompare(b.key));
    }
    return { day, ...(country ? { country: `iso3:${country}` } : {}), rule: EVENT_RULE, total: events.length, events: kept };
}

/**
 * The query of the public events (`GET /world/events/query?…`, MCP `events_query`; docs/world-events.md § the query): a
 * window of at most QUERY_DAYS_MAX days, and at most QUERY_K_MAX events an answer (QUERY_K when the caller names
 * none). A `near` query ranks by the public index of vectors, which answers at most QUERY_NEAR_MAX neighbours.
 */
export const QUERY_DAYS_MAX = 31;
export const QUERY_K = 50;
export const QUERY_K_MAX = 200;
export const QUERY_NEAR_MAX = 50;

/**
 * Whether a day-door event is in `region`: an ISO alpha-3 country (`iso3:XXX`) holds every event `ofCountry` gives it;
 * any other id (an M49 region, a bloc, a subdivision, a place, an actor) holds the events that name it as their
 * region, a region of `regionsOf`, a place or an actor.
 */
export function eventInRegion(e, region) {
    const id = String(region ?? '');
    if (/^iso3:[A-Z]{3}$/.test(id) && ofCountry({ data: { region: e.region, places: e.places, actors: e.actors } }, id.slice(5))) return true;
    return e.region === id || (e.regions ?? []).includes(id) || (e.places ?? []).some(p => p.id === id) || (e.actors ?? []).some(a => a.id === id);
}

/** Whether a day-door event passes a query's filters: `region`, `domain`, and `kind` (`<domain>.<kind>` or the kind alone). */
export function eventMatches(e, { region = null, domain = null, kind = null } = {}) {
    if (domain && e.domain !== domain) return false;
    if (kind && (kind.includes('.') ? `${e.domain}.${e.kind}` !== kind : e.kind !== kind)) return false;
    return !region || eventInRegion(e, region);
}

/**
 * The words a public event's vector is made of (the public index of vectors): its title, summary, its kind's title,
 * and its actors' and places' labels, the words a client places it by. The same words make the same vector, so an
 * event is embedded again only when these change.
 */
export function eventEmbeddingText(e) {
    const labels = list => [...new Set((list ?? []).map(x => x.label).filter(Boolean))].join(', ');
    return [e.title, e.summary, e.kindTitle, labels(e.actors), labels(e.places)].filter(Boolean).join('\n');
}

const csvCell = v => { const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (columns, rows) => columns.join(',') + '\n' + rows.map(row => columns.map(c => csvCell(row[c])).join(',') + '\n').join('');
const ENTITY_COLUMNS = ['id', 'label', 'type', 'attributes', 'record', 'evidence', 'source', 'observed_at', 'reader'];
const RELATION_COLUMNS = ['subject', 'object', 'kind', 'value', 'valid_from', 'valid_to', 'attributes', 'record', 'evidence', 'source', 'observed_at', 'reader'];
/** The predicates of an event's edges, each a table `relations/<predicate>/<dataset>.csv`. */
export const EVENT_PREDICATES = Object.freeze(['involves', 'located-in', 'in-region', 'reported-by', 'ruled-by', 'advances', 'moves']);

/**
 * The events as world-model tables (docs/statistics.md § importing the world-model): each event an entity row of
 * `records/events/<dataset>.csv` (type `world-event`), and its edges assertion rows of `relations/<predicate>/<dataset>.csv`:
 * `involves` (an actor; value its role), `located-in` (a place), `in-region` (its region and the regions of the
 * countries it names: regionsOf), `reported-by` (each reporter of its coverage: `outlet:<id>`, `gdelt`,
 * `platform:<id>` or `monitor:<folder>`), `ruled-by` (a legal event's court), `advances` (a narrative,
 * `narrative:<folder under narratives/, / as :>`), `moves` (a series; value up, down, unchanged or move, the series'
 * subject in attributes). `list` is [{ r, path }] (the record and its day file). → [{ path, kind, rows, text }].
 */
export function graphTables(list, { observedAt, drive = 'cloud://home/user-commandagi', visibility = 'public' }) {
    const dataset = EVENT_DATASETS[visibility];
    const entities = [], edges = Object.fromEntries(EVENT_PREDICATES.map(p => [p, []]));
    for (const { r, path } of list) {
        const d = r.data, prov = { record: r.key, evidence: `${drive}/${path}#${r.key}`, source: r.sources[0]?.url ?? '', observed_at: observedAt, reader: `${r.provenance.reader} via ${GRAPH_READER}` };
        const valid = { valid_from: String(d.occurredAt).slice(0, 10), valid_to: '' };
        entities.push({ id: r.key, label: r.title, type: 'world-event', attributes: { scope: d.scope, reach: d.reach, region: d.region, domain: d.domain, kind: d.kind, status: d.status, occurredAt: d.occurredAt, reportedAt: d.reportedAt, confidence: d.confidence, salience: d.salience, sources: r.sources.length }, ...prov });
        const edge = (p, object, value = '', attributes = null) => edges[p].push({ subject: r.key, object, kind: p, value, ...valid, attributes, ...prov });
        for (const a of d.actors) edge('involves', a.id, a.role, { label: a.label, ...(a.office ? { office: a.office } : {}) });
        for (const p of d.places) edge('located-in', p.id, '', { label: p.label });
        for (const g of regionsOf(r)) edge('in-region', g);
        for (const o of d.coverage.reporters) edge('reported-by', o);
        if (d.court) edge('ruled-by', d.court, '', d.citation ? { citation: d.citation } : null);
        for (const n of d.narratives) edge('advances', `narrative:${n.slice('narratives/'.length).replaceAll('/', ':')}`);
        for (const s of d.series) edge('moves', s.series, s.expect, { subject: s.subject });
    }
    const out = [];
    if (entities.length) out.push({ path: `records/events/${dataset}.csv`, kind: 'entity', rows: entities.length, text: csv(ENTITY_COLUMNS, entities) });
    for (const p of EVENT_PREDICATES) if (edges[p].length) out.push({ path: `relations/${p}/${dataset}.csv`, kind: 'assertion', rows: edges[p].length, text: csv(RELATION_COLUMNS, edges[p]) });
    return out;
}

/**
 * What the graph step writes for one visibility's events: the tables, the index of their keys, and the manifest with
 * this dataset's row in place of its last one (every other row as `manifest` holds it). `hashes` holds each table's
 * SHA-256 by path (the caller hashes: this module reads no clock and no crypto). →
 * { dataset, version, tables, writes: [{ path, body, kind }] (the tables, then the index; the manifest last), row }.
 */
export function graphWrites(tables, { visibility, hashes, version, manifest, builtAt, by }) {
    const dataset = EVENT_DATASETS[visibility];
    const enc = new TextEncoder();
    const built = buildIndex(tables.map(t => ({ path: t.path, sha256: hashes[t.path], kind: t.kind, bytes: enc.encode(t.text) })));
    const row = { dataset, version, visibility, ...built.row, built_at: builtAt, reader: `${GRAPH_READER} via ${by}` };
    const dir = manifestPathOf(visibility).split('/').slice(0, -1).join('/');
    const rows = csvObjects(manifest ?? '').filter(r => r.dataset && r.dataset !== dataset);
    return {
        dataset, version, row,
        writes: [
            ...tables.map(t => ({ path: t.path, body: t.text, kind: 'table' })),
            ...built.parts.map((part, i) => ({ path: `${dir}/${keysPath(dataset, i)}`, body: part, kind: 'index' })),
            ...built.labelParts.map((part, i) => ({ path: `${dir}/${labelsPath(dataset, i)}`, body: part, kind: 'index' })),
            ...built.nodeParts.map((part, i) => ({ path: `${dir}/${nodesPath(dataset, i)}`, body: part, kind: 'index' })),
            { path: `${dir}/${indexFolder(dataset)}files.csv`, body: built.files, kind: 'index' },
            { path: manifestPathOf(visibility), body: manifestText([...rows, row]), kind: 'manifest' },
        ],
    };
}
