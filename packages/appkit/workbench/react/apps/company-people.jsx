/**
 * The company app's team pane (`view.part: "team"`; docs/formats.md § companies, "people operations"): the org chart
 * (roles, who holds each, the seats of `roles/assignments.csv`, what is open), pay against the bands, payroll runs from
 * the journal, benefit plans, the hiring pipeline, and for each person their required forms, their equity (read from
 * the cap table) and their checklists. Everything is computed from the files on view; nothing derived is written back.
 *
 * Its one-shot verbs are declared operations (domain/world/company-people-operations.js), opened in the shell's op
 * panel. The team itself (roles, bands, benefits, checklists) is the company's code: "edit the team" saves
 * through the company's own save, which writes each change into the `.company.tsx` as its smallest edit.
 *
 * Nothing here sends, files or pays. An offer letter is a draft; forms are filled by the person, and the files only
 * record where each completed form is kept.
 */
import { createElement as h, useCallback, useEffect, useState } from 'react';
import { readHiring, orgChart, openRoles, bandFit, payrollRuns, payrollOf, nextPayDay, benefitStates, benefitEligibility, personEquity, requiredForms, checklistsOf, validateTeam, newTeam, stageOf, STAGES, BENEFIT_KINDS, CHECKLIST_WHEN, NOT_ADVICE } from '../../../../domain/world/company-people.js';
import {
    TIMECARD_EXT, SHIFT_EXT, LEAVE_EXT, computePayrollRun, computeLaborHours, computeLeaveBalances,
    summarizeForm941, summarizeW2, summarize1099NEC, validateShift, validateTimeEntry, validateLeaveRequest,
} from '../../../../domain/world/company-payroll.js';
import {
    COMPANY_PEOPLE_ROOT, COMPANY_PEOPLE_MESSAGES, recordPayrollRunOperation, openRequisitionOperation, addCandidateOperation, moveCandidateOperation, draftOfferOperation,
    recordOfferReplyOperation, hireOperation, assignRoleOperation, linkStakeholderOperation, startChecklistOperation, recordFormOperation, enrollBenefitOperation, endEngagementOperation,
    computePayrollRunOperation, recordDetailedPayrollOperation, logTimeEntryOperation, approveTimeEntryOperation, scheduleShiftOperation, requestLeaveOperation, summarizeTaxFilingsOperation,
} from '../../../../domain/world/company-people-operations.js';
import { holidayLookup, formatAmount, formatQuantity, parseQuantity, ENGAGEMENT_KINDS, PAY_PER } from '../../../../domain/world/company.js';
import { seatsOf } from '../../../../domain/world/org-seats.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { field as input, pillButton as btn, pillButtonPrimary as primary, area } from '../fields.js';

// The company file's own folder is '' (a path from it), never '/'.
const folderOf = ref => (ref ? ref.replace(/\/?$/, '/') : '');
const chip = 'rounded-pill px-2 py-0.5 text-[10px] font-medium'; // i18n-ignore: Tailwind classes
const TONE = { overdue: 'bg-bad/15 text-bad', due: 'bg-warn/15 text-warn', 'on-file': 'bg-ok/15 text-ok', upcoming: 'bg-panel-2 text-text-soft', unknown: 'bg-panel-2 text-muted', below: 'bg-warn/15 text-warn', above: 'bg-warn/15 text-warn', within: 'bg-ok/15 text-ok', lapsed: 'bg-bad/15 text-bad', renewing: 'bg-warn/15 text-warn', current: 'bg-ok/15 text-ok', 'no-renewal': 'bg-panel-2 text-muted', enrolled: 'bg-ok/15 text-ok', waived: 'bg-panel-2 text-text-soft', eligible: 'bg-warn/15 text-warn', waiting: 'bg-panel-2 text-muted', approved: 'bg-ok/15 text-ok', submitted: 'bg-warn/15 text-warn', pending: 'bg-warn/15 text-warn', draft: 'bg-panel-2 text-text-soft', rejected: 'bg-bad/15 text-bad', scheduled: 'bg-panel-2 text-text-soft', confirmed: 'bg-ok/15 text-ok', completed: 'bg-ok/15 text-ok', cancelled: 'bg-panel-2 text-muted' }; // i18n-ignore: Tailwind classes
const STATE_WORDS = () => ({
    overdue: l10n('workbench.ui.overdue', 'Overdue'), due: l10n('workbench.ui.due-soon', 'Due soon'), 'on-file': l10n('workbench.ui.on-file', 'On file'), upcoming: l10n('workbench.ui.upcoming', 'Upcoming'), unknown: l10n('workbench.ui.unknown', 'Unknown'),
    below: l10n('workbench.ui.below-the-band', 'Below the band'), above: l10n('workbench.ui.above-the-band', 'Above the band'), within: l10n('workbench.ui.within-the-band', 'Within the band'),
    lapsed: l10n('workbench.ui.lapsed', 'Lapsed'), renewing: l10n('workbench.ui.renewing-soon', 'Renewing soon'), current: l10n('workbench.ui.current', 'Current'), 'no-renewal': l10n('workbench.ui.no-renewal-date', 'No renewal date'),
    enrolled: l10n('workbench.ui.enrolled', 'Enrolled'), waived: l10n('workbench.ui.waived', 'Waived'), eligible: l10n('workbench.ui.eligible-not-enrolled', 'Eligible, not enrolled'), waiting: l10n('workbench.ui.waiting-period', 'Waiting period'),
    approved: l10n('workbench.ui.approved', 'Approved'), submitted: l10n('workbench.ui.submitted', 'Submitted'), pending: l10n('workbench.ui.pending', 'Pending'), draft: l10n('workbench.ui.draft', 'Draft'), rejected: l10n('workbench.ui.rejected', 'Rejected'),
    scheduled: l10n('workbench.ui.scheduled', 'Scheduled'), confirmed: l10n('workbench.ui.confirmed', 'Confirmed'), completed: l10n('workbench.ui.completed', 'Completed'), cancelled: l10n('workbench.ui.cancelled', 'Cancelled'),
});
const WHY = () => ({ 'no-role': l10n('workbench.ui.no-role', 'No role'), 'no-band': l10n('workbench.ui.no-band', 'No band'), 'no-pay': l10n('workbench.ui.no-pay-recorded', 'No pay recorded'), currency: l10n('workbench.ui.another-currency', 'Another currency'), period: l10n('workbench.ui.another-period', 'Another period') });
const Chip = ({ state, words }) => h('span', { className: `${chip} ${TONE[state] ?? 'bg-panel-2 text-text-soft'}` }, words[state] ?? state);
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
const Problems = ({ list }) => list?.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, list.map((p, i) => h('li', { key: i }, p))) : null;
function Block({ title, action, children }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-1' },
        h('div', { className: 'flex flex-wrap items-center gap-2' }, h('h3', { className: 'text-muted text-xs font-medium' }, title), action ? h('div', { className: 'ml-auto flex flex-wrap gap-1' }, action) : null),
        children);
}
/** A bar's tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
function Glyph({ glyph, label, disabled, onClick }) {
    return h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick }, h(glyph, { className: 'h-4 w-4' }));
}
const money = (amount, currency) => { const q = parseQuantity(String(amount ?? ''), '.'); return q === null ? String(amount ?? '') : formatAmount(q, currency ?? '', 0); };
const moneyExact = (amount, currency) => { const q = parseQuantity(String(Number(amount ?? 0).toFixed(2)), '.'); return q === null ? String(amount ?? '') : formatAmount(q, currency ?? '', 2); };
const payText = pay => pay ? l10n('workbench.ui.pay-per', '{pay} per {per}', { pay: money(pay.amount, pay.currency), per: pay.per }) : l10n('workbench.ui.no-pay-recorded', 'No pay recorded');

/** A declared operation's button: it opens the operation's panel in this pane; a run makes every pane read again. */
function OpButton({ op, ops, pick, initial, glyph = Icons.Plus }) {
    const words = l10n(op.label, COMPANY_PEOPLE_MESSAGES.operations[op.id].label);
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_PEOPLE_MESSAGES, pick, initial, anchor, onDone: () => ops.refresh() }).catch(err => ops.setError(err.message));
    };
    return h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': words, title: words, disabled: !ops.files.writable, 'data-operation-open': op.id, onClick: open }, h(glyph, { className: 'h-4 w-4' }));
}

