/**
 * THE COMPANY'S PEOPLE OPERATIONS, declared once (docs/operations-and-tools.md § the company app, people operations).
 * Each is a parameterized one-shot verb over the company's plain files: a payroll run in the journal, a requisition
 * and an application in the hiring folder, an offer letter drafted from a template, an engagement made from an
 * accepted offer, a checklist written as tasks, and the facts an engagement records (its role, its stakeholder, a
 * form on file, a benefit enrolment, its last day). One declaration each makes the company app's op panel and the
 * local host's MCP tool (`company_record_payroll_run` …).
 *
 * `run(params, ctx)` gets the context the company's own operations get (./company-operations.js: `company`, `read`,
 * `write`, `today`, `now`, `uuid`, `currency`, `say`). It reads, checks everything, and only then writes: a refusal
 * writes nothing. What the team declares (roles, bands, benefits, checklists) is the company's
 * code, edited in the company app's team pane and written back there. One operation adds to the code: a drafted
 * offer is a `<Paper kind="offer-letter">` of the company (docs/company-substrate.md § documents), saved through
 * `ctx.saveCompany`.
 *
 * Never stored, by any of them: a person's tax id, a bank or card number, a date of birth, an identity document's
 * number (./company-people.js `privacyProblems`). Nothing here sends, submits, files or pays: an offer letter is a
 * draft, and its reply is what a person records.
 *
 * Pure: no DOM, no network, and no import of the layer.
 */
import { readJournal, validDate, parseQuantity, appendEntry, validateEngagement, engagementFileName, fileStem, vcardName, resolveRef, ENGAGEMENT_KINDS, ENGAGEMENT_FORMAT, ENGAGEMENT_EXT, PAY_PER } from './company.js';
import { personCard } from './company-operations.js';
import {
    payrollOf, payrollAccounts, payrollRunEntry, payrollCode, privacyProblems, validateRequisition, validateApplication, moveStage, stageOf, requisitionPath,
    applicationPath, refBetween, fillTemplate, offerValues, checklistsOf, checklistTasks, engagementPeopleProblems, OFFER_TEMPLATE,
    REQUISITION_FORMAT, APPLICATION_FORMAT, APPLICATION_EXT, CLOSED_STAGES, OFFER_STATES, NOT_ADVICE,
} from './company-people.js';
import {
    TIMECARD_FORMAT, TIMECARD_EXT, SHIFT_FORMAT, LEAVE_FORMAT, LEAVE_KINDS, LEAVE_STATUSES, PAY_FREQUENCIES,
    DETAILED_PAYROLL_ACCOUNTS, computePayrollRun, detailedPayrollJournalEntry, summarizeForm941, summarizeW2, summarize1099NEC,
    validateShift, validateTimeEntry, validateLeaveRequest, laborCostSummary, timecardPath, shiftPath, leavePath,
} from './company-payroll.js';

export const COMPANY_PEOPLE_ROOT = 'workbench.companyPeople';

const ENGAGEMENT = 'The engagement: its file\'s name in the people folder (Lin Chen.engagement.json).';
const APPLICATION = 'The application: its path in the hiring folder (Drone pilot/Mia Park.application.json).';

