/**
 * Threads (`/run/:id`, `/app/threads/new`, `/app/threads/live/:id`). A thread is a run with a conversation
 * (docs/worlds-and-runs.md). The app's home is the shell's Home (docs/home.md § Threads): "My Threads", this folder's
 * runs and the account's threads, a live one with its live state in its row. A run of this folder opens in old
 * commandagi's thread theater over the run's files (`/run/:id`: react/thread-socket.js speaks the AgentThread protocol
 * over the run's members and conversation stream, and speaks as this page's person while the run is open here). A
 * cloud thread is its run in its owner's Drive: it opens by its run's address (`/file?path=<…/run.json>`, the run
 * view, editors/run.js), and an id that names no run here but a cloud thread opens that run.
 */
import { createElement as h, Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ThreadTheater } from '@/components/threads/ThreadTheater';
import { RunSourcesContext } from '@/components/threads/thread-panel/SourcesMenu';
import { ActionSuggestions } from '@/components/ActionSuggestions';
import { useActionSuggestions } from '@/hooks/useActionSuggestions';
import { FieldRow, IconAction, Inspector, InspectorEmpty, InspectorSection, KitIcon } from '../../../appkit-ui/studio/creative/index.ts';
import { pageApp, Notice } from '../pages.jsx';
import { MarkLoading } from '../mark-loading.jsx';
import { threadsApi } from '@/lib/api';
import { blockedAgents } from '../pending-constraints.js';
import { runSocketUrl } from '../thread-socket.js';
import { joinsOf, membersAt, membershipsOf, memberOf, runStanding } from '../../../../domain/world/runs.js';
import { limitWords } from '../../agents.js';
import { SendButton } from '../send-button.js';
import { questionsView, askedIn } from '../../questions.js';
import { AgentProperties } from '../agent-properties.jsx';
import { SYSTEM_ONE_IDS } from '../../../../domain/world/system-one.js';
import { REALTIME_BASES } from '../../../../domain/world/harnesses.js';
import { l10n } from '../../i18n.js';
import { fileHref, nameOf, resolveRef } from '../../../../domain/world/addresses.js';
import { applyEdits, attributeText, insertChild, scanJsx, staticElements } from '../../../../domain/document/code/jsx-source.ts';
import { Checkbox } from '../../../ui/src/components/Checkbox.tsx';
import { useLiveSession, useLiveUnits } from '../live-session.js';
import { LiveThread, useThreadTailPrefetch } from './threads-live.jsx';
import { field, fieldSmall } from '../fields.js';
import { memberNames } from '../../member-names.js';

const STANDING = () => ({ live: l10n('workbench.ui.standing-live-here', 'Live here'), open: l10n('workbench.ui.standing-open', 'Open'), ended: l10n('workbench.ui.standing-ended', 'Ended'), interrupted: l10n('workbench.ui.standing-interrupted', 'Interrupted: state unknown') });
const when = iso => { try {
    return new Date(iso).toLocaleString();
}
catch {
    return iso;
} };

/**
 * A guest's writer as a person reads it (core guest-writers.js: each writer's harness id is its member id in the run).
 * Until 2026-11-24 a guest's first thread named its agent "site-writer" under its title and in its composer.
 */
const writerName = id => ({
    'site-writer': l10n('workbench.ui.writer-site', 'Website writer'),
    'document-writer': l10n('workbench.ui.writer-document', 'Document writer'),
    'design-writer': l10n('workbench.ui.writer-design', '3D design writer'),
    'world-writer': l10n('workbench.ui.writer-world', 'Robot writer'),
    'gcode-writer': l10n('workbench.ui.writer-gcode', 'G-code writer'),
})[id] ?? null;
/**
 * What each agent member is called (id → name): a writer by its words, else the `name` its own agent.tsx gives
 * (`<agent name="A1" />`, the file its membership names), else the name this computer's agent list gives it. A member
 * none of them names keeps its id. Until 2026-11-24 every agent but a writer read as its id ("a1", "claude").
 */
function useMemberNames(snap, workbench) {
    const [names, setNames] = useState(() => new Map());
    const key = joinsOf(snap.members).filter(m => m.kind === 'agent').map(m => `${m.id} ${m.file ?? ''}`).join('|');
    useEffect(() => {
        if (!key)
            return undefined;
        let alive = true;
        const read = async file => {
            const loc = workbench.locate?.(file);
            const r = loc ? await loc.source.read(loc.path) : null;
            return r ? new TextDecoder().decode(r.bytes) : null;
        };
        void (async () => {
            const listed = await Promise.resolve(workbench.runs?.agents?.list?.()).catch(() => null);
            const got = await memberNames(snap.members, { read, listed, skip: id => !!writerName(id) });
            if (alive)
                setNames(got);
        })().catch(() => { });
        return () => { alive = false; };
    }, [key]);
    return names;
}
/** A member as a person reads it: a writer's words, its own name (`names`, useMemberNames), else its id. */
const memberName = (id, names) => writerName(id) ?? names?.get(id) ?? id;
/** A run of this folder as the ThreadView old commandagi's theater draws (pure). `names`: each agent's (useMemberNames). */
export function runThreadView(snap, names = null) {
    const run = snap.run, m = membersAt(snap.members ?? []), standing = runStanding(run, { live: snap.live, streams: snap.streams });
    return {
        id: run.id,
        ownerScope: 'project',
        ownerId: 'local',
        // A thread nobody has named yet (no words said in it) reads as the file it is of.
        title: run.title ?? snap.of?.name ?? `${run.kind} ${run.id}`,
        status: standing === 'live' ? 'running' : 'stopped',
        visibility: 'private',
        description: [snap.of?.world ? `${snap.of.name} (${fileWord(snap.of)})` : snap.of ? snap.of.name : run.of ?? null, realityName(run.reality)].filter(Boolean).join(' · '),
        recording: true,
        createdAt: Date.parse(run.started),
        startedAt: Date.parse(run.started),
        capability: standing === 'live' ? 'manager' : 'viewer',
        agents: m.agents.map(id => ({ id, name: memberName(id, names), avatar: null, modelId: '', modelEffort: null, routePriorities: null, voice: '', role: 'member' })),
        embodiments: []
    };
}

/** What a world the run is of reads as: a world names real things, a design is simulated only. */
const fileWord = of => of.real ? l10n('workbench.ui.physical-world', 'Physical world') : l10n('workbench.ui.design', 'Design');
/** How a run's reality reads (null: none yet). */
const realityName = reality => reality === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : reality === 'simulation' ? l10n('workbench.ui.reality-simulated', 'Simulated') : null;
/**
 * What the Thread tab's Run fold holds (folded, last): the file the run is of, its reality and standing, and its agent.
 * The fold is the tab's own (ThreadPanel's `<details>`); this draws no header of its own. A section header here was a
 * second fold named "Run" inside the first: it said it was open while the tab's fold kept everything in it undrawn.
 */
