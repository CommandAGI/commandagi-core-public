/**
 * A thread's configuration in code, each file a settings page of its own (docs/worlds-and-runs.md § a thread's
 * configuration; docs/formats.md beside each file). The files are in the thread's run folder (`runs/thread-<id>/`):
 *
 *   triggers.tsx      when the thread wakes (a clock, a webhook, a message, an append …) and what it does then (wake its
 *                     agent with a prompt, sample, publish …), each trigger on or off
 *   mounts.tsx        the tasks mounted on the thread: each mount, what it reads them from (one task, a folder, a
 *                     project or a query) and whether its agent may change them (a task of what ships, cloud://home/user-commandagi/global or …/examples, is read-only)
 *   attachments.tsx   what is attached: each skill file and whose drive it is in, the apps, the derived streams, the
 *                     model fabric, the policy and what it perceives
 *
 * Every edit is written into the file's code at once as one attribute (surface-kit.js codeSurface); its code is "View
 * code" in the pane's ⋯. Writing the file applies it (the platform reads each one): the page says so. A webhook's
 * secret is never in a file, and never shown here.
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { isAddress, parseAddress, driveOf, isShipped } from '../../../domain/world/addresses.js';
import { codeSurface, surfaceHead, chip, card, field, flag, table, removeTool, addRow, fileLink, none, unknown, refFrom, without } from './surface-kit.js';
import { addressIn, dirOf } from './plan-shared.js';

const STATUSES = ['proposed', 'todo', 'doing', 'blocked', 'done', 'cancelled', 'declined'];
const named = base => new RegExp(`(?:^|/)${base}\\.(?:[jt]sx|py|rs)$`, 'i');
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = v => (Array.isArray(v) ? v : []);
const every = seconds => {
    const v = Number(seconds);
    return v % 86400 === 0 ? l10n('workbench.ui.thread-every-days', '{n, plural, one {every day} other {every # days}}', { n: v / 86400 })
        : v % 3600 === 0 ? l10n('workbench.ui.thread-every-hours', '{n, plural, one {every hour} other {every # hours}}', { n: v / 3600 })
            : v % 60 === 0 ? l10n('workbench.ui.thread-every-minutes', '{n, plural, one {every minute} other {every # minutes}}', { n: v / 60 })
                : l10n('workbench.ui.thread-every-seconds', 'Every {n} s', { n: v });
};
const json = v => h('code', { class: 'muted' }, JSON.stringify(v));

/** The thread the file configures: its run folder's run.json, when there is one. */
async function threadOf(s) {
    const at = `${dirOf(s.path)}/run.json`.replace(/^\//, '');
    return (await s.ctx.source?.read?.(at).catch(() => null)) ? at : null;
}
/** A head for a thread's file: its glyph, its title, the thread it is in, and that writing it applies it. */
function threadHead(s, st, { glyph, title, chips }) {
    const folder = dirOf(s.path).split('/').pop() || '';
    return surfaceHead({
        glyph, title, data: { 'data-thread-file': s.path.split('/').pop() },
        sub: l10n('workbench.ui.thread-file-sub', 'Of the thread {thread}: saving the file applies it', { thread: folder }),
        chips, tools: [st.run ? fileLinkTool(s, st.run) : null],
    });
}
const fileLinkTool = (s, p) => fileLink(s, p, l10n('workbench.ui.thread-open-run', 'Its run'));

// ── triggers.tsx ──────────────────────────────────────────────────────────────────────────────────────────────────

/** When a trigger fires, in words, and the one field of it a person sets most (a clock's period). */
function whenOf(s, i, w) {
    const k = w.kind;
    const said = k === 'cron' ? every(w.everySeconds)
        : k === 'periodic' ? l10n('workbench.ui.thread-when-periodic', 'Every {ms} ms', { ms: w.everyMs })
            : k === 'webhook' ? l10n('workbench.ui.thread-when-webhook', 'When its webhook is called (its secret is the platform\'s)')
                : k === 'on_message' ? l10n('workbench.ui.thread-when-message', 'On a message on {topic}', { topic: w.topic ?? '?' })
                    : k === 'on_append' ? l10n('workbench.ui.thread-when-append', 'When {of} grows', { of: w.of ?? '?' })
                        : k === 'idle' ? l10n('workbench.ui.thread-when-idle', 'When the thread is idle')
                            : k === 'turn_end' ? l10n('workbench.ui.thread-when-turn-end', 'When a {of} ends', { of: w.of ?? 'turn' })
                                : null;
    return h('div', { class: 'ds-line', 'data-when': k }, icon('history', 12), h('strong', {}, l10n('workbench.ui.thread-when', 'When')), ' ',
        said ?? [chip(k), json(without(w, 'kind'))],
        k === 'cron' ? field(l10n('workbench.ui.thread-every-field', 'Seconds between wakes'), w.everySeconds, v => typeof v === 'number' && s.setIn('triggers', i, 'when', { ...w, everySeconds: v }), { kind: 'number', data: `triggers.${i}.when.everySeconds` }) : null);
}
function thenOf(s, i, t) {
    const k = t.kind;
    if (k === 'wake_agent')
        return h('div', { 'data-then': k },
            h('div', { class: 'ds-line' }, icon('bot', 12), h('strong', {}, l10n('workbench.ui.thread-then', 'Then')), ' ',
                t.agent ? l10n('workbench.ui.thread-then-wake-agent', 'Wakes {agent} with', { agent: t.agent }) : l10n('workbench.ui.thread-then-wake', 'Wakes its agents with'),
                t.maxSpend ? chip(l10n('workbench.ui.thread-then-max-spend', 'At most {usd} USD', { usd: t.maxSpend }), { glyph: 'wallet' }) : null),
            field(l10n('workbench.ui.thread-prompt', 'Prompt'), t.prompt, v => s.setIn('triggers', i, 'then', without(t, 'prompt', v)), { kind: 'long', data: `triggers.${i}.then.prompt` }));
    return h('div', { class: 'ds-line', 'data-then': k }, icon('play', 12), h('strong', {}, l10n('workbench.ui.thread-then', 'Then')), ' ', chip(k), json(without(t, 'kind')));
}
function triggersView(s, st) {
    const ts = s.list('triggers'), off = ts.filter(t => t.enabled === false).length;
    const head = threadHead(s, st, {
        glyph: 'zap', title: l10n('workbench.ui.thread-triggers-title', 'When it wakes'),
        chips: [chip(l10n('workbench.ui.thread-n-triggers', '{n, plural, one {# trigger} other {# triggers}}', { n: ts.length }), { glyph: 'zap' }), off ? chip(l10n('workbench.ui.thread-n-off', '{n} off', { n: off }), { tone: 'warn' }) : null],
    });
    const rows = card('triggers', 'zap', l10n('workbench.ui.thread-triggers', 'Triggers'),
        ts.length ? h('ul', { class: 'ds-list', 'data-triggers': '' }, ts.map((t, i) => h('li', { class: 'ds-sub', 'data-trigger': t.label, ...(t.enabled === false ? { 'data-off': '' } : {}) },
            h('div', { class: 'ds-line' },
                field(l10n('workbench.ui.thread-label', 'Label'), t.label, v => v && !ts.some((x, j) => j !== i && x.label === v) && s.setIn('triggers', i, 'label', v), { data: `triggers.${i}.label` }),
                flag(l10n('workbench.ui.thread-on', 'On'), t.enabled !== false, v => s.setIn('triggers', i, 'enabled', v ? undefined : false), { data: `triggers.${i}.enabled` }),
                h('span', { class: 'ds-grow' }), removeTool(t.label, () => s.remove('triggers', i))),
            whenOf(s, i, obj(t.when)), thenOf(s, i, obj(t.then)))))
            : none(l10n('workbench.ui.thread-no-triggers', 'Nothing wakes this thread: it runs when someone writes to it.')),
        addRow(l10n('workbench.ui.thread-add-trigger', 'Add a daily wake'), [[l10n('workbench.ui.thread-label', 'Label'), l10n('workbench.ui.morning-check', 'Morning check')], [l10n('workbench.ui.thread-prompt', 'Prompt'), l10n('workbench.ui.check-the-desk', 'Check the desk.')]],
            ([label, prompt]) => !ts.some(t => t.label === label) && s.add('triggers', { label, when: { kind: 'cron', everySeconds: 86400 }, then: { kind: 'wake_agent', prompt: prompt ?? '' } })));
    return [head, rows];
}

// ── mounts.tsx ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a mount reads its tasks from, and whether the thread's agent may change them. */
function sourceOf(s, m) {
    const ref = m.task ?? m.folder ?? m.project ?? null;
    const at = ref && !isAddress(ref) ? refFrom(s.path, ref) : null;
    const where = ref ? (isAddress(ref) ? ref : addressIn(s.ctx, at)) : null;
    const readOnly = typeof where === 'string' && (isShipped(where) || where.startsWith('share://'));
    const provider = m.task ? l10n('workbench.ui.thread-mount-task', 'One task') : m.folder ? l10n('workbench.ui.thread-mount-folder', 'The tasks of a folder')
        : m.project ? l10n('workbench.ui.thread-mount-project', 'The tasks of a project') : l10n('workbench.ui.thread-mount-query', 'A query of the account\'s tasks');
    return { ref, at, readOnly, provider, glyph: m.task ? 'checks' : m.folder ? 'folder' : m.project ? 'box' : 'filter', kind: m.task ? 'task' : m.folder ? 'folder' : m.project ? 'project' : 'query' };
}
function mountsView(s, st) {
    const ms = s.list('mounts');
    const head = threadHead(s, st, { glyph: 'folder', title: l10n('workbench.ui.thread-mounts-title', 'The tasks it works on'), chips: [chip(l10n('workbench.ui.thread-n-mounts', '{n, plural, one {# mount} other {# mounts}}', { n: ms.length }), { glyph: 'folder' })] });
    const rows = card('mounts', 'folder', l10n('workbench.ui.thread-mounts', 'Mounts'),
        ms.length ? h('ul', { class: 'ds-list', 'data-mounts': '' }, ms.map((m, i) => {
            const src = sourceOf(s, m);
            return h('li', { class: 'ds-sub', 'data-mount': m.label, 'data-provider': src.kind, 'data-read-only': String(src.readOnly) },
                h('div', { class: 'ds-line' },
                    field(l10n('workbench.ui.thread-label', 'Label'), m.label, v => v && !ms.some((x, j) => j !== i && x.label === v) && s.setIn('mounts', i, 'label', v), { data: `mounts.${i}.label` }),
                    chip(src.provider, { glyph: src.glyph }),
                    src.readOnly ? chip(l10n('workbench.ui.thread-read-only', 'Read-only'), { glyph: 'eye', title: l10n('workbench.ui.thread-read-only-why', 'Its tasks are in a drive this account cannot write: the agent reads them and changes none') })
                        : chip(l10n('workbench.ui.thread-writable', 'Its agent updates them'), { glyph: 'pencil', tone: 'good', title: l10n('workbench.ui.thread-writable-why', 'The agent moves each task\'s status as it works') }),
                    h('span', { class: 'ds-grow' }), removeTool(m.label, () => s.remove('mounts', i))),
                src.ref ? h('p', { class: 'ds-line' }, icon(src.glyph, 12), src.at ? fileLink(s, src.at) : h('code', {}, src.ref)) : null,
                m.assignee ? h('p', { class: 'ds-line', 'data-assignee': m.assignee }, icon('person', 12), l10n('workbench.ui.thread-mount-assignee', 'Assigned to {who}', { who: m.assignee })) : null,
                list(m.labels).length ? h('div', { class: 'ds-chips' }, list(m.labels).map(x => chip(x, { glyph: 'tag' }))) : null,
                src.kind !== 'task' ? h('div', { class: 'ds-options', 'data-status': list(m.status).join(',') }, STATUSES.map(x => flag(x, list(m.status).includes(x), on => {
                    const next = on ? [...list(m.status), x] : list(m.status).filter(y => y !== x);
                    s.setIn('mounts', i, 'status', next.length ? STATUSES.filter(y => next.includes(y)) : undefined);
                }, { data: `mounts.${i}.status.${x}` }))) : null);
        })) : none(l10n('workbench.ui.thread-no-mounts', 'No task is mounted: the thread\'s agent works only on what it is asked.')),
        addRow(l10n('workbench.ui.thread-add-mount', 'Mount a folder of tasks'), [[l10n('workbench.ui.thread-label', 'Label'), 'launch'], [l10n('workbench.ui.thread-folder', 'Folder'), '../../Tasks/launch']],
            ([label, folder]) => folder && !ms.some(m => m.label === label) && s.add('mounts', { label, folder })));
    return [head, rows];
}

// ── attachments.tsx ───────────────────────────────────────────────────────────────────────────────────────────────

/** Whose drive a file is in: CommandAGI's shipped files, an account's Drive, a computer, a share. */
function ownerOf(s, ref) {
    let a = ref;
    if (!isAddress(ref))
        a = addressIn(s.ctx, refFrom(s.path, ref));
    if (!a)
        return { text: l10n('workbench.ui.thread-owner-here', 'This drive'), drive: null };
    try {
        const d = driveOf(a), { scheme } = parseAddress(a);
        if (isShipped(a))
            return { text: l10n('workbench.ui.thread-owner-global', 'CommandAGI (shipped, read-only)'), drive: d };
        if (scheme === 'cloud')
            return { text: l10n('workbench.ui.thread-owner-account', 'The account {id}', { id: d.split('/').pop() }), drive: d };
        if (scheme === 'local')
            return { text: l10n('workbench.ui.thread-owner-computer', 'The computer {host}', { host: d.replace(/^local:\/\//, '').split('/')[0] }), drive: d };
        return { text: l10n('workbench.ui.thread-owner-share', 'A share ({drive})', { drive: d }), drive: d };
    }
    catch {
        return { text: unknown(l10n('workbench.ui.thread-owner-unknown', 'Not an address this page can read')), drive: null };
    }
}
function attachmentsView(s, st) {
    const d = s.doc, skills = s.list('skills'), apps = s.list('apps'), derived = s.list('derived'), fabric = obj(d.fabric), policy = d.policy, perception = d.perception;
    const head = threadHead(s, st, {
        glyph: 'paperclip', title: l10n('workbench.ui.thread-attachments-title', 'What is attached'),
        chips: [chip(l10n('workbench.ui.thread-n-skills', '{n, plural, one {# skill} other {# skills}}', { n: skills.length }), { glyph: 'scroll' }), chip(l10n('workbench.ui.thread-n-apps', '{n, plural, one {# app} other {# apps}}', { n: apps.length }), { glyph: 'apps' })],
    });
    const files = card('skills', 'scroll', l10n('workbench.ui.thread-skills', 'Skill files, and whose they are'),
        skills.length ? table([l10n('workbench.ui.thread-file', 'File'), l10n('workbench.ui.thread-owner', 'In the drive of'), ''], skills.map((x, i) => {
            const at = isAddress(x.ref) ? null : refFrom(s.path, x.ref), owner = ownerOf(s, x.ref);
            return { data: { 'data-skill': x.ref, ...(owner.drive ? { 'data-owner': owner.drive } : {}) }, cells: [at ? fileLink(s, at) : h('code', {}, x.ref), owner.text, removeTool(x.ref, () => s.remove('skills', i))] };
        }), { 'data-skills': '' }) : none(l10n('workbench.ui.thread-no-skills', 'No skill is composed into its members\' prompts.')),
        addRow(l10n('workbench.ui.thread-add-skill', 'Attach a skill'), [[l10n('workbench.ui.thread-skill-file', 'Its SKILL.md'), '../../skills/review/SKILL.md']], ([ref]) => !skills.some(x => x.ref === ref) && s.add('skills', { ref })));
    const appCard = card('apps', 'apps', l10n('workbench.ui.thread-apps', 'Apps its agents are told of'),
        h('div', { class: 'ds-chips', 'data-apps': '' }, apps.map((a, i) => h('span', { class: 'ds-chip-row', 'data-app': a.id }, chip(a.id, { glyph: 'apps' }), removeTool(a.id, () => s.remove('apps', i))))),
        addRow(l10n('workbench.ui.thread-add-app', 'Attach an app'), [[l10n('workbench.ui.thread-app-id', 'Its id'), 'calendar']], ([id]) => !apps.some(a => a.id === id) && s.add('apps', { id })));
    const sources = s.list('files'), connections = s.list('connections');
    const fileCard = card('files', 'file', l10n('workbench.ui.thread-files', 'Files its members work from'),
        sources.length ? table([l10n('workbench.ui.thread-file', 'File'), l10n('workbench.ui.thread-owner', 'In the drive of'), ''], sources.map((x, i) => {
            const at = isAddress(x.ref) ? null : refFrom(s.path, x.ref), owner = ownerOf(s, x.ref);
            return { data: { 'data-file': x.ref, ...(owner.drive ? { 'data-owner': owner.drive } : {}) }, cells: [at ? fileLink(s, at) : h('code', {}, x.ref), owner.text, removeTool(x.ref, () => s.remove('files', i))] };
        }), { 'data-files': '' }) : none(l10n('workbench.ui.thread-no-files', 'No file is attached.')),
        addRow(l10n('workbench.ui.thread-add-file', 'Attach a file'), [[l10n('workbench.ui.thread-file-ref', 'Its path or address'), '../../README.md']], ([ref]) => !sources.some(x => x.ref === ref) && s.add('files', { ref })));
    const connectionCard = card('connections', 'link', l10n('workbench.ui.thread-connections', 'Connections its members may use'),
        h('div', { class: 'ds-chips', 'data-connections': '' }, connections.map((c, i) => h('span', { class: 'ds-chip-row', 'data-connection': c.ref }, chip(c.ref, { glyph: 'link' }), removeTool(c.ref, () => s.remove('connections', i))))),
        addRow(l10n('workbench.ui.thread-add-connection', 'Attach a connection'), [[l10n('workbench.ui.thread-connection-ref', 'Its integration, or integration/connection'), 'github']], ([ref]) => !connections.some(c => c.ref === ref) && s.add('connections', { ref })));
    const streams = card('derived', 'channels', l10n('workbench.ui.thread-derived', 'Derived streams'),
        derived.length ? table([l10n('workbench.ui.thread-stream', 'Stream'), l10n('workbench.ui.thread-op', 'Operation'), l10n('workbench.ui.thread-reads', 'Reads'), ''], derived.map((x, i) => ({ data: { 'data-derived': x.name }, cells: [h('code', {}, x.name), chip(x.op),
            h('span', { class: 'ds-chips' }, list(x.sources).map(src => chip(typeof src === 'object' ? [src.embodimentId, src.channelId].filter(Boolean).join(' · ') : String(src), { glyph: 'channels' }))),
            removeTool(x.name, () => s.remove('derived', i))] })), { 'data-derived-streams': '' }) : none(l10n('workbench.ui.thread-no-derived', 'It derives no stream.')));
    const mind = card('fabric', 'brain', l10n('workbench.ui.thread-fabric', 'Its mind'),
        h('div', { class: 'tp-row' }, field(l10n('workbench.ui.thread-mind-pin', 'The model its mind is pinned to'), fabric.mindPin, v => s.write(without(d, 'fabric', Object.keys(without(fabric, 'mindPin', v)).length ? without(fabric, 'mindPin', v) : undefined)), { data: 'fabric.mindPin', placeholder: l10n('workbench.ui.thread-mind-default', 'Its agent\'s own') })),
        list(fabric.added).length ? h('div', { class: 'ds-chips', 'data-added': '' }, list(fabric.added).map(x => chip(x, { glyph: 'plus' }))) : null,
        fabric.config ? h('p', { class: 'ds-line' }, l10n('workbench.ui.thread-plumbing', 'Plumbing:'), ' ', json(fabric.config)) : null,
        policy ? h('p', { class: 'ds-line', 'data-policy': '' }, icon('sliders', 12), l10n('workbench.ui.thread-policy', 'Policy:'), ' ', obj(policy.checkpoint).name ? chip(obj(policy.checkpoint).name, { glyph: 'pin' }) : null, policy.limits ? json(policy.limits) : null) : null,
        perception ? h('p', { class: 'ds-line', 'data-perception': '' }, icon('eye', 12), l10n('workbench.ui.thread-perceives', 'It perceives'), ' ', h('span', { class: 'ds-chips' }, Object.keys(obj(perception.observe)).map(k => chip(k)))) : null);
    return [head, files, appCard, fileCard, connectionCard, streams, mind];
}

function threadSurface(id, view) {
    return (container, file, ctx) => {
        const st = { run: null };
        return codeSurface(container, file, ctx, { id, render: s => view(s, st), ready: async s => { st.run = await threadOf(s); s.draw(); } });
    };
}
const editor = (id, base, glyph, view) => ({
    id, name: id, icon: glyph, extensions: [], match: path => named(base).test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: threadSurface(id, view),
});
export const triggers = editor('triggers', 'triggers', 'zap', triggersView);
export const mounts = editor('mounts', 'mounts', 'folder', mountsView);
export const attachments = editor('attachments', 'attachments', 'paperclip', attachmentsView);