/** The English catalog of these declarations (the other locales are in the shell's catalogs, workbench.json). */
export const COMPANY_PEOPLE_MESSAGES = {
    operations: {
        recordPayrollRun: {
            label: 'Record a payroll run',
            description: `Record a payroll run the provider ran: one transaction in the company's books, the run's gross pay and the employer's taxes to the payroll's ledger (the company's finance), the cash posting the rest. It names the provider and its report, never a person's pay line, tax id or bank account. It records what happened; it pays nothing.`,
            params: { date: 'Pay day', from: 'Period from', to: 'Period to', gross: 'Gross pay', employerTaxes: 'Employer taxes', currency: 'Currency', provider: 'Provider', report: 'Provider\'s report' },
        },
        openRequisition: {
            label: 'Open a requisition',
            description: 'Open a position to hire for: a requisition file in the team\'s hiring folder, for a role of the org chart.',
            params: { title: 'Title', role: 'Role', kind: 'Engagement', openings: 'Openings', location: 'Works in', date: 'Opened' },
            values: { kind: { employee: 'Employee', contractor: 'Contractor', officer: 'Officer', director: 'Director', advisor: 'Advisor', other: 'Other' } },
        },
        addCandidate: {
            label: 'Add a candidate',
            description: 'Add a candidate to a requisition: their vCard in the people folder (a card that is there is kept) and an application at the stage "applied".',
            params: { requisition: 'Requisition', name: 'Name', email: 'Email', source: 'Source', date: 'Date' },
        },
        moveCandidate: {
            label: 'Move a candidate',
            description: 'Move an application to its next stage, with the day and a note. An application that was hired, rejected or withdrawn stays closed; "hire" makes a hire.',
            params: { application: 'Application', stage: 'Stage', date: 'Date', note: 'Note' },
            values: { stage: { screen: 'Screen', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn' } },
        },
        draftOffer: {
            label: 'Draft an offer',
            description: `Draft an offer letter for an application from the team's template (or the one that ships), filled with the role, the pay, the start and the benefits, and record the offer on the application as a draft. ${NOT_ADVICE} Nothing is sent: sending it is a person's act, recorded after.`,
            params: { application: 'Application', start: 'Start', pay: 'Pay', currency: 'Currency', per: 'Per', equity: 'Options', plan: 'Stock plan', respondBy: 'Reply by', date: 'Date' },
            values: { per: { hour: 'Hour', day: 'Day', week: 'Week', month: 'Month', year: 'Year', project: 'Project' } },
        },
        recordOfferReply: {
            label: 'Record the offer\'s state',
            description: 'Record what happened to an offer: a person sent it, the candidate accepted or declined it, or the company withdrew it. A declined or withdrawn offer closes the application.',
            params: { application: 'Application', state: 'State', date: 'Date' },
            values: { state: { sent: 'Sent', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn' } },
        },
        hire: {
            label: 'Hire',
            description: 'Make the hire of an accepted offer: an engagement in the people folder with the offer\'s start and pay, in the requisition\'s role; the application is hired, and the requisition is filled when it has its openings.',
            params: { application: 'Application' },
        },
        assignRole: {
            label: 'Assign a role',
            description: 'Place an engagement in a role of the org chart (its position).',
            params: { engagement: 'Engagement', role: 'Role' },
        },
        linkStakeholder: {
            label: 'Link to the cap table',
            description: 'Name the cap table\'s stakeholder an engagement\'s person is, so their grants read from the cap table.',
            params: { engagement: 'Engagement', stakeholder: 'Stakeholder' },
        },
        startChecklist: {
            label: 'Start a checklist',
            description: 'Write an onboarding or offboarding checklist for an engagement as tasks: one task, a subtask a step, due on its first or last day.',
            params: { engagement: 'Engagement', checklist: 'Checklist' },
        },
        recordForm: {
            label: 'Record a form as on file',
            description: 'Record that a required form is on file, by a ref to where the completed form is kept. The person fills the form; its fields are never written here.',
            params: { engagement: 'Engagement', form: 'Form', file: 'Kept at', date: 'Date' },
        },
        enrollBenefit: {
            label: 'Record a benefit enrolment',
            description: 'Record that a person enrolled in a benefit plan of the team, or waived it, from a day.',
            params: { engagement: 'Engagement', plan: 'Plan', from: 'From', waived: 'Waived' },
        },
        endEngagement: {
            label: 'End an engagement',
            description: 'Record an engagement\'s last day. The offboarding checklist can then be started.',
            params: { engagement: 'Engagement', end: 'Last day' },
        },
        computePayrollRun: {
            label: 'Preview a payroll run',
            description: `Compute a dry-run US payroll preview: itemized pay stubs with Federal and State income tax withholdings, FICA (with Social Security cap and Additional Medicare), FUTA/SUTA employer taxes, pre-tax and post-tax deductions, net pay, and labor cost rollups. Writes nothing. ${NOT_ADVICE}`,
            params: { date: 'Pay day', from: 'Period from', to: 'Period to', frequency: 'Pay frequency', currency: 'Currency', sutaRate: 'SUTA rate', sutaWageBase: 'SUTA wage base', workers: 'Workers' },
            values: { frequency: { weekly: 'Weekly', biweekly: 'Biweekly', semimonthly: 'Semimonthly', monthly: 'Monthly' } },
        },
        recordDetailedPayroll: {
            label: 'Record detailed payroll',
            description: `Compute US payroll withholdings and post one balanced multi-line hledger transaction splitting wages, employer taxes, federal/state/FICA/benefits liabilities, and net cash. Never stores a tax id, bank number, or date of birth. ${NOT_ADVICE}`,
            params: { date: 'Pay day', from: 'Period from', to: 'Period to', frequency: 'Pay frequency', currency: 'Currency', provider: 'Provider', report: 'Report', sutaRate: 'SUTA rate', sutaWageBase: 'SUTA wage base', workers: 'Workers' },
            values: { frequency: { weekly: 'Weekly', biweekly: 'Biweekly', semimonthly: 'Semimonthly', monthly: 'Monthly' } },
        },
        logTimeEntry: {
            label: 'Log a timecard entry',
            description: 'Record a worker\'s shift timecard (clock-in, clock-out, breaks, department, role, cost center) as a plain JSON file in the people folder\'s timecards directory.',
            params: { person: 'Person', date: 'Date', clockIn: 'Clock in', clockOut: 'Clock out', breaks: 'Breaks', department: 'Department', role: 'Role', costCenter: 'Cost center', jurisdiction: 'Jurisdiction', status: 'Status', notes: 'Notes' },
            values: { status: { draft: 'Draft', submitted: 'Submitted' } },
        },
        approveTimeEntry: {
            label: 'Approve or reject a timecard',
            description: 'Approve or reject a submitted timecard in the people folder\'s timecards directory. Approved timecards feed hourly pay lines into payroll runs.',
            params: { timecard: 'Timecard', decision: 'Decision', note: 'Note' },
            values: { decision: { approved: 'Approved', rejected: 'Rejected' } },
        },
        scheduleShift: {
            label: 'Schedule a shift',
            description: 'Schedule a worker\'s shift as a plain JSON file in the people folder\'s schedules directory.',
            params: { person: 'Person', date: 'Date', start: 'Start', end: 'End', unpaidBreakMinutes: 'Unpaid break (min)', department: 'Department', role: 'Role', costCenter: 'Cost center', location: 'Location', notes: 'Notes' },
        },
        requestLeave: {
            label: 'Request leave',
            description: 'Record a PTO or leave request as a plain JSON file in the people folder\'s leave directory.',
            params: { person: 'Person', kind: 'Leave kind', from: 'From', to: 'To', hours: 'Hours', status: 'Status', notes: 'Notes' },
            values: {
                kind: { pto: 'PTO', sick: 'Sick', vacation: 'Vacation', personal: 'Personal', bereavement: 'Bereavement', parental: 'Parental', unpaid: 'Unpaid', other: 'Other' },
                status: { pending: 'Pending', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' },
            },
        },
        summarizeTaxFilings: {
            label: 'Summarize tax filings',
            description: `Compute quarterly Form 941, annual Form W-2, and annual Form 1099-NEC ($600 threshold) filing summaries from payroll runs and contractor payments. Writes nothing. ${NOT_ADVICE}`,
            params: { year: 'Tax year', quarter: 'Quarter', runs: 'Payroll runs', contractorPayments: 'Contractor payments' },
        },
    },
    errors: {
        date: '{date} is not a date',
        noBooks: 'The company names no journal',
        noJournal: 'No journal at {path} yet',
        noAccount: 'The journal has no account {account}: declare it in the journal, or name another as the payroll\'s ledger',
        noProvider: 'Name the payroll provider, here or as the company\'s payroll (its finance)',
        noCurrency: 'Name the currency: the jurisdiction catalog gives none for this company',
        amount: 'The gross pay is more than zero and the employer\'s taxes zero or more (1234.56)',
        period: 'The period runs from a day to the same day or later',
        private: 'This is not kept here: {why}',
        noPeople: 'The company names no people folder',
        noTeam: 'The company declares no team: add one in the team pane',
        noHiring: 'The team names no hiring folder',
        noRole: 'The team has no role {role}',
        noPlan: 'The team has no benefit plan {plan}',
        notEligible: 'A {kind} is not eligible for {plan}',
        noChecklist: 'The team has no checklist {checklist}',
        noStakeholder: 'The cap table has no stakeholder {stakeholder}',
        noCapTable: 'The company names no cap table folder',
        exists: '{path} is there already',
        missing: 'No file at {path}',
        unreadable: '{path} does not read: {why}',
        path: '{path} is not a file of that folder',
        reqClosed: 'The requisition is {status}: open it again first',
        closed: 'The application is {stage} already',
        stage: 'The application cannot move: {why}',
        noOffer: 'The application has no offer yet: draft one first',
        offerState: 'The offer is {state}; it cannot become {next}',
        notAccepted: 'The offer is {state}: a hire needs an accepted offer',
        template: 'The offer letter does not fill: {why}',
        start: 'The start is a date',
        pay: 'The pay is a positive number',
        end: 'The last day is on or after the start ({start})',
        engagement: 'The engagement does not fit: {why}',
        noWorkers: 'No active workers found for this payroll run',
        payrollError: 'Payroll calculation failed: {why}',
        timecardError: 'Timecard is not valid: {why}',
        timecardState: 'Timecard is already {status}',
        shiftError: 'Shift is not valid: {why}',
        leaveError: 'Leave request is not valid: {why}',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, COMPANY_PEOPLE_MESSAGES.errors[key], values) : COMPANY_PEOPLE_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${COMPANY_PEOPLE_ROOT}.operations.${id}.label`;
const folder = ref => String(ref).replace(/\/?$/, '/');
const DECIMAL = '^\\d[\\d,]*(\\.\\d{1,8})?$';
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const CURRENCY = { type: 'string', pattern: '^[A-Z]{3}$' };
const json = v => JSON.stringify(v, null, 2) + '\n';
function day(ctx, date) {
    if (!validDate(date)) throw refused(ctx, 'date', { date });
    return date;
}
function kept(ctx, part, missing) {
    const s = ctx.company?.standard, ref = s?.enabled ? s[part] : null;
    if (!ref) throw refused(ctx, missing, {});
    return ref;
}
function team(ctx) {
    if (!ctx.company?.team) throw refused(ctx, 'noTeam', {});
    return ctx.company.team;
}
/** A file inside `dir` named by a path from it: no `..`, no leading `/`, ending as `ext` says. */
function inside(ctx, dir, rel, ext) {
    const r = String(rel ?? '').trim();
    if (!r || r.startsWith('/') || r.split('/').some(s => s === '..' || s === '.' || !s) || !r.endsWith(ext)) throw refused(ctx, 'path', { path: r });
    return `${folder(dir)}${r}`;
}
async function readJson(ctx, path, check) {
    const t = await ctx.read(path);
    if (t === null) throw refused(ctx, 'missing', { path });
    let x;
    try { x = JSON.parse(t); }
    catch (e) { throw refused(ctx, 'unreadable', { path, why: e.message }); }
    const bad = check(x);
    if (bad.length) throw refused(ctx, 'unreadable', { path, why: bad.join('; ') });
    return x;
}
const notPrivate = (ctx, value, at) => { const bad = privacyProblems(value, at); if (bad.length) throw refused(ctx, 'private', { why: bad.join('; ') }); };
/** An engagement of the people folder: `{ path, json }`. */
async function engagementAt(ctx, rel) {
    const path = inside(ctx, kept(ctx, 'people', 'noPeople'), rel, ENGAGEMENT_EXT);
    if (rel.includes('/')) throw refused(ctx, 'path', { path: rel });
    return { path, json: await readJson(ctx, path, x => [...validateEngagement(x), ...engagementPeopleProblems(x)]) };
}
async function writeEngagement(ctx, path, x) {
    const bad = [...validateEngagement(x), ...engagementPeopleProblems(x)];
    if (bad.length) throw refused(ctx, 'engagement', { why: bad.join('; ') });
    await ctx.write(path, json(x));
}
const hiringOf = ctx => { const h = team(ctx).hiring; if (!h) throw refused(ctx, 'noHiring', {}); return h; };
async function applicationAt(ctx, rel) {
    const path = inside(ctx, hiringOf(ctx), rel, APPLICATION_EXT), x = await readJson(ctx, path, validateApplication);
    const reqPath = resolveRef(`${path.slice(0, path.lastIndexOf('/') + 1)}x`, x.requisition)?.path;
    return { path, json: x, reqPath, req: await readJson(ctx, reqPath, validateRequisition) };
}

// ── payroll ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const recordPayrollRunOperation = Object.freeze({
    id: 'recordPayrollRun',
    label: label('recordPayrollRun'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            date: { ...DATE, description: 'The pay day of the run (YYYY-MM-DD).' },
            from: { ...DATE, description: 'The first day of the pay period.' },
            to: { ...DATE, description: 'The last day of the pay period.' },
            gross: { type: 'string', pattern: DECIMAL, description: 'The run\'s total gross pay, as decimal text, from the provider\'s report.' },
            employerTaxes: { type: 'string', pattern: DECIMAL, default: '0', description: 'The employer\'s share of payroll taxes in the run, as decimal text.' },
            currency: { ...CURRENCY, description: 'The run\'s currency (ISO 4217). Absent: the currency of the company\'s jurisdiction.' },
            provider: { type: 'string', pattern: '\\S', 'x-pick': 'payroll', description: 'The provider that ran it: a payroll of the company\'s finance. Absent: its first.' },
            report: { type: 'string', pattern: '\\S', description: 'Where the provider\'s report of the run is: a ref from the company\'s folder or an address.' },
        },
        required: ['date', 'from', 'to', 'gross'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), employerTaxes: '0', ...(ctx.currency ? { currency: ctx.currency } : {}), ...(payrollOf(ctx.company)?.provider ? { provider: payrollOf(ctx.company).provider } : {}) }),
    async run(p, ctx) {
        const books = kept(ctx, 'books', 'noBooks'), date = day(ctx, p.date), from = day(ctx, p.from), to = day(ctx, p.to);
        if (from > to) throw refused(ctx, 'period', {});
        const provider = (p.provider ?? payrollOf(ctx.company)?.provider ?? '').trim();
        if (!provider) throw refused(ctx, 'noProvider', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency) throw refused(ctx, 'noCurrency', {});
        const g = parseQuantity(String(p.gross).replace(/,/g, ''), '.'), t = parseQuantity(String(p.employerTaxes ?? '0').replace(/,/g, ''), '.');
        if (g === null || g <= 0n || t === null || t < 0n) throw refused(ctx, 'amount', {});
        notPrivate(ctx, { report: p.report ?? '', provider }, 'run');
        const before = await ctx.read(books);
        if (before === null) throw refused(ctx, 'noJournal', { path: books });
        const { journal } = await readJournal({ read: ctx.read, ref: books, text: before });
        // A <BankAccount file> line's ledger is its money account's: read each one the company names (ctx.moneyAt).
        const money = new Map();
        for (const ref of new Set((ctx.company?.finance?.bankAccounts ?? []).map(b => b.file).filter(Boolean))) money.set(ref, (await ctx.moneyAt?.(ref)) ?? null);
        const accounts = payrollAccounts(ctx.company, payrollOf(ctx.company, provider), ref => money.get(ref) ?? null);
        for (const account of new Set(Object.values(accounts))) if (!journal.accounts.has(account)) throw refused(ctx, 'noAccount', { account });
        const code = payrollCode(journal, date);
        await ctx.write(books, appendEntry(before, payrollRunEntry({ date, code, provider, from, to, gross: String(p.gross).replace(/,/g, ''), employerTaxes: String(p.employerTaxes ?? '0').replace(/,/g, ''), currency, accounts, report: p.report ?? null })));
        return { journal: books, code };
    },
});

// ── hiring ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const openRequisitionOperation = Object.freeze({
    id: 'openRequisition',
    label: label('openRequisition'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            title: { type: 'string', pattern: '\\S', description: 'The position\'s title (Drone pilot); the file is named after it.' },
            role: { type: 'string', pattern: '\\S', 'x-pick': 'role', description: 'The role of the org chart it fills: a role\'s id.' },
            kind: { type: 'string', enum: [...ENGAGEMENT_KINDS], default: 'employee', description: 'How the person will be engaged.' },
            openings: { type: 'integer', minimum: 1, default: 1, description: 'How many people it hires.' },
            location: { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$', description: 'Where the person will work, as a jurisdiction code (US-CA).' },
            date: { ...DATE, description: 'The day it opens.' },
        },
        required: ['title', 'kind', 'openings', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), kind: 'employee', openings: 1, ...(ctx.company?.entity?.jurisdiction ? { location: ctx.company.entity.jurisdiction } : {}) }),
    async run(p, ctx) {
        const t = team(ctx), hiring = hiringOf(ctx), date = day(ctx, p.date);
        if (p.role && !(t.roles ?? []).some(r => r.id === p.role)) throw refused(ctx, 'noRole', { role: p.role });
        const path = requisitionPath(hiring, p.title.trim());
        if (await ctx.read(path) !== null) throw refused(ctx, 'exists', { path });
        const req = { format: REQUISITION_FORMAT, title: p.title.trim(), role: p.role ?? null, kind: p.kind, status: 'open', opened: date, openings: p.openings ?? 1, location: p.location ?? null, hired: [] };
        const bad = validateRequisition(req);
        if (bad.length) throw refused(ctx, 'unreadable', { path, why: bad.join('; ') });
        await ctx.write(path, json(req));
        return { requisition: path };
    },
});

export const addCandidateOperation = Object.freeze({
    id: 'addCandidate',
    label: label('addCandidate'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            requisition: { type: 'string', pattern: '\\S', 'x-pick': 'requisition', description: 'The requisition: its file\'s name in the hiring folder (Drone pilot.requisition.json).' },
            name: { type: 'string', pattern: '\\S', description: 'The candidate\'s name. Their vCard in the people folder is named after it.' },
            email: { type: 'string', default: '', 'x-widget': 'email', description: 'The candidate\'s email, for a new vCard.' },
            source: { type: 'string', default: '', description: 'Where the candidate came from (a referral, a posting).' },
            date: { ...DATE, description: 'The day they applied.' },
        },
        required: ['requisition', 'name', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today() }),
    async run(p, ctx) {
        const people = folder(kept(ctx, 'people', 'noPeople')), reqPath = inside(ctx, hiringOf(ctx), p.requisition, '.requisition.json'), date = day(ctx, p.date);
        const req = await readJson(ctx, reqPath, validateRequisition);
        if (req.status !== 'open') throw refused(ctx, 'reqClosed', { status: req.status });
        const name = p.name.trim(), card = `${people}${fileStem(name)}.vcf`, path = applicationPath(reqPath, name);
        if (await ctx.read(path) !== null) throw refused(ctx, 'exists', { path });
        const app = { format: APPLICATION_FORMAT, person: refBetween(path, card), requisition: refBetween(path, reqPath), ...(p.source?.trim() ? { source: p.source.trim() } : {}), stages: [{ stage: 'applied', on: date }] };
        notPrivate(ctx, app, 'application');
        if (await ctx.read(card) === null) await ctx.write(card, personCard(name, (p.email ?? '').trim()));
        await ctx.write(path, json(app));
        return { person: card, application: path };
    },
});

export const moveCandidateOperation = Object.freeze({
    id: 'moveCandidate',
    label: label('moveCandidate'),
    icon: 'arrow-right',
    params: {
        type: 'object',
        properties: {
            application: { type: 'string', pattern: '\\S', 'x-pick': 'application', description: APPLICATION },
            stage: { type: 'string', enum: ['screen', 'interview', 'offer', 'rejected', 'withdrawn'], description: 'The stage it moves to.' },
            date: { ...DATE, description: 'The day it moved.' },
            note: { type: 'string', default: '', description: 'Why, in a few words (kept on the application).' },
        },
        required: ['application', 'stage', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today() }),
    async run(p, ctx) {
        const { path, json: app } = await applicationAt(ctx, p.application);
        let next;
        try { next = moveStage(app, p.stage, day(ctx, p.date), p.note ?? ''); }
        catch (e) { throw refused(ctx, 'stage', { why: e.message }); }
        notPrivate(ctx, next, 'application');
        await ctx.write(path, json(next));
        return { application: path, stage: p.stage };
    },
});

export const draftOfferOperation = Object.freeze({
    id: 'draftOffer',
    label: label('draftOffer'),
    icon: 'file',
    params: {
        type: 'object',
        properties: {
            application: { type: 'string', pattern: '\\S', 'x-pick': 'application', description: APPLICATION },
            start: { ...DATE, description: 'The first day of work it offers.' },
            pay: { type: 'string', pattern: DECIMAL, description: 'The pay it offers per period, as decimal text.' },
            currency: { ...CURRENCY, description: 'The pay\'s currency. Absent: the currency of the company\'s jurisdiction.' },
            per: { type: 'string', enum: [...PAY_PER], default: 'year', description: 'The period the pay is for.' },
            equity: { type: 'string', pattern: DECIMAL, description: 'Options it offers, subject to the board\'s grant. Absent: none.' },
            plan: { type: 'string', pattern: '\\S', description: 'The stock plan the options would be granted under, by name.' },
            respondBy: { ...DATE, description: 'The day to reply by. Absent: a week after the date.' },
            date: { ...DATE, description: 'The letter\'s date.' },
        },
        required: ['application', 'start', 'pay', 'per', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), per: 'year', ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const t = team(ctx), { path, json: app, req } = await applicationAt(ctx, p.application), date = day(ctx, p.date);
        if (!validDate(p.start)) throw refused(ctx, 'start', {});
        if (CLOSED_STAGES.includes(stageOf(app))) throw refused(ctx, 'closed', { stage: stageOf(app) });
        if (app.offer && app.offer.state !== 'draft') throw refused(ctx, 'offerState', { state: app.offer.state, next: 'draft' });
        const q = parseQuantity(String(p.pay).replace(/,/g, ''), '.');
        if (q === null || q <= 0n) throw refused(ctx, 'pay', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency) throw refused(ctx, 'noCurrency', {});
        const offer = { start: p.start, pay: { amount: String(p.pay).replace(/,/g, ''), currency, per: p.per }, ...(p.respondBy ? { respondBy: p.respondBy } : {}) };
        const equity = p.equity ? { quantity: String(p.equity).replace(/,/g, ''), plan: (p.plan ?? '').trim() || 'company\'s stock plan' } : null;
        const card = resolveRef(`${path.slice(0, path.lastIndexOf('/') + 1)}x`, app.person)?.path, cardText = card ? await ctx.read(card) : null;
        const name = (cardText && vcardName(cardText).name) || app.person.split('/').pop().replace(/\.vcf$/i, '');
        const template = t.offerLetter ? await ctx.read(t.offerLetter) : OFFER_TEMPLATE;
        if (template === null) throw refused(ctx, 'missing', { path: t.offerLetter });
        let letter;
        try { letter = fillTemplate(template, offerValues({ company: ctx.company, requisition: req, team: t, name, offer, date, equity })); }
        catch (e) { throw refused(ctx, 'template', { why: e.message }); }
        const file = `${path.slice(0, -APPLICATION_EXT.length)} offer.md`;
        const next = { ...app, offer: { file: refBetween(path, file), state: 'draft', drafted: date, ...offer, ...(equity ? { equity } : {}) } };
        if (stageOf(app) !== 'offer') next.stages = [...app.stages, { stage: 'offer', on: date }];
        notPrivate(ctx, next, 'application');
        // The letter is one of the company's typed documents (docs/company-substrate.md § documents): a draft
        // <Paper kind="offer-letter"> beside the others, written into the code where this place can, else returned.
        const company = ctx.company, paper = { kind: 'offer-letter', title: `Offer: ${name}, ${req.title}`, file, status: 'draft', parties: [company.entity?.name || company.name, name] };
        const papers = (company.papers ?? []).some(x => x.file === file) ? company.papers : [...(company.papers ?? []), paper];
        await ctx.write(file, letter);
        await ctx.write(path, json(next));
        if (papers === company.papers) return { letter: file, application: path };
        await ctx.saveCompany({ ...company, papers });
        return { letter: file, application: path, paper };
    },
});

export const recordOfferReplyOperation = Object.freeze({
    id: 'recordOfferReply',
    label: label('recordOfferReply'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            application: { type: 'string', pattern: '\\S', 'x-pick': 'application', description: APPLICATION },
            state: { type: 'string', enum: OFFER_STATES.filter(s => s !== 'draft'), description: 'What happened to the offer.' },
            date: { ...DATE, description: 'The day it happened.' },
        },
        required: ['application', 'state', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today() }),
    async run(p, ctx) {
        const { path, json: app } = await applicationAt(ctx, p.application), date = day(ctx, p.date);
        if (!app.offer) throw refused(ctx, 'noOffer', {});
        const from = app.offer.state, allowed = { draft: ['sent', 'withdrawn'], sent: ['accepted', 'declined', 'withdrawn'] }[from] ?? [];
        if (!allowed.includes(p.state)) throw refused(ctx, 'offerState', { state: from, next: p.state });
        let next = { ...app, offer: { ...app.offer, state: p.state, [p.state]: date } };
        if (p.state === 'declined' || p.state === 'withdrawn') next = moveStage(next, p.state === 'declined' ? 'rejected' : 'withdrawn', date, `offer ${p.state}`);
        await ctx.write(path, json(next));
        return { application: path, offer: p.state };
    },
});

export const hireOperation = Object.freeze({
    id: 'hire',
    label: label('hire'),
    icon: 'check',
    params: {
        type: 'object',
        properties: { application: { type: 'string', pattern: '\\S', 'x-pick': 'application', description: APPLICATION } },
        required: ['application'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const people = folder(kept(ctx, 'people', 'noPeople')), { path, json: app, reqPath, req } = await applicationAt(ctx, p.application);
        if (!app.offer) throw refused(ctx, 'noOffer', {});
        if (app.offer.state !== 'accepted') throw refused(ctx, 'notAccepted', { state: app.offer.state });
        const card = resolveRef(`${path.slice(0, path.lastIndexOf('/') + 1)}x`, app.person)?.path ?? '';
        if (!card.startsWith(people) || card.slice(people.length).includes('/')) throw refused(ctx, 'path', { path: app.person });
        const stem = card.slice(people.length).replace(/\.vcf$/i, ''), on = app.offer.accepted ?? app.offer.start;
        const engagement = { format: ENGAGEMENT_FORMAT, person: `${stem}.vcf`, role: req.title, kind: req.kind, workJurisdiction: req.location ?? null, start: app.offer.start, end: null, pay: app.offer.pay ?? null, ...(req.role ? { position: req.role } : {}) };
        const taken = new Set();
        let file = engagementFileName(stem, taken);
        while (await ctx.read(`${people}${file}`) !== null) { taken.add(file); file = engagementFileName(stem, taken); }
        let next;
        try { next = moveStage(app, 'hired', on); }
        catch (e) { throw refused(ctx, 'stage', { why: e.message }); }
        const hired = [...(req.hired ?? []), refBetween(reqPath, path)];
        const nextReq = { ...req, hired, ...(hired.length >= (req.openings ?? 1) ? { status: 'filled', filled: on } : {}) };
        const bad = [...validateEngagement(engagement), ...engagementPeopleProblems(engagement)];
        if (bad.length) throw refused(ctx, 'engagement', { why: bad.join('; ') });
        await ctx.write(`${people}${file}`, json(engagement));
        await ctx.write(path, json(next));
        await ctx.write(reqPath, json(nextReq));
        return { engagement: `${people}${file}`, application: path, requisition: reqPath, filled: nextReq.status === 'filled' };
    },
});

// ── an engagement's facts ───────────────────────────────────────────────────────────────────────────────────────────
const ENGAGEMENT_PARAM = { type: 'string', pattern: '\\S', 'x-pick': 'engagement', description: ENGAGEMENT };

export const assignRoleOperation = Object.freeze({
    id: 'assignRole',
    label: label('assignRole'),
    icon: 'edit',
    params: { type: 'object', properties: { engagement: ENGAGEMENT_PARAM, role: { type: 'string', pattern: '\\S', 'x-pick': 'role', description: 'The role: a role\'s id in the team.' } }, required: ['engagement', 'role'], additionalProperties: false },
    async run(p, ctx) {
        if (!(team(ctx).roles ?? []).some(r => r.id === p.role)) throw refused(ctx, 'noRole', { role: p.role });
        const { path, json: e } = await engagementAt(ctx, p.engagement);
        await writeEngagement(ctx, path, { ...e, position: p.role });
        return { engagement: path };
    },
});

export const linkStakeholderOperation = Object.freeze({
    id: 'linkStakeholder',
    label: label('linkStakeholder'),
    icon: 'link',
    params: { type: 'object', properties: { engagement: ENGAGEMENT_PARAM, stakeholder: { type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description: 'The stakeholder: its OCF id in the cap table.' } }, required: ['engagement', 'stakeholder'], additionalProperties: false },
    async run(p, ctx) {
        const cap = folder(kept(ctx, 'captable', 'noCapTable')), manifestText = await ctx.read(`${cap}Manifest.ocf.json`);
        if (manifestText === null) throw refused(ctx, 'missing', { path: `${cap}Manifest.ocf.json` });
        const ids = new Set();
        for (const f of JSON.parse(manifestText).stakeholders_files ?? []) {
            const t = await ctx.read(`${cap}${String(f.filepath).replace(/^\.\//, '')}`);
            for (const s of t ? JSON.parse(t).items ?? [] : []) ids.add(s.id);
        }
        if (!ids.has(p.stakeholder)) throw refused(ctx, 'noStakeholder', { stakeholder: p.stakeholder });
        const { path, json: e } = await engagementAt(ctx, p.engagement);
        await writeEngagement(ctx, path, { ...e, stakeholder: p.stakeholder });
        return { engagement: path };
    },
});

export const startChecklistOperation = Object.freeze({
    id: 'startChecklist',
    label: label('startChecklist'),
    icon: 'list',
    params: { type: 'object', properties: { engagement: ENGAGEMENT_PARAM, checklist: { type: 'string', pattern: '\\S', 'x-pick': 'checklist', default: 'onboarding', description: 'The checklist: its id (onboarding, offboarding, or one the team declares).' } }, required: ['engagement', 'checklist'], additionalProperties: false },
    async run(p, ctx) {
        const people = kept(ctx, 'people', 'noPeople'), c = checklistsOf(ctx.company?.team).find(x => x.id === p.checklist);
        if (!c) throw refused(ctx, 'noChecklist', { checklist: p.checklist });
        const { json: e } = await engagementAt(ctx, p.engagement), card = await ctx.read(`${folder(people)}${e.person}`);
        const name = (card && vcardName(card).name) || e.person.replace(/\.vcf$/i, '');
        let files;
        try { files = checklistTasks({ checklist: c, name, engagement: e, people }); }
        catch (err) { throw refused(ctx, 'engagement', { why: err.message }); }
        if (await ctx.read(files[0].path) !== null) throw refused(ctx, 'exists', { path: files[0].path });
        for (const f of files) await ctx.write(f.path, f.text);
        return { task: files[0].path, steps: files.length - 1 };
    },
});

export const recordFormOperation = Object.freeze({
    id: 'recordForm',
    label: label('recordForm'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            engagement: ENGAGEMENT_PARAM,
            form: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*(/[a-z0-9-]+)?$', 'x-pick': 'form', description: 'The form, as its catalog names it, with its part when it has parts (i-9/section-1, w-4).' },
            file: { type: 'string', pattern: '\\S', description: 'Where the completed form is kept: a ref from the company\'s folder, or an address (the payroll provider\'s document).' },
            date: { ...DATE, description: 'The day it was completed.' },
        },
        required: ['engagement', 'form', 'file', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today() }),
    async run(p, ctx) {
        notPrivate(ctx, { file: p.file }, 'form');
        const { path, json: e } = await engagementAt(ctx, p.engagement);
        await writeEngagement(ctx, path, { ...e, forms: { ...(e.forms ?? {}), [p.form]: { file: p.file.trim(), on: day(ctx, p.date) } } });
        return { engagement: path, form: p.form };
    },
});

export const enrollBenefitOperation = Object.freeze({
    id: 'enrollBenefit',
    label: label('enrollBenefit'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            engagement: ENGAGEMENT_PARAM,
            plan: { type: 'string', pattern: '\\S', 'x-pick': 'plan', description: 'The plan: a benefit\'s id in the team (or its kind, when it has no id).' },
            from: { ...DATE, description: 'The day the enrolment or the waiver starts.' },
            waived: { type: 'boolean', default: false, description: 'The person waived the plan.' },
        },
        required: ['engagement', 'plan', 'from'],
        additionalProperties: false,
    },
    defaults: ctx => ({ from: ctx.today(), waived: false }),
    async run(p, ctx) {
        const plan = (team(ctx).benefits ?? []).find(b => (b.id ?? b.kind) === p.plan);
        if (!plan) throw refused(ctx, 'noPlan', { plan: p.plan });
        const { path, json: e } = await engagementAt(ctx, p.engagement);
        if (!(plan.eligible ?? ['employee']).includes(e.kind)) throw refused(ctx, 'notEligible', { kind: e.kind, plan: p.plan });
        const benefits = [...(e.benefits ?? []).filter(b => b.plan !== p.plan), { plan: p.plan, from: day(ctx, p.from), ...(p.waived ? { waived: true } : {}) }];
        await writeEngagement(ctx, path, { ...e, benefits });
        return { engagement: path };
    },
});

export const endEngagementOperation = Object.freeze({
    id: 'endEngagement',
    label: label('endEngagement'),
    icon: 'stop',
    params: { type: 'object', properties: { engagement: ENGAGEMENT_PARAM, end: { ...DATE, description: 'The engagement\'s last day.' } }, required: ['engagement', 'end'], additionalProperties: false },
    defaults: ctx => ({ end: ctx.today() }),
    async run(p, ctx) {
        const { path, json: e } = await engagementAt(ctx, p.engagement), end = day(ctx, p.end);
        if (end < e.start) throw refused(ctx, 'end', { start: e.start });
        await writeEngagement(ctx, path, { ...e, end });
        return { engagement: path, end };
    },
});

// ── payroll withholdings, timecards, shifts, leave & tax filings ────────────────────────────────────────────────────
const FREQ_ENUM = Object.keys(PAY_FREQUENCIES);

async function listFolderSafe(ctx, dir) {
    if (!ctx.list) return [];
    try { return (await ctx.list(dir)) ?? []; }
    catch { return []; }
}

async function loadActiveWorkers(ctx, onDate) {
    const peopleRef = ctx.company?.standard?.enabled ? ctx.company.standard.people : null;
    if (!peopleRef) return [];
    const dir = folder(peopleRef);
    const names = await listFolderSafe(ctx, dir);
    const rolesById = new Map((ctx.company?.team?.roles ?? []).map(r => [r.id, r]));
    const workers = [];
    for (const file of names.filter(f => f.endsWith(ENGAGEMENT_EXT))) {
        const raw = await ctx.read(`${dir}${file}`);
        if (!raw) continue;
        let e;
        try { e = JSON.parse(raw); } catch { continue; }
        if (e.format !== ENGAGEMENT_FORMAT) continue;
        if (validDate(e.start) && e.start > onDate) continue;
        if (validDate(e.end) && e.end < onDate) continue;
        const cardText = e.person ? await ctx.read(`${dir}${e.person}`) : null;
        const displayName = (cardText && vcardName(cardText).name) || String(e.person ?? file).replace(/\.vcf$/i, '');
        const roleObj = e.position ? rolesById.get(e.position) : null;
        workers.push({
            person: e.person ?? displayName,
            name: displayName,
            kind: e.kind ?? 'employee',
            role: roleObj?.title ?? e.role ?? null,
            department: roleObj?.department ?? null,
            workJurisdiction: e.workJurisdiction ?? ctx.company?.entity?.jurisdiction ?? null,
            pay: e.pay ?? null,
            filingStatus: e.w4?.filingStatus ?? 'single',
            w4: e.w4 ?? {},
            preTaxDeductions: e.preTaxDeductions ?? [],
            postTaxDeductions: e.postTaxDeductions ?? [],
            ytdGross: e.ytdGross ?? 0,
        });
    }
    return workers;
}

async function loadFolderTimecards(ctx) {
    const peopleRef = ctx.company?.standard?.enabled ? ctx.company.standard.people : null;
    if (!peopleRef) return [];
    const tcDir = `${folder(peopleRef)}timecards/`;
    const files = await listFolderSafe(ctx, tcDir);
    const cards = [];
    for (const file of files.filter(f => f.endsWith(TIMECARD_EXT))) {
        const raw = await ctx.read(`${tcDir}${file}`);
        if (!raw) continue;
        try {
            const x = JSON.parse(raw);
            if (!validateTimeEntry(x).length) cards.push({ ...x, path: `${tcDir}${file}` });
        }
        catch { /* skip unreadable */ }
    }
    return cards;
}

function accountDeclared(journal, account, allowParent = false) {
    if (journal.accounts.has(account)) return true;
    if (!allowParent) return false;
    for (let cur = account; cur.includes(':'); ) {
        cur = cur.slice(0, cur.lastIndexOf(':'));
        if (cur.includes(':') && journal.accounts.has(cur)) return true;
    }
    return false;
}

async function nextAvailablePath(ctx, makePath) {
    for (let seq = 1; ; seq++) {
        const p = makePath(seq);
        if (await ctx.read(p) === null) return p;
    }
}

export const computePayrollRunOperation = Object.freeze({
    id: 'computePayrollRun',
    label: label('computePayrollRun'),
    icon: 'calculator',
    params: {
        type: 'object',
        properties: {
            date: { ...DATE, description: 'The pay day of the run (YYYY-MM-DD).' },
            from: { ...DATE, description: 'The first day of the pay period.' },
            to: { ...DATE, description: 'The last day of the pay period.' },
            frequency: { type: 'string', enum: FREQ_ENUM, default: 'biweekly', description: 'The pay frequency for annualizing withholding tables.' },
            currency: { ...CURRENCY, description: 'The run\'s currency (ISO 4217). Absent: the company\'s currency or USD.' },
            sutaRate: { type: 'number', minimum: 0, maximum: 1, default: 0, description: 'Employer SUTA tax rate as a decimal (e.g. 0.034 for 3.4%).' },
            sutaWageBase: { type: 'number', minimum: 0, default: 7000, description: 'Employer SUTA annual wage base per employee.' },
            workers: { type: 'array', items: { type: 'object' }, description: 'Optional explicit worker list; absent: reads active engagements and approved timecards from the people folder.' },
        },
        required: ['date', 'from', 'to'],
        additionalProperties: false,
    },
    defaults: ctx => ({
        date: ctx.today(),
        frequency: payrollOf(ctx.company)?.schedule ?? 'biweekly',
        sutaRate: 0,
        sutaWageBase: 7000,
        ...(ctx.currency ? { currency: ctx.currency } : { currency: 'USD' }),
    }),
    async run(p, ctx) {
        const date = day(ctx, p.date), from = day(ctx, p.from), to = day(ctx, p.to);
        if (from > to) throw refused(ctx, 'period', {});
        notPrivate(ctx, p, 'payroll');
        const workers = Array.isArray(p.workers) && p.workers.length ? p.workers : await loadActiveWorkers(ctx, to);
        if (!workers.length) throw refused(ctx, 'noWorkers', {});
        const timecards = await loadFolderTimecards(ctx);
        const frequency = p.frequency ?? payrollOf(ctx.company)?.schedule ?? 'biweekly';
        const currency = p.currency ?? ctx.currency ?? 'USD';
        let run;
        try {
            run = computePayrollRun({
                date, from, to, frequency, currency, workers, timecards,
                sutaRate: p.sutaRate ?? 0, sutaWageBase: p.sutaWageBase ?? 7000,
                stateDefault: ctx.company?.entity?.jurisdiction ?? null,
            });
        }
        catch (err) {
            if (err.privacy) throw refused(ctx, 'private', { why: err.message });
            throw refused(ctx, 'payrollError', { why: err.message });
        }
        return { ...run, laborSummary: laborCostSummary(run) };
    },
});

export const recordDetailedPayrollOperation = Object.freeze({
    id: 'recordDetailedPayroll',
    label: label('recordDetailedPayroll'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            date: { ...DATE, description: 'The pay day of the run (YYYY-MM-DD).' },
            from: { ...DATE, description: 'The first day of the pay period.' },
            to: { ...DATE, description: 'The last day of the pay period.' },
            frequency: { type: 'string', enum: FREQ_ENUM, default: 'biweekly', description: 'The pay frequency for withholding tables.' },
            currency: { ...CURRENCY, description: 'The run\'s currency (ISO 4217). Absent: the company\'s currency or USD.' },
            provider: { type: 'string', pattern: '\\S', 'x-pick': 'payroll', description: 'The payroll provider (or "Self"). Absent: the company\'s first payroll provider.' },
            report: { type: 'string', pattern: '\\S', description: 'Optional ref or address of the payroll report.' },
            sutaRate: { type: 'number', minimum: 0, maximum: 1, default: 0, description: 'Employer SUTA tax rate as a decimal.' },
            sutaWageBase: { type: 'number', minimum: 0, default: 7000, description: 'Employer SUTA annual wage base.' },
            workers: { type: 'array', items: { type: 'object' }, description: 'Optional explicit worker list; absent: reads active engagements and approved timecards.' },
        },
        required: ['date', 'from', 'to'],
        additionalProperties: false,
    },
    defaults: ctx => ({
        date: ctx.today(),
        frequency: payrollOf(ctx.company)?.schedule ?? 'biweekly',
        sutaRate: 0,
        sutaWageBase: 7000,
        ...(ctx.currency ? { currency: ctx.currency } : { currency: 'USD' }),
        ...(payrollOf(ctx.company)?.provider ? { provider: payrollOf(ctx.company).provider } : {}),
    }),
    async run(p, ctx) {
        const books = kept(ctx, 'books', 'noBooks'), date = day(ctx, p.date), from = day(ctx, p.from), to = day(ctx, p.to);
        if (from > to) throw refused(ctx, 'period', {});
        const provider = (p.provider ?? payrollOf(ctx.company)?.provider ?? '').trim();
        if (!provider) throw refused(ctx, 'noProvider', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency) throw refused(ctx, 'noCurrency', {});
        notPrivate(ctx, p, 'payroll');

        const workers = Array.isArray(p.workers) && p.workers.length ? p.workers : await loadActiveWorkers(ctx, to);
        if (!workers.length) throw refused(ctx, 'noWorkers', {});
        const timecards = await loadFolderTimecards(ctx);
        const frequency = p.frequency ?? payrollOf(ctx.company)?.schedule ?? 'biweekly';

        let run;
        try {
            run = computePayrollRun({
                date, from, to, frequency, currency, workers, timecards,
                sutaRate: p.sutaRate ?? 0, sutaWageBase: p.sutaWageBase ?? 7000,
                stateDefault: ctx.company?.entity?.jurisdiction ?? null,
            });
        }
        catch (err) {
            if (err.privacy) throw refused(ctx, 'private', { why: err.message });
            throw refused(ctx, 'payrollError', { why: err.message });
        }
        if (run.totals.gross <= 0) throw refused(ctx, 'amount', {});

        const before = await ctx.read(books);
        if (before === null) throw refused(ctx, 'noJournal', { path: books });
        const { journal } = await readJournal({ read: ctx.read, ref: books, text: before });

        const money = new Map();
        for (const ref of new Set((ctx.company?.finance?.bankAccounts ?? []).map(b => b.file).filter(Boolean))) money.set(ref, (await ctx.moneyAt?.(ref)) ?? null);
        const baseAccounts = payrollAccounts(ctx.company, payrollOf(ctx.company, provider), ref => money.get(ref) ?? null);
        const accounts = { ...DETAILED_PAYROLL_ACCOUNTS, wages: baseAccounts.wages, cash: baseAccounts.cash };

        // Check core accounts strictly, and liability/tax sub-accounts against exact or parent declaration.
        for (const account of [accounts.wages, accounts.cash]) {
            if (!accountDeclared(journal, account, false)) throw refused(ctx, 'noAccount', { account });
        }
        if (run.totals.totalEmployerTaxes > 0 && !accountDeclared(journal, accounts.employerTaxes, true)) {
            throw refused(ctx, 'noAccount', { account: accounts.employerTaxes });
        }
        const usedLiab = [];
        if (run.totals.federalIncomeTax > 0) usedLiab.push(accounts.federalWithholding);
        if (run.totals.stateIncomeTax + run.totals.stateDisabilityEmployee > 0) usedLiab.push(accounts.stateWithholding);
        if (run.totals.socialSecurityEmployee + run.totals.medicareEmployee + run.totals.socialSecurityEmployer + run.totals.medicareEmployer > 0) usedLiab.push(accounts.fica);
        if (run.totals.futaEmployer + run.totals.sutaEmployer > 0) usedLiab.push(accounts.employerTaxesPayable);
        if (run.totals.preTaxDeductions > 0) usedLiab.push(accounts.benefits);
        if (run.totals.postTaxDeductions > 0) usedLiab.push(accounts.otherDeductions);
        for (const account of new Set(usedLiab)) {
            if (!accountDeclared(journal, account, true)) throw refused(ctx, 'noAccount', { account });
        }

        const code = payrollCode(journal, date);
        let entry;
        try {
            entry = detailedPayrollJournalEntry({ date, code, provider, from, to, run, currency, accounts, report: p.report ?? null });
        }
        catch (err) {
            if (err.privacy) throw refused(ctx, 'private', { why: err.message });
            throw refused(ctx, 'payrollError', { why: err.message });
        }
        await ctx.write(books, appendEntry(before, entry));
        return { journal: books, code, totals: run.totals, warnings: run.warnings };
    },
});

export const logTimeEntryOperation = Object.freeze({
    id: 'logTimeEntry',
    label: label('logTimeEntry'),
    icon: 'clock',
    params: {
        type: 'object',
        properties: {
            person: { type: 'string', pattern: '\\S', 'x-pick': 'engagement', description: 'The worker\'s name or vCard filename.' },
            date: { ...DATE, description: 'The workday date (YYYY-MM-DD).' },
            clockIn: { type: 'string', pattern: '\\S', description: 'Clock-in time (HH:MM or ISO timestamp).' },
            clockOut: { type: 'string', pattern: '\\S', description: 'Clock-out time (HH:MM or ISO timestamp).' },
            breaks: { type: 'array', items: { type: 'object' }, description: 'Optional list of breaks ({ start, end, paid?, kind? } or { minutes, paid?, kind? }).' },
            department: { type: 'string', description: 'Optional department name.' },
            role: { type: 'string', description: 'Optional role name or id.' },
            costCenter: { type: 'string', description: 'Optional cost center code.' },
            jurisdiction: { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$', description: 'Work jurisdiction (e.g. US-CA, US).' },
            status: { type: 'string', enum: ['draft', 'submitted'], default: 'submitted', description: 'Initial timecard status.' },
            notes: { type: 'string', description: 'Optional shift notes.' },
        },
        required: ['person', 'date', 'clockIn', 'clockOut'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), status: 'submitted' }),
    async run(p, ctx) {
        const people = kept(ctx, 'people', 'noPeople'), date = day(ctx, p.date);
        notPrivate(ctx, p, 'timecard');
        const entry = {
            format: TIMECARD_FORMAT,
            person: p.person.trim(),
            date,
            clockIn: p.clockIn.trim(),
            clockOut: p.clockOut.trim(),
            breaks: Array.isArray(p.breaks) ? p.breaks : [],
            status: p.status ?? 'submitted',
            ...(p.department?.trim() ? { department: p.department.trim() } : {}),
            ...(p.role?.trim() ? { role: p.role.trim() } : {}),
            ...(p.costCenter?.trim() ? { costCenter: p.costCenter.trim() } : {}),
            ...(p.jurisdiction ? { jurisdiction: p.jurisdiction } : {}),
            ...(p.notes?.trim() ? { notes: p.notes.trim() } : {}),
        };
        const bad = validateTimeEntry(entry);
        if (bad.length) throw refused(ctx, 'timecardError', { why: bad.join('; ') });
        const path = await nextAvailablePath(ctx, seq => timecardPath(people, entry.person, date, seq));
        await ctx.write(path, json(entry));
        return { timecard: path, status: entry.status };
    },
});

export const approveTimeEntryOperation = Object.freeze({
    id: 'approveTimeEntry',
    label: label('approveTimeEntry'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            timecard: { type: 'string', pattern: '\\S', 'x-pick': 'timecard', description: 'The timecard filename inside <people>/timecards/.' },
            decision: { type: 'string', enum: ['approved', 'rejected'], default: 'approved', description: 'Whether to approve or reject the timecard.' },
            note: { type: 'string', description: 'Optional reviewer note or rejection reason.' },
        },
        required: ['timecard', 'decision'],
        additionalProperties: false,
    },
    defaults: () => ({ decision: 'approved' }),
    async run(p, ctx) {
        const people = kept(ctx, 'people', 'noPeople');
        notPrivate(ctx, p, 'timecard');
        const dir = `${folder(people)}timecards/`;
        const path = inside(ctx, dir, p.timecard, TIMECARD_EXT);
        const entry = await readJson(ctx, path, validateTimeEntry);
        if (entry.status === 'approved' || entry.status === 'rejected') {
            throw refused(ctx, 'timecardState', { status: entry.status });
        }
        const next = {
            ...entry,
            status: p.decision,
            ...(ctx.by ? { approvedBy: ctx.by } : {}),
            approvedAt: ctx.now(),
            ...(p.note?.trim() ? { reviewNote: p.note.trim() } : {}),
        };
        const bad = validateTimeEntry(next);
        if (bad.length) throw refused(ctx, 'timecardError', { why: bad.join('; ') });
        await ctx.write(path, json(next));
        return { timecard: path, status: next.status };
    },
});

