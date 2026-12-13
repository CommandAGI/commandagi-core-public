/**
 * The market manager's one shape (docs/market-manager.md): every opportunity, whatever its home, read as one record,
 * and the records of its history.
 *
 * An opportunity has exactly one home, so nothing is written twice:
 *
 *   kind          home                                                    read by
 *   application   companies/<c>/applications/<about>/ (README, outcome)   capital.js applicationBoard → fromApplication
 *   client        a company's <Deal> (its .company.tsx)                   company-deals.js pipeline → fromDeal
 *   collaborator, partnership, listing
 *                 <name>.opportunity.tsx (.py, .rs), the SDK's            fromFile
 *   open-call     a program record of capital/<faucet>/<cycle>.json       openCalls → fromProgram
 *                 that no application folder claims yet
 *
 * Its history is the records of one run of its file: `<folder>/runs/opportunity-<stem>/streams/history@<replica>/`
 * (a thread run, no reality: operator records only, as an outreach conversation's). Every contact, draft, send,
 * reply, meeting, listing, campaign, experiment, observation and outcome is one record there, recorded with its
 * principal, and an observation carries its provenance (source, way, reader, time). Presence on a channel is a listing
 * (`kind="listing" channel="github" stage="live"`), so a channel's metrics are observations of its listing.
 *
 * Pure: no clock (the caller passes `today`), no file, no network.
 */
import { validateRun } from './streams.js';
import { APPLICATION_STATUSES, OUTCOME_STATUSES } from './capital.js';

/**
 * The workflow of each kind a `.opportunity.tsx` declares: its open stages in order, then the stages that close it. The
 * SDK's `OPPORTUNITY_STAGES` (opportunities.ts, .py, .rs) is the same table; tests/workbench/opportunities.test.mjs
 * holds them equal.
 */
export const OPPORTUNITY_STAGES = Object.freeze({
    collaborator: Object.freeze({ open: Object.freeze(['found', 'contacted', 'talking', 'working']), closed: Object.freeze(['ended', 'dropped']) }),
    partnership: Object.freeze({ open: Object.freeze(['found', 'contacted', 'negotiating', 'active']), closed: Object.freeze(['ended', 'declined', 'dropped']) }),
    listing: Object.freeze({ open: Object.freeze(['draft', 'approved', 'submitted', 'live']), closed: Object.freeze(['withdrawn', 'refused']) }),
});
/** The homes of an opportunity. */
export const HOMES = Object.freeze(['file', 'application', 'deal', 'record']);
/**
 * An open call's workflow: a program record of a capital round file (capital.js PROGRAM_STATUSES) that no application
 * folder claims yet. Once a folder names its `about`, the folder is the opportunity and the call leaves the board.
 */
export const OPEN_CALL_WORKFLOW = Object.freeze({ open: Object.freeze(['open', 'forecasted']), closed: Object.freeze(['closed']) });
/** An application's workflow: its statuses (capital.js): a draft, then what its outcome file reads. */
export const APPLICATION_WORKFLOW = Object.freeze({ open: Object.freeze(APPLICATION_STATUSES.filter(s => s !== 'awarded' && s !== 'declined')), closed: Object.freeze(OUTCOME_STATUSES.filter(s => s === 'awarded' || s === 'declined')) });
/** The stream of an opportunity's run that holds its history: operator records only, a span for each append. */
export const HISTORY_STREAM = 'history';
export const HISTORY = Object.freeze({ id: HISTORY_STREAM, dir: 'in', medium: 'records', format: 'opportunity-history' });
/** What became of an act outside the account (the `event` record after its `command`): never more than was seen. */
export const ACT_STATES = Object.freeze(['sent', 'failed', 'unknown']);
/** What a history record says happened (its `event`). */
export const MARKET_EVENTS = Object.freeze([
    'contact', 'message-drafted', 'message-sent', 'reply', 'meeting', 'listing', 'campaign', 'experiment', 'observation', 'outcome', 'stage', 'approval',
]);
/** The events that are acts outside the account: each names what it rests on (an approval, a send's own record). */
export const EXTERNAL_EVENTS = Object.freeze(['message-sent', 'listing', 'campaign']);
const PRINCIPAL = /^(?:person|agent|org|role|program):[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$/;
const DAY = /^\d{4}-\d{2}-\d{2}/;
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const text = (x, max = 2000) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const dayOf = v => (typeof v === 'string' && DAY.test(v) ? v.slice(0, 10) : null);

/** The file name of an opportunity (or experiment) without its kind and language: `Agentverse listing`. */
export const opportunityStem = path => String(path ?? '').split('/').pop().replace(/\.(?:opportunity|experiment)\.(?:[jt]sx|py|rs)$/i, '');
/** The id of an opportunity's run: `opportunity-<slug of the stem>`, a plain name the host finds without an index. */
export function opportunityRunId(path) {
    const slug = opportunityStem(path).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 52) || 'x';
    return `opportunity-${slug}`;
}
/** The folder of an opportunity's run, relative to the folder of its file. */
export const opportunityRunDir = path => `runs/${opportunityRunId(path)}`;
/** run.json of an opportunity's history: a thread of its file, no reality (no device or simulator records). */
export function opportunityRun({ path, started, title }) {
    const name = String(path ?? '').split('/').pop();
    return validateRun({ id: opportunityRunId(path), of: `../../${name}`, kind: 'thread', started, title: `${String(title || opportunityStem(path)).slice(0, 200)} · history` });
}

