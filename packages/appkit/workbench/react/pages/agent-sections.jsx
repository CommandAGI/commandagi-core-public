/**
 * The sections of an account agent's view (agents.jsx: what its `agent.tsx` opens as), over the platform routes the
 * agent's page called before it was removed (owner decision 2026-11-06: an agent is its file; never remove a feature
 * to simplify):
 *
 *   actions      pin its file to the sidebar (the shell's pins, nav.js), share it (`GET|POST|DELETE
 *                /agents/:id/grants`, manager), start a thread with it (`startAgent({ fromAgentId })`)
 *   capabilities ONE list of its skills, its integrations and its device integrations (agent-capabilities.jsx; owner
 *                2026-11-06): equip and remove (`GET /agents/:id/skills`, `POST|DELETE /agents/:id/skills/:skillId`,
 *                manager) write the agent's `agent.tsx` `skills` (docs/agents.md § files); its own accounts
 *                (`/integrations?ownerType=agent`) connect through the integration's sheet; its mailbox
 *                (`/agents/:id/email/threads`, AgentEmail here) and the account's phone lines are rows of the list
 *   memories     the account's `memories/` folder: memories are files of the Drive, not of one agent; "Load" lists them
 *   evals        agent-evals.jsx
 *   activity     what it did in its threads (`GET /agents/:id/activity`), each row opening that thread's run
 *
 * Every route checks the caller (a viewer reads less, a manager may change); a section that the caller may not read
 * says so in its place. The small parts the sections share (a read, the platform door, the words of a refusal) are
 * exported for the capabilities list.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { Icons } from '@commandagi/ui';
import { agentsApi, agentEmail } from '@/lib/api';
import { startAgent } from '@/routes/app/new/actions';
import { address, driveOf, parseAddress } from '../../../../domain/world/addresses.js';
import { AccountSource, walkEntries } from '../../../../runtime/adapters/files.js';
import { IconAction } from '../../../appkit-ui/studio/creative/index.ts';
import { Checkbox } from '../../../ui/src/components/Checkbox.tsx';
import { pageToken } from '../platform.js';
import { l10n } from '../../i18n.js';
import { field } from '../fields.js';

export const muted = (text, extra = {}) => h('p', { className: 'text-muted text-sm', ...extra }, text);
export const bad = text => h('p', { className: 'text-bad text-sm' }, text);
/** A section under its title; `tools` (icon actions) sit at the title's end. */
export const section = (title, { tools = null, ...attrs } = {}, ...children) => h('section', { className: 'flex flex-col gap-2', 'aria-label': title, ...attrs },
    h('div', { className: 'flex min-h-6 items-center gap-2' }, h('h2', { className: 'text-text-strong min-w-0 flex-1 truncate text-sm font-medium' }, title), tools ? h('span', { className: toolbar }, tools) : null), ...children);
/** A row's or a title's icon actions and glyphs: each in a 24px box (the kit's IconAction), so every gap is the same. */
// i18n-ignore: a class list, not words
export const toolbar = 'flex shrink-0 items-center gap-1';
/** The frame of every list of the view; `emptyList` is the same frame with nothing in it but what it centres. */
// i18n-ignore: a class list, not words
export const listFrame = 'border-line divide-line divide-y overflow-hidden rounded-xl border';
export const emptyList = (...children) => h('div', { className: 'border-line text-muted grid min-h-20 place-items-center rounded-xl border px-3 py-4 text-sm', 'data-empty-list': '' }, ...children);
export const textLink = (label, onClick, attrs = {}) => h('button', { type: 'button', className: 'text-accent text-sm hover:underline disabled:opacity-50', onClick, ...attrs }, label);
/** A filter's pill with its count (the shell's `.chip`): a soft plate, filled with the accent when chosen. */
export const pill = ({ key, selected, count, onClick, ...attrs }, label) => h('button', { key, type: 'button', role: 'tab', 'aria-selected': String(!!selected), onClick, ...attrs,
    className: `rounded-pill inline-flex h-[26px] items-center gap-1.5 px-3 text-xs ${selected ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]' : 'bg-panel-2 text-text-soft hover:text-text-strong'}` },
    label, count === undefined ? null : h('span', { className: 'tabular-nums opacity-70' }, count));
