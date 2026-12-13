/**
 * A COMPANY'S PEOPLE OPERATIONS (docs/formats.md § companies, "people operations"). The company's code declares the
 * team in one `<Team>` element: its roles (the org chart), compensation bands, benefit plans, onboarding and
 * offboarding checklists, and the hiring folder. The payroll provider is the company's finance (`<Payroll provider
 * ledger register schedule>`, ./company-finance.js): a payroll run posts to its ledger. Everything else stays a plain file that this module
 * reads:
 *
 *   people/<Name>.vcf                    the person (vCard 3.0): a candidate and an employee are the same card
 *   people/<Name>.engagement.json        one engagement; this module reads its `position` (a role id), `stakeholder`
 *                                        (an OCF stakeholder id), `forms` (which required form is on file, by a ref
 *                                        to the document, never its fields) and `benefits` (enrolments)
 *   <hiring>/<Title>.requisition.json    an open position
 *   <hiring>/<Title>/<Name>.application.json
 *                                        a candidate's application: its stages, and the offer once drafted
 *   <hiring>/<Title>/<Name> offer.md     an offer letter drafted from a template (a draft, never sent by an agent)
 *   books/main.journal                   a payroll run is one hledger transaction with the code `payroll-<date>`,
 *                                        naming the provider and the provider's report; no bank or tax number
 *   <people>/<checklist>/<Name>/…task.tsx
 *                                        an onboarding or offboarding checklist: one task, a subtask per step
 *
 * A person's equity is read from the cap table (Open Cap Table Format), never copied. The required hiring forms
 * (Form I-9, Form W-4 …) come from a catalog (`global/hiring-forms/<code>.json`); the files record only that a form
 * is on file and where the person keeps it.
 *
 * Privacy (docs/integrity.md § secret files): no file this module writes or accepts holds a tax id of a person, a
 * bank or card number, a date of birth or an identity document's number. `privacyProblems` refuses them by key and by
 * shape. Templates and catalogs are not legal advice; nothing here submits, files, pays or sends.
 *
 * Pure: no DOM, no storage, no network.
 */
import {
    validDate, parseQuantity, formatQuantity, addDays, addBusinessDays, resolveRef, fileStem, postingLine,
    ENGAGEMENT_KINDS, ENGAGEMENT_FORMAT, PAY_PER,
} from './company.js';
import { bankAccountsOf } from './company-finance.js';

export const REQUISITION_FORMAT = 'commandagi-requisition';
export const APPLICATION_FORMAT = 'commandagi-application';
export const REQUISITION_EXT = '.requisition.json', APPLICATION_EXT = '.application.json';
export const BENEFIT_KINDS = Object.freeze(['health', 'dental', 'vision', 'retirement', 'life', 'disability', 'commuter', 'leave', 'other']);
export const CHECKLIST_WHEN = Object.freeze(['start', 'end']);
/** A candidate's stages, in order; the last three end an application. */
export const STAGES = Object.freeze(['applied', 'screen', 'interview', 'offer', 'hired', 'rejected', 'withdrawn']);
export const CLOSED_STAGES = Object.freeze(['hired', 'rejected', 'withdrawn']);
export const REQUISITION_STATES = Object.freeze(['open', 'on-hold', 'filled', 'closed']);
export const OFFER_STATES = Object.freeze(['draft', 'sent', 'accepted', 'declined', 'withdrawn']);
/** The accounts a payroll run posts to when the finance names none (the shipped charts' names). */
export const PAYROLL_ACCOUNTS = Object.freeze({ wages: 'Expenses:Salaries and Wages', cash: 'Assets:Cash' });
/** What every offer letter, form list and checklist says about itself. */
export const NOT_ADVICE = 'A template, not legal advice. Check it against the law where the person works, with a lawyer where it matters, before anyone signs or sends it.';

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const CODE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?)?(-[a-z0-9][a-z0-9-]{0,47})?)$/;
const decimal = v => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string' ? parseQuantity(String(v).replace(/,/g, ''), '.') : null;
const whole = v => { const q = decimal(v); return q !== null && q >= 0n && q % 10n ** 8n === 0n ? Number(q / 10n ** 8n) : null; };
const folder = ref => String(ref ?? '').replace(/\/?$/, '/');
const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

// ── privacy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// A key, lower case with every character but a letter or a digit removed, that names what an agent never stores.
const PRIVATE_KEYS = new Set([
    'ssn', 'sin', 'nino', 'tin', 'itin', 'taxid', 'taxpayerid', 'taxnumber', 'taxidentificationnumber', 'socialsecurity', 'socialsecuritynumber',
    'nationalid', 'nationalidnumber', 'nationalinsurancenumber', 'steueridentifikationsnummer', 'passport', 'passportnumber', 'aliennumber',
    'uscisnumber', 'i94number', 'visanumber', 'driverslicense', 'driverslicence', 'driverslicensenumber', 'licensenumber', 'documentnumber',
    'bankaccount', 'bankaccountnumber', 'accountnumber', 'routingnumber', 'aba', 'iban', 'swift', 'bic', 'sortcode', 'cardnumber', 'pan',
    'dateofbirth', 'dob', 'birthdate', 'birthday', 'password', 'pin',
]);
const SSN_SHAPE = /^\d{3}-\d{2}-\d{4}$/;
const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
/**
 * Where `value` holds what a people-operations file never holds (a person's tax id, a bank or card number, a date of
 * birth, an identity document's number), as sentences; empty when it holds none. Keys are compared without case or
 * punctuation (`SSN`, `bank_account`, `dateOfBirth`); a text shaped like a US social security number or an IBAN is
 * refused wherever it is.
 */