/**
 * What is wrong with one history record before its seq and clock are given; [] when nothing is. A record is
 * `{ t, src: 'operator', kind, event, by, … }`: `kind` is `evidence` for an observation and `event` for the rest, but
 * an act outside the account (`message-sent`, `listing`, `campaign`) is two records, as an outreach send is: its
 * `command` before the act (the approved draft, the record of the draft, the grant), then an `event` with its `state`
 * (`sent`, `failed`, `unknown`: a command with nothing after it reads as unknown, never as sent).
 */
export function marketRecordProblems(r) {
    const out = [];
    if (!isObj(r)) return ['a history record is an object'];
    if (!time(r.t)) out.push('t is the ISO time it happened');
    if (r.src !== 'operator') out.push('src is operator: a principal records it, no device or simulator');
    if (!MARKET_EVENTS.includes(r.event)) out.push(`event is one of ${MARKET_EVENTS.join(', ')}`);
    if (!PRINCIPAL.test(String(r.by ?? ''))) out.push('by is the principal that recorded it');
    const kinds = r.event === 'observation' ? ['evidence'] : EXTERNAL_EVENTS.includes(r.event) ? ['command', 'event'] : ['event'];
    if (!kinds.includes(r.kind)) out.push(`kind is ${kinds.join(' or ')} for a ${r.event} record`);
    if (r.note !== undefined && !text(r.note)) out.push('note is a text');
    if (r.ref !== undefined && !text(r.ref)) out.push('ref is a ref or an address');
    if (r.event === 'observation') {
        if (!isObj(r.values) || !Object.keys(r.values).length || !Object.values(r.values).every(v => Number.isFinite(v))) out.push('an observation has values: { <metric>: <number> }');
        const p = r.provenance;
        if (!isObj(p) || !text(p.source) || !text(p.way) || !text(p.reader) || !time(p.at)) out.push('an observation has its provenance: { source, way, reader, at }');
    }
    if ((r.event === 'message-drafted' || r.event === 'approval') && !text(r.draft, 64)) out.push(`a ${r.event} record names its draft (the <draft id> of the opportunity)`);
    if (r.event === 'approval' && !String(r.by ?? '').match(/^(?:person|agent|org):/)) out.push('an approval is by a person, an agent or an org, never by a program');
    // An act outside the account rests on its approval and on the record of the act itself (a send's command, a receipt).
    if (EXTERNAL_EVENTS.includes(r.event) && (!text(r.draft, 64) || !text(r.ref))) out.push(`a ${r.event} record names the approved draft it published (draft) and the record of the act (ref)`);
    if (EXTERNAL_EVENTS.includes(r.event) && r.kind === 'command' && !text(r.grant, 200)) out.push(`a ${r.event} command names the grant it acts under`);
    if (EXTERNAL_EVENTS.includes(r.event) && r.kind === 'event' && !ACT_STATES.includes(r.state)) out.push(`a ${r.event} event says what became of it (state: ${ACT_STATES.join(', ')})`);
    if (r.event === 'stage' && (!text(r.to, 64) || (r.from !== undefined && !text(r.from, 64)))) out.push('a stage record names the stage it went to (to), and may name where from');
    if (r.event === 'outcome' && !['won', 'lost', 'awarded', 'declined', 'ended', 'withdrawn', 'refused', 'dropped', 'success', 'failure'].includes(r.outcome)) out.push('an outcome record names its outcome');
    return out;
}
/** One history record as it is appended (no seq or clock: the strand gives them), or a throw with every problem. */
export function marketRecord(fields) {
    const r = { src: 'operator', kind: fields?.event === 'observation' ? 'evidence' : 'event', ...fields };
    if (r.kind === undefined) delete r.kind;
    const problems = marketRecordProblems(r);
    if (problems.length) throw Object.assign(Error(problems.join('; ')), { problems });
    return r;
}

