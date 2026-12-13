/**
 * The jurisdiction catalog (docs/formats.md "jurisdictions"): what a place requires of a company, as one plain file per
 * jurisdiction, `global/jurisdictions/<code>.json`. A company that turns on its standard names its jurisdictions;
 * the app reads their files and the files above them (`parent`) to offer entity forms, registration-id formats, a chart
 * of accounts and the obligations that fall due. Pure: no DOM, no storage, no network.
 *
 * The catalog says what is due and where that fact came from. It never says a company is compliant, and it is not
 * legal advice. Every form, registration and obligation cites its sources with the date someone checked them, so a
 * stale fact can be found and rechecked.
 */
import { BUSINESS_SCHEMES, codesProblems } from './classification.js';

export const JURISDICTION_FORMAT = 'commandagi-jurisdiction';
export const JURISDICTION_LEVELS = Object.freeze(['country', 'subdivision', 'county', 'city', 'other']);
export const DUE_KINDS = Object.freeze(['annual', 'anniversary', 'after-fiscal-year-end', 'after-period-end', 'on-dates', 'once', 'periodic', 'biennial']);
export const CHARTS_OF_ACCOUNTS = Object.freeze(['us-gaap', 'ifrs', 'uk-frs102', 'de-skr03', 'fr-pcg', 'cn-cas', 'jp-gaap', 'generic']);
/** What must be true of a company for an obligation or registration to apply, beyond its form (optional `condition`). */
export const CONDITIONS = Object.freeze(['employer', 'pays-contractors', 'taxable-sales', 'business-property', 'gross-receipts', 'establishment-20-249-employees']);
/** What an IP deadline rule (`ipDeadlines`) applies to and the date it counts from (docs/formats.md § jurisdictions). */
export const IP_KINDS = Object.freeze(['patent', 'trademark', 'copyright', 'design', 'trade-secret', 'other']);
/** `unregistered`: a right that exists without a filing (a copyright, a common-law mark), none filed. */
export const IP_STAGES = Object.freeze(['unregistered', 'provisional', 'pending', 'granted', 'registered', 'lapsed', 'abandoned']);
/** The weekdays a holiday rule may name, in calendar order (Sunday first, as JavaScript counts them). */
export const WEEKDAYS = Object.freeze(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);
/** The code of the generic file for a place the catalog does not list. */
export const OTHER_JURISDICTION = 'XX';

const LIABILITY = ['limited', 'unlimited'];
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const CODE = {
    country: /^[A-Z]{2}$/,
    subdivision: /^[A-Z]{2}-[A-Z0-9]{1,3}$/,
    county: /^[A-Z]{2}-[A-Z0-9]{1,3}-[0-9A-Z]{2,6}$/,
    city: /^[A-Z]{2}-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?-[a-z0-9][a-z0-9-]{0,47}$/,
    other: /^XX$/,
};
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const int = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
// http is allowed: some official registries serve nothing else (Brazil's SPED portal).
const web = u => typeof u === 'string' && /^https?:\/\/[^\s]+$/.test(u);
const validDate = s => { const m = DATE.exec(String(s)); return !!m && int(+m[2], 1, 12) && int(+m[3], 1, MONTH_DAYS[+m[2] - 1]) && !(+m[2] === 2 && +m[3] === 29 && +m[1] % 4 !== 0); };
const compiles = p => { try { new RegExp(p); return true; } catch { return false; } };

/** The parent a code must name, from the code itself (a county's state, a city's state or county). */
export function parentOf(code, level) {
    if (level === 'country' || level === 'other') return null;
    if (level === 'city') return String(code).replace(/-[a-z0-9][a-z0-9-]*$/, '');
    return String(code).replace(/-[^-]+$/, '');
}

function checkSources(sources, where, out) {
    if (!Array.isArray(sources) || sources.length === 0) return void out.push(`${where} must cite at least one source.`);
    sources.forEach((s, i) => {
        if (!plain(s)) return void out.push(`${where} source ${i + 1} must be an object.`);
        if (!web(s.url)) out.push(`${where} source ${i + 1} must have a web url.`);
        if (!text(s.title)) out.push(`${where} source ${i + 1} must have a title.`);
        if (!validDate(s.checked)) out.push(`${where} source ${i + 1} must have a checked date (YYYY-MM-DD).`);
    });
}

