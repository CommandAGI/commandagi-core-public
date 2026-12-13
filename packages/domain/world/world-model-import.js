/**
 * The import of the owner's world-model (docs/statistics.md § importing the world-model): each dataset's published
 * stage (`evidence_jsonl`: entities, assertions, observations, events) as the files of CommandAGI's Drive, one shape
 * a kind (docs/namespace.md § CommandAGI's Drive by kind). A record maps to one row of one file; nothing is merged,
 * deduplicated or reconciled, and every row pins where it came from (`<dataset>@<stage>@<version>#<record id>`, then
 * the raw artifact and locator the world-model names). A dataset's rights decide whether its files are public or
 * private, or whether it is imported at all. Pure: no network, no fs.
 */
import { VALUE_COLUMNS, FLOW_COLUMNS, checkValue, checkFlow, flowFile, TOPICS } from './statistics.js';

/** The columns of an entity table, `records/<kind>/<dataset>.csv`: one row a world-model entity. */
export const RECORD_COLUMNS = Object.freeze(['id', 'label', 'type', 'attributes', 'record', 'evidence', 'source', 'observed_at', 'reader']);

/**
 * The columns of an imported relation, `relations/<predicate>/<dataset>.csv`: one row a world-model assertion. An
 * assertion with an object is an edge from `subject` to `object`; one without states a fact about its subject (`value`:
 * a label, an alias, an identifier). `kind` is the world-model's predicate as it wrote it.
 */
export const RELATION_COLUMNS = Object.freeze(['subject', 'object', 'kind', 'value', 'valid_from', 'valid_to', 'attributes', 'record', 'evidence', 'source', 'observed_at', 'reader']);

/** A file's largest size: one PUT through the account door (32 MiB) with room for its header. Past it, a next part. */
export const PART_MAX = 30_000_000;

/**
 * The world-model's `same_as` is a source's assertion that two ids are one thing: evidence for a cluster, not the
 * cluster. The clusters the graph reads (`relations/same-as/`, ./identity.js) are decided apart from it, as the
 * world-model keeps its `resolved` table apart from its assertions. So an asserted one is a predicate of its own.
 */
const PREDICATE_FOLDERS = { same_as: 'asserted-same-as' };

/** The folder of `records/` an entity type is filed under; any other type is its own name. */
const ENTITY_FOLDERS = {
    person: 'people', company: 'companies', organization: 'organizations', organisation: 'organizations', country: 'places',
    location: 'places', jurisdiction: 'places', place: 'places', county: 'places', state: 'places', city: 'places',
    economic_series: 'series', vessel: 'vessels', security: 'securities', government_agency: 'organizations',
};

/**
 * Each dataset: the topic of its files (statistics.js TOPICS), the scheme its series and folders are named by, and,
 * where its licence status does not say enough, its rights (docs/statistics.md § importing the world-model, "Private
 * datasets"): `private` (personal data, or a licence that restricts passing it on) or `skip` (not imported: fictional
 * fixtures, and people's own contributions with their names and addresses, 52 U.S.C. 30111(a)(4)).
 */