export function privacyProblems(value, at = '') {
    const out = [];
    const walk = (v, where) => {
        if (typeof v === 'string') {
            const s = v.replace(/\s/g, '');
            if (SSN_SHAPE.test(v.trim()) || IBAN_SHAPE.test(s)) out.push(`${where || 'a value'} looks like a tax id or a bank account number, which these files never hold`);
            return;
        }
        if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${where}[${i}]`));
        if (!plain(v)) return;
        for (const [k, x] of Object.entries(v)) {
            const name = where ? `${where}.${k}` : k;
            if (PRIVATE_KEYS.has(k.toLowerCase().replace(/[^a-z0-9]/g, ''))) out.push(`${name}: these files never hold a person's tax id, bank or card number, date of birth or identity document number (the person gives it to the payroll provider or keeps the form)`);
            else walk(x, name);
        }
    };
    walk(value, at);
    return out;
}

// ── the team, as the code declares it ───────────────────────────────────────────────────────────────────────────────
/** An empty team: the hiring folder beside the company's people. */
export const newTeam = ({ hiring = null } = {}) => ({ hiring, roles: [], bands: [], benefits: [], checklists: [] });

/** The problems with a company's people operations, as `validateCompany` joins them (docs/company-substrate.md). */
export const validatePeopleOps = c => validateTeam(c?.team);

/** The problems with a company's `team` (empty: valid). A team is optional; `undefined` has none. */
export function validateTeam(t) {
    if (t === undefined || t === null) return [];
    if (!plain(t)) return ['team must be an object.'];
    const out = [];
    if (t.hiring !== undefined && t.hiring !== null && !text(t.hiring)) out.push('team.hiring must be a ref to a folder or null.');
    if (t.offerLetter !== undefined && t.offerLetter !== null && !text(t.offerLetter)) out.push('team.offerLetter must be a ref to a template or null.');
    const list = (k, each) => {
        if (t[k] === undefined) return;
        if (!Array.isArray(t[k])) return void out.push(`team.${k} must be a list.`);
        const ids = new Set();
        t[k].forEach((x, i) => {
            const at = `${k.replace(/s$/, '')} ${i + 1}`;
            if (!plain(x)) return void out.push(`${at} must be an object.`);
            if ('id' in x || k !== 'benefits') {
                if (!text(x.id)) out.push(`${at} needs an id.`);
                else if (ids.has(x.id)) out.push(`${at}: the id ${x.id} is used twice.`);
                else ids.add(x.id);
            }
            each(x, at);
        });
    };
    const bandIds = new Set((Array.isArray(t.bands) ? t.bands : []).map(b => b?.id));
    const roleIds = new Set((Array.isArray(t.roles) ? t.roles : []).map(r => r?.id));
    list('roles', (r, at) => {
        if (!text(r.title)) out.push(`${at} needs a title.`);
        if (r.reportsTo !== undefined && r.reportsTo !== null && !roleIds.has(r.reportsTo)) out.push(`${at}: reports to ${r.reportsTo}, which is not a role of the team.`);
        if (r.band !== undefined && r.band !== null && !bandIds.has(r.band)) out.push(`${at}: names the band ${r.band}, which the team does not have.`);
        if (r.headcount !== undefined && !(whole(r.headcount) >= 1)) out.push(`${at}: headcount is a whole number, 1 or more.`);
        if (r.kind !== undefined && !ENGAGEMENT_KINDS.includes(r.kind)) out.push(`${at}: kind is one of ${ENGAGEMENT_KINDS.join(', ')}.`);
    });
    // A reporting line that comes back to a role is not an org chart.
    for (const r of Array.isArray(t.roles) ? t.roles : []) {
        const seen = new Set([r?.id]);
        for (let up = t.roles.find(x => x?.id === r?.reportsTo); up; up = t.roles.find(x => x?.id === up.reportsTo)) {
            if (seen.has(up.id)) { out.push(`role ${r.id}: its reporting line comes back to ${up.id}.`); break; }
            seen.add(up.id);
        }
    }
    list('bands', (b, at) => {
        if (!/^[A-Z]{3}$/.test(b.currency ?? '')) out.push(`${at}: currency is an ISO 4217 code (USD).`);
        if (!PAY_PER.includes(b.per)) out.push(`${at}: per is one of ${PAY_PER.join(', ')}.`);
        const [lo, mid, hi] = [b.min, b.mid, b.max].map(v => v === undefined ? undefined : decimal(v));
        if (lo === null || lo === undefined || hi === null || hi === undefined || lo < 0n) out.push(`${at}: min and max are amounts (decimal text).`);
        else if (lo > hi) out.push(`${at}: min is more than max.`);
        if (mid === null || (mid !== undefined && lo && hi && (mid < lo || mid > hi))) out.push(`${at}: mid is an amount between min and max.`);
    });
    list('benefits', (b, at) => {
        if (!BENEFIT_KINDS.includes(b.kind)) out.push(`${at}: kind is one of ${BENEFIT_KINDS.join(', ')}.`);
        for (const k of ['starts', 'renews']) if (b[k] !== undefined && b[k] !== null && !validDate(b[k])) out.push(`${at}: ${k} is a date.`);
        if (b.eligible !== undefined && (!Array.isArray(b.eligible) || !b.eligible.every(k => ENGAGEMENT_KINDS.includes(k)))) out.push(`${at}: eligible lists engagement kinds.`);
        if (b.waitingDays !== undefined && whole(b.waitingDays) === null) out.push(`${at}: waitingDays is a whole number of days.`);
        if (b.employerShare !== undefined) { const q = decimal(b.employerShare); if (q === null || q < 0n || q > 100n * 10n ** 8n) out.push(`${at}: employerShare is a percentage from 0 to 100.`); }
    });
    list('checklists', (c, at) => {
        if (!CHECKLIST_WHEN.includes(c.when)) out.push(`${at}: when is start or end.`);
        if (c.kinds !== undefined && (!Array.isArray(c.kinds) || !c.kinds.every(k => ENGAGEMENT_KINDS.includes(k)))) out.push(`${at}: kinds lists engagement kinds.`);
        if (!Array.isArray(c.steps) || !c.steps.length || !c.steps.every(text)) out.push(`${at}: steps is a list of one step or more.`);
    });
    out.push(...privacyProblems(t, 'team'));
    return out;
}