/** The problem with a `due`, as a sentence, or null. Kinds and their fields: docs/formats.md § jurisdictions. */
export function dueProblem(due) {
    if (!plain(due)) return 'must be an object';
    if (due.roll !== undefined && due.roll !== 'next-business-day') return 'roll is "next-business-day" or absent';
    if (due.businessDays !== undefined && due.kind !== 'once') return 'businessDays belongs to a once due';
    if (due.firstYearAfterFormation !== undefined) {
        const supported = due.kind === 'annual' || (due.kind === 'biennial' && due.of === 'formation-year');
        if (!supported || !int(due.firstYearAfterFormation, 0, 2)) return 'firstYearAfterFormation needs annual or biennial of formation-year and an integer (0–2)';
    }
    switch (due.kind) {
        case 'annual':
            return int(due.month, 1, 12) && int(due.day, 1, MONTH_DAYS[due.month - 1]) ? null : 'annual needs a month (1–12) and a day that month has';
        case 'anniversary':
            if (due.of !== 'formation') return 'anniversary is of "formation"';
            if (!int(due.monthsAfter, -12, 12)) return 'anniversary needs monthsAfter (−12 to 12)';
            if (due.daysAfter !== undefined && !int(due.daysAfter, 0, 90)) return 'anniversary daysAfter is a whole number of days (0–90)';
            return ['month', 'month-start', 'quarter', 'day'].includes(due.window) ? null : 'anniversary window is "month", "month-start", "quarter" or "day"';
        case 'after-fiscal-year-end':
            if (due.daysAfter !== undefined && !int(due.daysAfter, 0, 90)) return 'after-fiscal-year-end daysAfter is a whole number of days (0–90)';
            return int(due.months, 0, 12) && int(due.day, 0, 31) ? null : 'after-fiscal-year-end needs months (0–12) and a day (0–31; 0 = the year end\'s own day of the month)';
        case 'after-period-end':
            if (!['month', 'quarter'].includes(due.every)) return 'after-period-end is every "month" or "quarter"';
            if (!int(due.months, 0, 12)) return 'after-period-end needs months (0–12) after the period end';
            return int(due.days, 0, 90) ? null : 'after-period-end needs days (0–90) after that month';
        case 'on-dates':
            if (!Array.isArray(due.months) || !due.months.length || due.months.length > 12 || !due.months.every(m => int(m, 1, 12))) return 'on-dates needs months (a list of 1–12, one or more)';
            if (new Set(due.months).size !== due.months.length) return 'on-dates months are distinct';
            if (due.of !== undefined && !['calendar', 'tax-year'].includes(due.of)) return 'on-dates is of "calendar" or "tax-year"';
            return int(due.day, 1, 31) ? null : 'on-dates needs a day (1–31; a day past a short month is that month\'s last day)';
        case 'once':
            if (!['formation', 'hire'].includes(due.of)) return 'once is of "formation" or "hire"';
            if (due.businessDays !== undefined)
                return due.withinDays !== undefined ? 'once takes withinDays or businessDays, not both'
                    : int(due.businessDays, 1, 366) ? null : 'once needs businessDays (1 or more)';
            return int(due.withinDays, 0, 3660) ? null : 'once needs withinDays (0 or more)';
        case 'periodic':
            if (!['month', 'quarter'].includes(due.every)) return 'periodic is every "month" or "quarter"';
            return int(due.day, 1, 31) ? null : 'periodic needs a day (1–31) of the month after the period';
        case 'biennial':
            if (!['formation', 'formation-year', 'odd-years', 'even-years'].includes(due.of)) return 'biennial is of "formation", "formation-year", "odd-years" or "even-years"';
            if (due.of === 'formation') return due.month === undefined && due.day === undefined ? null : 'biennial of formation takes no month or day (it falls in the anniversary month)';
            return int(due.month, 1, 12) && int(due.day, 1, MONTH_DAYS[due.month - 1]) ? null : 'biennial of a year needs a month and a day';
        default:
            return `kind must be one of ${DUE_KINDS.join(', ')}`;
    }
}