function RunInfo({ snap, workbench }) {
    const run = snap.run, standing = runStanding(run, { live: snap.live, streams: snap.streams });
    const forkPrefetch = useThreadTailPrefetch(run.from?.run, run.from?.t);
    return h(Inspector, { label: l10n('workbench.ui.run', 'Run') },
        h('div', { className: 'cagi-section-body border-line border-b pb-2.5', 'data-run-fields': '' },
        h(FieldRow, { label: l10n('workbench.ui.run', 'Run') }, h('span', { className: 'min-w-0 truncate font-mono', title: run.id }, run.id)),
        h(FieldRow, { label: l10n('workbench.ui.run-of', 'Of') }, snap.of?.world
            ? h('button', { type: 'button', className: 'text-accent hover:underline', onClick: () => workbench.runs?.openWorld(snap.of.id) }, `${snap.of.name} (${fileWord(snap.of)})`)
            : h('span', { title: snap.of?.id ?? run.of ?? '' }, snap.of?.name ?? run.of ?? l10n('workbench.ui.run-of-nothing', 'Nothing in particular'))),
        h(FieldRow, { label: l10n('workbench.ui.reality', 'Reality') }, h('span', { className: `reality${run.reality ? ` reality-${run.reality}` : ''}` }, realityName(run.reality) ?? l10n('workbench.ui.reality-none-yet', 'None yet'))),
        h(FieldRow, { label: l10n('workbench.ui.standing', 'Standing') }, STANDING()[standing]),
        h(FieldRow, { label: l10n('workbench.ui.started', 'Started') }, h('span', { className: 'min-w-0 text-right' }, when(run.started), run.ended ? l10n('workbench.ui.ended-when', ' · ended {when}', { when: when(run.ended) }) : '')),
        run.from ? h(FieldRow, { label: l10n('workbench.ui.forked-from', 'Forked from') }, h('button', { type: 'button', className: 'text-accent hover:underline', ...forkPrefetch, onClick: () => workbench.navigate(`/run/${encodeURIComponent(run.from.run)}`) }, l10n('workbench.ui.run-at-when', '{run} at {when}', { run: run.from.run, when: when(run.from.t) }))) : null,
        ),
        snap.agent ? h('div', { className: 'cagi-section-body border-line border-b py-2.5 text-[11.5px]' }, h(AgentInfo, { snap, workbench })) : null,
        h(InspectorEmpty, null, snap.agent && isRealtimeRoute(snap.agent.route) ? l10n('workbench.ui.its-agent-is-a-realtime-model', 'Its agent is a realtime model, called from this computer with your own key. Talk with it live from the ⋯ menu of the prompt bar, and show it your camera or your screen; a typed message is answered in the same session. Each session is recorded in this run (what was heard and said, each tool call before it runs, its usage and its end); the sound is recorded too: what you say and what it says, in two audio streams of this run.') : snap.agent && SYSTEM_ONE_IDS.includes(snap.agent.route) ? l10n('workbench.ui.its-agent-is-a-single-task-model', 'Its agent is a model that does one task in one pass, called from this computer with your own key: each turn is recorded in this run before it decides (its prompt, then each model call and tool call before it is made, and its answer), and its CommandAGI tools act under the grants its principal holds.') : snap.agent ? l10n('workbench.ui.its-agent-is-a-cli-on', 'Its agent is a CLI on this computer, signed in with your own subscription: each turn is recorded in this run before it runs (its prompt, then its tool calls, usage and plan limits), and its CommandAGI tools act under the grants its principal holds.') : standing === 'live' ? l10n('workbench.ui.its-devices-are-driven-from-the', 'Its devices are driven from the world view, where every command is recorded before it is sent. Agents speak here through the MCP thread tools.') : l10n('workbench.ui.this-run-is-not-open-here', 'This run is not open here: its conversation is read-only. Its streams replay on the world timeline.')));
}

/** A realtime agent's id (docs/realtime-agents.md): a base of a realtime harness (the catalog's files). */
const isRealtimeRoute = route => REALTIME_BASES.some(b => b.id === route);

/**
 * An agent instance of a CLI as the picker and a thread's panel name it (docs/agent-clis.md § instances): its name,
 * its CLI, its model, the sign-in of this computer it runs on, and what the CLI says of that sign-in.
 */
const instanceWords = c => l10n('workbench.ui.instance-cli-model-sign-in', '{name}{cli}{model} · {signIn}{state}', {
    name: c.label, cli: c.label === c.harnessLabel ? '' : ` · ${c.harnessLabel}`, model: c.model ? ` · ${c.model}` : '',
    signIn: c.signIn ? l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: c.signIn }) : l10n('workbench.ui.default-sign-in', 'Default sign-in'),
    state: !c.installed ? l10n('workbench.ui.not-installed', ' · not installed') : c.missing ? l10n('workbench.ui.dot-no-such-sign-in-here', ' · no such sign-in on this computer') : c.signedIn === false ? l10n('workbench.ui.dot-not-signed-in', ' · not signed in') : c.kind === 'api-key' ? l10n('workbench.ui.dot-api-key', ' · API key') : c.plan ? ` · ${c.plan}` : '',
});

/** How an agent member stands, in the person's words (the host's state word → a message). */
const memberState = (i) => i.state === 'working' ? l10n('workbench.ui.member-state-working', 'Working')
    : i.state === 'waiting' ? l10n('workbench.ui.member-state-waiting-for-tasks', 'Waiting for mounted tasks')
    : i.state === 'free' ? l10n('workbench.ui.member-state-free', 'Free')
        : i.state === 'at its limit' ? (i.until ? l10n('workbench.ui.member-state-at-limit-until', 'At its limit until {until}', { until: when(i.until) }) : l10n('workbench.ui.member-state-at-limit', 'At its limit'))
            : i.state === 'over its cap' ? l10n('workbench.ui.member-state-over-cap', 'Over its usage cap')
            : i.state === 'usage unknown' ? (i.until ? l10n('workbench.ui.member-state-usage-unknown-until', 'Reading its usage again by {until}', { until: when(i.until) }) : l10n('workbench.ui.member-state-usage-unknown', 'Reading its usage again'))
                : i.state === 'backing off' ? (i.until ? l10n('workbench.ui.member-state-backing-off-until', 'Resting after a failed turn, next turn by {until}', { until: when(i.until) }) : l10n('workbench.ui.member-state-backing-off', 'Resting after a failed turn'))
                : i.state === 'refused by its provider' ? (i.why ? l10n('workbench.ui.member-state-refused-why', 'Paused: its provider refuses this sign-in: {why}', { why: i.why }) : l10n('workbench.ui.member-state-refused', 'Paused: its provider refuses this sign-in'))
                : i.state === 'no files grant' ? (i.why ? l10n('workbench.ui.member-state-no-files-grant-why', 'Paused: {why}', { why: i.why }) : l10n('workbench.ui.member-state-no-files-grant', 'Paused: no files grant'))
                : i.state === 'not installed' ? l10n('workbench.ui.member-state-not-installed', 'Not installed')
                    : l10n('workbench.ui.member-state-not-signed-in', 'Not signed in');

/**
 * A thread's agent members at work on its mounted tasks (docs/agent-clis.md § a thread's agent members): each member
 * with its sign-in, its state, the task it holds and its plan's limits; how far the tasks are; add an agent as a member
 * (a join in members.jsonl) or remove one (a leave); and stop (the members' turns, then their claims). A member added
 * before the thread mounts tasks starts on them when they are mounted.
 */