export const DATASETS = Object.freeze({
    acled: ['security', 'acled', 'private'],
    acs_5yr_tables: ['population', 'census'],
    acs_pums: ['population', 'census', 'private'],
    acs_pums_2019: ['population', 'census', 'private'],
    airport_nodes: ['transport', 'faa'],
    alpaca_daily_bars: ['finance', 'alpaca', 'private'],
    bea_input_output: ['economy', 'bea'],
    bea_national_regional: ['economy', 'bea'],
    bis_bulk: ['finance', 'bis'],
    bls_labor: ['labour', 'bls'],
    bls_prices: ['prices', 'bls'],
    bts_airline_t100: ['transport', 'bts'],
    cbsa_delineations: ['geography', 'census'],
    census_aspep: ['government', 'census'],
    census_business: ['economy', 'census'],
    census_geography: ['geography', 'census'],
    census_intl_trade: ['trade', 'census'],
    census_population: ['population', 'census'],
    census_relationship_files: ['geography', 'census'],
    cepii_baci: ['trade', 'cepii'],
    cepii_baci_hs92: ['trade', 'cepii'],
    cepii_gravity: ['trade', 'cepii'],
    classifications: ['economy', 'classifications'],
    companies_house_uk: ['finance', 'companies-house', 'private'],
    conflict_reference: ['security', 'cow', 'private'],
    congress_gov_api: ['government', 'congress'],
    congress_people: ['government', 'congress'],
    contract_candidates: ['finance', 'contracts', 'private'],
    county_monthly_realtime_panel: ['economy', 'county-panel'],
    county_panel: ['economy', 'county-panel'],
    county_realtime_panel: ['economy', 'county-panel'],
    crossref_research: ['science', 'crossref'],
    demo_countries: ['economy', 'demo', 'skip'],
    demo_graph: ['economy', 'demo', 'skip'],
    ecb_eurostat: ['economy', 'ecb'],
    eia_energy: ['energy', 'eia'],
    eia_grid_operations: ['energy', 'eia'],
    ember_owid_energy: ['energy', 'ember'],
    epa_aqs_daily: ['environment', 'epa'],
    event_library: ['security', 'event-library', 'private'],
    exiobase3: ['trade', 'exiobase'],
    faostat: ['agriculture', 'fao'],
    fdic_bank_financials: ['finance', 'fdic'],
    fec: ['government', 'fec', 'private'],
    fec_candidates: ['government', 'fec', 'private'],
    fec_individual_contributions: ['government', 'fec', 'skip'],
    fec_individual_contributions_2022: ['government', 'fec', 'skip'],
    fec_individual_contributions_2024: ['government', 'fec', 'skip'],
    federal_register_documents: ['government', 'federal-register'],
    fema_nri: ['environment', 'fema'],
    firm_panel: ['finance', 'firm-panel'],
    fred_breakeven10y: ['finance', 'fred'],
    fred_county_laus_monthly_vintages: ['labour', 'fred'],
    fred_county_vintages: ['economy', 'fred'],
    fred_cpi: ['prices', 'fred'],
    fred_deposit_rates: ['money', 'fred'],
    fred_macro_panel: ['economy', 'fred', 'private'],
    fred_oil_price: ['energy', 'fred'],
    fred_policy_rate: ['money', 'fred'],
    fred_state_employment_vintages: ['labour', 'fred'],
    fred_treasury10y: ['finance', 'fred'],
    fred_treasury2y: ['finance', 'fred'],
    freight: ['transport', 'bts'],
    gdelt_events: ['security', 'gdelt'],
    ghcn_daily: ['environment', 'noaa'],
    ghcn_monthly: ['environment', 'noaa'],
    gleif_parent_relationships: ['finance', 'gleif'],
    global_fishing_watch: ['environment', 'gfw', 'private'],
    govinfo_billstatus: ['government', 'govinfo'],
    ibtracs: ['environment', 'noaa'],
    imf_sdmx: ['economy', 'imf'],
    // Built on FEC's committee and candidate files (52 U.S.C. 30111(a)(4)) and Voteview (research terms).
    influence_panel: ['government', 'influence-panel', 'private'],
    irs_soi_migration: ['population', 'irs'],
    iso_mic_venues: ['finance', 'iso-mic'],
    lda_lobbying: ['government', 'lda'],
    lehd_lodes: ['labour', 'census'],
    marine_ais: ['transport', 'ais'],
    market_corporate_actions: ['finance', 'market', 'private'],
    market_obligations: ['finance', 'market', 'private'],
    market_prices: ['finance', 'market', 'private'],
    mit_election_returns: ['government', 'mit-election'],
    nasa_publications: ['science', 'nasa'],
    nasdaq_index_reference: ['finance', 'nasdaq', 'private'],
    nasdaq_listings: ['finance', 'nasdaq', 'private'],
    noaa_climdiv: ['environment', 'noaa'],
    noaa_storm_events: ['environment', 'noaa'],
    oecd_sdmx: ['economy', 'oecd'],
    ofac_sanctions: ['security', 'ofac'],
    openalex_people: ['science', 'openalex', 'private'],
    openfema: ['environment', 'fema'],
    openfigi_mappings: ['finance', 'openfigi'],
    opensanctions: ['security', 'opensanctions', 'private'],
    opensanctions_graph: ['security', 'opensanctions', 'private'],
    opm_fedscope: ['government', 'opm'],
    osm_topology: ['geography', 'osm'],
    osm_us_midwest: ['geography', 'osm'],
    osm_us_northeast: ['geography', 'osm'],
    osm_us_south: ['geography', 'osm'],
    other_sanctions_lists: ['security', 'sanctions'],
    parlgov: ['government', 'parlgov'],
    rando_joes_happiness_index: ['economy', 'demo', 'skip'],
    reviewed_obligations: ['finance', 'contracts', 'private'],
    sec_13f_history: ['finance', 'sec'],
    sec_company_assets: ['finance', 'sec'],
    sec_financial_statements: ['finance', 'sec'],
    sec_gleif: ['finance', 'sec'],
    sec_issuer_reference: ['finance', 'sec'],
    sec_ownership_datasets: ['finance', 'sec'],
    ssga_dia_holdings: ['finance', 'ssga', 'private'],
    ssga_dia_nav: ['finance', 'ssga', 'private'],
    ssga_dia_premium: ['finance', 'ssga', 'private'],
    strategic_scenarios: ['security', 'demo', 'skip'],
    trade_concordances: ['trade', 'concordances', 'private'],
    trade_panel: ['trade', 'trade-panel'],
    transport: ['transport', 'transport'],
    treasury_debt: ['finance', 'treasury'],
    ucdp_conflicts: ['security', 'ucdp'],
    un_comtrade: ['trade', 'comtrade', 'private'],
    un_wpp: ['population', 'un'],
    usaspending: ['government', 'usaspending'],
    usaspending_assistance: ['government', 'usaspending'],
    usda_agriculture: ['agriculture', 'usda'],
    usda_fas_psd: ['agriculture', 'usda'],
    usgs_earthquakes: ['environment', 'usgs'],
    usgs_resources: ['environment', 'usgs'],
    usitc_hts_tariffs: ['trade', 'usitc'],
    vdem: ['government', 'vdem'],
    voteview_rollcalls: ['government', 'voteview', 'private'],
    wikidata_identifiers: ['science', 'wikidata'],
    wits_trains_tariffs: ['trade', 'wits', 'private'],
    world_graph: ['economy', 'demo', 'skip'],
    worldbank_wdi: ['economy', 'wdi'],
    wri_aqueduct: ['environment', 'wri'],
    wto_timeseries: ['trade', 'wto', 'private'],
});

