/**
 * The world events' mappers (docs/world-events.md § the mappers): a structured record that one of CommandAGI's monitors
 * wrote (a court's opinion, a bill's action, a register entry, a sanction listing, an 8-K, a halt, an FDA approval, a
 * UCDP event) becomes a `world.event` by a program that reads its fields by their grammar, with no model. These are
 * machine records, not people's words (AGENTS.md § code): a title is a template over the record's fields.
 *
 * `mapRecord(record, { monitor })` gives the events of one record (most give one; an 8-K gives one for each item it
 * reports), each without its derived fields (coverage, salience, terms, visibility: `withDerived`), or null when the
 * record is not an event. `mapRecords(items)` maps a reader's items and makes one event of each key, its sources
 * joined (`combineMapped`): UCDP's events of one conflict and day are one event, and a bill's votes of one day are one.
 * A ranking (`attention.ranking`) is a series: `trendCrossings` makes its events from one monitor's reads (a daily
 * list against the day before; an hourly feed against its whole day before), and `mapRecords` calls it on the window's
 * rankings.
 *
 * Rules every mapper keeps:
 *   - a record the reader read more than `RECENT_DAYS` (UCDP: `UCDP_RECENT_DAYS`) after it happened is history, not
 *     news, and maps to nothing: a monitor's first read lists the whole of a register (an FDA sponsor's approvals since
 *     2022, an EU listing of 2003);
 *   - a sanctions list's read of more than `FULL_LIST` entries is a first read of the whole list, not designations
 *     (`mapRecords` leaves it out);
 *   - a person is named only as a public office-holder (docs/compliance.md § world events, WE-1): a case's name, a
 *     listed individual's name and a recalled product's words never reach a title, because a program cannot tell a
 *     private person from a public one by them;
 *   - provenance `{ source: mapper:<family>, via: program, reader: MAPPER_READER, extractedAt }`, where extractedAt is
 *     the time the source record was read, so mapping the same record again makes the same bytes and the fold skips it.
 *
 * Pure: no clock, no I/O.
 */
import { BLOCS, eventKeyOf, EVENT_CLASS } from './world-events.js';
import { COUNTRIES, countryName } from './countries.js';
import { isoOfCountryName } from './sources/news-codes.js';
import { fnv32 } from './sources/text.js';
import { iso31662OfGdeltAdm1 } from './sources/fips-adm1.js';
import { SUBDIVISION_POINTS } from './places.js';

export const MAPPER_READER = 'program:api-worker world-event mappers';
/**
 * The monitors whose events are crossings of a series, not single records: an event needs the ranking's reads before.
 * The hourly pass reads each one's log SERIES_LOOKBACK_MS[root] further back than its window, so a window holds what a
 * read is judged against: an hourly feed's whole day before (a day, and two hours so the read a day before a late read
 * is in it), or a daily list's read before (Wikipedia's lists reach the log up to three days apart).
 */
export const SERIES_ROOTS = Object.freeze(['attention/bluesky', 'attention/google-trends', 'attention/wikipedia']);
export const SERIES_LOOKBACK_MS = Object.freeze({ 'attention/bluesky': 26 * 3_600_000, 'attention/google-trends': 26 * 3_600_000, 'attention/wikipedia': 3 * 86_400_000 });
/** How far before its window the hourly pass reads a monitor's log (0: not a series). */
export const seriesLookbackMs = monitor => SERIES_LOOKBACK_MS[SERIES_ROOTS.find(root => String(monitor ?? '').startsWith(`${root}/`))] ?? 0;
/** The folders of user-commandagi whose scripts' records are mapped (each script file under them that has a run). */
export const MAPPED_ROOTS = Object.freeze([...SERIES_ROOTS, 'government', 'geopolitics/conflicts', 'markets/halts', 'entities/corporations', 'entities/central-banks', 'entities/offices', 'health', 'culture', 'news/countries']);
/** A record read this many days after it happened is history (UCDP publishes a month's events weeks after it ends). */
export const RECENT_DAYS = 30;
export const UCDP_RECENT_DAYS = 90;
/** More entries than this in one read of a sanctions list is the first read of the whole list. */
export const FULL_LIST = 200;

