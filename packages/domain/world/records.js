/**
 * The record check (docs/records.md § 1–3): a record's `data` against its class's schema, its `quality` against the
 * forms of § 3, and its `about` against the subject schemes of § 2.3. Pure. The ingest of every path (the worker's
 * thread, a host) and `POST /threads/:id/records` refuse a record this check finds a problem in; the golden tests hold
 * every adapter's records to it.
 */
import { schemaOf } from './schemas.js';
import { textExtractionDataProblems } from './text-extractions.js';

/** A field's default uncertainty when a record gives none (§ 2.1). */
export const U_DEFAULTS = Object.freeze(['exact', 'tick', 'published', 'none-given']);
export const STATUSES = Object.freeze(['preliminary', 'revised', 'final', 'estimate', 'forecast']);
export const ASSERTIONS = Object.freeze(['reported', 'alleged', 'verified', 'retracted']);
/** The words of `quality.flags` (§ 3.1). */
export const FLAGS = Object.freeze(['stale', 'gap', 'outlier', 'halted', 'crossed', 'late', 'correlated', 'extrapolated']);

/**
 * The subject schemes (§ 2.3): `about` is `<scheme>:<id>`, the id its owner publishes. `single` schemes name one thing
 * may take no id (`fomc:`, `treasury:`).
 */