function MembersInfo({ snap, workbench }) {
    const run = snap.run.address ?? snap.run.id, [state, setState] = useState(null), [note, setNote] = useState(null);
    const [instances, setInstances] = useState([]), [pick, setPick] = useState('');
    // The member whose properties show below the list, and every member's cost and work in this thread.
    const [selected, setSelected] = useState(null), [costs, setCosts] = useState(null);
    const read = () => workbench.runs.agents.tasks(run).then(setState);
    useEffect(() => {
        let alive = true;
        const tick = () => void workbench.runs.agents?.tasks?.(run).then(v => { if (alive) setState(v); }, e => { if (alive) setNote(e.message); });
        tick();
        workbench.runs.agents?.list().then(v => { if (alive) setInstances((v.instances ?? []).filter(c => c.installed && c.signedIn === true)); }, () => { });
        // The host's members write what they do into the run's own streams: its folder's watch says when, as for the
        // conversation (no timer; a host that cannot watch leaves the first read as it was).
        const unwatch = workbench.runs.watch?.(run, tick);
        return () => { alive = false; unwatch?.(); };
    }, [run]);
    useEffect(() => {
        if (!selected) return undefined;
        let alive = true;
        const tick = () => void workbench.runs.agents?.cost?.({ run }).then(v => { if (alive) setCosts(v); }, e => { if (alive) setNote(e.message); });
        tick();
        const timer = setInterval(tick, 15000);
        return () => { alive = false; clearInterval(timer); };
    }, [run, selected]);
    if (snap.run.ended || !workbench.runs.agents) return null;
    const act = f => () => void f().then(read).then(() => setNote(null), e => setNote(e.message));
    // With no loop running (no tasks mounted yet, or stopped), the members are those added in members.jsonl, as the host reads them.
    const added = membersAt((snap.members ?? []).filter(r => r.event !== 'join' || String(r.reason ?? '').startsWith('added by '))).agents.map(a => a.split('@')[0]);
    const members = state?.running ? state.members ?? [] : added.map(id => { const c = instances.find(x => x.id === id); return { id, label: c?.label ?? id, signIn: c?.signIn ?? null, state: 'waiting' }; });
    const choices = instances.filter(c => !members.some(m => m.id === c.id));
    const chosen = choices.find(c => c.id === pick) ?? choices[0] ?? null;
    const tasks = state?.tasks ?? [], done = tasks.filter(t => t.status === 'done').length, claimed = tasks.filter(t => t.status === 'doing').length;
    return h('div', { className: 'flex flex-col gap-1', 'data-thread-members': run },
        h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.agent-members', 'Agent members')),
        state?.running ? h(Fragment, null,
            h('div', null, l10n('workbench.ui.agent-members-working', '{count} agent members work the mounted tasks', { count: members.length })),
            h('div', { className: 'text-xs' }, l10n('workbench.ui.members-tasks-done-of', '{done} of {total} mounted tasks done · {claimed} claimed', { done, total: tasks.length, claimed })))
            : h('div', { className: 'text-xs' }, l10n('workbench.ui.agent-members-work-mounted-tasks', 'Agents you add as members work the tasks this thread mounts, in parallel, each on its own sign-in.')),
        members.map(i => h('div', { key: i.id, className: 'flex items-center gap-2 text-xs', 'data-thread-member': i.id, 'data-member-state': i.state },
            h('button', { type: 'button', className: `min-w-0 flex-1 text-left hover:underline ${selected === i.id ? 'text-text-strong' : ''}`, 'aria-pressed': String(selected === i.id), title: l10n('workbench.ui.show-the-agent-s-properties', 'Show the agent\'s cost and work'), onClick: () => setSelected(selected === i.id ? null : i.id) }, l10n('workbench.ui.member-line', '{id} · {signIn} · {state}{task}', {
                id: i.label ?? i.id, signIn: i.signIn ? l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: i.signIn }) : l10n('workbench.ui.default-sign-in', 'Default sign-in'), state: memberState(i),
                task: i.taskTitle ? l10n('workbench.ui.member-on-task', ' · on "{task}"', { task: i.taskTitle }) : '',
            }),
            // i18n-ignore: the limits as the host reports them
            limitWords(i.limit) ? ` · ${limitWords(i.limit)}` : ''),
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-6 border px-2 text-xs', 'aria-label': l10n('workbench.ui.remove-member-from-thread', 'Remove {name} from the thread', { name: i.label ?? i.id }), onClick: act(() => workbench.runs.agents.leave(run, i.id)) }, l10n('workbench.ui.remove', 'Remove')))),
        choices.length ? h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('select', { className: `${fieldSmall} max-w-full`, 'aria-label': l10n('workbench.ui.an-agent-to-add-as-a-member', 'An agent to add as a member'), value: chosen?.id ?? '', onChange: e => setPick(e.target.value) },
                choices.map(c => h('option', { key: c.id, value: c.id }, instanceWords(c)))),
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', disabled: !chosen, onClick: act(() => workbench.runs.agents.join(run, chosen.id)) }, l10n('workbench.ui.add-as-a-member', 'Add as a member'))) : null,
        state?.running && workbench.runs.agents.say ? tasks.filter(t => !['done', 'cancelled', 'declined'].includes(t.status)).map(t => h(TaskPost, { key: t.address, run, task: t, workbench, onNote: setNote })) : null,
        members.length && workbench.runs.agents.say ? h(MemberPost, { run, members, workbench, onNote: setNote }) : null,
        state?.running ? h('div', { className: 'flex gap-2' },
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: act(() => workbench.runs.agents.stop(run)) }, l10n('workbench.ui.stop-the-members', 'Stop the members\' turns'))) : null,
        selected ? h('div', { className: 'border-line mt-2 border-t pt-2', 'data-member-properties': selected },
            h('div', { className: 'text-text-strong mb-2 text-sm' }, l10n('workbench.ui.agent-properties-of', '{name}: cost and work in this thread', { name: members.find(m => m.id === selected)?.label ?? selected })),
            costs ? h(AgentProperties, { cost: costs.members.find(c => c.member === selected) ?? null }) : h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.reading-the-records', 'Reading the records…') })) : null,
        note ? h('div', { className: 'text-muted text-xs' }, note) : null);
}

/**
 * One open task of the thread, with a box to post to whoever holds it (docs/agent-clis.md § posts to a member): the
 * post is a message of the thread's conversation; its member reads it first at its next turn on the task, or at once
 * with "interrupt now" (its running turn stops at a safe point and goes on in the same session).
 */
function TaskPost({ run, task, workbench, onNote }) {
    const [text, setText] = useState(''), [now, setNow] = useState(false), [sent, setSent] = useState(null);
    const send = () => {
        if (!text.trim()) return;
        void workbench.runs.agents.say(run, { task: task.address, text, now }).then(r => { setText(''); setSent(r.now ? 'now' : 'queued'); onNote(null); }, e => onNote(e.message));
    };
    return h('div', { className: 'flex flex-col gap-1 text-xs', 'data-thread-task': task.address, 'data-task-status': task.status },
        h('div', { className: 'text-muted' }, l10n('workbench.ui.thread-task-line', '{title} · {status}{holder}', { title: task.title ?? task.address, status: task.status, holder: task.status === 'doing' && task.assignees?.length ? l10n('workbench.ui.thread-task-held-by', ' · held by {who}', { who: task.assignees.join(', ') }) : '' })),
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('input', { className: `${fieldSmall} min-w-[10rem] flex-1`, value: text, placeholder: l10n('workbench.ui.post-to-the-task-s-member', 'A post to whoever holds this task'), 'aria-label': l10n('workbench.ui.post-to-task-named', 'A post to whoever holds {title}', { title: task.title ?? task.address }), onChange: e => setText(e.target.value), onKeyDown: e => { if (e.key === 'Enter') send(); } }),
            h('label', { className: 'flex items-center gap-1' }, h(Checkbox, { checked: now, onChange: e => setNow(e.target.checked) }), l10n('workbench.ui.interrupt-now', 'Interrupt now')),
            h(SendButton, { disabled: !text.trim(), onClick: send })),
        sent ? h('div', { className: 'text-muted', 'data-post-sent': sent }, sent === 'now' ? l10n('workbench.ui.post-sent-now', 'Posted: the running turn stops at its next safe point and goes on with it') : l10n('workbench.ui.post-sent-queued', 'Posted: the next turn on the task starts with it')) : null);
}

/**
 * A post to one member by name (docs/agent-clis.md § posts to a member): the same route the CLI and the MCP tool use
 * (POST /agents/say with `member`), so the page is not a second path. "@" is the name's prefix, as in a person's words.
 */