function checkAmount(amount, where, out) {
    if (amount === null) return;
    if (!plain(amount)) return void out.push(`${where} amount must be null or an object.`);
    if (!/^[A-Z]{3}$/.test(amount.currency ?? '')) out.push(`${where} amount must name a currency (ISO 4217).`);
    const has = k => amount[k] !== undefined;
    if (!has('fixed') && !has('minimum') && !text(amount.note)) out.push(`${where} amount must have fixed, minimum or a note.`);
    for (const k of ['fixed', 'minimum', 'maximum'])
        if (has(k) && !(typeof amount[k] === 'number' && amount[k] >= 0)) out.push(`${where} amount ${k} must be a number of 0 or more.`);
    if (has('note') && !text(amount.note)) out.push(`${where} amount note must be text.`);
}

function checkAppliesTo(list, where, out) {
    if (!Array.isArray(list) || list.length === 0 || !list.every(text)) out.push(`${where} appliesTo must be ["*"] or a list of form ids.`);
    else if (list.includes('*') && list.length > 1) out.push(`${where} appliesTo "*" stands alone.`);
}

/**
 * The place's holidays (`docs/formats.md` § jurisdictions): a fixed day (`month`, `day`) or a weekday rule (`month`,
 * `weekday`, `nth`). A due date that falls on one moves to the next business day (`due.roll`).
 */
function checkHolidays(list, out) {
    if (list === undefined) return;
    if (!Array.isArray(list)) return void out.push('holidays must be a list.');
    const seen = new Set();
    list.forEach((h, i) => {
        const at = `holiday ${i + 1}`;
        if (!plain(h)) return void out.push(`${at} must be an object.`);
        if (!text(h.name)) out.push(`${at} must have a name.`);
        if (!int(h.month, 1, 12)) return void out.push(`${at} month must be 1–12.`);
        if ((h.day !== undefined) === (h.weekday !== undefined)) return void out.push(`${at} is a fixed day (day) or a weekday rule (weekday and nth).`);
        if (h.day !== undefined && !int(h.day, 1, MONTH_DAYS[h.month - 1])) out.push(`${at} day must be a day that month has.`);
        if (h.weekday !== undefined) {
            if (!WEEKDAYS.includes(h.weekday)) out.push(`${at} weekday must be one of ${WEEKDAYS.join(', ')}.`);
            if (!(h.nth === -1 || int(h.nth, 1, 5))) out.push(`${at} nth must be 1–5, or −1 for the last one.`);
        }
        const key = `${h.month}|${h.day ?? `${h.weekday}|${h.nth}`}`;
        if (seen.has(key)) out.push(`${at} repeats another holiday of the file.`);
        else seen.add(key);
    });
}

function checkIds(list, where, out) {
    const seen = new Set();
    for (const x of list) {
        if (!plain(x)) { out.push(`every entry of ${where} must be an object.`); continue; }
        if (!ID.test(x.id ?? '')) out.push(`${where} id "${x.id}" must be lowercase letters, digits and hyphens.`);
        else if (seen.has(x.id)) out.push(`${where} id "${x.id}" is used twice.`);
        seen.add(x.id);
        if (!text(x.name)) out.push(`${where} "${x.id}" must have a name.`);
    }
}