export const scheduleShiftOperation = Object.freeze({
    id: 'scheduleShift',
    label: label('scheduleShift'),
    icon: 'calendar',
    params: {
        type: 'object',
        properties: {
            person: { type: 'string', pattern: '\\S', 'x-pick': 'engagement', description: 'The worker\'s name or vCard filename.' },
            date: { ...DATE, description: 'The shift date (YYYY-MM-DD).' },
            start: { type: 'string', pattern: '\\S', description: 'Scheduled start time (HH:MM or ISO timestamp).' },
            end: { type: 'string', pattern: '\\S', description: 'Scheduled end time (HH:MM or ISO timestamp).' },
            unpaidBreakMinutes: { type: 'integer', minimum: 0, default: 0, description: 'Scheduled unpaid meal break minutes.' },
            department: { type: 'string', description: 'Optional department name.' },
            role: { type: 'string', description: 'Optional role name or id.' },
            costCenter: { type: 'string', description: 'Optional cost center code.' },
            location: { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$', description: 'Work jurisdiction code (e.g. US-CA).' },
            notes: { type: 'string', description: 'Optional shift notes.' },
        },
        required: ['person', 'date', 'start', 'end'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), unpaidBreakMinutes: 0 }),
    async run(p, ctx) {
        const people = kept(ctx, 'people', 'noPeople'), date = day(ctx, p.date);
        notPrivate(ctx, p, 'shift');
        const shift = {
            format: SHIFT_FORMAT,
            person: p.person.trim(),
            date,
            start: p.start.trim(),
            end: p.end.trim(),
            unpaidBreakMinutes: p.unpaidBreakMinutes ?? 0,
            status: 'scheduled',
            ...(p.department?.trim() ? { department: p.department.trim() } : {}),
            ...(p.role?.trim() ? { role: p.role.trim() } : {}),
            ...(p.costCenter?.trim() ? { costCenter: p.costCenter.trim() } : {}),
            ...(p.location ? { location: p.location } : {}),
            ...(p.notes?.trim() ? { notes: p.notes.trim() } : {}),
        };
        const bad = validateShift(shift);
        if (bad.length) throw refused(ctx, 'shiftError', { why: bad.join('; ') });
        const path = await nextAvailablePath(ctx, seq => shiftPath(people, shift.person, date, seq));
        await ctx.write(path, json(shift));
        return { shift: path, status: shift.status };
    },
});