/** What the pane reads beside the company's view: the hiring folder, the seats, the forms catalogs, and labor files. */
async function loadTeam({ files, company, view, catalog }) {
    const team = company.team, all = await files.list(), out = { problems: [], timecards: [], shifts: [], leaves: [], payrollSnapshots: [] };
    const readJsonFile = async p => { try { return { path: p, json: JSON.parse(await files.read(p)) }; } catch (e) { out.problems.push(`${p}: ${e.message}`); return null; } };
    const hiring = team?.hiring ? folderOf(team.hiring) : null;
    if (hiring) {
        const requisitions = (await Promise.all(all.filter(p => p.startsWith(hiring) && p.endsWith('.requisition.json')).map(readJsonFile))).filter(Boolean);
        const applications = (await Promise.all(all.filter(p => p.startsWith(hiring) && p.endsWith('.application.json')).map(readJsonFile))).filter(Boolean);
        out.hiring = readHiring({ requisitions, applications });
    }
    const peopleDir = company.standard?.people ? folderOf(company.standard.people) : null;
    if (peopleDir) {
        const tcDir = `${peopleDir}timecards/`, shDir = `${peopleDir}schedules/`, lvDir = `${peopleDir}leave/`, prDir = `${peopleDir}payroll/`;
        for (const item of (await Promise.all(all.filter(p => p.startsWith(tcDir) && p.endsWith(TIMECARD_EXT)).map(readJsonFile))).filter(Boolean)) {
            const bad = validateTimeEntry(item.json);
            if (bad.length) out.problems.push(`${item.path}: ${bad.join('; ')}`);
            else out.timecards.push({ path: item.path, file: item.path.slice(tcDir.length), ...item.json });
        }
        for (const item of (await Promise.all(all.filter(p => p.startsWith(shDir) && p.endsWith(SHIFT_EXT)).map(readJsonFile))).filter(Boolean)) {
            const bad = validateShift(item.json);
            if (bad.length) out.problems.push(`${item.path}: ${bad.join('; ')}`);
            else out.shifts.push({ path: item.path, file: item.path.slice(shDir.length), ...item.json });
        }
        for (const item of (await Promise.all(all.filter(p => p.startsWith(lvDir) && p.endsWith(LEAVE_EXT)).map(readJsonFile))).filter(Boolean)) {
            const bad = validateLeaveRequest(item.json);
            if (bad.length) out.problems.push(`${item.path}: ${bad.join('; ')}`);
            else out.leaves.push({ path: item.path, file: item.path.slice(lvDir.length), ...item.json });
        }
        for (const item of (await Promise.all(all.filter(p => p.startsWith(prDir) && p.endsWith('.json')).map(readJsonFile))).filter(Boolean)) {
            if (Array.isArray(item.json?.stubs)) out.payrollSnapshots.push(item.json);
        }
        out.timecards.sort((a, b) => b.date.localeCompare(a.date) || a.person.localeCompare(b.person));
        out.shifts.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
        out.leaves.sort((a, b) => b.from.localeCompare(a.from) || a.person.localeCompare(b.person));
    }
    const seatsText = await files.read('roles/assignments.csv');
    out.seats = seatsText ? seatsOf(seatsText) : [];
    // The forms of each place a person works, and the places above it (the jurisdiction catalog's `parent`).
    const json = async path => { const f = await catalog(path); try { return f ? JSON.parse(f.text) : null; } catch { return null; } };
    const chains = new Map();
    for (const code of new Set((view.people?.engagements ?? []).map(e => e.workJurisdiction ?? company.entity?.jurisdiction).filter(Boolean))) {
        const places = [], forms = [], holidays = [];
        for (let c = code; c && !places.includes(c); ) {
            places.push(c);
            const j = await json(`jurisdictions/${c}.json`), f = await json(`hiring-forms/${c}.json`);
            if (f) forms.push(f);
            holidays.push(...(j?.holidays ?? []));
            c = j?.parent ?? null;
        }
        chains.set(code, { forms, holiday: holidayLookup(holidays) });
    }
    out.forms = chains;
    return out;
}