export const SUBJECT_SCHEMES = Object.freeze({
    cik: 'an SEC filer, its 10-digit CIK',
    figi: 'an instrument, its OpenFIGI composite id',
    ticker: 'a US-listed instrument by its consolidated-tape symbol (BRK-B), when no FIGI is known',
    cusip: 'a security by its CUSIP (a Treasury auction)',
    upi: 'a swap product by its ANNA DSB UPI',
    cftc: 'a CFTC contract market code',
    kalshi: 'a Kalshi market by its ticker (kalshi:KXU3-26NOV-T4.9)', polymarket: 'a Polymarket market by its slug (polymarket:will-the-october-2026-unemployment-rate-be-4pt2)',
    fred: 'a FRED series', bls: 'a BLS series', bea: 'a BEA NIPA table', eia: 'an EIA route and series',
    owid: 'an Our World in Data chart and entity, <slug>/<entity code>',
    census: 'a Census EITS program and category', 'usda-nass': 'a NASS commodity', comtrade: 'a Comtrade reporter and partner (M49)',
    nyfed: 'a New York Fed rate or operation series', ofr: 'an OFR series', tic: 'a TIC table row',
    ecb: 'an ECB Data Portal series, <dataflow>.<key>', boe: 'a Bank of England database series code', boj: "a Bank of Japan series, <db>'<code>",
    imf: 'an IMF series, <dataflow>.<key>', worldbank: 'a World Bank indicator of a country, <indicator>/<country>', oecd: 'an OECD series, <dataflow>.<key>',
    eurostat: 'a Eurostat series, <dataset>.<key>', bis: 'a BIS series, <dataflow>.<key>', nbs: 'a China NBS indicator, <db>/<indicator>',
    'central-bank': 'a central bank by its usual short name (central-bank:ecb, central-bank:pboc)',
    treasury: { single: true, describe: 'the Treasury (treasury:), or one of its series (treasury:debt, treasury:par-yield-curve)' },
    fomc: { single: true, describe: 'the FOMC' },
    fed: { single: true, describe: 'the Federal Reserve Board (fed:board, or fed: for the Board as a whole)' },
    country: 'a country, ISO 3166-1 alpha-2', subdivision: 'a subdivision, ISO 3166-2', fips: 'a country by FIPS 10-4 when no ISO code is known',
    outlet: 'a news outlet, its id in the outlet catalog or its domain',
    m49: 'a UN M49 region or subregion by its three-digit code (m49:035; the catalog is M49 in world-events.js)',
    bloc: 'a bloc of countries by its id in the blocs catalog (bloc:asean, bloc:eu; BLOCS in world-events.js)',
    fec: 'an FEC committee or candidate', congress: 'a bill, a Congress or a vote', lda: 'an LDA client, registrant or issue',
    'federal-register': 'a Federal Register agency', 'regulations-gov': 'a regulations.gov document or docket', court: 'a court: a US court by its CourtListener id, another by ours (uksc, ewca-civ, cjeu, eu-general-court, echr)',
    ofac: 'an OFAC SDN entry', 'un-sanctions': 'a UN sanctions list entry', 'eu-sanctions': 'an EU sanctions list entry', hts: 'a line of the US Harmonized Tariff Schedule (hts:7601.10.30.00)',
    arxiv: 'an arXiv paper', github: 'a GitHub repository or organisation', hf: 'a Hugging Face model or dataset',
    alpaca: 'a feed of Alpaca\'s (alpaca:news, several symbols)', gdelt: 'a GDELT feed (gdelt:events)', 'gdelt-theme': 'a GDELT GKG theme', 'gdelt-query': 'a GDELT DOC query a monitor names',
    x: 'an X account (@handle)',
    agentverse: 'an agent Agentverse (fetch.ai) lists, by its address (agentverse:agent1q0zjcjwll2…)',
    site: "one of CommandAGI's own sites, by the id its beacon names (site:commandagi)",
    source: 'a file reference or upstream resource URL whose content is extracted; resolved against the file that asserts it',
    page: 'a web page a perceive source reads, by its address (page:https://www.cftc.gov/PressRoom/PressReleases; docs/sources.md § perceive)',
    dtcc: 'a DTCC public dissemination of CFTC swaps, by asset class (dtcc:rates)',
    aliexpress: 'an AliExpress store (aliexpress:store:<id>)', alibaba: 'an Alibaba.com supplier (alibaba:supplier:<subdomain>)',
    facebook: 'a Facebook Marketplace city (facebook:marketplace:<city>)',
    retailer: 'a retailer by its slug in the promotions catalog (retailer:walmart)', store: 'a store of a retailer, <retailer>:<the retailer\'s store id> (store:target:2073)',
    gtin: 'a trade item by its GTIN-14 (a UPC padded to 14 digits)',
    unit: 'a unit in a world (a device\'s stream)', thread: 'another thread (a narrative monitor)',
    platform: 'a platform where the person has their own posts, media, files, places and activity, by its importer\'s source id (platform:x, platform:google; docs/importers.md)',
    objective: 'an objective of a business, by its id in the objectives document (objective:first-10-subscribers; docs/objectives.md)',
    approval: 'an approval asked in a thread, by its question\'s id (approval:3f9c2a1b7d4e; docs/questions.md)',
    counterparty: 'who a business waits on: an actor of its relationship graph by its id, or a counterparty role (counterparty:person:devon, counterparty:buyer)',
    conversation: 'a conversation of the account on a platform, <platform>:<the platform\'s conversation id> (docs/mirrors.md § 3)',
    surface: 'an attention surface, <adapter>[:<what>][:<market>] (surface:duckduckgo:serp:de, surface:app-store:top-free:us; docs/mirrors.md § 5)',
    advertiser: 'an advertiser in an ad library or on a surface, <library>:<its id> (advertiser:meta:<page id>, advertiser:domain:hyundaiusa.com)',
    domain: 'a registrable web domain (domain:tagesschau.de)',
    cloud: 'a cloud or GPU provider, or one of its regions or offers, <provider>[:<region>][:<sku>] (cloud:aws, cloud:azure:eastus:Standard_ND96isr_H100_v5)',
    gpu: 'a GPU model by its slug in the compute catalog (gpu:h100-sxm)',
    chain: 'a blockchain by its slug (chain:ethereum, chain:solana)',
    token: 'a token on a chain, <chain>:<contract or mint> (token:ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48)',
    coingecko: 'a coin by its CoinGecko id (coingecko:bitcoin)',
    defillama: 'a DefiLlama protocol, chain or stablecoin, <kind>:<its id> (defillama:protocol:aave, defillama:stablecoin:1)',
    stablecoin: 'a stablecoin by its symbol in lower case (stablecoin:usdc)',
    airspace: 'a bounding box a flows monitor names (airspace:strait-of-hormuz)',
    chokepoint: 'a maritime chokepoint by its IMF PortWatch id (chokepoint:portwatch:chokepoint6)',
    grid: 'a power balancing authority by its EIA code (grid:CISO, grid:ERCO)',
    port: 'a port by its IMF PortWatch id (port:portwatch:port1114)',
    twse: 'a company listed on the Taiwan Stock Exchange by its stock code (twse:2330)',
    wikidata: 'a Wikidata item: a person, a position, an organisation (wikidata:Q2666591)',
    'ocd-division': 'a political division by its Open Civic Data id, its `ocd-division/` left out (ocd-division:country:us/state:wa/place:seattle)',
    record: 'a record of the public record in CommandAGI\'s Drive, <kind>/<slug>; its folder is cloud://home/user-commandagi/records/<kind>/<slug> (record:companies/nvidia-corp-de, record:people/jensen-huang)',
    bioguide: 'a member of the US Congress by the Biographical Directory id (bioguide:S001184)',
    committee: 'a committee of the US Congress by its THOMAS id, or one of its seats (committee:SSBK, committee:SSBK:chair)',
    fda: 'an openFDA query a monitor names (fda:drug:enforcement, fda:drug:event:tirzepatide), or an FDA application (fda:NDA215866)',
    nct: 'a ClinicalTrials.gov study by its NCT number (nct:NCT06721013)',
    cdc: 'a data.cdc.gov dataset (cdc:seuz-s2cv)',
    bts: 'a BTS airline passenger series, t100/<domestic|international|total>',
    unhcr: 'a UNHCR population total, <origin|asylum>/<ISO alpha-3 code>',
    uspto: 'a US patent application by its application number (uspto:18123456)',
    cpc: 'a Cooperative Patent Classification symbol, a class, subclass or group (cpc:B25J, cpc:G06N3/067)',
    ietf: 'an IETF working group or document (ietf:httpbis, ietf:draft-ietf-httpbis-connect-tcp, ietf:rfc9000)',
    w3c: 'a W3C group or specification (w3c:wg/gpu, w3c:webgpu)',
    ucdp: 'a UCDP country by its Gleditsch–Ward number when no ISO code is known (ucdp:gw:678), or a UCDP conflict (ucdp:conflict:<id>)',
    acled: 'an ACLED country by ACLED\'s name when no ISO code is known (acled:Kosovo)',
    uei: 'an entity by its SAM.gov Unique Entity ID (uei:EEL5LCLB97W5)',
    agency: 'a US government agency or one of its parts by a slug (agency:dod, agency:dod:army, agency:department-of-defense)',
    sam: 'a SAM.gov contract opportunity notice by its noticeId',
    csl: 'an entry of a Consolidated Screening List list, <list>:<_id> (csl:el:d39cedb3…)',
    un: 'a UN body (un:security-council, un:general-assembly)',
    legislature: 'a legislature other than the US Congress, or one of its houses, <ISO 3166 code or EU>[:<house>] (legislature:GB, legislature:GB:commons, legislature:US-CA)',
    'official-journal': 'an official journal by its publisher (official-journal:EU)',
    cve: 'a vulnerability by its CVE id (cve:CVE-2026-12345)',
    ghsa: 'a GitHub Security Advisory by its id (ghsa:GHSA-v8w9-8mx6-g223)',
    osv: 'an advisory by its OSV id when it is no CVE or GHSA (osv:RUSTSEC-2026-0001, osv:PYSEC-2026-12)',
    nvd: 'an NVD query a monitor names (nvd:cvss3:critical)',
    cisa: 'a CISA catalog (cisa:kev)',
    pkg: 'a package or image by its Package URL without a version (pkg:npm/hono, pkg:npm/%40solana/web3.js, pkg:pypi/torch, pkg:cargo/tokio, pkg:docker/library/node)',
    openalex: 'an OpenAlex entity: a work W, an author A, an institution I, a topic T, a source S (openalex:T10181), or a field or subfield by its number (openalex:fields/17, openalex:subfields/1702)',
    doi: 'a work by its DOI in lower case (doi:10.1126/scirobotics.aed1423)',
    issn: 'a journal by its ISSN (issn:2470-9476)',
    venue: 'a conference series or one of its editions by its short name in lower case (venue:neurips, venue:neurips:2026)',
    openreview: 'an OpenReview venue group (openreview:NeurIPS.cc/2026/Conference)',
    crossref: 'a Crossref funder or member, <kind>:<id> (crossref:funder:100000001)',
    benchmark: 'a public leaderboard, <board>:<arena> (benchmark:lmarena:text)',
    model: 'a model as a catalog lists it, <catalog>:<the catalog\'s id> (model:openrouter:z-ai/glm-5.3, model:commandagi:anthropic/claude-sonnet-5-5)',
    sbir: 'an SBIR or STTR topic: its SBIR.gov node (sbir:13018), or a DoD topic by its code (sbir:dod:ARM26BX03-DP007)',
    'grants-gov': 'a Grants.gov funding opportunity by its id (grants-gov:359726)',
    nih: 'an NIH project by its core project number (nih:R44CA123456)',
    nsf: 'an NSF award by its id (nsf:2644992), or a solicitation by its number (nsf:26-510)',
    'eu-funding': 'an EU Funding & Tenders call topic by its identifier (eu-funding:HORIZON-EIC-2027-PATHFINDEROPEN-01)',
    'innovate-uk': 'an Innovate UK competition by its id (innovate-uk:2604)',
    'sba-loan': 'an SBA 7(a) or 504 loan approval, <program>:<hash of its fixed fields> (sba-loan:7a:3f9c2a10)',
    challenge: 'a federal challenge or prize competition by its USA.gov page name (challenge:nasa-human-lander-challenge)',
    'founder-program': 'a founder program (an accelerator, a residency, a membership, a pre-accelerator, a grant) or a feed that lists them, by its slug (founder-program:founders-guild)',
    catalog: 'a model catalog: a provider\'s model list, OpenRouter\'s, or CommandAGI\'s own (catalog:openrouter, catalog:commandagi)',
});

