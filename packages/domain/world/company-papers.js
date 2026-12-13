/**
 * A COMPANY'S PAPERS: ITS TYPED DOCUMENTS (docs/company-substrate.md § documents). A paper is a file of the company in
 * any format (PDF, DOCX, Markdown); the company file describes it with one `<Paper>` element: its kind, status,
 * parties, dates, signatures (`<Signature>`, each with its evidence ref) and earlier versions (`<Version>`). This module
 * checks those, computes each document's state and its deadlines (an expiry, a renewal, the last day to give notice),
 * and fills a template. Computed on view, never written. The element is `Paper`, not `Document`: a Rust file's root
 * function is `document()`, and a constructor of that name would be called in its place. Pure: no DOM, no storage, no network.
 *
 * It is not legal advice: a template is a starting point, and the view never says a document is executed only
 * because its status says so.
 */
import { validDate, parseDate, ymd, addDays, fileStem } from './company.js';
import { isUnknown, unknownWhy } from './facts.js';

export const PAPER_KINDS = Object.freeze([
    'charter', 'bylaws', 'operating-agreement', 'board-consent', 'stockholder-consent', 'minutes', 'resolution',
    'agreement', 'nda', 'employment', 'offer-letter', 'contractor', 'advisor', 'ip-assignment', 'stock-purchase',
    'option-grant', 'safe', 'note', 'policy', 'filing', 'certificate', 'investor-update', 'other'
]);
// `submitted`, `accepted` and `rejected` are a filing's (docs/company-substrate.md § formation and filings).
export const PAPER_STATUSES = Object.freeze(['draft', 'review', 'out-for-signature', 'signed', 'terminated', 'superseded', 'submitted', 'accepted', 'rejected']);
export const SIGNATURE_METHODS = Object.freeze(['wet', 'electronic', 'sealed']);
/** The statuses after which a document gives no more deadlines. */
const ENDED = ['terminated', 'superseded'];
/** The kinds a shipped template exists for (`global/document-templates/<kind>.md`). */
export const TEMPLATE_KINDS = Object.freeze(['board-consent', 'stockholder-consent', 'minutes', 'nda', 'contractor', 'ip-assignment', 'offer-letter', 'advisor', 'policy']);

const text = s => typeof s === 'string' && s.trim().length > 0;
const optionalDate = v => v === undefined || v === null || v === '' || validDate(v);
const TERM = /^\s*(\d{1,4})\s+(day|week|month|year)s?\s*$/i;

/** A term ("1 year", "6 months", "30 days") → { n, unit } or null. */
export function parseTerm(term) {
    const m = TERM.exec(String(term ?? ''));
    return m && +m[1] > 0 ? { n: +m[1], unit: m[2].toLowerCase() } : null;
}
/** `date` moved on by a term; a month or a year keeps its day, clamped to a shorter month. */
export function addTerm(date, term) {
    const t = typeof term === 'string' ? parseTerm(term) : term, d = parseDate(date);
    if (!t || !d) return null;
    if (t.unit === 'day') return addDays(date, t.n);
    if (t.unit === 'week') return addDays(date, 7 * t.n);
    return ymd(d.y, d.m + (t.unit === 'month' ? t.n : 12 * t.n), d.d);
}

/** The problems with a company's `papers` (absent: none), as sentences. */
export function validatePapers(c) {
    if (c?.papers === undefined) return [];
    if (!Array.isArray(c.papers)) return ['papers must be a list.'];
    const out = [];
    c.papers.forEach((x, i) => {
        const at = `paper ${i + 1}`;
        if (!x || typeof x !== 'object') return void out.push(`${at} must be an object.`);
        if (!PAPER_KINDS.includes(x.kind)) out.push(`${at} kind must be one of ${PAPER_KINDS.join(', ')}.`);
        if (!text(x.file)) out.push(`${at} file must be a ref to the document.`);
        if (x.status !== undefined && !isUnknown(x.status) && !PAPER_STATUSES.includes(x.status)) out.push(`${at} status must be one of ${PAPER_STATUSES.join(', ')}.`);
        if (x.parties !== undefined && (!Array.isArray(x.parties) || !x.parties.every(text))) out.push(`${at} parties must be a list of names.`);
        for (const k of ['effective', 'expires']) if (!optionalDate(x[k])) out.push(`${at} ${k} must be a date (YYYY-MM-DD).`);
        if (x.renewal !== undefined && x.renewal !== null && x.renewal !== '' && !parseTerm(x.renewal)) out.push(`${at} renewal must be a term ("1 year", "6 months", "30 days").`);
        if (x.renewal && !x.expires) out.push(`${at} renews, so it needs the day it expires.`);
        if (x.noticeDays !== undefined && x.noticeDays !== null && x.noticeDays !== '' && !/^\d{1,4}$/.test(String(x.noticeDays))) out.push(`${at} noticeDays must be a whole number of days.`);
        (x.signatures ?? []).forEach((s, j) => {
            const sat = `${at} signature ${j + 1}`;
            if (!text(s?.party)) out.push(`${sat} must name the party it signs for.`);
            if (!optionalDate(s?.date)) out.push(`${sat} date must be a date (YYYY-MM-DD).`);
            if (s?.method !== undefined && !SIGNATURE_METHODS.includes(s.method)) out.push(`${sat} method must be one of ${SIGNATURE_METHODS.join(', ')}.`);
        });
        (x.versions ?? []).forEach((v, j) => {
            if (!text(v?.file)) out.push(`${at} version ${j + 1} must ref its file.`);
            if (!optionalDate(v?.date)) out.push(`${at} version ${j + 1} date must be a date (YYYY-MM-DD).`);
        });
    });
    return out;
}