/** Licence statuses (the world-model's `license_status`) that let a file be passed on, with the attribution it names. */
const OPEN = /^(public_domain|cc0|cc_by_4_0|cc-by-4\.0|cc-by-sa-4\.0|ogl-3\.0|open_with_attribution|open_share_alike|public_or_open_licence_with_attribution|mixed_public_domain_and_odbl|free_public_reference)/i;

/**
 * Whether a dataset's files are `public`, `private` or not imported (`skip`), from the table above and the rights
 * inventory of its stage manifest (`rights.sources[].metadata.license_status`). A source whose terms the world-model
 * marked unspecified is private, and so is a licence status this does not know: nothing is published on a guess.
 * FRED's own terms (`publisher_terms` of a `fred_*` dataset) are the `fred` term the keeper already publishes under.
 * → { visibility, why }.
 */
export function rightsOf(dataset, rights) {
    const declared = DATASETS[dataset]?.[2];
    if (declared === 'skip') return { visibility: 'skip', why: 'not imported (docs/statistics.md § importing the world-model)' };
    if (declared === 'private') return { visibility: 'private', why: 'personal data or a restricting licence (docs/statistics.md § importing the world-model)' };
    if (!DATASETS[dataset]) return { visibility: 'skip', why: `${dataset} is not in the import's table` };
    // A panel is held to the terms of the inputs its mapping reads (PANELS `reads`), not of every input it was built on.
    const reads = PANELS[dataset]?.reads;
    const sources = (rights?.sources ?? []).filter((s) => !reads || reads.includes(s.input?.dataset));
    if (!sources.length) return { visibility: 'private', why: 'no rights inventory' };
    for (const s of sources) {
        const status = String(s.metadata?.license_status ?? '');
        if (/^publisher_terms$/.test(status) && dataset.startsWith('fred_')) continue;
        if (!OPEN.test(status)) return { visibility: 'private', why: `licence status ${JSON.stringify(status)} of ${s.input?.dataset ?? dataset}` };
    }
    return { visibility: 'public', why: `licence status ${sources.map((s) => s.metadata?.license_status).join(', ')}` };
}

/** A name as a file or folder name: lower case, other characters as `-`. */
export const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'none';

/** The pin of a stage: `<dataset>@<stage>@<version>`; a record's evidence is that pin `#<its id>`, then its raw inputs. */
export const stagePin = ({ dataset, stage, version }) => `${dataset}@${stage}@${version}`;

function evidenceOf(r, stage) {
    const raw = (r.evidence ?? []).map((e) => {
        const i = e.input ?? {};
        const at = i.artifact ? `${i.dataset ?? stage.dataset}@raw@${i.artifact}` : i.version ? `${i.dataset}@${i.stage}@${i.version}` : null;
        const locator = e.locator ?? e.record_id;
        return at ? `${at}${locator ? `#${locator}` : ''}` : null;
    }).filter(Boolean);
    return [`${stagePin(stage)}#${r.id}`, ...raw].join(' ');
}

const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '');
const json = (v) => (v && typeof v === 'object' && Object.keys(v).length ? JSON.stringify(v) : '');
const text = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The key of an observation's series: its `series_key` or `series_id` when it has one, else its indicator, else its metric. */
function seriesKeyOf(r) {
    const d = r.dimensions ?? {}, a = r.attributes ?? {};
    for (const k of ['series_key', 'series_id']) if (d[k] ?? a[k]) return { key: String(d[k] ?? a[k]), used: k };
    if (d.indicator) return { key: String(d.indicator), used: 'indicator' };
    return { key: String(r.metric), used: null };
}

/**
 * One world-model record as one row of one file. `stage` is { dataset, stage, version }; `ctx` is { source (the
 * dataset's documentation URL), reader }. → { kind, file, row } (a values or table row; an event's line as an object),
 * or { problem } for a record the shape refuses. The file is relative to the Drive's root:
 *   observation  statistics/<topic>/<scheme>/<dataset>/<metric>.csv
 *   entity       records/<kind>/<dataset>.csv
 *   assertion    relations/<predicate>/<dataset>.csv
 *   event        events/<topic>/<dataset>/<year>.jsonl   (`undated.jsonl` when it names no time)
 */