// i18n-ignore: a class list, not words
const icon = I => h(I, { className: 'h-4 w-4' });
// i18n-ignore: a folder's name in the Drive and a drive's prefix, not words
const MEMORIES = 'memories', HOME = 'cloud://home/';
/** A checkbox with its words: shown beside it (`shown`), else only its name for a reader. */
const check = ({ checked, label, onChange, disabled = false, shown = false }) => h('label', { className: 'flex items-center gap-2 text-sm' },
    h(Checkbox, { checked, disabled, 'aria-label': label, onChange: e => onChange(e.target.checked) }), shown ? h('span', { className: 'text-text' }, label) : null);
/** A read of the platform through this page's door (react/platform.js): its JSON, or an Error that names the status. */
export const door = (path, init = {}) => fetch(`/platform/v1${path}`, { cache: 'no-store', ...init, headers: { 'x-commandagi-window': pageToken(), ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } })
    .then(async r => (r.ok ? r.json() : Promise.reject(Object.assign(Error((await r.json().catch(() => null))?.error ?? `${r.status}`), { status: r.status }))));
export const refusedWords = e => (e?.status === 403 || /forbidden|403/.test(String(e?.message)) ? l10n('workbench.ui.agent-section-not-yours', 'Only the agent\'s managers see this.') : e?.message ?? String(e));
export const when = ms => { try { return new Date(ms).toLocaleString(); } catch { return String(ms); } };
/** A read that runs once per key: → [value | null, error | null, read again]. */
export function useRead(read, key) {
    const [state, setState] = useState({ value: null, error: null }), [n, setN] = useState(0);
    useEffect(() => {
        let alive = true;
        setState(s => ({ ...s, error: null }));
        read().then(value => alive && setState({ value, error: null }), error => alive && setState({ value: null, error }));
        return () => { alive = false; };
    }, [key, n]);
    return [state.value, state.error, () => setN(x => x + 1)];
}

/**
 * "Start a thread with this agent", for the view's two places that offer it (its actions, and its threads when it has
 * none): → { start, busy, note }. A cloud thread is its run, so the new thread's run opens (`/run/<id>`, threads.jsx).
 */
export function useStartThread(agent, workbench) {
    const [busy, setBusy] = useState(false), [note, setNote] = useState(null);
    const start = async () => {
        if (!agent || busy)
            return;
        setBusy(true);
        setNote(null);
        try {
            const r = await startAgent({ fromAgentId: agent.id, surface: 'web' });
            if (r.needsAge)
                return setNote(l10n('workbench.ui.start-thread-needs-age', 'A thread with this agent needs your date of birth first (settings, account).'));
            if (!r.threadId)
                return setNote(r.error ?? l10n('workbench.ui.could-not-start-a-thread', 'The thread did not start.'));
            workbench.navigate(`/run/${encodeURIComponent(r.threadId)}`);
        }
        catch (e) {
            setNote(e.message);
        }
        finally {
            setBusy(false);
        }
    };
    return { start, busy, note };
}

/**
 * Pin, share and "start a thread with this agent" (`starting`: useStartThread). Pinning is the shell's (a file of the
 * focused pane's drive in the sidebar): it is there when the view runs in the shell (`workbench.services.pins`).
 */
export function AgentActions({ agent, file, manager, starting, workbench }) {
    const pins = workbench.services?.pins ?? null;
    const at = (() => { try { return parseAddress(file).path; } catch { return null; } })();
    const [pinned, setPinned] = useState(() => !!(pins && at && pins.pinned(at)));
    const [sharing, setSharing] = useState(false);
    return h('div', { className: 'flex flex-col gap-2', 'data-agent-actions': agent.id },
        h('div', { className: `${toolbar} flex-wrap` },
            pins && at ? h(IconAction, { label: pinned ? l10n('workbench.ui.remove-from-sidebar', 'Remove from sidebar') : l10n('workbench.ui.pin-to-sidebar', 'Pin to sidebar'), pressed: pinned, 'data-agent-pin': '', onClick: () => { pins.toggle(at); setPinned(pins.pinned(at)); } }, icon(Icons.Pin)) : null,
            manager ? h(IconAction, { label: l10n('workbench.ui.share-this-agent', 'Share this agent'), pressed: sharing, 'data-agent-share': '', onClick: () => setSharing(!sharing) }, icon(Icons.Share)) : null,
            h(IconAction, { label: starting.busy ? l10n('workbench.ui.starting', 'Starting…') : l10n('workbench.ui.start-a-thread-with-this-agent', 'Start a thread with this agent'), disabled: starting.busy, 'data-agent-start': '', onClick: () => void starting.start() }, icon(Icons.Plus))),
        sharing ? h(AgentShare, { agent }) : null);
}

