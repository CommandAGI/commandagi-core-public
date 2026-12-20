/**
 * Agents. The app's home is the shell's Home (docs/home.md § Agents): "My Agents" lists this computer's agents, the
 * account's and those that joined this folder's runs; a base's Fork is a suggestion and every agent of this computer has
 * Fork in its row's ⋯. An agent is its file, `agents/<name>/agent.tsx` (docs/agents.md § files): opening one opens that
 * file by its address, and the file opens here (apps.json: agents opens `/agent.tsx`, at `/app/agents/<address>`), as
 * the view of that agent: its name and file, its lineage (its harness, its base, the agents it was
 * forked from, its own forks), its threads sorted by the command center's rule (domain/world/command-center.js;
 * "running" alone never means working; with none, an empty list that starts one) with this folder's runs it joined, and its cost
 * and work. An account agent this computer does not list opens the same way, by its `agent.tsx` in the account's Drive,
 * and its view has the sections of its platform record too (agent-sections.jsx): pin, share and "start a thread with
 * this agent", its capabilities (ONE list of its skills, its integrations and its device integrations,
 * agent-capabilities.jsx; equipping writes its agent.tsx), memories, evals and activity. An agent known only from a run
 * it joined opens by the file its join named; one whose join named none opens at `/app/agents/agent:<id>`, which says
 * that its file is not shared here.
 *
 * The harnesses and bases are the shipped files (cloud://home/user-commandagi/global/agents/, each run in the page's code worker); the
 * account's own forks come from the platform (`GET /agents/lineage`, each with its file's `address`) when the host is
 * linked.
 */