export function mapRecord(r, stage, ctx) {
    const entry = DATASETS[stage.dataset];
    if (!entry) return { problem: `${stage.dataset} is not in the import's table` };
    const [topic, scheme] = entry;
    if (!TOPICS.includes(topic)) return { problem: `${stage.dataset}: topic ${topic} is not one of TOPICS` };
    const evidence = evidenceOf(r, stage), common = { evidence, source: ctx.source ?? '', observed_at: r.observed_at ?? '', reader: ctx.reader };
    if (r.kind === 'observation') {
        const { key, used } = seriesKeyOf(r);
        const dims = { ...(r.dimensions ?? {}) };
        if (used) delete dims[used];
        const vintage = text(dims.vintage ?? r.attributes?.realtime_start ?? '');
        delete dims.vintage;
        const from = day(r.valid_from), to = day(r.valid_to);
        const row = {
            series: `${scheme}:${key}`, subject: r.subject, period: text(r.attributes?.period ?? r.valid_from),
            valid_from: from, valid_to: to && to > from ? to : '', value: r.value ?? '', unit: r.unit ?? '',
            missing_reason: r.missing_reason ?? '', vintage, published_at: text(r.published_at ?? ''), dimensions: json(dims), ...common,
        };
        const problems = checkValue(row);
        if (problems.length) return { problem: `observation: ${problems[0]}` };
        return { kind: 'observation', file: `statistics/${topic}/${scheme}/${stage.dataset}/${slug(r.metric)}.csv`, row };
    }
    if (r.kind === 'entity') {
        if (!r.entity_id) return { problem: 'entity: no entity_id' };
        const type = String(r.entity_type ?? 'entity');
        return {
            kind: 'entity', file: `records/${ENTITY_FOLDERS[type] ?? slug(type)}/${stage.dataset}.csv`,
            row: { id: r.entity_id, label: r.label ?? '', type, attributes: json(r.attributes), record: r.id, ...common },
        };
    }
    if (r.kind === 'assertion') {
        if (!r.subject || !r.predicate) return { problem: 'assertion: no subject or predicate' };
        const folder = PREDICATE_FOLDERS[r.predicate] ?? slug(r.predicate.replace(/_/g, '-'));
        return {
            kind: 'assertion', file: `relations/${folder}/${stage.dataset}.csv`,
            row: { subject: r.subject, object: r.object ?? '', kind: r.predicate, value: text(r.value ?? ''), valid_from: text(r.valid_from ?? ''), valid_to: text(r.valid_to ?? ''), attributes: json(r.attributes), record: r.id, ...common },
        };
    }
    if (r.kind === 'event') {
        const at = r.occurred_at ?? r.valid_from ?? '';
        const year = /^-?\d{4}/.exec(String(at))?.[0];
        const row = { ...r, ...common, record: r.id };
        delete row.kind;
        return { kind: 'event', file: `events/${topic}/${stage.dataset}/${year ?? 'undated'}.jsonl`, row };
    }
    return { problem: `a record of kind ${JSON.stringify(r.kind)}` };
}

/** The columns of a file of `kind`; an event file is JSONL and has none. */
export const columnsOf = (kind) => (kind === 'observation' ? VALUE_COLUMNS : kind === 'entity' ? RECORD_COLUMNS : kind === 'assertion' ? RELATION_COLUMNS : kind === 'flow' ? FLOW_COLUMNS : null);

/** The path of part `n` (from 1) of a file: the file itself, then `<name>.part-0002.<ext>` beside it. */
export function partPath(file, n) {
    if (n === 1) return file;
    const dot = file.lastIndexOf('.');
    return `${file.slice(0, dot)}.part-${String(n).padStart(4, '0')}${file.slice(dot)}`;
}

const cell = (v) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row as its line (with its newline): a CSV line under `columns`, or a JSON line when `columns` is null. */
export const lineOf = (row, columns) => (columns ? columns.map((c) => cell(row[c])).join(',') : JSON.stringify(row)) + '\n';
export const headerOf = (columns) => (columns ? columns.join(',') + '\n' : '');

/**
 * The graph over imported files (`world-model.graph.json` at the Drive's root; docs/formats.md § graphs): one index
 * source over the public datasets' tables (./table-index.js; `indexes/world-model/public.csv`), so a query about one
 * subject reads that subject's rows and no table whole. Each entity table's rows are nodes, each relation file's rows
 * with an object are edges, and each values file's rows are their subjects' histories, one value a series. Reading
 * whole files, dev's api worker answered a graph over 40 MB with Cloudflare's 1102 (resource limits). An asserted
 * same-as is evidence, not a cluster, so it is not indexed; the clusters are `relations/same-as/`. Events are not
 * read. `base` is the Drive root's path from the graph's folder.
 */
export const INDEX_MANIFEST = 'indexes/world-model/public.csv';
export const INDEX_MANIFEST_PRIVATE = 'indexes/world-model/private.csv';
/** The manifests of the world-model's identity clusters (./same-as-clusters.js), beside its index; the graph reads the public one. */
export const SAME_AS_MANIFEST = 'indexes/world-model/same-as/public.csv';
export const SAME_AS_MANIFEST_PRIVATE = 'indexes/world-model/same-as/private.csv';
export function importGraph({ base = '' } = {}) {
    return {
        name: 'world-model', sameAs: [`${base}relations/same-as/`], sameAsIndex: [`${base}${SAME_AS_MANIFEST}`],
        sources: [{
            from: 'index', path: `${base}${INDEX_MANIFEST}`, root: base,
            tables: [
                { path: 'records/', nodes: { id: 'id', label: 'label', kind: 'type', data: ['attributes', 'evidence'] } },
                { path: 'relations/', edges: { from: 'subject', to: 'object', kind: 'kind', data: ['valid_from', 'valid_to', 'evidence'] } },
                { path: 'statistics/', history: { id: 'subject', at: 'valid_from', name: 'series', value: 'value' } },
            ],
        }],
    };
}

/** Whether a stored file is indexed: a table of an indexed kind, not an asserted same-as. */
export const isIndexedTable = (f) => ['observation', 'entity', 'assertion', 'flow-history'].includes(f.kind) && !f.path.startsWith('relations/asserted-same-as/');

/** An id that is no end of a flow: Comtrade's world (area 0), a BIS group of countries (`agg:bis:5J`, all countries). */
const aggregateArea = (id) => id === 'comtrade:area:0' || String(id ?? '').startsWith('agg:');