function MemberPost({ run, members, workbench, onNote }) {
    const [to, setTo] = useState(null), [text, setText] = useState(''), [now, setNow] = useState(false), [sent, setSent] = useState(null);
    const member = members.find(m => m.id === to) ?? members[0], name = member.label ?? member.id;
    const send = () => {
        if (!text.trim()) return;
        void workbench.runs.agents.say(run, { member: member.id, text, now }).then(r => { setText(''); setSent(r.now ? 'now' : 'queued'); onNote(null); }, e => onNote(e.message));
    };
    return h('div', { className: 'flex flex-col gap-1 text-xs', 'data-member-post': run },
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('span', { className: 'text-muted' }, '@'),
            h('select', { className: fieldSmall, value: member.id, 'aria-label': l10n('workbench.ui.member-to-post-to', 'Member to post to'), onChange: e => { setTo(e.target.value); setSent(null); } },
                members.map(m => h('option', { key: m.id, value: m.id }, m.label ?? m.id))),
            h('input', { className: `${fieldSmall} min-w-[10rem] flex-1`, value: text, placeholder: l10n('workbench.ui.post-to-member-named', 'A post to {name}', { name }), 'aria-label': l10n('workbench.ui.post-to-member-text', 'A post to the member'), onChange: e => setText(e.target.value), onKeyDown: e => { if (e.key === 'Enter') send(); } }),
            h('label', { className: 'flex items-center gap-1' }, h(Checkbox, { checked: now, onChange: e => setNow(e.target.checked) }), l10n('workbench.ui.interrupt-now', 'Interrupt now')),
            h(SendButton, { disabled: !text.trim(), onClick: send })),
        sent ? h('div', { className: 'text-muted', 'data-member-post-sent': sent }, sent === 'now' ? l10n('workbench.ui.post-sent-now', 'Posted: the running turn stops at its next safe point and goes on with it') : l10n('workbench.ui.post-sent-queued', 'Posted: the next turn on the task starts with it')) : null);
}

/**
 * A thread whose agent is a CLI or a program on this computer: which, its sign-in's limits, and stop (safing) and close.
 * Its agent members at work are the Thread tab's Members (MembersInfo, `membersDetail`), not a part of the folded Run.
 */
function AgentInfo({ snap, workbench }) {
    return h(OneAgentInfo, { snap, workbench });
}
function OneAgentInfo({ snap, workbench }) {
    const [instances, setInstances] = useState(null), [programs, setPrograms] = useState(null), [note, setNote] = useState(null);
    useEffect(() => { let alive = true; workbench.runs.agents?.list().then(v => { if (alive) { setInstances(v.instances ?? []); setPrograms(v.programs ?? []); } }, () => { }); return () => { alive = false; }; }, [snap.chat?.length]);
    const route = snap.agent.route, shown = (instances ?? []).filter(c => route === 'auto' ? c.installed : c.route === route);
    const program = (programs ?? []).find(p => p.id === route);
    const act = f => () => void f().then(r => setNote(r?.stopped === false ? r.reason : null), e => setNote(e.message));
    return h('div', { className: 'flex flex-col gap-1' },
        h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.agent', 'Agent')),
        h('div', { 'data-thread-agent': route }, route === 'auto' ? l10n('workbench.ui.your-agent-clis-routed', 'Your agent CLIs, routed') : program?.label ?? shown[0]?.label ?? route),
        program?.family === 'realtime' ? h(LiveInfo, { program, runId: snap.run.id }) : program ? h('div', { className: 'text-xs' }, program.model
            ? l10n('workbench.ui.one-task-model-experimental-as-principal', '{model} · one task a turn ({tasks}) · experimental · acts as {principal}', { model: program.model, tasks: program.tasks.join(', '), principal: program.principal })
            : l10n('workbench.ui.no-model-experimental-as-principal', 'No model · experimental · acts as {principal}', { principal: program.principal })) : null,
        // i18n-ignore: the limits and the mode word as the host reports them
        shown.map(c => h('div', { key: c.id, className: 'text-xs', 'data-thread-instance': c.id }, `${instanceWords(c)}${limitWords(c.limit) ? ` · ${limitWords(c.limit)}` : ''} · ${c.mode}`)),
        h(SupervisorInfo, { snap, workbench, instances, onNote: setNote }),
        snap.run.ended ? null : h('div', { className: 'flex gap-2' },
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: act(() => workbench.runs.agents.stop(snap.run.address ?? snap.run.id)) }, l10n('workbench.ui.stop-the-turn', 'Stop the turn')),
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: act(() => workbench.runs.agents.close(snap.run.address ?? snap.run.id)) }, l10n('workbench.ui.close-the-thread', 'Close the thread'))),
        note ? h('div', { className: 'text-muted text-xs' }, note) : null);
}

/**
 * Who supervises the thread's agent (docs/questions.md): the agent or person that answers the questions it asks of
 * role:supervisor. Naming one is a person's act, a change of the agent's membership in members.jsonl.
 */
function SupervisorInfo({ snap, workbench, instances, onNote }) {
    const run = snap.run.address ?? snap.run.id, self = (instances ?? []).find(c => c.route === snap.agent.route);
    // The choice shows at once; members.jsonl says it when the run is read again.
    const [named, setNamed] = useState(null);
    if (!self || snap.run.ended || !workbench.runs.agents?.supervise)
        return null;
    let memberships = [];
    try { memberships = membershipsOf(snap.members ?? []); }
    catch { /* members that do not fold name no supervisor */ }
    const current = named ?? memberships.find(m => m.key === self.principal)?.supervisor ?? '';
    const person = workbench.runs.me?.() ?? 'person:local';
    const others = (instances ?? []).filter(c => c.principal !== self.principal && c.installed);
    return h('label', { className: 'flex flex-wrap items-center gap-2 text-xs' }, l10n('workbench.ui.its-supervisor', 'Its supervisor'),
        h('select', { className: `${fieldSmall} max-w-full`, 'aria-label': l10n('workbench.ui.the-agent-s-supervisor', 'The agent\'s supervisor'), 'data-thread-supervisor': current, value: current, onChange: e => { const to = e.target.value; if (!to) return; setNamed(to); void workbench.runs.agents.supervise(run, self.id, to).then(() => onNote(null), err => { setNamed(null); onNote(err.message); }); } },
            h('option', { value: '' }, l10n('workbench.ui.no-supervisor-any-person-answers', 'Nobody named: any person answers')),
            h('option', { value: person }, l10n('workbench.ui.you-a-person', 'You')),
            others.map(c => h('option', { key: c.id, value: c.principal }, instanceWords(c)))));
}