/** Why `about` is not `<scheme>:<id>` in a listed scheme, or null. */
export function subjectProblem(about) {
    if (typeof about !== 'string') return 'about is <scheme>:<id>';
    const i = about.indexOf(':');
    const scheme = i < 0 ? about : about.slice(0, i), id = i < 0 ? null : about.slice(i + 1);
    const known = SUBJECT_SCHEMES[scheme];
    if (!known || id === null) return `about ${JSON.stringify(about)} is not <scheme>:<id> in a listed scheme (docs/records.md § 2.3)`;
    if (!id && !known.single) return `about ${JSON.stringify(about)} names no id`;
    return null;
}

const TYPES = {
    number: v => typeof v === 'number' && Number.isFinite(v),
    integer: v => Number.isInteger(v),
    string: v => typeof v === 'string',
    boolean: v => typeof v === 'boolean',
    time: v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && Number.isFinite(Date.parse(v)),
    date: v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v),
    duration: v => typeof v === 'string' && /^\d+(s|m|h|d)$/.test(v),
    object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
};

/** Whether a field's `type` is one this check knows (the catalog test refuses one it does not). */
export function typeKnown(type) {
    if (Array.isArray(type)) return type.length > 0;
    if (typeof type !== 'string') return false;
    const base = type.replace(/\?$/, '');
    return Object.hasOwn(TYPES, base.endsWith('[]') ? base.slice(0, -2) : base);
}

