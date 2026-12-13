/**
 * The market manager's section of the company app (docs/market-manager.md § the pane): the company's opportunities
 * from their three homes (its `.opportunity.tsx` files, its applications folders, its deals), by stage in each kind's
 * workflow; what needs the owner (a decision, a draft no principal approved); the open next actions; the deadlines; and
 * each channel's listings with the newest of each metric their histories observed. It reads the files when it opens and
 * after each write, and computes the rest (opportunities.js `marketBoard`): nothing it shows is written.
 *
 * Its edits are written into the code of the file they are about, through the one write-back (`writeBackDocument`):
 * a stage change writes the stage and its `<move from to at by>`; approving a draft writes `approvedBy` (the page's
 * principal) and `approvedAt`; an action done writes its day; a new opportunity is a new `.opportunity.tsx`. A deal moves
 * in the deals section; an application is its folder's (its README and owner steps). Approving publishes nothing.
 */
import { createElement as h, useState } from 'react';
import { MarkLoading } from '../mark-loading.jsx';
import { runCodeDocument, writeBackDocument } from '../../../../domain/document/code/documents.ts';
import { parseRecords } from '../../../../domain/world/streams.js';
import { stagesOf } from '../../../../domain/world/company-deals.js';
import { OPPORTUNITY_STAGES, fromApplication, fromDeal, fromFile, marketBoard, openCalls, opportunityRunDir, opportunityStem } from '../../../../domain/world/opportunities.js';
import { OPEN_CALL_MATCHER, OPPORTUNITY_CLASS, applicationFields } from '../../../../domain/world/capital.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { field as input } from '../fields.js';

const OPPORTUNITY = /\.opportunity\.(?:[jt]sx|py|rs)$/i;
// The company app's small parts, as ./company.jsx draws them, so the section renders on its own (tests render it alone).
const Section = ({ title, action, children }) => h('section', { 'aria-label': title, className: 'flex flex-col gap-3' },
    action ? h('div', { className: 'flex flex-wrap items-center justify-end gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.title-actions', '{title}: actions', { title }) }, action) : null, children);
const Block = ({ title, children }) => h('section', { 'aria-label': title, className: 'flex flex-col gap-1' }, h('h3', { className: 'text-muted text-xs font-medium' }, title), children);
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
const Problems = ({ list }) => (list?.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, list.map((p, i) => h('li', { key: i }, p))) : null);
/** A bar's tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
const GlyphButton = ({ glyph, label, disabled, onClick, data }) => h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick, ...(data ?? {}) }, h(glyph, { className: 'h-4 w-4' }));
const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const nowIso = () => new Date().toISOString();
const dayOf = v => (typeof v === 'string' ? v.slice(0, 10) : '');

/** What a file declares, if it is an opportunity; a throw that says why not. `run` is the sandbox's (the page's worker). */
async function declared(path, text, run) {
    const d = await runCodeDocument(path, text, run);
    if (d.format !== 'opportunity') throw Error(l10n('workbench.ui.market-not-an-opportunity', 'The code declares a {kind}, not an opportunity', { kind: d.format ?? 'graph' /* i18n-ignore: what the file declared, by its format's name */ }));
    return d;
}
/** The history of an opportunity: every replica's strand under its run, in one order (the clock, then the time). */
function historyOf(all, path, read) {
    const prefix = `${dirOf(path)}${opportunityRunDir(path)}/streams/history@`;
    return Promise.all(all.filter(p => p.startsWith(prefix) && p.endsWith('/records.jsonl')).map(async p => parseRecords((await read(p)) ?? '').records))
        .then(strands => strands.flat().sort((a, b) => (a.hlc && b.hlc ? a.hlc.localeCompare(b.hlc) : Date.parse(a.t) - Date.parse(b.t))));
}

// The faucets' round files and the private open-call matcher's: both live in `capital/`, above the company's own folder.
const ROUND = /(^|\/)capital\/[^/]+\/\d{4}-(?:WINTER|SPRING|SUMMER|FALL)\.json$/;
const MATCHER_FILE = /(^|\/)capital\/open-call-matcher\/\d{4}-(?:WINTER|SPRING|SUMMER|FALL)\.json$/;
const COMPANY_APPLICATION = /(^|\/)applications\/[^/]+\/README\.md$/;

/**
 * The open calls the faucets found, with the fit the private open-call matcher judged. A file the viewer cannot read
 * (the read answers nothing) adds nothing, and no problem names its words: a call's page text is private by its site's
 * terms, so the pane draws only the record's name, close day, award and fit, never a quote.
 */