const CAPS = () => ({ viewer: l10n('workbench.ui.can-view', 'Can view'), operator: l10n('workbench.ui.can-operate', 'Can operate'), manager: l10n('workbench.ui.can-manage', 'Can manage') });
/** Who may view, operate or manage the agent, and whether anyone with its link may view it (manager only). */
function AgentShare({ agent }) {
    const path = `/app/agents/${encodeURIComponent(agent.id)}/grants`;
    const [grants, error, again] = useRead(() => door(path).then(j => j.grants ?? []), agent.id);
    const [email, setEmail] = useState(''), [cap, setCap] = useState('operator'), [note, setNote] = useState(null);
    const pub = (grants ?? []).find(g => g.subjectType === 'public');
    const change = (p, message) => p.then(() => { setNote(message ?? null); again(); }, e => setNote(e.message === 'user_not_found' ? l10n('workbench.ui.no-account-has-that-email', 'No account has that email.') : e.message));
    return h('div', { className: 'border-line flex flex-col gap-2 border p-3', 'data-agent-grants': agent.id },
        error ? bad(refusedWords(error)) : null,
        h('form', { className: 'flex flex-wrap gap-2', onSubmit: e => { e.preventDefault(); if (email.trim()) { change(door(path, { method: 'POST', body: JSON.stringify({ subjectType: 'user', subjectId: email.trim(), capability: cap }) }), l10n('workbench.ui.shared-with-email', 'Shared with {email}: {capability}', { email: email.trim(), capability: CAPS()[cap] })); setEmail(''); } } },
            h('input', { className: `${field} flex-1`, type: 'email', value: email, placeholder: l10n('workbench.ui.share-by-email', 'Share by email'), 'aria-label': l10n('workbench.ui.share-by-email', 'Share by email'), onChange: e => setEmail(e.target.value) }),
            h('select', { className: field, value: cap, 'aria-label': l10n('workbench.ui.what-they-may-do', 'What they may do'), onChange: e => setCap(e.target.value) }, Object.entries(CAPS()).map(([v, words]) => h('option', { key: v, value: v }, words))),
            h('button', { type: 'submit', className: 'border-line hover:border-line-strong h-8 border px-3 text-sm', disabled: !email.trim() }, l10n('workbench.ui.share', 'Share'))),
        note ? h('p', { className: 'text-muted text-xs' }, note) : null,
        h('ul', { className: 'flex flex-col gap-1' }, (grants ?? []).filter(g => g.subjectType !== 'public').map(g => h('li', { key: g.id, className: 'flex items-center gap-2 text-sm', 'data-grant': g.id },
            h('span', { className: 'text-text min-w-0 flex-1 truncate' }, g.subjectLabel ?? g.subjectId),
            h('span', { className: 'text-muted text-xs' }, CAPS()[g.capability] ?? g.capability),
            h(IconAction, { label: l10n('workbench.ui.remove-name', 'Remove {name}', { name: g.subjectLabel ?? g.subjectId }), tone: 'danger', onClick: () => change(door(`${path}/${encodeURIComponent(g.id)}`, { method: 'DELETE' })) }, icon(Icons.Trash))))),
        check({ checked: !!pub, shown: true, label: l10n('workbench.ui.anyone-with-the-link-may-view', 'Anyone with its link may view it'), onChange: () => change(pub ? door(`${path}/${encodeURIComponent(pub.id)}`, { method: 'DELETE' }) : door(path, { method: 'POST', body: JSON.stringify({ subjectType: 'public', subjectId: '*', capability: 'viewer' }) })) }));
}

