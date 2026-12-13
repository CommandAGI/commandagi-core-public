/**
 * First-Class Contact/Actor & Event Graph + Institutional Situation Posture Q-Function
 * & Optimal Trajectory Planner surface for `.contacts.json`, `.relationships.json`, and `.actors.json`.
 *
 * Three views:
 *   1. Contacts & actors — searchable directory with kind, affiliations, capabilities unlocked,
 *      empirical trust & sample count, observed momentum, and categorical data scope badge.
 *   2. Event ledger — direct interactions & observed external actor events, SHA-256 hash-chain
 *      verification badge, and 1-click "Record event".
 *   3. Q-function & optimal trajectory — choose target capability or target actor, adjust budget,
 *      lead-time, and Bellman weights to rank next hops by Q(s, a) and plan optimal multi-hop trajectories.
 *
 * The actors view also shows one actor's contact channels: each channel's posterior, the actor's opt-out, and
 * `selectNextChannel`'s answer at the document's `asOf`. An `events.jsonl` beside the file is read (never written)
 * and its events join the document's for the graph.
 *
 * An objectives document (`objectives.json`, docs/objectives.md) opens here too, as one read-only table in place of
 * the three views: the document is state that programs keep, so this view never writes it.
 */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { CAPABILITY_NODES } from '../../../domain/world/institutional-capability-graph.js';
import {
    DATA_SCOPES,
    ACTOR_EVENT_KINDS,
    DIRECT_EVENT_KINDS,
    EVENT_DIRECTIONS,
    EVENT_OUTCOMES,
    parseRelationshipWorkspace,
    recordActorEvent,
    verifyActorEventLedger,
    buildInstitutionalSituationGraph,
    rankNextHops,
    planOptimalTrajectory,
    selectNextChannel,
    parseActorEventsJsonl,
    CONTACT_CHANNELS,
    URGENCIES,
} from '../../../domain/world/relationship-graph.js';
import { validateObjectivesDocument, deriveObjectives, evaluateObjectiveStalls } from '../../../domain/world/objectives.js';