async function loadOpenCalls({ files, mine, all, today }) {
    const problems = [], rounds = [], fits = new Map(), claimed = new Set();
    for (const p of mine.filter(p => COMPANY_APPLICATION.test(p))) {
        const about = applicationFields((await files.read(p)) ?? '').about;
        if (about) claimed.add(about);
    }
    const json = async p => {
        const text = await files.read(p);
        if (text === null || text === undefined) return null;
        try { return JSON.parse(text); }
        catch { problems.push(l10n('workbench.ui.market-file-unreadable', '{path} does not read as JSON', { path: p })); return null; }
    };
    for (const p of all.filter(p => MATCHER_FILE.test(p))) {
        for (const r of (await json(p))?.records ?? []) {
            if (r?.class === OPPORTUNITY_CLASS && r.provenance?.source === OPEN_CALL_MATCHER && Number.isInteger(r.data?.fit)) fits.set(r.about, r.data.fit);
        }
    }
    for (const p of all.filter(p => ROUND.test(p) && !MATCHER_FILE.test(p))) {
        const round = await json(p);
        if (round) rounds.push({ file: p, round });
    }
    return { calls: openCalls(rounds, { today, claimed, fits }), problems };
}

/**
 * The company's market as its view reads it (`loadView` in ./company.jsx): every opportunity under the company's
 * files, its applications (the view's rows) and its deals (the view's pipeline), and the board of them.
 */
export async function loadMarket({ files, mine, all, view, company, fileName }) {
    const problems = [], opportunities = [], histories = new Map();
    for (const path of mine.filter(p => OPPORTUNITY.test(p))) {
        try {
            const d = await declared(path, (await files.read(path)) ?? '');
            const o = fromFile({ path, doc: d.doc });
            opportunities.push(o);
            histories.set(o.id, await historyOf(all, path, files.read));
        }
        catch (e) { problems.push(`${path}: ${e.message}`); }
    }
    for (const row of view.applications ?? []) opportunities.push(fromApplication(row));
    const file = String(fileName ?? '').split('/').pop();
    for (const row of view.pipeline?.deals ?? []) opportunities.push(fromDeal(row, { file, stages: stagesOf(company) }));
    const open = await loadOpenCalls({ files, mine, all, today: view.on });
    opportunities.push(...open.calls);
    problems.push(...open.problems);
    return { board: marketBoard(opportunities, { today: view.on, histories }), opportunities, problems, folder: `${dirOf(mine.find(p => OPPORTUNITY.test(p)) ?? '') || 'market/'}` };
}

/**
 * Write a change of one opportunity's document into its file's code, the smallest edit; a throw when the code cannot
 * say it. `run` is the code sandbox (the page's worker; a Node test gives the host's runner).
 */
export async function writeOpportunity(files, path, change, run) {
    const text = (await files.read(path)) ?? '';
    const before = await declared(path, text, run);
    const doc = structuredClone(before.doc);
    change(doc);
    const w = writeBackDocument('opportunity', text, before, doc, opportunityStem(path));
    if (w.kind === 'refused') throw Error(w.reason);
    if (w.kind !== 'ok') return;
    // The SDK holds the rules (a stage needs the <move> that names it, a live listing an approved draft): the code it
    // would write runs first, so a file is never left that does not run.
    await declared(path, w.text, run);
    await files.write(path, w.text);
}

const KIND_WORDS = () => ({
    application: l10n('workbench.ui.market-kind-application', 'Applications'), client: l10n('workbench.ui.market-kind-client', 'Clients'),
    collaborator: l10n('workbench.ui.market-kind-collaborator', 'Collaborators'), partnership: l10n('workbench.ui.market-kind-partnership', 'Partnerships'),
    listing: l10n('workbench.ui.market-kind-listing', 'Listings'), 'open-call': l10n('workbench.ui.market-kind-open-call', 'Open calls'),
});