/** The agent's own mailbox: its threads, and one opened with its messages (a row's detail in the capabilities list). */
export function AgentEmail({ agent, platform }) {
    const uid = platform.account.id;
    const [threads, error] = useRead(() => agentEmail.threads(uid, agent.id).then(r => r.threads ?? []), agent.id);
    const [open, setOpen] = useState(null);
    const [messages, messagesError] = useRead(() => (open ? agentEmail.thread(uid, agent.id, open).then(r => r.messages ?? []) : Promise.resolve(null)), `${agent.id}\n${open}`);
    return h('div', { className: 'flex flex-col gap-1', 'data-agent-email': agent.id },
        error ? bad(refusedWords(error)) : !threads ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…')) : !threads.length ? muted(l10n('workbench.ui.no-email-yet', 'No email yet.'))
            : h('ul', { className: listFrame }, threads.slice(0, 20).map(t => h('li', { key: t.threadId },
                h('button', { type: 'button', className: 'hover:bg-panel-2 flex w-full items-baseline gap-3 px-3 py-1.5 text-left text-sm', 'aria-expanded': String(open === t.threadId), onClick: () => setOpen(open === t.threadId ? null : t.threadId) },
                    h('span', { className: 'text-text-strong min-w-0 flex-1 truncate' }, t.subject || l10n('workbench.ui.no-subject', '(no subject)')),
                    h('span', { className: 'text-muted shrink-0 text-xs' }, when(t.lastAt))),
                open === t.threadId ? h('div', { className: 'flex flex-col gap-2 px-3 pb-2', 'data-email-thread': t.threadId }, messagesError ? bad(refusedWords(messagesError)) : !messages ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…'))
                    : messages.map(m => h('div', { key: m.id, className: 'text-xs' }, h('p', { className: 'text-muted' }, `${m.fromName || m.from} → ${m.toName || m.to}`), h('p', { className: 'text-text whitespace-pre-wrap' }, m.body ?? m.snippet)))) : null))));
}

/**
 * Memories are files of the account's Drive (`memories/<section>/<slug>.md`), shared by its agents. The section is a
 * list that is empty until "Load" reads the folder; a row opens its file, and the folder opens from the title's icon.
 */
export function AgentMemories({ file, platform, workbench }) {
    // The Drive that holds the agent's file; for a file on this computer, the signed-in account's.
    const source = useMemo(() => {
        const held = (() => { try { return driveOf(file); } catch { return ''; } })();
        const account = held.startsWith(HOME) ? held.slice(HOME.length) : platform?.account?.id;
        return account ? new AccountSource(account, { token: pageToken() }) : null;
    }, [file, platform?.account?.id]);
    const drive = source?.id ?? null;
    const [rows, setRows] = useState(null), [busy, setBusy] = useState(false), [note, setNote] = useState(null);
    const open = at => workbench.navigate(`/file?path=${encodeURIComponent(at)}`);
    const load = async () => {
        setBusy(true);
        setNote(null);
        try {
            const found = await walkEntries(source, MEMORIES, 500);
            setRows(found.filter(f => f.path.endsWith('.md')).map(f => { const parts = f.path.slice(MEMORIES.length + 1).split('/'); return { path: f.path, name: parts.at(-1).slice(0, -'.md'.length), group: parts.slice(0, -1).join('/') }; }).sort((x, y) => x.path.localeCompare(y.path)));
        }
        catch (e) {
            setNote(refusedWords(e));
        }
        finally {
            setBusy(false);
        }
    };
    const tools = drive ? [h(IconAction, { key: 'folder', label: l10n('workbench.ui.open-the-memories-folder', 'Open the memories folder'), 'data-memories-folder': '', onClick: () => open(`${address(drive, MEMORIES)}/`) }, icon(Icons.Folder))] : null;
    return section(l10n('workbench.ui.memories', 'Memories'), { tools, 'data-agent-memories': '' },
        rows === null ? emptyList(drive ? textLink(busy ? l10n('workbench.ui.reading-ellipsis', 'Reading…') : l10n('workbench.ui.load-memories', 'Load'), () => void load(), { disabled: busy, 'data-memories-load': '' }) : null)
            : !rows.length ? emptyList(l10n('workbench.ui.no-memories-yet', 'No memories yet'))
                : h('ul', { className: `${listFrame} max-h-80 overflow-y-auto`, 'data-memories': '' }, rows.map(r => h('li', { key: r.path },
                    h('button', { type: 'button', className: 'hover:bg-panel-2 flex w-full items-baseline gap-3 px-3 py-2 text-left text-sm', 'data-memory': r.path, onClick: () => open(address(drive, r.path)) },
                        h('span', { className: 'text-text-strong min-w-0 flex-1 truncate' }, r.name),
                        r.group ? h('span', { className: 'text-muted shrink-0 truncate text-xs' }, r.group) : null)))),
        note ? bad(note) : null);
}