/** Whether a field may be absent or null. */
export const optionalField = field => Array.isArray(field.type) ? field.type.includes(null) : field.type.endsWith('?');

/** Why `value` does not fit a field's `type` (§ 2.1), or null. */
export function typeProblem(type, value) {
    if (Array.isArray(type)) return type.includes(value ?? null) ? null : `not one of ${JSON.stringify(type)}`;
    const optional = type.endsWith('?'), base = optional ? type.slice(0, -1) : type;
    if (value === null || value === undefined) return optional ? null : 'missing';
    if (base.endsWith('[]')) {
        if (!Array.isArray(value)) return 'not a list';
        const each = TYPES[base.slice(0, -2)];
        return value.every(each) ? null : `not a list of ${base.slice(0, -2)}`;
    }
    return TYPES[base](value) ? null : `not a ${base}`;
}

/**
 * The problems of `data` against the schema of `cls`: an unknown field, a missing required one, a wrong type or a value
 * outside its enum, and a unit the record must carry (`as-data`: `data.unit`; `money`: a currency in the record or
 * the schema). An empty list means it fits. A class the catalog does not list gives `["no schema"]`.
 */
export function dataProblems(cls, data) {
    const schema = schemaOf(cls);
    if (!schema) return [`${cls}: no schema in the catalog`];
    if (!TYPES.object(data)) return [`${cls}: data is an object`];
    const problems = cls === 'text.extracted' ? textExtractionDataProblems(data).map(why => `${cls}: ${why}`) : [];
    for (const name of Object.keys(data)) if (!Object.hasOwn(schema.fields, name)) problems.push(`${cls}.${name}: not in the schema`);
    for (const [name, field] of Object.entries(schema.fields)) {
        const v = data[name];
        const why = typeProblem(field.type, v);
        if (why) { problems.push(`${cls}.${name}: ${why}`); continue; }
        if (v === null || v === undefined) continue;
        if (field.unit === 'as-data' && !(typeof data.unit === 'string' && data.unit)) problems.push(`${cls}.${name}: its unit is data.unit, which is missing`);
        // A zero needs no currency.
        if (field.unit === 'money' && v !== 0 && !schema.currency && ![data.currency, data[`${name}Currency`], v?.currency].some(c => typeof c === 'string' && c)) problems.push(`${cls}.${name}: money with no currency (data.currency, data.${name}Currency, its own currency, or the schema's)`);
    }
    return problems;
}