/** The history in time order (the strands' merge already orders it; this keeps a reader's copy stable). */
export const historyOf = records => [...(records ?? [])].filter(r => MARKET_EVENTS.includes(r?.event)).sort((a, b) => (a.hlc && b.hlc ? (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0) : Date.parse(a.t) - Date.parse(b.t)));
/** The newest value of each metric the history observed: [{ metric, value, at, provenance }] by metric name. */
export function metricsOf(records) {
    const by = new Map();
    for (const r of historyOf(records)) {
        if (r.event !== 'observation') continue;
        for (const [metric, value] of Object.entries(r.values ?? {})) by.set(metric, { metric, value, at: r.provenance?.at ?? r.t, provenance: r.provenance, t: r.t });
    }
    return [...by.values()].sort((a, b) => a.metric.localeCompare(b.metric));
}
/** The last touch of each kind the history holds: when it was last contacted, met, answered. */
export function lastTouchOf(records) {
    const touches = historyOf(records).filter(r => ['contact', 'message-sent', 'reply', 'meeting'].includes(r.event));
    return touches.length ? touches.at(-1) : null;
}

const workflow = (stages, stage) => ({ stages, open: stages.open.includes(stage) });

/** An opportunity of a `.opportunity.tsx`: `doc` the document the SDK declared from it. */
export function fromFile({ path, doc }) {
    const stages = OPPORTUNITY_STAGES[doc.kind];
    return {
        id: path, home: 'file', path, kind: doc.kind, title: doc.title, stage: doc.stage, ...workflow(stages, doc.stage),
        status: doc.status ?? (stages.closed.includes(doc.stage) ? 'closed' : 'open'),
        source: doc.source ?? null, deadline: doc.deadline ?? null, value: doc.value ?? null, currency: doc.currency ?? null,
        eligibility: doc.eligibility ?? null, folder: doc.folder ?? null, owner: doc.owner ?? null, counterparty: doc.counterparty ?? null,
        channel: doc.channel ?? null, handle: doc.handle ?? null, about: doc.about ?? null,
        contacts: doc.contacts ?? [], actions: doc.actions ?? [], evidence: doc.evidence ?? [], moves: doc.moves ?? [], drafts: doc.drafts ?? [],
    };
}
/** A folder's eligibility finding (capital.js `FINDINGS`) as an opportunity's `eligibility`. */
const FINDING_ELIGIBILITY = Object.freeze({ eligible: 'eligible', 'eligible only with a partner': 'eligible-with-partner', 'not eligible': 'not-eligible', unknown: 'unknown' });
/**
 * An opportunity of an application folder: one row of `applicationBoard` (capital.js). Its stage is its status, its
 * deadline the round's close day or the next owner step's, its next action that step (the owner's alone, docs/capital.md
 * § applications), its eligibility the README's finding; the round's fields stay in the README.
 */