import { createElement as h, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { pageApp, NotLinked } from '../pages.jsx';
import { MarkLoading } from '../mark-loading.jsx';
import { bucketThreads, lastActive, localAgents, BUCKETS } from '../../../../domain/world/command-center.js';
import { joinsOf, membersAt, messages as runMessages } from '../../../../domain/world/runs.js';
import { listUserThreads } from '@/lib/threads';
import { l10n } from '../../i18n.js';
import { fileHref, folderOf, isAddress, isShipped, nameOf, parseAddress } from '../../../../domain/world/addresses.js';
import { runCodeDocument } from '../../../../domain/document/code/documents.ts';
import { pageToken } from '../platform.js';
import { AgentProperties } from '../agent-properties.jsx';
import { PublishAction } from "@/components/PublishAction";
import { AgentActions, AgentActivity, AgentMemories, emptyList, listFrame, pill, section as toolSection, textLink, useStartThread } from './agent-sections.jsx';
import { AgentEvals } from './agent-evals.jsx';
import { AgentCapabilities } from './agent-capabilities.jsx';

const LABEL = () => ({ needs: l10n('workbench.ui.bucket-needs-you', 'Needs you'), working: l10n('workbench.ui.bucket-working', 'Working'), ready: l10n('workbench.ui.bucket-ready', 'Ready'), inactive: l10n('workbench.ui.bucket-inactive', 'Inactive') });
const ago = ms => { if (ms === null)
    return l10n('workbench.ui.never-active', 'Never active'); const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 90 ? l10n('workbench.ui.s-s-ago', '{s}s ago', { s }) : s < 5400 ? l10n('workbench.ui.round-min-ago', '{round} min ago', { round: Math.round(s / 60) }) : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const section = (title, ...children) => h('section', { className: 'flex flex-col gap-2', 'aria-label': title }, h('h2', { className: 'text-text-strong text-sm font-medium' }, title), ...children);
const muted = text => h('p', { className: 'text-muted text-sm' }, text);
// i18n-ignore: the key of the tab that shows every bucket, not a word
const ALL_TAB = 'all';
const VALID_TABS = new Set([ALL_TAB, ...BUCKETS]);
const normalizeTab = value => (VALID_TABS.has(value) ? value : ALL_TAB);
/** Whether a thread's or a run's member is this agent: by its id, or by its principal (`agent:<id>@<host>`). */
const isMe = (me, id) => !!id && (id === me.id || `agent:${id}` === me.principal || id === me.principal);
/** A link that opens a file by its address, or null when there is none. */
const opens = file => (file ? fileHref(file) : null);

/** What each bucket means (command-center.js), as its pill's tooltip. */
const MEANS = () => ({
    needs: l10n('workbench.ui.bucket-needs-you-means', 'Stopped on an error'),
    working: l10n('workbench.ui.bucket-working-means', 'Running, and active in the last 10 minutes'),
    ready: l10n('workbench.ui.bucket-ready-means', 'Running, and active today'),
    inactive: l10n('workbench.ui.bucket-inactive-means', 'Stopped, or quiet for more than a day'),
});
/**
 * The account's threads this agent is in, sorted into needs you / working / ready / inactive (command-center.js), and
 * this folder's runs it joined (from the files only). With no thread it is an empty list whose one link starts a
 * thread (`starting`: agent-sections.jsx useStartThread, for an account agent) or signs in; the pills are the buckets
 * that hold a thread, so an empty section has none.
 */
function AgentThreads({ me, platform, workbench, starting }) {
    const router = useRouter(), pathname = usePathname(), searchParams = useSearchParams();
    const urlTab = normalizeTab(searchParams?.get('tab'));
    const [threads, setThreads] = useState(null), [error, setError] = useState(null), [tab, setTabState] = useState(urlTab), [now, setNow] = useState(Date.now());
    useEffect(() => { setTabState(urlTab); }, [urlTab]);
    const setTab = next => {
        const value = normalizeTab(next);
        setTabState(value);
        if (!router?.replace)
            return;
        const params = new URLSearchParams(searchParams?.toString?.() ?? '');
        if (value === ALL_TAB)
            params.delete('tab');
        else
            params.set('tab', value);
        const qs = params.toString();
        const base = pathname || '/';
        router.replace(qs ? `${base}?${qs}` : base, { scroll: false });
    };
    const [runs, setRuns] = useState(null), [signingIn, setSigningIn] = useState(false);
    useEffect(() => {
        if (platform?.state !== 'linked')
            return;
        let alive = true;
        const load = () => listUserThreads(platform.account.id).then(t => { if (alive) {
            setThreads(t.filter(x => x.agents?.some(a => isMe(me, a.id) || (!!a.address && a.address === me.file) || a.name === me.name)));
            setNow(Date.now());
        } }, e => alive && setError(e.message));
        load();
        const timer = setInterval(load, 30000);
        return () => { alive = false; clearInterval(timer); };
    }, [platform?.state, me.id]);
    useEffect(() => {
        if (!workbench.runs)
            return;
        let alive = true;
        (async () => {
            const { runs: list } = await workbench.runs.list();
            const snaps = await Promise.all(list.slice(0, 40).map(r => workbench.runs.snapshot(r.run.id).catch(() => null)));
            return localAgents(snaps.filter(Boolean).map(s => ({ run: s.run, members: membersAt(s.members), memberships: joinsOf(s.members), messages: runMessages(s.chat) }))).find(a => isMe(me, a.id)) ?? null;
        })().then(a => alive && setRuns(a), () => alive && setRuns(null));
        return () => { alive = false; };
    }, [me.id]);
    const start = starting ? textLink(starting.busy ? l10n('workbench.ui.starting', 'Starting…') : l10n('workbench.ui.start-a-thread-capital', 'Start a thread'), () => void starting.start(), { disabled: starting.busy, 'data-threads-start': '' }) : null;
    const cloud = platform?.state !== 'linked'
        ? (signingIn ? h(NotLinked, { platform, what: l10n('workbench.ui.the-agent-s-threads', 'The agent\'s threads') })
            : emptyList(textLink(l10n('workbench.ui.sign-in-capital', 'Sign in'), () => setSigningIn(true), { 'data-threads-sign-in': '' })))
        : error ? h('p', { className: 'text-bad text-sm' }, error)
            : !threads ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…'))
                : !threads.length ? emptyList(start ?? l10n('workbench.ui.no-threads-yet', 'No threads yet'))
                    : (() => {
                        const buckets = bucketThreads(threads, now), held = BUCKETS.filter(b => buckets[b].length);
                        // A bucket that emptied while its pill was chosen shows every thread again.
                        const at = tab !== ALL_TAB && buckets[tab].length ? tab : ALL_TAB;
                        const shown = at === ALL_TAB ? BUCKETS.flatMap(b => buckets[b].map(t => [b, t])) : buckets[at].map(t => [at, t]);
                        return h('div', { className: 'flex flex-col gap-2', 'data-agent-threads': me.id },
                            held.length > 1 ? h('div', { className: 'flex flex-wrap gap-1', role: 'tablist' }, [ALL_TAB, ...held].map(b => pill({ key: b, selected: at === b, count: b === ALL_TAB ? threads.length : buckets[b].length, title: b === ALL_TAB ? undefined : MEANS()[b], onClick: () => setTab(b), 'data-bucket': b }, b === ALL_TAB ? l10n('workbench.ui.all', 'All') : LABEL()[b]))) : null,
                            h('ul', { className: listFrame }, shown.map(([b, t]) => h('li', { key: t.id },
                                h('button', { type: 'button', className: 'hover:bg-panel-2 flex w-full items-baseline gap-3 px-3 py-2 text-left text-sm', disabled: !t.run, onClick: () => t.run && workbench.navigate(fileHref(t.run)) },
                                    h('span', { className: `w-20 shrink-0 text-xs ${b === 'needs' ? 'text-bad' : b === 'working' ? 'text-accent' : 'text-muted'}`, title: MEANS()[b] }, LABEL()[b]),
                                    h('span', { className: 'text-text-strong min-w-0 flex-1 truncate' }, t.title),
                                    h('span', { className: 'text-muted min-w-0 max-w-[40%] shrink truncate text-xs' }, t.error?.text ?? t.lastEvent?.text ?? ''),
                                    h('span', { className: 'text-muted shrink-0 text-xs' }, ago(lastActive(t))))))));
                    })();
    // The runs of this folder it joined: there only when it joined one.
    const here = !workbench.runs || runs === null ? null
        : h('div', { className: 'flex flex-wrap items-baseline gap-2 text-sm', 'data-agent-runs': me.id },
            h('span', { className: 'text-muted min-w-0 flex-1 truncate text-xs' }, runs.lastSaid ? `“${runs.lastSaid.text}”` : l10n('workbench.ui.joined-said-nothing', 'Joined, said nothing')),
            runs.runs.slice(0, 8).map(r => h('button', { key: r, type: 'button', className: 'text-accent text-xs hover:underline', onClick: () => workbench.navigate(`/run/${encodeURIComponent(r)}`) }, r)));
    return h('div', { className: 'flex flex-col gap-4' },
        toolSection(l10n('workbench.ui.threads', 'Threads'), { 'data-agent-threads-section': '' }, cloud, starting?.note ? h('p', { className: 'text-bad text-xs', 'data-threads-start-note': '' }, starting.note) : null),
        here ? section(l10n('workbench.ui.runs-in-this-folder', 'Runs in this folder'), here) : null);
}

const HARNESS_FILE = /^agents\/harnesses\/([a-z0-9][a-z0-9-]*)\/harness\.tsx$/, BASE_FILE = /^agents\/([a-z0-9][a-z0-9-]*)\/agent\.tsx$/;
/** The shipped harnesses and base instances: each file of cloud://home/user-commandagi/global/agents/, run as code (its id is its folder). */
async function shippedAgents() {
    const list = await fetch('/fs/list/global.json').then(r => (r.ok ? r.json() : []), () => []);
    const run = async (e) => {
        const r = await fetch(e.url).catch(() => null);
        const text = r?.ok ? await r.text() : '';
        return (await runCodeDocument(e.path, text)).doc ?? {};
    };
    const harnesses = await Promise.all(list.filter(e => HARNESS_FILE.test(e.path)).map(async e => ({ id: HARNESS_FILE.exec(e.path)[1], ...(await run(e)) })));
    const bases = (await Promise.all(list.filter(e => BASE_FILE.test(e.path) && !e.path.startsWith('agents/harnesses/')).map(async e => ({ id: BASE_FILE.exec(e.path)[1], ...(await run(e)) })))).filter(b => b.harness);
    return { harnesses, bases };
}
const KIND = () => ({ cli: l10n('workbench.ui.harness-kind-cli', 'CLI'), api: l10n('workbench.ui.harness-kind-api', 'API'), program: l10n('workbench.ui.harness-kind-program', 'Program, no model') });
const kindOf = harness => harness.tasks?.length
    ? l10n('workbench.ui.harness-kind-api-one-task', 'API, one task a turn: {tasks}', { tasks: harness.tasks.join(', ') })
    : harness.realtime ? l10n('workbench.ui.harness-kind-api-live', 'API, live') : KIND()[harness.kind] ?? harness.kind ?? '';
const LIVE = () => ({ audio: l10n('workbench.ui.realtime-audio', 'Audio'), video: l10n('workbench.ui.realtime-video', 'Video'), text: l10n('workbench.ui.realtime-text', 'Text'), tools: l10n('workbench.ui.realtime-tools', 'Tool calls') });
/** What a realtime harness's file says its model does live (docs/realtime-agents.md § the harness declares it). */
function Live({ realtime: r }) {
    const words = list => list.map(x => LIVE()[x] ?? x).join(', ');
    const parts = [
        l10n('workbench.ui.realtime-takes-gives', 'Live: takes {takes} · gives {gives}', { takes: words(r.in ?? []), gives: words(r.out ?? []) }),
        r.fps ? l10n('workbench.ui.realtime-fps', 'At most {fps, plural, one {# frame} other {# frames}} a second', { fps: r.fps }) : null,
        r.hz ? l10n('workbench.ui.realtime-hz', 'At most {hz, plural, one {# action} other {# actions}} a second', { hz: r.hz }) : null,
        r.minutes ? l10n('workbench.ui.realtime-minutes', 'Sessions up to {minutes} min', { minutes: r.minutes }) : null,
        r.videoMinutes ? l10n('workbench.ui.realtime-video-minutes', '{minutes} min with video', { minutes: r.videoMinutes }) : null,
    ].filter(Boolean);
    return h('p', { className: 'text-muted text-xs', 'data-realtime': '' }, parts.join(' · '));
}

/**
 * Where the agent comes from and what came from it (docs/agents.md § lineage): its harness, its base, the agents it was
 * forked from (nearest last), and its own forks on this computer and in the account. A harness runs agents; each base
 * starts a lineage; every other agent is a fork that keeps its parent's harness.
 */
function AgentLineage({ me, instances, mine, platform, workbench }) {
    const [shipped, setShipped] = useState(null), [error, setError] = useState(null);
    useEffect(() => {
        let alive = true;
        shippedAgents().then(x => alive && setShipped(x), e => alive && setError(e.message));
        return () => { alive = false; };
    }, []);
    if (error)
        return h('p', { className: 'text-bad text-sm' }, error);
    if (!shipped)
        return h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.reading-the-shipped-agents', 'Reading the shipped harnesses and agents…') });
    const byId = new Map(instances.map(i => [i.id, i]));
    const up = [];
    for (let at = me.parentId ? byId.get(me.parentId) : null, n = 0; at && n < 8; at = at.parentId ? byId.get(at.parentId) : null, n++)
        up.unshift(at);
    // A fork's base is the base of its CLI (its parentId null names the base); a base is its own.
    const baseInstance = isShipped(me.address) ? me : instances.find(i => i.cli === me.cli && isShipped(i.address));
    // A harness the host runs itself (a single-task model, a live session) is its own agent's harness.
    const base = shipped.bases.find(b => b.id === (baseInstance?.id ?? me.id)) ?? null;
    const harness = shipped.harnesses.find(x => x.id === (base?.harness ?? me.harness ?? me.id)) ?? null;
    const forks = [...instances.filter(i => i.parentId === me.id).map(i => ({ id: i.id, name: i.label ?? i.id, href: opens(i.file) })),
        ...(mine ?? []).filter(i => i.parentId === me.id && !byId.has(i.id)).map(i => ({ id: i.id, name: i.name ?? i.id, href: opens(i.address) }))];
    const link = (x, href) => href ? h('button', { key: x.id, type: 'button', className: 'text-text-strong hover:underline', onClick: () => workbench.navigate(href) }, x.label ?? x.name ?? x.id)
        : h('span', { key: x.id, className: 'text-text-strong' }, x.label ?? x.name ?? x.id);
    return h('div', { className: 'flex flex-col gap-2 text-sm', 'data-lineage': me.id },
        harness ? h('div', { className: 'flex flex-wrap items-baseline gap-3', 'data-harness': harness.id },
            h('span', { className: 'text-text-strong' }, harness.label ?? harness.id),
            h('span', { className: 'text-muted text-xs' }, kindOf(harness)),
            harness.experimental ? h('span', { className: 'text-warn text-xs', 'data-experimental': '' }, l10n('workbench.ui.experimental', 'Experimental')) : null,
            h('span', { className: `text-xs ${harness.runs?.length ? 'text-muted' : 'text-bad'}` }, harness.runs?.length
                ? l10n('workbench.ui.runs-on-where', 'Runs on {where}', { where: harness.runs.join(', ') })
                : l10n('workbench.ui.declared-nothing-runs-it-yet', 'Declared, nothing runs it yet'))) : null,
        harness?.realtime ? h(Live, { realtime: harness.realtime }) : null,
        harness?.about ? h('p', { className: 'text-muted text-xs', 'data-harness-about': '' }, harness.about) : null,
        h('p', { className: 'flex flex-wrap items-baseline gap-2', 'data-agent-chain': '' },
            base ? h('span', { 'data-base': base.id }, base.name ?? base.id, base.model ? h('span', { className: 'text-muted ml-2 font-mono text-xs' }, base.model) : null, h('span', { className: 'text-muted ml-2 font-mono text-xs' }, `cloud://home/user-commandagi/global/agents/${base.id}`))
                : h('span', { className: 'text-muted text-xs' }, l10n('workbench.ui.forks-of-a-base-not-shipped-here', 'Forks of a base not shipped here')),
            ...up.flatMap(x => [h('span', { key: `${x.id}>`, className: 'text-muted' }, '›'), link(x, opens(x.file))]),
            me !== baseInstance ? h('span', { className: 'text-muted' }, '›') : null,
            me !== baseInstance ? h('span', { className: 'text-text-strong font-medium' }, me.label ?? me.id) : null),
        h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.lineage-explains', 'A harness runs agents. Each base instance starts a lineage; every other agent is a fork that keeps its parent\'s harness.')),
        forks.length ? h('p', { className: 'flex flex-wrap items-baseline gap-2', 'data-agent-forks': '' }, h('span', { className: 'text-muted text-xs' }, l10n('workbench.ui.agent-forks', 'Its forks')), ...forks.map(f => link(f, f.href)))
            : platform?.state === 'linked' ? null : h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.your-own-forks-show-when-signed-in', 'Your own forks show here when this host is signed in to your account.')));
}

/** The id of the agent whose file is at `file` (`…/agents/<id>/agent.tsx`): its folder's name, or null. */
export function agentIdOf(file) {
    try {
        const folder = folderOf(file);
        return nameOf(folderOf(folder)) === 'agents' && parseAddress(file).path.split('/').length >= 3 ? nameOf(folder) : null;
    }
    catch {
        return null;
    }
}

/** One agent, by its file's address: what it is, its lineage, its threads and its cost and work over the last 30 days. */
function AgentView({ file, platform, workbench }) {
    const id = agentIdOf(file) ?? file;
    const agents = workbench.runs?.agents;
    const [instances, setInstances] = useState(null), [costs, setCosts] = useState(null), [note, setNote] = useState(null);
    // The account's own agents with their files' addresses (`GET /agents/lineage`), when this host is signed in: an
    // account agent that this computer does not list is found here by its file.
    const [mine, setMine] = useState(null);
    useEffect(() => {
        if (platform?.state !== 'linked')
            return undefined;
        let alive = true;
        fetch('/platform/v1/agents/lineage', { headers: { 'x-commandagi-window': pageToken() }, cache: 'no-store' })
            .then(r => (r.ok ? r.json() : Promise.reject(Error(`${r.status}`))))
            .then(j => alive && setMine(j.instances ?? []), e => alive && setNote(e.message));
        return () => { alive = false; };
    }, [platform?.state]);
    useEffect(() => {
        if (!agents)
            return undefined;
        let alive = true;
        agents.list().then(v => alive && setInstances([...(v.instances ?? []), ...(v.programs ?? []).map(p => ({ ...p, program: true }))]), e => alive && setNote(e.message));
        // The agent's cost wherever this computer recorded it: the page's own folder is the agent's, where no thread ran.
        const read = () => agents.cost({ agent: id, days: 30 }).then(v => alive && setCosts(v), e => alive && setNote(e.message));
        read();
        const timer = setInterval(read, 30000);
        return () => { alive = false; clearInterval(timer); };
    }, [id]);
    // This computer's fork made while signed in is an account agent too, by the same id (its folder's).
    const account = (mine ?? []).find(i => i.address === file) ?? (mine ?? []).find(i => i.id === id && !!(instances ?? []).find(x => x.file === file)) ?? null;
    const manager = !!account && account.ownerId === platform?.account?.id;
    const linked = !!account && platform?.state === 'linked';
    const me = (instances ?? []).find(i => i.file === file) ?? (account ? { id: account.id, label: account.name ?? account.id, parentId: account.parentId ?? null, file } : { id, label: id, file });
    const cost = costs?.members.find(c => c.member === id) ?? null;
    const starting = useStartThread(linked ? account : null, workbench);
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6', 'data-agent-view': id, 'data-agent-file': file },
        h('header', { className: 'flex flex-col gap-1' },
            h('h1', { className: 'text-text-strong text-lg font-medium' }, me.label ?? me.id),
            h('p', { className: 'text-muted font-mono text-xs' }, file),
            me.refused ? h('p', { className: 'text-bad text-xs', 'data-agent-refused': '' }, l10n('workbench.ui.agent-row-refused', 'Its provider refuses this sign-in: {why}', { why: me.refused.why })) : null),
        note ? h('p', { className: 'text-bad text-sm' }, note) : null,
        linked ? h('div', { className: 'flex flex-wrap items-start justify-between gap-2' }, h(AgentActions, { agent: account, file, manager, starting, workbench }), h(AgentPublish, { agent: account, platform })) : null,
        instances ? section(l10n('workbench.ui.lineage', 'Lineage'), h(AgentLineage, { me, instances, mine, platform, workbench })) : null,
        linked ? h(AgentActivity, { agent: account, platform, workbench }) : null,
        h(AgentThreads, { me, platform, workbench, starting: linked ? starting : null }),
        // Its hosts are matched by id: the one this page runs on is "the desktop host on this computer" (capabilities.js hostsOf).
        linked ? h(AgentCapabilities, { agent: account, manager, platform, workbench }) : null,
        linked ? h(AgentMemories, { file, platform, workbench }) : null,
        linked ? h(AgentEvals, { agent: account, platform, workbench }) : null,
        agents ? section(l10n('workbench.ui.agent-cost-and-work', 'Cost and work'), h('div', { className: 'max-w-md', 'data-agent-selected': id }, h(AgentProperties, { cost }))) : null);
}