/** The team pane. `parts` is the company app's (CompanyPart): the view, the file door, the company, its save. */
export function Team({ view, files, company, ops, save, catalog, setError }) {
    const team = company.team, on = view.on, words = STATE_WORDS();
    const [extra, setExtra] = useState(null);
    const [editing, setEditing] = useState(false);
    const reload = useCallback(() => loadTeam({ files, company, view, catalog }).then(setExtra, e => setError(e.message)), [files, company, view, catalog, setError]);
    useEffect(() => { void reload(); }, [reload]);
    const peopleDir = company.standard?.people ? folderOf(company.standard.people) : null;
    if (!team) {
        const base = peopleDir ? peopleDir.replace(/[^/]+\/$/, '') : folderOf(company.files?.find(f => f.endsWith('/')) ?? '');
        return h('section', { 'aria-label': l10n('workbench.ui.team', 'Team'), className: 'flex flex-col gap-2' },
            h(Muted, null, l10n('workbench.ui.the-company-declares-no-team', 'The company declares no team: its roles, bands, benefits and checklists.')),
            h('div', null, h('button', { type: 'button', className: primary, disabled: !files.writable, onClick: () => save({ ...company, team: newTeam({ hiring: `${base}hiring/` }) }).catch(e => setError(e.message)) }, l10n('workbench.ui.add-a-team', 'Add a team'))));
    }
    if (editing) return h(TeamEditor, { company, save: async next => { await save(next); setEditing(false); }, cancel: () => setEditing(false), setError });
    // The operations' refusals in the reader's language, under this module's own keys.
    const pops = { ...ops, ctx: { ...ops.ctx, say: (key, english, values) => l10n(`${COMPANY_PEOPLE_ROOT}.errors.${key}`, english, values) } };
    const engagements = view.people?.engagements ?? [], names = new Map((view.people?.people ?? []).map(p => [p.path, p.name || p.path]));
    const nameOf = e => names.get(e.personPath) ?? e.person;
    const chart = orgChart(team, { engagements, seats: extra?.seats ?? [] }), fit = bandFit(team, engagements);
    const runs = view.books?.journal ? payrollRuns(view.books.journal, { [company.standard.books]: view.books.text }) : [], payroll = payrollOf(company), payDay = nextPayDay(payroll?.schedule, runs);
    const roleOpts = (team.roles ?? []).map(r => ({ value: r.id, label: r.title }));
    const engagementOpts = engagements.map(e => ({ value: e.path, label: `${nameOf(e)} · ${e.role || e.kind}` }));
    const reqs = extra?.hiring?.requisitions ?? [];
    const appOpts = reqs.flatMap(r => r.applications.map(a => ({ value: a.path.slice(folderOf(team.hiring).length), label: `${names.get(a.personPath?.slice(peopleDir?.length ?? 0)) ?? a.personPath} · ${r.title} · ${a.stage}` })));
    const timecards = extra?.timecards ?? [], shifts = extra?.shifts ?? [], leaves = extra?.leaves ?? [];
    const timecardOpts = timecards.filter(t => t.status === 'submitted' || t.status === 'draft').map(t => ({ value: t.file, label: `${t.person} · ${t.date} · ${t.status}` }));
    const pick = {
        role: { options: () => roleOpts }, engagement: { options: () => engagementOpts }, application: { options: () => appOpts },
        requisition: { options: () => reqs.filter(r => r.status === 'open').map(r => ({ value: r.path.slice(folderOf(team.hiring).length), label: r.title })) },
        stakeholder: { options: () => (view.cap?.stakeholders ?? []).map(s => ({ value: s.id, label: s.name })) },
        checklist: { options: () => checklistsOf(team).map(c => ({ value: c.id, label: c.title ?? c.id })) },
        plan: { options: () => (team.benefits ?? []).map(b => ({ value: b.id ?? b.kind, label: b.name ?? b.kind })) },
        payroll: { options: () => (company.finance?.payroll ?? []).map(x => ({ value: x.provider, label: x.provider })) },
        timecard: { options: () => timecardOpts },
        form: { options: () => [...new Set([...(extra?.forms?.values() ?? [])].flatMap(c => c.forms.flatMap(f => f.forms.flatMap(x => x.parts?.length ? x.parts.map(p => `${x.id}/${p.part}`) : [x.id]))))].map(k => ({ value: k, label: k })) },
    };
    const roleById = new Map((team.roles ?? []).map(r => [r.id, r]));
    const currency = ops.ctx.currency ?? 'USD';
    const previewWorkers = engagements.filter(e => e.pay).map(e => {
        const roleObj = e.position ? roleById.get(e.position) : null;
        return {
            person: e.person,
            name: nameOf(e),
            kind: e.kind,
            role: roleObj?.title ?? e.role ?? null,
            department: roleObj?.department ?? null,
            workJurisdiction: e.workJurisdiction ?? company.entity?.jurisdiction ?? null,
            pay: e.pay,
            filingStatus: e.w4?.filingStatus ?? 'single',
            w4: e.w4 ?? {},
            preTaxDeductions: e.preTaxDeductions ?? [],
            postTaxDeductions: e.postTaxDeductions ?? [],
            ytdGross: e.ytdGross ?? 0,
        };
    });
    let payrollPreview = null;
    if (previewWorkers.length) {
        try {
            payrollPreview = computePayrollRun({
                date: on,
                frequency: payroll?.schedule ?? 'biweekly',
                currency,
                workers: previewWorkers,
                timecards,
                stateDefault: company.entity?.jurisdiction ?? null,
            });
        }
        catch { payrollPreview = null; }
    }
    const taxYear = Number(on.slice(0, 4)), taxQuarter = Math.floor((Number(on.slice(5, 7)) - 1) / 3) + 1;
    const taxRuns = extra?.payrollSnapshots?.length ? extra.payrollSnapshots : (payrollPreview ? [payrollPreview] : []);
    const form941 = taxRuns.length ? summarizeForm941(taxRuns, taxQuarter, taxYear) : null;
    const w2Summary = taxRuns.length ? summarizeW2(taxRuns, taxYear) : null;
    const form1099 = taxRuns.length ? summarize1099NEC(taxRuns, taxYear) : null;
    const laborByPerson = [...new Set(timecards.map(t => t.person))].map(person => {
        const mine = timecards.filter(t => t.person === person);
        const eng = engagements.find(e => e.person === person || nameOf(e) === person);
        const jur = mine[0]?.jurisdiction ?? eng?.workJurisdiction ?? company.entity?.jurisdiction ?? 'US';
        return { person, name: eng ? nameOf(eng) : person, ...computeLaborHours(mine, { jurisdiction: jur }) };
    });
    const leaveSummary = [...new Set(leaves.map(l => l.person))].map(person => {
        const eng = engagements.find(e => e.person === person || nameOf(e) === person);
        const bal = computeLeaveBalances({ person, policy: { kind: 'pto', accrualMethod: 'per-period', accrualRate: 5, annualCap: 120, carryoverCap: 40 }, periodsWorked: 12, requests: leaves, asOf: on });
        return { ...bal, name: eng ? nameOf(eng) : person };
    });
    const open = p => files.open(p);
    return h('section', { 'aria-label': l10n('workbench.ui.team', 'Team'), className: 'flex flex-col gap-4', 'data-company-team': '' },
        h('div', { className: 'flex flex-wrap items-center gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.team-commands', 'Team commands') },
            h(Glyph, { glyph: Icons.Pencil, label: l10n('workbench.ui.edit-the-team', 'Edit the team'), disabled: !files.writable, onClick: () => setEditing(true) }),
            h(Glyph, { glyph: Icons.Refresh, label: l10n('workbench.ui.read-again', 'Read again'), onClick: () => { void reload(); ops.refresh(); } })),
        h(Problems, { list: [...validateTeam(team), ...(extra?.problems ?? []), ...(extra?.hiring?.problems ?? []), ...chart.problems] }),

        h(Block, { title: l10n('workbench.ui.org-chart', 'Org chart'), action: [engagements.length && roleOpts.length ? h(OpButton, { key: 'assign', op: assignRoleOperation, ops: pops, pick, glyph: Icons.User }) : null] },
            chart.rows.length ? h('ul', { className: 'text-sm', 'data-org-chart': '' }, chart.rows.map(r => h('li', { key: r.role.id, className: 'border-line-soft flex flex-wrap items-baseline gap-2 border-t py-1', style: { paddingLeft: `${r.depth * 16}px` } },
                h('span', { className: 'text-text-strong' }, r.role.title),
                r.role.department ? h('span', { className: 'text-muted text-xs' }, r.role.department) : null,
                ...r.holders.map(e => h('button', { key: e.path, type: 'button', className: 'text-xs hover:underline', onClick: () => open(`${peopleDir}${e.personPath}`) }, nameOf(e))),
                ...r.seats.map(s => h('span', { key: s.principalRef, className: `${chip} bg-panel-2 text-text-soft`, title: s.principalRef }, s.principalRef.startsWith('agent:') ? l10n('workbench.ui.ai-agent', 'AI agent') : s.principalRef)),
                r.open ? h('span', { className: `${chip} bg-warn/15 text-warn` }, l10n('workbench.ui.open-n', '{n, plural, one {# open} other {# open}}', { n: r.open })) : null))) : h(Muted, null, l10n('workbench.ui.no-roles-yet', 'No roles yet: edit the team to add them.')),
            chart.unplaced.length ? h(Muted, null, l10n('workbench.ui.in-no-role-list', 'In no role: {list}', { list: chart.unplaced.map(nameOf).join(', ') })) : null),

        h(Block, { title: l10n('workbench.ui.pay-and-bands', 'Pay and bands') },
            fit.length ? h('table', { className: 'w-full text-sm' },
                h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, h('th', null, l10n('workbench.ui.person', 'Person')), h('th', null, l10n('workbench.ui.pay', 'Pay')), h('th', null, l10n('workbench.ui.band', 'Band')), h('th', null, ''))),
                h('tbody', null, fit.map(f => h('tr', { key: f.engagement.path, className: 'border-line-soft border-t' },
                    h('td', { className: 'py-2.5' }, nameOf(f.engagement)), h('td', { className: 'tabular-nums' }, payText(f.engagement.pay)),
                    h('td', { className: 'tabular-nums text-xs' }, f.band ? `${money(f.band.min, f.band.currency)} – ${money(f.band.max, f.band.currency)} / ${f.band.per}` : '—'),
                    h('td', null, h(Chip, { state: f.state, words: { ...words, unknown: WHY()[f.why] ?? words.unknown } })))))) : h(Muted, null, l10n('workbench.ui.no-active-engagements', 'No active engagements.')),
            h(Muted, null, l10n('workbench.ui.a-band-is-compared-only-in-its', 'A band is compared only in its own currency and period; nothing is converted.'))),

        h(Block, {
            title: l10n('workbench.ui.payroll-and-withholdings', 'Payroll & withholdings'),
            action: [
                company.standard?.books ? h(OpButton, { key: 'detailed', op: recordDetailedPayrollOperation, ops: pops, pick, glyph: Icons.Credit }) : null,
                h(OpButton, { key: 'preview', op: computePayrollRunOperation, ops: pops, pick, glyph: Icons.Chart }),
                h(OpButton, { key: 'tax', op: summarizeTaxFilingsOperation, ops: pops, pick, glyph: Icons.FileText }),
                company.standard?.books ? h(OpButton, { key: 'run', op: recordPayrollRunOperation, ops: pops, pick }) : null,
            ],
        },
            payroll ? h('p', { className: 'text-xs' }, [payroll.provider, payroll.schedule, payroll.ledger].filter(Boolean).join(' · ')) : h(Muted, null, l10n('workbench.ui.no-payroll-the-finance-names-it', 'No payroll provider is named: the company\'s finance names it (<Payroll>).')),
            payrollPreview?.stubs?.length ? h('div', { className: 'flex flex-col gap-1.5', 'data-payroll-withholdings': '' },
                h('table', { className: 'w-full text-xs' },
                    h('thead', null, h('tr', { className: 'text-muted text-left text-[10px] uppercase tracking-wide' },
                        h('th', null, l10n('workbench.ui.person', 'Person')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.gross', 'Gross')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.fit-tax', 'FIT')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.sit-sdi', 'SIT/SDI')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.fica', 'FICA')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.net-pay', 'Net pay')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.employer-cost', 'Employer cost')))),
                    h('tbody', null,
                        payrollPreview.stubs.map(s => h('tr', { key: s.person || s.name, className: 'border-line-soft border-t' },
                            h('td', { className: 'py-1.5' }, `${s.name}${s.state ? ` (${s.state})` : ''}`), // i18n-ignore: person name and state code
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(s.earnings.gross, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(s.taxes.federalIncomeTax, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(s.taxes.stateIncomeTax + s.taxes.stateDisabilityEmployee, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(s.taxes.socialSecurityEmployee + s.taxes.medicareEmployee, currency)),
                            h('td', { className: 'tabular-nums text-right font-medium text-text-strong' }, moneyExact(s.netPay, currency)),
                            h('td', { className: 'tabular-nums text-right text-muted' }, moneyExact(s.totalEmployerCost, currency)))),
                        h('tr', { className: 'border-line-soft border-t font-medium text-text-strong' },
                            h('td', { className: 'py-1.5' }, l10n('workbench.ui.total', 'Total')),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.gross, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.federalIncomeTax, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.stateIncomeTax + payrollPreview.totals.stateDisabilityEmployee, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.socialSecurityEmployee + payrollPreview.totals.medicareEmployee, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.netPay, currency)),
                            h('td', { className: 'tabular-nums text-right' }, moneyExact(payrollPreview.totals.totalEmployerCost, currency))))),
                form941 || w2Summary || form1099 ? h('div', { className: 'flex flex-wrap gap-2 text-[11px] text-text-soft', 'data-tax-filings': '' },
                    form941 ? h('span', { className: `${chip} bg-panel-2` }, l10n('workbench.ui.form-941-line', 'Form 941 ({label}): {total} tax', { label: form941.label, total: moneyExact(form941.line6_totalTaxesBeforeAdjustments, currency) })) : null,
                    w2Summary ? h('span', { className: `${chip} bg-panel-2` }, l10n('workbench.ui.w2-line', 'W-2 ({year}): {n} employees · {wages}', { year: w2Summary.year, n: w2Summary.employeeCount, wages: moneyExact(w2Summary.totals.box1_wagesTipsOther, currency) })) : null,
                    form1099 ? h('span', { className: `${chip} bg-panel-2` }, l10n('workbench.ui.form-1099-line', '1099-NEC ({year}): {n} filing required', { year: form1099.year, n: form1099.filingRequiredCount })) : null) : null,
                h(Problems, { list: payrollPreview.warnings })) : null,
            runs.length ? h('ul', { className: 'text-xs' }, runs.slice(0, 6).map(r => h('li', { key: r.code, className: 'flex gap-2 py-0.5' },
                h('span', { className: 'tabular-nums shrink-0' }, r.date), h('span', { className: 'text-muted' }, r.from && r.to ? `${r.from} – ${r.to}` : r.code),
                h('span', { className: 'tabular-nums ml-auto' }, Object.entries(r.total).map(([c, q]) => formatAmount(q, c)).join(' · ')),
                r.report ? h('button', { type: 'button', className: 'text-accent hover:underline', onClick: () => open(r.report) }, l10n('workbench.ui.report', 'Report')) : null))) : h(Muted, null, l10n('workbench.ui.no-payroll-runs-in-the-books', 'No payroll runs in the books.')),
            payDay ? h(Muted, null, l10n('workbench.ui.next-pay-day-date', 'Next pay day by the schedule: {date}', { date: payDay })) : null,
            h(Muted, null, l10n('workbench.ui.the-provider-runs-payroll', 'The provider runs payroll and holds each person\'s tax and bank details; the books keep the run\'s totals only.'))),

        h(Block, {
            title: l10n('workbench.ui.labor-shifts-timecards', 'Labor, shifts & timecards'),
            action: peopleDir ? [
                h(OpButton, { key: 'shift', op: scheduleShiftOperation, ops: pops, pick, glyph: Icons.Plus }),
                h(OpButton, { key: 'tc', op: logTimeEntryOperation, ops: pops, pick, glyph: Icons.Clock }),
                timecardOpts.length ? h(OpButton, { key: 'approve', op: approveTimeEntryOperation, ops: pops, pick, glyph: Icons.Check }) : null,
                h(OpButton, { key: 'leave', op: requestLeaveOperation, ops: pops, pick, glyph: Icons.Doc }),
            ] : null,
        },
            shifts.length ? h('div', { className: 'flex flex-col gap-1', 'data-shifts': '' },
                h(Muted, null, l10n('workbench.ui.scheduled-shifts', 'Scheduled shifts')),
                h('ul', { className: 'text-xs' }, shifts.slice(0, 8).map(s => h('li', { key: s.path, className: 'border-line-soft flex flex-wrap items-center gap-2 border-t py-1' },
                    h('span', { className: 'tabular-nums' }, s.date),
                    h('button', { type: 'button', className: 'text-text-strong hover:underline', onClick: () => open(s.path) }, s.person),
                    h('span', { className: 'tabular-nums text-muted' }, `${s.start} – ${s.end}`),
                    s.department || s.role ? h('span', { className: 'text-muted' }, [s.department, s.role].filter(Boolean).join(' · ')) : null,
                    h(Chip, { state: s.status ?? 'scheduled', words }))))) : h(Muted, null, l10n('workbench.ui.no-scheduled-shifts', 'No scheduled shifts.')),
            laborByPerson.length ? h('div', { className: 'flex flex-col gap-1', 'data-timecards': '' },
                h(Muted, null, l10n('workbench.ui.timecard-hours', 'Timecard hours & compliance')),
                h('table', { className: 'w-full text-xs' },
                    h('thead', null, h('tr', { className: 'text-muted text-left text-[10px] uppercase tracking-wide' },
                        h('th', null, l10n('workbench.ui.person', 'Person')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.regular-hrs', 'Reg')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.ot-hrs', 'OT 1.5x')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.dt-hrs', 'DT 2x')),
                        h('th', { className: 'text-right' }, l10n('workbench.ui.meal-penalty', 'Meal pen.')),
                        h('th', null, l10n('workbench.ui.compliance', 'Compliance')))),
                    h('tbody', null, laborByPerson.map(row => h('tr', { key: row.person, className: 'border-line-soft border-t' },
                        h('td', { className: 'py-1.5' }, `${row.name} (${row.jurisdiction})`),
                        h('td', { className: 'tabular-nums text-right' }, `${row.regularHours}h`), // i18n-ignore: numeric hours
                        h('td', { className: 'tabular-nums text-right' }, `${row.overtimeHours}h`), // i18n-ignore: numeric hours
                        h('td', { className: 'tabular-nums text-right' }, `${row.doubletimeHours}h`), // i18n-ignore: numeric hours
                        h('td', { className: 'tabular-nums text-right' }, `${row.mealPenaltyHours}h`), // i18n-ignore: numeric hours
                        h('td', { className: 'pl-2' }, row.complianceFlags.length
                            ? h('span', { className: `${chip} bg-warn/15 text-warn`, title: row.complianceFlags.map(f => f.message).join(' ') }, l10n('workbench.ui.break-flags-n', '{n} break flag(s)', { n: row.complianceFlags.length }))
                            : h('span', { className: `${chip} bg-ok/15 text-ok` }, l10n('workbench.ui.compliant', 'OK'))))))),
                h('ul', { className: 'text-xs' }, timecards.slice(0, 6).map(t => h('li', { key: t.path, className: 'flex flex-wrap items-center gap-2 py-0.5' },
                    h('span', { className: 'tabular-nums' }, t.date),
                    h('button', { type: 'button', className: 'hover:underline', onClick: () => open(t.path) }, t.person),
                    h('span', { className: 'tabular-nums text-muted' }, `${t.clockIn} – ${t.clockOut}`),
                    h(Chip, { state: t.status, words }))))) : h(Muted, null, l10n('workbench.ui.no-timecards', 'No timecards recorded.')),
            leaveSummary.length ? h('div', { className: 'flex flex-col gap-1', 'data-leave-balances': '' },
                h(Muted, null, l10n('workbench.ui.leave-balances', 'PTO & leave balances')),
                h('ul', { className: 'text-xs' }, leaveSummary.map(b => h('li', { key: b.person, className: 'border-line-soft flex flex-wrap items-center gap-2 border-t py-1' },
                    h('span', { className: 'text-text-strong' }, b.name),
                    h('span', { className: 'tabular-nums text-muted' }, l10n('workbench.ui.leave-summary-line', '{remaining}h remaining · {approved}h approved · {pending}h pending', { remaining: b.remainingHours, approved: b.approvedHours, pending: b.pendingHours })))))) : null),

        h(Block, { title: l10n('workbench.ui.benefits', 'Benefits'), action: [engagements.length && team.benefits?.length ? h(OpButton, { key: 'enroll', op: enrollBenefitOperation, ops: pops, pick, glyph: Icons.Check }) : null] },
            team.benefits?.length ? h('ul', { className: 'text-xs' }, benefitStates(team, { on }).map((b, i) => h('li', { key: b.id ?? i, className: 'flex flex-wrap items-center gap-2 py-0.5' },
                h('span', null, b.name ?? b.kind), h('span', { className: 'text-muted' }, [b.provider, b.policy].filter(Boolean).join(' · ')),
                b.renews ? h('span', { className: 'tabular-nums text-muted' }, l10n('workbench.ui.renews-date', 'Renews {date}', { date: b.renews })) : null, h(Chip, { state: b.state, words }),
                b.file ? h('button', { type: 'button', className: 'text-accent hover:underline', onClick: () => open(b.file) }, l10n('workbench.ui.plan-document', 'Plan document')) : null))) : h(Muted, null, l10n('workbench.ui.no-benefit-plans', 'No benefit plans.'))),

        h(Block, { title: l10n('workbench.ui.hiring', 'Hiring'), action: team.hiring ? [
            h(OpButton, { key: 'req', op: openRequisitionOperation, ops: pops, pick }),
            reqs.some(r => r.status === 'open') ? h(OpButton, { key: 'cand', op: addCandidateOperation, ops: pops, pick, glyph: Icons.User }) : null,
            appOpts.length ? h(OpButton, { key: 'move', op: moveCandidateOperation, ops: pops, pick, glyph: Icons.ArrowRight }) : null,
            appOpts.length ? h(OpButton, { key: 'offer', op: draftOfferOperation, ops: pops, pick, glyph: Icons.Doc }) : null,
            appOpts.length ? h(OpButton, { key: 'reply', op: recordOfferReplyOperation, ops: pops, pick, glyph: Icons.Mail }) : null,
            appOpts.length ? h(OpButton, { key: 'hire', op: hireOperation, ops: pops, pick, glyph: Icons.CheckCircle }) : null] : null },
            !team.hiring ? h(Muted, null, l10n('workbench.ui.the-team-names-no-hiring-folder', 'The team names no hiring folder.'))
                : reqs.length ? h('ul', { className: 'flex flex-col gap-2 text-sm', 'data-hiring': '' }, reqs.map(r => h('li', { key: r.path, className: 'border-line-soft border-t pt-1' },
                    h('div', { className: 'flex flex-wrap items-baseline gap-2' },
                        h('button', { type: 'button', className: 'text-text-strong hover:underline', onClick: () => open(r.path) }, r.title),
                        h('span', { className: 'text-muted text-xs' }, [r.status, r.location, l10n('workbench.ui.openings-n', '{n, plural, one {# opening} other {# openings}}', { n: r.openings ?? 1 })].filter(Boolean).join(' · ')),
                        h('span', { className: 'text-muted ml-auto text-xs tabular-nums' }, STAGES.filter(s => r.byStage[s]).map(s => `${s} ${r.byStage[s]}`).join(' · '))),
                    r.applications.length ? h('ul', { className: 'text-xs' }, r.applications.map(a => h('li', { key: a.path, className: 'flex flex-wrap gap-2 py-0.5' },
                        h('button', { type: 'button', className: 'hover:underline', onClick: () => open(a.path) }, names.get(a.personPath?.slice(peopleDir?.length ?? 0)) ?? a.personPath),
                        h('span', { className: 'text-muted' }, stageOf(a)),
                        a.offer ? h('button', { type: 'button', className: 'text-accent hover:underline', onClick: () => open(`${a.path.slice(0, a.path.lastIndexOf('/') + 1)}${a.offer.file}`) }, l10n('workbench.ui.offer-state', 'Offer: {state}', { state: a.offer.state })) : null))) : null))) : h(Muted, null, l10n('workbench.ui.no-requisitions', 'No requisitions.')),
            h(Muted, null, NOT_ADVICE)),

        h(Block, { title: l10n('workbench.ui.people-forms-equity-checklists', 'Forms, equity and checklists'), action: engagements.length ? [
            h(OpButton, { key: 'form', op: recordFormOperation, ops: pops, pick, glyph: Icons.Check }),
            h(OpButton, { key: 'list', op: startChecklistOperation, ops: pops, pick, glyph: Icons.List }),
            view.cap?.stakeholders?.length ? h(OpButton, { key: 'link', op: linkStakeholderOperation, ops: pops, pick, glyph: Icons.Link }) : null,
            h(OpButton, { key: 'end', op: endEngagementOperation, ops: pops, pick, glyph: Icons.Stop })] : null },
            engagements.length ? h('ul', { className: 'flex flex-col gap-2 text-sm', 'data-team-people': '' }, engagements.map(e => {
                const chain = extra?.forms?.get(e.workJurisdiction ?? company.entity?.jurisdiction) ?? { forms: [], holiday: () => false };
                const forms = requiredForms(e, chain.forms, { on, holiday: chain.holiday }), equity = personEquity(view.cap, { stakeholder: e.stakeholder, name: nameOf(e) });
                const plans = benefitEligibility(team, e, on);
                return h('li', { key: e.path, className: 'border-line-soft border-t pt-1' },
                    h('div', { className: 'flex flex-wrap items-baseline gap-2' },
                        h('button', { type: 'button', className: 'text-text-strong hover:underline', onClick: () => open(`${peopleDir}${e.path}`) }, nameOf(e)),
                        h('span', { className: 'text-muted text-xs' }, [e.role || e.kind, e.workJurisdiction, e.start].filter(Boolean).join(' · '))),
                    forms.length ? h('div', { className: 'flex flex-wrap gap-1 pt-0.5' }, forms.map(f => h('a', { key: f.key, href: f.form.url, target: '_blank', rel: 'noreferrer', title: l10n('workbench.ui.name-value-value2-value3', '{name}{value} · {value2} · {value3}', { name: f.form.name, value: f.part ? l10n('workbench.ui.part-2', ' ({part})', { part: f.part }) : '', value2: f.who === 'person' ? l10n('workbench.ui.the-person-fills-it', 'The person fills it') : l10n('workbench.ui.the-employer-completes-it', 'The employer completes it'), value3: f.due ?? '' }), className: `${chip} ${TONE[f.state]}` }, `${f.key} · ${words[f.state]}`))) : null,
                    plans.length ? h('div', { className: 'flex flex-wrap gap-1 pt-0.5' }, plans.map(p => h('span', { key: p.key, className: `${chip} ${TONE[p.state]}`, title: l10n('workbench.ui.eligible-from-date', 'Eligible from {date}', { date: p.from }) }, `${p.benefit.name ?? p.benefit.kind} · ${words[p.state]}`))) : null,
                    equity ? h(Muted, null, l10n('workbench.ui.equity-line', 'Cap table: {stock} shares, {options} options ({vested} vested), {pct}% fully diluted', { stock: formatQuantity(equity.holder.stock, 0), options: formatQuantity(equity.holder.options, 0), vested: formatQuantity(equity.holder.vested, 0), pct: equity.holder.pctFullyDiluted })) : null);
            })) : h(Muted, null, l10n('workbench.ui.no-active-engagements', 'No active engagements.')),
            h(Muted, null, l10n('workbench.ui.forms-are-filled-by-the-person', 'The person fills their own forms, at the payroll provider or on paper; the people folder records only where each completed form is kept. A list from the catalog, not legal advice.'))),

        openRoles(chart).length ? h(Muted, null, l10n('workbench.ui.open-roles-list', 'Open roles: {list}', { list: openRoles(chart).map(r => `${r.title} (${r.open})`).join(', ') })) : null);
}