export function fromApplication(row) {
    const blocked = Array.isArray(row.blockedBy) && row.blockedBy.length;
    return {
        id: row.folder, home: 'application', path: `${row.folder}/README.md`, kind: 'application', title: row.program ?? row.about ?? row.folder,
        stage: row.status, ...workflow(APPLICATION_WORKFLOW, row.status), status: blocked ? 'blocked' : 'open',
        source: row.about ?? null, deadline: row.closes ?? null, value: null, currency: null, eligibility: FINDING_ELIGIBILITY[row.finding] ?? (blocked ? 'unknown' : null),
        folder: row.folder, owner: 'role:owner', counterparty: null, channel: null, about: null, fit: row.fit ?? null, rank: row.rank ?? null,
        contacts: [], evidence: [], moves: [], drafts: [],
        actions: row.next ? [{ id: 'next-owner-step', title: row.next.title, due: row.next.due, owner: 'role:owner', decision: true, path: row.next.path }] : [],
    };
}
/**
 * An opportunity of an open call: one program record (`founder-program`) of a capital round file `file`. Its stage is
 * the record's status, `closed` once its close day is before `today`; its deadline the close day; its value the award
 * in US dollars when the page states one. Nothing here judges fit: the matcher does (docs/capital.md § open calls).
 */
export function fromProgram(record, { file, today, fit = null }) {
    const d = record.data ?? {};
    const day = dayOf(today);
    const passed = !!(dayOf(d.closes) && day && dayOf(d.closes) < day);
    const stage = passed ? 'closed' : OPEN_CALL_WORKFLOW.open.includes(d.status) || d.status === 'closed' ? d.status : 'open';
    const usd = Number.isFinite(d.award?.usd) && d.award.usd > 0 ? String(d.award.usd) : null;
    return {
        id: `${file}#${record.about}`, home: 'record', path: file, kind: 'open-call', title: d.name ?? record.title ?? record.about,
        stage, ...workflow(OPEN_CALL_WORKFLOW, stage), status: stage === 'closed' ? 'closed' : stage === 'forecasted' ? 'waiting' : 'open',
        source: d.url ?? null, deadline: d.closes ?? null, value: usd, currency: usd ? 'USD' : null, eligibility: null,
        folder: null, owner: null, counterparty: null, channel: null, about: record.about, program: d.kind ?? null, fit,
        contacts: [], actions: [], evidence: [{ id: 'read', fact: record.title ?? record.about, source: record.provenance?.url ?? d.url, way: record.provenance?.via ?? null, by: record.provenance?.reader ?? null, at: record.provenance?.fetchedAt ?? null }],
        moves: [], drafts: [],
    };
}
/**
 * The open calls of capital round files (`rounds`: [{ file, round }]), each program record once, less the ones an
 * application folder already claims (`claimed`: the `about`s its README names). `fits` maps a call's `about` to the
 * whole number the private open-call matcher judged (capital/open-call-matcher/<cycle>.json). → opportunities of kind `open-call`.
 */
export function openCalls(rounds, { today, claimed = new Set(), fits = new Map() } = {}) {
    const out = [];
    for (const { file, round } of rounds) {
        for (const r of round?.records ?? []) if (r?.class === 'founder-program' && !claimed.has(r.about)) out.push(fromProgram(r, { file, today, fit: fits.get(r.about) ?? null }));
    }
    return out;
}
/** An opportunity of a company's `<Deal>`: one row of `pipeline(company).deals` (company-deals.js). */
export function fromDeal(row, { file, stages }) {
    return {
        id: `${file}#deal:${row.id}`, home: 'deal', path: file, deal: row.id, kind: 'client', title: row.title, stage: row.stage,
        stages: { open: stages.open.map(s => s.id), closed: ['won', 'lost'] }, open: row.open, status: row.open ? (row.late ? 'blocked' : 'open') : 'closed',
        source: row.source ?? null, deadline: row.expected ?? null, value: row.value ?? null, currency: row.currency ?? null, eligibility: null,
        folder: null, owner: row.owner ?? null, counterparty: row.counterparty?.name ?? row.counterparty?.ref ?? null, channel: null, about: row.note ?? null,
        contacts: row.counterparty?.ref ? [{ ref: row.counterparty.ref }] : [], actions: [], evidence: [],
        moves: (row.moves ?? []).map(m => ({ from: m.from, to: m.to, at: m.at, by: m.by })), drafts: [],
    };
}