/**
 * An agent known only from a run it joined, whose join named no file of it (`member` is `agent:<id>`, or its id): its
 * file is its owner's, and nothing here may read it.
 */
function NotShared({ member }) {
    const id = String(member).replace(/^agent:/, '');
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-2 px-4 py-6', 'data-agent-not-shared': id },
        h('h1', { className: 'text-text-strong text-lg font-medium' }, id),
        muted(l10n('workbench.ui.agent-not-shared-with-you', 'This agent joined a run here, and its file is not shared with you: its run names no agent.tsx of it that this account may read. Its owner can share it, or name its file when it joins.')));
}

/**
 * The one publish door of an account agent (components/PublishAction.tsx, the door every publishable kind has):
 * it renders nothing for a viewer who is not the agent's manager, the rung `POST /grants` requires.
 */
function AgentPublish({ agent, platform }) {
    return h('div', { className: 'flex justify-end' }, h(PublishAction, {
        subject: { ref: { kind: 'agent', id: agent.id }, ownerScope: `user:${agent.ownerId}`, label: agent.name ?? agent.id },
        capability: agent.ownerId === platform.account?.id ? 'manager' : 'viewer',
        from: 'agent_profile',
        // Filled, at the size of the page's other controls: the kit's naked button reads as plain text here.
        variant: 'primary',
        className: 'h-8 px-4 text-sm',
    }));
}

const AgentsPages = pageApp({
    home: '/app/agents',
    routes: [
        { pattern: '/app/agents/:address', render: ({ params, platform, workbench }) => isAddress(params.address) ? h(AgentView, { file: params.address, platform, workbench }) : h(NotShared, { member: params.address }) }
    ]
});
export default AgentsPages;