export const requestLeaveOperation = Object.freeze({
    id: 'requestLeave',
    label: label('requestLeave'),
    icon: 'calendar',
    params: {
        type: 'object',
        properties: {
            person: { type: 'string', pattern: '\\S', 'x-pick': 'engagement', description: 'The worker\'s name or vCard filename.' },
            kind: { type: 'string', enum: [...LEAVE_KINDS], default: 'pto', description: 'Type of leave.' },
            from: { ...DATE, description: 'First day of leave (YYYY-MM-DD).' },
            to: { ...DATE, description: 'Last day of leave (YYYY-MM-DD).' },
            hours: { type: 'number', minimum: 0.25, description: 'Total leave hours requested.' },
            status: { type: 'string', enum: [...LEAVE_STATUSES], default: 'pending', description: 'Leave request status.' },
            notes: { type: 'string', description: 'Optional leave notes.' },
        },
        required: ['person', 'kind', 'from', 'to', 'hours'],
        additionalProperties: false,
    },
    defaults: ctx => ({ kind: 'pto', from: ctx.today(), to: ctx.today(), status: 'pending' }),
    async run(p, ctx) {
        const people = kept(ctx, 'people', 'noPeople'), from = day(ctx, p.from), to = day(ctx, p.to);
        if (from > to) throw refused(ctx, 'period', {});
        notPrivate(ctx, p, 'leave');
        const req = {
            format: LEAVE_FORMAT,
            person: p.person.trim(),
            kind: p.kind,
            from,
            to,
            hours: p.hours,
            status: p.status ?? 'pending',
            ...(p.notes?.trim() ? { notes: p.notes.trim() } : {}),
        };
        const bad = validateLeaveRequest(req);
        if (bad.length) throw refused(ctx, 'leaveError', { why: bad.join('; ') });
        const path = await nextAvailablePath(ctx, seq => leavePath(people, req.person, from, seq));
        await ctx.write(path, json(req));
        return { leave: path, status: req.status };
    },
});