/** A realtime agent's line, and its live session when one is open: what it takes, and the end of it. */
function LiveInfo({ program, runId }) {
    const s = useLiveSession(runId);
    const u = useLiveUnits(runId), [pick, setPick] = useState(''), [config, setConfig] = useState({});
    const media = s ? s.media.map(m => m === 'mic' ? l10n('workbench.ui.voice', 'Voice') : m === 'camera' ? l10n('workbench.ui.camera', 'Camera') : m === 'screen' ? l10n('workbench.ui.screen', 'Screen') : l10n('workbench.ui.unit-uid-channel', '{uid} ({channel})', { uid: m.ref.split('#').pop(), channel: m.channel })).join(', ') : '';
    const key = x => `${x.ref}|${x.channel}`;
    const choice = u.units.find(x => key(x) === pick) ?? u.units.find(x => !u.given.includes(key(x))) ?? u.units[0] ?? null;
    return h(Fragment, null,
        h('div', { className: 'text-xs' }, program.realtime?.in.includes('video') ? l10n('workbench.ui.realtime-model-experimental-as-principal', '{model} · live voice and video · experimental · acts as {principal}', { model: program.model, principal: program.principal }) : l10n('workbench.ui.realtime-voice-model-experimental-as-principal', '{model} · live voice · experimental · acts as {principal}', { model: program.model, principal: program.principal })),
        program.needs ? h('div', { className: 'text-warn text-xs' }, l10n('workbench.ui.needs-keys-on-this-computer', 'Needs {keys} on this computer', { keys: program.needs.join(', ') })) : null,
        s ? h('div', { className: 'flex items-center gap-2 text-xs', 'data-live-session': s.status },
            h('span', { className: s.status === 'live' ? 'text-good' : 'text-muted' }, s.status === 'live' ? l10n('workbench.ui.live-media', 'Live: {media}', { media }) : l10n('workbench.ui.connecting', 'Connecting…')),
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: s.stop }, l10n('workbench.ui.end-the-live-session', 'End the live session'))) : null,
        // While a voice session is live the prompt bar shows its level and its stop: video is added or taken away here.
        s && program.realtime?.in.includes('video') ? h('div', { className: 'flex gap-2' },
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: () => s.toggle('camera') }, s.media.includes('camera') ? l10n('workbench.ui.stop-the-camera', 'Stop the camera') : l10n('workbench.ui.show-the-camera-2', 'Show the camera')),
            h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: () => s.toggle('screen') }, s.media.includes('screen') ? l10n('workbench.ui.stop-sharing-the-screen', 'Stop sharing the screen') : l10n('workbench.ui.share-the-screen-2', 'Share the screen'))) : null,
        // A unit of the thread's world: its state goes to the agent and its tools act through the control path, as the
        // agent; a unit's camera channel goes to the agent as video, at the plan's fps.
        u.units.length ? h('div', { className: 'flex flex-wrap items-center gap-2', 'data-live-units': '' },
            h('select', { className: fieldSmall, 'aria-label': l10n('workbench.ui.a-unit-for-the-agent', 'A unit for the agent'), value: choice ? `${choice.ref}|${choice.channel}` : '', onChange: e => setPick(e.target.value) },
                u.units.map(x => h('option', { key: `${x.ref}|${x.channel}`, value: `${x.ref}|${x.channel}` }, l10n('workbench.ui.unit-name-channel-format', '{name} · {channel} ({format})', { name: x.name, channel: x.channel, format: x.format })))),
            // What the unit's driver asks for (a camera's device key, a port): given with the unit, never recorded.
            choice && !u.given.includes(key(choice)) ? (choice.config ?? []).map(f => h('input', { key: f.key, className: `${fieldSmall} w-36`, type: f.secret ? 'password' : f.type === 'number' ? 'number' : 'text', ...(f.secret ? { autocomplete: 'new-password', 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true', 'data-form-type': 'other' } : {}), 'aria-label': f.label, placeholder: f.label, value: config[f.key] ?? '', onChange: e => setConfig({ ...config, [f.key]: f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value }) })) : null,
            choice && u.given.includes(key(choice))
                ? h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', onClick: () => u.take(choice) }, choice.medium === 'video' ? l10n('workbench.ui.stop-showing-the-unit-s-camera', 'Stop showing the unit\'s camera') : l10n('workbench.ui.take-the-unit-back', 'Take the unit back'))
                : h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 border px-2 text-xs', disabled: !choice, onClick: () => choice && u.give(choice, Object.fromEntries(Object.entries(config).filter(([k, v]) => v !== '' && (choice.config ?? []).some(f => f.key === k)))) }, choice?.medium === 'video' ? l10n('workbench.ui.show-the-agent-the-unit-s-camera', 'Show the agent the unit\'s camera') : l10n('workbench.ui.give-the-agent-the-unit', 'Give the agent the unit'))) : null);
}

function RunThread({ runId, first, workbench }) {
    const [snap, setSnap] = useState(first);
    useEffect(() => workbench.runs?.onChange(() => void workbench.runs.snapshot(runId).then(setSnap, () => { })), [runId]);
    // The local host, not this page, writes a thread with an agent CLI: the drive's watch of the run's own folder says
    // when it wrote a turn, a member or a mount, and the run is read again then (the host pushes; no timer).
    const runAt = snap.run.address ?? runId;
    useEffect(() => { if (!first.agent)
        return undefined; return workbench.runs?.watch?.(runAt, () => void workbench.runs.snapshot(runId).then(setSnap, () => { })); }, [runId, runAt]);
    const names = useMemberNames(snap, workbench);
    const thread = useMemo(() => runThreadView(snap, names), [snap, names]);
    // The Thread tab (docs/home.md § Threads) is the theater's one right-dock tab; this run gives it its members,
    // sources, what needs the person and its Run section, from the run's files.
    const questions = useRunQuestions(runId, workbench);
    const pending = useLocalPendingConstraints(snap, workbench.runs?.agents ?? null);
    const addAgents = useAgentChoices(snap, workbench);
    const attached = useRunAttachments(snap, workbench);
    const threadTab = useMemo(() => ({
        members: threadMembers(snap, names),
        addAgents,
        sources: [...threadSources(snap, workbench), ...attached.rows],
        needsYouCount: questions.count + pending.count,
        needsYou: h(Fragment, null, questions.node, pending.node),
        run: h(RunInfo, { snap, workbench }),
        // Its agent members at work and the control that adds one: under the members' rows, always drawn.
        membersDetail: h(MembersInfo, { snap, workbench }),
        // The dock shows the tab outside this page's tree: its Sources + attaches through this run all the same.
        runSources: attached.sources,
    }), [snap, names, addAgents, attached.rows, attached.sources, questions.count, questions.node, pending.count, pending.node]);
    // A file the thread made or touched opens beside the thread: a split on a desktop, the stack on a phone.
    const onOpenFile = useCallback(path => workbench.openFile?.(path, undefined, { beside: true }), [workbench]);
    // A machine a step acted on, by its unit's address: its world in the world view, the unit selected.
    const onOpenUnit = useCallback(unit => workbench.openUnit?.(unit), [workbench]);
    return h(RunSourcesContext.Provider, { value: attached.sources }, h('div', { className: 'h-full min-h-0' }, h(KeepOffer, { runId, workbench }), h(ThreadTheater, { thread, wsUrl: runSocketUrl(runId), role: snap.live ? 'owner' : 'viewer', launchables: [], snapshotSources: [], initialMessages: [], suggestionsFrom: { kind: 'run', runId }, threadTab, onOpenFile, onOpenUnit })));
}

/**
 * The run's people and agents as the Thread tab's Members: everyone who is a member now, then those who joined and
 * left ("Left"). A member's live state (Working, Done, Interrupted …) is the socket's, read from its turns.
 */
function threadMembers(snap, names = null) {
    const records = snap.members ?? [], now = membersAt(records), ever = new Map();
    for (const r of records) {
        if (r.event !== 'join')
            continue;
        let m;
        try { m = memberOf(r); }
        catch { continue; }
        if (m.kind === 'person' || m.kind === 'agent')
            ever.set(m.id, m.kind);
    }
    const current = new Set([...now.people, ...now.agents]);
    return [...now.people, ...now.agents, ...[...ever.keys()].filter(id => !current.has(id))].map(id => ({ id, name: ever.get(id) === 'agent' || now.agents.includes(id) ? memberName(id, names) : id, state: current.has(id) ? null : 'left' }));
}

/** What the run can read and use: the file it is of, and the units placed in it. */
function threadSources(snap, workbench) {
    const rows = [], now = membersAt(snap.members ?? []);
    if (snap.of)
        rows.push({ id: snap.of.id, kind: 'file', name: snap.of.world ? `${snap.of.name} (${fileWord(snap.of)})` : snap.of.name, title: snap.of.id, onOpen: snap.of.world ? () => workbench.runs?.openWorld(snap.of.id) : () => workbench.openFile?.(snap.of.id, undefined, { beside: true }) });
    for (const u of now.units)
        rows.push({ id: u.uid, kind: 'machine', name: u.uid, title: u.device, status: u.channels.length ? u.channels.join(', ') : undefined });
    return rows;
}

/** A run's attachments.tsx before anything is attached: what its first attach writes. */
const NO_ATTACHMENTS = 'export default () => (\n  <attachments>\n  </attachments>\n);\n';
/** The tags of attachments.tsx that are the thread's sources, and how each shows in Sources. */
const SOURCE_TAGS = { file: 'file', connection: 'connection', skill: 'skill', app: 'app', machine: 'machine' };

/**
 * What is attached to the run (its attachments.tsx: files, connections, skills, apps; docs/worlds-and-runs.md § a
 * thread's configuration) as Sources rows, and the Sources menu's attach for this run (SourcesMenu's
 * RunSourcesContext): an attach writes one element into the file, through the grammar (jsx-source), so the code stays
 * the one record of it. The file is read again after each attach and whenever the run is read again.
 */