/** The checklists a company uses: its own, or these when it declares none of that `when`. */
export const DEFAULT_CHECKLISTS = Object.freeze([
    {
        id: 'onboarding', title: 'Onboarding', when: 'start', steps: [
            'Keep the signed offer letter in the person\'s file',
            'The person fills the required forms; record each one as on file',
            'Add the person at the payroll provider (the person enters their own tax and bank details there)',
            'Enroll in benefits, or record a waiver',
            'Give accounts and equipment',
            'Plan the first week with the person\'s manager',
        ],
    },
    {
        id: 'offboarding', title: 'Offboarding', when: 'end', steps: [
            'Record the last day on the engagement',
            'Final pay through the payroll provider, by the date the law where the person works sets',
            'End benefits; send the continuation notice where the law requires one',
            'Tell the person how long they have to exercise vested options',
            'Recover equipment and close accounts',
            'Exit conversation',
        ],
    },
]);
export function checklistsOf(team) {
    const own = Array.isArray(team?.checklists) ? team.checklists : [];
    return [...own, ...DEFAULT_CHECKLISTS.filter(d => !own.some(c => c.when === d.when))];
}

// ── the org chart ───────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The org chart: each role with the people who hold it (active engagements whose `position` is its id), the seats of
 * `roles/assignments.csv` that name it (a principal, a person's account or an agent: docs/organization.md), the
 * openings left (`headcount` less its holders), and the roles that report to it. → { rows: [{ role, depth, holders,
 * seats, open }], unplaced (active engagements of no role), problems }, rows in reporting order (each role before the
 * roles under it).
 */
export function orgChart(team, { engagements = [], seats = [] } = {}) {
    const roles = Array.isArray(team?.roles) ? team.roles : [], problems = [];
    const byId = new Map(roles.map(r => [r.id, r]));
    const holders = new Map(roles.map(r => [r.id, []]));
    const unplaced = [];
    for (const e of engagements) {
        if (e.position && holders.has(e.position)) holders.get(e.position).push(e);
        else {
            if (e.position) problems.push(`${e.path}: holds the position ${e.position}, which is not a role of the team`);
            unplaced.push(e);
        }
    }
    const rows = [], placed = new Set();
    const visit = (r, depth) => {
        if (placed.has(r.id)) return;
        placed.add(r.id);
        const h = holders.get(r.id), headcount = whole(r.headcount ?? 1) ?? 1;
        rows.push({ role: r, depth, holders: h, seats: seats.filter(s => s.role === r.id), open: Math.max(0, headcount - h.length) });
        for (const c of roles.filter(x => x.reportsTo === r.id)) visit(c, depth + 1);
    };
    for (const r of roles.filter(x => !x.reportsTo || !byId.has(x.reportsTo))) visit(r, 0);
    // A role on a cycle is reached by no root: list it, so nothing declared is hidden.
    for (const r of roles) visit(r, 0);
    return { rows, unplaced, problems };
}

/** Each role that holds no one, with its open headcount: what the company is hiring for, or should. */
export const openRoles = chart => chart.rows.filter(r => r.open > 0).map(r => ({ id: r.role.id, title: r.role.title, open: r.open }));

// ── compensation bands ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Where each active engagement's pay sits in its role's band: 'below' | 'within' | 'above', or 'unknown' with why
 * (no role, no band, no pay, another currency or another period: a band is never compared across them, nothing is
 * converted). → [{ engagement, band, state, why? }].
 */
export function bandFit(team, engagements = []) {
    const roles = new Map((team?.roles ?? []).map(r => [r.id, r])), bands = new Map((team?.bands ?? []).map(b => [b.id, b]));
    return engagements.map(e => {
        const role = roles.get(e.position), band = role?.band ? bands.get(role.band) : null;
        const unknown = why => ({ engagement: e, band: band ?? null, state: 'unknown', why });
        if (!role) return unknown('no-role');
        if (!band) return unknown('no-band');
        if (!e.pay) return unknown('no-pay');
        if (e.pay.currency !== band.currency) return unknown('currency');
        if (e.pay.per !== band.per) return unknown('period');
        const q = decimal(e.pay.amount), lo = decimal(band.min), hi = decimal(band.max);
        return { engagement: e, band, state: q < lo ? 'below' : q > hi ? 'above' : 'within' };
    });
}

// ── payroll: one journal transaction a run ──────────────────────────────────────────────────────────────────────────
const PAYROLL_CODE = /^payroll-(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/;
/** The company's payroll of `provider` (its finance's `<Payroll>`), else its first, else null. */
export const payrollOf = (company, provider = null) => { const list = company?.finance?.payroll ?? []; return (provider ? list.find(p => p.provider === provider) : null) ?? list[0] ?? null; };
/**
 * The accounts a run posts to: the payroll's `ledger` (wages and the employer's taxes are payroll's cost), and the
 * first open checking or payments account of the finance's bank accounts; else the shipped charts' names. A
 * `<BankAccount file>` line takes its kind and ledger from its money account: `moneyOf(ref)` gives that document, or
 * null (company-finance.js bankAccountsOf); a file that does not read is skipped.
 */
export function payrollAccounts(company, payroll = payrollOf(company), moneyOf = () => null) {
    const bank = bankAccountsOf(company?.finance, moneyOf).find(b => !b.missing && !b.closed && ['checking', 'payments', undefined].includes(b.kind) && text(b.ledger));
    return { wages: text(payroll?.ledger) ? payroll.ledger : PAYROLL_ACCOUNTS.wages, cash: bank?.ledger ?? PAYROLL_ACCOUNTS.cash };
}
/**
 * A payroll run as hledger journal text: the provider's totals for one pay period, never a person's pay line, tax id
 * or bank account. The code `(payroll-<date>)` names the run; its tags say the provider, the period, the gross pay and
 * the employer's taxes (their sum is the payroll's cost, posted to its ledger), and the provider's report (a ref or
 * an address of the document the provider gives):
 *
 *   2026-11-15 * (payroll-2026-11-15) Payroll 2026-11-01 to 2026-11-15, Gusto  ; payroll:, provider:Gusto, period:…, gross:12000.00, taxes:918.00, report:…
 *       Expenses:Payroll                 12918.00 USD
 *       Assets:Cash:Operating
 */
export function payrollRunEntry({ date, code = `payroll-${date}`, provider, from, to, gross, employerTaxes = '0', currency, accounts, report = null }) {
    if (!validDate(date) || !validDate(from) || !validDate(to)) throw Error('a payroll run needs its date and its period');
    const g = decimal(gross), tx = decimal(employerTaxes);
    if (g === null || g <= 0n || tx === null || tx < 0n) throw Error('gross pay is more than zero, the employer\'s taxes zero or more');
    const clean = s => String(s ?? '').replace(/[\r\n;,]/g, ' ').replace(/\s+/g, ' ').trim();
    const tags = [`payroll:`, `provider:${clean(provider)}`, `period:${from}..${to}`, `gross:${formatQuantity(g, 2).replace(/,/g, '')}`, `taxes:${formatQuantity(tx, 2).replace(/,/g, '')}`, ...(report ? [`report:${clean(report)}`] : [])].join(', ');
    return [`${date} * (${code}) Payroll ${from} to ${to}, ${clean(provider)}  ; ${tags}`, postingLine({ account: accounts.wages, q: g + tx, commodity: currency }), postingLine({ account: accounts.cash })].join('\n') + '\n';
}
/** The hledger tags of a transaction's header line (`; name:value, name2:value2`). */
export function headerTags(line) {
    const at = String(line ?? '').indexOf(';');
    if (at < 0) return {};
    return Object.fromEntries(line.slice(at + 1).split(',').map(s => /^\s*([^\s:,]+):(.*)$/.exec(s)).filter(Boolean).map(m => [m[1], m[2].trim()]));
}
/**
 * The payroll runs of a journal (`readJournal`'s): each transaction whose code is `payroll-<date>`, newest first,
 * with its provider, period and report from the header's tags, read from `texts` (a journal file's ref → its text)
 * when it holds the file the transaction is in. → [{ date, code, provider, from, to, report, total: { commodity: q },
 * line, file }].
 */
export function payrollRuns(journal, texts = {}) {
    const lines = new Map();
    const lineOf = (file, n) => { if (!lines.has(file)) lines.set(file, String(texts[file] ?? '').split(/\r?\n/)); return lines.get(file)[n - 1]; };
    return (journal?.transactions ?? []).filter(t => PAYROLL_CODE.test(t.code ?? '')).map(t => {
        const tags = headerTags(lineOf(t.file ?? '', t.line));
        const [from, to] = String(tags.period ?? '').split('..');
        const total = {};
        for (const p of t.postings) if (p.amount && p.amount.q > 0n) total[p.amount.commodity] = (total[p.amount.commodity] ?? 0n) + p.amount.q;
        return { date: t.date, code: t.code, provider: tags.provider ?? null, from: validDate(from) ? from : null, to: validDate(to) ? to : null, gross: tags.gross ?? null, taxes: tags.taxes ?? null, report: tags.report ?? null, total, line: t.line, file: t.file ?? null };
    }).sort((a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code));
}
/** A code for a run on `date` that the journal does not have yet (`payroll-2026-11-15`, then `…-2`). */
export function payrollCode(journal, date) {
    const used = new Set((journal?.transactions ?? []).map(t => t.code));
    for (let i = 1; ; i++) { const c = `payroll-${date}${i > 1 ? `-${i}` : ''}`; if (!used.has(c)) return c; }
}
/** The next pay day after the newest run, by a schedule (weekly, biweekly, semimonthly, monthly); null without both. */
export function nextPayDay(schedule, runs) {
    const last = runs?.[0]?.date, s = schedule;
    if (!last || !s) return null;
    if (s === 'weekly') return addDays(last, 7);
    if (s === 'biweekly') return addDays(last, 14);
    const [y, m, d] = last.split('-').map(Number);
    if (s === 'monthly') return addMonthsClamped(y, m, d, 1);
    // Semimonthly: the 15th and the month's last day.
    if (d < 15) return `${last.slice(0, 8)}15`;
    const end = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return d < end ? `${last.slice(0, 8)}${String(end).padStart(2, '0')}` : addMonthsClamped(y, m, 15, 1);
}
function addMonthsClamped(y, m, d, n) {
    const t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// ── benefits ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Each benefit plan with `state`: 'lapsed' (renews passed) | 'renewing' (within `soonDays`) | 'current' | 'no-renewal'. */
export function benefitStates(team, { on, soonDays = 60 }) {
    const soon = addDays(on, soonDays);
    return (team?.benefits ?? []).map(b => ({ ...b, state: !b.renews ? 'no-renewal' : b.renews < on ? 'lapsed' : b.renews <= soon ? 'renewing' : 'current' }));
}
/**
 * What an engagement may enroll in on `on`: each plan its kind is eligible for (all employees when the plan names no
 * kinds), from its start plus the waiting days, with the engagement's own enrolment or waiver when recorded
 * (`benefits: [{ plan, from, waived? }]`). → [{ benefit, from, state: 'enrolled' | 'waived' | 'eligible' | 'waiting' }].
 */
export function benefitEligibility(team, engagement, on) {
    const enrolled = Array.isArray(engagement?.benefits) ? engagement.benefits : [];
    return (team?.benefits ?? []).filter(b => (b.eligible ?? ['employee']).includes(engagement.kind)).map((b, i) => {
        const key = b.id ?? b.kind, from = addDays(engagement.start, whole(b.waitingDays ?? 0) ?? 0), mine = enrolled.find(x => x.plan === key);
        return { benefit: b, key: key ?? String(i), from, state: mine ? (mine.waived ? 'waived' : 'enrolled') : from <= on ? 'eligible' : 'waiting' };
    });
}

// ── deadlines ──────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What falls due from people operations in [from, to], in the shape `deadlines()` gives (`source: 'people'`, `ref` the
 * file the date comes from): each benefit plan's renewal, and each required form not on file of each engagement
 * (`forms`: the engagement's path → the forms catalogs along its place, nearest first, as `requiredForms` takes them).
 * Sorted by date.
 */
export function peopleOpsDeadlines(company, { from, to, engagements = [], forms = () => [], holiday = () => false } = {}) {
    const out = [], base = { jurisdictionName: null, amount: null, applies: 'yes', source: 'people', note: null };
    for (const b of company?.team?.benefits ?? [])
        if (b.renews && b.renews >= from && b.renews <= to)
            out.push({ ...base, key: `people:benefit:${b.id ?? b.kind}:${b.renews}`, id: `benefit-${b.id ?? b.kind}`, name: `${b.name ?? b.kind} renews`, jurisdiction: '', authority: b.provider ?? null, url: null, sources: [], ref: b.file ?? null, date: b.renews });
    for (const e of engagements)
        for (const f of requiredForms(e, forms(e), { on: from, holiday }))
            if (f.state !== 'on-file' && f.due && f.due <= to)
                out.push({ ...base, key: `people:form:${e.path}:${f.key}`, id: `form-${f.key}`, name: `${f.form.name}${f.part ? ` (${f.part})` : ''}`, jurisdiction: '', authority: f.form.authority ?? null, url: f.form.url ?? null, sources: f.form.sources ?? [], ref: e.path, date: f.due, who: f.who, overdue: f.due < from });
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

// ── equity: a person's grants, read from the cap table ──────────────────────────────────────────────────────────────
/**
 * A person's holdings in the cap table (`readCapTable`'s result): the stakeholder the engagement names
 * (`stakeholder`, an OCF id), else the one whose legal name is the person's name. → { holder, vesting } or null.
 */
export function personEquity(cap, { stakeholder = null, name = '' } = {}) {
    if (!cap?.holders) return null;
    const norm = s => String(s ?? '').trim().toLowerCase();
    const sh = stakeholder ? cap.stakeholders?.find(s => s.id === stakeholder) : cap.stakeholders?.find(s => norm(s.name) === norm(name));
    if (!sh) return null;
    const holder = cap.holders.find(h => h.id === sh.id) ?? { id: sh.id, name: sh.name, stock: 0n, options: 0n, vested: 0n, warrants: 0n, fullyDiluted: 0n, pctFullyDiluted: 0 };
    return { holder, vesting: (cap.vesting ?? []).filter(v => v.stakeholder === sh.name) };
}

// ── required forms ──────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The forms an engagement needs, from the forms catalogs of the places along its chain (`catalogs`: code → file of
 * `global/hiring-forms/<code>.json`, nearest first). A form applies when its `kinds` name the engagement's kind. Each
 * part (a form a person fills and one the employer completes are two parts) is due on its rule: `{ on: "start" }`,
 * `{ businessDaysAfterStart: n }` or `{ daysBeforeStart: n }`; `{ on: "end" }` from the engagement's end. → [{ key,
 * form, part, who, due, state: 'on-file' | 'overdue' | 'due' | 'upcoming' | 'unknown', file? }]. What is on file is
 * the engagement's `forms` (`{ "<form>[/<part>]": { file, on } }`): a ref to the document the person keeps, never
 * its fields.
 */
export function requiredForms(engagement, catalogs = [], { on, holiday = () => false, soonDays = 14 } = {}) {
    const out = [], seen = new Set(), onFile = plain(engagement?.forms) ? engagement.forms : {};
    for (const cat of catalogs)
        for (const f of cat?.forms ?? []) {
            if (seen.has(f.id) || !(f.kinds ?? []).includes(engagement.kind)) continue;
            seen.add(f.id);
            for (const p of f.parts?.length ? f.parts : [{ part: null, who: f.who, due: f.due }]) {
                const key = p.part ? `${f.id}/${p.part}` : f.id, rule = p.due ?? {};
                const due = rule.on === 'end' ? engagement.end ?? null
                    : rule.businessDaysAfterStart !== undefined ? addBusinessDays(engagement.start, rule.businessDaysAfterStart, holiday)
                        : rule.daysBeforeStart !== undefined ? addDays(engagement.start, -rule.daysBeforeStart)
                            : engagement.start;
                const kept = onFile[key];
                const state = kept?.file ? 'on-file' : !due ? 'unknown' : due < on ? 'overdue' : due <= addDays(on, soonDays) ? 'due' : 'upcoming';
                out.push({ key, form: f, part: p.part ?? null, who: p.who ?? f.who ?? 'person', due, state, ...(kept?.file ? { file: kept.file, filed: kept.on ?? null } : {}) });
            }
        }
    return out;
}

// ── hiring: requisitions and applications ───────────────────────────────────────────────────────────────────────────
export function validateRequisition(x) {
    const out = [];
    if (!plain(x)) return ['a requisition must be a JSON object'];
    if (x.format !== REQUISITION_FORMAT) out.push(`format must be "${REQUISITION_FORMAT}"`);
    if (!text(x.title)) out.push('title must be text');
    if (x.role !== undefined && x.role !== null && !text(x.role)) out.push('role must be a role id or null');
    if (!ENGAGEMENT_KINDS.includes(x.kind)) out.push(`kind must be one of ${ENGAGEMENT_KINDS.join(', ')}`);
    if (!REQUISITION_STATES.includes(x.status)) out.push(`status must be one of ${REQUISITION_STATES.join(', ')}`);
    if (!validDate(x.opened)) out.push('opened must be a date');
    if (x.openings !== undefined && !(whole(x.openings) >= 1)) out.push('openings must be a whole number, 1 or more');
    if (x.location !== undefined && x.location !== null && !CODE.test(x.location)) out.push('location must be a jurisdiction code');
    out.push(...privacyProblems(x));
    return out;
}
export function validateApplication(x) {
    const out = [];
    if (!plain(x)) return ['an application must be a JSON object'];
    if (x.format !== APPLICATION_FORMAT) out.push(`format must be "${APPLICATION_FORMAT}"`);
    if (!text(x.person) || !/\.vcf$/i.test(x.person)) out.push('person must be a ref to the candidate\'s .vcf');
    if (!text(x.requisition) || !x.requisition.endsWith(REQUISITION_EXT)) out.push(`requisition must be a ref to its ${REQUISITION_EXT}`);
    if (!Array.isArray(x.stages) || !x.stages.length) out.push('stages must list one stage or more');
    else x.stages.forEach((s, i) => {
        if (!STAGES.includes(s?.stage)) out.push(`stage ${i + 1} must be one of ${STAGES.join(', ')}`);
        if (!validDate(s?.on)) out.push(`stage ${i + 1} needs its date`);
        if (i && s?.on < x.stages[i - 1]?.on) out.push(`stage ${i + 1} is dated before the one before it`);
    });
    if (x.offer !== undefined && x.offer !== null) {
        const o = x.offer;
        if (!plain(o) || !text(o.file) || !OFFER_STATES.includes(o.state) || !validDate(o.start)) out.push(`offer must be { file, state: ${OFFER_STATES.join(' | ')}, start, pay }`);
        else if (o.pay && (decimal(o.pay.amount) === null || !/^[A-Z]{3}$/.test(o.pay.currency ?? '') || !PAY_PER.includes(o.pay.per))) out.push('offer pay must be { amount, currency, per }');
    }
    out.push(...privacyProblems(x));
    return out;
}
export const stageOf = a => a?.stages?.at(-1)?.stage ?? null;
/**
 * The hiring folder read: `requisitions` [{ path, json }] and `applications` [{ path, json }], every path from the
 * company file's folder. → { requisitions: [{ path, ...requisition, applications: [{ path, personPath, stage, ... }],
 * byStage: { stage: n } }], problems }. An application whose requisition is not here is said, and left out.
 */
export function readHiring({ requisitions = [], applications = [] }) {
    const problems = [], reqs = new Map();
    for (const r of requisitions) {
        const bad = validateRequisition(r.json);
        if (bad.length) { problems.push(`${r.path}: ${bad.join('; ')}`); continue; }
        reqs.set(r.path, { path: r.path, ...r.json, applications: [], byStage: Object.fromEntries(STAGES.map(s => [s, 0])) });
    }
    for (const a of applications) {
        const bad = validateApplication(a.json);
        if (bad.length) { problems.push(`${a.path}: ${bad.join('; ')}`); continue; }
        const reqPath = resolveRef(`${dirOf(a.path)}x`, a.json.requisition)?.path, req = reqs.get(reqPath);
        if (!req) { problems.push(`${a.path}: names ${a.json.requisition}, which is not here`); continue; }
        const stage = stageOf(a.json);
        req.applications.push({ path: a.path, ...a.json, personPath: resolveRef(`${dirOf(a.path)}x`, a.json.person)?.path ?? a.json.person, stage });
        req.byStage[stage]++;
    }
    const order = s => REQUISITION_STATES.indexOf(s);
    return { requisitions: [...reqs.values()].sort((a, b) => order(a.status) - order(b.status) || a.title.localeCompare(b.title)), problems };
}
/** An application moved to `stage` on `on`: a new stage row. Refused (thrown) out of a closed stage or to the same stage. */
export function moveStage(application, stage, on, note = '') {
    const now = stageOf(application);
    if (!STAGES.includes(stage)) throw Error(`not a stage: ${stage}`);
    if (CLOSED_STAGES.includes(now)) throw Error(`the application is ${now} already`);
    if (now === stage) throw Error(`the application is at ${stage} already`);
    if (application.stages.at(-1).on > on) throw Error(`${on} is before its last stage (${application.stages.at(-1).on})`);
    return { ...application, stages: [...application.stages, { stage, on, ...(text(note) ? { note: note.trim() } : {}) }] };
}
/** The file names of a requisition and an application: `<Title>.requisition.json`, `<Title>/<Name>.application.json`. */
export const requisitionPath = (hiring, title) => `${folder(hiring)}${fileStem(title)}${REQUISITION_EXT}`;
export const applicationPath = (requisitionFile, name) => `${requisitionFile.slice(0, -REQUISITION_EXT.length)}/${fileStem(name)}${APPLICATION_EXT}`;
/** A ref from the folder of `from` to `to` (both paths from the company file's folder). */
export function refBetween(from, to) {
    const a = dirOf(from).split('/').filter(Boolean), b = to.split('/');
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

// ── offer letters: a template filled in ─────────────────────────────────────────────────────────────────────────────
/** The template an offer starts from when the team names none (`<Team offerLetter>`): Markdown with `{{field}}`s. */
export const OFFER_TEMPLATE = `> DRAFT. ${NOT_ADVICE} Nothing in it was sent.

# Offer of {{kind}} engagement

{{date}}

Dear {{name}},

{{company}} is pleased to offer you the position of **{{title}}**{{reportsTo}}, starting on **{{start}}**{{location}}.

**Pay.** {{pay}}{{band}}, paid through {{payroll}} on its schedule, less the withholdings the law requires.

{{equity}}**Benefits.** {{benefits}}

**Conditions.** This offer depends on you completing the forms the law requires for your work, on or before the days
they are due{{forms}}. Where the law of the place you work allows it, the engagement is at will: you or
{{company}} may end it at any time, with or without cause or notice.

To accept, sign below and return this letter by {{respondBy}}.

{{company}}

______________________________ (signature, name and title)

Accepted: ______________________________ {{name}}, date ____________
`;
const FIELDS = ['kind', 'date', 'name', 'company', 'title', 'reportsTo', 'start', 'location', 'pay', 'band', 'payroll', 'equity', 'benefits', 'forms', 'respondBy'];
/**
 * An offer letter: `template` with each `{{field}}` filled from `values`. A field the template names and `values` do
 * not give is refused (thrown with its names), never left blank; the letter always opens with the DRAFT line.
 */
export function fillTemplate(template, values) {
    const missing = [...new Set([...String(template).matchAll(/\{\{\s*([A-Za-z]\w*)\s*\}\}/g)].map(m => m[1]).filter(k => values[k] === undefined || values[k] === null))];
    if (missing.length) throw Error(`the template names ${missing.join(', ')}, which the offer does not give`);
    const filled = String(template).replace(/\{\{\s*([A-Za-z]\w*)\s*\}\}/g, (_, k) => String(values[k]));
    return filled.startsWith('> DRAFT.') ? filled : `> DRAFT. ${NOT_ADVICE} Nothing in it was sent.\n\n${filled}`;
}
/** The values an offer letter is filled with, from the company, the requisition, the role and the offer. */
export function offerValues({ company, requisition, team, name, offer, forms = [], date, equity = null }) {
    const payroll = payrollOf(company);
    const role = team?.roles?.find(r => r.id === requisition.role), boss = role?.reportsTo ? team.roles.find(r => r.id === role.reportsTo) : null;
    const band = role?.band ? team.bands?.find(b => b.id === role.band) : null;
    const amount = q => formatQuantity(decimal(q), 2);
    const plans = (team?.benefits ?? []).filter(b => (b.eligible ?? ['employee']).includes(requisition.kind));
    return {
        kind: requisition.kind, date, name, company: company.entity?.name || company.name, title: requisition.title,
        reportsTo: boss ? `, reporting to the ${boss.title}` : '', start: offer.start,
        location: requisition.location ? `, working in ${requisition.location}` : '',
        pay: offer.pay ? `${amount(offer.pay.amount)} ${offer.pay.currency} per ${offer.pay.per}` : 'As agreed in writing',
        band: band ? ` (the role's band is ${amount(band.min)} to ${amount(band.max)} ${band.currency} per ${band.per})` : '',
        payroll: payroll?.provider ?? 'the company\'s payroll',
        equity: equity ? `**Equity.** Subject to the board's approval, an option to buy ${formatQuantity(decimal(equity.quantity), 0)} shares under the ${equity.plan}, on the plan's terms and the vesting terms the grant names.\n\n` : '',
        benefits: plans.length ? `You may enroll in ${plans.map(b => `${b.name ?? b.kind}${b.waitingDays ? ` (after ${whole(b.waitingDays)} days)` : ''}`).join(', ')}, on the plans' own terms.` : 'None are offered with this engagement.',
        forms: forms.length ? ` (${[...new Set(forms.map(f => f.form.name))].join('; ')})` : '',
        respondBy: offer.respondBy ?? addDays(date, 7),
    };
}

// ── checklists as tasks ─────────────────────────────────────────────────────────────────────────────────────────────
const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60) || 'task';
// A JSX attribute: a quoted literal when the text allows one, else an expression.
const attr = (k, v) => /^[^"{}\\\r\n]*$/.test(v) ? `${k}="${v}"` : `${k}={${JSON.stringify(v)}}`;
/** A `.task.tsx` file's code: one task, its labels and due date, and its subtasks by ref. */
export function taskCode({ id, title, dueAt = null, labels = [], subtasks = [], note }) {
    const head = [attr('id', id), attr('title', title), 'status="todo"', `labels={${JSON.stringify(labels)}}`, ...(dueAt ? [attr('dueAt', dueAt)] : [])].join(' ');
    // i18n-ignore: the text of a code file, not of the shell
    const comment = [`// ${title}: a task in code. ${note}`, '// Edit it here or in the tasks app; each edit there is written back here.'];
    const body = subtasks.length ? [`  <task ${head}>`, ...subtasks.map(r => `    <subtask ${attr('ref', r)} />`), '  </task>'] : [`  <task ${head} />`];
    return [...comment, 'export default () => (', ...body, ');', ''].join('\n');
}
/**
 * The task files of a checklist for one person's engagement: a task named after the checklist and the person, and
 * one subtask a step, due on the engagement's start (`when: start`) or end (`when: end`). → [{ path, text }], every
 * path from the company file's folder, the parent first: `<people>/<Checklist>/<Name>.task.tsx` and its steps in
 * `<people>/<Checklist>/<Name>/`.
 */
export function checklistTasks({ checklist, name, engagement, people }) {
    const due = checklist.when === 'end' ? engagement.end : engagement.start;
    if (!validDate(due)) throw Error(checklist.when === 'end' ? 'the engagement has no last day yet: record its end first' : 'the engagement has no start');
    const title = `${checklist.title ?? checklist.id} ${name}`, dir = `${folder(people)}${fileStem(checklist.title ?? checklist.id)}/`, stem = fileStem(name);
    const labels = [checklist.id, 'people'], note = `The company app's ${checklist.when === 'end' ? 'offboarding' : 'onboarding'} checklist wrote it.`;
    const steps = checklist.steps.map((s, i) => ({ path: `${dir}${stem}/${String(i + 1).padStart(2, '0')} ${fileStem(s).slice(0, 80)}.task.tsx`, step: s }));
    const base = `${slug(checklist.id)}-${slug(name)}-${due}`;
    return [
        { path: `${dir}${stem}.task.tsx`, text: taskCode({ id: base, title, dueAt: due, labels, note, subtasks: steps.map(s => s.path.slice(dir.length)) }) },
        ...steps.map((s, i) => ({ path: s.path, text: taskCode({ id: `${base}-${i + 1}`, title: s.step, dueAt: due, labels, note }) })),
    ];
}

// ── engagements: what people operations add to one ─────────────────────────────────────────────────────────────────
/** The problems with the people-operations fields of an engagement (`position`, `stakeholder`, `forms`, `benefits`). */
export function engagementPeopleProblems(x) {
    const out = [];
    if (!plain(x) || x.format !== ENGAGEMENT_FORMAT) return out;
    if (x.position !== undefined && x.position !== null && !text(x.position)) out.push('position must be a role id or null');
    if (x.stakeholder !== undefined && x.stakeholder !== null && !text(x.stakeholder)) out.push('stakeholder must be an OCF stakeholder id or null');
    if (x.forms !== undefined && (!plain(x.forms) || !Object.values(x.forms).every(f => plain(f) && text(f.file) && (f.on === undefined || validDate(f.on))))) out.push('forms must map a form to { file, on }');
    if (x.benefits !== undefined && (!Array.isArray(x.benefits) || !x.benefits.every(b => plain(b) && text(b.plan) && validDate(b.from)))) out.push('benefits must list { plan, from, waived? }');
    out.push(...privacyProblems(x));
    return out;
}
