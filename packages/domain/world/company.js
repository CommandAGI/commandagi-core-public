/**
 * A company is one file, `<Name>.company.tsx` (docs/formats.md § companies), anywhere in a person's home. It points at the
 * company's own files by refs, and may turn on the optional standard: books as an hledger journal, the cap table as an
 * Open Cap Table Format folder, people as vCards with one engagement file each, filing deadlines as iCalendar events,
 * registrations inline, and matters as the contract's `.case.tsx` / `.rfc.tsx` files. Pure: no DOM, no storage, no network.
 *
 * Everything shown is computed on view from those files; nothing derived is written back. What is due comes from the
 * jurisdiction catalog (`global/jurisdictions/<code>.json`) with its source and authority. It never says a company
 * is compliant: where a fact is missing, the answer is "unknown". It is not legal advice.
 */
import { md5Hex } from './protocols/digest.js';
import { jurisdictionChain } from './jurisdictions.js';
import { PRODUCT_SCHEMES, businessCodes, classificationProblems } from './classification.js';
import { codeFile } from './catalogs.js';
// Each area of the substrate checks its own fields (docs/company-substrate.md § how an area joins the company).
import { validateSubsidiaries } from './company-entities.js';
import { validatePapers } from './company-papers.js';
import { validateFinance } from './company-finance.js';
import { validateFormation } from './company-formation.js';
import { validatePeopleOps } from './company-people.js';
import { vestingSchedule, vestedBy, valuationsOf, validateRounds } from './company-equity.js';
import { validateBrandRefs } from './company-brand.js';
import { validateGovernance } from './company-governance.js';
import { isUnknown, known, unknownWhy } from './facts.js';
import { events as icsEvents } from './agenda.js';
import { validateDeals } from './company-deals.js';

export const COMPANY_FORMAT = 'commandagi-company';
export const ENGAGEMENT_FORMAT = 'commandagi-engagement';
export const COMPANY_EXT = '.company.tsx', ENGAGEMENT_EXT = '.engagement.json';
/** A trademark or a patent is an IP asset and insurance a policy (./company-governance.js), not a registration. */
export const REGISTRATION_KINDS = Object.freeze(['tax-id', 'license', 'permit', 'bank-account', 'other']);
export const ENGAGEMENT_KINDS = Object.freeze(['employee', 'contractor', 'officer', 'director', 'advisor', 'other']);
export const PAY_PER = Object.freeze(['hour', 'day', 'week', 'month', 'year', 'project']);
/** Where a product is: designed and not sold, taking pre-orders, on sale, no longer sold. */
export const PRODUCT_STATUSES = Object.freeze(['design', 'pre-order', 'selling', 'discontinued']);
export const CHARTS = Object.freeze(['us-gaap', 'ifrs', 'uk-frs102', 'de-skr03', 'fr-pcg', 'cn-cas', 'jp-gaap', 'generic']);
/** The OCF release the files we write follow (github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF). */
export const OCF_VERSION = '1.2.0';
/** Mail, phone lines and mailing services are decoupled from companies: a company never names one. */
const DECOUPLED = ['mail', 'mailbox', 'email', 'phone', 'phoneLine', 'phoneLines', 'mailing'];

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MMDD = /^(\d{2})-(\d{2})$/;
const CODE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?)?(-[a-z0-9][a-z0-9-]{0,47})?)$/;

// ── dates (UTC calendar days, as YYYY-MM-DD) ───────────────────────────────────────────────────────────────────────────
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysIn = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
const pad = (n, w = 2) => String(n).padStart(w, '0');
/** A date with its day clamped to the month (Feb 30 → Feb 28 or 29), month carried across years. */
export function ymd(y, m, d) {
    y += Math.floor((m - 1) / 12);
    m = ((m - 1) % 12 + 12) % 12 + 1;
    return `${pad(y, 4)}-${pad(m)}-${pad(Math.min(Math.max(d, 1), daysIn(y, m)))}`;
}
export const parseDate = s => { const m = DATE.exec(String(s ?? '')); return m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= daysIn(+m[1], +m[2]) ? { y: +m[1], m: +m[2], d: +m[3] } : null; };
export const validDate = s => !!parseDate(s);
const validMmdd = s => { const m = MMDD.exec(String(s ?? '')); return !!m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= daysIn(2000, +m[1]); };
export function addDays(date, n) {
    const { y, m, d } = parseDate(date), t = new Date(Date.UTC(y, m - 1, d + n));
    return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** The day of the week of a date: 0 is Sunday. */
export const weekday = date => { const { y, m, d } = parseDate(date); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const WEEKDAY_OF = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
/**
 * The dates a holiday rule falls on in year `y` (a jurisdiction file's `holidays`, docs/formats.md § jurisdictions).
 * A fixed date also gives the day it is observed when it falls on a weekend: the Friday before, or the Monday after
 * (5 U.S.C. § 6103 for the US federal holidays). A weekday rule (the third Monday in January) gives its one date.
 */
export function holidayDates(rule, y) {
    if (!plain(rule) || !(rule.month >= 1 && rule.month <= 12)) return [];
    if (rule.day !== undefined) {
        const nominal = ymd(y, rule.month, rule.day), wd = weekday(nominal);
        return wd === 6 ? [addDays(nominal, -1), nominal] : wd === 0 ? [nominal, addDays(nominal, 1)] : [nominal];
    }
    const want = WEEKDAY_OF[rule.weekday], first = parseDate(ymd(y, rule.month, 1)), lead = (want - weekday(ymd(first.y, first.m, 1)) + 7) % 7;
    if (rule.nth === -1) {
        const last = parseDate(ymd(y, rule.month, daysIn(y, rule.month)));
        return [ymd(last.y, last.m, last.d - ((weekday(ymd(last.y, last.m, last.d)) - want + 7) % 7))];
    }
    const d = 1 + lead + 7 * (rule.nth - 1);
    return d <= daysIn(y, rule.month) ? [ymd(y, rule.month, d)] : [];
}
/** Whether `date` is one the `rules` make a holiday, as a question asked once per date. */
export function holidayLookup(rules = []) {
    const years = new Map();
    return date => {
        const y = String(date).slice(0, 4);
        if (!years.has(y)) years.set(y, new Set(rules.flatMap(r => holidayDates(r, +y))));
        return years.get(y).has(date);
    };
}
/** Whether `date` is a business day: not a Saturday or Sunday, and not a holiday. */
export const isBusinessDay = (date, holiday = () => false) => weekday(date) % 6 !== 0 && !holiday(date);
/** The first business day on or after `date` (a due date moves off a weekend or holiday, never onto one). */
export function nextBusinessDay(date, holiday = () => false) {
    let d = date;
    for (let i = 0; i < 31 && !isBusinessDay(d, holiday); i++) d = addDays(d, 1);
    return d;
}
/** `n` business days after `date` (the day after it is the first). */
export function addBusinessDays(date, n, holiday = () => false) {
    let d = date;
    for (let i = 0; i < n; i++) d = nextBusinessDay(addDays(d, 1), holiday);
    return d;
}
/**
 * The day a fiscal year ends, from the day it starts. A catalog file's `fiscalYearDefault` is a start ("01-01": the
 * calendar year), and deadlines and the books read a year END, so the default is turned over before use.
 */
export const fiscalYearEndOf = start => { const m = MMDD.exec(String(start ?? '')); return m ? ymd(2000, +m[1] - 1, 31).slice(5) : null; };

// ── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The problems with a company (what its code declares) as sentences (empty: valid). Unknown keys are kept, not refused.
 * A fact declared unknown (`{ unknown: "<why>" }`, ./facts.js) is checked as absent, so it is never a problem: the
 * entity's jurisdiction too. It is an open fact (`openFacts`), which the panes list.
 */
/**
 * The legal profile (docs/company-substrate.md § the legal profile): `website`, the addresses by purpose, the listings,
 * the classes of stock and the beneficial owners. A count is a whole number of shares; a percent is from 0 to 100. A
 * field the file declares unknown (`raw`, before `known`) is open, not missing.
 */
function validateProfile(c, raw) {
    const out = [];
    const count = v => v === undefined || (Number.isInteger(Number(v)) && Number(v) >= 0);
    if (c.website !== undefined && !/^https:\/\/\S+$/.test(String(c.website))) out.push('website must be an https link.');
    const list = (field, check) => {
        if (c[field] === undefined) return;
        if (!Array.isArray(c[field])) return void out.push(`${field} must be a list.`);
        c[field].forEach((x, i) => (plain(x) ? check(x, `${field} ${i + 1}`, i) : out.push(`${field} ${i + 1} must be an object.`)));
    };
    // `known` drops a list's unknown items, so the raw list is read the same way.
    const open = (field, i, k) => Array.isArray(raw?.[field]) && isUnknown(raw[field].filter(x => !isUnknown(x))[i]?.[k]);
    list('addresses', (a, at, i) => {
        for (const k of ['kind', 'line1', 'country']) if (!text(a[k]) && !open('addresses', i, k)) out.push(`${at} must have ${k}.`);
    });
    list('listings', (l, at, i) => {
        for (const k of ['venue', 'symbol']) if (!text(l[k]) && !open('listings', i, k)) out.push(`${at} must have ${k}.`);
        if (l.since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(l.since))) out.push(`${at} since must be a date (YYYY-MM-DD).`);
    });
    list('stock', (s, at) => {
        if (!text(s.kind)) out.push(`${at} must name its class (kind).`);
        for (const k of ['authorized', 'issued', 'reserved']) if (!count(s[k])) out.push(`${at} ${k} must be a whole number of shares.`);
        if (count(s.authorized) && Number(s.issued ?? 0) + Number(s.reserved ?? 0) > Number(s.authorized)) out.push(`${at}: issued and reserved exceed authorized.`);
    });
    list('owners', (o, at) => {
        if (!text(o.name)) out.push(`${at} must have a name.`);
        const p = Number(o.percent);
        if (!(p > 0 && p <= 100)) out.push(`${at} percent must be greater than 0 and at most 100.`);
    });
    const held = (c.owners ?? []).reduce((sum, o) => sum + (Number(o?.percent) || 0), 0);
    if (held > 100) out.push(`the owners hold ${held} percent: more than 100.`);
    return out;
}

export function validateCompany(raw) {
    const out = [];
    if (!plain(raw)) return ['A company must be an object.'];
    const c = known(raw);
    if (c.format !== COMPANY_FORMAT) out.push(`format must be "${COMPANY_FORMAT}".`);
    if (!text(c.name)) out.push('name must be text.');
    if (c.about !== undefined && typeof c.about !== 'string') out.push('about must be text.');
    // What kind of business it is (./classification.js): the compliance register reads its business codes.
    out.push(...classificationProblems(c));
    // Where the company receives post: the address its commercial mail carries (CAN-SPAM, CASL; docs/outreach.md § compliance).
    if (c.postalAddress !== undefined && !text(c.postalAddress)) out.push('postalAddress must be text.');
    for (const k of DECOUPLED) if (k in c) out.push(`a company names no ${k}: mail, phone lines and mailing are separate from companies.`);
    out.push(...validateProfile(c, raw));
    if (!Array.isArray(c.files) || !c.files.every(text)) out.push('files must be a list of refs.');
    if (c.dashboard !== undefined && c.dashboard !== null && !text(c.dashboard)) out.push('dashboard must be a ref or null.');
    // The banner of the company's profile: a ref to a picture (relative to the file) or a colour (`#1f6feb`).
    if (c.banner !== undefined && !text(c.banner)) out.push('banner must be a ref to a picture or a colour.');
    if (c.entity !== undefined && c.entity !== null) {
        const e = c.entity;
        if (!plain(e)) out.push('entity must be an object or null.');
        else {
            if (!isUnknown(raw.entity.jurisdiction) && !CODE.test(e.jurisdiction ?? '')) out.push('entity.jurisdiction must be a jurisdiction code (US-DE, GB, XX …), or unknown with why.');
            if (e.form !== undefined && e.form !== null && !text(e.form)) out.push('entity.form must be a form id or null.');
            if (e.name !== undefined && e.name !== null && !text(e.name)) out.push('entity.name must be text.');
            if (e.formed !== undefined && e.formed !== null && !validDate(e.formed)) out.push('entity.formed must be a date (YYYY-MM-DD) or null.');
            if (e.fiscalYearEnd !== undefined && e.fiscalYearEnd !== null && !validMmdd(e.fiscalYearEnd)) out.push('entity.fiscalYearEnd must be "MM-DD" or null.');
            if (e.ids !== undefined && (!plain(e.ids) || !Object.values(e.ids).every(v => typeof v === 'string'))) out.push('entity.ids must map an id name to its text.');
            if (e.operatesIn !== undefined && (!Array.isArray(e.operatesIn) || !e.operatesIn.every(x => CODE.test(x)))) out.push('entity.operatesIn must be a list of jurisdiction codes.');
            if (e.taxClassification !== undefined && e.taxClassification !== null && !text(e.taxClassification)) out.push('entity.taxClassification must be an id or null.');
            if (e.conditions !== undefined && (!plain(e.conditions) || !Object.values(e.conditions).every(v => typeof v === 'boolean'))) out.push('entity.conditions must map a condition to true or false.');
        }
    }
    const s = c.standard;
    if (!plain(s) || typeof s.enabled !== 'boolean') out.push('standard must be { "enabled": true, … } or { "enabled": false }.');
    else if (s.enabled) {
        for (const k of ['books', 'captable', 'people', 'calendar', 'matters'])
            if (s[k] !== null && s[k] !== undefined && !text(s[k])) out.push(`standard.${k} must be a ref or null.`);
        if (!Array.isArray(s.registrations ?? [])) out.push('standard.registrations must be a list.');
        else (s.registrations ?? []).forEach((r, i) => {
            const at = `registration ${i + 1}`;
            if (!plain(r)) return void out.push(`${at} must be an object.`);
            if (!REGISTRATION_KINDS.includes(r.kind)) out.push(`${at} kind must be one of ${REGISTRATION_KINDS.join(', ')}.`);
            if (r.jurisdiction !== undefined && r.jurisdiction !== null && !CODE.test(r.jurisdiction)) out.push(`${at} jurisdiction must be a code.`);
            for (const k of ['issued', 'expires']) if (r[k] !== undefined && r[k] !== null && r[k] !== '' && !validDate(r[k])) out.push(`${at} ${k} must be a date.`);
            if (r.file !== undefined && r.file !== null && !text(r.file)) out.push(`${at} file must be a ref.`);
        });
    }
    if (c.products !== undefined) {
        if (!Array.isArray(c.products)) out.push('products must be a list.');
        else c.products.forEach((x, i) => {
            if (!plain(x) || !text(x.name)) return void out.push(`product ${i + 1} needs a name.`);
            for (const k of ['id', 'about', 'maker', 'seller', 'status', 'file']) if (x[k] !== undefined && !text(x[k])) out.push(`product ${i + 1} ${k} must be text.`);
            if (x.status !== undefined && !PRODUCT_STATUSES.includes(x.status)) out.push(`product ${i + 1} status must be one of ${PRODUCT_STATUSES.join(', ')}.`);
            out.push(...classificationProblems(x, { at: `product ${i + 1}`, schemes: PRODUCT_SCHEMES }));
        });
    }
    if (c.relationships !== undefined && (!text(c.relationships) || !/\.csv$/i.test(c.relationships))) out.push('relationships must be a ref to a relationships.csv.');
    out.push(...validateSubsidiaries(c), ...validatePapers(c), ...validateFormation(c), ...validateRounds(c), ...validateBrandRefs(c));
    out.push(...validateFinance(c.finance));
    out.push(...validatePeopleOps(c));
    // Seats, the compliance register, IP, insurance and votes (./company-governance.js).
    out.push(...validateGovernance(c, raw));
    // The sales pipeline (./company-deals.js).
    out.push(...validateDeals(c));
    return out;
}
/** A file name's stem without its two extensions (the company kind and the language), with no folders or leading dot. */
export const companyStem = fileName => String(fileName ?? '').split('/').pop().replace(codeFile('\\.company', 'i'), '').replace(/^\.+/, '').trim() || 'Company';

/**
 * A new company (created in the app): the standard is on, and its files live in the folder named after the file
 * (`Northwind Survey.company.tsx` → `Northwind Survey/`). `folder` overrides that (an import names the existing folder).
 */
export function newCompany({ name, fileName, jurisdiction = null, form = null, legalName = null, formed = null, fiscalYearEnd = null, standard = true, folder = null }) {
    const base = (folder ?? `${companyStem(fileName ?? name)}/`).replace(/\/?$/, '/');
    return {
        format: COMPANY_FORMAT,
        name: String(name).trim(),
        about: '',
        files: [base],
        dashboard: null,
        entity: jurisdiction ? { jurisdiction, form: form || null, name: legalName || String(name).trim(), formed: formed || null, fiscalYearEnd: fiscalYearEnd || null, ids: {}, operatesIn: [] } : null,
        standard: standard ? {
            enabled: true,
            books: `${base}books/main.journal`,
            captable: `${base}captable/`,
            people: `${base}people/`,
            calendar: `${base}calendar/filings/`,
            registrations: [],
            matters: `${base}legal/`
        } : { enabled: false }
    };
}

/** A ref from the company file's folder: `{ path }` inside the same drive, or `{ address }` for an absolute address. */
export function resolveRef(companyPath, ref, { above = false } = {}) {
    if (typeof ref !== 'string' || !ref) return null;
    if (/^[a-z]+:\/\//.test(ref)) return { address: ref };
    if (ref.startsWith('/')) return null;
    const out = String(companyPath ?? '').split('/').slice(0, -1).filter(Boolean);
    for (const seg of ref.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            // `above`: a path may start above the company file's folder (`../Other/B.company.tsx`); the reader of the frame resolves it.
            if (!out.length || out.at(-1) === '..') { if (!above) return null; out.push('..'); }
            else out.pop();
        }
        else out.push(seg);
    }
    return { path: out.join('/') + (ref.endsWith('/') && out.length ? '/' : '') };
}

/**
 * The paths of `paths` (a listing: paths from the company file's folder) that `refs` name: a ref ending in `/` is a
 * folder and names every file under it, `./` the company file's own folder; any other ref names one file. A ref that
 * leaves the drive names none.
 */
export function filesUnder(companyPath, refs, paths) {
    const out = new Set();
    for (const ref of refs ?? []) {
        const r = resolveRef(companyPath, ref)?.path;
        if (r === undefined || r === null) continue;
        if (!ref.endsWith('/')) { if (paths.includes(r)) out.add(r); continue; }
        // The company file's own folder resolves to '': every path is under it.
        const dir = r === '' ? '' : r.replace(/\/?$/, '/');
        for (const p of paths) if (p.startsWith(dir)) out.add(p);
    }
    return [...out];
}
/** The statuses a task is closed in. */
export const CLOSED_TASK = Object.freeze(['done', 'cancelled']);
const DAY_MS = 86400000;
/**
 * A task's due time on this computer's clock: `at`, for ordering, and `end`, the first moment it is late. A time at
 * exactly UTC midnight is a calendar day (`dueAt="2026-11-12"`; the SDK's `timeText`): that date here, late when it ends.
 */
function dueTimes(doc) {
    const ms = typeof doc?.dueAt === 'number' ? doc.dueAt : doc?.dueAt ? Date.parse(doc.dueAt) : NaN;
    if (!Number.isFinite(ms)) return { at: Infinity, end: Infinity };
    if (ms % DAY_MS !== 0) return { at: ms, end: ms + 1 };
    const d = new Date(ms), day = n => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n).getTime();
    return { at: day(0), end: day(1) };
}
/** When a task falls due, for ordering tasks (`Infinity` with no due date). */
export const taskDueAt = doc => dueTimes(doc).at;
/** Whether a task's due time has passed at `now`; a calendar day is not late until it is over. */
export const taskOverdue = (doc, now) => dueTimes(doc).end <= now;