// ── the team's own form: written into the company's code by the company's save ─────────────────────────────────────
const blankOf = { roles: () => ({ id: '', title: '' }), bands: () => ({ id: '', currency: 'USD', per: 'year', min: '', max: '' }), benefits: () => ({ id: '', kind: 'health' }), checklists: () => ({ id: '', when: 'start', steps: [] }) };
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));
function TeamEditor({ company, save, cancel, setError }) {
    const [t, setT] = useState(() => ({ ...newTeam(), ...JSON.parse(JSON.stringify(company.team)) }));
    const set = (list, i, k) => ev => setT(d => ({ ...d, [list]: d[list].map((x, j) => j === i ? { ...x, [k]: ev.target.value } : x) }));
    const setList = (list, i, k) => ev => setT(d => ({ ...d, [list]: d[list].map((x, j) => j === i ? { ...x, [k]: ev.target.value.split(/[,\n]/).map(s => s.trim()).filter(Boolean) } : x) }));
    const remove = (list, i) => h(Glyph, { glyph: Icons.Trash, label: l10n('workbench.ui.remove', 'Remove'), onClick: () => setT(d => ({ ...d, [list]: d[list].filter((_, j) => j !== i) })) });
    const add = (list, label) => h(Glyph, { glyph: Icons.Plus, label, onClick: () => setT(d => ({ ...d, [list]: [...(d[list] ?? []), blankOf[list]()] })) });
    const field = (label, el) => h('label', { className: 'text-text-soft flex flex-col gap-1 text-xs' }, label, el);
    const text = (value, onChange, cls = '') => h('input', { className: `${input} ${cls}`, value: value ?? '', onChange });
    const choose = (value, onChange, options, blank = false) => h('select', { className: input, value: value ?? '', onChange }, blank ? h('option', { value: '' }, '—') : null, options.map(o => h('option', { key: o, value: o }, o)));
    const submit = async () => {
        const out = {
            hiring: t.hiring || null, ...(t.offerLetter ? { offerLetter: t.offerLetter } : {}),
            roles: t.roles.map(clean), bands: t.bands.map(clean), benefits: t.benefits.map(clean), checklists: t.checklists.map(c => ({ ...clean(c), steps: (c.steps ?? []).map(s => s.trim()).filter(Boolean) })),
        };
        for (const r of out.roles) if (r.headcount !== undefined && /^\d+$/.test(r.headcount)) r.headcount = Number(r.headcount);
        for (const b of out.benefits) for (const k of ['waitingDays', 'employerShare']) if (b[k] !== undefined && /^\d+$/.test(b[k])) b[k] = Number(b[k]);
        const bad = validateTeam(out);
        if (bad.length) return setError(bad.join(' '));
        try { await save({ ...company, team: out }); setError(null); }
        catch (e) { setError(e.message); }
    };
    const roleIds = t.roles.map(r => r.id).filter(Boolean), bandIds = t.bands.map(b => b.id).filter(Boolean);
    const fields = (children, key) => h('div', { key, className: 'flex flex-wrap items-end gap-2' }, children);
    return h('section', { 'aria-label': l10n('workbench.ui.edit-the-team', 'Edit the team'), className: 'flex flex-col gap-3' },
        h('div', { className: 'grid grid-cols-1 gap-2 sm:grid-cols-2' },
            field(l10n('workbench.ui.hiring-folder', 'Hiring folder'), text(t.hiring, ev => setT(d => ({ ...d, hiring: ev.target.value })))),
            field(l10n('workbench.ui.offer-letter-template', 'Offer letter template (a ref; empty: the one that ships)'), text(t.offerLetter, ev => setT(d => ({ ...d, offerLetter: ev.target.value }))))),
        h(Block, { title: l10n('workbench.ui.roles', 'Roles'), action: add('roles', l10n('workbench.ui.add-a-role', 'Add a role')) },
            t.roles.map((r, i) => fields([
                field(l10n('workbench.ui.id', 'ID'), text(r.id, set('roles', i, 'id'), 'w-24')), field(l10n('workbench.ui.title', 'Title'), text(r.title, set('roles', i, 'title'))),
                field(l10n('workbench.ui.department', 'Department'), text(r.department, set('roles', i, 'department'), 'w-28')),
                field(l10n('workbench.ui.reports-to', 'Reports to'), choose(r.reportsTo, set('roles', i, 'reportsTo'), roleIds.filter(x => x !== r.id), true)),
                field(l10n('workbench.ui.band', 'Band'), choose(r.band, set('roles', i, 'band'), bandIds, true)),
                field(l10n('workbench.ui.headcount', 'Headcount'), text(r.headcount, set('roles', i, 'headcount'), 'w-16')),
                field(l10n('workbench.ui.kind', 'Kind'), choose(r.kind, set('roles', i, 'kind'), ENGAGEMENT_KINDS, true)), remove('roles', i)], i))),
        h(Block, { title: l10n('workbench.ui.bands', 'Compensation bands'), action: add('bands', l10n('workbench.ui.add-a-band', 'Add a band')) },
            t.bands.map((b, i) => fields([
                field(l10n('workbench.ui.id', 'ID'), text(b.id, set('bands', i, 'id'), 'w-24')), field(l10n('workbench.ui.title', 'Title'), text(b.title, set('bands', i, 'title'))),
                field(l10n('workbench.ui.currency', 'Currency'), text(b.currency, set('bands', i, 'currency'), 'w-16')), field(l10n('workbench.ui.per', 'Per'), choose(b.per, set('bands', i, 'per'), PAY_PER)),
                field(l10n('workbench.ui.min', 'Min'), text(b.min, set('bands', i, 'min'), 'w-24')), field(l10n('workbench.ui.mid', 'Mid'), text(b.mid, set('bands', i, 'mid'), 'w-24')),
                field(l10n('workbench.ui.max', 'Max'), text(b.max, set('bands', i, 'max'), 'w-24')), remove('bands', i)], i))),
        h(Block, { title: l10n('workbench.ui.benefits', 'Benefits'), action: add('benefits', l10n('workbench.ui.add-a-benefit-plan', 'Add a benefit plan')) },
            t.benefits.map((b, i) => fields([
                field(l10n('workbench.ui.id', 'ID'), text(b.id, set('benefits', i, 'id'), 'w-24')), field(l10n('workbench.ui.kind', 'Kind'), choose(b.kind, set('benefits', i, 'kind'), BENEFIT_KINDS)),
                field(l10n('workbench.ui.name', 'Name'), text(b.name, set('benefits', i, 'name'))), field(l10n('workbench.ui.provider', 'Provider'), text(b.provider, set('benefits', i, 'provider'))),
                field(l10n('workbench.ui.policy', 'Policy'), text(b.policy, set('benefits', i, 'policy'), 'w-28')),
                field(l10n('workbench.ui.renews', 'Renews'), h('input', { className: input, type: 'date', value: b.renews ?? '', onChange: set('benefits', i, 'renews') })),
                field(l10n('workbench.ui.waiting-days', 'Waiting days'), text(b.waitingDays, set('benefits', i, 'waitingDays'), 'w-16')),
                field(l10n('workbench.ui.eligible-kinds', 'Eligible (kinds)'), text((b.eligible ?? []).join(', '), setList('benefits', i, 'eligible'), 'w-36')),
                field(l10n('workbench.ui.document', 'Document'), text(b.file, set('benefits', i, 'file'))), remove('benefits', i)], i))),
        h(Block, { title: l10n('workbench.ui.checklists', 'Checklists'), action: add('checklists', l10n('workbench.ui.add-a-checklist', 'Add a checklist')) },
            t.checklists.map((c, i) => fields([
                field(l10n('workbench.ui.id', 'ID'), text(c.id, set('checklists', i, 'id'), 'w-28')), field(l10n('workbench.ui.title', 'Title'), text(c.title, set('checklists', i, 'title'))),
                field(l10n('workbench.ui.when', 'When'), choose(c.when, set('checklists', i, 'when'), CHECKLIST_WHEN)),
                field(l10n('workbench.ui.steps-one-a-line', 'Steps (one a line)'), h('textarea', { className: `${area} h-20 w-72`, value: (c.steps ?? []).join('\n'), onChange: ev => setT(d => ({ ...d, checklists: d.checklists.map((x, j) => j === i ? { ...x, steps: ev.target.value.split('\n') } : x) })) })),
                remove('checklists', i)], i)),
            h(Muted, null, l10n('workbench.ui.checklists-default', 'With none of its kind, the shipped onboarding and offboarding checklists are used.'))),
        h('div', { className: 'flex gap-2' },
            h('button', { type: 'button', className: primary, onClick: () => void submit() }, l10n('workbench.ui.save-the-team', 'Save the team')),
            h('button', { type: 'button', className: btn, onClick: cancel }, l10n('workbench.ui.cancel', 'Cancel'))));
}