export function Market({ view, files, ops, refresh, setError, go }) {
    const m = view.market, [busy, setBusy] = useState(false), [title, setTitle] = useState(''), [kind, setKind] = useState('collaborator');
    if (!m) return h(Section, { title: l10n('workbench.ui.market', 'Market') }, h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.market-reading', 'Reading the opportunities…') }));
    const b = m.board, by = () => ops.ctx.by ?? 'person:local';
    const act = fn => async () => {
        setBusy(true);
        setError(null);
        try { await fn(); refresh(); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
    };
    const fileOf = id => m.opportunities.find(o => o.id === id);
    // A kind's board shows every open stage of its workflow, and a closed stage only when it holds something.
    const opensOf = k => new Set(m.opportunities.filter(o => o.kind === k).flatMap(o => o.stages.open));
    const open = p => p && files.open(p);
    const setStage = (o, stage) => act(() => writeOpportunity(files, o.path, d => {
        const closes = OPPORTUNITY_STAGES[d.kind].closed.includes(stage);
        d.moves = [...(d.moves ?? []), { from: d.stage, to: stage, at: nowIso(), by: by() }];
        d.stage = stage;
        if (closes) d.status = 'closed';
        else if (d.status === 'closed') delete d.status;
    }))();
    const approve = (path, draft) => act(() => writeOpportunity(files, path, d => {
        d.drafts = d.drafts.map(x => (x.id === draft ? { ...x, approvedBy: by(), approvedAt: nowIso() } : x));
    }));
    const done = (path, action) => act(() => writeOpportunity(files, path, d => {
        d.actions = d.actions.map(x => (x.id === action ? { ...x, done: view.on } : x));
    }));
    const add = act(async () => {
        const name = title.trim();
        if (!name) return;
        const path = `${m.folder}${name.replace(/[/\\:]+/g, ' ').trim()}.opportunity.tsx`;
        if ((await files.read(path)) !== null) throw Error(l10n('workbench.ui.market-file-exists', '{path} is there already', { path }));
        const doc = { title: name, kind, stage: OPPORTUNITY_STAGES[kind].open[0], owner: by(), contacts: [], actions: [], evidence: [], moves: [], drafts: [] };
        const w = writeBackDocument('opportunity', '', null, doc, opportunityStem(path));
        if (w.kind !== 'ok') throw Error(w.kind === 'refused' ? w.reason : l10n('workbench.ui.market-nothing-written', 'Nothing to write'));
        await files.write(path, w.text);
        setTitle('');
        open(path);
    });

    const figure = (label, value, tone, data) => h('div', { className: 'flex flex-col gap-1', 'data-market-figure': data },
        h('span', { className: 'text-muted text-sm' }, label), h('span', { className: `text-text-strong text-xl font-semibold tabular-nums ${tone === 'bad' && value ? 'text-bad' : tone === 'warn' && value ? 'text-warn' : ''}` }, String(value)));
    const figures = h('div', { className: 'grid grid-cols-2 gap-x-10 gap-y-6 sm:grid-cols-4' },
        figure(l10n('workbench.ui.market-open', 'Open'), b.counts.open, null, 'open'),
        figure(l10n('workbench.ui.market-next-actions', 'Next actions'), b.counts.next, null, 'next'),
        figure(l10n('workbench.ui.market-late', 'Late'), b.counts.late, 'bad', 'late'),
        figure(l10n('workbench.ui.market-needs-the-owner', 'Needs the owner'), b.counts.decisions, 'warn', 'decisions'));

    const decisions = h(Block, { title: l10n('workbench.ui.market-decisions', 'Decisions that need the owner') },
        b.decisions.length ? h('ul', { className: 'flex flex-col gap-1', 'data-market-decisions': '' }, b.decisions.map((d, i) => h('li', { key: i, className: 'flex items-center gap-2', 'data-decision': d.what, 'data-of': d.of },
            h('span', { className: 'text-warn text-xs' }, d.what === 'approval' ? l10n('workbench.ui.market-approve-draft', 'Approve a draft') : l10n('workbench.ui.market-decide', 'Decide')),
            h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => open(d.path) }, d.what === 'approval' ? l10n('workbench.ui.market-draft-of', '{draft} of {of}', { draft: d.title, of: d.of }) : l10n('workbench.ui.market-action-of', '{title} ({of})', { title: d.title, of: d.of })),
            d.due ? h('span', { className: `text-xs tabular-nums ${dayOf(d.due) < view.on ? 'text-bad' : 'text-muted'}` }, dayOf(d.due)) : null,
            d.what === 'approval' && fileOf(d.opportunity)?.home === 'file'
                ? h(GlyphButton, { glyph: Icons.Check, label: l10n('workbench.ui.market-approve-this-draft', 'Approve this draft: nothing is sent until it is published'), disabled: busy, onClick: approve(d.path, d.draft), data: { 'data-approve': d.draft } }) : null)))
            : h(Muted, null, l10n('workbench.ui.market-no-decisions', 'Nothing waits for the owner.')));

    const next = h(Block, { title: l10n('workbench.ui.market-next-actions', 'Next actions') },
        b.next.length ? h('table', { className: 'w-full text-sm', 'data-market-next': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.market-action', 'Action'), l10n('workbench.ui.market-of', 'Of'), l10n('workbench.ui.due', 'Due'), l10n('workbench.ui.market-owner', 'Owner'), ''].map((c, i) => h('th', { key: i, className: 'py-2.5 pr-4 font-medium' }, c)))),
            h('tbody', null, b.next.map((a, i) => h('tr', { key: i, className: 'border-line-soft border-t', 'data-action': a.id },
                h('td', { className: 'py-2.5 pr-4' }, h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => open(a.path) }, a.title)),
                h('td', { className: 'py-2.5 pr-4' }, a.of),
                h('td', { className: `py-2.5 pr-4 tabular-nums ${a.late ? 'text-bad' : ''}` }, dayOf(a.due)),
                h('td', { className: 'py-2.5 pr-4' }, a.owner ?? ''),
                h('td', { className: 'py-2.5' }, fileOf(a.opportunity)?.home === 'file' ? h(GlyphButton, { glyph: Icons.Check, label: l10n('workbench.ui.market-mark-done', 'Mark this action done'), disabled: busy, onClick: done(a.path, a.id) }) : null)))))
            : h(Muted, null, l10n('workbench.ui.market-no-next-actions', 'No open action.')));

    const deadlines = h(Block, { title: l10n('workbench.ui.market-deadlines', 'Deadlines of the next 30 days, and the late ones') },
        b.deadlines.length ? h('ul', { className: 'flex flex-col gap-0.5 text-xs', 'data-market-deadlines': '' }, b.deadlines.map((d, i) => h('li', { key: i, className: d.late ? 'text-bad' : '', 'data-late': d.late ? 'yes' : 'no' },
            h('span', { className: 'tabular-nums' }, d.day), ' ', d.what === 'action' ? l10n('workbench.ui.market-action-of', '{title} ({of})', { title: d.title, of: d.of }) : d.title)))
            : h(Muted, null, l10n('workbench.ui.market-no-deadlines', 'No deadline in the next 30 days.')));

    // Open calls are no one's work yet (no stage to move, no card to open): a table of deadline, award and the matcher's fit.
    const calls = m.opportunities.filter(o => o.kind === 'open-call').sort((a, c) => (a.open === c.open ? 0 : a.open ? -1 : 1)
        || (dayOf(a.deadline) || '9999').localeCompare(dayOf(c.deadline) || '9999') || (c.fit ?? -1) - (a.fit ?? -1));
    const openCallsBlock = h(Block, { title: l10n('workbench.ui.market-open-calls', 'Open calls the faucets found') },
        calls.length ? h('table', { className: 'w-full text-sm', 'data-market-open-calls': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.market-call', 'Call'), l10n('workbench.ui.market-stage', 'Stage'), l10n('workbench.ui.due', 'Due'), l10n('workbench.ui.market-award', 'Award'), l10n('workbench.ui.market-fit', 'Fit')].map((c, i) => h('th', { key: i, className: 'py-2.5 pr-4 font-medium' }, c)))),
            h('tbody', null, calls.map(o => h('tr', { key: o.id, className: 'border-line-soft border-t', 'data-open-call': o.id, 'data-stage': o.stage },
                h('td', { className: 'py-2.5 pr-4' }, o.source ? h('a', { className: 'hover:underline', href: o.source, target: '_blank', rel: 'noreferrer' }, o.title) : o.title),
                h('td', { className: 'py-2.5 pr-4' }, o.stage),
                h('td', { className: `py-2.5 pr-4 tabular-nums ${o.deadline && dayOf(o.deadline) < view.on && o.open ? 'text-bad' : ''}` }, dayOf(o.deadline) || l10n('workbench.ui.market-rolling', 'Rolling')),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, o.value ? `${o.currency} ${Number(o.value).toLocaleString('en-US')}` : ''),
                h('td', { className: 'py-2.5 tabular-nums', 'data-fit': o.fit ?? '' }, o.fit === null || o.fit === undefined ? h('span', { className: 'text-muted' }, l10n('workbench.ui.market-not-judged', 'Not judged yet')) : String(o.fit))))))
            : h(Muted, null, l10n('workbench.ui.market-no-open-calls', 'No open call is found, or none you may read.')));
    const kinds = b.kinds.filter(k => k.kind !== 'open-call').map(k => h(Block, { key: k.kind, title: l10n('workbench.ui.market-kind-count', '{kind}: {open} open of {count}', { kind: KIND_WORDS()[k.kind] ?? k.kind, open: k.open, count: k.count }) },
        h('div', { className: 'flex gap-2 overflow-x-auto pb-1', 'data-market-kind': k.kind }, k.stages.filter(s => s.items.length || opensOf(k.kind).has(s.stage)).map(s => h('div', { key: s.stage, className: 'border-line flex min-w-44 flex-col gap-2 border-t-2 pt-2', 'data-stage': s.stage },
            h('span', { className: 'text-muted text-xs' }, `${s.stage} · ${s.items.length}`),
            s.items.map(o => h('div', { key: o.id, className: 'bg-panel flex flex-col gap-1 rounded-xl px-3 py-2 text-xs', 'data-opportunity': o.id },
                h('button', { type: 'button', className: 'text-left font-medium hover:underline', onClick: () => (o.home === 'deal' ? go('deals') : open(o.path)) }, o.title),
                o.deadline ? h('span', { className: `tabular-nums ${dayOf(o.deadline) < view.on && o.open ? 'text-bad' : 'text-muted'}` }, dayOf(o.deadline)) : null,
                o.home === 'file' ? h('select', { className: input, 'aria-label': l10n('workbench.ui.market-stage-of', 'The stage of {title}', { title: o.title }), value: o.stage, disabled: busy, 'data-field': 'stage', onChange: e => setStage(o, e.target.value) },
                    [...o.stages.open, ...o.stages.closed].map(x => h('option', { key: x, value: x }, x))) : null)))))));

    const channels = h(Block, { title: l10n('workbench.ui.market-channels', 'Channels') },
        b.channels.length ? h('table', { className: 'w-full text-sm', 'data-market-channels': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.market-channel', 'Channel'), l10n('workbench.ui.market-listings', 'Listings'), l10n('workbench.ui.market-metric', 'Metric'), l10n('workbench.ui.market-value', 'Value'), l10n('workbench.ui.market-read', 'Read'), l10n('workbench.ui.market-source', 'Source')].map((c, i) => h('th', { key: i, className: 'py-2.5 pr-4 font-medium' }, c)))),
            h('tbody', null, b.channels.flatMap(c => (c.metrics.length ? c.metrics : [null]).map((x, i) => h('tr', { key: `${c.channel}-${i}`, className: 'border-line-soft border-t', 'data-channel': c.channel, ...(x ? { 'data-metric': x.metric } : {}) },
                h('td', { className: 'py-2.5 pr-4' }, i ? '' : c.channel),
                h('td', { className: 'py-2.5 pr-4' }, i ? '' : c.listings.map(l => `${l.title} (${l.stage})`).join(', ')),
                h('td', { className: 'py-2.5 pr-4' }, x ? x.metric : h('span', { className: 'text-muted' }, l10n('workbench.ui.market-not-observed', 'Not observed yet'))),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, x ? String(x.value) : ''),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, x ? String(x.at).replace('T', ' ').slice(0, 16) : ''),
                h('td', { className: 'py-2.5' }, x?.provenance?.source ?? ''))))))
            : h(Muted, null, l10n('workbench.ui.market-no-channels', 'No listing names a channel.')));

    const addRow = h('form', { className: 'flex flex-wrap items-center gap-1', 'data-market-add': '', onSubmit: e => { e.preventDefault(); void add(); } },
        h('input', { className: input, 'aria-label': l10n('workbench.ui.market-new-title', 'The new opportunity\'s title'), placeholder: l10n('workbench.ui.market-new-placeholder', 'A collaborator, a partnership, a listing'), value: title, onChange: e => setTitle(e.target.value) }),
        h('select', { className: input, 'aria-label': l10n('workbench.ui.market-new-kind', 'Its kind'), value: kind, onChange: e => setKind(e.target.value) },
            Object.keys(OPPORTUNITY_STAGES).map(k => h('option', { key: k, value: k }, KIND_WORDS()[k]))),
        h(GlyphButton, { glyph: Icons.Plus, label: l10n('workbench.ui.market-add-opportunity', 'Add an opportunity: a new .opportunity.tsx'), disabled: busy || !title.trim(), onClick: () => void add() }));

    return h(Section, { title: l10n('workbench.ui.market', 'Market'), action: addRow },
        h('div', { 'data-market': '', className: 'flex flex-col gap-4' },
            figures, decisions, next, deadlines, openCallsBlock, ...kinds, channels,
            h(Problems, { list: [...m.problems, ...(view.pipeline?.problems ?? [])] }),
            h(Muted, null, l10n('workbench.ui.market-from', "From the company's .opportunity.tsx files, its applications/ folders and its deals; each history is the run beside its file. Approving a draft publishes nothing."))));
}