const decode = bytes => new TextDecoder().decode(bytes);
const encode = text => new TextEncoder().encode(text);
const fmtPct = v => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : '—');
const fmtNum = v => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 3 }) : '—');
const fmtUsd = v => (typeof v === 'number' && Number.isFinite(v) ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}` : '—');
const DIRECT_SET = new Set(DIRECT_EVENT_KINDS);

const section = (key, title, ...children) => h('section', { class: 'tp-section', 'data-rg-section': key }, h('h3', {}, title), ...children);
const facts = entries => h('dl', { class: 'ds-facts' }, entries.flatMap(([label, value]) => [
    h('dt', {}, label),
    h('dd', { style: { overflowWrap: 'anywhere' } }, value === null || value === undefined || value === '' ? '—' : String(value)),
]));

function dataTable(headers, rows, attrs = {}) {
    return h('table', { class: 'tp-table', ...attrs },
        h('thead', {}, h('tr', {}, headers.map(col => h('th', {}, col)))),
        h('tbody', {}, rows.map(r => h('tr', r.attrs ?? {}, r.cells.map(c => h('td', {}, c))))),
    );
}

function scopeLabel(scope) {
    if (scope === 'org_private') return l10n('workbench.ui.relgraph-scope-org-private', 'Org private');
    if (scope === 'public_and_platform') return l10n('workbench.ui.relgraph-scope-public-platform', 'Public and platform');
    if (scope === 'benchmark_opt_in') return l10n('workbench.ui.relgraph-scope-benchmark-opt-in', 'Benchmark opt-in');
    return String(scope ?? '—');
}

function scopeBadge(scope) {
    return h('span', { class: 'tp-badge', 'data-rg-scope': scope ?? '' }, scopeLabel(scope));
}

const badge = (text, attrs = {}) => h('span', { class: 'tp-badge', ...attrs }, text);
const lines = (...parts) => h('div', {}, parts.filter(Boolean).map(part => h('div', {}, part)));
const dirOf = path => String(path ?? '').split('/').slice(0, -1).join('/');
const IS_OBJECTIVES_FILE = path => /(^|\/)objectives\.json$/i.test(String(path ?? ''));

function fmtTime(value) {
    const ms = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return '—';
    return l10n('workbench.ui.relgraph-time-utc', '{time} UTC', { time: new Date(ms).toISOString().slice(0, 16).replace('T', ' ') });
}

function channelLabel(channel) {
    if (channel === 'voice_call') return l10n('workbench.ui.relgraph-channel-voice-call', 'Phone call');
    if (channel === 'sms') return l10n('workbench.ui.relgraph-channel-sms', 'Text message');
    if (channel === 'in_app') return l10n('workbench.ui.relgraph-channel-in-app', 'In the app');
    if (channel === 'slack') return l10n('workbench.ui.relgraph-channel-slack', 'Slack message');
    if (channel === 'x_dm') return l10n('workbench.ui.relgraph-channel-x-dm', 'X direct message');
    if (channel === 'email') return l10n('workbench.ui.relgraph-channel-email', 'Email message');
    if (channel === 'postal') return l10n('workbench.ui.relgraph-channel-postal', 'Postal mail');
    return channel ? String(channel) : '—';
}

function outcomeKindLabel(kind) {
    if (kind === 'answered') return l10n('workbench.ui.relgraph-outcome-answered', 'Answered the call');
    if (kind === 'replied_fast') return l10n('workbench.ui.relgraph-outcome-replied-fast', 'Replied fast');
    if (kind === 'voicemail') return l10n('workbench.ui.relgraph-outcome-voicemail', 'Went to voicemail');
    if (kind === 'snoozed') return l10n('workbench.ui.relgraph-outcome-snoozed', 'Put off for later');
    if (kind === 'no_answer') return l10n('workbench.ui.relgraph-outcome-no-answer', 'No answer');
    if (kind === 'ignored') return l10n('workbench.ui.relgraph-outcome-ignored', 'Not answered in time');
    if (kind === 'opted_out') return l10n('workbench.ui.relgraph-outcome-opted-out', 'Opted out');
    if (kind === 'opted_in') return l10n('workbench.ui.relgraph-outcome-opted-in', 'Opted in again');
    return kind ? String(kind) : '—';
}

function urgencyLabel(urgency) {
    if (urgency === 'low') return l10n('workbench.ui.relgraph-urgency-low', 'Low urgency');
    if (urgency === 'high') return l10n('workbench.ui.relgraph-urgency-high', 'High urgency');
    return l10n('workbench.ui.relgraph-urgency-normal', 'Normal urgency');
}

/** One reason of the selector's answer (`ChannelReason`, by its `code`) as a sentence. */
function reasonWords(reason) {
    const channel = channelLabel(reason.channel);
    switch (reason.code) {
        case 'selected':
            return l10n('workbench.ui.relgraph-reason-selected', '{channel} has the highest score of the channels that can be used now.', { channel });
        case 'demoted':
            return l10n('workbench.ui.relgraph-reason-demoted', '{channel} counts for less after {count, plural, one {# failure} other {# failures}} in a row.', { channel, count: reason.consecutiveFailures });
        case 'quiet_hours':
            return l10n('workbench.ui.relgraph-reason-quiet-hours', '{channel} is held by quiet hours ({zone}) until {time}.', { channel, zone: reason.timeZone, time: fmtTime(reason.until) });
        case 'cap_reached':
            return reason.until
                ? l10n('workbench.ui.relgraph-reason-cap-reached', '{channel} reached its limit ({max} in {hours} hours) and is available again at {time}.', { channel, max: reason.max, hours: reason.perHours, time: fmtTime(reason.until) })
                : l10n('workbench.ui.relgraph-reason-cap-zero', '{channel} has a limit of zero and is never used.', { channel });
        case 'no_eligible_channel':
            return reason.nextEligibleAt
                ? l10n('workbench.ui.relgraph-reason-none-until', 'No channel can be used now. The first is available again at {time}.', { time: fmtTime(reason.nextEligibleAt) })
                : l10n('workbench.ui.relgraph-reason-none', 'No channel can be used now.');
        case 'do_not_contact':
            return l10n('workbench.ui.relgraph-reason-do-not-contact', 'This actor is marked do not contact.');
        case 'opted_out':
            if (reason.closes) return l10n('workbench.ui.relgraph-reason-opt-out-closes', '{channel} is closed by an opt-out.', { channel: channelLabel(reason.closes) });
            return reason.channel
                ? l10n('workbench.ui.relgraph-reason-opted-out-on', 'This actor opted out at {time} ({channel}).', { time: fmtTime(reason.at), channel })
                : l10n('workbench.ui.relgraph-reason-opted-out', 'This actor opted out at {time}.', { time: fmtTime(reason.at) });
        case 'unknown_actor':
            return l10n('workbench.ui.relgraph-reason-unknown-actor', 'The graph does not hold this actor in the selected data scopes.');
        default:
            return String(reason.code ?? '—');
    }
}

function roleLabel(role) {
    if (role === 'founder') return l10n('workbench.ui.objectives-role-founder', 'The founder');
    if (role === 'buyer') return l10n('workbench.ui.objectives-role-buyer', 'A buyer');
    if (role === 'investor') return l10n('workbench.ui.objectives-role-investor', 'An investor');
    if (role === 'partner') return l10n('workbench.ui.objectives-role-partner', 'A partner');
    if (role === 'advisor') return l10n('workbench.ui.objectives-role-advisor', 'An advisor');
    if (role === 'supplier') return l10n('workbench.ui.objectives-role-supplier', 'A supplier');
    if (role === 'regulator') return l10n('workbench.ui.objectives-role-regulator', 'A regulator');
    if (role === 'agent') return l10n('workbench.ui.objectives-role-agent', 'An agent');
    return role ? String(role) : '—';
}

function objectiveProgressCell(o) {
    const p = o.progress;
    const state = o.status === 'dropped'
        ? badge(l10n('workbench.ui.objectives-dropped', 'Dropped'), { 'data-obj-state': 'dropped' })
        : p.met ? badge(l10n('workbench.ui.objectives-met', 'Met'), { 'data-obj-state': 'met' }) : null;
    if (p.kind === 'semantic') {
        const who = p.waitingOn ? roleLabel(p.waitingOn) : null;
        return lines(
            state,
            !who
                ? l10n('workbench.ui.objectives-waits-on-nobody', 'Waits on nobody')
                : p.waitingHours === null
                    ? l10n('workbench.ui.objectives-waits-on', 'Waits on: {who}', { who })
                    : l10n('workbench.ui.objectives-waits-on-for', 'Waits on: {who}, for {hours} hours', { who, hours: fmtNum(p.waitingHours) }),
        );
    }
    return lines(
        state,
        o.unit
            ? l10n('workbench.ui.objectives-current-of-target-unit', '{current} of {target} {unit}', { current: fmtNum(o.current), target: fmtNum(o.target), unit: o.unit })
            : l10n('workbench.ui.objectives-current-of-target', '{current} of {target}', { current: fmtNum(o.current), target: fmtNum(o.target) }),
        l10n('workbench.ui.objectives-share-reached', '{share} of the way', { share: fmtPct(p.fraction) }),
    );
}

function objectivePaceCell(o) {
    const p = o.progress;
    if (p.kind !== 'quantified') return '—';
    if (p.daysLeft === null) return l10n('workbench.ui.objectives-no-deadline', 'No deadline');
    const track = p.met || p.onTrack === null
        ? null
        : p.onTrack
            ? badge(l10n('workbench.ui.objectives-on-track', 'On track'), { 'data-obj-track': 'on' })
            : badge(l10n('workbench.ui.objectives-behind', 'Behind its pace'), { 'data-obj-track': 'behind' });
    return lines(
        l10n('workbench.ui.objectives-deadline', 'Deadline: {time}', { time: /^\d{4}-\d{2}-\d{2}$/.test(o.deadline) ? o.deadline : fmtTime(o.deadline) }),
        p.overdue ? badge(l10n('workbench.ui.objectives-overdue', 'Overdue'), { 'data-obj-overdue': '' }) : null,
        p.daysLeft < 0
            ? l10n('workbench.ui.objectives-days-past', 'The deadline passed {days} days ago', { days: fmtNum(Math.round(-p.daysLeft * 10) / 10) })
            // A day that has begun counts whole, as the required pace counts it (docs/objectives.md § progress and pace).
            : l10n('workbench.ui.objectives-days-left', '{days, plural, one {# day} other {# days}} left', { days: Math.max(1, Math.ceil(p.daysLeft)) }),
        p.requiredDailyPace === null
            ? null
            : o.unit
                ? l10n('workbench.ui.objectives-required-pace-unit', 'Needs {pace} {unit} a day', { pace: fmtNum(p.requiredDailyPace), unit: o.unit })
                : l10n('workbench.ui.objectives-required-pace', 'Needs {pace} a day', { pace: fmtNum(p.requiredDailyPace) }),
        track,
    );
}

function objectiveMovementCell(o, stalls) {
    if (stalls.length) {
        return lines(...stalls.map(record => badge(
            record.data.reason === 'deadline_passed'
                ? l10n('workbench.ui.objectives-stalled-deadline-passed', 'Stalled: the deadline passed {hours} hours ago', { hours: fmtNum(record.data.hours) })
                : l10n('workbench.ui.objectives-stalled-no-movement', 'Stalled: no movement for {hours} hours', { hours: fmtNum(record.data.hours) }),
            { 'data-obj-stall': record.data.reason },
        )));
    }
    if (o.status === 'dropped') return l10n('workbench.ui.objectives-dropped', 'Dropped');
    if (o.progress.met) return l10n('workbench.ui.objectives-met', 'Met');
    return l10n('workbench.ui.objectives-moving', 'Not stalled');
}

/**
 * The objectives view: every objective of the document with its progress and its stalls at `now`. `now` is the
 * view's one reading of the clock, because the module reads none (docs/objectives.md § the view).
 */
function drawObjectives(root, text, now, openAsText) {
    const invalid = (errors) => {
        root.dataset.state = 'invalid';
        root.replaceChildren(
            h('h2', {}, l10n('workbench.ui.objectives-invalid', 'Objectives document needs attention')),
            notice(l10n('workbench.ui.objectives-invalid-detail', 'This file is not a valid objectives document. Nothing of it is shown until these are corrected:'), 'error'),
            h('ul', { 'data-obj-errors': '' }, errors.map(error => h('li', { 'data-obj-error': '' }, error))),
            openAsText(),
        );
    };
    let document_;
    try {
        document_ = JSON.parse(text);
    } catch (err) {
        invalid([err instanceof Error ? err.message : String(err)]);
        return;
    }
    const check = validateObjectivesDocument(document_);
    if (!check.valid) {
        invalid(check.errors);
        return;
    }
    const objectives = deriveObjectives(document_, now);
    const stallsOf = new Map();
    // No events: the view reports what the document itself says (no_movement, deadline_passed).
    for (const record of evaluateObjectiveStalls(document_, [], now)) {
        if (record.class !== 'objective.stalled') continue;
        stallsOf.set(record.data.objectiveId, [...(stallsOf.get(record.data.objectiveId) ?? []), record]);
    }
    root.dataset.state = 'ready';
    root.replaceChildren(
        h('header', {}, h('h2', { 'data-obj-title': '' }, l10n('workbench.ui.objectives-title', 'Objectives'))),
        h('p', { class: 'muted', 'data-obj-now': new Date(now).toISOString() }, l10n('workbench.ui.objectives-read-at', 'Progress and stalls as of {time}. This view shows the document and does not change it.', { time: fmtTime(now) })),
        section(l10n('workbench.ui.objectives', 'Objectives'), l10n('workbench.ui.objectives-heading', 'What the business is trying to reach'),
            objectives.length
                ? dataTable([
                    l10n('workbench.ui.objectives-col-objective', 'Objective'),
                    l10n('workbench.ui.objectives-col-kind', 'Kind'),
                    l10n('workbench.ui.objectives-col-progress', 'Progress'),
                    l10n('workbench.ui.objectives-col-pace', 'Deadline and pace'),
                    l10n('workbench.ui.objectives-col-blocker', 'Blocked by'),
                    l10n('workbench.ui.objectives-col-movement', 'Movement'),
                ], objectives.map(o => {
                    const stalls = stallsOf.get(o.id) ?? [];
                    return {
                        attrs: { 'data-obj-row': o.id, 'data-obj-kind': o.kind, 'data-obj-stalled': stalls.map(r => r.data.reason).join(' ') },
                        cells: [
                            h('div', {}, [
                                h('strong', {}, o.title),
                                o.statement ? h('div', {}, o.statement) : null,
                                h('div', { class: 'muted' }, o.id),
                            ].filter(Boolean)),
                            badge(o.kind === 'quantified'
                                ? l10n('workbench.ui.objectives-kind-quantified', 'A number to reach')
                                : l10n('workbench.ui.objectives-kind-semantic', 'A statement to make true')),
                            objectiveProgressCell(o),
                            objectivePaceCell(o),
                            roleLabel(o.blocker),
                            objectiveMovementCell(o, stalls),
                        ],
                    };
                }), { 'data-obj-table': '' })
                : h('p', { class: 'muted' }, l10n('workbench.ui.objectives-none', 'This document holds no objectives yet.'))),
    );
}

export function mountRelationshipGraph(container, file, ctx = {}) {
    const root = h('div', { class: 'ev-flow tp-plan ds-view', 'data-rg-view': '', style: { overflowWrap: 'anywhere' } });
    container.append(root);

    let stopped = false;
    let readGeneration = 0;
    let activeTab = ctx.state?.tab ?? 'actors';
    let currentDoc = null;
    let currentGraph = null;
    let ledgerCheck = null;
    // The view's one reading of the clock: the pure modules read none, so every "now" they get is shown.
    const openedAt = Date.now();
    const filePath = () => ctx.path ?? file.path ?? file.name ?? '';

    // The actor ledger beside the file (`events.jsonl`): read, never written.
    let siblingEvents = [];
    let siblingProblems = [];
    let siblingFound = false;

    // Channels of one actor
    let channelsActorId = '';
    let urgency = 'normal';

    // Contacts & actors filter state
    let searchQuery = '';
    let activeScopes = new Set(DATA_SCOPES);

    // Event ledger quick-record form state
    let evActorId = '';
    let evTargetActorId = '';
    let evKind = 'meeting_held';
    let evDirection = 'mutual';
    let evOutcome = 'succeeded';
    let evSummary = '';
    let evCostUsd = '0';
    let evLatencyHours = '4';
    let evUnlocksCap = '';
    let evScope = 'org_private';

    // Q-function & trajectory planner state
    let targetMode = 'capability'; // 'capability' | 'actor'
    let targetCapability = '';
    let targetActorId = '';
    let reachedActors = new Set();
    let currentCapabilities = new Set();
    let budgetUsdStr = '5000';
    let maxLeadTimeHoursStr = '240';
    let costWeightStr = '0.01';
    let timeWeightStr = '0.005';
    let gammaStr = '0.9';
    let maxHopsStr = '5';

    const editRaw = () => (ctx.writable && ctx.openWith
        ? button(l10n('workbench.ui.relgraph-edit-raw', 'Edit workspace file'), () => ctx.openWith('text'), { class: 'quiet', 'data-rg-edit': '' })
        : null);

    function graphEvents() {
        const own = new Set(currentDoc.events.map(ev => ev.id));
        return [...currentDoc.events, ...siblingEvents.filter(ev => !own.has(ev.id))];
    }

    function rebuildGraph() {
        if (!currentDoc) return;
        const selectedScopes = DATA_SCOPES.filter(s => activeScopes.has(s));
        currentGraph = buildInstitutionalSituationGraph(currentDoc.actors, graphEvents(), {
            capabilityGraph: CAPABILITY_NODES,
            allowedScopes: selectedScopes,
            asOf: currentDoc.asOf,
        });
    }

    async function readSiblingLedger(generation) {
        const read = ctx.source?.read;
        if (typeof read !== 'function') return;
        const dir = dirOf(filePath());
        const target = dir ? `${dir}/events.jsonl` : 'events.jsonl';
        let found = null;
        try {
            // An absent ledger is the usual case: where the source can say so, it is not read into an error.
            if (typeof ctx.source.exists !== 'function' || await ctx.source.exists(target).catch(() => true)) {
                found = await ctx.source.read(target);
            }
        } catch {
            found = null;
        }
        if (stopped || generation !== readGeneration || !currentDoc) return;
        const parsed = found?.bytes ? parseActorEventsJsonl(decode(found.bytes)) : { events: [], problems: [] };
        siblingFound = !!found?.bytes;
        siblingEvents = parsed.events;
        siblingProblems = parsed.problems;
        if (!siblingFound) return;
        rebuildGraph();
        render();
    }

    /** The time the selector is asked about: the document's `asOf`, else its newest event, else when the view opened. */
    function selectorTime() {
        if (currentDoc.asOf) return { at: currentDoc.asOf, from: l10n('workbench.ui.relgraph-time-from-as-of', 'The time the document gives') };
        const newest = Math.max(...currentGraph.events.map(ev => Date.parse(ev.t)).filter(Number.isFinite), -Infinity);
        if (Number.isFinite(newest)) return { at: new Date(newest).toISOString(), from: l10n('workbench.ui.relgraph-time-from-newest-event', 'The time of the newest event') };
        return { at: new Date(openedAt).toISOString(), from: l10n('workbench.ui.relgraph-time-from-opened', 'The time this view opened') };
    }

    function renderChannels(actor) {
        const g = currentGraph;
        const when = selectorTime();
        const answer = selectNextChannel(g, actor.id, { now: when.at, urgency });
        const posteriors = g.channelPosteriors?.[actor.id] ?? {};
        // A suppressed actor has no candidates: its channels are then the ones its events name.
        const rows = answer.candidates.length
            ? answer.candidates
            : CONTACT_CHANNELS.filter(channel => posteriors[channel]).map(channel => ({ ...posteriors[channel], eligible: false, availableAt: null, reasons: [] }));
        const reopened = actor.reopenedChannels ?? [];
        const optedIn = actor.optedIn ?? null;
        const stateOf = row => {
            if (answer.channel === row.channel) return badge(l10n('workbench.ui.relgraph-channel-chosen', 'Chosen'), { 'data-rg-channel-state': 'chosen' });
            if (row.eligible) return l10n('workbench.ui.relgraph-channel-usable', 'Can be used');
            if (row.availableAt) return l10n('workbench.ui.relgraph-channel-held-until', 'Held until {time}', { time: fmtTime(row.availableAt) });
            return l10n('workbench.ui.relgraph-channel-closed', 'Closed');
        };
        const outcome = !answer.channel && !answer.reasons.length
            ? [l10n('workbench.ui.relgraph-reason-none', 'No channel can be used now.')]
            // Each channel's own reasons are in its row; the answer's line says the choice, or why there is none.
            : answer.reasons.filter(r => !rows.some(row => row.reasons.includes(r))).map(reasonWords);

        return section(l10n('workbench.ui.actor-channels', 'Actor-channels'), l10n('workbench.ui.relgraph-channels-heading', 'Channels to reach {name}', { name: actor.displayName }),
            h('div', { class: 'tp-row', 'data-rg-urgencies': '' }, URGENCIES.map(level =>
                button(urgencyLabel(level), () => { urgency = level; render(); }, { class: urgency === level ? 'primary' : 'quiet', 'data-rg-urgency': level, 'aria-pressed': String(urgency === level) }),
            )),
            h('dl', { class: 'ds-facts', 'data-rg-channel-answer': answer.channel ?? '', 'data-rg-channel-suppressed': String(answer.suppressed), 'data-rg-channel-now': answer.now }, [
                [l10n('workbench.ui.relgraph-channel-next', 'Channel to use next'), answer.channel ? channelLabel(answer.channel) : l10n('workbench.ui.relgraph-none', 'None')],
                [l10n('workbench.ui.relgraph-channel-why', 'Why'), h('div', { 'data-rg-channel-reasons': answer.reasons.map(r => r.code).join(' ') }, outcome.map(words => h('div', {}, words)))],
                [l10n('workbench.ui.relgraph-channel-asked-at', 'Asked for'), `${fmtTime(when.at)} · ${when.from}`],
                [l10n('workbench.ui.relgraph-opt-out', 'Standing opt-out'), actor.optedOut
                    ? (actor.optedOut.channel
                        ? l10n('workbench.ui.relgraph-opt-out-since-on', 'Since {time} ({channel})', { time: fmtTime(actor.optedOut.at), channel: channelLabel(actor.optedOut.channel) })
                        : l10n('workbench.ui.relgraph-opt-out-since', 'Since {time}', { time: fmtTime(actor.optedOut.at) }))
                    : l10n('workbench.ui.relgraph-none', 'None')],
                [l10n('workbench.ui.relgraph-opted-in', 'Opted in again'), optedIn
                    ? (optedIn.channel
                        ? l10n('workbench.ui.relgraph-opted-in-at-on', 'At {time} ({channel})', { time: fmtTime(optedIn.at), channel: channelLabel(optedIn.channel) })
                        : l10n('workbench.ui.relgraph-opted-in-at', 'At {time}', { time: fmtTime(optedIn.at) }))
                    : l10n('workbench.ui.relgraph-none', 'None')],
                [l10n('workbench.ui.relgraph-reopened', 'Channels opened again'), reopened.length ? reopened.map(channelLabel).join(', ') : l10n('workbench.ui.relgraph-none', 'None')],
            ].flatMap(([label, value]) => [h('dt', {}, label), h('dd', { style: { overflowWrap: 'anywhere' } }, value)])),
            rows.length
                ? dataTable([
                    l10n('workbench.ui.relgraph-col-channel', 'Channel'),
                    l10n('workbench.ui.relgraph-col-channel-success', 'Share that succeeded'),
                    l10n('workbench.ui.relgraph-col-channel-attempts', 'Attempts'),
                    l10n('workbench.ui.relgraph-col-channel-failures', 'Failures in a row'),
                    l10n('workbench.ui.relgraph-col-channel-last', 'Last outcome'),
                    l10n('workbench.ui.relgraph-col-channel-state', 'At that time'),
                    l10n('workbench.ui.relgraph-col-channel-notes', 'Notes'),
                ], rows.map(row => ({
                    attrs: { 'data-rg-channel-row': row.channel, 'data-rg-channel-p': String(row.pSuccess), 'data-rg-channel-failures': String(row.consecutiveFailures) },
                    cells: [
                        channelLabel(row.channel),
                        row.sampleCount ? fmtPct(row.pSuccess) : l10n('workbench.ui.relgraph-channel-untried', '{share} (not tried yet)', { share: fmtPct(row.pSuccess) }),
                        fmtNum(row.sampleCount),
                        fmtNum(row.consecutiveFailures),
                        outcomeKindLabel(row.lastOutcomeKind),
                        answer.suppressed ? l10n('workbench.ui.relgraph-channel-closed', 'Closed') : stateOf(row),
                        row.reasons.length ? h('div', {}, row.reasons.map(r => h('div', {}, reasonWords(r)))) : '—',
                    ],
                })), { 'data-rg-channels-table': '' })
                : h('p', { class: 'muted' }, l10n('workbench.ui.relgraph-no-channel-events', 'No event of this actor names a contact channel.')),
        );
    }

    async function runLedgerVerification() {
        if (!currentDoc) return;
        ledgerCheck = await verifyActorEventLedger(currentDoc.events);
        if (!stopped) render();
    }

    async function persistDoc(nextDoc) {
        currentDoc = parseRelationshipWorkspace(nextDoc);
        rebuildGraph();
        ledgerCheck = await verifyActorEventLedger(currentDoc.events);
        if (!stopped) render();
        if (ctx.writable && typeof ctx.save === 'function') {
            await ctx.save(encode(JSON.stringify(currentDoc, null, 2) + '\n'), { type: 'application/json' });
        }
    }

    async function handleRecordEvent() {
        if (!currentDoc) return;
        const actorId = evActorId || currentDoc.actors[0]?.id || '';
        if (!actorId) {
            ctx.toast?.(l10n('workbench.ui.relgraph-err-no-actor', 'Select an actor before recording an event.'), true);
            return;
        }
        const summary = evSummary.trim() || `${evKind} (${actorId})`;
        const nowIso = currentDoc.asOf ?? new Date().toISOString();
        const costNum = evCostUsd.trim() === '' ? null : Number(evCostUsd);
        const latencyNum = evLatencyHours.trim() === '' ? null : Number(evLatencyHours);
        try {
            const { events } = await recordActorEvent(currentDoc.events, {
                id: `evt-${currentDoc.events.length + 1}`,
                t: nowIso,
                actorIds: [actorId],
                targetActorId: evTargetActorId || null,
                direction: DIRECT_SET.has(evKind) ? evDirection : 'observed',
                kind: evKind,
                summary,
                outcome: DIRECT_SET.has(evKind) ? evOutcome : 'observed',
                costUsd: Number.isFinite(costNum) && costNum >= 0 ? costNum : null,
                latencyHours: Number.isFinite(latencyNum) && latencyNum >= 0 ? latencyNum : null,
                unlocksCapability: evUnlocksCap.trim() || null,
                dataScope: evScope,
            });
            evSummary = '';
            ctx.toast?.(l10n('workbench.ui.relgraph-event-recorded', 'Recorded hash-chained event #{count}', { count: events.length }));
            await persistDoc({ ...currentDoc, events });
        } catch (err) {
            ctx.toast?.(err instanceof Error ? err.message : String(err), true);
        }
    }

    function buildPostureFromControls() {
        const budget = budgetUsdStr.trim() === '' ? Infinity : Number(budgetUsdStr);
        const maxLead = maxLeadTimeHoursStr.trim() === '' ? Infinity : Number(maxLeadTimeHoursStr);
        const cw = Number(costWeightStr);
        const tw = Number(timeWeightStr);
        const gm = Number(gammaStr);
        return {
            currentCapabilities: [...currentCapabilities],
            reachedActors: [...reachedActors],
            targetCapability: targetMode === 'capability' && targetCapability ? targetCapability : null,
            targetActorId: targetMode === 'actor' && targetActorId ? targetActorId : null,
            budgetUsd: Number.isFinite(budget) && budget >= 0 ? budget : Infinity,
            maxLeadTimeHours: Number.isFinite(maxLead) && maxLead >= 0 ? maxLead : Infinity,
            costWeight: Number.isFinite(cw) && cw >= 0 ? cw : 0.01,
            timeWeight: Number.isFinite(tw) && tw >= 0 ? tw : 0.005,
            gamma: Number.isFinite(gm) && gm > 0 && gm <= 1 ? gm : 0.9,
            rewardGoal: currentDoc?.defaultPosture?.rewardGoal ?? 100,
        };
    }

    function renderScopeFilters() {
        return h('div', { class: 'tp-row', 'data-rg-scope-filters': '' }, DATA_SCOPES.map(scope => {
            const active = activeScopes.has(scope);
            return button(
                l10n('workbench.ui.value-scopelabel', '{value}{scopeLabel}', { value: active ? l10n('workbench.ui.text-18', '✓ ') : '', scopeLabel: scopeLabel(scope) }),
                () => {
                    if (activeScopes.has(scope)) activeScopes.delete(scope);
                    else activeScopes.add(scope);
                    rebuildGraph();
                    render();
                },
                { class: active ? 'primary' : 'quiet', 'data-rg-scope-toggle': scope, 'aria-pressed': String(active) },
            );
        }));
    }

    function renderActorsTab() {
        const g = currentGraph;
        const q = searchQuery.trim().toLowerCase();
        const filtered = g.actorList.filter(a => {
            if (!q) return true;
            const hay = [
                a.id,
                a.displayName,
                a.kind,
                ...(a.tags ?? []),
                ...(a.capabilitiesGranted ?? []),
                ...(a.identifiers?.emails ?? []),
                ...(a.identifiers?.domains ?? []),
                ...(a.affiliations ?? []).map(af => `${af.orgId} ${af.role}`),
            ].join(' ').toLowerCase();
            return hay.includes(q);
        });

        const searchInput = h('input', {
            type: 'search',
            value: searchQuery,
            placeholder: l10n('workbench.ui.relgraph-search-placeholder', 'Search contacts, organizations, tags, capabilities, or domains'),
            'data-rg-search': '',
            oninput: e => { searchQuery = e.target.value; render(); },
        });

        const summarySec = section(l10n('workbench.ui.actors-summary', 'Actors-summary'), l10n('workbench.ui.relgraph-directory-summary', 'Institutional graph coverage and categorical scopes'),
            facts([
                [l10n('workbench.ui.relgraph-actors-visible', 'Visible actors'), `${filtered.length} / ${g.actorList.length}`],
                [l10n('workbench.ui.relgraph-actors-excluded', 'Excluded by scope filter'), fmtNum(g.scopeAudit.excludedActorCount)],
                [l10n('workbench.ui.relgraph-events-visible', 'Visible ledger events'), fmtNum(g.events.length)],
                [l10n('workbench.ui.relgraph-warm-edges', 'Warm-intro bridges'), fmtNum(g.warmIntroEdges.length)],
                [l10n('workbench.ui.relgraph-cap-edges', 'Capability-unlock edges'), fmtNum(g.capabilityUnlockEdges.length)],
                ...(siblingFound ? [[l10n('workbench.ui.relgraph-sibling-events', 'Events read from events.jsonl beside this file'), fmtNum(siblingEvents.length)]] : []),
            ]),
            siblingProblems.length
                ? h('div', { 'data-rg-sibling-problems': String(siblingProblems.length) }, notice(l10n('workbench.ui.relgraph-sibling-problems', '{count, plural, one {# line} other {# lines}} of events.jsonl could not be read and {count, plural, one {is} other {are}} left out. The first is line {line}.', { count: siblingProblems.length, line: siblingProblems[0].line }), 'warn'))
                : null,
            renderScopeFilters(),
        );

        const listSec = section(l10n('workbench.ui.actors-list', 'Actors-list'), l10n('workbench.ui.relgraph-actors-heading', 'Contacts and institutional actors'),
            h('div', { class: 'tp-row' }, [searchInput]),
            filtered.length
                ? dataTable([
                    l10n('workbench.ui.relgraph-col-name', 'Actor'),
                    l10n('workbench.ui.relgraph-col-kind', 'Kind'),
                    l10n('workbench.ui.relgraph-col-affiliations', 'Affiliations'),
                    l10n('workbench.ui.relgraph-col-capabilities', 'Capabilities unlocked'),
                    l10n('workbench.ui.relgraph-col-trust', 'Trust & P(success)'),
                    l10n('workbench.ui.relgraph-col-momentum', 'Observed momentum'),
                    l10n('workbench.ui.relgraph-col-scope', 'Data scope'),
                    l10n('workbench.ui.relgraph-col-channels', 'Contact channels'),
                ], filtered.map(a => ({
                    attrs: { 'data-rg-actor-row': a.id, 'data-rg-actor-scope': a.dataScope },
                    cells: [
                        h('div', {}, [
                            h('strong', {}, a.displayName),
                            h('div', { class: 'muted' }, l10n('workbench.ui.id-value', '{id}{value}', { id: a.id, value: a.tags.length ? l10n('workbench.ui.join', ' · {join}', { join: a.tags.join(', ') }) : '' })),
                        ]),
                        a.kind,
                        a.affiliations.length
                            ? a.affiliations.map(af => `${af.role} @ ${af.orgId}`).join('; ')
                            : '—',
                        a.capabilitiesGranted.length ? a.capabilitiesGranted.join(', ') : '—',
                        `${fmtPct(a.stats.trustScore)} / ${fmtPct(a.stats.pSuccess)} (n=${a.stats.sampleCount})`,
                        `${fmtNum(a.momentum.score)} (${a.momentum.eventCount})`,
                        scopeBadge(a.dataScope),
                        button(l10n('workbench.ui.relgraph-show-channels', 'Show channels'), () => {
                            channelsActorId = channelsActorId === a.id ? '' : a.id;
                            render();
                        }, { class: channelsActorId === a.id ? 'primary' : 'quiet', 'data-rg-channels-btn': a.id, 'aria-pressed': String(channelsActorId === a.id) }),
                    ],
                })), { 'data-rg-actors-table': '' })
                : h('p', { class: 'muted' }, l10n('workbench.ui.relgraph-no-actors', 'No contacts or institutional actors match the active scope and search filter.')),
        );

        const channelsActor = filtered.find(a => a.id === channelsActorId);
        return [summarySec, listSec, channelsActor ? renderChannels(channelsActor) : null].filter(Boolean);
    }

    function renderLedgerTab() {
        const g = currentGraph;
        const check = ledgerCheck;
        const badgeText = !check
            ? l10n('workbench.ui.relgraph-chain-pending', 'Hash-chain verification pending')
            : check.valid
                ? l10n('workbench.ui.relgraph-chain-verified', 'Hash chain verified ({count} events)', { count: check.eventCount })
                : l10n('workbench.ui.relgraph-chain-tampered', 'Hash chain tampering detected ({count} errors)', { count: check.errors.length });

        const verifySec = section(l10n('workbench.ui.ledger-status', 'Ledger-status'), l10n('workbench.ui.relgraph-ledger-status', 'Append-only SHA-256 event ledger integrity'),
            h('div', { class: 'tp-row' }, [
                h('span', { class: 'tp-badge', 'data-rg-chain-status': check ? (check.valid ? 'valid' : 'invalid') : 'pending' }, badgeText),
                button(l10n('workbench.ui.relgraph-verify-chain', 'Verify hash chain'), () => { void runLedgerVerification(); }, { class: 'quiet', 'data-rg-verify-btn': '' }),
            ]),
            check && !check.valid ? notice(check.errors.join(' '), 'error') : null,
            facts([
                [l10n('workbench.ui.relgraph-head-hash', 'Ledger head hash'), check?.headHash ?? '—'],
                [l10n('workbench.ui.relgraph-direct-count', 'Direct interaction events'), fmtNum(g.events.filter(e => DIRECT_SET.has(e.kind)).length)],
                [l10n('workbench.ui.relgraph-observed-count', 'Observed external events'), fmtNum(g.events.filter(e => !DIRECT_SET.has(e.kind)).length)],
                [l10n('workbench.ui.relgraph-events-excluded', 'Events excluded by scope'), fmtNum(g.scopeAudit.excludedEventCount)],
            ]),
        );

        const actorOptions = currentDoc.actors.map(a => h('option', { value: a.id, selected: evActorId === a.id }, `${a.displayName} (${a.id})`));
        const targetOptions = [
            h('option', { value: '', selected: evTargetActorId === '' }, l10n('workbench.ui.relgraph-no-target', 'No target actor')),
            ...currentDoc.actors.map(a => h('option', { value: a.id, selected: evTargetActorId === a.id }, `${a.displayName} (${a.id})`)),
        ];

        const recordForm = section(l10n('workbench.ui.ledger-record', 'Ledger-record'), l10n('workbench.ui.relgraph-record-heading', 'Record interaction or observed actor event'),
            h('div', { class: 'tp-row', 'data-rg-record-form': '' }, [
                h('select', { 'data-rg-ev-actor': '', onchange: e => { evActorId = e.target.value; } }, actorOptions),
                h('select', { 'data-rg-ev-target': '', onchange: e => { evTargetActorId = e.target.value; } }, targetOptions),
                h('select', { 'data-rg-ev-kind': '', onchange: e => { evKind = e.target.value; render(); } },
                    ACTOR_EVENT_KINDS.map(k => h('option', { value: k, selected: evKind === k }, k)),
                ),
                h('select', { 'data-rg-ev-direction': '', onchange: e => { evDirection = e.target.value; } },
                    EVENT_DIRECTIONS.map(d => h('option', { value: d, selected: evDirection === d }, d)),
                ),
                h('select', { 'data-rg-ev-outcome': '', onchange: e => { evOutcome = e.target.value; } },
                    EVENT_OUTCOMES.map(o => h('option', { value: o, selected: evOutcome === o }, o)),
                ),
                h('select', { 'data-rg-ev-scope': '', onchange: e => { evScope = e.target.value; } },
                    DATA_SCOPES.map(s => h('option', { value: s, selected: evScope === s }, scopeLabel(s))),
                ),
            ]),
            h('div', { class: 'tp-row' }, [
                h('input', {
                    type: 'text',
                    value: evSummary,
                    placeholder: l10n('workbench.ui.relgraph-summary-placeholder', 'Event summary (e.g. Warm intro to sponsor bank counsel)'),
                    'data-rg-ev-summary': '',
                    oninput: e => { evSummary = e.target.value; },
                }),
                h('input', {
                    type: 'number',
                    min: '0',
                    value: evCostUsd,
                    placeholder: l10n('workbench.ui.relgraph-cost-placeholder', 'Cost USD'),
                    'data-rg-ev-cost': '',
                    oninput: e => { evCostUsd = e.target.value; },
                }),
                h('input', {
                    type: 'number',
                    min: '0',
                    value: evLatencyHours,
                    placeholder: l10n('workbench.ui.relgraph-latency-placeholder', 'Latency hours'),
                    'data-rg-ev-latency': '',
                    oninput: e => { evLatencyHours = e.target.value; },
                }),
                h('input', {
                    type: 'text',
                    value: evUnlocksCap,
                    placeholder: l10n('workbench.ui.relgraph-unlocks-placeholder', 'Unlocks capability ID (optional)'),
                    'data-rg-ev-unlocks': '',
                    oninput: e => { evUnlocksCap = e.target.value; },
                }),
                button(l10n('workbench.ui.relgraph-record-btn', 'Record event'), () => { void handleRecordEvent(); }, { class: 'primary', 'data-rg-record-btn': '' }),
            ]),
        );

        const eventsTableSec = section(l10n('workbench.ui.ledger-events', 'Ledger-events'), l10n('workbench.ui.relgraph-events-table-heading', 'Recorded interactions and observed external events'),
            g.events.length
                ? dataTable([
                    l10n('workbench.ui.relgraph-col-time', 'Timestamp'),
                    l10n('workbench.ui.relgraph-col-type', 'Event kind'),
                    l10n('workbench.ui.relgraph-col-actors', 'Actors'),
                    l10n('workbench.ui.relgraph-col-summary', 'Summary'),
                    l10n('workbench.ui.relgraph-col-outcome', 'Outcome'),
                    l10n('workbench.ui.relgraph-col-cost-time', 'Cost / latency'),
                    l10n('workbench.ui.relgraph-col-scope', 'Data scope'),
                    l10n('workbench.ui.relgraph-col-hash', 'Hash'),
                ], g.events.slice().reverse().map(ev => ({
                    attrs: { 'data-rg-event-row': ev.id },
                    cells: [
                        ev.t,
                        `${ev.kind} (${DIRECT_SET.has(ev.kind) ? l10n('workbench.ui.relgraph-direct', 'Direct') : l10n('workbench.ui.relgraph-observed', 'Observed')})`,
                        `${(ev.actorIds ?? []).join(', ')}${ev.targetActorId ? ` -> ${ev.targetActorId}` : ''}`,
                        ev.summary,
                        ev.outcome ?? '—',
                        `${ev.costUsd !== null && ev.costUsd !== undefined ? fmtUsd(ev.costUsd) : '—'} / ${ev.latencyHours !== null && ev.latencyHours !== undefined ? `${ev.latencyHours}h` : '—'}`,
                        scopeBadge(ev.dataScope),
                        ev.hash ? `${ev.hash.slice(0, 12)}…` : '—',
                    ],
                })), { 'data-rg-events-table': '' })
                : h('p', { class: 'muted' }, l10n('workbench.ui.relgraph-no-events', 'No ledger events are visible in the selected data scopes yet.')),
        );

        return [verifySec, recordForm, eventsTableSec];
    }

    function renderQPlannerTab() {
        const g = currentGraph;
        const capSet = new Set([...g.capabilities, ...Object.keys(CAPABILITY_NODES)]);
        const capList = [...capSet].sort();

        const posture = buildPostureFromControls();
        const rankedHops = rankNextHops(g, posture, { limit: 15 });
        const plan = planOptimalTrajectory(g, posture, {
            maxHops: Math.max(1, Math.min(8, Number(maxHopsStr) || 5)),
            beamWidth: 8,
            topK: 3,
        });

        const controlsSec = section(l10n('workbench.ui.q-controls', 'Q-controls'), l10n('workbench.ui.relgraph-q-controls-heading', 'Institutional situation posture and Q-function parameters'),
            h('div', { class: 'tp-row' }, [
                button(l10n('workbench.ui.relgraph-target-capability-mode', 'Target capability'), () => { targetMode = 'capability'; render(); }, { class: targetMode === 'capability' ? 'primary' : 'quiet', 'data-rg-mode': 'capability' }),
                button(l10n('workbench.ui.relgraph-target-actor-mode', 'Target actor'), () => { targetMode = 'actor'; render(); }, { class: targetMode === 'actor' ? 'primary' : 'quiet', 'data-rg-mode': 'actor' }),
                targetMode === 'capability'
                    ? h('select', { 'data-rg-target-cap': '', onchange: e => { targetCapability = e.target.value; render(); } },
                        capList.map(cid => h('option', { value: cid, selected: targetCapability === cid }, `${CAPABILITY_NODES[cid]?.name ?? cid} (${cid})`)),
                    )
                    : h('select', { 'data-rg-target-actor': '', onchange: e => { targetActorId = e.target.value; render(); } },
                        g.actorList.map(a => h('option', { value: a.id, selected: targetActorId === a.id }, `${a.displayName} (${a.id})`)),
                    ),
            ]),
            h('div', { class: 'tp-row' }, [
                h('label', {}, [l10n('workbench.ui.relgraph-budget-label', 'Budget USD '), h('input', { type: 'number', min: '0', value: budgetUsdStr, 'data-rg-budget': '', oninput: e => { budgetUsdStr = e.target.value; render(); } })]),
                h('label', {}, [l10n('workbench.ui.relgraph-leadtime-label', 'Max lead hours '), h('input', { type: 'number', min: '0', value: maxLeadTimeHoursStr, 'data-rg-max-lead': '', oninput: e => { maxLeadTimeHoursStr = e.target.value; render(); } })]),
                h('label', {}, [l10n('workbench.ui.relgraph-costweight-label', 'Cost weight '), h('input', { type: 'number', step: '0.005', min: '0', value: costWeightStr, 'data-rg-cost-weight': '', oninput: e => { costWeightStr = e.target.value; render(); } })]),
                h('label', {}, [l10n('workbench.ui.relgraph-timeweight-label', 'Time weight '), h('input', { type: 'number', step: '0.005', min: '0', value: timeWeightStr, 'data-rg-time-weight': '', oninput: e => { timeWeightStr = e.target.value; render(); } })]),
                h('label', {}, [l10n('workbench.ui.relgraph-gamma-label', 'Discount gamma '), h('input', { type: 'number', step: '0.05', min: '0.1', max: '1', value: gammaStr, 'data-rg-gamma': '', oninput: e => { gammaStr = e.target.value; render(); } })]),
                h('label', {}, [l10n('workbench.ui.relgraph-maxhops-label', 'Max hops '), h('input', { type: 'number', min: '1', max: '8', value: maxHopsStr, 'data-rg-max-hops': '', oninput: e => { maxHopsStr = e.target.value; render(); } })]),
            ]),
            facts([
                [l10n('workbench.ui.relgraph-reached-actors', 'Reached actors in posture'), posture.reachedActors.length ? posture.reachedActors.join(', ') : l10n('workbench.ui.relgraph-none', 'None')],
                [l10n('workbench.ui.relgraph-held-caps', 'Current capabilities in posture'), posture.currentCapabilities.length ? posture.currentCapabilities.join(', ') : l10n('workbench.ui.relgraph-none', 'None')],
                [l10n('workbench.ui.relgraph-active-scopes', 'Active categorical scopes'), g.scopeAudit.allowedScopes.map(scopeLabel).join(', ') || l10n('workbench.ui.relgraph-none', 'None')],
            ]),
        );

        const nextHopsSec = section(l10n('workbench.ui.q-next-hops', 'Q-next-hops'), l10n('workbench.ui.relgraph-next-hops-heading', 'Ranked next hops by Q(s, a)'),
            rankedHops.length
                ? dataTable([
                    l10n('workbench.ui.relgraph-col-hop', 'Candidate hop'),
                    l10n('workbench.ui.relgraph-col-q', 'Q(s, a)'),
                    l10n('workbench.ui.relgraph-col-prob', 'P(success)'),
                    l10n('workbench.ui.relgraph-col-conf', 'Confidence (n)'),
                    l10n('workbench.ui.relgraph-col-exp-cost', 'Expected cost'),
                    l10n('workbench.ui.relgraph-col-exp-lead', 'Lead time'),
                    l10n('workbench.ui.relgraph-col-gates', 'Human gates'),
                    l10n('workbench.ui.relgraph-col-rationale', 'Rationale'),
                ], rankedHops.map(hop => ({
                    attrs: { 'data-rg-hop-row': hop.hopId },
                    cells: [
                        h('div', {}, [
                            h('strong', {}, hop.label),
                            h('div', { class: 'muted' }, `${hop.kind} · ${scopeLabel(hop.dataScope)}`),
                        ]),
                        fmtNum(hop.qValue),
                        fmtPct(hop.pSuccess),
                        `${fmtPct(hop.confidence)} (n=${hop.sampleCount})`,
                        fmtUsd(hop.expectedCostUsd),
                        `${fmtNum(hop.expectedLeadTimeHours)}h`,
                        hop.humanGates.length ? hop.humanGates.join(', ') : l10n('workbench.ui.relgraph-none', 'None'),
                        hop.rationale.join(' '),
                    ],
                })), { 'data-rg-hops-table': '' })
                : h('p', { class: 'muted' }, l10n('workbench.ui.relgraph-no-hops', 'No legal next hops fit within the current budget, lead-time, and scope constraints.')),
        );

        const trajSec = section(l10n('workbench.ui.q-trajectories', 'Q-trajectories'), l10n('workbench.ui.relgraph-trajectories-heading', 'Optimal multi-hop trajectories'),
            plan.trajectories.length
                ? h('div', { 'data-rg-trajectories': '' }, plan.trajectories.map((traj, idx) =>
                    h('div', { class: 'tp-section', 'data-rg-trajectory': String(idx + 1) },
                        h('h4', {}, `${l10n('workbench.ui.relgraph-trajectory-rank', 'Trajectory #{rank}', { rank: idx + 1 })} · ${traj.goalReached ? l10n('workbench.ui.relgraph-goal-reached', 'Goal reached') : l10n('workbench.ui.relgraph-partial-path', 'Partial path')}`),
                        facts([
                            [l10n('workbench.ui.relgraph-traj-total-q', 'Total Q'), fmtNum(traj.totalQ)],
                            [l10n('workbench.ui.relgraph-traj-prob', 'Cumulative P(success)'), fmtPct(traj.cumulativeSuccessProb)],
                            [l10n('workbench.ui.relgraph-traj-cost', 'Total expected cost'), fmtUsd(traj.totalExpectedCostUsd)],
                            [l10n('workbench.ui.relgraph-traj-lead', 'Total expected lead time'), `${fmtNum(traj.totalExpectedLeadTimeHours)}h`],
                            [l10n('workbench.ui.relgraph-traj-conf', 'Minimum hop confidence'), fmtPct(traj.minConfidence)],
                            [l10n('workbench.ui.relgraph-traj-gates', 'Human gates along path'), traj.humanGates.length ? traj.humanGates.join(', ') : l10n('workbench.ui.relgraph-none', 'None')],
                        ]),
                        h('ol', { 'data-rg-trajectory-hops': '' }, traj.hops.map(step =>
                            h('li', {}, l10n('workbench.ui.label-p-fmtpct-cost-fmtusd-lead', '{label} — P={fmtPct}, cost={fmtUsd}, lead={fmtNum}h, Q={fmtNum2}', { label: step.label, fmtPct: fmtPct(step.pSuccess), fmtUsd: fmtUsd(step.expectedCostUsd), fmtNum: fmtNum(step.expectedLeadTimeHours), fmtNum2: fmtNum(step.qValue) })),
                        )),
                    ),
                ))
                : h('p', { class: 'muted' }, l10n('workbench.ui.relgraph-no-trajectories', 'No trajectory could be planned from this posture under the active constraints.')),
        );

        return [controlsSec, nextHopsSec, trajSec];
    }

    function render() {
        if (stopped || !currentDoc || !currentGraph) return;
        const tabs = [
            ['actors', l10n('workbench.ui.relgraph-tab-actors', 'Contacts and actors')],
            ['ledger', l10n('workbench.ui.relgraph-tab-ledger', 'Event ledger')],
            ['qplanner', l10n('workbench.ui.relgraph-tab-qplanner', 'Q-function and optimal trajectory')],
        ];
        const nav = h('nav', { class: 'tp-row', 'data-rg-tabs': '' }, tabs.map(([id, label]) =>
            button(label, () => {
                activeTab = id;
                ctx.onState?.({ ...(ctx.state ?? {}), tab: id });
                render();
            }, { class: activeTab === id ? 'primary' : 'quiet', 'data-rg-tab': id }),
        ));

        const body = activeTab === 'ledger'
            ? renderLedgerTab()
            : activeTab === 'qplanner'
                ? renderQPlannerTab()
                : renderActorsTab();

        root.dataset.state = 'ready';
        root.dataset.kind = 'relationships';
        root.dataset.tab = activeTab;
        root.replaceChildren(
            h('header', {}, h('h2', { 'data-rg-title': '' }, l10n('workbench.ui.name-value', '{name}{value}', { name: currentDoc.name, value: currentDoc.organization ? l10n('workbench.ui.organization-2', ' · {organization}', { organization: currentDoc.organization }) : '' })), editRaw()),
            nav,
            ...body,
        );
    }

    function isObjectives(text) {
        if (IS_OBJECTIVES_FILE(filePath())) return true;
        try {
            const value = JSON.parse(text);
            return !!value && typeof value === 'object' && Array.isArray(value.objectives) && !Array.isArray(value.actors);
        } catch {
            return false;
        }
    }

    function draw(bytes) {
        if (stopped) return;
        const text = decode(bytes);
        if (isObjectives(text)) {
            currentDoc = null;
            currentGraph = null;
            root.dataset.kind = 'objectives';
            delete root.dataset.tab;
            drawObjectives(root, text, openedAt, editRaw);
            return;
        }
        try {
            const parsed = parseRelationshipWorkspace(text);
            currentDoc = parsed;
            activeScopes = new Set(parsed.allowedScopes ?? DATA_SCOPES);
            evActorId = parsed.actors[0]?.id ?? '';
            reachedActors = new Set(parsed.defaultPosture?.reachedActors ?? []);
            currentCapabilities = new Set(parsed.defaultPosture?.currentCapabilities ?? []);
            if (parsed.defaultPosture?.targetCapability) {
                targetMode = 'capability';
                targetCapability = parsed.defaultPosture.targetCapability;
            } else if (parsed.defaultPosture?.targetActorId) {
                targetMode = 'actor';
                targetActorId = parsed.defaultPosture.targetActorId;
            } else {
                const firstCap = parsed.actors.flatMap(a => a.capabilitiesGranted)[0] ?? Object.keys(CAPABILITY_NODES)[0] ?? '';
                targetCapability = firstCap;
                targetActorId = parsed.actors[0]?.id ?? '';
            }
            if (typeof parsed.defaultPosture?.budgetUsd === 'number') budgetUsdStr = String(parsed.defaultPosture.budgetUsd);
            if (typeof parsed.defaultPosture?.maxLeadTimeHours === 'number') maxLeadTimeHoursStr = String(parsed.defaultPosture.maxLeadTimeHours);
            if (typeof parsed.defaultPosture?.costWeight === 'number') costWeightStr = String(parsed.defaultPosture.costWeight);
            if (typeof parsed.defaultPosture?.timeWeight === 'number') timeWeightStr = String(parsed.defaultPosture.timeWeight);
            if (typeof parsed.defaultPosture?.gamma === 'number') gammaStr = String(parsed.defaultPosture.gamma);
            rebuildGraph();
            render();
            void runLedgerVerification();
            void readSiblingLedger(readGeneration);
        } catch (err) {
            root.dataset.state = 'invalid';
            root.replaceChildren(
                h('h2', {}, l10n('workbench.ui.relgraph-invalid', 'Relationship graph file needs attention')),
                notice(l10n('workbench.ui.relgraph-invalid-detail', 'This file could not be parsed as a relationship graph workspace: {error}', { error: err instanceof Error ? err.message : String(err) }), 'error'),
                editRaw(),
            );
        }
    }

    draw(file.bytes);
    const stopWatch = ctx.watch?.(async () => {
        const generation = ++readGeneration;
        try {
            const bytes = await ctx.reread();
            if (generation === readGeneration) draw(bytes);
        } catch {
            if (!stopped && generation === readGeneration) {
                root.dataset.state = 'unavailable';
                root.replaceChildren(notice(l10n('workbench.ui.relgraph-read-failed', 'The relationship graph file could not be read. Reopen it to try again.'), 'error'));
            }
        }
    });
    return () => { stopped = true; stopWatch?.(); root.remove(); };
}