function useRunAttachments(snap, workbench) {
    const runAt = snap.run.address ?? null, file = runAt ? `${runAt}/attachments.tsx` : null;
    const [text, setText] = useState(null), [nonce, setNonce] = useState(0);
    const read = useCallback(async () => {
        const loc = file ? workbench.locate?.(file) : null;
        if (!loc)
            return { loc: null, text: null, version: null };
        // A run with nothing attached yet has no file: a drive says so as ENOENT, the host's as a 404.
        const r = await loc.source.read(loc.path).catch(e => { if (e?.code === 'ENOENT' || e?.status === 404)
            return null; throw e; });
        return { loc, text: r ? new TextDecoder().decode(r.bytes) : null, version: r?.version ?? null };
    }, [file]);
    useEffect(() => { let alive = true; read().then(v => { if (alive) setText(v.text); }, () => { }); return () => { alive = false; }; }, [read, snap, nonce]);
    const rows = useMemo(() => {
        if (!text || !file)
            return [];
        const units = workbench.runs?.units?.() ?? [];
        return staticElements(text).filter(e => SOURCE_TAGS[e.tag] && typeof (e.props.ref ?? e.props.id) === 'string').map(e => {
            const ref = e.props.ref ?? e.props.id, at = e.tag === 'file' || e.tag === 'skill' ? resolveRef(file, ref) : null;
            if (e.tag === 'machine') {
                // A unit by its address (its world resolved as a file's ref is), named as its world names it; it opens there.
                const hash = typeof e.props.ref === 'string' ? ref.lastIndexOf('#') : -1;
                const address = hash > 0 ? `${resolveRef(file, ref.slice(0, hash))}${ref.slice(hash)}` : null;
                const unit = address ? units.find(u => u.address === address) : null;
                return { id: ref, kind: 'machine', name: unit?.name ?? (address ? address.slice(address.lastIndexOf('#') + 1) : ref), title: address ?? ref, onOpen: address ? () => workbench.openUnit?.(address) : undefined };
            }
            return { id: ref, kind: SOURCE_TAGS[e.tag], name: at ? nameOf(at) : ref, title: at ?? ref, onOpen: at ? () => workbench.openFile?.(at, undefined, { beside: true }) : undefined };
        });
    }, [text, file, snap]);
    const sources = useMemo(() => !file || snap.run.ended ? null : {
        // The machines this computer's worlds place (each unit by its address): the menu's Add a machine lists them,
        // with the account's own machines after them.
        units: (workbench.runs?.units?.() ?? []).map(u => ({ ref: u.address, name: u.name, world: u.world })),
        /** `key`: the attribute that names it (`ref`, or `id` for an account's machine). */
        async attach(tag, ref, key = 'ref') {
            const { loc, text: now, version } = await read();
            if (!loc?.source.write)
                throw Error(l10n('workbench.ui.run-attachments-not-writable', 'This run\'s folder cannot be written from here'));
            const source = now ?? NO_ATTACHMENTS, els = scanJsx(source), parent = els.find(e => e.tag === 'attachments');
            if (!parent)
                throw Error(l10n('workbench.ui.run-attachments-no-element', '{file} declares no <attachments>', { file: nameOf(file) }));
            const kids = els.filter(e => e.parent === parent.index);
            if (staticElements(source).some(e => e.tag === tag && e.props[key] === ref))
                return;
            const next = applyEdits(source, [insertChild(source, parent, null, `<${tag} ${attributeText(key, ref)} />`, kids)]);
            await loc.source.write(loc.path, new TextEncoder().encode(next), { expect: now === null ? null : version });
            setNonce(n => n + 1);
        },
    }, [file, read, snap]);
    return { rows, sources };
}

/** The agents of this computer that may join the run (members.jsonl), as the Members "+" menu's rows. */
function useAgentChoices(snap, workbench) {
    const run = snap.run.address ?? snap.run.id, [instances, setInstances] = useState([]);
    useEffect(() => {
        let alive = true;
        workbench.runs?.agents?.list().then(v => { if (alive) setInstances((v.instances ?? []).filter(c => c.installed && c.signedIn === true)); }, () => { });
        return () => { alive = false; };
    }, [run]);
    return useMemo(() => {
        if (snap.run.ended || !workbench.runs?.agents)
            return [];
        const joined = new Set(membersAt(snap.members ?? []).agents.map(a => a.split('@')[0]));
        return instances.filter(c => !joined.has(c.id)).map(c => ({ label: instanceWords(c), onSelect: () => void workbench.runs.agents.join(run, c.id) }));
    }, [instances, snap, run]);
}

/** A guest's thread offers to keep what its prompt made (workbench/keep-guest-work.js): the shell's element, while it is offered. */
function KeepOffer({ runId, workbench }) {
    const [offer, setOffer] = useState(null);
    useEffect(() => workbench.runs?.keep?.(runId, setOffer), [runId]);
    const hostRef = useCallback(node => { if (node && offer) node.replaceChildren(offer); }, [offer]);
    return offer ? h('div', { ref: hostRef, className: 'keep-offer-slot' }) : null;
}

/** The questions asked in this run that wait for the person: the Thread tab's Needs you shows them while there are any. */
function useRunQuestions(runId, workbench) {
    const [seen, setSeen] = useState(null), setup = workbench.runs?.questions?.() ?? null;
    const view = useMemo(() => setup ? questionsView({ ...setup, only: askedIn(runId), onCount: (n, a) => setSeen(s => (s && s.n === n && s.a === a ? s : { n, a })) }) : null, [runId]);
    useEffect(() => () => view?.dispose(), [view]);
    const hostRef = useCallback(node => { if (node && view) node.append(view.el); }, [view]);
    const count = seen?.n ?? 0;
    const node = useMemo(() => view && count > 0 ? h('div', { ref: hostRef, 'data-run-questions': count }) : null, [view, count, hostRef]);
    return { count, node };
}

/** How often a run's agents' constraint states are read again while it is open. */
const PENDING_MS = 15000;

/**
 * The same ask for a run held by this computer (docs/agent-bootstrap.md § reconciling a pending outcome): its agents'
 * constraint reservations are in the host's protected file, which the page reads and states through the host's
 * `/agents/constraints` door. Only the page asks, so an agent cannot clear its own reservation; locally the state is
 * kept per agent principal, and a run shows the members it has joined.
 */
function useLocalPendingConstraints(snap, client) {
    const members = useMemo(() => membersAt(snap.members ?? []).agents, [snap.members]);
    // A member is named in members.jsonl by its agent id; its constraint state is kept under the principal.
    const keys = members.map(id => `agent:${id}`).join('|'), [rows, setRows] = useState([]), [evidence, setEvidence] = useState({});
    const [busy, setBusy] = useState(null), [error, setError] = useState(null);
    useEffect(() => {
        if (!client || !keys) {
            setRows([]);
            return;
        }
        let alive = true;
        const read = async () => {
            const states = new Map();
            // A member whose state cannot be read names no reservation: an agent that is not constrained is not blocked.
            await Promise.all(keys.split('|').map(async principal => {
                try {
                    states.set(principal, await client.agentConstraints(principal));
                }
                catch { }
            }));
            if (alive)
                setRows(blockedAgents(keys.split('|').map(principal => ({ id: principal, name: principal.slice('agent:'.length) })), principal => states.get(principal)));
        };
        const tick = () => void read().catch(e => { if (alive)
            setError(e.message); });
        tick();
        const timer = setInterval(tick, PENDING_MS);
        return () => { alive = false; clearInterval(timer); };
    }, [keys, client]);
    const state = async (row, outcome) => {
        setBusy(row.id);
        setError(null);
        try {
            await client.reconcileAgentConstraint({ agent: row.id, token: row.token, outcome, evidence: (evidence[row.id] ?? '').trim() });
            setEvidence({ ...evidence, [row.id]: '' });
            setRows(rows.filter(r => r.id !== row.id));
        }
        catch (e) {
            setError(e.message);
        }
        finally {
            setBusy(null);
        }
    };
    const node = useMemo(() => rows.length ? h(PendingAsk, { rows, evidence, setEvidence, busy, error, state }) : null, [rows, evidence, busy, error]);
    return { count: rows.length, node };
}