/** House tools whose call wrote or removed a file (tool names, a machine's words): the rest read "used the X tool". */
const EDITS = new Set(['write_drive_file', 'update_drive_file', 'create_drive_file', 'draw_add_node', 'draw_update_node', 'paint_add_stroke', 'paint_add_layer', 'sheet_recalc', 'sheet_import', 'threed_update_feature', 'threed_set_parameter', 'video_add_clip_from_asset', 'video_add_text_clip', 'video_update_clip', 'music_render', 'pcb_place_footprint', 'pcb_add_track', 'sch_place_symbol', 'sch_add_wire']);
const DELETES = new Set(['delete_drive_file', 'draw_remove_node', 'paint_remove_node', 'threed_remove_feature', 'video_remove_clip']);
const NOUN = () => ({ computer: l10n('workbench.ui.noun-computer', 'Computer'), robot: l10n('workbench.ui.noun-robot', 'Robot'), camera: l10n('workbench.ui.noun-camera', 'Camera'), phone: l10n('workbench.ui.noun-phone', 'Phone'), simulation: l10n('workbench.ui.noun-simulation', 'Simulation') });
function describe(row) {
    if (row.kind === 'responded')
        return l10n('workbench.ui.activity-responded', 'Responded in {thread}', { thread: row.threadTitle });
    if (row.kind === 'used_embodiment')
        return l10n('workbench.ui.activity-used', 'Used {name} ({noun})', { name: row.embodimentName, noun: NOUN()[row.embodimentKind] ?? row.embodimentKind });
    if (row.kind === 'ran_code')
        return l10n('workbench.ui.activity-ran-code', 'Ran {language} on {target}', { language: row.language, target: row.target });
    return DELETES.has(row.tool) ? l10n('workbench.ui.activity-deleted-a-file', 'Deleted a file in {thread}', { thread: row.threadTitle })
        : EDITS.has(row.tool) || String(row.tool).startsWith('threed_add_') ? l10n('workbench.ui.activity-edited-a-file', 'Edited a file in {thread}', { thread: row.threadTitle })
            : l10n('workbench.ui.activity-used-a-tool', 'Used the {tool} tool', { tool: String(row.tool).replace(/_/g, ' ') });
}
/** What the agent did, from its threads' events (`GET /agents/:id/activity`): each row opens that thread's run. */
export function AgentActivity({ agent, platform, workbench }) {
    const [rows, error] = useRead(() => agentsApi.activity(platform.account.id, agent.id).then(r => r.activity ?? []), agent.id);
    return section(l10n('workbench.ui.activity', 'Activity'), { 'data-agent-activity': agent.id },
        error ? bad(refusedWords(error)) : !rows ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…')) : !rows.length ? muted(l10n('workbench.ui.no-activity-yet', 'It has done nothing in a thread yet.'))
            : h('ul', { className: listFrame }, rows.map((r, i) => h('li', { key: i },
                h('button', { type: 'button', className: 'hover:bg-panel-2 flex w-full items-baseline gap-3 px-3 py-2 text-left text-sm', 'data-activity': r.kind, onClick: () => workbench.navigate(`/run/${encodeURIComponent(r.threadId)}`) },
                    h('span', { className: 'min-w-0 flex-1' }, h('span', { className: 'text-text block truncate' }, describe(r)), r.kind === 'responded' && r.preview ? h('span', { className: 'text-muted block truncate text-xs' }, r.preview) : null),
                    h('span', { className: 'text-muted shrink-0 text-xs' }, when(r.at)))))));
}