/**
 * The imported datasets whose observations are pairs (docs/statistics.md § flows), by dataset and metric: the rule
 * that reads a values row as a flow row (statistics.js flowOfValue). The values rows stay in `statistics/`; the flows
 * are a second table of the same rows, `flows/<kind>/<dataset>.csv`, kept apart, with the same evidence.
 *   un_comtrade  each reporter's monthly goods trade with each partner (all commodities): an export goes from the
 *                reporter, an import to it; the reporter's own report, so a pair has a row from each side
 *   bis_bulk     the consolidated banking statistics' headline cut (WS_CBS_PUB): a reporting country's banks' claims
 *                on a counterparty country at each quarter's end, immediate (F) and ultimate-risk (U) basis apart.
 *                The locational statistics are not in the world-model's copy (its README: the BIS CDN never finished
 *                the file), so the consolidated pairs are the banking network
 */
export const FLOW_RULES = Object.freeze({
    un_comtrade: Object.freeze({
        // The grid's constants (partner2, customs, transport and supply totals; monthly) are dropped: the evidence pins them.
        trade_value: Object.freeze({ kind: 'trade', metric: 'trade_value', measure: 'flow', direction: 'exporter-to-importer', counterparty: 'partner', drop: ['flow', 'partner2', 'customs_code', 'mode_of_supply', 'mode_of_transport', 'frequency'], outward: (d) => (d.flow === 'export' ? true : d.flow === 'import' ? false : null), aggregate: aggregateArea }),
    }),
    bis_bulk: Object.freeze({
        // The headline cut's constants (domestic banks, all sectors, instruments, maturities and currencies, claims,
        // amounts outstanding, quarterly) are dropped: the basis is what tells two rows of one pair and quarter apart.
        bank_consolidated_claims: Object.freeze({ kind: 'banking', metric: 'bank_consolidated_claims', measure: 'stock', direction: 'creditor-to-debtor', counterparty: 'counterparty', drop: ['bank_type', 'counterparty_sector', 'currency_type', 'frequency', 'instrument', 'measure', 'position', 'remaining_maturity'], outward: () => true, aggregate: aggregateArea }),
    }),
});

/** The flow rule of a staged values file (`statistics/<topic>/<scheme>/<dataset>/<metric>[.part-0002].csv`), or null. */
export function flowRuleOf(dataset, path) {
    const m = /^statistics\/[^/]+\/[^/]+\/([^/]+)\/([^/]+?)(?:\.part-\d{4})?\.csv$/.exec(String(path));
    return m && m[1] === dataset ? FLOW_RULES[dataset]?.[m[2]] ?? null : null;
}

/** The compact history of a dataset's flows of a rule's kind, a table of its index folder (statistics.js addFlowHistory). */
export const flowHistoryFileOf = (dataset, rule) => `${INDEX_MANIFEST.split('/').slice(0, -1).join('/')}/${dataset}-flows/${rule.kind}.csv`;

/** The flow file of a dataset's rule: `flows/<kind>/<dataset>.csv`. */
export const flowsFileOf = (dataset, rule) => flowFile(rule.kind, dataset);

/*
 * The derived panels (docs/statistics.md § importing the world-model, "the derived panels"). Their stages are jsonl of
 * their own shape, a record a unit and period that holds many numbers, so each has a mapping of its own: a record to
 * the rows of several files. A pair (an exporter and an importer, an origin and a destination county) is a flow row; a
 * metric of one unit and period is a values row; an id the panel names for its unit is an entity row once, and an
 * edge it names is a relation row. Every row is pinned to the panel's stage and record, then to the inputs it read.
 */

const pinOf = (i) => `${i.dataset}@${i.stage}@${i.version}`;
/** A panel input's pin: its record when it names one, else the SHA-256 of the record ids it read (the world-model's). */
function inputPin(e) {
    const i = e.input ?? {};
    if (!i.dataset || !i.version) return null;
    const one = e.record_id ?? (e.record_ids?.length === 1 ? e.record_ids[0] : null);
    return `${pinOf(i)}${one ? `#${one}` : e.record_ids_sha256 ? `#sha256:${e.record_ids_sha256}` : ''}`;
}
/** A panel row's evidence: the record's pin, then each input of `datasets` (every input when null) it names. */
function panelEvidence(r, stage, datasets = null) {
    const inputs = (r.evidence ?? []).filter((e) => !datasets || datasets.includes(e.input?.dataset)).map(inputPin).filter(Boolean);
    return [`${stagePin(stage)}#${r.id}`, ...inputs].join(' ');
}
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const monthsBefore = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCMonth(t.getUTCMonth() - n); return t.toISOString().slice(0, 10); };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** A values row of a panel, checked; → { kind, file, row } or { problem }. */
function panelValue(stage, ctx, metric, row) {
    const [topic, scheme] = DATASETS[stage.dataset];
    const full = {
        series: '', subject: '', period: '', valid_from: '', valid_to: '', value: '', unit: '', missing_reason: '', vintage: '', published_at: '', dimensions: '',
        source: ctx.source ?? '', evidence: '', observed_at: ctx.observedAt ?? '', reader: ctx.reader, ...row,
    };
    full.series = `${scheme}:${row.series}`;
    full.dimensions = json(row.dimensions);
    const problems = checkValue(full);
    return problems.length ? { problem: `${stage.dataset} ${metric}: ${problems[0]}` } : { kind: 'observation', file: `statistics/${topic}/${scheme}/${stage.dataset}/${slug(metric)}.csv`, row: full };
}