/** The day the document's current term ends on or after `on` (each renewal moves it by its term), or null. */
function currentEnd(doc, on) {
    if (!validDate(doc.expires)) return null;
    let end = doc.expires;
    const term = parseTerm(doc.renewal);
    if (term) for (let i = 0; end < on && i < 10000; i++) end = addTerm(end, term);
    return end;
}

/**
 * Each document with what the view computes, as of `on`: `state` (`draft`, `review`, `out-for-signature`,
 * `terminated`, `superseded`, else from the dates: `not-yet-effective`, `in-effect`, `expired`; `unknown`, with
 * `why`, when the file states no status or declares it unknown: never `draft` by default), `ends` (the end of
 * its current term), `renews` (true when it renews at `ends`), `unsigned` (parties with no signature), `strangers`
 * (signatures for a party it does not name), `noEvidence` (signatures with no evidence ref) and `problems`
 * ({ key, values }: the shell says them).
 */
export function paperStates(company, { on }) {
    return (company?.papers ?? []).map((doc, index) => {
        const status = typeof doc.status === 'string' ? doc.status : null, parties = doc.parties ?? [], signatures = doc.signatures ?? [];
        const signed = new Set(signatures.map(s => s.party));
        const unsigned = parties.filter(p => !signed.has(p));
        const strangers = signatures.filter(s => parties.length && !parties.includes(s.party)).map(s => s.party);
        const noEvidence = signatures.filter(s => !text(s.evidence)).map(s => s.party);
        const ends = ENDED.includes(status) ? null : currentEnd(doc, on);
        const renews = !!(ends && parseTerm(doc.renewal));
        let state = status ?? 'unknown';
        const why = status ? null : unknownWhy(doc.status) ?? 'the file states no status';
        if (status === 'signed')
            state = validDate(doc.effective) && doc.effective > on ? 'not-yet-effective'
                : validDate(doc.expires) && !renews && doc.expires < on ? 'expired' : 'in-effect';
        const problems = [];
        if (status === 'signed' && unsigned.length) problems.push({ key: 'unsignedParty', values: { parties: unsigned.join(', ') } });
        for (const p of strangers) problems.push({ key: 'strangerSignature', values: { party: p } });
        if (status === 'signed' && !signatures.length) problems.push({ key: 'noSignatures', values: {} });
        return { ...doc, index, status, state, ...(why ? { why } : {}), ends, renews, unsigned, strangers, noEvidence, problems };
    });
}

/**
 * What falls due from the documents in [from, to], in the shape `deadlines()` gives (`source: 'papers'`, `ref` the
 * document's file): each end of a term (an expiry, or a renewal when it renews) and the last day to give notice
 * before it (`noticeDays`). A terminated or superseded document gives none. Sorted by date.
 */
export function paperDeadlines(company, { from, to }) {
    const out = [];
    for (const doc of company?.papers ?? []) {
        if (ENDED.includes(doc.status) || !validDate(doc.expires)) continue;
        const term = parseTerm(doc.renewal), notice = /^\d+$/.test(String(doc.noticeDays ?? '')) ? +doc.noticeDays : null;
        const title = doc.title || doc.file.split('/').pop(), slug = fileStem(title).toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const base = { jurisdiction: doc.jurisdiction ?? '', jurisdictionName: null, authority: null, url: null, amount: null, sources: [], applies: 'yes', source: 'papers', ref: doc.file, paper: title, kind: doc.kind };
        // Each end of a term that lies in the window, or whose notice day does.
        for (let end = doc.expires, i = 0; end && i < 10000; end = term ? addTerm(end, term) : null, i++) {
            const noticeDay = notice === null ? null : addDays(end, -notice);
            if ((noticeDay ?? end) > to) break;
            if (end >= from && end <= to)
                out.push({ ...base, key: `paper:${slug}:${term ? 'renews' : 'expires'}:${end}`, id: `${slug}-${term ? 'renews' : 'expires'}`, name: term ? 'renews' : 'expires', what: term ? 'renews' : 'expires', date: end, note: null });
            if (noticeDay && noticeDay >= from && noticeDay <= to)
                out.push({ ...base, key: `paper:${slug}:notice:${end}`, id: `${slug}-notice`, name: 'last day to give notice', what: 'notice', date: noticeDay, ends: end, note: null });
            if (!term) break;
        }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/** The values a template's placeholders take from a company, `null` where the company does not say. */
export function templateValues(company, { date, title, parties = [] }) {
    const e = company?.entity;
    return { company: company?.name ?? null, entity: e?.name || company?.name || null, jurisdiction: e?.jurisdiction ?? null, date: date ?? null, title: title ?? null, parties: parties.length ? parties.join(', ') : null };
}
/** A template's text with each `{{name}}` it has a value for replaced; a placeholder with no value stays, so a reader sees it. */
export const fillTemplate = (template, values) => String(template ?? '').replace(/\{\{\s*([a-z]+)\s*\}\}/g, (all, k) => (values?.[k] ?? null) === null ? all : String(values[k]));

/** A free Markdown file name for a document's title among `taken` (names in its folder). */
export function paperFileName(title, taken) {
    const stem = fileStem(title);
    for (let i = 1; ; i++) { const n = `${stem}${i > 1 ? ` ${i}` : ''}.md`; if (!taken.has(n)) return n; }
}