/**
 * The work pane's figures from the company's tasks (`{ path, doc }`, each as the task reader gives it): how many, how
 * many open, how many open past their due time (`now`, milliseconds), and the next six open ones, the one due first
 * first (a task with no due date after every dated one).
 */
export function workSummary(tasks, { now }) {
    const open = tasks.filter(t => !CLOSED_TASK.includes(t.doc.status));
    const at = t => taskDueAt(t.doc);
    return { total: tasks.length, open: open.length, overdue: open.filter(t => taskOverdue(t.doc, now)).length, next: [...open].sort((a, b) => at(a) - at(b)).slice(0, 6) };
}

/**
 * The files a person changed last, newest first: `files` are `{ path, mtime? }` from a drive's listing (`mtime` in
 * milliseconds since the epoch). A file the drive gives no time for comes after every file with one, in path order, so a
 * drive that lists no time (a hosted one) still lists its files. Pure: the listing stays the drive's business.
 */
export function recentFiles(files = []) {
    const time = f => typeof f?.mtime === 'number' && Number.isFinite(f.mtime) ? f.mtime : null;
    return [...files].sort((a, b) => {
        const ta = time(a), tb = time(b);
        if (ta !== null && tb !== null && ta !== tb) return tb - ta;
        if (ta !== null && tb === null) return -1;
        if (ta === null && tb !== null) return 1;
        return String(a.path ?? '').localeCompare(String(b.path ?? ''));
    });
}