/** Check one jurisdiction file → its problems as sentences (empty: valid). It checks the file alone; validateCatalog checks how files fit. */
export function validateJurisdiction(j) {
    const out = [];
    if (!plain(j)) return ['A jurisdiction file must be a JSON object.'];
    if (j.format !== JURISDICTION_FORMAT) out.push(`format must be "${JURISDICTION_FORMAT}".`);
    if (!JURISDICTION_LEVELS.includes(j.level)) out.push(`level must be one of ${JURISDICTION_LEVELS.join(', ')}.`);
    else {
        if (!CODE[j.level].test(j.code ?? '')) out.push(`code "${j.code}" is not a ${j.level} code.`);
        else if (j.code.startsWith('US-') && j.level === 'county' && !/^US-[A-Z]{2}-[0-9]{5}$/.test(j.code)) out.push(`a US county code is US-<state>-<5-digit county FIPS>.`);
        const parent = parentOf(j.code, j.level);
        if ((j.parent ?? null) !== parent) out.push(`parent must be ${parent === null ? 'null' : `"${parent}"`} for ${j.level} "${j.code}".`);
    }
    if (!text(j.name)) out.push('name must be text.');
    if (j.currency !== null && !/^[A-Z]{3}$/.test(j.currency ?? '')) out.push('currency must be an ISO 4217 code or null.');
    if (!Array.isArray(j.languages) || !j.languages.every(l => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l))) out.push('languages must be a list of language tags.');
    if (j.fiscalYearDefault !== null && !validDate(`2000-${j.fiscalYearDefault}`)) out.push('fiscalYearDefault must be "MM-DD" or null.');
    if (j.chartOfAccounts !== null && !CHARTS_OF_ACCOUNTS.includes(j.chartOfAccounts)) out.push(`chartOfAccounts must be one of ${CHARTS_OF_ACCOUNTS.join(', ')} or null.`);
    for (const k of ['entityForms', 'registrations', 'obligations', 'workerClassifications'])
        if (!Array.isArray(j[k])) out.push(`${k} must be a list.`);
    if (j.taxClassifications !== undefined && !Array.isArray(j.taxClassifications)) out.push('taxClassifications must be a list.');
    if (out.length && out.some(s => s.endsWith('must be a list.'))) return out;

    checkHolidays(j.holidays, out);
    checkIds(j.entityForms, 'entityForms', out);
    for (const f of j.entityForms) {
        if (!plain(f)) continue;
        if (!LIABILITY.includes(f.liability)) out.push(`form "${f.id}" liability must be "limited" or "unlimited".`);
        if (f.registry !== null && !text(f.registry)) out.push(`form "${f.id}" must name its registry (or null when none keeps it).`);
        if (f.idFormat !== null && f.idFormat !== undefined) {
            if (!plain(f.idFormat) || !text(f.idFormat.name)) out.push(`form "${f.id}" idFormat must have a name.`);
            else if (f.idFormat.pattern !== null && !(typeof f.idFormat.pattern === 'string' && compiles(f.idFormat.pattern))) out.push(`form "${f.id}" idFormat pattern does not compile.`);
        }
        else if (f.idFormat === undefined) out.push(`form "${f.id}" must have idFormat (null when unknown).`);
        checkSources(f.sources, `form "${f.id}"`, out);
    }
    checkIds(j.taxClassifications ?? [], 'taxClassifications', out);
    for (const t of j.taxClassifications ?? []) if (plain(t)) checkSources(t.sources, `tax classification "${t.id}"`, out);
    checkIds(j.registrations, 'registrations', out);
    for (const r of j.registrations) {
        if (!plain(r)) continue;
        if (!text(r.issuer)) out.push(`registration "${r.id}" must name its issuer.`);
        if (r.pattern !== null && !(typeof r.pattern === 'string' && compiles(r.pattern))) out.push(`registration "${r.id}" pattern must be a regular expression that compiles, or null.`);
        checkAppliesTo(r.appliesTo, `registration "${r.id}"`, out);
        if (r.condition !== undefined && !CONDITIONS.includes(r.condition)) out.push(`registration "${r.id}" condition must be one of ${CONDITIONS.join(', ')}.`);
        checkSources(r.sources, `registration "${r.id}"`, out);
    }
    checkIds(j.obligations, 'obligations', out);
    for (const o of j.obligations) {
        if (!plain(o)) continue;
        const where = `obligation "${o.id}"`;
        checkAppliesTo(o.appliesTo, where, out);
        if (o.origin !== undefined && !['domestic', 'foreign'].includes(o.origin)) out.push(`${where} origin must be domestic or foreign.`);
        if (!text(o.authority)) out.push(`${where} must name its authority.`);
        if (!web(o.url)) out.push(`${where} must have a web url.`);
        const p = dueProblem(o.due);
        if (p) out.push(`${where} due: ${p}.`);
        if (o.amount === undefined) out.push(`${where} must have an amount (null when it varies or is unknown).`);
        else checkAmount(o.amount, where, out);
        if (o.condition !== undefined && !CONDITIONS.includes(o.condition)) out.push(`${where} condition must be one of ${CONDITIONS.join(', ')}.`);
        if (o.note !== undefined && !text(o.note)) out.push(`${where} note must be text.`);
        // An industry obligation names business codes (./classification.js), matched by prefix against a company's `codes`.
        if (o.industries !== undefined) {
            if (!Array.isArray(o.industries) || !o.industries.length) out.push(`${where} industries must be a list of business codes (naics:31).`);
            else out.push(...codesProblems(o.industries, { at: `${where} industries`, schemes: BUSINESS_SCHEMES, max: Infinity }));
        }
        checkSources(o.sources, where, out);
    }
    if (j.ipDeadlines !== undefined && !Array.isArray(j.ipDeadlines)) out.push('ipDeadlines must be a list.');
    checkIds(j.ipDeadlines ?? [], 'ipDeadlines', out);
    for (const r of j.ipDeadlines ?? []) {
        if (!plain(r)) continue;
        const where = `IP deadline "${r.id}"`;
        if (!IP_KINDS.includes(r.kind)) out.push(`${where} kind must be one of ${IP_KINDS.join(', ')}.`);
        if (!Array.isArray(r.stages) || !r.stages.length || !r.stages.every(x => IP_STAGES.includes(x))) out.push(`${where} stages must be a list of ${IP_STAGES.join(', ')}.`);
        if (!['filed', 'registered'].includes(r.from)) out.push(`${where} from must be filed or registered.`);
        if (!int(r.monthsAfter, 1, 600)) out.push(`${where} monthsAfter must be 1–600.`);
        for (const k of ['opensMonthsBefore', 'graceMonths']) if (r[k] !== undefined && !int(r[k], 0, 24)) out.push(`${where} ${k} must be 0–24.`);
        if (r.everyMonths !== undefined && !int(r.everyMonths, 1, 600)) out.push(`${where} everyMonths must be 1–600.`);
        if (!text(r.authority)) out.push(`${where} must name its authority.`);
        if (!web(r.url)) out.push(`${where} must have a web url.`);
        if (r.amount === undefined) out.push(`${where} must have an amount (null when it varies or is unknown).`);
        else checkAmount(r.amount, where, out);
        if (r.note !== undefined && !text(r.note)) out.push(`${where} note must be text.`);
        checkSources(r.sources, where, out);
    }
    checkIds(j.workerClassifications, 'workerClassifications', out);
    checkSources(j.sources, 'the file', out);
    if (!validDate(j.checked)) out.push('checked must be a date (YYYY-MM-DD).');
    return out;
}