export const summarizeTaxFilingsOperation = Object.freeze({
    id: 'summarizeTaxFilings',
    label: label('summarizeTaxFilings'),
    icon: 'file',
    params: {
        type: 'object',
        properties: {
            year: { type: 'integer', minimum: 2000, maximum: 2100, description: 'Tax year (e.g. 2026).' },
            quarter: { type: 'integer', minimum: 1, maximum: 4, description: 'Optional quarter (1-4) for Form 941; absent: summarizes all four quarters.' },
            runs: { type: 'array', items: { type: 'object' }, description: 'Optional payroll runs to aggregate; absent: reads saved payroll run summaries from <people>/payroll/ if present.' },
            contractorPayments: { type: 'array', items: { type: 'object' }, description: 'Optional contractor payments to include in Form 1099-NEC.' },
        },
        required: ['year'],
        additionalProperties: false,
    },
    defaults: ctx => ({ year: Number(ctx.today().slice(0, 4)) }),
    async run(p, ctx) {
        notPrivate(ctx, p, 'taxFilings');
        let runs = Array.isArray(p.runs) ? p.runs : null;
        if (!runs) {
            runs = [];
            const peopleRef = ctx.company?.standard?.enabled ? ctx.company.standard.people : null;
            if (peopleRef) {
                const prDir = `${folder(peopleRef)}payroll/`;
                const files = await listFolderSafe(ctx, prDir);
                for (const file of files.filter(f => f.endsWith('.json'))) {
                    const raw = await ctx.read(`${prDir}${file}`);
                    if (!raw) continue;
                    try {
                        const parsed = JSON.parse(raw);
                        if (parsed && Array.isArray(parsed.stubs)) runs.push(parsed);
                    }
                    catch { /* skip */ }
                }
            }
        }
        const contractorSource = [
            ...runs,
            ...(Array.isArray(p.contractorPayments) ? p.contractorPayments : []),
        ];
        const form941 = p.quarter
            ? summarizeForm941(runs, p.quarter, p.year)
            : [1, 2, 3, 4].map(q => summarizeForm941(runs, q, p.year));
        const w2 = summarizeW2(runs, p.year);
        const form1099NEC = summarize1099NEC(contractorSource, p.year);
        return { year: p.year, quarter: p.quarter ?? null, form941, w2, form1099NEC, notAdvice: NOT_ADVICE };
    },
});