/** Needs you's constraints: one card an agent, each with the evidence field and the two statements only a person may make. */
function PendingAsk({ rows, evidence, setEvidence, busy, error, state }) {
    return h(Inspector, { label: l10n('workbench.ui.waiting-on-you', 'Waiting on you') },
        h(InspectorEmpty, null, l10n('workbench.ui.an-agent-s-device-action-was', 'An agent dispatched a device action and never got an answer. Until you say what happened, that agent may not act again.')),
        error ? h(InspectorEmpty, { className: 'text-bad' }, error) : null,
        rows.map(row => h(InspectorSection, { key: row.id, id: row.id, title: row.action
                ? l10n('workbench.ui.agent-action-outcome-unknown', '{name}: {action}, outcome unknown', { name: row.name, action: row.action })
                : l10n('workbench.ui.agent-an-action-outcome-unknown', '{name}: an action, outcome unknown', { name: row.name }) },
            row.machines.length ? h('div', { className: 'text-muted pb-1.5 text-[11px]' }, row.machines.map(m => l10n('workbench.ui.constraint-at-state', '{machine} at {state}', { machine: m.name, state: m.state })).join(' · ')) : null,
            h('input', { className: `${fieldSmall} h-6 w-full`, placeholder: l10n('workbench.ui.the-evidence-what-you-saw', 'The evidence: what you saw happen'), value: evidence[row.id] ?? '', onChange: e => setEvidence({ ...evidence, [row.id]: e.target.value }), 'aria-label': l10n('workbench.ui.evidence', 'Evidence') }),
            h('div', { className: 'flex items-center justify-end gap-0.5 pt-1.5' },
                h(IconAction, { label: l10n('workbench.ui.it-ran', 'It ran'), disabled: busy === row.id || !(evidence[row.id] ?? '').trim(), onClick: () => void state(row, 'success') }, h(KitIcon.Check)),
                h(IconAction, { label: l10n('workbench.ui.it-did-not-run', 'It did not run'), tone: 'danger', disabled: busy === row.id || !(evidence[row.id] ?? '').trim(), onClick: () => void state(row, 'failure') }, h(KitIcon.X)),
                busy === row.id ? h('span', { className: 'text-muted text-xs' }, l10n('workbench.ui.stating', 'Stating…')) : null))),
        h(InspectorEmpty, null, l10n('workbench.ui.only-the-account-s-person-may', 'Only the account\'s person may state this: it moves which action the machine allows next.')));
}

/** The sessionStorage key app.js (connectDeepLinks) puts a `?prompt=` link's words under for the next composer. */
const HANDED_PROMPT = 'commandagi-prompt';

/**
 * A folder with no world (a new account's home): the page does not end there. It takes the person's words and starts
 * a thread with them through the door the home's prompt bar uses (`/app/new?intent=<words>`; a guest's words are kept
 * through the sign-in: app.js navigatePage).
 */
function AskWithoutWorld({ workbench, words }) {
    const [ask, setAsk] = useState(words);
    const go = () => { if (ask.trim()) workbench.navigate(`/app/new?intent=${encodeURIComponent(ask.trim())}`); };
    return h('form', { className: 'flex flex-wrap items-center gap-2 text-sm', 'data-thread-without-world': '', onSubmit: e => { e.preventDefault(); go(); } },
        h('p', { className: 'text-muted w-full text-sm' }, l10n('workbench.ui.thread-without-a-world', 'This folder has no world yet. Say what you want, and an agent starts on it.')),
        h('input', { className: `${field} min-w-[12rem] flex-1`, autoFocus: true, value: ask, onChange: e => setAsk(e.target.value), placeholder: l10n('workbench.ui.ask-an-agent-to-do-something', 'Ask an agent to do something…'), 'aria-label': l10n('workbench.ui.prompt', 'Prompt') }),
        h('button', { type: 'submit', className: 'border-line hover:border-line-strong h-8 border px-3', disabled: !ask.trim() }, l10n('workbench.ui.start-a-thread', 'Start a thread')));
}

function NewThread({ workbench, onStarted }) {
    const worlds = workbench.runs?.worlds() ?? [];
    const free = worlds.filter(w => !w.open);
    // The worlds are read by running their code, so they can arrive after the first render: until one is picked, the
    // choice is the first free world there is now.
    const [picked, setWorld] = useState('');
    const world = worlds.some(w => w.id === picked) ? picked : free[0]?.id ?? '';
    const [title, setTitle] = useState('');
    // A public site's prompt box hands its words to the shell (app.js `?prompt=`): they wait in the thread's first
    // message until one Enter sends them. Read in the initializer, cleared after mount (a strict-mode double init
    // would otherwise lose them).
    const [ask, setAsk] = useState(() => { try { return sessionStorage.getItem(HANDED_PROMPT); } catch { return null; } });
    useEffect(() => { try { sessionStorage.removeItem(HANDED_PROMPT); } catch { } }, []);
    // A physical world's thread says its reality only when the person picks one (physical: the agent is granted the
    // world's units); else it has none until a channel joins it.
    const [reality, setReality] = useState('');
    const physical = !!worlds.find(w => w.id === world)?.real;
    // The thread's agent: one joining over MCP (none here), or one of this computer's agent CLIs (agents.js).
    const [agent, setAgent] = useState('');
    const [instances, setInstances] = useState(null), [programs, setPrograms] = useState([]);
    useEffect(() => { let alive = true; workbench.runs?.agents?.list().then(v => { if (alive) { setInstances(v.instances ?? []); setPrograms(v.programs ?? []); } }, () => alive && setInstances([])); return () => { alive = false; }; }, []);
    const [busy, setBusy] = useState(false), [error, setError] = useState(null);
    // Nothing tells this page that a world was read (onChange is for runs), so an empty list is read again until one arrives.
    const [, reread] = useState(0);
    useEffect(() => {
        if (worlds.length)
            return;
        const timer = setInterval(() => reread(n => n + 1), 500);
        return () => clearInterval(timer);
    }, [worlds.length]);
    // Openers grounded in the chosen world: its units, its runs, what was interrupted (core suggestions.js).
    const openers = useActionSuggestions({ kind: 'world', worldId: world }, !!workbench.runs && !!world);
    if (!workbench.runs)
        return null;
    if (!worlds.length)
        return h(AskWithoutWorld, { workbench, words: ask ?? '' });
    const start = async (opener) => {
        setBusy(true);
        setError(null);
        try {
            const named = title.trim() || (typeof opener === 'string' ? opener.slice(0, 120) : '');
            if (agent) {
                // The local host holds the thread and runs its agent's turns; the opener is its first turn.
                // The host answers the run and its address: the page opens it by id, and names it to the host by address.
                const { run, address } = await workbench.runs.agents.start(world, agent, named, physical ? reality || undefined : undefined);
                onStarted(run.id);
                if (typeof opener === 'string')
                    void workbench.runs.agents.turn(address, opener, () => { }).catch(e => setError(e.message));
                return;
            }
            const id = await workbench.runs.startThread(world, named, physical ? reality || null : null);
            if (typeof opener === 'string')
                await workbench.runs.say(id, opener);
            onStarted(id);
        }
        catch (e) {
            setError(e.message);
        }
        finally {
            setBusy(false);
        }
    };
    return h('div', { className: 'flex flex-wrap items-center gap-2 text-sm' },
        h('select', { className: field, value: world, onChange: e => setWorld(e.target.value), 'aria-label': l10n('workbench.ui.world', 'World') }, worlds.map(w => h('option', { key: w.id, value: w.id, disabled: !!w.open }, `${w.name} (${fileWord(w)})${w.open ? l10n('workbench.ui.has-an-open-run', ' · has an open run') : ''}`))),
        physical ? h('select', { className: field, value: reality, onChange: e => setReality(e.target.value), 'aria-label': l10n('workbench.ui.the-thread-s-reality', 'The thread\'s reality') },
            h('option', { value: '' }, l10n('workbench.ui.reality-when-a-channel-joins', 'Reality: when a channel joins')),
            h('option', { value: 'physical' }, l10n('workbench.ui.real-hardware', 'Real hardware')),
            h('option', { value: 'simulation' }, l10n('workbench.ui.its-simulation', 'Its simulation'))) : null,
        workbench.runs.agents ? h('select', { className: field, value: agent, onChange: e => setAgent(e.target.value), 'aria-label': l10n('workbench.ui.the-thread-s-agent', 'The thread\'s agent') },
            h('option', { value: '' }, l10n('workbench.ui.agents-join-over-mcp', 'Agents join over MCP')),
            h('option', { value: 'auto', disabled: !(instances ?? []).some(c => c.installed && c.signedIn === true) }, l10n('workbench.ui.your-agent-clis-routed-by-plan', 'Your agent CLIs (routed by what is left on each plan)')),
            // Each agent instance a thread here may run: each CLI's base and the forks along this folder's search path.
            (instances ?? []).map(c => h('option', { key: c.id, value: c.route, disabled: !c.installed || c.signedIn !== true }, instanceWords(c))),
            programs.map(p => h('option', { key: p.id, value: p.id, disabled: !!p.needs }, p.family === 'realtime' ? (!p.realtime?.in.includes('video') ? (p.needs ? l10n('workbench.ui.label-realtime-voice-needs-key', '{label} · live voice, experimental · needs {keys} on this computer', { label: p.label, keys: p.needs.join(', ') }) : l10n('workbench.ui.label-realtime-voice-experimental', '{label} · live voice, experimental', { label: p.label })) : p.needs ? l10n('workbench.ui.label-realtime-needs-key', '{label} · live voice and video, experimental · needs {keys} on this computer', { label: p.label, keys: p.needs.join(', ') }) : l10n('workbench.ui.label-realtime-experimental', '{label} · live voice and video, experimental', { label: p.label }))
                : !p.model ? l10n('workbench.ui.label-no-model-experimental', '{label} · no model, experimental', { label: p.label })
                : p.needs ? l10n('workbench.ui.label-one-task-needs-key', '{label} · {tasks}, experimental · needs {keys} on this computer', { label: p.label, tasks: p.tasks.join(', '), keys: p.needs.join(', ') })
                    : l10n('workbench.ui.label-one-task-experimental', '{label} · {tasks}, experimental', { label: p.label, tasks: p.tasks.join(', ') })))) : null,
        ask !== null ? h('form', { className: 'flex w-full', onSubmit: e => { e.preventDefault(); if (ask.trim() && !busy && world && (agent || free.some(w => w.id === world))) void start(ask.trim()); } },
            h('input', { className: `${field} min-w-[12rem] flex-1`, autoFocus: true, value: ask, onChange: e => setAsk(e.target.value), placeholder: l10n('workbench.ui.ask-an-agent-to-do-something', 'Ask an agent to do something…'), 'aria-label': l10n('workbench.ui.prompt', 'Prompt') })) : null,
        h('input', { className: `${field} min-w-[12rem] flex-1`, placeholder: l10n('workbench.ui.title-optional', 'Title (optional)'), value: title, onChange: e => setTitle(e.target.value), 'aria-label': l10n('workbench.ui.thread-title', 'Thread title') }),
        h('button', { type: 'button', className: 'border-line hover:border-line-strong h-8 border px-3', disabled: busy || !world || (!agent && !free.some(w => w.id === world)), onClick: () => void start(ask?.trim() || undefined) }, busy ? l10n('workbench.ui.starting', 'Starting…') : l10n('workbench.ui.start-a-thread', 'Start a thread')),
        error ? h('div', { className: 'text-bad w-full' }, error) : null,
        agent || free.some(w => w.id === world) ? h(ActionSuggestions, { className: 'w-full max-w-2xl', prompts: openers.prompts, loading: openers.loading, surface: 'workbench-threads', onPick: p => void start(p) }) : null);
}