/**
 * The market manager's board from every opportunity and their histories (`histories`: Map(id → records)):
 *  - `kinds`: each kind with its stages in workflow order and the opportunities in each (open stages, then closed;
 *    applications by `rankApplications`' rank, the rest by deadline);
 *  - `next`: the open actions of the open opportunities, the one due first first (an action with no due day last);
 *  - `deadlines`: the open opportunities' deadlines and their actions' due days from today to `horizonDays` ahead,
 *    and every one already past (late);
 *  - `decisions`: what waits for its owner: an action marked `decision`, and a draft no principal approved yet;
 *  - `channels`: each channel's listings and the newest value of each metric their histories observed.
 */
export function marketBoard(opportunities, { today, horizonDays = 30, histories = new Map() } = {}) {
    const day = dayOf(today) ?? '0000-00-00';
    const until = new Date(Date.parse(`${day}T00:00:00Z`) + horizonDays * 86_400_000).toISOString().slice(0, 10);
    const order = ['open-call', 'application', 'client', 'collaborator', 'partnership', 'listing'];
    const byKind = new Map();
    for (const o of opportunities) {
        if (!byKind.has(o.kind)) byKind.set(o.kind, { kind: o.kind, stages: [...o.stages.open, ...o.stages.closed], items: [] });
        const k = byKind.get(o.kind);
        for (const s of [...o.stages.open, ...o.stages.closed]) if (!k.stages.includes(s)) k.stages.push(s);
        k.items.push(o);
    }
    const kinds = [...byKind.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map(k => ({
        kind: k.kind, count: k.items.length, open: k.items.filter(o => o.open).length,
        stages: k.stages.map(stage => ({ stage, items: k.items.filter(o => o.stage === stage).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || (a.deadline ?? '￿').localeCompare(b.deadline ?? '￿') || a.title.localeCompare(b.title)) })),
    }));
    const live = opportunities.filter(o => o.open);
    const next = live.flatMap(o => o.actions.filter(a => !a.done).map(a => ({ ...a, opportunity: o.id, title: a.title, of: o.title, path: a.path ?? o.path, late: !!(dayOf(a.due) && dayOf(a.due) < day) })))
        .sort((a, b) => (dayOf(a.due) ?? '￿').localeCompare(dayOf(b.due) ?? '￿') || a.of.localeCompare(b.of));
    const deadlines = [
        ...live.filter(o => dayOf(o.deadline)).map(o => ({ day: dayOf(o.deadline), what: 'deadline', title: o.title, opportunity: o.id, path: o.path })),
        ...next.filter(a => dayOf(a.due)).map(a => ({ day: dayOf(a.due), what: 'action', title: a.title, of: a.of, opportunity: a.opportunity, path: a.path })),
    ].filter(d => d.day <= until).map(d => ({ ...d, late: d.day < day })).sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
    const decisions = [
        ...next.filter(a => a.decision).map(a => ({ what: 'decision', title: a.title, of: a.of, owner: a.owner ?? null, due: a.due ?? null, opportunity: a.opportunity, path: a.path })),
        ...live.flatMap(o => o.drafts.filter(d => !d.approvedBy).map(d => ({ what: 'approval', title: d.subject ?? d.id, draft: d.id, channel: d.channel ?? o.channel, of: o.title, owner: o.owner, opportunity: o.id, path: o.path }))),
    ];
    const channels = new Map();
    for (const o of opportunities.filter(x => x.kind === 'listing' && x.channel)) {
        if (!channels.has(o.channel)) channels.set(o.channel, { channel: o.channel, listings: [], metrics: [] });
        const c = channels.get(o.channel);
        c.listings.push({ title: o.title, stage: o.stage, opportunity: o.id, path: o.path });
        for (const m of metricsOf(histories.get(o.id))) {
            const held = c.metrics.findIndex(x => x.metric === m.metric);
            if (held < 0) c.metrics.push({ ...m, opportunity: o.id });
            else if (Date.parse(m.at) > Date.parse(c.metrics[held].at)) c.metrics[held] = { ...m, opportunity: o.id };
        }
    }
    return {
        kinds, next, deadlines, decisions, channels: [...channels.values()].sort((a, b) => a.channel.localeCompare(b.channel)),
        counts: { all: opportunities.length, open: live.length, next: next.length, late: next.filter(a => a.late).length + live.filter(o => dayOf(o.deadline) && dayOf(o.deadline) < day).length, decisions: decisions.length },
    };
}