export const COMPANY_PEOPLE_OPERATIONS = [
    recordPayrollRunOperation, openRequisitionOperation, addCandidateOperation, moveCandidateOperation, draftOfferOperation, recordOfferReplyOperation,
    hireOperation, assignRoleOperation, linkStakeholderOperation, startChecklistOperation, recordFormOperation, enrollBenefitOperation, endEngagementOperation,
    computePayrollRunOperation, recordDetailedPayrollOperation, logTimeEntryOperation, approveTimeEntryOperation, scheduleShiftOperation, requestLeaveOperation, summarizeTaxFilingsOperation,
];

/** How an agent reaches them: each tool takes the company it acts on, as the company's own operations do. */
const TARGET = { properties: { company: { type: 'string', description: 'The company: its .company.tsx as an address, an absolute path, or a path relative to the folder.' } }, required: ['company'] };
const NOTE = 'It writes the company\'s plain files (the journal, the hiring folder, the people folder, tasks), and never a tax id, a bank number or a date of birth. A drafted offer is also a <Paper kind="offer-letter"> of the company, written into the company\'s code. It sends, files and pays nothing.';
export const COMPANY_PEOPLE_AGENT = { prefix: 'company', root: COMPANY_PEOPLE_ROOT, messages: COMPANY_PEOPLE_MESSAGES, target: TARGET, note: NOTE };
export const COMPANY_PEOPLE_DECLARED = COMPANY_PEOPLE_OPERATIONS.map(op => ({ op, agent: COMPANY_PEOPLE_AGENT, host: 'company' }));
/** This module as the shell's index lists it (./declared.js). */
export const COMPANY_PEOPLE = { root: COMPANY_PEOPLE_ROOT, messages: COMPANY_PEOPLE_MESSAGES, operations: COMPANY_PEOPLE_OPERATIONS, agents: COMPANY_PEOPLE_DECLARED };