const finite = v => typeof v === 'number' && Number.isFinite(v);

/** Why `u` is not an uncertainty of § 3.2, or null. */
export function uProblem(u) {
    if (u === 'exact' || u === 'unknown') return null;
    if (!TYPES.object(u)) return 'an uncertainty is { sd }, { half }, { lo, hi }, { sd, lo, hi }, { rel }, "exact" or "unknown"';
    const keys = Object.keys(u).sort().join(',');
    if (keys === 'sd' || keys === 'half' || keys === 'rel') return finite(u[keys]) && u[keys] >= 0 ? null : `${keys} is a number ≥ 0`;
    if (keys === 'hi,lo') return finite(u.lo) && finite(u.hi) && u.lo <= u.hi ? null : 'lo ≤ hi, both numbers';
    // An sd that also keeps hard bounds (a midpoint within [bid, ask], docs/records.md § 3.2).
    if (keys === 'hi,lo,sd') return finite(u.sd) && u.sd >= 0 && finite(u.lo) && finite(u.hi) && u.lo <= u.hi ? null : 'sd ≥ 0 and lo ≤ hi, all numbers';
    return `{ ${keys} } is not an uncertainty`;
}

/**
 * The problems of a record's `quality` (§ 3.1). With a known class: each `u` names a field of the schema, `status`
 * is one the schema lists, and `assertion` is for a class the schema says is a statement. `latency` is the runtime's
 * to measure, never a source's. `confidence` is the reader's own (a model's probability that what it read is right).
 */