/** A flow row of a panel, checked; → { kind, file, row } or { problem }. */
function panelFlow(stage, ctx, row) {
    const full = { source: ctx.source ?? '', observed_at: ctx.observedAt ?? '', reader: ctx.reader, ...row, dimensions: json(row.dimensions) };
    const problems = checkFlow(full);
    return problems.length ? { problem: `${stage.dataset} ${row.metric}: ${problems[0]}` } : { kind: 'flow', file: flowFile(row.kind, stage.dataset), row: full };
}

/** An entity row, once a distinct id, label and attributes (`seen` holds what was written). */
function panelEntity(stage, ctx, seen, { id, label, type, attributes, record, evidence }) {
    const key = `entity\u0001${id}\u0001${label}\u0001${json(attributes)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ kind: 'entity', file: `records/${ENTITY_FOLDERS[type] ?? slug(type)}/${stage.dataset}.csv`, row: { id, label: label ?? '', type, attributes: json(attributes), record, evidence, source: ctx.source ?? '', observed_at: ctx.observedAt ?? '', reader: ctx.reader } }];
}

/** A relation row; `once` writes it once a distinct subject, predicate, object and value (an id the panel repeats each period). */
function panelRelation(stage, ctx, seen, { subject, object = '', predicate, value = '', valid_from = '', valid_to = '', attributes, record, evidence, once = false }) {
    if (once) {
        const key = `relation\u0001${predicate}\u0001${subject}\u0001${object}\u0001${value}`;
        if (seen.has(key)) return [];
        seen.add(key);
    }
    const folder = PREDICATE_FOLDERS[predicate] ?? slug(predicate.replace(/_/g, '-'));
    return [{ kind: 'assertion', file: `relations/${folder}/${stage.dataset}.csv`, row: { subject, object, kind: predicate, value: text(value), valid_from, valid_to, attributes: json(attributes), record, evidence, source: ctx.source ?? '', observed_at: ctx.observedAt ?? '', reader: ctx.reader } }];
}

/**
 * trade_panel: one record a nomenclature (HS1992, HS2017), exporter, importer and year, BACI's reconciled flow. Its
 * total is two flow rows of the pair and year, `trade_value` in USD (BACI's thousand USD × 1000, FOB) and
 * `trade_quantity` in t (the sum of the HS6 cells CEPII states a quantity for; none when it states none). BACI has one
 * value a direction, so the reporter is CEPII. Not read: the HS6 cells (about 360 million; `cepii_baci`'s own import
 * holds them), the importer's MFN tariff (WITS/TRAINS, no resale) and the gravity block (`cepii_gravity`'s own import).
 */
function tradePanelRows(r, stage, ctx) {
    const evidence = panelEvidence(r, stage, PANELS.trade_panel.reads), year = Number(r.year);
    if (!Number.isInteger(year)) return [{ problem: 'trade_panel: no year' }];
    const base = {
        from: r.exporter, to: r.importer, kind: 'trade', measure: 'flow', period: String(year), valid_from: `${year}-01-01`, valid_to: `${year + 1}-01-01`,
        direction: 'exporter-to-importer', reporter: 'cepii:baci', dimensions: { nomenclature: r.nomenclature, release: r.vintage?.release }, evidence,
    };
    const value = r.totals?.value_kusd;
    const out = [isNum(value) ? panelFlow(stage, ctx, { ...base, metric: 'trade_value', quantity: Math.round(value * 1000 * 1000) / 1000, unit: 'USD' }) : { problem: 'trade_panel trade_value: no total value' }];
    const q = (r.columns ?? []).indexOf('quantity_t');
    const tons = q < 0 ? [] : (r.cells ?? []).map((c) => c[q]).filter(isNum);
    if (tons.length) out.push(panelFlow(stage, ctx, { ...base, metric: 'trade_quantity', quantity: Math.round(tons.reduce((a, b) => a + b, 0) * 1000) / 1000, unit: 't' }));
    return out;
}

/** firm_panel's financial values, by name: their kind (an instant, or a duration of n quarters) is the panel's. */
function firmFacts(r) {
    const facts = [];
    for (const [metric, vintages] of Object.entries(r.instants ?? {})) for (const f of vintages ?? []) facts.push({ metric, quarters: 0, f });
    for (const [metric, byQ] of Object.entries(r.durations ?? {})) for (const [q, vintages] of Object.entries(byQ ?? {})) for (const f of vintages ?? []) facts.push({ metric, quarters: Number(q), f });
    return facts;
}

/**
 * firm_panel: one record a CIK and fiscal period end. Each filed vintage of each value is a values row
 * (`firm-panel:<metric>` for an instant, at the period end or the cover's `as_of`; `firm-panel:<metric>.<n>q` for a
 * duration of n quarters, ending at the period end), its filing date the vintage, pinned to the SEC record it was read
 * from. The 13F aggregate of the quarter is `firm-panel:institutional_ownership.<value>`; the firm is an entity row and
 * its LEI an edge to GLEIF's `lei:` once. `federal_contracts` is never linked (the panel says why) and is not read.
 */
function firmPanelRows(r, stage, ctx, seen) {
    const subject = r.unit, end = day(r.period_end), out = [];
    if (!subject || !end) return [{ problem: 'firm_panel: no unit or period_end' }];
    const head = `${stagePin(stage)}#${r.id}`, inputs = new Map((r.evidence ?? []).map((e) => [e.input?.dataset, e.input]));
    const at = { fiscal_year: r.fiscal_year, fiscal_period: r.fiscal_period };
    for (const { metric, quarters, f } of firmFacts(r)) {
        const input = inputs.get(f.source), from = quarters ? monthsBefore(nextDay(end), quarters * 3) : day(f.as_of) || end;
        out.push(panelValue(stage, ctx, metric, {
            series: quarters ? `${metric}.${quarters}q` : metric, subject, period: quarters ? `${end}/P${quarters * 3}M` : from, valid_from: from, valid_to: quarters ? nextDay(end) : '',
            value: isNum(f.value) ? f.value : '', unit: f.unit ?? '', vintage: text(f.available_at), published_at: text(f.available_at),
            dimensions: { ...at, accession: f.accession, form: f.form, concept: f.concept, revision: f.revision, confirmations: f.confirmations },
            evidence: [head, input && f.record_id ? `${pinOf(input)}#${f.record_id}` : null].filter(Boolean).join(' '),
        }));
    }
    const own = r.institutional_ownership;
    if (own) {
        const units = { shares: 'shares', value_usd: 'USD', managers: '{manager}', filings: '{filing}' };
        const ownIn = (r.evidence ?? []).find((e) => e.input?.dataset === stage.dataset && e.input?.stage === 'ownership')?.input;
        for (const [k, unit] of Object.entries(units)) if (isNum(own[k])) out.push(panelValue(stage, ctx, 'institutional_ownership', {
            series: `institutional_ownership.${k}`, subject, period: own.quarter_end, valid_from: day(own.quarter_end), value: own[k], unit, vintage: text(own.available_at), published_at: text(own.available_at),
            dimensions: { alignment: own.alignment, rule: own.rule, due_date: own.due_date }, evidence: [head, ownIn && own.record_id ? `${pinOf(ownIn)}#${own.record_id}` : null].filter(Boolean).join(' '),
        }));
    }
    out.push(...panelEntity(stage, ctx, seen, { id: subject, label: r.label, type: 'company', attributes: { sic: r.sic ?? undefined, cik: r.cik }, record: r.id, evidence: head }));
    if (r.lei?.lei) out.push(...panelRelation(stage, ctx, seen, { subject, object: `lei:${r.lei.lei}`, predicate: 'has_lei', valid_from: text(r.lei.available_at), attributes: { bases: r.lei.bases, rule: r.lei.rule }, record: r.id, evidence: head, once: true }));
    return out;
}