/** The file and every file above it: [self, parent, …, country]. `lookup(code)` returns a file or null. Throws on a gap or a loop. */
export function jurisdictionChain(code, lookup) {
    const chain = [], seen = new Set();
    for (let c = code; c !== null && c !== undefined;) {
        if (seen.has(c)) throw Error(`jurisdiction "${c}" is its own ancestor.`);
        seen.add(c);
        const j = lookup(c);
        if (!j) throw Error(chain.length ? `jurisdiction "${chain.at(-1).code}" names parent "${c}", which is not in the catalog.` : `jurisdiction "${c}" is not in the catalog.`);
        chain.push(j);
        c = j.parent;
    }
    return chain;
}

/**
 * Check how files fit together: each file is named `<code>.json`, every parent is present, and every appliesTo id names
 * a form or tax classification of the file or a file above it. `files` maps file name → parsed file.
 */
export function validateCatalog(files) {
    const out = [], byCode = new Map();
    for (const [name, j] of Object.entries(files)) {
        for (const p of validateJurisdiction(j)) out.push(`${name}: ${p}`);
        if (plain(j) && name !== `${j.code}.json`) out.push(`${name}: the file name must be "${j.code}.json".`);
        if (plain(j)) byCode.set(j.code, j);
    }
    if (!byCode.has(OTHER_JURISDICTION)) out.push(`the catalog must have "${OTHER_JURISDICTION}.json" for a place it does not list.`);
    for (const j of byCode.values()) {
        let chain;
        try { chain = jurisdictionChain(j.code, c => byCode.get(c) ?? null); }
        catch (e) { out.push(`${j.code}.json: ${e.message}`); continue; }
        const known = new Set(chain.flatMap(x => [...(x.entityForms ?? []), ...(x.taxClassifications ?? [])].map(f => f?.id)));
        for (const r of [...(j.registrations ?? []), ...(j.obligations ?? [])])
            for (const id of Array.isArray(r?.appliesTo) ? r.appliesTo : [])
                if (id !== '*' && !known.has(id)) out.push(`${j.code}.json: "${r.id}" applies to "${id}", which no form or tax classification here or above declares.`);
    }
    return out;
}