/**
 * A new thread of this folder (`/app/threads/new`, the Threads Home's Blank): a run of one of its worlds, with its
 * reality and its agent (one joining over MCP, or one of this computer's agent CLIs), and an opener.
 */
function NewThreadPage({ workbench }) {
    const open = id => workbench.navigate(`/run/${encodeURIComponent(id)}`);
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6' },
        h('h2', { className: 'text-text-strong text-sm font-medium' }, l10n('workbench.ui.start-a-thread', 'Start a thread')),
        h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.a-thread-is-a-conversation', 'A thread is a conversation with an agent in one of your worlds. Everything it does is recorded beside that world.')),
        !workbench.runs ? h('p', { className: 'text-muted text-sm' }, l10n('workbench.ui.no-project-is-open-in-this', 'No project is open in this pane.')) : h(NewThread, { workbench, onStarted: open }));
}

export default pageApp({
    home: '/app/threads',
    routes: [
        // `/app/threads` is the shell's Home (docs/home.md § Threads): "My Threads", a live thread's state in its row.
        { pattern: '/app/threads/new', render: ({ workbench }) => h(NewThreadPage, { workbench }) },
        { pattern: '/app/threads/live/:id', render: ({ params, workbench }) => h(LiveThread, { id: params.id, workbench }) },
        // A run's conversation in the theater. Cloud-thread features (Model-Fabric wiring, the knowledge graph, sharing
        // and access, launching computers, snapshots, pausing a cloud agent loop) are not offered here.
        { pattern: '/run/:id', hide: { panels: ['sim-editor', 'thread-memories', 'thread-wiring'], actions: ['thread-options', 'pause', 'resume', 'panel', 'index-status'] }, async render({ params, workbench, platform }) {
                // An id no run here has is a cloud thread's, when an account is linked (a task's `threadId` names either):
                // its run opens by its address, the run.json in its owner's Drive.
                const cloud = async () => {
                    // A thread made a moment ago (the start page sends its person straight here) is not always
                    // readable at once: it is asked for again for three seconds before "not found" is said.
                    let thread = null;
                    for (let tries = 0; tries < 7 && !thread?.run; tries++) {
                        if (tries)
                            await new Promise(r => setTimeout(r, 500));
                        thread = await threadsApi.get(params.id, platform.account.id).catch(() => null);
                    }
                    return thread?.run ? Object.assign(Error(params.id), { digest: 'NEXT_REDIRECT', href: fileHref(thread.run) }) : Object.assign(Error(params.id), { digest: 'NEXT_NOT_FOUND' });
                };
                if (!workbench.runs) {
                    if (platform?.state === 'linked')
                        throw await cloud();
                    return h(Notice, { title: l10n('workbench.ui.no-project', 'No project'), body: l10n('workbench.ui.this-pane-has-no-project-whose', 'This pane has no project whose runs it could read.') });
                }
                const snap = await workbench.runs.snapshot(params.id).catch(async e => { if (e.code === 'ENOENT' && platform?.state === 'linked')
                    throw await cloud(); throw Object.assign(Error(l10n('workbench.ui.run-id-message', 'Run {id}: {message}', { id: params.id, message: e.message })), e.code === 'ENOENT' ? { digest: 'NEXT_NOT_FOUND' } : {}); });
                return h(RunThread, { runId: params.id, first: snap, workbench });
            } },
        // A composer's prompt opens `/app/new?intent=…` (HeroPrompt): old StartingAgent starts a cloud thread with the
        // ask as its first message, then replaces itself with the thread's run (`/run/<id>`, which opens it by address).
        { pattern: '/app/new', needsAccount: true, page: () => import('@/routes/app/new/page') },
        // `/app/new/<kind>` — THE create verb, which mints a blank or a template copy and replaces to the document's
        // own URL. It lives under this app because `/app/new` does (apps.json `pages` picks the app by prefix, and a
        // prefix has one app); the page itself is the web app's. An app home's New row, the shell's + New and the
        // Skills launcher all navigate here, so a workbench that answers no page for it leaves all three dead.
        { pattern: '/app/new/:kind', needsAccount: true, page: () => import('@/routes/app/new/[kind]/page') }
    ]
});