const DAY_MS = 86_400_000;
const ISO2_TO_ISO3 = Object.freeze(Object.fromEntries(Object.entries(COUNTRIES).map(([a3, [a2]]) => [a2, a3])));
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = v => typeof v === 'string' && v.trim() !== '';
const clip = (s, n = 200) => (String(s).length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s));
/** A slug of a-z, 0-9 and - (an id the key and an `org:` actor may hold). */
const slug = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** An ISO time of a day or a time (a day is its midnight in UTC), or null. */
function isoTime(v) {
    const s = String(v ?? '').trim();
    if (DAY.test(s)) return `${s}T00:00:00.000Z`;
    const t = Date.parse(s);
    return s && Number.isFinite(t) ? new Date(t).toISOString() : null;
}
const isoDay = v => (DAY.test(String(v ?? '')) ? String(v) : isoTime(v)?.slice(0, 10) ?? null);
/** The words of a slug ("federal-trade-commission" → "Federal Trade Commission"). */
const SMALL = new Set(['of', 'the', 'and', 'for', 'on', 'in', 'to', 'a', 'an']);
const words = s => String(s).split('-').filter(Boolean).map((w, i) => (i > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
const country = iso3 => ({ id: `iso3:${iso3}`, label: countryName(iso3) });
const iso3Of2 = a2 => ISO2_TO_ISO3[String(a2 ?? '').toUpperCase()] ?? null;
const placeOf2 = a2 => (iso3Of2(a2) ? country(iso3Of2(a2)) : null);
const uniqPlaces = list => [...new Map(list.filter(Boolean).map(p => [p.id, p])).values()];
const USA = { scope: 'national', region: 'iso3:USA' };
const US_STATE = { id: 'iso3:USA', role: 'state', label: 'United States' };

/** The time a record was read (its fetch), else its own time: the event's extractedAt. */
const readAt = r => isoTime(r?.provenance?.fetchedAt) ?? isoTime(r?.at);
/** The URL a source cites: the record's own page where it has one, else the read's (with its secrets written as names). */
const urlOf = (r, own) => [own, r?.provenance?.url].find(u => /^https?:\/\/\S+$/.test(String(u ?? ''))) ?? null;
/** A first report on or after the day it happened: the record's publication time, else its read. */
function reportedOf(published, occurredDay, r) {
    const t = isoTime(published);
    if (t && t.slice(0, 10) >= occurredDay) return t;
    const read = readAt(r);
    return read && read.slice(0, 10) >= occurredDay ? read : `${occurredDay}T00:00:00.000Z`;
}
/** Whether a record was read so long after it happened that it is history. */
function history(r, occurredDay, days = RECENT_DAYS) {
    const read = readAt(r);
    return !!read && Date.parse(`${read.slice(0, 10)}T00:00:00Z`) - Date.parse(`${occurredDay}T00:00:00Z`) > days * DAY_MS;
}

/**
 * One event of a record: its key from day, domain, kind and slug; one source, the record; the provenance of the mapper.
 * → the event, or null when the record lacks what a source needs (a URL, a monitor, its terms) or is history.
 */
function event(r, ctx, e) {
    const occurredDay = String(e.occurredAt ?? '').slice(0, 10);
    const monitor = ctx?.monitor ?? r?.monitor;
    const url = urlOf(r, e.url);
    if (!DAY.test(occurredDay) || !url || !text(monitor) || !Array.isArray(r?.terms) || !r.terms.length || !text(r?.key)) return null;
    if (history(r, occurredDay, e.recentDays)) return null;
    const s = slug(e.slug);
    if (!s) return null;
    const key = eventKeyOf({ day: occurredDay, domain: e.domain, kind: e.kind, slug: s });
    const data = {
        scope: e.scope, reach: e.reach, region: e.region, ...(e.country ? { country: e.country } : {}),
        domain: e.domain, kind: e.kind, status: e.status,
        actors: e.actors.filter(a => a && text(a.label)), places: uniqPlaces(e.places ?? []).filter(p => text(p.label)),
        occurredAt: e.occurredAt, reportedAt: reportedOf(e.published, occurredDay, r),
        confidence: e.confidence ?? 0.95, confidenceWhy: e.confidenceWhy,
        ...(e.court ? { court: e.court } : {}), ...(e.citation ? { citation: e.citation } : {}),
        ...(e.data ?? {}),
        narratives: [], series: [],
    };
    return {
        key, about: key, class: EVENT_CLASS, at: occurredDay, title: clip(e.title, 240), data,
        sources: [{ kind: e.sourceKind, class: r.class, url, monitor, key: r.key, terms: [...r.terms], ...(e.source ?? {}) }],
        provenance: { source: `mapper:${e.family}`, via: 'program', reader: MAPPER_READER, extractedAt: readAt(r) },
    };
}

// ── courts (CourtListener) ────────────────────────────────────────────────────────────────────────────────────────

const CIRCUITS = Object.fromEntries([...Array.from({ length: 11 }, (_, i) => i + 1)].map(n => [`ca${n}`, `the Court of Appeals for the ${['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh'][n - 1]} Circuit`]));
/** The courts the monitors read (government/us/courts/*): their names, whether they are appellate, and where they act. */
export const COURTS = Object.freeze({
    scotus: { label: 'the Supreme Court of the United States', appellate: true, ...USA },
    ...Object.fromEntries(Object.entries(CIRCUITS).map(([id, label]) => [id, { label, appellate: true, ...USA }])),
    cadc: { label: 'the Court of Appeals for the D.C. Circuit', appellate: true, ...USA },
    cafc: { label: 'the Court of Appeals for the Federal Circuit', appellate: true, ...USA },
    delch: { label: 'the Delaware Court of Chancery', appellate: false, scope: 'local', region: 'iso3166-2:US-DE', country: 'iso3:USA' },
});
const COURT_WHY = 'the court\'s own record, as CourtListener lists it';
const capital = s => s[0].toUpperCase() + s.slice(1);

function courtOpinion(r, ctx) {
    const d = r.data ?? {}, court = COURTS[d.court];
    if (!court || !DAY.test(String(d.filed ?? ''))) return null;
    const precedent = court.appellate && d.status === 'Published';
    const citation = (d.citations ?? []).find(text);
    return event(r, ctx, {
        family: 'courtlistener', domain: 'legal', kind: precedent ? 'precedent' : 'ruling', status: 'occurred',
        slug: `${d.court}-cluster-${d.cluster}`, occurredAt: d.filed, published: d.filed,
        title: `${capital(court.label)} decided case ${d.docketNumber ?? d.cluster}${precedent ? ' in a published opinion' : ''}`,
        scope: court.scope, region: court.region, country: court.country, reach: 'national',
        actors: [{ id: `court:${d.court}`, role: 'court', label: capital(court.label.replace(/^the /, '')) }], places: [court.region.startsWith('iso3:') ? country(court.region.slice(5)) : { id: court.region, label: 'Delaware' }],
        court: `court:${d.court}`, citation, url: d.url, sourceKind: 'docket', confidenceWhy: COURT_WHY,
    });
}

function courtDocket(r, ctx) {
    const d = r.data ?? {}, court = COURTS[d.court];
    if (!court || !DAY.test(String(d.filed ?? ''))) return null;
    // A docket is a record when CourtListener lists it as filed since the last read: a new case. A touch of an old
    // docket (filed long before its read) is history; its decision arrives as the court's opinion.
    return event(r, ctx, {
        family: 'courtlistener', domain: 'legal', kind: 'docket-filing', status: 'occurred',
        slug: `${d.court}-docket-${d.docket}`, occurredAt: d.filed, published: d.filed,
        title: `A case was docketed in ${court.label} (${d.docketNumber ?? d.docket})`,
        scope: court.scope, region: court.region, country: court.country, reach: 'national',
        actors: [{ id: `court:${d.court}`, role: 'court', label: capital(court.label.replace(/^the /, '')) }], places: [court.region.startsWith('iso3:') ? country(court.region.slice(5)) : { id: court.region, label: 'Delaware' }],
        court: `court:${d.court}`, url: d.url, sourceKind: 'docket', confidenceWhy: COURT_WHY,
    });
}

// ── Congress ──────────────────────────────────────────────────────────────────────────────────────────────────────

const BILL_TYPES = Object.freeze({ hr: ['H.R.', 'house-bill'], s: ['S.', 'senate-bill'], hres: ['H.Res.', 'house-resolution'], sres: ['S.Res.', 'senate-resolution'], hjres: ['H.J.Res.', 'house-joint-resolution'], sjres: ['S.J.Res.', 'senate-joint-resolution'], hconres: ['H.Con.Res.', 'house-concurrent-resolution'], sconres: ['S.Con.Res.', 'senate-concurrent-resolution'] });
/** A bill's id (`119-hr-1`) as its words and its page on congress.gov. */
function billOf(id) {
    const m = /^(\d+)-([a-z]+)-(\d+)$/.exec(String(id ?? ''));
    const t = m && BILL_TYPES[m[2]];
    return t ? { id, name: `${t[0]} ${m[3]} of the ${m[1]}th Congress`, url: `https://www.congress.gov/bill/${m[1]}th-congress/${t[1]}/${m[3]}` } : null;
}
const CONGRESS = { id: 'org:us-congress', role: 'legislature', label: 'United States Congress' };
const HOUSE = { id: 'org:us-house', role: 'chamber', label: 'United States House of Representatives' };
const SENATE = { id: 'org:us-senate', role: 'chamber', label: 'United States Senate' };
/**
 * The bill actions that are events, by the Library of Congress's action type and code: a law (`BecameLaw`), a veto, and
 * the passage of a chamber (8000, 17000). A referral, a committee's step, a calendar and a presentation are routine.
 */
function actionStep(d) {
    if (d.type === 'BecameLaw') return { status: 'in-effect', step: 'law', says: 'became law', chamber: CONGRESS };
    if (d.type === 'Veto') return { status: 'rescinded', step: 'vetoed', says: 'was vetoed', chamber: CONGRESS };
    if (d.code === '8000') return { status: 'announced', step: 'passed-house', says: 'passed the House', chamber: HOUSE };
    if (d.code === '17000') return { status: 'announced', step: 'passed-senate', says: 'passed the Senate', chamber: SENATE };
    return null;
}
const CONGRESS_WHY = 'Congress\'s own record, as congress.gov lists it';

function billAction(r, ctx) {
    const d = r.data ?? {}, bill = billOf(d.bill), step = actionStep(d);
    if (!bill || !step || !DAY.test(String(d.date ?? ''))) return null;
    return event(r, ctx, {
        family: 'congress', domain: 'politics', kind: 'legislation', status: step.status,
        slug: `us-${bill.id}-${step.step}`, occurredAt: d.date, published: d.date,
        title: `${bill.name} ${step.says}`, ...USA, reach: 'national',
        actors: [step.chamber, US_STATE], places: [country('USA')], url: bill.url, sourceKind: 'legislature-record', confidenceWhy: CONGRESS_WHY,
    });
}

function houseVote(r, ctx) {
    const d = r.data ?? {};
    const [type, number] = String(d.bill ?? '').toLowerCase().split(' ');
    const bill = billOf(`${d.congress}-${type}-${number}`);
    const day = String(d.startDate ?? '').slice(0, 10);
    if (!bill || !DAY.test(day) || !['Passed', 'Agreed to'].includes(d.result)) return null;
    return event(r, ctx, {
        family: 'congress', domain: 'politics', kind: 'legislation', status: 'announced',
        slug: `us-${bill.id}-passed-house`, occurredAt: day, published: d.startDate,
        title: `${bill.name} passed the House`, ...USA, reach: 'national',
        actors: [HOUSE, US_STATE], places: [country('USA')], url: d.source ?? bill.url, sourceKind: 'legislature-record', confidenceWhy: CONGRESS_WHY,
    });
}

// ── other legislatures, the EU's Official Journal ─────────────────────────────────────────────────────────────────

const LEGISLATURES = Object.freeze({
    GB: { iso3: 'GBR', name: 'the UK Parliament', actor: { id: 'org:uk-parliament', label: 'UK Parliament' } },
    CA: { iso3: 'CAN', name: 'the Parliament of Canada', actor: { id: 'org:parliament-of-canada', label: 'Parliament of Canada' } },
});
const EU = { id: 'bloc:eu', role: 'bloc', label: BLOCS.eu.title };
const EU_SCOPE = { scope: 'regional', region: 'bloc:eu' };

function legislatureBill(r, ctx) {
    const d = r.data ?? {}, leg = LEGISLATURES[d.legislature];
    // The adapters write a bill's end as its status: `act` (royal assent), `withdrawn` or `defeated`. A stage on the way is routine.
    const status = d.status === 'act' ? 'in-effect' : ['withdrawn', 'defeated'].includes(d.status) ? 'rescinded' : null;
    const day = isoDay(r.at);
    if (!leg || !status || !day) return null;
    return event(r, ctx, {
        family: 'legislatures', domain: 'politics', kind: 'legislation', status,
        slug: `${d.legislature}-bill-${d.id}-${d.status}`, occurredAt: day, published: r.at,
        title: `${d.number ? `${d.number} ` : ''}${clip(d.title, 160)} ${d.status === 'act' ? 'received royal assent' : `was ${d.status}`} (${leg.name})`,
        scope: 'national', region: `iso3:${leg.iso3}`, reach: 'national',
        actors: [{ ...leg.actor, role: 'legislature' }], places: [country(leg.iso3)], url: d.url, sourceKind: 'legislature-record',
        confidenceWhy: `${capital(leg.name)}'s own record of the bill`,
    });
}

function europarlText(r, ctx) {
    const d = r.data ?? {};
    // A text with a procedure number is the Parliament's position in a procedure with the Council: adopted, not yet law.
    if (d.legislature !== 'EU' || !text(d.procedure) || !DAY.test(String(d.date ?? ''))) return null;
    return event(r, ctx, {
        family: 'legislatures', domain: 'politics', kind: 'legislation', status: 'announced',
        slug: `ep-${d.id}`, occurredAt: d.date, published: d.date,
        title: `The European Parliament adopted its text on ${clip(d.title, 180)} (${d.reference})`, ...EU_SCOPE, reach: 'regional',
        actors: [{ id: 'org:european-parliament', role: 'legislature', label: 'European Parliament' }, EU], places: [], url: d.url,
        sourceKind: 'legislature-record', confidenceWhy: 'the European Parliament\'s own record of its adopted texts',
    });
}

// ── US state legislatures (Open States) ──────────────────────────────────────────────────────────────────────────

/**
 * The step of an Open States action, by its classification list (Open States' closed vocabulary): a governor's
 * signature or veto, a bill that became law, a chamber's passage or failure. Every other action (a reading, a referral,
 * a committee's vote, an amendment) is routine.
 */
function stateStep(a, signed) {
    const c = a.classification;
    if (c.includes('executive-veto')) return { status: 'rescinded', step: 'vetoed', says: 'was vetoed by the governor', executive: true };
    if (c.includes('executive-signature')) return { status: 'in-effect', step: 'law', says: 'was signed by the governor', executive: true };
    // A bill the governor signed became law by that signature: its `became-law` (chaptered) is the same happening.
    if (c.includes('became-law') && !signed) return { status: 'in-effect', step: 'law', says: 'became law', executive: false };
    if (!['upper', 'lower'].includes(a.chamber)) return null;
    if (c.includes('passage')) return { status: 'announced', step: `passed-${a.chamber}`, says: `passed the ${a.body ?? (a.chamber === 'upper' ? 'Senate' : 'House')}`, chamber: true };
    if (c.includes('failure')) return { status: 'rescinded', step: `failed-${a.chamber}`, says: `failed in the ${a.body ?? (a.chamber === 'upper' ? 'Senate' : 'House')}`, chamber: true };
    return null;
}
const STATE_KINDS = new Set(['bill', 'constitutional amendment']);

/** A state bill's events: each closed step of its actions, a chamber's first passage only (a later one is a concurrence). */
function stateBill(r, ctx) {
    const d = r.data ?? {};
    const m = /^US-([A-Z]{2})$/.exec(String(d.legislature ?? ''));
    if (!m || !text(d.state) || !text(d.number) || !Array.isArray(d.actions) || !(d.kinds ?? []).some(k => STATE_KINDS.has(k))) return null;
    const code = m[1], lower = code.toLowerCase(), region = `iso3166-2:US-${code}`;
    const read = String(readAt(r) ?? '').slice(0, 10);
    const signed = d.actions.some(a => a.classification?.includes('executive-signature'));
    const state = { id: `ocd-division:country:us/state:${lower}`, role: 'state', label: d.state };
    const seen = new Set(), out = [];
    for (const a of d.actions) {
        if (!DAY.test(String(a?.date ?? '')) || !Array.isArray(a.classification) || a.date > read) continue;
        const step = stateStep(a, signed);
        if (!step || seen.has(step.step)) continue;
        seen.add(step.step);
        const actor = step.executive ? { id: `org:us-${lower}-governor`, role: 'executive', label: `Governor of ${d.state}` }
            : step.chamber ? { id: `org:us-${lower}-${a.chamber}`, role: 'chamber', label: `${d.state} ${a.body ?? a.chamber}` }
            : { id: `org:us-${lower}-legislature`, role: 'legislature', label: `${d.state} Legislature` };
        out.push(event(r, ctx, {
            family: 'openstates', domain: 'politics', kind: 'legislation', status: step.status,
            slug: `us-${lower}-${d.session ?? ''}-${d.number}-${step.step}`, occurredAt: a.date, published: a.date,
            title: `${d.state} ${d.number} ${step.says}: ${clip(d.title, 160)}`,
            scope: 'local', region, country: 'iso3:USA', reach: 'local',
            actors: [actor, state], places: [{ id: region, label: d.state }, country('USA')], url: d.url, sourceKind: 'legislature-record',
            confidenceWhy: 'the legislature\'s own record of the bill, as Open States classifies its actions',
        }));
    }
    return out.filter(Boolean);
}

// ── courts outside the US (Find Case Law, CELLAR, HUDOC) ─────────────────────────────────────────────────────────

const GBR = { scope: 'national', region: 'iso3:GBR' };
/**
 * The courts of `court.judgment` (docs/world-events.md § the mappers): their names, whether a judgment of theirs binds
 * later cases (`precedent`: every judgment of a top court; `byCode`: only one its own codes mark), and where it acts.
 * The ECtHR acts in the respondent state, so its region is that state's.
 */
export const WORLD_COURTS = Object.freeze({
    uksc: { label: 'the UK Supreme Court', precedent: true, ...GBR },
    ukpc: { label: 'the Judicial Committee of the Privy Council', precedent: true, ...GBR },
    'ewca-civ': { label: 'the Court of Appeal of England and Wales (Civil Division)', precedent: true, ...GBR },
    'ewca-crim': { label: 'the Court of Appeal of England and Wales (Criminal Division)', precedent: true, ...GBR },
    cjeu: { label: 'the Court of Justice of the European Union', precedent: true, ...EU_SCOPE },
    'eu-general-court': { label: 'the General Court of the European Union', precedent: false, ...EU_SCOPE },
    // A Grand Chamber judgment, or one HUDOC marks a key case (importance 1), is the court's case law; the rest apply it.
    echr: { label: 'the European Court of Human Rights', byCode: d => d.formation === 'GRANDCHAMBER' || d.importance === '1', respondent: true },
});
/** The CJEU's formations whose judgments are its case law over the chambers': the Grand Chamber and the full court. */
const CJEU_PLENARY = new Set(['CHAMB_GD_C', 'FULL_COURT_C', 'CHAMB_GD_T']);
const JUDGMENT_WHY = 'the court\'s own record of its judgment, as its publisher lists it';

function courtJudgment(r, ctx) {
    const d = r.data ?? {}, court = WORLD_COURTS[d.court];
    if (!court || !DAY.test(String(d.delivered ?? ''))) return null;
    const states = (d.countries ?? []).filter(c => COUNTRIES[c]);
    let where = court;
    if (court.respondent) {
        if (!states.length) return null;
        where = { scope: 'national', region: `iso3:${states[0]}` };
    }
    const precedent = court.byCode ? court.byCode(d) : court.precedent || CJEU_PLENARY.has(d.formation);
    const against = court.respondent ? ` against ${states.map(countryName).join(' and ')}` : '';
    const grand = d.formation === 'GRANDCHAMBER' || d.formation === 'CHAMB_GD_C' ? 'a Grand Chamber judgment' : 'judgment';
    return event(r, ctx, {
        family: 'world-courts', domain: 'legal', kind: precedent ? 'precedent' : 'ruling', status: 'occurred',
        slug: `${d.court}-${r.key.split(':').slice(1).join('-')}`, occurredAt: d.delivered, published: d.delivered,
        title: `${capital(court.label)} gave ${grand}${against}${d.citation ? ` (${d.citation})` : ''}`,
        scope: where.scope, region: where.region, reach: where.scope === 'regional' ? 'regional' : 'national',
        actors: [{ id: `court:${d.court}`, role: 'court', label: capital(court.label.replace(/^the /, '')) }, ...states.slice(0, 5).map(c => (court.respondent ? { ...country(c), role: 'respondent state' } : null))],
        places: [where.region.startsWith('iso3:') ? country(where.region.slice(5)) : null, ...states.map(country)],
        court: `court:${d.court}`, citation: d.citation ?? undefined, url: d.url, sourceKind: 'docket', confidenceWhy: JUDGMENT_WHY,
    });
}

/** The Official Journal's act types: a regulation or directive is legislation; an implementing, delegated act or a decision is a rule. */
const OJ_TYPES = Object.freeze({
    REG: ['politics', 'legislation'], DIR: ['politics', 'legislation'],
    REG_IMPL: ['regulation', 'final-rule'], REG_DEL: ['regulation', 'final-rule'], DIR_IMPL: ['regulation', 'final-rule'], DIR_DEL: ['regulation', 'final-rule'],
    DEC: ['regulation', 'final-rule'], DEC_IMPL: ['regulation', 'final-rule'], DEC_DEL: ['regulation', 'final-rule'],
});

function officialJournalAct(r, ctx) {
    const d = r.data ?? {}, type = OJ_TYPES[d.type];
    if (!type || !DAY.test(String(d.published ?? ''))) return null;
    return event(r, ctx, {
        family: 'eur-lex', domain: type[0], kind: type[1], status: 'in-effect',
        slug: `oj-${d.celex}`, occurredAt: d.published, published: d.published,
        title: `The EU published ${clip(d.title, 200)}`, ...EU_SCOPE, reach: 'regional',
        actors: [EU], places: [], url: d.url, sourceKind: 'register-entry', confidenceWhy: 'the Official Journal of the European Union (EUR-Lex)',
    });
}

// ── the Federal Register ──────────────────────────────────────────────────────────────────────────────────────────

const FR_WHY = 'the Federal Register\'s own entry';
const agencyActor = (slugId, role) => ({ id: `org:${slug(slugId)}`, role, label: words(slugId) });

function federalRegister(r, ctx) {
    const d = r.data ?? {};
    const published = String(d.published ?? '');
    if (!DAY.test(published)) return null;
    const agency = (d.agencies ?? [])[0];
    const base = { family: 'federal-register', ...USA, reach: 'national', url: d.url, sourceKind: 'register-entry', confidenceWhy: FR_WHY, places: [country('USA')], published };
    if (r.class === 'federal-register.rule' || r.class === 'federal-register.proposed-rule') {
        const proposed = r.class === 'federal-register.proposed-rule';
        const effective = String(d.effective ?? '');
        return event(r, ctx, {
            ...base, domain: 'regulation', kind: proposed ? 'proposed-rule' : 'final-rule',
            status: proposed || (DAY.test(effective) && effective > published) ? 'announced' : 'in-effect',
            slug: `fr-${d.document}`, occurredAt: published,
            title: `${agency ? words(agency) : 'A federal agency'} ${proposed ? 'proposed a rule' : 'adopted a final rule'}: ${clip(d.title, 180)}`,
            actors: [agency ? agencyActor(agency, 'regulator') : null, US_STATE],
        });
    }
    if (r.class.startsWith('federal-register.presidential.')) {
        const signed = DAY.test(String(d.signed ?? '')) ? d.signed : published;
        const number = d.executiveOrder ? `Executive Order ${d.executiveOrder}` : d.proclamation ? `Proclamation ${d.proclamation}` : `a presidential ${String(d.subtype ?? 'document').toLowerCase()}`;
        return event(r, ctx, {
            ...base, domain: 'politics', kind: 'executive-order', status: 'in-effect',
            slug: `fr-${d.document}`, occurredAt: signed,
            title: `${d.president ? `President ${words(d.president)}` : 'The President'} signed ${number}: ${clip(d.title, 160)}`,
            actors: [d.president ? { id: `person:${slug(d.president)}`, role: 'signed', label: words(d.president), office: 'President of the United States' } : null, US_STATE].filter(Boolean),
        });
    }
    return null;
}

// ── sanctions and export controls ─────────────────────────────────────────────────────────────────────────────────

const SANCTION_WHY = 'the sanctioning authority\'s own list';
/** A listed party as an actor: an entity or a vessel by its name; an individual never (WE-1: a program cannot tell a public figure). */
const listedActor = (kind, name) => (['entity', 'enterprise', 'vessel', 'aircraft'].includes(String(kind).toLowerCase()) && slug(name) ? { id: `org:${slug(name).slice(0, 80)}`, role: 'listed', label: clip(name, 120) } : null);
/** How a listed party is named in a title: its name when it is an entity, a vessel or an aircraft, else what it is. */
function listedWords(kind, name) {
    const k = String(kind ?? '').toLowerCase();
    if (['entity', 'enterprise'].includes(k)) return clip(name, 120);
    if (k === 'vessel' || k === 'aircraft') return `the ${k} ${clip(name, 100)}`;
    return k === 'individual' || k === 'person' ? 'an individual' : 'an entry';
}
const USA_GLOBAL = { ...USA, reach: 'global' };

function ofacSdn(r, ctx) {
    const d = r.data ?? {}, removed = r.class === 'sanctions.ofac.sdn.removed';
    const day = isoDay(d.published ?? r.at);
    if (!day || d.entry == null) return null;
    const programs = (d.programs ?? []).join(', ');
    return event(r, ctx, {
        family: 'sanctions', domain: 'economic', kind: 'sanction', status: removed ? 'rescinded' : 'in-effect',
        slug: `ofac-sdn-${d.entry}`, occurredAt: day, published: d.published ?? r.at,
        title: `OFAC ${removed ? 'removed' : 'listed'} ${listedWords(d.type, d.name)} ${removed ? 'from' : 'on'} the SDN list${programs ? ` (${programs})` : ''}`,
        ...USA_GLOBAL, actors: [{ id: 'org:ofac', role: 'sanctioning authority', label: 'Office of Foreign Assets Control' }, US_STATE, listedActor(d.type, d.name)],
        places: [], sourceKind: 'register-entry', confidenceWhy: SANCTION_WHY,
    });
}

function euSanction(r, ctx) {
    const d = r.data ?? {}, day = isoDay(d.newestAct ?? r.at);
    if (!day || !text(d.reference)) return null;
    return event(r, ctx, {
        family: 'sanctions', domain: 'economic', kind: 'sanction', status: 'in-effect',
        slug: `eu-${d.reference}`, occurredAt: day, published: day,
        title: `The EU listed ${listedWords(d.kind, (d.names ?? [])[0])} under its ${(d.programmes ?? []).join(', ') || 'sanctions'} regime (${d.reference})`,
        ...EU_SCOPE, reach: 'global', actors: [EU, listedActor(d.kind, (d.names ?? [])[0])],
        places: (d.citizenship ?? []).map(placeOf2), sourceKind: 'register-entry', confidenceWhy: SANCTION_WHY,
    });
}

function unSanction(r, ctx) {
    const d = r.data ?? {}, day = isoDay([...(d.updated ?? [])].sort().at(-1) ?? d.listed ?? r.at);
    if (!day || !text(d.reference)) return null;
    const kind = r.class === 'sanctions.un.individual' ? 'individual' : 'entity';
    return event(r, ctx, {
        family: 'sanctions', domain: 'economic', kind: 'sanction', status: 'in-effect',
        slug: `un-${d.reference}`, occurredAt: day, published: day,
        title: `The UN Security Council ${day === d.listed ? 'listed' : 'amended its listing of'} ${listedWords(kind, d.name)} under its ${d.regime ?? ''} sanctions (${d.reference})`.replace('  ', ' '),
        scope: 'global', region: 'm49:001', reach: 'global',
        actors: [{ id: 'org:un-security-council', role: 'sanctioning body', label: 'UN Security Council' }, listedActor(kind, d.name)],
        places: (d.nationality ?? []).map(n => placeOf2(isoOfCountryName(n))), sourceKind: 'register-entry', confidenceWhy: SANCTION_WHY,
    });
}

/** The Consolidated Screening List's lists: what each is, its agency, and its kind. The SDN list is ofac-sdn's. */
const CSL_LISTS = Object.freeze({
    EL: ['the Entity List', 'Bureau of Industry and Security', 'export-control'],
    MEU: ['the Military End User List', 'Bureau of Industry and Security', 'export-control'],
    UVL: ['the Unverified List', 'Bureau of Industry and Security', 'export-control'],
    DPL: ['the Denied Persons List', 'Bureau of Industry and Security', 'export-control'],
    DTC: ['the ITAR debarred list', 'Directorate of Defense Trade Controls', 'export-control'],
    SSI: ['the Sectoral Sanctions Identifications List', 'Office of Foreign Assets Control', 'sanction'],
    'NS-MBS': ['the Non-SDN Menu-Based Sanctions List', 'Office of Foreign Assets Control', 'sanction'],
    CMIC: ['the Chinese Military-Industrial Complex Companies List', 'Office of Foreign Assets Control', 'sanction'],
});

function cslEntry(r, ctx) {
    const d = r.data ?? {}, list = CSL_LISTS[d.list];
    if (!list) return null;
    const ended = DAY.test(String(d.end ?? ''));
    const day = isoDay(ended ? d.end : d.start ?? d.published ?? r.at);
    if (!day) return null;
    return event(r, ctx, {
        family: 'sanctions', domain: 'economic', kind: list[2], status: ended ? 'rescinded' : 'in-effect',
        slug: `csl-${d.list}-${d.entityNumber ?? String(d.id).slice(0, 16)}`, occurredAt: day, published: d.published ?? day,
        title: `${list[1]} ${ended ? 'ended the listing of' : 'listed'} ${listedWords(d.type, d.name)} on ${list[0]}`,
        ...USA_GLOBAL, actors: [{ id: `org:${slug(list[1])}`, role: 'listing authority', label: list[1] }, US_STATE, listedActor(d.type, d.name)],
        places: (d.countries ?? []).map(placeOf2), url: d.listUrl, sourceKind: 'register-entry', confidenceWhy: SANCTION_WHY,
    });
}

// ── SEC filings: an 8-K's items ───────────────────────────────────────────────────────────────────────────────────

/** The 8-K items that are events (Form 8-K's item numbers): the kind each is and the words of its title. */
export const EIGHT_K_ITEMS = Object.freeze({
    '1.03': ['bankruptcy', 'reported a bankruptcy or receivership'],
    '2.01': ['merger-acquisition', 'completed an acquisition or disposition of assets'],
    '2.02': ['earnings', 'reported its results of operations'],
    '5.02': ['executive-change', 'reported a change of its directors or officers'],
});

function eightK(r, ctx) {
    const d = r.data ?? {};
    if (d.form !== '8-K' || !/^\d{10}$/.test(String(d.cik ?? ''))) return null;
    const day = isoDay(d.reportDate ?? d.filingDate);
    if (!day) return null;
    const out = (d.items ?? []).filter(i => EIGHT_K_ITEMS[i]).map(item => event(r, ctx, {
        family: 'sec-filings', domain: 'corporate', kind: EIGHT_K_ITEMS[item][0], status: 'occurred',
        slug: `${d.accession}-${item}`, occurredAt: day, published: d.filedAt,
        title: `${clip(d.company, 120)} ${EIGHT_K_ITEMS[item][1]} (8-K item ${item})`, ...USA, reach: 'national',
        actors: [{ id: `cik:${d.cik}`, role: 'filer', label: clip(d.company, 120) }], places: [country('USA')],
        url: d.document, sourceKind: 'filing', confidenceWhy: 'the company\'s own filing with the SEC (EDGAR)',
    })).filter(Boolean);
    return out.length ? out : null;
}

// ── the FOMC ──────────────────────────────────────────────────────────────────────────────────────────────────────

const FED = { id: 'org:federal-reserve', role: 'central bank', label: 'Federal Reserve' };
const FOMC_WHY = 'the Federal Reserve\'s own record of the FOMC';
const pct = n => `${n}%`;

function fomcMeeting(r, ctx) {
    const d = r.data ?? {};
    // A meeting with its decision (fomc-decisions: the change and the range); a calendar's meeting is not yet one.
    if (typeof d.change !== 'number' || !DAY.test(String(d.end ?? '')) || typeof d.targetLow !== 'number') return null;
    const range = `${pct(d.targetLow)}–${pct(d.targetHigh)}`;
    const bp = Math.round(Math.abs(d.change) * 100);
    return event(r, ctx, {
        family: 'fomc', domain: 'economic', kind: 'rate-decision', status: 'in-effect',
        slug: 'fomc', occurredAt: d.end, published: d.end,
        title: d.change === 0 ? `The FOMC held the federal funds target range at ${range}` : `The FOMC ${d.change > 0 ? 'raised' : 'cut'} the federal funds target range by ${bp} basis points to ${range}`,
        ...USA, reach: 'global', actors: [FED, US_STATE], places: [country('USA')], url: d.statement, sourceKind: 'register-entry', confidenceWhy: FOMC_WHY,
    });
}

function fomcStatement(r, ctx) {
    const d = r.data ?? {}, day = isoDay(r.at);
    if (!day) return null;
    return event(r, ctx, {
        family: 'fomc', domain: 'economic', kind: 'rate-decision', status: 'in-effect',
        slug: 'fomc', occurredAt: day, published: r.at,
        title: 'The FOMC released its policy decision', ...USA, reach: 'global',
        actors: [FED, US_STATE], places: [country('USA')], url: d.link, sourceKind: 'register-entry', confidenceWhy: FOMC_WHY,
    });
}

// ── other central banks' policy rates (the BIS) ──────────────────────────────────────────────────────────────────

/**
 * The central banks whose policy rate the BIS series WS_CBPOL carries, by its reference area, as the monitors read them
 * (entities/central-banks/*). The Fed's decisions are the FOMC's records (above), so the BIS's US series makes none.
 */
export const POLICY_RATE_BANKS = Object.freeze({
    XM: { id: 'ecb', label: 'European Central Bank', region: 'bloc:euro-area', scope: 'regional', reach: 'global' },
    GB: { id: 'boe', label: 'Bank of England', reach: 'global' },
    JP: { id: 'boj', label: 'Bank of Japan', reach: 'global' },
    CN: { id: 'pboc', label: 'People\'s Bank of China', reach: 'global' },
    CH: { id: 'snb', label: 'Swiss National Bank', reach: 'global' },
    CA: { id: 'boc', label: 'Bank of Canada', reach: 'national' },
    AU: { id: 'rba', label: 'Reserve Bank of Australia', reach: 'national' },
    IN: { id: 'rbi', label: 'Reserve Bank of India', reach: 'national' },
    BR: { id: 'bcb', label: 'Central Bank of Brazil', reach: 'national' },
});
const BIS_WHY = 'the central bank\'s policy rate as the BIS publishes it (WS_CBPOL): the first day of a new value';

function bisPolicyRate(r, ctx) {
    const d = r.data ?? {};
    // A decision is the first observation whose value differs from the one before it in the series (the adapter names
    // it, `previous`, from the same read). A rate held at a meeting leaves the series as it was: the bank's statement
    // of a hold is an article, for the extractor.
    if (!String(d.series ?? '').startsWith('WS_CBPOL.') || typeof d.value !== 'number' || typeof d.previous !== 'number' || d.value === d.previous) return null;
    const bank = POLICY_RATE_BANKS[d.area];
    if (!bank || !DAY.test(String(d.date ?? ''))) return null;
    const where = bank.region ? { scope: bank.scope, region: bank.region } : { scope: 'national', region: `iso3:${iso3Of2(d.area)}` };
    const bp = Math.round(Math.abs(d.value - d.previous) * 100);
    const place = bank.region ? { id: bank.region, label: BLOCS[bank.region.slice(5)].title } : placeOf2(d.area);
    return event(r, ctx, {
        family: 'central-banks', domain: 'economic', kind: 'rate-decision', status: 'in-effect',
        slug: `${bank.id}-policy-rate`, occurredAt: d.date, published: d.date,
        title: `The ${bank.label} ${d.value > d.previous ? 'raised' : 'cut'} its policy rate by ${bp} basis points to ${pct(d.value)}`,
        ...where, reach: bank.reach,
        actors: [{ id: `org:${bank.id}`, role: 'central bank', label: bank.label }, bank.region ? { id: bank.region, role: 'currency area', label: place.label } : { ...placeOf2(d.area), role: 'state' }],
        places: bank.region ? [] : [place],
        sourceKind: 'register-entry', confidenceWhy: BIS_WHY, data: { rate: d.value, previousRate: d.previous },
    });
}

// ── changes of office-holder (Wikidata) ─────────────────────────────────────────────────────────────────────────

const OFFICE_WHY = 'Wikidata\'s statement of who holds the office, kept by volunteers';

function officeHolder(r, ctx) {
    const d = r.data ?? {}, prev = d.previous;
    // A new holder of a position: a tenure that starts, with the tenure before it of another person in the same read
    // (wikidata-office names it). A person's own offices and a committee's chair name no predecessor: none.
    if (!/^wikidata:Q\d+$/.test(String(d.office ?? '')) || !DAY.test(String(d.from ?? '')) || !prev || !text(prev.person) || !COUNTRIES[d.country]) return null;
    const office = String(d.office).slice('wikidata:'.length);
    const holder = (name, role) => ({ id: `person:${slug(name).slice(0, 80)}`, role, label: clip(name, 120), office: d.officeName });
    return event(r, ctx, {
        family: 'wikidata-office', domain: 'politics', kind: 'leadership-change', status: 'occurred',
        slug: office, occurredAt: d.from, published: d.from,
        title: `${clip(d.person, 120)} became ${clip(d.officeName, 120)}, succeeding ${clip(prev.person, 120)}`,
        scope: 'national', region: `iso3:${d.country}`, reach: 'national',
        actors: [holder(d.person, 'incoming office-holder'), holder(prev.person, 'outgoing office-holder'), { ...country(d.country), role: 'state' }],
        places: [country(d.country)], url: d.source, sourceKind: 'register-entry', confidence: 0.85, confidenceWhy: OFFICE_WHY,
    });
}

// ── culture (Wikidata) ─────────────────────────────────────────────────────────────────────────────────────────

const CULTURE_WHY = 'Wikidata\'s statement, kept by volunteers';
const WORLD = { scope: 'global', region: 'm49:001' };
/** A Wikidata item as an actor; a human only as a public figure, with their article and the statement (WE-1). */
function wikidataActor(qid, label, role, { human = false, article = null, source = null } = {}) {
    if (!/^wikidata:Q\d+$/.test(String(qid ?? ''))) return null;
    if (human && !(article && source)) return null;
    return { id: qid, role, label: clip(label, 120), ...(human ? { human: true, publicFigure: { article, source } } : {}) };
}

function cultureDeath(r, ctx) {
    const d = r.data ?? {};
    const person = wikidataActor(d.item, d.name, 'subject', { human: true, article: d.article, source: d.source });
    if (!person || !DAY.test(String(d.day ?? ''))) return null;
    const states = (d.countries ?? []).filter(c => COUNTRIES[c]);
    return event(r, ctx, {
        family: 'wikidata-culture', domain: 'culture', kind: 'death', status: 'occurred',
        slug: String(d.item).slice('wikidata:'.length), occurredAt: d.day, published: d.day,
        title: `${clip(d.name, 160)} died`, ...WORLD, reach: 'global',
        actors: [person], places: states.map(country), url: d.article, sourceKind: 'register-entry', confidence: 0.85, confidenceWhy: CULTURE_WHY,
    });
}

function cultureAward(r, ctx) {
    const d = r.data ?? {};
    const winner = wikidataActor(d.winner, d.winnerName, 'recipient', { human: d.human === true, article: d.article, source: d.source });
    const award = wikidataActor(d.award, d.awardName, 'award');
    if (!winner || !award || !DAY.test(String(d.day ?? ''))) return null;
    return event(r, ctx, {
        family: 'wikidata-culture', domain: 'culture', kind: 'award', status: 'occurred',
        slug: `${String(d.award).slice('wikidata:'.length)}-${String(d.winner).slice('wikidata:'.length)}`, occurredAt: d.day, published: d.day,
        title: `${clip(d.winnerName, 120)} received the ${clip(d.awardName, 120)}`, ...WORLD, reach: 'global',
        actors: [winner, award], places: [], url: d.source, sourceKind: 'register-entry', confidence: 0.85, confidenceWhy: CULTURE_WHY,
    });
}

function cultureRelease(r, ctx) {
    const d = r.data ?? {};
    const work = wikidataActor(d.item, d.name, 'work');
    if (!work || !DAY.test(String(d.day ?? ''))) return null;
    const states = (d.countries ?? []).filter(c => COUNTRIES[c]);
    // A release announced ahead is no event until its day (the adapter reads up to its read's day).
    if (d.day > String(readAt(r) ?? '').slice(0, 10)) return null;
    return event(r, ctx, {
        family: 'wikidata-culture', domain: 'culture', kind: 'release', status: 'occurred',
        slug: String(d.item).slice('wikidata:'.length), occurredAt: d.day, published: d.day,
        title: `The ${d.work} ${clip(d.name, 160)} was released`, ...WORLD, reach: 'global',
        actors: [work], places: states.map(country), url: d.article ?? d.source, sourceKind: 'register-entry', confidence: 0.85, confidenceWhy: CULTURE_WHY,
    });
}

// ── city councils (Legistar) ─────────────────────────────────────────────────────────────────────────────────

function councilVote(r, ctx) {
    const d = r.data ?? {};
    // A matter passed or failed by the council's vote; any other status (filed, referred) is no vote.
    if (!['passed', 'failed'].includes(d.outcome) || !DAY.test(String(d.passed ?? '')) || !/^ocd-division\/country:us\//.test(String(d.division ?? '')) || !text(d.council) || !text(d.city)) return null;
    if (d.passed > String(readAt(r) ?? '').slice(0, 10)) return null;
    const division = `ocd-division:${d.division.slice('ocd-division/'.length)}`;
    return event(r, ctx, {
        family: 'legistar', domain: 'local-government', kind: 'council-vote', status: 'occurred',
        slug: `${d.client}-${d.matter}-${d.outcome}`, occurredAt: d.passed, published: d.passed,
        title: `The ${clip(d.council, 120)} ${d.outcome === 'passed' ? 'passed' : 'voted down'} ${clip(d.file, 60)}`,
        scope: 'local', region: division, country: 'iso3:USA', reach: 'local',
        actors: [{ id: `org:${slug(d.council).slice(0, 80)}`, role: 'council', label: clip(d.council, 120) }, US_STATE],
        places: [{ id: division, label: clip(d.city, 80) }, country('USA')],
        url: d.url, sourceKind: 'legislature-record', confidenceWhy: 'the city\'s own legislative record, as Legistar publishes it',
    });
}

// ── trading halts ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Nasdaq's limit-up limit-down pauses: five minutes each, hundreds a day; a pause is not a halt. */
const PAUSES = new Set(['LUDP', 'LUDS', 'M']);

function marketHalt(r, ctx) {
    const d = r.data ?? {}, at = isoTime(d.haltAt);
    if (!at || !text(d.symbol) || PAUSES.has(d.reason)) return null;
    const market = slug(d.market ?? d.feed);
    return event(r, ctx, {
        family: 'trading-halts', domain: 'markets', kind: 'halt', status: d.resumeTradeAt ? 'occurred' : 'ongoing',
        slug: `${d.symbol}-${at.slice(0, 19)}`, occurredAt: at, published: at,
        title: `Trading in ${clip(d.name ?? d.symbol, 100)} (${d.symbol}) was halted${d.reasonText ? `: ${String(d.reasonText).toLowerCase()}` : ''}${d.resumeTradeAt ? `; it resumed ${d.resumeTradeAt}` : ''}`,
        ...USA, reach: 'national',
        actors: [{ id: `org:${market ? `${market}.` : ''}${slug(d.symbol)}`, role: 'listed company', label: clip(d.name ?? d.symbol, 120) }],
        places: [country('USA')], sourceKind: 'market-record', confidenceWhy: 'the listing market\'s own halt feed',
    });
}

// ── openFDA ───────────────────────────────────────────────────────────────────────────────────────────────────────

const FDA = { id: 'org:fda', role: 'regulator', label: 'U.S. Food and Drug Administration' };

function fdaApproval(r, ctx) {
    const d = r.data ?? {};
    if (!DAY.test(String(d.approved ?? '')) || !text(d.application)) return null;
    const names = [...(d.brandNames ?? []).slice(0, 1), ...(d.genericNames ?? []).slice(0, 1).map(g => `(${g.toLowerCase()})`)].join(' ');
    return event(r, ctx, {
        family: 'openfda', domain: 'health', kind: 'drug-approval', status: 'in-effect',
        slug: `fda-${d.application}-${d.submissionType}-${d.submissionNumber}`, occurredAt: d.approved, published: d.approved,
        title: `The FDA approved ${names || d.application}${d.submissionType === 'ORIG' ? '' : ' for a new use'} (${d.application}, ${clip(d.sponsor ?? '', 80)})`,
        ...USA, reach: 'national',
        actors: [FDA, d.sponsor ? { id: `org:${slug(d.sponsor)}`, role: 'sponsor', label: clip(d.sponsor, 120) } : null],
        places: [country('USA')],
        url: `https://www.accessdata.fda.gov/scripts/cder/daf/index.cfm?event=overview.process&ApplNo=${String(d.application).replace(/\D/g, '')}`,
        sourceKind: 'register-entry', confidenceWhy: 'the FDA\'s own approval record (Drugs@FDA, openFDA)',
    });
}

function fdaEnforcement(r, ctx) {
    const d = r.data ?? {};
    if (!DAY.test(String(d.reported ?? '')) || !text(d.recall)) return null;
    const firmCountry = isoOfCountryName(d.country);
    return event(r, ctx, {
        family: 'openfda', domain: 'regulation', kind: 'enforcement-action', status: 'occurred',
        slug: `fda-recall-${d.recall}`, occurredAt: d.reported, published: d.reported,
        title: `The FDA classified a ${d.classification ? `${d.classification} ` : ''}${d.category ?? ''} recall by ${clip(d.firm ?? 'a firm', 120)} (${d.recall})`.replace(/\s+/g, ' '),
        ...USA, reach: 'national',
        actors: [FDA, d.firm ? { id: `org:${slug(d.firm)}`, role: 'recalling firm', label: clip(d.firm, 120) } : null],
        places: [country('USA'), placeOf2(firmCountry)], sourceKind: 'register-entry', confidenceWhy: 'the FDA\'s own enforcement report (openFDA)',
    });
}

// ── UCDP: one event per conflict and day ──────────────────────────────────────────────────────────────────────────

/** A UCDP event's title and confidence from all its sources: the day's events of one conflict. */
function ucdpWords(e) {
    const sources = e.sources ?? [];
    const killed = sources.reduce((n, s) => n + (Number.isFinite(s.deaths) ? s.deaths : 0), 0);
    const n = sources.length;
    return {
        title: `${e.data.conflict.name}: ${n === 1 ? 'an event' : `${n} events`} of organized violence, ${killed} killed (UCDP Candidate)`,
        confidence: sources.some(s => !s.alleged) ? 0.8 : 0.6,
        confidenceWhy: sources.some(s => !s.alleged) ? 'UCDP Candidate events (preliminary), coded from named sources' : 'UCDP Candidate events (preliminary) whose sources UCDP flags as vague or biased',
    };
}

function ucdpEvent(r, ctx) {
    const d = r.data ?? {}, iso3 = iso3Of2(d.iso);
    if (!iso3 || !DAY.test(String(d.dateStart ?? '')) || d.conflict?.id == null) return null;
    const e = event(r, ctx, {
        family: 'ucdp', domain: 'security', kind: 'armed-conflict', status: 'occurred', recentDays: UCDP_RECENT_DAYS,
        slug: `ucdp-${d.conflict.id}`, occurredAt: d.dateStart, published: null,
        title: '-', scope: 'national', region: `iso3:${iso3}`, reach: 'national',
        actors: [{ id: `iso3:${iso3}`, role: 'where it happened', label: countryName(iso3) }], places: [country(iso3)],
        sourceKind: 'conflict-record', confidenceWhy: '-',
        // UCDP codes a side it cannot identify as XXX<code> (its codebook's placeholder): the words say so instead.
        data: { conflict: { id: d.conflict.id, name: /\bXXX\d+\b/.test(String(d.conflict.name)) ? `Unidentified armed groups in ${countryName(iso3)}` : d.conflict.name } },
        source: { deaths: Number.isFinite(d.best) ? d.best : 0, ...(r.quality?.assertion === 'alleged' ? { alleged: true } : {}) },
    });
    if (!e) return null;
    const w = ucdpWords(e);
    return { ...e, title: w.title, data: { ...e.data, confidence: w.confidence, confidenceWhy: w.confidenceWhy } };
}

// ── attention: a subject's crossing of a ranking ──────────────────────────────────────────────────────────────────

/** Whether a monitor's records are mapped as a series (crossings). */
export const seriesMonitor = monitor => SERIES_ROOTS.some(root => String(monitor ?? '').startsWith(`${root}/`));
/** The record classes mapped as a series: `trendCrossings`, not `mapRecord`. */
export const SERIES_CLASSES = Object.freeze(['attention.ranking']);
/** A subject peaks when it reaches this rank among the ranking's subjects. */
export const PEAK_RANK = 3;
/** Two reads further apart than this are not consecutive: a gap in the monitor, and no crossing is made of it. */
export const CROSSING_GAP_DAYS = 2;
/** An hourly feed's new subject is an event only when its day's volume ranks it this high (docs/world-events.md § the mappers). */
export const EMERGE_RANK = 10;
/** The surfaces read hourly whose items carry a volume (`value`): judged against their whole day before, not one read. */
const HOURLY_SURFACES = Object.freeze(['google-trends', 'bluesky:trends']);

/**
 * The subjects of one ranking, in order, each with its rank among the subjects: for Wikipedia the articles that have a
 * Wikidata item (the main page, special and project pages are none); null for a Wikipedia read without the items (a
 * read before the adapter looked them up, or whose lookup failed): no crossing can be judged on it. For Google Trends
 * every search is a subject, by the adapter's id.
 */
function subjectsOf(r) {
    const d = r?.data ?? {}, items = Array.isArray(d.items) ? d.items : [];
    if (d.surface === 'wikipedia') {
        if (!items.some(i => /^Q\d+$/.test(String(i?.wikidata ?? '')))) return null;
        return items.filter(i => /^Q\d+$/.test(String(i?.wikidata ?? '')) && text(i.name)).map((i, n) => ({ ...i, at: n + 1 }));
    }
    if (d.surface === 'google-trends' || d.surface === 'bluesky:trends') return items.filter(i => text(i?.id) && text(i?.name)).map((i, n) => ({ ...i, at: n + 1 }));
    return null;
}

const WIKI_WHY = 'Wikimedia\'s own pageview counts: the day\'s list against the day before';
const TRENDS_WHY = 'Google Trends\' own list of trending searches: a read against the searches of the day before it, by their volume';
const BLUESKY_WHY = 'Bluesky\'s own list of trending topics: a read against the topics of the day before it, by their posts';
const articleUrl = (project, id) => `https://${project}.org/wiki/${encodeURIComponent(id).replace(/%2F/g, '/').replace(/%3A/g, ':')}`;

/**
 * The crossings between two consecutive reads of one ranking: a subject that reached the top PEAK_RANK of the subjects
 * (it was lower, or absent) is `attention.trend-peaked`; else one that was absent from the whole earlier list and is
 * now in the top N (N: the shorter list's length, so a longer list is no crossing) is `attention.trend-emerged`. One
 * event a subject and kind, on the later read's day: its source is the later read, with its rank and the earlier rank.
 */
function crossingsOf(prev, cur) {
    const was = subjectsOf(prev), now = subjectsOf(cur);
    if (!was || !now) return [];
    const gap = Date.parse(cur.at) - Date.parse(prev.at);
    if (!(gap > 0 && gap <= CROSSING_GAP_DAYS * DAY_MS)) return [];
    const listed = new Map((prev.data.items ?? []).map(i => [i.id, i.rank]));
    const wasAt = new Map(was.map(s => [s.id, s.at]));
    const depth = Math.min(prev.data.count ?? 0, cur.data.count ?? 0);
    const out = [];
    for (const s of now) {
        const kind = s.at <= PEAK_RANK && (wasAt.get(s.id) ?? Infinity) > PEAK_RANK ? 'trend-peaked' : !listed.has(s.id) && s.rank <= depth ? 'trend-emerged' : null;
        if (!kind) continue;
        const e = crossingEvent(cur, s, kind, { rank: s.rank, previous: listed.get(s.id) ?? null, of: cur.data.count, previousKey: prev.key }, depth);
        if (e) out.push(e);
    }
    return out;
}

/**
 * The crossings of an hourly feed's read against the feed's day before it (`history`: its reads of the DAY_MS before,
 * oldest first, the first of them a day or more before). The day's ranking is every subject the feed listed in that day
 * and this read, at its highest volume (`value`), ranked as one plus the subjects of a higher volume. A subject of this
 * read that reaches the top PEAK_RANK of the day (it was lower, or absent) is `attention.trend-peaked`; else one the
 * day before never listed that is in the top EMERGE_RANK of the day is `attention.trend-emerged`. A feed's own order
 * changes each hour (Google Trends lists 10 searches, nearly all new each read), so two reads alone made an event of
 * almost every search: 1 300 a day for 8 countries (2026-11-18 to 21); this makes about 14 a country.
 */
function dayCrossingsOf(history, cur) {
    const now = subjectsOf(cur);
    if (!now) return [];
    const peakOf = reads => {
        const m = new Map();
        for (const r of reads) for (const s of subjectsOf(r) ?? []) m.set(s.id, Math.max(m.get(s.id) ?? 0, Number(s.value) || 0));
        return m;
    };
    const before = peakOf(history), after = peakOf([...history, cur]);
    const rankIn = (m, id) => {
        if (!m.has(id)) return Infinity;
        const v = m.get(id);
        let n = 1;
        for (const x of m.values()) if (x > v) n++;
        return n;
    };
    const out = [];
    for (const s of now) {
        const at = rankIn(after, s.id), was = rankIn(before, s.id);
        const kind = at <= PEAK_RANK && was > PEAK_RANK ? 'trend-peaked' : !before.has(s.id) && at <= EMERGE_RANK ? 'trend-emerged' : null;
        if (!kind) continue;
        const e = crossingEvent(cur, s, kind, { rank: s.rank, of: cur.data.count, dayRank: at, previousDayRank: Number.isFinite(was) ? was : null, value: Number(s.value) || 0, previousKey: history.at(-1).key }, EMERGE_RANK);
        if (e) out.push(e);
    }
    return out;
}

/** The event of one subject's crossing (`kind`) in the read `cur`; `depth`: the ranks an emerged subject rose into. */
function crossingEvent(cur, s, kind, source, depth) {
    const d = cur.data;
    let e = null;
    if (d.surface === 'wikipedia') {
        const day = isoDay(d.day ?? cur.at);
        if (!day || !text(d.project)) return null;
        e = event(cur, { monitor: cur.monitor }, {
            family: 'attention', domain: 'attention', kind, status: 'occurred',
            slug: `${d.project}-${s.wikidata}`, occurredAt: day, published: null,
            title: kind === 'trend-peaked'
                ? `${s.name} was among the ${PEAK_RANK} most-viewed articles of ${d.project} on ${day}`
                : `${s.name} rose into the ${depth} most-viewed articles of ${d.project} on ${day}`,
            scope: 'global', region: 'm49:001', reach: 'global',
            // Every subject carries the pair WE-1 asks of a public figure (its article in this Wikipedia, and the
            // public list that names it): a human among them is named only so. Whether it is a human is not read.
            actors: [{ id: `wikidata:${s.wikidata}`, role: 'subject', label: s.name, publicFigure: { article: articleUrl(d.project, s.id), source: urlOf(cur) } }],
            places: [], sourceKind: 'ranking', confidenceWhy: WIKI_WHY, source,
        });
    } else if (d.surface === 'bluesky:trends') {
        const at = isoTime(cur.at);
        if (!at || !/^[a-z0-9]+$/.test(String(s.id))) return null;
        // A topic's name is Bluesky's own words: carried as given in the title only, never read; no actor.
        e = event(cur, { monitor: cur.monitor }, {
            family: 'attention', domain: 'attention', kind, status: 'occurred',
            slug: `bluesky-${s.id}`, occurredAt: at, published: at,
            title: kind === 'trend-peaked'
                ? `Bluesky: "${s.name}" was among the ${PEAK_RANK} most-posted trending topics of the day`
                : `Bluesky: "${s.name}" rose into the ${depth} most-posted trending topics of the day`,
            ...WORLD, reach: 'global', actors: [], places: [], url: s.url ?? undefined, sourceKind: 'ranking', confidenceWhy: BLUESKY_WHY, source,
        });
    } else {
        const iso3 = iso3Of2(d.market), at = isoTime(cur.at);
        if (!iso3 || !at) return null;
        // The search is a person's words: carried as given in the title only, never read (AGENTS.md § code).
        e = event(cur, { monitor: cur.monitor }, {
            family: 'attention', domain: 'attention', kind, status: 'occurred',
            slug: `trends-${d.market}-${fnv32(s.id)}`, occurredAt: at, published: at,
            title: kind === 'trend-peaked'
                ? `Google Trends ${countryName(iso3)}: "${s.name}" was among the ${PEAK_RANK} most-searched trending searches of the day`
                : `Google Trends ${countryName(iso3)}: "${s.name}" rose into the ${depth} most-searched trending searches of the day`,
            scope: 'national', region: `iso3:${iso3}`, reach: 'national',
            actors: [], places: [country(iso3)], sourceKind: 'ranking', confidenceWhy: TRENDS_WHY, source,
        });
    }
    return e;
}

/**
 * The trend events of a window's ranking records (docs/world-events.md § the mappers, the attention row): each
 * ranking's reads (one monitor and subject) in time order, a read once a key. A daily list's read is judged against
 * the read before it; an hourly feed's read against its reads of the day before, and only when the window holds a read
 * a day or more before it, so every pass that holds a read judges it on the same day and makes the same events. The
 * first reads of a window are only the state the later ones are compared with.
 */
export function trendCrossings(records) {
    const series = new Map();
    for (const r of records) {
        if (!SERIES_CLASSES.includes(r?.class) || !text(r?.key)) continue;
        const k = `${r.monitor}#${r.about}`;
        if (!series.has(k)) series.set(k, new Map());
        series.get(k).set(r.key, r);
    }
    const out = [];
    for (const reads of series.values()) {
        const list = [...reads.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || String(readAt(a)).localeCompare(String(readAt(b))));
        const hourly = HOURLY_SURFACES.includes(list[0]?.data?.surface);
        for (let i = 1; i < list.length; i++) {
            if (!hourly) {
                out.push(...crossingsOf(list[i - 1], list[i]));
                continue;
            }
            const t = Date.parse(list[i].at);
            if (!(Date.parse(list[0].at) <= t - DAY_MS)) continue;
            out.push(...dayCrossingsOf(list.slice(0, i).filter(r => Date.parse(r.at) >= t - DAY_MS), list[i]));
        }
    }
    return out;
}

// ── GDELT's coded events: one event per day, kind, country and subdivision ────────────────────────────────────────

/**
 * CAMEO event codes (the CAMEO codebook 1.1b3, with GDELT's 176) → [domain, kind, status]. A code is looked up as
 * itself, then its base (three digits), then its root (two): the first entry found wins, and null maps to nothing.
 * Roots 01–05 (statements, appeals, intents, consultations, diplomatic cooperation) are words, not happenings: only
 * 057, a formal agreement signed, has a kind. A code with no clear kind (aid, demands, threats, arrests, a curfew)
 * has no entry. docs/world-events.md § the mappers holds this table with the codes' names.
 */
export const GDELT_CAMEO = Object.freeze({
    '057': ['politics', 'diplomatic-agreement', 'announced'],
    '0871': ['security', 'ceasefire', 'announced'],
    '0874': ['security', 'military-move', 'occurred'],
    '091': ['legal', 'investigation', 'announced'], '092': ['legal', 'investigation', 'announced'],
    '093': ['legal', 'investigation', 'announced'], '094': ['legal', 'investigation', 'announced'],
    '115': ['legal', 'lawsuit', 'announced'],
    14: ['politics', 'protest', 'occurred'],
    150: ['security', 'military-move', 'occurred'], 152: ['security', 'military-move', 'occurred'], 154: ['security', 'military-move', 'occurred'],
    160: ['politics', 'diplomatic-rupture', 'occurred'], 161: ['politics', 'diplomatic-rupture', 'occurred'],
    163: ['economic', 'sanction', 'in-effect'],
    175: ['security', 'attack', 'occurred'],
    176: ['security', 'cyber-attack', 'occurred'],
    18: ['security', 'attack', 'occurred'], 182: null,
    19: ['security', 'armed-conflict', 'occurred'], 191: ['security', 'military-move', 'occurred'],
    20: ['security', 'attack', 'occurred'],
});
/** A coded event mentioned fewer times than this in its first 15 minutes is left out (docs/world-events.md § the mappers). */
export const GDELT_MIN_MENTIONS = 4;
/** A coded event dated more than this many days before its read is a retrospective mention ("a year ago today"), not news. */
export const GDELT_RECENT_DAYS = 2;
/** CAMEO's country codes that are not ISO 3166-1 alpha-3; every other CAMEO country code is. */
const CAMEO_ISO3 = Object.freeze({ ROM: 'ROU', TMP: 'TLS', ZAR: 'COD', KOS: 'XKX', WSB: 'PSE', GZS: 'PSE' });
/** The words of each kind in a GDELT event's title. */
const GDELT_WORDS = Object.freeze({
    'politics.diplomatic-agreement': 'A formal agreement signed', 'security.ceasefire': 'A ceasefire declared',
    'security.military-move': 'Military moves', 'legal.investigation': 'An investigation', 'legal.lawsuit': 'A lawsuit brought',
    'politics.protest': 'Protests', 'politics.diplomatic-rupture': 'Relations reduced or cut', 'economic.sanction': 'Sanctions imposed',
    'security.attack': 'Attacks', 'security.cyber-attack': 'A cyber attack', 'security.armed-conflict': 'Fighting',
});

/** The [domain, kind, status] of a CAMEO code, or null. */
export function gdeltKindOf(code) {
    const c = String(code ?? '');
    if (!/^\d{2,4}$/.test(c)) return null;
    for (const k of [c, c.slice(0, 3), c.slice(0, 2)]) if (k.length >= 2 && Object.hasOwn(GDELT_CAMEO, k)) return GDELT_CAMEO[k];
    return null;
}
const cameoIso3 = code => { const c = CAMEO_ISO3[code] ?? code; return COUNTRIES[c] ? c : null; };
/**
 * One of each id, sorted by id, so a group's actors and places are the same whatever order its coded events came in: a
 * state that is a party of one coded event and only the place of another is a party.
 */
const byId = list => [...list.reduce((m, x) => (m.get(x.id)?.role === 'party' ? m : m.set(x.id, { ...m.get(x.id), ...x })), new Map()).values()].sort((x, y) => x.id.localeCompare(y.id));
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

/**
 * A GDELT event's words and confidence from all its sources: the coded events of one day, kind, country and
 * subdivision. The outlets are GDELT's NumSources of each coded event and the distinct sites of their first articles.
 */
function gdeltWords(e) {
    const sources = (e.sources ?? []).filter(s => s.kind === 'gdelt-event');
    const n = sources.length, mentions = sources.reduce((m, s) => m + (s.mentions ?? 0), 0);
    const articles = sources.reduce((m, s) => m + (s.numArticles ?? 0), 0);
    const outlets = Math.max(new Set(sources.map(s => hostOf(s.url))).size, ...sources.map(s => s.numSources ?? 1));
    const where = e.data.places.find(p => p.id.startsWith('iso3166-2:')) ?? e.data.places[0];
    const placeWords = where.id.startsWith('iso3166-2:') ? `${where.label}, ${countryName(e.data.country.slice(5))}` : where.label;
    const others = e.data.actors.filter(a => a.id !== (e.data.country ?? e.data.region)).map(a => a.label);
    const parties = others.length ? ` involving ${others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others.at(-1)}` : others[0]}` : '';
    const scope = e.data.scope;
    const reach = outlets >= 10 || articles >= 100 ? 'global' : outlets >= 4 || articles >= 30 ? 'regional' : outlets >= 2 || articles >= 10 || scope !== 'local' ? 'national' : 'local';
    const confidence = outlets >= 5 ? 0.7 : outlets >= 3 ? 0.6 : outlets === 2 ? 0.5 : 0.4;
    return {
        title: `${GDELT_WORDS[`${e.data.domain}.${e.data.kind}`]} in ${placeWords}${parties} (GDELT: ${n === 1 ? 'a coded event' : `${n} coded events`}, ${mentions} mentions)`,
        reach, confidence,
        confidenceWhy: `GDELT's machine coding of the news: ${outlets === 1 ? 'one outlet' : `${outlets} outlets`}, ${mentions} mentions; the coder misreads some articles`,
    };
}
/**
 * The words, and the point of the most specific place: the point of its most mentioned coded event (then the lowest
 * event id) that GDELT placed finer than a country, so the point does not depend on the order the coded events came in.
 */
function withGdeltWords(e) {
    const w = gdeltWords(e);
    const lead = (e.sources ?? []).filter(s => s.at).sort((a, b) => b.mentions - a.mentions || a.eventId.localeCompare(b.eventId))[0];
    const target = (e.data.places.find(p => p.id.startsWith('iso3166-2:')) ?? e.data.places[0]).id;
    const places = lead ? e.data.places.map(p => (p.id === target ? { ...p, at: lead.at } : p)) : e.data.places;
    return { ...e, title: w.title, data: { ...e.data, places, reach: w.reach, confidence: w.confidence, confidenceWhy: w.confidenceWhy } };
}

function gdeltEvent(r, ctx) {
    const d = r.data ?? {};
    // Only GDELT's coded events: an outlet's article is never one, whatever its class says.
    if (r.provenance?.source !== 'gdelt-events' || !/^\d+$/.test(String(d.eventId ?? '')) || r.key !== `gdelt:${d.eventId}`) return null;
    // Noise: a root event (the article's lead), mentioned enough, of a code with a kind.
    if (d.rootEvent !== true || !(d.mentions >= GDELT_MIN_MENTIONS)) return null;
    const kind = gdeltKindOf(d.cameo);
    const iso3 = iso3Of2(d.location?.country);
    if (!kind || !iso3 || !DAY.test(String(d.date ?? ''))) return null;
    const sub = iso31662OfGdeltAdm1(d.location.adm1);
    const point = d.location.geoType !== 1 && Number.isFinite(d.location.lat) && Number.isFinite(d.location.lon) ? [d.location.lat, d.location.lon] : null;
    const places = [country(iso3), sub ? { id: `iso3166-2:${sub}`, label: SUBDIVISION_POINTS[sub][2] } : null].filter(Boolean);
    // The country where it happened, then the coded actors' states (a party of the same state takes its place).
    const actors = [{ id: `iso3:${iso3}`, role: 'where it happened', label: countryName(iso3) }, ...[d.actor1?.country, d.actor2?.country].map(cameoIso3).filter(Boolean).map(a => ({ id: `iso3:${a}`, role: 'party', label: countryName(a) }))];
    const e = event(r, ctx, {
        family: 'gdelt-events', domain: kind[0], kind: kind[1], status: kind[2], recentDays: GDELT_RECENT_DAYS,
        slug: `gdelt-${sub ?? iso3}`, occurredAt: d.date, published: d.added,
        title: '-', ...(sub ? { scope: 'local', region: `iso3166-2:${sub}`, country: `iso3:${iso3}` } : { scope: 'national', region: `iso3:${iso3}` }), reach: 'national',
        actors: byId(actors), places: byId(places),
        url: d.sourceUrl, sourceKind: 'gdelt-event', confidenceWhy: '-',
        source: { eventId: String(d.eventId), mentions: d.mentions, numSources: d.sources, numArticles: d.articles, cameo: d.cameo, ...(point ? { at: point } : {}) },
    });
    return e && withGdeltWords(e);
}

// ── the table ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The mappers by record class: `class` is a class, or a prefix ending in `.` (every class under it). arxiv, fec and
 * x.post have none: alone they are coverage, not events (docs/world-events.md § the mappers).
 */
export const MAPPERS = Object.freeze([
    { family: 'courtlistener', classes: ['court.opinion'], map: courtOpinion },
    { family: 'courtlistener', classes: ['court.docket'], map: courtDocket },
    { family: 'world-courts', classes: ['court.judgment'], map: courtJudgment },
    { family: 'congress', classes: ['congress.bill.action'], map: billAction },
    { family: 'congress', classes: ['congress.house-vote'], map: houseVote },
    { family: 'legislatures', classes: ['legislature.bill'], map: (r, ctx) => (/^US-/.test(String(r?.data?.legislature ?? '')) ? stateBill(r, ctx) : legislatureBill(r, ctx)) },
    { family: 'legislatures', classes: ['legislature.text'], map: europarlText },
    { family: 'eur-lex', classes: ['official-journal.act'], map: officialJournalAct },
    { family: 'federal-register', classes: ['federal-register.rule', 'federal-register.proposed-rule', 'federal-register.presidential.'], map: federalRegister },
    { family: 'sanctions', classes: ['sanctions.ofac.sdn', 'sanctions.ofac.sdn.removed'], map: ofacSdn },
    { family: 'sanctions', classes: ['sanctions.eu.'], map: euSanction },
    { family: 'sanctions', classes: ['sanctions.un.'], map: unSanction },
    { family: 'sanctions', classes: ['csl.'], map: cslEntry },
    { family: 'sec-filings', classes: ['sec.filing.8-k.'], map: eightK },
    { family: 'fomc', classes: ['fomc.meeting'], map: fomcMeeting },
    { family: 'fomc', classes: ['fomc.statement'], map: fomcStatement },
    { family: 'central-banks', classes: ['bis.observation'], map: bisPolicyRate },
    { family: 'wikidata-office', classes: ['office.holds-office'], map: officeHolder },
    { family: 'wikidata-culture', classes: ['culture.death'], map: cultureDeath },
    { family: 'wikidata-culture', classes: ['culture.award'], map: cultureAward },
    { family: 'wikidata-culture', classes: ['culture.release'], map: cultureRelease },
    { family: 'legistar', classes: ['local.matter'], map: councilVote },
    { family: 'trading-halts', classes: ['market.halt'], map: marketHalt },
    { family: 'openfda', classes: ['fda.drug.approval'], map: fdaApproval },
    { family: 'openfda', classes: ['fda.enforcement'], map: fdaEnforcement },
    { family: 'ucdp', classes: ['ucdp.event'], map: ucdpEvent },
    { family: 'gdelt-events', classes: ['news.event'], map: gdeltEvent },
]);
const matches = (c, cls) => (c.endsWith('.') ? cls.startsWith(c) : cls === c);
/** The mapper of a record class, or null. */
export const mapperOf = cls => MAPPERS.find(m => m.classes.some(c => matches(c, String(cls ?? '')))) ?? null;
/** Whether a record class has a mapper (one record's, or a series'): the readers keep only these. */
export const mapped = cls => !!mapperOf(cls) || SERIES_CLASSES.includes(String(cls ?? ''));
/** The sanctions lists' classes, whose first read is the whole list. */
const LIST_FAMILY = 'sanctions';

/** The events of one record (each without its derived fields), or null when it is not an event. */
export function mapRecord(record, ctx = {}) {
    const m = mapperOf(record?.class);
    if (!m) return null;
    const out = m.map(record, ctx);
    if (!out) return null;
    const list = (Array.isArray(out) ? out : [out]).filter(Boolean);
    return list.length ? list : null;
}

/**
 * Two events of one key as one (a batch's two records of one happening, or a held event and a fresh one): the sources
 * of both, the earlier first report, the later read; the fresh event's words, except an armed conflict's, which are
 * made again from all its sources.
 */
export function combineMapped(held, fresh) {
    const seen = new Set();
    const sources = [...(held.sources ?? []), ...(fresh.sources ?? [])].filter(s => !seen.has(`${s.monitor}#${s.key}`) && seen.add(`${s.monitor}#${s.key}`));
    const at = [held.provenance?.extractedAt, fresh.provenance?.extractedAt].filter(Boolean).sort();
    const reported = [held.data?.reportedAt, fresh.data?.reportedAt].filter(Boolean).sort();
    const out = { ...fresh, sources, data: { ...fresh.data, reportedAt: reported[0] }, provenance: { ...fresh.provenance, extractedAt: at.at(-1) } };
    if (out.data.domain === 'security' && out.data.kind === 'armed-conflict' && out.data.conflict) {
        const w = ucdpWords(out);
        return { ...out, title: w.title, data: { ...out.data, confidence: w.confidence, confidenceWhy: w.confidenceWhy } };
    }
    if (out.provenance.source === 'mapper:gdelt-events') {
        // One day's coded events of a kind and a place: every party of either; the held places' derived points kept.
        return withGdeltWords({ ...out, data: { ...out.data, actors: byId([...(held.data?.actors ?? []), ...fresh.data.actors]), places: byId([...fresh.data.places, ...(held.data?.places ?? [])]) } });
    }
    return out;
}

/**
 * The events of a reader's items (records with their `monitor`): each mapped, one event a key, sorted by key. A
 * ranking's reads make the events of their crossings (`trendCrossings`), not one each. A
 * sanctions list's read of more than FULL_LIST entries (one monitor, one fetch) is a first read of the whole list
 * and is left out. → { events, records, skipped: { notEvents, fullLists } }.
 */
export function mapRecords(items) {
    const reads = new Map();
    for (const r of items) if (mapperOf(r?.class)?.family === LIST_FAMILY) {
        const k = `${r.monitor}#${r.provenance?.fetchedAt ?? ''}`;
        reads.set(k, (reads.get(k) ?? 0) + 1);
    }
    const byKey = new Map();
    let notEvents = 0, fullLists = 0;
    for (const e of trendCrossings(items)) byKey.set(e.key, byKey.has(e.key) ? combineMapped(byKey.get(e.key), e) : e);
    for (const r of items) {
        if (SERIES_CLASSES.includes(r?.class)) continue;
        if (mapperOf(r?.class)?.family === LIST_FAMILY && reads.get(`${r.monitor}#${r.provenance?.fetchedAt ?? ''}`) > FULL_LIST) {
            fullLists++;
            continue;
        }
        const list = mapRecord(r, { monitor: r.monitor });
        if (!list) {
            notEvents++;
            continue;
        }
        for (const e of list) byKey.set(e.key, byKey.has(e.key) ? combineMapped(byKey.get(e.key), e) : e);
    }
    const events = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
    return { events, records: items.length, skipped: { notEvents, fullLists } };
}