export function qualityProblems(cls, quality) {
    if (quality === undefined) return [];
    if (!TYPES.object(quality)) return ['quality is an object'];
    const schema = schemaOf(cls), problems = [];
    for (const k of Object.keys(quality)) if (!['u', 'status', 'assertion', 'coverage', 'latency', 'clock', 'flags', 'confidence'].includes(k)) problems.push(`quality.${k}: not a quality field`);
    if (quality.u !== undefined) {
        if (!TYPES.object(quality.u)) problems.push('quality.u is { <field>: <uncertainty> }');
        else for (const [name, u] of Object.entries(quality.u)) {
            if (schema && !Object.hasOwn(schema.fields, name)) problems.push(`quality.u.${name}: not a field of ${cls}`);
            const why = uProblem(u);
            if (why) problems.push(`quality.u.${name}: ${why}`);
        }
    }
    if (quality.status !== undefined) {
        if (!STATUSES.includes(quality.status)) problems.push(`quality.status: one of ${STATUSES.join(', ')}`);
        else if (schema && !(schema.quality?.status ?? []).includes(quality.status)) problems.push(`quality.status: ${cls} is never ${quality.status} (its schema lists ${(schema.quality?.status ?? []).join(', ') || 'none'})`);
    }
    if (quality.assertion !== undefined) {
        if (!ASSERTIONS.includes(quality.assertion)) problems.push(`quality.assertion: one of ${ASSERTIONS.join(', ')}`);
        else if (schema && !schema.quality?.assertion) problems.push(`quality.assertion: ${cls} is a measurement, not a statement`);
    }
    if (quality.coverage !== undefined) {
        const c = quality.coverage;
        // A null share is a part of unknown size (FINRA's facilities, DTCC's ticker): said, never guessed.
        const share = TYPES.object(c) ? c.share : undefined;
        if (!TYPES.object(c) || !(share === null || (finite(share) && share >= 0 && share <= 1)) || typeof c.of !== 'string' || !c.of || Object.keys(c).length !== 2) problems.push('quality.coverage is { share (0–1, or null: unknown), of }');
    }
    if (quality.clock !== undefined && !(TYPES.object(quality.clock) && Object.keys(quality.clock).join() === 'sd' && finite(quality.clock.sd) && quality.clock.sd >= 0)) problems.push('quality.clock is { sd } in ms');
    if (quality.latency !== undefined && !(finite(quality.latency) && quality.latency >= 0)) problems.push('quality.latency is ms ≥ 0');
    // A reader's own number (a classifier's probability of its label, an extractor's of a span): 0 to 1, as it came.
    if (quality.confidence !== undefined && !(finite(quality.confidence) && quality.confidence >= 0 && quality.confidence <= 1)) problems.push('quality.confidence is a number from 0 to 1');
    if (quality.flags !== undefined) {
        if (!Array.isArray(quality.flags)) problems.push('quality.flags is a list');
        else for (const f of quality.flags) if (!FLAGS.includes(f)) problems.push(`quality.flags: ${JSON.stringify(f)} is not one of ${FLAGS.join(', ')}`);
    }
    return problems;
}

/**
 * The problems of one record (`{ class, about?, data?, quality? }`), held to its class's schema; a record with a `ref`
 * has no data to hold. `source: true` is an adapter's record: it has data and an `about` in a listed subject scheme.
 * `unschemad: true` lets a class the catalog does not list pass with its data unchecked (an external writer's own
 * class); its `quality` is still checked.
 */
export function recordProblems(record, { source = false, unschemad = false } = {}) {
    const problems = [];
    const held = !unschemad || schemaOf(record.class) !== null;
    if (source && record.data === undefined) problems.push(`${record.class}: a source record has data`);
    if (held && record.data !== undefined && !record.ref) problems.push(...dataProblems(record.class, record.data));
    problems.push(...qualityProblems(record.class, record.quality));
    if (source) {
        const why = subjectProblem(record.about);
        if (why) problems.push(why);
    }
    return problems;
}