// ── what falls due ─────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The conditions an obligation can name, as far as the files say: true / false where they say it, absent where they
 * do not (then the obligation's applicability is unknown). `entity.conditions` states a fact outright; engagements say
 * whether the company employs anyone or pays contractors (only that someone does: none recorded is not "none").
 */
export function knownConditions(company, people = null) {
    const facts = { ...(company.entity?.conditions ?? {}) };
    const active = (people?.engagements ?? []).filter(e => !e.end);
    if (facts.employer === undefined && active.some(e => e.kind === 'employee')) facts.employer = true;
    if (facts['pays-contractors'] === undefined && active.some(e => e.kind === 'contractor')) facts['pays-contractors'] = true;
    return facts;
}

/**
 * The dates in [from, to] on which `due` falls for this company, or { unknown: reason }. Each date is
 * `{ date, movedFrom? }`: a due date on a weekend or a listed holiday moves to the next business day (`due.roll`), and
 * `movedFrom` is the date the catalog names.
 */
function datesOf(due, { formed, fye, hires, holiday }, from, to) {
    const F = formed ? parseDate(formed) : null, y0 = parseDate(from).y - 1, y1 = parseDate(to).y + 1, out = [];
    const keep = d => {
        if (d < from || d > to || (formed && d < formed)) return;
        const date = due.roll === 'next-business-day' ? nextBusinessDay(d, holiday) : d;
        if (!out.some(x => x.date === date)) out.push(date === d ? { date } : { date, movedFrom: d });
    };
    switch (due.kind) {
        case 'annual': {
            if (due.firstYearAfterFormation !== undefined && !F) return { unknown: 'formation date unknown' };
            const first = F && due.firstYearAfterFormation !== undefined ? F.y + due.firstYearAfterFormation : y0;
            for (let y = Math.max(y0, first); y <= y1; y++) keep(ymd(y, due.month, due.day));
            return out;
        }
        case 'anniversary':
            if (!F) return { unknown: 'formation date unknown' };
            for (let y = Math.max(y0, F.y + 1); y <= y1; y++) {
                const m = F.m + due.monthsAfter;
                let d;
                if (due.window === 'month') d = ymd(y, m, 31);
                else if (due.window === 'month-start') d = ymd(y, m, 1);
                else if (due.window === 'quarter') { const s = parseDate(ymd(y, m, 1)); d = ymd(s.y, Math.ceil(s.m / 3) * 3, 31); }
                else d = ymd(y, m, F.d);
                keep(addDays(d, due.daysAfter ?? 0));
            }
            return out;
        case 'after-fiscal-year-end': {
            if (!fye) return { unknown: 'fiscal year end unknown' };
            const [fm, fd] = fye.split('-').map(Number);
            for (let y = y0 - 1; y <= y1; y++) {
                const end = ymd(y, fm, fd);
                if (formed && end < formed) continue;
                const day = due.day === 0 ? parseDate(end).d : due.day;
                keep(addDays(ymd(y, fm + due.months, day), due.daysAfter ?? 0));
            }
            return out;
        }
        case 'after-period-end': {
            const step = due.every === 'quarter' ? 3 : 1;
            for (let y = y0; y <= y1; y++)
                for (let m = step; m <= 12; m += step) {
                    const periodEnd = ymd(y, m, 31);
                    if (formed && periodEnd < formed) continue;
                    // The period ends on a month end, so its own last day carries across the months after it.
                    keep(addDays(ymd(y, m + due.months, 31), due.days));
                }
            return out;
        }
        case 'on-dates': {
            // A month of the tax year counts from the month after the fiscal year ends (month 1 = that month).
            const start = due.of === 'tax-year' ? (fye ? Number(fye.split('-')[0]) : null) : 0;
            if (start === null) return { unknown: 'fiscal year end unknown' };
            for (let y = y0 - 1; y <= y1 + 1; y++) for (const m of due.months) keep(ymd(y, start + m, due.day));
            return out;
        }
        case 'once': {
            // A rule counted in business days (Form I-9's three) skips weekends and the place's holidays.
            const after = event => typeof due.businessDays === 'number' ? addBusinessDays(event, due.businessDays, holiday) : addDays(event, due.withinDays);
            if (due.of === 'formation') {
                if (!F) return { unknown: 'formation date unknown' };
                keep(after(formed));
                return out;
            }
            if (hires === null) return { unknown: 'due after each hire; no people are recorded' };
            for (const h of hires) keep(after(h));
            return out;
        }
        case 'periodic': {
            const step = due.every === 'quarter' ? 3 : 1;
            for (let y = y0; y <= y1; y++)
                for (let m = step; m <= 12; m += step) {
                    const periodEnd = ymd(y, m, 31);
                    if (formed && periodEnd < formed) continue;
                    keep(ymd(y, m + 1, due.day));
                }
            return out;
        }
        case 'biennial':
            if (due.of === 'formation') {
                if (!F) return { unknown: 'formation date unknown' };
                for (let y = F.y + 2; y <= y1; y += 2) keep(ymd(y, F.m, 31));
                return out;
            }
            if (due.of === 'formation-year') {
                if (!F) return { unknown: 'formation date unknown' };
                const first = F.y + (due.firstYearAfterFormation ?? 2);
                for (let y = Math.max(y0, first); y <= y1; y++) if ((y - first) % 2 === 0) keep(ymd(y, due.month, due.day));
                return out;
            }
            for (let y = y0; y <= y1; y++) if ((y % 2 === 1) === (due.of === 'odd-years')) keep(ymd(y, due.month, due.day));
            return out;
        default:
            return { unknown: `the catalog's due kind "${due?.kind}" is not one this app reads` };
    }
}

/**
 * What falls due for `company` between `from` and `to` (YYYY-MM-DD), from the catalog's files for the company's
 * jurisdictions (where it was formed and every place it operates in) and the files above them. → { due: [entry],
 * unknown: [entry], problems: [sentence] }, `due` sorted by date. An entry carries its obligation's authority, url,
 * amount, note and sources, and `applies: 'yes' | 'unknown'` (with `why`): an obligation whose form or condition the
 * files do not settle is listed as unknown, never dropped and never counted as met.
 */
export function deadlines(company, catalog, { from, to, people = null }) {
    const due = [], unknown = [], problems = [], e = company?.entity;
    if (!e) return { due, unknown, problems: ['the company names no entity: no jurisdiction, so the catalog says nothing is due'] };
    if (!e.jurisdiction) return { due, unknown: [{ key: 'entity:jurisdiction', jurisdiction: '', name: 'what the entity\'s jurisdiction requires', date: null, applies: 'unknown', why: 'the jurisdiction is unknown', sources: [] }], problems };
    const facts = knownConditions(company, people);
    const hires = people ? (people.engagements ?? []).filter(x => x.kind === 'employee' && validDate(x.start)).map(x => x.start) : null;
    let formationChain = null;
    try { formationChain = new Set(jurisdictionChain(e.jurisdiction, c => catalog[c]).map(j => j.code)); } catch { /* Missing catalog is reported below. */ }
    const seen = new Set();
    for (const code of [e.jurisdiction, ...(e.operatesIn ?? [])]) {
        let chain;
        try { chain = jurisdictionChain(code, c => catalog[c]); }
        catch (err) { problems.push(err.message); unknown.push({ key: `${code}:catalog`, jurisdiction: code, name: `what ${code} requires`, date: null, applies: 'unknown', why: err.message, sources: [] }); continue; }
        const fye = e.fiscalYearEnd || fiscalYearEndOf(chain.map(j => j.fiscalYearDefault).find(Boolean)) || null;
        // The holidays of the place and the places above it: a due date moves off one (docs/formats.md § jurisdictions).
        const holiday = holidayLookup(chain.flatMap(j => j.holidays ?? []));
        for (const j of chain)
            for (const o of j.obligations ?? []) {
                const key = `${j.code}:${o.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const why = [];
                if (o.origin) {
                    if (!formationChain) why.push('jurisdiction of formation unknown');
                    else if (formationChain.has(j.code) !== (o.origin === 'domestic')) continue;
                }
                const all = o.appliesTo?.includes('*');
                if (!all) {
                    if (!e.form && !e.taxClassification) why.push('the entity form is not recorded');
                    else if (!o.appliesTo?.includes(e.form) && !o.appliesTo?.includes(e.taxClassification)) continue;
                }
                // An industry obligation applies to a company of one of its codes, matched by prefix (naics:4811 ⊃ naics:481111).
                if (o.industries) {
                    const mine = businessCodes(company.codes);
                    if (!mine.length) why.push('the company\'s industry is not recorded');
                    else if (!o.industries.some(p => mine.some(c => c.startsWith(p)))) {
                        // A code broader than the obligation's (naics:48 beside naics:4811) does not settle it.
                        if (!o.industries.some(p => mine.some(c => p.startsWith(c)))) continue;
                        why.push('the company\'s industry code is broader than the codes the obligation names');
                    }
                }
                if (o.condition) {
                    if (facts[o.condition] === false) continue;
                    if (facts[o.condition] !== true) why.push(`applies only if "${o.condition}", which the files do not say`);
                }
                const base = { key, id: o.id, name: o.name, jurisdiction: j.code, jurisdictionName: j.name, authority: o.authority, url: o.url, amount: o.amount ?? null, note: o.note ?? null, sources: o.sources ?? [], due: o.due, applies: why.length ? 'unknown' : 'yes', ...(why.length ? { why: why.join('; ') } : {}) };
                const dates = datesOf(o.due, { formed: e.formed || null, fye, hires, holiday }, from, to);
                if (!Array.isArray(dates)) unknown.push({ ...base, date: null, applies: 'unknown', why: [dates.unknown, ...why].join('; ') });
                else for (const d of dates) due.push({ ...base, ...d });
            }
    }
    due.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    return { due, unknown, problems };
}

// ── books: an hledger journal (the subset this app reads) ─────────────────────────────────────────────────────────
/** Amounts are integers of 10⁻⁸ of a unit (BigInt): the sums are exact. */
export const SCALE = 8;
const ONE = 10n ** BigInt(SCALE);
const TYPE_LETTER = { a: 'A', asset: 'A', assets: 'A', l: 'L', liability: 'L', liabilities: 'L', e: 'E', equity: 'E', r: 'R', revenue: 'R', revenues: 'R', income: 'R', x: 'X', expense: 'X', expenses: 'X', c: 'C', cash: 'C', v: 'V', conversion: 'V' };
/** hledger's own guesses from a top-level name, when nothing declares the type. */
function typeFromName(name) {
    const n = name.toLowerCase();
    if (/^assets?(:|$)/.test(n)) return /^assets?:(.*:)?(cash|bank|banks|checking|savings?|current)(:|$)/.test(n) ? 'C' : 'A';
    if (/^(debts?|liabilit(y|ies))(:|$)/.test(n)) return 'L';
    if (/^equity(:|$)/.test(n)) return 'E';
    if (/^(income|revenues?)(:|$)/.test(n)) return 'R';
    if (/^expenses?(:|$)/.test(n)) return 'X';
    return null;
}
/** A number as written ("1,234.56", "1.234,56" with decimal mark ","), → BigInt at SCALE, or null. */
export function parseQuantity(raw, decimalMark = null) {
    let s = String(raw).replace(/[\s_']/g, '');
    if (!/^[+-]?(\d[\d.,]*|[.,]\d+)$/.test(s)) return null;
    const neg = s.startsWith('-');
    s = s.replace(/^[+-]/, '');
    let mark = decimalMark;
    if (!mark) {
        const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
        if (lastDot >= 0 && lastComma >= 0) mark = lastDot > lastComma ? '.' : ',';
        else if (lastComma >= 0) mark = /^\d{1,3}(,\d{3})+$/.test(s) ? '.' : ',';
        else mark = /^\d{1,3}(\.\d{3}){2,}$/.test(s) ? ',' : '.';
    }
    const group = mark === '.' ? ',' : '.';
    s = s.split(group).join('');
    const [int, frac = '', extra] = s.split(mark);
    if (extra !== undefined || frac.length > SCALE) return null;
    const q = BigInt(int || '0') * ONE + BigInt((frac + '0'.repeat(SCALE)).slice(0, SCALE) || '0');
    return neg ? -q : q;
}
const COMMODITY = String.raw`("[^"]+"|[^\s\d.,;"@=+\-*()]+)`;
const AMOUNT = new RegExp(String.raw`^([+-])?\s*(?:${COMMODITY}\s*)?([+-])?\s*(\d[\d.,']*|[.,]\d+)\s*(?:${COMMODITY})?$`);
/** "$1,000.00", "-$5", "$-5", "10 USD", "USD 10", "€5", "1.000,00 EUR" → { commodity, q, style } or null. */
export function parseAmount(raw, decimalMark = null) {
    const m = AMOUNT.exec(String(raw).trim());
    if (!m || (m[2] && m[5])) return null;
    const q = parseQuantity(m[4], decimalMark);
    if (q === null) return null;
    const commodity = (m[2] ?? m[5] ?? '').replace(/^"|"$/g, '');
    return { commodity, q: (m[1] === '-') !== (m[3] === '-') ? -q : q, style: m[2] ? 'prefix' : 'suffix' };
}
/** A quantity as text with `places` decimals at least (more when it has them), digits grouped by ",". */
export function formatQuantity(q, places = 2) {
    const neg = q < 0n, abs = neg ? -q : q;
    const int = (abs / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    let frac = (abs % ONE).toString().padStart(SCALE, '0').replace(/0+$/, '');
    if (frac.length < places) frac = frac.padEnd(places, '0');
    return `${neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`;
}
/** An amount as a person reads it: "$1,234.00", "1,234.00 EUR". */
export function formatAmount(q, commodity = '', places = 2) {
    const n = formatQuantity(q, places);
    if (!commodity) return n;
    if (commodity.length === 1 && !/[A-Za-z]/.test(commodity)) return n.startsWith('-') ? `-${commodity}${n.slice(1)}` : `${commodity}${n}`;
    return `${n} ${/[\s\d]/.test(commodity) ? `"${commodity}"` : commodity}`;
}
/**
 * A catalog amount (`docs/formats.md` § jurisdictions) as a person reads it: "300 USD", "≥ 100 USD", "≥ 300 – ≤ 3,000
 * USD". With no number stated it is its note, or nothing: a figure is never made up.
 */
export function amountText(amount) {
    if (!plain(amount)) return '';
    const cur = String(amount.currency ?? '').trim(), n = q => formatQuantity(parseQuantity(String(q), '.') ?? 0n, 0);
    const least = amount.minimum !== undefined && amount.minimum !== null ? `≥ ${n(amount.minimum)}` : null;
    const most = amount.maximum !== undefined && amount.maximum !== null ? `≤ ${n(amount.maximum)}` : null;
    const fixed = amount.fixed !== undefined && amount.fixed !== null ? n(amount.fixed) : null;
    const numbers = fixed ? [fixed] : [least, most].filter(Boolean);
    return numbers.length ? `${numbers.join(' – ')}${cur ? ` ${cur}` : ''}` : text(amount.note) ? amount.note : '';
}
const stripComment = line => { let quote = false; for (let i = 0; i < line.length; i++) { if (line[i] === '"') quote = !quote; else if (!quote && line[i] === ';') return [line.slice(0, i), line.slice(i + 1)]; } return [line, '']; };
const HEADER = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:=\S+)?(?:\s+([*!]))?(?:\s+\(([^)]*)\))?\s*(.*)$/;

/** The intervals a periodic transaction may recur on, as the journal and the panel spell them. */
export const PERIODS = Object.freeze(['daily', 'weekly', 'monthly', 'quarterly', 'yearly']);
const PERIOD_WORD = { daily: ['day', 1], weekly: ['week', 1], monthly: ['month', 1], quarterly: ['quarter', 1], yearly: ['year', 1], annually: ['year', 1] };
const PERIOD_UNIT = { day: 'day', days: 'day', week: 'week', weeks: 'week', month: 'month', months: 'month', quarter: 'quarter', quarters: 'quarter', year: 'year', years: 'year' };
/**
 * An hledger period expression → { every, unit, from, to, rest } or null: `monthly`, `every 2 weeks`, `daily from
 * 2026-01-01 to 2026-12-31`, and the words after the expression (`rest`: a periodic transaction's description).
 * `from` and `to` are dates; an expression this reader does not know is null (the caller says so).
 */
export function parsePeriod(expression) {
    const words = String(expression ?? '').trim().split(/\s+/).filter(Boolean);
    let i = 0, every = 1, unit = null;
    const word = PERIOD_WORD[(words[0] ?? '').toLowerCase()];
    if (word) { [unit, every] = word; i = 1; }
    else if ((words[0] ?? '').toLowerCase() === 'every') {
        i = 1;
        if (/^\d+$/.test(words[i] ?? '')) { every = +words[i]; i++; }
        unit = PERIOD_UNIT[(words[i] ?? '').toLowerCase()] ?? null;
        if (!unit || every < 1) return null;
        i++;
    }
    else return null;
    let from = null, to = null;
    while (i < words.length) {
        const w = words[i].toLowerCase();
        if (w === 'from' && validDate(words[i + 1])) { from = words[i + 1]; i += 2; }
        else if (w === 'to' && validDate(words[i + 1])) { to = words[i + 1]; i += 2; }
        else break;
    }
    return { every, unit, from, to, rest: words.slice(i).join(' ') };
}
/**
 * The dates a periodic transaction falls on between `from` and `to` (both included). A month (or quarter, year) step
 * keeps the anchoring day of the month and clamps it to a shorter month, so the 31st gives the 28th or 29th and then
 * the 31st again. A day or week step counts from the expression's own `from`, else the window's.
 */
export function periodDates(period, { from, to }) {
    const start = period.from && period.from > from ? period.from : from;
    const end = period.to && period.to < to ? period.to : to;
    const anchor = parseDate(period.from ?? from), out = [];
    if (!anchor || start > end) return out;
    const months = period.unit === 'month' ? period.every : period.unit === 'quarter' ? 3 * period.every : period.unit === 'year' ? 12 * period.every : 0;
    const base = period.from ?? from, days = period.unit === 'week' ? 7 * period.every : period.every;
    for (let n = 0; n < 4800; n++) {
        const date = months ? ymd(anchor.y, anchor.m + n * months, anchor.d) : addDays(base, n * days);
        if (date > end) break;
        if (date >= start) out.push(date);
    }
    return out;
}

/**
 * An auto posting rule's query → [{ kind, value, pattern, negate }], or null when a term is not one this reader knows.
 * hledger's query terms: a bare term or `acct:` / `account:` is a case-insensitive pattern on the posting's account,
 * `desc:` / `description:` on the transaction's description, `date:` its exact date; `not:` negates the term after it.
 * Words may be quoted.
 */
export function parseJournalQuery(text) {
    const words = [];
    let cur = '', quote = null;
    for (const ch of String(text ?? '')) {
        if (quote) { if (ch === quote) quote = null; else cur += ch; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (/\s/.test(ch)) { if (cur) words.push(cur); cur = ''; }
        else cur += ch;
    }
    if (cur) words.push(cur);
    if (!words.length) return null;
    const terms = [];
    for (let w of words) {
        const negate = /^not:/i.test(w);
        if (negate) w = w.slice(4);
        // The other query types hledger has (an amount, a tag, a status …) are not read here: say so, never ignore one.
        if (/^(amt|cur|date2|status|code|payee|note|tag|type|depth|real|empty|expr|sym|inacct):/i.test(w)) return null;
        const key = /^(acct|account|desc|description|date):/i.exec(w)?.[1]?.toLowerCase() ?? null;
        const value = key ? w.slice(key.length + 1) : w;
        if (!value) return null;
        if (key === 'date') {
            if (!validDate(value)) return null;
            terms.push({ kind: 'date', value, negate });
            continue;
        }
        let pattern;
        try { pattern = new RegExp(value, 'i'); } catch { return null; }
        terms.push({ kind: key === 'desc' || key === 'description' ? 'description' : 'account', value, pattern, negate });
    }
    return terms;
}
/** Does every term of a query hold for this posting of this transaction? */
function queryMatches(terms, t, p) {
    for (const term of terms) {
        const hit = term.kind === 'account' ? term.pattern.test(p.account) : term.kind === 'description' ? term.pattern.test(t.description ?? '') : t.date === term.value;
        if (hit === term.negate) return false;
    }
    return true;
}
/**
 * The amounts an auto posting gives a matched posting: a bare number keeps the matched commodity, an amount with a
 * commodity is used as it is, `*N` multiplies the matched amount (rounding half away from zero) and `*C` also
 * replaces its commodity. → [{ commodity, q }] or null when the matched posting has no amount to take.
 */
function autoAmounts(template, matched) {
    const have = matched.amounts ?? (matched.amount ? [matched.amount] : []);
    if (!have.length) return null;
    if (template.multiplier) return have.map(a => ({ commodity: template.multiplier.commodity || a.commodity, q: divRound(a.q * template.multiplier.q, ONE) }));
    if (!template.amount.commodity) return have.map(a => ({ commodity: a.commodity, q: template.amount.q }));
    return [{ commodity: template.amount.commodity, q: template.amount.q, style: template.amount.style }];
}
/**
 * Add each rule's postings below every posting of `t` that its query matches (hledger's `=` rules, as `--auto` applies
 * them). `%account` in a rule's account is the matched account. A posting this adds is marked `generated` with the rule.
 */
function applyAutoPostings(rules, t, problems) {
    if (!rules.length || !t.postings?.length) return t;
    const out = [];
    for (const p of t.postings) {
        out.push(p);
        if (p.generated) continue;
        for (const rule of rules)
            if (queryMatches(rule.terms, t, p))
                for (const template of rule.postings) {
                    const amounts = autoAmounts(template, p);
                    if (!amounts) { problems?.push({ line: template.line, message: `an auto posting needs an amount on the posting it matches: ${p.account} has none` }); continue; }
                    const gen = { account: template.account.split('%account').join(p.account), virtual: template.virtual, generated: rule.query, line: template.line };
                    if (amounts.length === 1) gen.amount = amounts[0];
                    else gen.amounts = amounts;
                    out.push(gen);
                }
    }
    t.postings = out;
    return t;
}

/**
 * Read an hledger journal: account and commodity declarations, `decimal-mark`, transactions with postings, costs
 * (`@`, `@@`), balance assertions (`=`, `==`), price directives (`P`), periodic transactions (`~`, read but not
 * applied: `periodicEntries` says what they come to) and auto posting rules (`=`, applied: each rule's postings
 * follow every posting its query matches, as `hledger --auto` adds them). → { accounts: Map name → { type,
 * declared, line }, commodities, transactions: [{ date, status, code, description, line, postings: [{ account,
 * virtual, amount, cost, assertion, generated? }] }], periodic: [{ period: { every, unit, from, to }, description,
 * line, postings }], autoPostings: [{ query, terms, line, postings }], prices, problems: [{ line, message }] }. A
 * transaction that does not balance, an assertion that fails, a directive this reader skips and a line it cannot
 * read are problems; reading goes on. `lineFile` (one file ref per line, from `readJournal`) names every record's
 * file.
 */
export function parseJournal(input, { lineFile = null } = {}) {
    const lines = String(input ?? '').split(/\r?\n/);
    const accounts = new Map(), commodities = new Set(), transactions = [], periodic = [], problems = [], prices = [], autoPostings = [];
    let decimalMark = null, tx = null, pt = null, rule = null;
    const declare = (name, type, line, declared) => {
        const had = accounts.get(name);
        if (!had || declared) accounts.set(name, { type: type ?? had?.type ?? null, declared: declared || !!had?.declared, line: had?.declared && !declared ? had.line : line });
    };
    const finish = () => { if (tx) { transactions.push(tx); tx = null; } };
    const finishPeriodic = () => {
        if (pt && !pt.postings.length) problems.push({ line: pt.line, message: 'a periodic transaction with no postings' });
        else if (pt) periodic.push(pt);
        pt = null;
    };
    const finishRule = () => {
        if (rule && !rule.postings.length) problems.push({ line: rule.line, message: 'an auto posting rule with no postings' });
        else if (rule) autoPostings.push(rule);
        rule = null;
    };
    lines.forEach((raw, i) => {
        const line = i + 1;
        if (!raw.trim()) return void (finish(), finishPeriodic(), finishRule());
        if (/^\s/.test(raw)) {
            // Outside a transaction, a periodic transaction or an auto posting rule: a directive's own indented lines,
            // not needed here.
            const target = tx ?? pt ?? rule;
            if (!target || /^\s+[;#]/.test(raw)) return;
            const [body] = stripComment(raw);
            if (!body.trim()) return;
            const m = /^\s+(?:[*!]\s+)?(\S(?:.*?\S)?)(?:(?:\s{2,}|\t)(.*))?$/.exec(body);
            if (!m) return void problems.push({ line, message: 'a posting this reader cannot read' });
            let account = m[1], virtual = null;
            if (/^\(.*\)$/.test(account)) { virtual = 'unbalanced'; account = account.slice(1, -1); }
            else if (/^\[.*\]$/.test(account)) { virtual = 'balanced'; account = account.slice(1, -1); }
            let rest = (m[2] ?? '').trim(), assertion = null, cost = null;
            if (target === rule) {
                // An auto posting's amount is fixed, a bare number (the matched posting's commodity), or `*N` / `*C`
                // (multiply the matched amount, and with a commodity replace its own). A cost or assertion is not
                // applied to a generated posting.
                const star = /^\*(.+)$/.exec(rest), amount = rest && !star ? parseAmount(rest, decimalMark) : null;
                if (star) {
                    const multiplier = parseAmount(star[1], decimalMark);
                    if (!multiplier) return void problems.push({ line, message: `a multiplier this reader cannot read: ${rest}` });
                    if (multiplier.commodity) commodities.add(multiplier.commodity);
                    rule.postings.push({ account, virtual, multiplier, line });
                    return;
                }
                if (!rest) return void problems.push({ line, message: `an auto posting has no amount: ${account}` });
                if (!amount) return void problems.push({ line, message: `an amount this reader cannot read: ${rest}` });
                if (amount.commodity) commodities.add(amount.commodity);
                rule.postings.push({ account, virtual, amount, line });
                return;
            }
            const eq = /\s*==?\*?\s*([^=]+)$/.exec(rest);
            if (eq && rest.includes('=')) {
                assertion = parseAmount(eq[1], decimalMark);
                if (!assertion) problems.push({ line, message: `a balance assertion this reader cannot read: ${eq[1]}` });
                rest = rest.slice(0, eq.index).trim();
            }
            const at = /^(.*?)\s*(@@?)\s*(.+)$/.exec(rest);
            let amount = null;
            if (at) {
                amount = parseAmount(at[1], decimalMark);
                const price = parseAmount(at[3], decimalMark);
                if (amount && price) cost = { commodity: price.commodity, q: at[2] === '@@' ? (amount.q < 0n ? -1n : 1n) * (price.q < 0n ? -price.q : price.q) : amount.q * price.q / ONE };
                else problems.push({ line, message: `a cost this reader cannot read: ${rest}` });
            }
            else if (rest) {
                amount = parseAmount(rest, decimalMark);
                if (!amount) problems.push({ line, message: `an amount this reader cannot read: ${rest}` });
            }
            if (amount) commodities.add(amount.commodity);
            declare(account, null, line, false);
            target.postings.push({ account, virtual, amount, cost, assertion, line });
            return;
        }
        finish();
        finishPeriodic();
        finishRule();
        if (/^[;#*%|]/.test(raw)) return;
        if (/^~/.test(raw)) {
            // ~ PERIODEXPR [DESCRIPTION]: a template for entries that recur (hledger's periodic transaction).
            const [body] = stripComment(raw), period = parsePeriod(body.replace(/^~/, ''));
            if (!period) return void problems.push({ line, message: `a periodic transaction this reader cannot read: ${body.trim().slice(0, 60)}` });
            pt = { period: { every: period.every, unit: period.unit, from: period.from, to: period.to }, description: period.rest, line, postings: [] };
            return;
        }
        const h = HEADER.exec(raw);
        if (h) {
            const date = `${h[1]}-${pad(+h[2])}-${pad(+h[3])}`;
            if (!validDate(date)) return void problems.push({ line, message: `not a date: ${raw.split(/\s/)[0]}` });
            const [desc] = stripComment(h[6] ?? '');
            tx = { date, status: h[4] ?? '', code: h[5] ?? '', description: desc.trim(), line, postings: [] };
            return;
        }
        const [body, comment] = stripComment(raw);
        const [word, ...args] = body.trim().split(/\s+/);
        if (word === 'account') {
            const name = body.trim().slice('account'.length).trim().split(/\s{2,}|\t/)[0];
            const t = /(?:^|[\s,])type:\s*([A-Za-z]+)/.exec(comment)?.[1]?.toLowerCase();
            declare(name, TYPE_LETTER[t] ?? null, line, true);
        }
        else if (word === 'commodity') { const a = parseAmount(args.join(' '), decimalMark); commodities.add(a ? a.commodity : args.join(' ').replace(/^"|"$/g, '')); }
        else if (word === 'decimal-mark') decimalMark = args[0] === ',' ? ',' : '.';
        else if (word === 'P') {
            // P DATE COMMODITY PRICE: what one unit of the commodity was worth in another on that date (hledger).
            const [date, commodity, ...rest] = args, price = parseAmount(rest.join(' '), decimalMark);
            if (!validDate(date) || !text(commodity) || !price) problems.push({ line, message: `a price directive this reader cannot read: ${body.trim().slice(0, 60)}` });
            else prices.push({ date, commodity: commodity.replace(/^"|"$/g, ''), price });
        }
        else if (word === '=') {
            // = QUERY: a rule whose postings follow every posting the query matches (hledger's auto posting).
            const query = body.trim().slice(1).trim(), terms = parseJournalQuery(query);
            if (!terms) return void problems.push({ line, message: `an auto posting query this reader cannot read: ${query.slice(0, 60)}` });
            rule = { query, terms, line, postings: [] };
        }
        else if (['D', 'Y', 'year', 'payee', 'tag', 'alias', 'end', 'apply', 'comment'].includes(word)) { /* not needed for balances */ }
        else problems.push({ line, message: word === 'include' ? `include is not followed here: ${args.join(' ')}` : `a line this reader skips: ${raw.trim().slice(0, 60)}` });
    });
    finish();
    finishPeriodic();
    finishRule();
    // Elided amounts, then each transaction balances per commodity (unbalanced virtual postings excepted).
    // A periodic transaction's template balances the same way, once.
    const unbalanced = new Set();
    for (const t of [...transactions, ...periodic]) {
        const sums = new Map(), open = t.postings.filter(p => !p.amount && p.virtual !== 'unbalanced');
        for (const p of t.postings) if (p.amount && p.virtual !== 'unbalanced') { const w = p.cost ?? p.amount; sums.set(w.commodity, (sums.get(w.commodity) ?? 0n) + w.q); }
        if (open.length > 1) { problems.push({ line: t.line, message: 'more than one posting has no amount' }); unbalanced.add(t); continue; }
        const left = [...sums].filter(([, q]) => q !== 0n);
        if (open.length === 1) {
            const p = open[0];
            p.inferred = true;
            if (left.length <= 1) p.amount = { commodity: left[0]?.[0] ?? '', q: -(left[0]?.[1] ?? 0n), style: 'suffix' };
            else p.amounts = left.map(([commodity, q]) => ({ commodity, q: -q }));
        }
        else if (left.length) { problems.push({ line: t.line, message: `does not balance: off by ${left.map(([c, q]) => formatAmount(q, c)).join(', ')}` }); unbalanced.add(t); }
    }
    // Auto postings come after the amounts are inferred and the transaction is balanced, and before assertions (the
    // order hledger adds them): a rule must leave every transaction balanced too.
    for (const t of transactions) applyAutoPostings(autoPostings, t, problems);
    for (const t of transactions) {
        if (unbalanced.has(t)) continue;
        const sums = new Map();
        for (const p of t.postings) {
            if (p.virtual === 'unbalanced') continue;
            const amounts = p.amounts ?? (p.amount ? [p.amount] : []);
            for (const a of amounts) { const w = amounts.length === 1 && p.cost ? p.cost : a; sums.set(w.commodity, (sums.get(w.commodity) ?? 0n) + w.q); }
        }
        const left = [...sums].filter(([, q]) => q !== 0n);
        if (left.length) problems.push({ line: t.line, message: `does not balance after auto postings: off by ${left.map(([c, q]) => formatAmount(q, c)).join(', ')}` });
    }
    // Balance assertions, in date order (stable within a date, as hledger does).
    const running = new Map();
    for (const t of [...transactions].sort((a, b) => a.date.localeCompare(b.date)))
        for (const p of t.postings) {
            for (const a of p.amounts ?? (p.amount ? [p.amount] : [])) { const k = `${p.account}\u0000${a.commodity}`; running.set(k, (running.get(k) ?? 0n) + a.q); }
            if (p.assertion) {
                const have = running.get(`${p.account}\u0000${p.assertion.commodity}`) ?? 0n;
                if (have !== p.assertion.q) problems.push({ line: p.line, message: `balance assertion failed: ${p.account} is ${formatAmount(have, p.assertion.commodity)}, not ${formatAmount(p.assertion.q, p.assertion.commodity)}` });
            }
        }
    // A file ref per line (readJournal): each transaction, template, rule, price and problem names where it was read.
    if (lineFile) {
        const of = x => (x.line && lineFile[x.line - 1]) || null;
        for (const t of transactions) t.file = of(t);
        for (const t of periodic) t.file = of(t);
        for (const t of autoPostings) t.file = of(t);
        for (const p of prices) p.file = of(p);
        for (const p of problems) p.file = of(p);
    }
    return { accounts, commodities: [...commodities], transactions, periodic, autoPostings, problems, prices };
}
/** A ref's folder ('' at the top). */
const folderRef = ref => { const s = String(ref ?? ''); return s.includes('/') ? s.slice(0, s.lastIndexOf('/')) : ''; };
/**
 * An `include` path, relative to the file that names it, and only inside `root` (the top journal's folder) → a path,
 * or null when it is not a relative path or climbs above that folder.
 */
function includePath(from, target, root) {
    const t = String(target ?? '').trim();
    if (!t || /^[a-z]+:\/\//i.test(t) || t.startsWith('/')) return null;
    const parts = folderRef(from).split('/').filter(Boolean), floor = root.split('/').filter(Boolean).length;
    for (const seg of t.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') { if (parts.length <= floor) return null; parts.pop(); }
        else parts.push(seg);
    }
    return parts.join('/');
}
/**
 * Read the journal at `ref` and every file it includes (`include OTHER.journal`, relative to the file that names it,
 * and inside the top journal's folder), through `read` (a path → its text or null, sync or async). → { journal, files }:
 * `files` is every file read, in the order it was read; a transaction, template, rule, price and problem names its
 * `file`. The journal's text is one: an assertion sees every file's postings in date order. A missing file, a cycle, a
 * file named twice and a path above the folder are problems, and the journal still reads. `text` is the top journal's
 * own text, when the caller already read it (it is then read once).
 */
export async function readJournal({ read, ref, text = undefined }) {
    const files = [], includeProblems = [], lines = [], lineFile = [], seen = new Set(), root = folderRef(ref);
    const expand = async (at, body, stack) => {
        files.push(at);
        const rows = String(body ?? '').split(/\r?\n/);
        for (let i = 0; i < rows.length; i++) {
            const raw = rows[i], inc = /^include\s+(.+)$/.exec(raw);
            if (!inc) { lines.push(raw); lineFile.push(at); continue; }
            const [value] = stripComment(inc[1]);
            const name = value.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
            const path = includePath(at, name, root), here = { file: at, line: i + 1 };
            if (!path) { includeProblems.push({ ...here, message: `include ${name}: not a path in ${root ? `${root}/` : 'this folder'}` }); continue; }
            if (stack.includes(path)) { includeProblems.push({ ...here, message: `include ${name}: a cycle (${path} includes itself)` }); continue; }
            if (seen.has(path)) { includeProblems.push({ ...here, message: `include ${name}: ${path} is included already, read once` }); continue; }
            const next = await read(path);
            if (next === null || next === undefined) { includeProblems.push({ ...here, message: `include ${name}: ${path} does not read` }); continue; }
            seen.add(path);
            await expand(path, next, [...stack, path]);
        }
    };
    const top = text === undefined ? await read(ref) : text;
    if (top === null || top === undefined) return { journal: null, files: [] };
    seen.add(ref);
    await expand(ref, top, [ref]);
    const journal = parseJournal(lines.join('\n'), { lineFile });
    journal.problems.push(...includeProblems);
    return { journal, files };
}
/**
 * The entries a journal's periodic transactions come to between `from` and `to`: each template's postings on each of
 * its dates (`periodDates`), with the journal's auto postings applied as to any transaction. They are a forecast, not
 * records: `balances` and `bookSummary` never count them.
 */
export function periodicEntries(journal, { from, to }) {
    const out = [];
    for (const p of journal.periodic ?? [])
        for (const date of periodDates(p.period, { from, to }))
            out.push(applyAutoPostings(journal.autoPostings ?? [], { date, description: p.description, line: p.line, recurring: true, postings: p.postings.map(x => ({ ...x })) }));
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.line - b.line);
}
/** An account's type: declared on it or its nearest declared parent, else hledger's guess from its name. */
export function accountType(journal, name) {
    for (let n = name; n; n = n.includes(':') ? n.slice(0, n.lastIndexOf(':')) : '') {
        const t = journal.accounts.get(n)?.type;
        if (t) return t;
    }
    return typeFromName(name);
}
/** Sum of postings per account per commodity, for transactions with from ≤ date ≤ to (either may be omitted). */
export function balances(journal, { from = null, to = null } = {}) {
    const out = new Map();
    for (const t of journal.transactions) {
        if ((from && t.date < from) || (to && t.date > to)) continue;
        for (const p of t.postings)
            for (const a of p.amounts ?? (p.amount ? [p.amount] : [])) {
                const per = out.get(p.account) ?? new Map();
                per.set(a.commodity, (per.get(a.commodity) ?? 0n) + a.q);
                out.set(p.account, per);
            }
    }
    return out;
}
/**
 * The price of one unit of `commodity` in `base` on `date` as the exact fraction num/den, through the `P` directives
 * at or before it → { num, den, steps } or null. A directive also prices the other way round (one over it). The chain
 * is the shortest one, and the freshest directives come first among chains of one length; a commodity already in the
 * chain is not revisited, so a cycle of prices cannot loop.
 */
export function priceChain(journal, commodity, date, base) {
    if (!commodity) return { num: 1n, den: 1n, steps: 0 };
    if (commodity === base) return { num: 1n, den: 1n, steps: 0 };
    const edges = (journal.prices ?? []).filter(p => p.date <= date && p.price.q !== 0n).sort((a, b) => b.date.localeCompare(a.date));
    const seen = new Set([commodity]);
    let frontier = [{ c: commodity, num: 1n, den: 1n, steps: 0 }];
    while (frontier.length) {
        const next = [];
        for (const node of frontier)
            for (const p of edges) {
                let to = null, num = node.num, den = node.den;
                if (p.commodity === node.c) { to = p.price.commodity; num = num * p.price.q; den = den * ONE; }
                else if (p.price.commodity === node.c) { to = p.commodity; num = num * ONE; den = den * p.price.q; }
                if (!to || seen.has(to)) continue;
                seen.add(to);
                if (to === base) return { num, den, steps: node.steps + 1 };
                next.push({ c: to, num, den, steps: node.steps + 1 });
            }
        frontier = next;
    }
    return null;
}
/** `n / d` rounded to the nearest integer, half away from zero (both may be negative). */
const divRound = (n, d) => {
    const neg = n < 0n, x = neg ? -n : n, a = d < 0n ? -d : d;
    let r = x / a;
    if ((x % a) * 2n >= a) r += 1n;
    return neg ? -r : r;
};
/**
 * `amounts` ({ commodity: BigInt }) valued in `base` at the prices the journal's `P` directives give on or before
 * `to` → { [base]: BigInt, unpriced: [commodity] }. An amount in the base (or in none) is itself; one the journal has
 * no price for is left out of the total and named in `unpriced` (never guessed), rounded half away from zero. A price
 * reaches the base directly or through a chain of them (`priceChain`).
 */
export function convert(amounts, journal, { to, base }) {
    let total = 0n;
    const unpriced = [];
    for (const [commodity, q] of Object.entries(amounts ?? {})) {
        if (q === 0n) continue;
        if (!commodity || commodity === base) { total += q; continue; }
        const chain = priceChain(journal, commodity, to, base);
        if (!chain) { unpriced.push(commodity); continue; }
        total += divRound(q * chain.num, chain.den);
    }
    return { [base]: total, unpriced };
}
/**
 * The books on view: as of `to`, cash, assets, liabilities and equity (balances); for [from, to], revenue, expenses
 * and net income (signs as a person reads them: revenue positive). Each is { commodity: BigInt }. `unclassified`
 * lists accounts with a balance whose type nothing says. With `base`, `valued` is the same figures in one commodity,
 * from the journal's price directives (`convert`). Never written to a file.
 */
export function bookSummary(journal, { from, to, base = null }) {
    const add = (o, c, q) => { o[c] = (o[c] ?? 0n) + q; };
    const s = { cash: {}, assets: {}, liabilities: {}, equity: {}, revenue: {}, expenses: {}, netIncome: {}, unclassified: [] };
    for (const [account, per] of balances(journal, { to })) {
        const t = accountType(journal, account);
        for (const [c, q] of per) {
            if (t === 'C') { add(s.cash, c, q); add(s.assets, c, q); }
            else if (t === 'A') add(s.assets, c, q);
            else if (t === 'L') add(s.liabilities, c, -q);
            else if (t === 'E') add(s.equity, c, -q);
            else if (!t && q !== 0n && !s.unclassified.includes(account)) s.unclassified.push(account);
        }
    }
    for (const [account, per] of balances(journal, { from, to })) {
        const t = accountType(journal, account);
        for (const [c, q] of per) {
            if (t === 'R') { add(s.revenue, c, -q); add(s.netIncome, c, -q); }
            else if (t === 'X') { add(s.expenses, c, q); add(s.netIncome, c, -q); }
        }
    }
    if (base) {
        const valued = { base }, unpriced = new Set();
        for (const k of ['cash', 'assets', 'liabilities', 'equity', 'revenue', 'expenses', 'netIncome']) {
            const v = convert(s[k], journal, { to, base });
            valued[k] = v[base];
            for (const c of v.unpriced) unpriced.add(c);
        }
        valued.unpriced = [...unpriced];
        s.valued = valued;
    }
    return s;
}
/** One posting's line in a journal (its amount, when it has one, in two decimals with no grouping). */
export const postingLine = p => {
    if (!text(p.account) || /\s{2}|\t|[\r\n;]/.test(p.account)) throw Error(`not an account name: ${p.account}`);
    return p.q === undefined || p.q === null ? `    ${p.account}` : `    ${p.account.padEnd(40)}  ${formatAmount(p.q, p.commodity ?? '', 2).replace(/,/g, '')}`;
};
export function journalEntry({ date, description, postings }) {
    if (!validDate(date)) throw Error(`not a date: ${date}`);
    if (!Array.isArray(postings) || postings.length < 2) throw Error('a transaction needs two postings or more');
    const lines = [`${date} ${String(description ?? '').replace(/[\r\n;]/g, ' ').trim()}`.trimEnd()];
    for (const p of postings) lines.push(postingLine(p));
    return lines.join('\n') + '\n';
}
/**
 * A periodic (recurring) transaction as journal text: `~ <period> from <date>  <description>` and its postings. The
 * entry is a template: the journal's reader makes an entry of it on each date the period gives (`periodDates`).
 */
export function periodicEntry({ period, from, description, postings }) {
    if (!PERIODS.includes(period)) throw Error(`not a period: ${period}`);
    if (!validDate(from)) throw Error(`not a date: ${from}`);
    if (!Array.isArray(postings) || postings.length < 2) throw Error('a transaction needs two postings or more');
    const lines = [`~ ${period} from ${from}  ${String(description ?? '').replace(/[\r\n;]/g, ' ').trim()}`.trimEnd()];
    for (const p of postings) lines.push(postingLine(p));
    return lines.join('\n') + '\n';
}
/** Journal text with `entry` appended after one blank line. */
export const appendEntry = (journalText, entry) => { const t = String(journalText ?? '').replace(/\s*$/, ''); return (t ? `${t}\n\n` : '') + entry; };

/** A new company's journal: a header, then the chart template's declarations as they are. `from`: where the chart was read (a ref, or an address), for the header. */
export function newJournal({ company, chartId, chartText, commodity, from = null }) {
    return [`; ${company} — books (hledger journal; https://hledger.org/journal.html)`, `; chart of accounts from ${from ?? `cloud://home/user-commandagi/global/charts/${chartId}.journal`}`, ...(commodity ? [`commodity ${commodity}`] : []), '', String(chartText ?? '').replace(/\s*$/, ''), ''].join('\n');
}

// ── cap table: an Open Cap Table Format folder ─────────────────────────────────────────────────────────────────────
/** The manifest's lists of files, by the kind of item they hold. */
export const OCF_LISTS = Object.freeze({ stock_plans_files: 'OCF_STOCK_PLANS_FILE', stock_legend_templates_files: 'OCF_STOCK_LEGEND_TEMPLATES_FILE', stock_classes_files: 'OCF_STOCK_CLASSES_FILE', vesting_terms_files: 'OCF_VESTING_TERMS_FILE', valuations_files: 'OCF_VALUATIONS_FILE', transactions_files: 'OCF_TRANSACTIONS_FILE', stakeholders_files: 'OCF_STAKEHOLDERS_FILE', financings_files: 'OCF_FINANCINGS_FILE' });
/** Transactions after which a security no longer exists; any remainder is a new security (OCF `balance_security_id`). */
const ENDS = new Set(['TRANSFER', 'CANCELLATION', 'REPURCHASE', 'RETRACTION', 'CONVERSION', 'EXERCISE', 'RELEASE', 'REISSUANCE']);
const KINDS = { STOCK: 'stock', EQUITY_COMPENSATION: 'equity-compensation', WARRANT: 'warrant', CONVERTIBLE: 'convertible' };
const IGNORED = new Set(['TX_STOCK_ACCEPTANCE', 'TX_EQUITY_COMPENSATION_ACCEPTANCE', 'TX_PLAN_SECURITY_ACCEPTANCE', 'TX_WARRANT_ACCEPTANCE', 'TX_CONVERTIBLE_ACCEPTANCE', 'CE_STAKEHOLDER_RELATIONSHIP', 'CE_STAKEHOLDER_STATUS', 'TX_EQUITY_COMPENSATION_REPRICING', 'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT']);
const qty = s => s === undefined || s === null ? null : parseQuantity(String(s).replace(/^\+/, ''), '.');

/** OCF's Ratio ({ numerator, denominator }): both positive, or null. */
const ratioOf = r => {
    if (!plain(r)) return null;
    const numerator = qty(r.numerator), denominator = qty(r.denominator);
    return numerator === null || denominator === null || numerator <= 0n || denominator <= 0n ? null : { numerator, denominator };
};

/**
 * A vesting schedule as the app writes it (OCF VESTING_TERMS, in the shape of OCF 1.2.0's own samples): a start
 * condition; with a cliff, the cliff's months vest at once that many months after the start; then one installment a
 * month to the end, each 1/`months` of the grant, on the start's day of the month (the last day of a shorter month).
 * Shares round down at each installment (CUMULATIVE_ROUND_DOWN), so the last one vests the remainder.
 * The reader (company-equity.js `vestingSchedule`) computes this and every other shape OCF states.
 */
export function vestingTermsItem({ id, name, months, cliff = 0 }) {
    const n = +months, c = +cliff, period = (length, occurrences) => ({ length, type: 'MONTHS', occurrences, day_of_month: 'VESTING_START_DAY_OR_LAST_DAY_OF_MONTH' });
    const conditions = [{ id: 'start', description: 'vesting starts', quantity: '0', trigger: { type: 'VESTING_START_DATE' }, next_condition_ids: [c ? 'cliff' : 'monthly'] }];
    if (c) conditions.push({ id: 'cliff', description: `${c} months vest at the cliff`, portion: { numerator: String(c), denominator: String(n) }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: period(c, 1), relative_to_condition_id: 'start' }, next_condition_ids: n > c ? ['monthly'] : [] });
    if (n > c) conditions.push({ id: 'monthly', description: 'each month after', portion: { numerator: '1', denominator: String(n) }, trigger: { type: 'VESTING_SCHEDULE_RELATIVE', period: period(1, n - c), relative_to_condition_id: c ? 'cliff' : 'start' }, next_condition_ids: [] });
    return {
        object_type: 'VESTING_TERMS', id, name: String(name).trim(),
        description: `${n} monthly installments${c ? `, the first ${c} at a ${c}-month cliff` : ''}`,
        allocation_type: 'CUMULATIVE_ROUND_DOWN',
        vesting_conditions: conditions,
    };
}
export const vestingStartItem = ({ id, securityId, date, conditionId = 'start' }) => ({ object_type: 'TX_VESTING_START', id, security_id: securityId, date, vesting_condition_id: conditionId });

/**
 * Read an OCF folder: `manifest` (Manifest.ocf.json) and `files` (each file the manifest lists, by its `filepath`, as
 * parsed JSON; a missing one is a problem). → { issuer, stockClasses, stakeholders, plans, vestingTerms, holders: [{
 * id, name, stock, options, vested, warrants, fullyDiluted, pctOutstanding, pctFullyDiluted }], pool: [{ plan, name,
 * available }], vesting: [{ security, stakeholder, terms, start, quantity, vested }], totals, convertibles, notApplied,
 * problems }. `on`: the day vesting is counted to (default the manifest's `as_of`). A grant with no vesting terms is
 * vested in full; one with terms (or its own `vestings`) vests as company-equity.js `vestingSchedule` walks OCF's
 * graph from its TX_VESTING_START and TX_VESTING_EVENTs, plus any TX_VESTING_ACCELERATION; one whose terms do not read
 * has `vested: null` and a problem. Stock and warrants on vesting terms are rows of `vesting` too (`kind`), with each
 * row's `tranches`, `next` tranche after `on`, `pending` conditions and the day it `ended`. An exercise of more than
 * has vested (unless the grant is `early_exercisable`), and a part exercise that names no balance security among its
 * `resulting_security_ids`, are problems. `TX_PLAN_SECURITY_*` are OCF's other names of `TX_EQUITY_COMPENSATION_*`.
 * `securities` lists every live security with its issuance; `valuations` the VALUATION items (company-equity.js
 * `valuationsOf`); `financings` the FINANCING items. Quantities are BigInt at SCALE; percentages are numbers.
 * Fully diluted = outstanding stock + outstanding equity compensation + outstanding warrants + the plans' unissued
 * pool. Convertibles have no share count until they convert: they are listed, not counted. A stock class split changes
 * every live security of the class from its date; a consolidation merges the securities it names into its resulting
 * one. `notApplied` lists the transactions whose kind this reader does not apply (nothing else).
 */
export function readCapTable({ manifest, files = {}, md5 = null, on = null, entity = null }) {
    const problems = [], notApplied = [], openFacts = [];
    if (!plain(manifest) || manifest.file_type !== 'OCF_MANIFEST_FILE') return { problems: ['not an OCF manifest (file_type OCF_MANIFEST_FILE)'], openFacts };
    // OCF requires the issuer's formation_date and country: without them the issuer is one OCF refuses. When the
    // company declares the fact unknown (`<Entity formed={{ unknown }}>`), the gap is an open fact, not a problem;
    // an export still refuses it (`ocfIssuerProblems`).
    if (!plain(manifest.issuer)) problems.push('the manifest has no issuer (OCF requires one)');
    else for (const [field, fact, words] of [['formation_date', 'formed', 'formation date'], ['country_of_formation', 'jurisdiction', 'jurisdiction']]) {
        const there = field === 'formation_date' ? validDate(manifest.issuer[field]) : text(manifest.issuer[field]);
        if (there) continue;
        if (isUnknown(entity?.[fact])) openFacts.push({ path: `issuer/${field}`, why: unknownWhy(entity[fact]) });
        else if (field === 'formation_date') problems.push(`the issuer has no formation_date, which OCF requires: record the company's ${words}, or declare it unknown in <Entity ${fact}>`);
    }
    const items = { OCF_STOCK_PLANS_FILE: [], OCF_STOCK_CLASSES_FILE: [], OCF_TRANSACTIONS_FILE: [], OCF_STAKEHOLDERS_FILE: [], OCF_VESTING_TERMS_FILE: [], OCF_VALUATIONS_FILE: [], OCF_FINANCINGS_FILE: [] };
    for (const [list, type] of Object.entries(OCF_LISTS))
        for (const f of manifest[list] ?? []) {
            const at = String(f.filepath ?? '').replace(/^\.\//, ''), json = files[at];
            if (!json) { problems.push(`${at}: listed in the manifest but not read`); continue; }
            if (json.file_type !== type) { problems.push(`${at}: file_type is ${json.file_type}, the manifest lists it as ${type}`); continue; }
            if (md5 && f.md5 && md5[at] && md5[at] !== f.md5) problems.push(`${at}: changed since the manifest was written (md5 differs)`);
            if (items[type]) items[type].push(...(json.items ?? []));
        }
    const stakeholders = new Map(items.OCF_STAKEHOLDERS_FILE.map(s => [s.id, { id: s.id, name: s.name?.legal_name ?? s.id, type: s.stakeholder_type ?? null }]));
    // A class carries the terms an exit waterfall reads (company-waterfall.js): its seniority, its liquidation
    // preference and participation cap multiples, and the price it was issued at, each null when the file states none.
    const stockClasses = new Map(items.OCF_STOCK_CLASSES_FILE.map(c => [c.id, {
        id: c.id, name: c.name, classType: c.class_type, authorized: qty(c.initial_shares_authorized),
        seniority: c.seniority === undefined || c.seniority === null || c.seniority === '' ? null : Number(c.seniority),
        liquidationPreference: c.liquidation_preference_multiple ?? null, participationCap: c.participation_cap_multiple ?? null,
        pricePerShare: plain(c.price_per_share) ? { amount: String(c.price_per_share.amount ?? ''), currency: c.price_per_share.currency ?? null } : null,
        votesPerShare: c.votes_per_share ?? null,
    }]));
    const plans = new Map(items.OCF_STOCK_PLANS_FILE.map(p => [p.id, { id: p.id, name: p.plan_name ?? p.id, reserved: qty(p.initial_shares_reserved) ?? 0n, returns: p.default_cancellation_behavior !== 'RETIRE' && p.default_cancellation_behavior !== 'HOLD_AS_CAPITAL_STOCK' }]));
    const vestingTerms = new Map(items.OCF_VESTING_TERMS_FILE.map(v => [v.id, { id: v.id, name: v.name ?? v.id, terms: v }]));
    const txs = [...items.OCF_TRANSACTIONS_FILE].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const securities = new Map(), ended = new Set(), exercisedOrGone = new Map(), exercises = [];
    for (const t of txs) {
        const m = /^TX_(STOCK|EQUITY_COMPENSATION|WARRANT|CONVERTIBLE)_(ISSUANCE|[A-Z_]+)$/.exec(String(t.object_type ?? '').replace(/^TX_PLAN_SECURITY_/, 'TX_EQUITY_COMPENSATION_'));
        if (t.object_type === 'TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT') { const c = stockClasses.get(t.stock_class_id); if (c) c.authorized = qty(t.new_shares_authorized); continue; }
        if (t.object_type === 'TX_STOCK_PLAN_POOL_ADJUSTMENT') { const p = plans.get(t.stock_plan_id); if (p) p.reserved = qty(t.shares_reserved) ?? p.reserved; continue; }
        if (t.object_type === 'TX_STOCK_PLAN_RETURN_TO_POOL') continue;
        if (m && m[2] === 'ISSUANCE') {
            if (securities.has(t.security_id)) problems.push(`security ${t.security_id} is issued twice`);
            if (!stakeholders.has(t.stakeholder_id)) problems.push(`${t.id}: names stakeholder ${t.stakeholder_id}, which the stakeholders files do not have`);
            const q = qty(t.quantity);
            if (q === null && m[1] !== 'CONVERTIBLE') problems.push(`${t.id}: has no quantity`);
            securities.set(t.security_id, { kind: KINDS[m[1]], securityId: t.security_id, stakeholder: t.stakeholder_id, stockClass: t.stock_class_id ?? null, plan: t.stock_plan_id ?? null, quantity: q ?? 0n, date: t.date, tx: t.id, issuance: t, vestingTerms: t.vesting_terms_id ?? null, starts: new Map(), events: new Map(), accelerations: [] });
            if (t.vesting_terms_id && !vestingTerms.has(t.vesting_terms_id)) problems.push(`${t.id}: names vesting terms ${t.vesting_terms_id}, which the vesting terms files do not have`);
            continue;
        }
        if (t.object_type === 'TX_VESTING_START' || t.object_type === 'TX_VESTING_EVENT' || t.object_type === 'TX_VESTING_ACCELERATION') {
            const s = securities.get(t.security_id);
            if (!s) { problems.push(`${t.id}: names security ${t.security_id}, which no issuance before it created`); continue; }
            if (t.object_type === 'TX_VESTING_ACCELERATION') { s.accelerations.push({ date: t.date, quantity: qty(t.quantity) ?? 0n }); continue; }
            const at = t.object_type === 'TX_VESTING_START' ? s.starts : s.events;
            if (at.has(t.vesting_condition_id)) problems.push(`${t.id}: condition ${t.vesting_condition_id} of security ${t.security_id} is met twice`);
            else at.set(t.vesting_condition_id, t.date);
            continue;
        }
        if (m && ENDS.has(m[2])) {
            const s = securities.get(t.security_id);
            if (!s) { problems.push(`${t.id}: names security ${t.security_id}, which no issuance before it created`); continue; }
            if (ended.has(t.security_id)) problems.push(`${t.id}: security ${t.security_id} was already transferred, cancelled or converted`);
            ended.add(t.security_id);
            if (m[2] === 'EXERCISE') exercises.push({ t, s });
            if (s.kind === 'equity-compensation' && s.plan) {
                const used = qty(t.quantity) ?? s.quantity;
                const gone = m[2] === 'EXERCISE' || m[2] === 'RELEASE' || (m[2] === 'CANCELLATION' && !plans.get(s.plan)?.returns);
                if (gone) exercisedOrGone.set(s.plan, (exercisedOrGone.get(s.plan) ?? 0n) + used);
            }
            continue;
        }
        // A split multiplies every live security of the class; a consolidation merges the securities it names into one.
        // Both apply at their date: a security issued after one is not changed by it.
        if (t.object_type === 'TX_STOCK_CLASS_SPLIT') {
            const r = ratioOf(t.split_ratio), of = [...securities].filter(([id, s]) => !ended.has(id) && s.stockClass === t.stock_class_id);
            if (!r) { problems.push(`${t.id}: split ratio is not a ratio of positive numbers`); continue; }
            if (!of.length) { problems.push(`${t.id}: splits stock class ${t.stock_class_id}, which no live security is of`); continue; }
            for (const [id, s] of of) {
                const top = s.quantity * r.numerator;
                if (top % r.denominator !== 0n) { problems.push(`${t.id}: does not give security ${id} a whole number of shares`); continue; }
                s.quantity = top / r.denominator;
            }
            continue;
        }
        if (t.object_type === 'TX_STOCK_CONSOLIDATION') {
            const ids = Array.isArray(t.security_ids) ? t.security_ids : [], result = t.resulting_security_id;
            const live = ids.map(id => [id, securities.get(id)]).filter(([id, s]) => s && !ended.has(id));
            if (!result) problems.push(`${t.id}: names no resulting security`);
            else if (ids.length < 2) problems.push(`${t.id}: consolidates ${ids.length} securities; a consolidation merges two or more`);
            else if (live.length !== ids.length) problems.push(`${t.id}: names a security no live issuance created`);
            else if (securities.has(result)) problems.push(`${t.id}: resulting security ${result} is issued already`);
            else {
                const [{ kind, stakeholder, stockClass }] = live.map(([, s]) => s);
                if (live.some(([, s]) => s.kind !== kind || s.stakeholder !== stakeholder || s.stockClass !== stockClass)) problems.push(`${t.id}: consolidates securities of more than one holder, class or kind`);
                else {
                    const quantity = live.reduce((sum, [, s]) => sum + s.quantity, 0n);
                    for (const id of ids) ended.add(id);
                    securities.set(result, { kind, securityId: result, stakeholder, stockClass, plan: live[0][1].plan ?? null, quantity, date: t.date, tx: t.id, issuance: null, vestingTerms: null, starts: new Map(), events: new Map(), accelerations: [] });
                }
            }
            continue;
        }
        if (!IGNORED.has(t.object_type)) notApplied.push(`${t.object_type} ${t.id}`);
    }
    const day = on ?? manifest.as_of ?? null, vesting = [];
    // Vesting of every security its issuance puts on terms or on its own `vestings`, computed once, then read on `day`
    // and on the day of each exercise.
    const scheduleOf = s => {
        if (s.schedule !== undefined) return s.schedule;
        const own = s.issuance?.vestings, terms = s.vestingTerms ? vestingTerms.get(s.vestingTerms) : null;
        if (!s.vestingTerms && !(Array.isArray(own) && own.length)) return (s.schedule = null);
        if (s.vestingTerms && !terms) return (s.schedule = { tranches: null, problems: [] });
        s.schedule = vestingSchedule({ terms: terms?.terms ?? null, quantity: s.quantity, starts: s.starts, events: s.events, vestings: own });
        for (const p of s.schedule.problems) problems.push(`${s.tx}: ${p}`);
        return s.schedule;
    };
    for (const { t, s } of exercises) {
        const q = qty(t.quantity) ?? s.quantity, schedule = scheduleOf(s);
        if (schedule?.tranches && !s.issuance?.early_exercisable) {
            const vested = vestedBy(schedule, t.date, { quantity: s.quantity, accelerations: s.accelerations });
            if (q > vested) problems.push(`${t.id}: exercises ${formatQuantity(q, 0)} on ${t.date}, when ${formatQuantity(vested, 0)} had vested`);
        }
        const results = Array.isArray(t.resulting_security_ids) ? t.resulting_security_ids : [];
        for (const r of results) if (!securities.has(r)) problems.push(`${t.id}: names resulting security ${r}, which no issuance created`);
        const balance = results.some(r => securities.get(r)?.kind === s.kind && securities.get(r)?.stakeholder === s.stakeholder);
        if (s.kind === 'equity-compensation' && q < s.quantity && !balance) problems.push(`${t.id}: exercises ${formatQuantity(q, 0)} of ${formatQuantity(s.quantity, 0)} and names no balance security: the other ${formatQuantity(s.quantity - q, 0)} are not counted`);
    }
    const live = [...securities.entries()].filter(([id]) => !ended.has(id)).map(([, s]) => s);
    for (const s of live.filter(s => s.kind !== 'convertible')) {
        const schedule = scheduleOf(s), terms = s.vestingTerms ? vestingTerms.get(s.vestingTerms) : null;
        if (!schedule) { if (s.kind === 'equity-compensation') s.vested = s.quantity; continue; }
        s.vested = !schedule.tranches ? null : day ? vestedBy(schedule, day, { quantity: s.quantity, accelerations: s.accelerations }) : 0n;
        const next = schedule.tranches && day ? schedule.tranches.find(x => x.date > day) ?? null : null;
        const complete = schedule.tranches && !schedule.pending.length ? schedule.tranches.at(-1)?.date ?? null : null;
        vesting.push({
            security: s.tx, securityId: s.securityId, kind: s.kind, stakeholder: stakeholders.get(s.stakeholder)?.name ?? s.stakeholder, terms: terms?.name ?? s.vestingTerms ?? null,
            start: [...s.starts.values()][0] ?? null, quantity: s.quantity, vested: s.vested, next, lastTranche: complete, ended: schedule.ended ?? null,
            pending: schedule.pending ?? [], tranches: schedule.tranches,
        });
    }
    const holders = new Map(), zero = () => ({ stock: 0n, options: 0n, vested: 0n, warrants: 0n });
    for (const s of live) {
        if (s.kind === 'convertible') continue;
        const h = holders.get(s.stakeholder) ?? zero();
        if (s.kind === 'stock') h.stock += s.quantity;
        else if (s.kind === 'equity-compensation') { h.options += s.quantity; h.vested += s.vested ?? 0n; }
        else h.warrants += s.quantity;
        holders.set(s.stakeholder, h);
    }
    const pool = [...plans.values()].map(p => {
        const granted = live.filter(s => s.kind === 'equity-compensation' && s.plan === p.id).reduce((a, s) => a + s.quantity, 0n);
        return { plan: p.id, name: p.name, reserved: p.reserved, available: p.reserved - granted - (exercisedOrGone.get(p.id) ?? 0n) };
    });
    for (const p of pool) if (p.available < 0n) problems.push(`plan ${p.name}: more granted than reserved (${formatQuantity(-p.available, 0)} over)`);
    const outstanding = [...holders.values()].reduce((a, h) => a + h.stock, 0n);
    const poolTotal = pool.reduce((a, p) => a + (p.available > 0n ? p.available : 0n), 0n);
    const fullyDiluted = [...holders.values()].reduce((a, h) => a + h.stock + h.options + h.warrants, 0n) + poolTotal;
    const pct = (q, of) => of === 0n ? 0 : Number((q * 1000000n) / of) / 10000;
    const rows = [...holders.entries()].map(([id, h]) => ({ id, name: stakeholders.get(id)?.name ?? id, ...h, fullyDiluted: h.stock + h.options + h.warrants, pctOutstanding: pct(h.stock, outstanding), pctFullyDiluted: pct(h.stock + h.options + h.warrants, fullyDiluted) }))
        .sort((a, b) => (b.fullyDiluted > a.fullyDiluted ? 1 : b.fullyDiluted < a.fullyDiluted ? -1 : a.name.localeCompare(b.name)));
    return {
        issuer: manifest.issuer ?? null, asOf: manifest.as_of ?? null,
        stockClasses: [...stockClasses.values()], stakeholders: [...stakeholders.values()], plans: [...plans.values()],
        vestingTerms: [...vestingTerms.values()].map(({ id, name }) => ({ id, name })), holders: rows, pool, vesting, totals: { outstanding, fullyDiluted, pool: poolTotal },
        convertibles: live.filter(s => s.kind === 'convertible').map(s => ({ stakeholder: stakeholders.get(s.stakeholder)?.name ?? s.stakeholder, tx: s.tx, securityId: s.securityId, issuance: s.issuance })),
        securities: live.map(s => ({ securityId: s.securityId, tx: s.tx, kind: s.kind, stakeholder: s.stakeholder, name: stakeholders.get(s.stakeholder)?.name ?? s.stakeholder, stockClass: s.stockClass, plan: s.plan, quantity: s.quantity, vested: s.vested ?? null, date: s.date, issuance: s.issuance })),
        valuations: valuationsOf(items.OCF_VALUATIONS_FILE), financings: items.OCF_FINANCINGS_FILE,
        notApplied, problems, openFacts
    };
}
/**
 * What OCF 1.2.0's issuer schema requires that `issuer` lacks, as field names (empty: it exports). An export of the
 * cap table refuses an issuer with any, and names them: OCF has no way to say a fact is unknown.
 */
export function ocfIssuerProblems(issuer) {
    if (!plain(issuer)) return ['issuer'];
    return [['id', text(issuer.id)], ['legal_name', text(issuer.legal_name)], ['formation_date', validDate(issuer.formation_date)], ['country_of_formation', /^[A-Z]{2}$/.test(issuer.country_of_formation ?? '')]]
        .filter(([, ok]) => !ok).map(([k]) => k);
}
const ocfText = json => JSON.stringify(json, null, 2) + '\n';
/** An empty OCF file of one list. */
export const ocfFile = fileType => ({ file_type: fileType, items: [] });
/**
 * The manifest naming `files` (filepath → text), with each file's md5 as OCF requires. Lists with no file stay empty.
 * `issuer` is the OCF ISSUER object.
 */
export function ocfManifest({ issuer, files, asOf, generatedAt }) {
    const lists = Object.fromEntries(Object.keys(OCF_LISTS).map(k => [k, []]));
    for (const [filepath, body] of Object.entries(files)) {
        const type = JSON.parse(body).file_type, list = Object.keys(OCF_LISTS).find(k => OCF_LISTS[k] === type);
        if (list) lists[list].push({ filepath: `./${filepath}`, md5: md5Hex(body) });
    }
    return { ocf_version: OCF_VERSION, file_type: 'OCF_MANIFEST_FILE', issuer, as_of: asOf, generated_at: generatedAt, ...lists };
}
/** The OCF issuer for a company's entity. */
export function ocfIssuer({ id, company }) {
    const e = company.entity ?? {}, [country, subdivision] = String(e.jurisdiction ?? 'XX').split('-');
    if (!validDate(e.formed)) throw Error('A valid formation date is required for an OCF issuer.');
    return { object_type: 'ISSUER', id, legal_name: e.name || company.name, ...(e.formed ? { formation_date: e.formed } : {}), country_of_formation: country === 'XX' ? 'XX' : country, ...(subdivision ? { country_subdivision_of_formation: subdivision } : {}), tax_ids: [] };
}
/** A new cap table folder (filepath → text): manifest, stakeholders, stock classes and transactions, all empty. */
export function newCapTable({ issuer, asOf, generatedAt }) {
    if (!validDate(issuer?.formation_date)) throw Error('A valid formation date is required for an OCF issuer.');
    const files = { 'Stakeholders.ocf.json': ocfText(ocfFile('OCF_STAKEHOLDERS_FILE')), 'StockClasses.ocf.json': ocfText(ocfFile('OCF_STOCK_CLASSES_FILE')), 'Transactions.ocf.json': ocfText(ocfFile('OCF_TRANSACTIONS_FILE')) };
    return { 'Manifest.ocf.json': ocfText(ocfManifest({ issuer, files, asOf, generatedAt })), ...files };
}
/** `fileText` with `item` appended to its items. */
export const withItem = (fileText, item) => { const f = JSON.parse(fileText); f.items = [...(f.items ?? []), item]; return ocfText(f); };
/** The manifest again over the files as they are now (their md5s and the time). */
export function refreshManifest(manifestText, files, { asOf, generatedAt }) {
    const m = JSON.parse(manifestText), next = ocfManifest({ issuer: m.issuer, files, asOf, generatedAt });
    return ocfText({ ...m, ...next, ocf_version: m.ocf_version ?? OCF_VERSION });
}
export const stakeholderItem = ({ id, name, type = 'INDIVIDUAL' }) => ({ object_type: 'STAKEHOLDER', id, name: { legal_name: String(name).trim() }, stakeholder_type: type });
export const stockClassItem = ({ id, name, classType = 'COMMON', authorized, prefix = 'CS-' }) => ({ object_type: 'STOCK_CLASS', id, name, class_type: classType, default_id_prefix: prefix, initial_shares_authorized: String(authorized), votes_per_share: '1', seniority: '1', conversion_rights: [] });
export const stockIssuanceItem = ({ id, securityId, customId, date, stakeholderId, stockClassId, quantity, price, currency }) => ({ object_type: 'TX_STOCK_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId, stock_class_id: stockClassId, quantity: String(quantity), share_price: { amount: String(price ?? '0'), currency: currency || 'USD' }, stock_legend_ids: [], security_law_exemptions: [] });
/** The compensation a grant is: an incentive stock option or a non-statutory option. */
export const COMPENSATION_TYPES = Object.freeze(['OPTION_ISO', 'OPTION_NSO', 'RSU']);
/** A plan's reserved shares, which its grants are counted against (readCapTable's pool). */
export const stockPlanItem = ({ id, name, reserved, stockClassIds }) => ({ object_type: 'STOCK_PLAN', id, plan_name: String(name).trim(), initial_shares_reserved: String(reserved), default_cancellation_behavior: 'RETURN_TO_POOL', stock_class_ids: stockClassIds });
/**
 * An option or restricted stock unit granted under a plan: live equity compensation, counted in the fully diluted
 * total. OCF requires `expiration_date` on every grant, null when it does not expire, and an exercise price on options
 * only: a unit is not exercised.
 */
export const equityCompensationIssuanceItem = ({ id, securityId, customId, date, stakeholderId, stockPlanId, stockClassId, quantity, exercisePrice = null, currency, compensationType = 'OPTION_NSO', expirationDate = null, vestingTermsId = null }) => ({ object_type: 'TX_EQUITY_COMPENSATION_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId, stock_plan_id: stockPlanId, stock_class_id: stockClassId, ...(vestingTermsId ? { vesting_terms_id: vestingTermsId } : {}), compensation_type: compensationType, quantity: String(quantity), ...(exercisePrice === null ? {} : { exercise_price: { amount: String(exercisePrice), currency } }), expiration_date: expirationDate, termination_exercise_windows: [], security_law_exemptions: [] });
/** OCF's convertible kinds the app offers. */
export const CONVERTIBLE_TYPES = Object.freeze(['NOTE', 'SAFE', 'CONVERTIBLE_SECURITY']);
/** A warrant: what it was bought for, what exercising it costs, and when it lapses. OCF 1.2.0 has no stock class on
 * a warrant's issuance: the class its shares are of is its exercise trigger's (`stockClassId`), an exercise at the
 * holder's will for its fixed quantity, which an exercise names (company-equity-operations.js `exerciseWarrant`). */
export const warrantIssuanceItem = ({ id, securityId, customId, date, stakeholderId, quantity, purchasePrice, exercisePrice, currency, expires = null, stockClassId = null }) => ({
    object_type: 'TX_WARRANT_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId, quantity: String(quantity), quantity_source: 'INSTRUMENT_FIXED',
    purchase_price: { amount: String(purchasePrice ?? '0'), currency }, ...(exercisePrice !== undefined && exercisePrice !== null ? { exercise_price: { amount: String(exercisePrice), currency } } : {}),
    exercise_triggers: [{ trigger_id: `${id}-exercise`, nickname: 'exercise', type: 'ELECTIVE_AT_WILL', conversion_right: { type: 'WARRANT_CONVERSION_RIGHT', conversion_mechanism: { type: 'FIXED_AMOUNT_CONVERSION', converts_to_quantity: String(quantity) }, ...(stockClassId ? { converts_to_stock_class_id: stockClassId } : {}) } }],
    ...(expires ? { warrant_expiration_date: expires } : {}), security_law_exemptions: [],
});
/**
 * A convertible note or SAFE. Its conversion terms are the person's own words: OCF needs a conversion trigger, and the
 * app states its terms as a custom mechanism rather than invent a discount, cap or valuation it was not given.
 */
export const convertibleIssuanceItem = ({ id, securityId, customId, date, stakeholderId, amount, currency, convertibleType, terms, maturity = null }) => ({
    object_type: 'TX_CONVERTIBLE_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId,
    convertible_type: convertibleType, investment_amount: { amount: String(amount), currency }, seniority: 1,
    conversion_triggers: [{
        trigger_id: `${id}-trigger`, type: maturity ? 'AUTOMATIC_ON_DATE' : 'UNSPECIFIED', ...(maturity ? { trigger_date: maturity } : {}),
        conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', conversion_mechanism: { type: 'CUSTOM_CONVERSION', custom_conversion_description: String(terms).trim() }, converts_to_future_round: true }
    }],
    security_law_exemptions: []
});

// ── people: <name>.vcf + <name>.engagement.json ────────────────────────────────────────────────────────────────────
/** A vCard's formatted name and first email (folded lines joined). */
export function vcardName(textIn) {
    const t = String(textIn ?? '').replace(/\r?\n[ \t]/g, '');
    const prop = k => new RegExp(`^${k}(;[^:]*)?:(.*)$`, 'mi').exec(t)?.[2]?.replace(/\\,/g, ',').replace(/\\;/g, ';').trim() ?? '';
    return { name: prop('FN'), email: prop('EMAIL') };
}
/** The problems with an engagement file (empty: valid). */
export function validateEngagement(x) {
    const out = [];
    if (!plain(x)) return ['an engagement must be a JSON object'];
    if (x.format !== ENGAGEMENT_FORMAT) out.push(`format must be "${ENGAGEMENT_FORMAT}"`);
    if (!text(x.person) || !/\.vcf$/i.test(x.person)) out.push('person must be a ref to the person\'s .vcf');
    if (!ENGAGEMENT_KINDS.includes(x.kind)) out.push(`kind must be one of ${ENGAGEMENT_KINDS.join(', ')}`);
    if (!isUnknown(x.start) && !validDate(x.start)) out.push('start must be a date, or unknown with why');
    if (x.end !== undefined && x.end !== null && !validDate(x.end)) out.push('end must be a date or null');
    if (x.workJurisdiction !== undefined && x.workJurisdiction !== null && !CODE.test(x.workJurisdiction)) out.push('workJurisdiction must be a jurisdiction code');
    if (x.pay !== undefined && x.pay !== null && (!plain(x.pay) || parseQuantity(x.pay.amount, '.') === null || !/^[A-Z]{3}$/.test(x.pay.currency ?? '') || !PAY_PER.includes(x.pay.per))) out.push(`pay must be { amount, currency, per: ${PAY_PER.join(' | ')} } or null`);
    return out;
}
/**
 * People from the files under the people folder: `cards` [{ path, text }] (.vcf) and `engagements` [{ path, json }]
 * (paths from the same folder). → { people: [{ path, name, email, engagements, active }], engagements (valid ones,
 * with `path` and `personPath`), problems }. An engagement whose card is missing is still counted, and said.
 * `on`: the date that decides who is active (no end, or an end after it).
 */
/**
 * Whether an engagement is active on `on`: started by then (an unknown start counts as started: the file records an
 * engagement it does not know the start of, and lists that start as an open fact) and not ended before it.
 */
const activeOn = (x, on) => (isUnknown(x.start) || x.start <= on) && (!x.end || x.end >= on);
export function readPeople({ cards = [], engagements = [], on }) {
    const problems = [], people = new Map(cards.map(c => [c.path, { path: c.path, ...vcardName(c.text), engagements: [], active: false }]));
    const valid = [];
    for (const e of engagements) {
        const bad = validateEngagement(e.json);
        if (bad.length) { problems.push(`${e.path}: ${bad.join('; ')}`); continue; }
        const dir = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/') + 1) : '';
        const personPath = resolveRef(`${dir}x`, e.json.person)?.path ?? e.json.person;
        const x = { ...e.json, path: e.path, personPath };
        valid.push(x);
        let p = people.get(personPath);
        if (!p) { problems.push(`${e.path}: names ${e.json.person}, which is not here`); p = { path: personPath, name: e.json.person.replace(/\.vcf$/i, ''), email: '', engagements: [], active: false }; people.set(personPath, p); }
        p.engagements.push(x);
        if (activeOn(x, on)) p.active = true;
    }
    const openFacts = valid.flatMap(x => Object.entries(x).filter(([, v]) => isUnknown(v)).map(([k, v]) => ({ path: `${x.path}/${k}`, why: unknownWhy(v) })));
    return { people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)), engagements: valid.filter(x => activeOn(x, on)), problems, openFacts };
}
/** `<stem>.engagement.json`, then `<stem> 2.engagement.json` …, free in `taken`. */
export function engagementFileName(personStem, taken) {
    for (let i = 1; ; i++) { const n = `${personStem}${i > 1 ? ` ${i}` : ''}${ENGAGEMENT_EXT}`; if (!taken.has(n)) return n; }
}
/** A file stem from a person's or a thing's name: no slashes, control characters or leading dots. */
export const fileStem = s => String(s ?? '').replace(/[/\\:*?"<>|]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120) || 'Untitled';

// ── registrations ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Each registration with `state`: 'expired' | 'expiring' (within `soonDays`) | 'current' | 'no-expiry'. */
export function registrationStates(company, { on, soonDays = 60 }) {
    const soon = addDays(on, soonDays);
    return (company?.standard?.enabled ? company.standard.registrations ?? [] : []).map(r => ({ ...r, state: !r.expires ? 'no-expiry' : r.expires < on ? 'expired' : r.expires <= soon ? 'expiring' : 'current' }));
}

// ── iCalendar events for deadlines ────────────────────────────────────────────────────────────────────────────────
/** A deadline's event file name and id: the same obligation on the same date is the same file. */
export function deadlineEventName(d) {
    const slug = `${d.date}-${d.jurisdiction}-${d.id}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    return { file: `${slug}.ics`, id: `company-deadline-${slug}` };
}

// ── what falls due, from every source the company names ───────────────────────────────────────────────────────────
/** The day the company's look ahead ends: `on` plus its `<Compliance horizon>` (a term, "18 months"), else one year. */
export function horizonEnd(company, on) {
    const m = /^\s*(\d{1,3})\s+(day|week|month|year)s?\s*$/i.exec(String(known(company)?.compliance?.horizon ?? ''));
    if (!m) return addDays(on, 365);
    const n = +m[1], unit = m[2].toLowerCase(), d = parseDate(on);
    return unit === 'day' ? addDays(on, n) : unit === 'week' ? addDays(on, 7 * n) : ymd(d.y, d.m + (unit === 'month' ? n : 12 * n), d.d);
}
/**
 * The events of the company's calendar folder (`files`: [{ path, text }], each an `.ics`) in [from, to], in the shape
 * `deadlines()` gives (`source: 'calendar'`, `ref` the event's file). A file the app wrote for a deadline it already
 * lists (`written`: the names `deadlineEventName` gives) is that deadline, so it is not listed twice.
 */
export function calendarDeadlines(files, { from, to, written = new Set() }) {
    const out = [];
    for (const f of files) {
        const name = String(f.path).split('/').pop();
        if (written.has(name)) continue;
        for (const e of icsEvents(f.text ?? '', { horizon: Date.parse(`${to}T23:59:59Z`) }).events) {
            const date = e.start?.date;
            if (!date || date < from || date > to) continue;
            out.push({ key: `calendar:${f.path}:${date}`, id: name.replace(/\.ics$/i, ''), date, name: e.summary, jurisdiction: '', jurisdictionName: null, authority: null, url: null, amount: null, note: e.description ?? null, sources: [], applies: 'yes', source: 'calendar', ref: f.path });
        }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}
