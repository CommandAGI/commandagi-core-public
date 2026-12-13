/**
 * What a cloud thread's run shows beside its replay (run.js). A thread is its run and has no page of its own, so its
 * run carries what the thread's page carried:
 *   - "waiting on you": an agent whose device action lost its answer keeps its constraint reservation pending, which
 *     blocks every further action of that agent; the person states what happened, with the evidence
 *     (docs/agent-bootstrap.md § reconciling a pending outcome). Only while an agent needs it, for the thread's manager.
 *   - report and block, when another account owns the thread (docs/moderation.md).
 *   - the live thread (cloudThreadLive): the thread object's socket in old commandagi's theater (the bundled part
 *     `thread-live`, react/apps/thread-live.jsx): chat with the running cloud agent, its wiring, sharing, launching
 *     computers, the recordings of its streams and live voice.
 * A run is a cloud thread's when its run.json says `kind: "thread"` and names the `thread`, in a cloud home drive.
 */
import { h, button, notice } from '../dom.js';
import { mountPart } from '../bundled.js';
import { l10n } from '../i18n.js';
import { blockedAgents } from '../react/pending-constraints.js';
import { reportBlockControls } from '../moderation.js';

const PENDING_MS = 15000;
const call = (method, path, body) => fetch(`/platform/v1${path}`, { method, cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
    .then(async r => (r.ok ? r.json() : Promise.reject(Error((await r.json().catch(() => null))?.error ?? `${path}: ${r.status}`))));

/** The cloud thread a run is, or null (pure): its id when run.json is a thread's and the drive is a cloud home. */
export function cloudThreadOf(run, sourceId) {
    return run?.kind === 'thread' && typeof run.thread === 'string' && run.thread && String(sourceId ?? '').startsWith('cloud://home/') ? run.thread : null;
}

/** The account a page's person is (`person:<account id>` on the site, signed in), or null: nobody signed in (pure). */
export function accountOfPerson(person) {
    const id = /^person:(.+)$/.exec(typeof person === 'string' ? person : '')?.[1] ?? null;
    return id && id !== 'local' ? id : null;
}
/** Whether report and block are offered on a thread: only on another account's, to a signed-in person (pure). */
export const reportable = (owner, me) => !!owner && !!me && owner !== me;

/**
 * The panels of cloud thread `id`, given to `onPanels(list)` each time they change; `me` is the signed-in account's id
 * (null signed out: no report and no statement); `onTitle(title)` hears the thread's name (its run.json does not hold
 * it: the platform does). → stop().
 */
export function cloudThreadPanels(id, { me = null, toast = () => { }, onPanels, onTitle = () => { } }) {
    let alive = true, rows = [], error = null, busy = null, owner = null;
    const evidence = {};
    const waiting = h('div', { class: 'cagi-inspector', 'data-thread-waiting': id });
    const report = h('div', { class: 'cagi-report-row' });
    const path = `/sims/${encodeURIComponent(id)}/constraints`;
    const publish = () => onPanels([
        ...(rows.length ? [{ id: 'constraints', region: 'right', label: () => l10n('workbench.ui.waiting-on-you', 'Waiting on you'), order: 45, dot: true, element: waiting }] : []),
        ...(reportable(owner, me) ? [{ id: 'report', region: 'right', label: () => l10n('workbench.ui.report', 'Report'), order: 90, element: report }] : []),
    ]);
    const draw = () => {
        waiting.replaceChildren(
            h('p', { class: 'muted' }, l10n('workbench.ui.an-agent-s-device-action-was', 'An agent dispatched a device action and never got an answer. Until you say what happened, that agent may not act again.')),
            error ? h('p', { class: 'bad' }, error) : '',
            ...rows.map(row => {
                const field = h('input', { placeholder: l10n('workbench.ui.the-evidence-what-you-saw', 'The evidence: what you saw happen'), 'aria-label': l10n('workbench.ui.evidence', 'Evidence'), value: evidence[row.id] ?? '' });
                field.addEventListener('input', () => { evidence[row.id] = field.value; });
                const state = outcome => () => void settle(row, outcome);
                return h('section', { 'data-blocked-agent': row.id },
                    h('h4', {}, row.action
                        ? l10n('workbench.ui.agent-action-outcome-unknown', '{name}: {action}, outcome unknown', { name: row.name, action: row.action })
                        : l10n('workbench.ui.agent-an-action-outcome-unknown', '{name}: an action, outcome unknown', { name: row.name })),
                    row.machines.length ? h('p', { class: 'muted' }, row.machines.map(m => l10n('workbench.ui.constraint-at-state', '{machine} at {state}', { machine: m.name, state: m.state })).join(' · ')) : '',
                    field,
                    h('div', {},
                        button(l10n('workbench.ui.it-ran', 'It ran'), state('success'), { disabled: busy === row.id }),
                        button(l10n('workbench.ui.it-did-not-run', 'It did not run'), state('failure'), { class: 'danger', disabled: busy === row.id })));
            }),
            h('p', { class: 'muted' }, l10n('workbench.ui.only-the-account-s-person-may', 'Only the account\'s person may state this: it moves which action the machine allows next.')));
    };
    async function settle(row, outcome) {
        if (!(evidence[row.id] ?? '').trim())
            return void toast(l10n('workbench.ui.the-evidence-what-you-saw', 'The evidence: what you saw happen'), true);
        busy = row.id;
        error = null;
        draw();
        try {
            await call('POST', `${path}/reconcile`, { agentId: row.id, token: row.token, outcome, evidence: evidence[row.id].trim() });
            delete evidence[row.id];
            rows = rows.filter(r => r.id !== row.id);
        }
        catch (e) {
            error = e.message;
        }
        busy = null;
        draw();
        publish();
    }
    async function read() {
        const thread = await call('GET', `/threads/${encodeURIComponent(id)}`);
        owner = thread.ownerId ?? null;
        if (typeof thread.title === 'string' && thread.title.trim())
            onTitle(thread.title.trim());
        const states = new Map();
        // Only the thread's manager may read and state this (the route refuses everyone else).
        if (thread.capability === 'manager')
            await Promise.all((thread.agents ?? []).map(async a => {
                try {
                    states.set(a.id, await call('GET', `${path}?agentId=${encodeURIComponent(a.id)}`));
                }
                catch { /* a member with no machine, or one the person may not read, is not blocked */ }
            }));
        rows = blockedAgents(thread.agents ?? [], who => states.get(who));
    }
    if (me)
        report.append(reportBlockControls({ ref: `thread:${id}`, toast }));
    const tick = () => void read().then(() => { if (alive) { draw(); publish(); } }, e => { if (alive) { error = e.message; draw(); } });
    tick();
    const timer = me ? setInterval(tick, PENDING_MS) : 0;
    return () => { alive = false; clearInterval(timer); };
}

/**
 * Mounts the live thread of cloud thread `id` in `element` (the part `thread-live`); its tabs go to `onPanels(list)`.
 * `ctx` is the run view's editor context. → stop().
 */
export function cloudThreadLive(id, element, ctx, onPanels) {
    let alive = true, stop = null;
    mountPart('thread-live', element, {
        source: ctx.source, services: ctx.services, toast: (m, bad) => ctx.toast(m, bad), log: m => ctx.log?.(m), openFile: ctx.openFile, openApp: ctx.openApp, openRoute: ctx.services?.openRoute,
        route: `/live/${encodeURIComponent(id)}`, surface: { setPanels: list => alive && onPanels(list ?? []), header: null },
    }).then(dispose => { if (alive) stop = dispose; else dispose(); }, e => { if (alive) element.replaceChildren(notice(e.message, 'error')); });
    return () => { alive = false; stop?.(); onPanels([]); };
}