/**
 * county_panel: its records are already observations and assertions (the embedding layer's, evidence_jsonl in a jsonl
 * file), so each maps as a dataset's record does (mapRecord), except the IRS migration edges: an assertion with a
 * `weight` of people is a flow, from the origin county to the destination over the IRS's two filing years.
 */
function countyPanelRows(r, stage, ctx) {
    if (r.kind === 'assertion' && r.predicate === 'migration_flow') {
        if (r.attributes?.unit !== 'people') return [{ problem: `county_panel migration_flow: a weight in ${JSON.stringify(r.attributes?.unit ?? '')}, not people` }];
        return [panelFlow(stage, { ...ctx, observedAt: r.observed_at ?? ctx.observedAt }, {
            from: r.subject, to: r.object, kind: 'migration', metric: 'migration_individuals', measure: 'flow', quantity: r.weight, unit: '{person}',
            period: `${day(r.valid_from)}/${day(r.valid_to)}`, valid_from: day(r.valid_from), valid_to: day(r.valid_to), direction: 'origin-to-destination', reporter: 'agency:irs-soi',
            // The dimensions are part of an edge's key: the IRS's release date (`available_at`) of each period is not one.
            evidence: evidenceOf(r, stage),
        })];
    }
    return [mapRecord(r, stage, ctx)];
}

/**
 * influence_panel's blocks of numbers: the unit of a leaf (by its name), and the inputs a block is read from, so a row
 * pins those inputs and not every input of the record (FEC's committee files, its itemized contributions, Voteview,
 * the panel's own bills stage that joins LDA's filings to bills).
 */
const FEC = ['fec', 'fec_candidates'], ITEMIZED = ['fec_individual_contributions', 'fec_individual_contributions_2022', 'fec_individual_contributions_2024'];
const INFLUENCE_BLOCKS = Object.freeze({
    receipts_by_source: { unit: () => 'USD', inputs: FEC },
    committee_contributions: { unit: (k) => (k === 'giving_committees' ? '{committee}' : 'USD'), inputs: FEC },
    individual_itemized: { unit: () => 'USD', inputs: ITEMIZED },
    ideal_points: { unit: () => '1', inputs: ['voteview_rollcalls'] },
    roll_calls: { unit: (k) => (k === 'party_line_defection_rate' ? '1' : '{roll_call}'), inputs: ['voteview_rollcalls'] },
    sponsorship: { unit: () => '{bill}', inputs: ['influence_panel', 'govinfo_billstatus', 'congress_gov_api'] },
    lobbying_on_linked_bills: { unit: (k) => (k.endsWith('attributed_usd') ? 'USD' : k.endsWith('clients') ? '{client}' : k.endsWith('filings') ? '{filing}' : '{registrant}'), inputs: ['influence_panel', 'lda_lobbying'] },
});
/**
 * The number leaves of a block as [path, value], and its short text leaves (a coverage date, an attribution rule) as
 * dimensions; a long one (a roll call's definition, an occupation proxy's basis) is the panel's, pinned by the record.
 */
function leaves(block, path = '') {
    const nums = [], texts = {};
    for (const [k, v] of Object.entries(block ?? {})) {
        const p = path ? `${path}.${k}` : k;
        if (isNum(v)) nums.push([p, v]);
        else if (typeof v === 'string' && !path && v.length <= 60) texts[k] = v;
        else if (v && typeof v === 'object' && !Array.isArray(v)) nums.push(...leaves(v, p).nums);
    }
    return { nums, texts };
}

/**
 * influence_panel: one record a member of Congress (bioguide), Congress and chamber. Each number of its blocks is a
 * values row `influence-panel:<block>.<path>` over the Congress's two years (receipts by source, committee
 * contributions by committee type and interest-group category, itemized individual contributions by size band and
 * occupation proxy, ideal points, roll calls, sponsorship, lobbying on the member's bills). Its edges: the cycle's
 * principal campaign committee, the FEC candidate ids, the committee assignments and each bill lobbying named (by the
 * member's role in it); the ICPSR id is an asserted same-as. No contribution names its giver here, so nothing is a flow.
 */
function influencePanelRows(r, stage, ctx, seen) {
    const subject = r.unit, from = day(r.period_start), to = day(r.period_end), out = [];
    if (!subject || !from) return [{ problem: 'influence_panel: no unit or period_start' }];
    const record = r.id, at = { congress: r.congress, chamber: r.chamber, cycle: r.cycle }, pin = (inputs) => panelEvidence(r, stage, inputs);
    for (const [block, { unit, inputs }] of Object.entries(INFLUENCE_BLOCKS)) {
        if (!r[block]) continue;
        const { nums, texts } = leaves(r[block]), evidence = pin(inputs);
        for (const [path, value] of nums) out.push(panelValue(stage, ctx, block, {
            series: `${block}.${path}`, subject, period: `${r.congress}`, valid_from: from, valid_to: to && to > from ? to : '', value, unit: unit(path),
            dimensions: { ...at, ...texts, period_complete: r.period_complete }, evidence,
        }));
    }
    out.push(...panelEntity(stage, ctx, seen, { id: subject, label: r.label, type: 'person', attributes: {}, record, evidence: `${stagePin(stage)}#${r.id}` }));
    const span = { valid_from: from, valid_to: to, record }, people = pin(['congress_people']), fec = pin(FEC);
    out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: people, subject, predicate: 'party', value: r.party ?? '', attributes: { ...at, party_codes: r.party_codes, state: r.state, district_code: r.district_code } }));
    for (const c of r.identity?.principal_committees_in_cycle ?? []) out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: fec, subject, object: c, predicate: 'principal_committee', attributes: at }));
    for (const c of r.identity?.fec_candidate_ids_for_chamber ?? []) out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: pin(['congress_people', ...FEC]), subject, object: c, predicate: 'fec_candidate', attributes: { chamber: r.chamber }, once: true }));
    for (const id of r.identity?.icpsr ?? []) out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: pin(['congress_people', 'voteview_rollcalls']), subject, object: id, predicate: 'same_as', attributes: { published_by: r.identity.icpsr_bioguide_published_by }, once: true }));
    for (const a of r.committee_assignments?.assignments ?? []) out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: people, valid_from: day(r.committee_assignments.as_of) || from, subject, object: a.committee, predicate: 'committee_assignment', attributes: { rank: a.rank, side: a.side, title: a.title ?? undefined } }));
    const lob = r.lobbying_on_linked_bills, bills = pin(['influence_panel']);
    // `any` is the union of the roles: its bills are the others'. The link's basis is the panel's (docs/statistics.md).
    for (const role of ['sponsored', 'cosponsored', 'voted']) for (const bill of lob?.[role]?.bills ?? []) out.push(...panelRelation(stage, ctx, seen, { ...span, evidence: bills, subject, object: bill, predicate: 'lobbied_linked_bill', attributes: { role } }));
    return out;
}

/**
 * The derived panels the import maps, each with its mapping (a record → its rows) and, where it reads only some of the
 * inputs the panel was built on, those inputs: the panel's rights are theirs (rightsOf). trade_panel reads BACI only
 * (Etalab 2.0), so its WITS/TRAINS tariffs (no resale) and the concordances (publisher terms) stay out of it.
 */
export const PANELS = Object.freeze({
    trade_panel: Object.freeze({ reads: Object.freeze(['cepii_baci', 'cepii_baci_hs92']), map: tradePanelRows }),
    firm_panel: Object.freeze({ reads: null, map: firmPanelRows }),
    county_panel: Object.freeze({ reads: null, map: countyPanelRows }),
    influence_panel: Object.freeze({ reads: null, map: influencePanelRows }),
});

/**
 * One record as its rows: a panel's by its mapping (`seen`, a Set, keeps an entity or an id written once), any other
 * dataset's by mapRecord. → [{ kind, file, row } | { problem }].
 */
export function mapRows(r, stage, ctx, seen = new Set()) {
    const panel = PANELS[stage.dataset];
    return panel ? panel.map(r, stage, ctx, seen) : [mapRecord(r, stage, ctx)];
}

/** The compact history of a panel's flows of a kind: a table of its own index folder (statistics.js addFlowHistory). */
export const panelFlowHistoryOf = (dataset, kind) => `${INDEX_MANIFEST.split('/').slice(0, -1).join('/')}/${dataset}/flow-history/${kind}.csv`;
