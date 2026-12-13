/**
 * One agent harness, opened from its file (`agents/harnesses/<id>/harness.tsx`, `.py`, `.rs`; docs/agents.md): the
 * program that runs an agent and talks to a model. The surface reads it as a person asks about it: its model, its
 * tools, where it runs (its sandbox), its limits, and the agents that use it. Every edit is written into the
 * harness's code at once as the smallest edit (surface-kit.js codeSurface); its code is "View code" in the pane's ⋯.
 *
 * A harness file names no model, tool list or sandbox of its own (the SDK's `<harness>`: kind, label, provider, cli,
 * runs, tasks, realtime, family, experimental, homepage, about). Each is read from where it is said:
 *   model    a CLI harness's own sign-in chooses it; an API harness's models are its base agents' (`<agent harness=…
 *            model=…>` in `agents/` beside the harnesses' folder); a program harness has none
 *   tools    a realtime harness's `out` (tools, with its `hz`); a task harness (`tasks`) calls none, except `act`, which
 *            sends input actions through the control tools; a CLI's tools are its own, in the folder its code grant
 *            names; the agents' own `tools`
 *   sandbox  `runs`: this computer's host, a cloud computer (a container per thread member) or the platform's worker
 *   limits   a realtime harness's frames, tool calls and minutes; a task harness's tasks
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, chip, card, field, flag, none, agentsNear, agentList } from './surface-kit.js';

const HARNESS = codeFile('(^|/)harness', 'i');
const RUNS = ['host', 'vm', 'worker'];

function mountHarness(container, file, ctx) {
    let agents = null;
    const idOf = path => path.split('/').slice(-2)[0];

    const runWords = () => ({
        host: [l10n('workbench.ui.harness-runs-host', 'This computer'), l10n('workbench.ui.harness-runs-host-why', 'The desktop host runs it, under your own sign-in, in the folder a code grant names')],
        vm: [l10n('workbench.ui.harness-runs-vm', 'A cloud computer'), l10n('workbench.ui.harness-runs-vm-why', 'A container of its own for each member of a thread')],
        worker: [l10n('workbench.ui.harness-runs-worker', 'The platform'), l10n('workbench.ui.harness-runs-worker-why', 'The platform\'s worker runs its loop: no computer of yours')],
    });
    const taskWords = t => ({
        classify: l10n('workbench.ui.harness-task-classify', 'Classify'), decide: l10n('workbench.ui.harness-task-decide', 'Decide'), extract: l10n('workbench.ui.harness-task-extract', 'Extract'),
        summarize: l10n('workbench.ui.harness-task-summarize', 'Summarize'), act: l10n('workbench.ui.harness-task-act', 'Act'),
    })[t] ?? t;

    function render(s) {
        const d = s.doc, id = idOf(s.path), rt = d.realtime ?? null, tasks = Array.isArray(d.tasks) ? d.tasks : [];
        const runs = Array.isArray(d.runs) ? d.runs : [];
        const kindWord = d.kind === 'cli' ? l10n('workbench.ui.harness-surface-kind-cli', 'A CLI agent') : d.kind === 'api' ? l10n('workbench.ui.harness-surface-kind-api', 'A model API') : d.kind === 'program' ? l10n('workbench.ui.harness-surface-kind-program', 'A program') : String(d.kind ?? '');
        const head = surfaceHead({
            glyph: 'bot', title: d.label || id, data: { 'data-harness-label': '' },
            sub: [kindWord, d.provider].filter(Boolean).join(' · '),
            chips: [
                d.family ? chip(d.family, { glyph: 'nodes', title: l10n('workbench.ui.harness-family-why', 'A variant of the {family} family: harnesses that share one runtime', { family: d.family }) }) : null,
                d.experimental ? chip(l10n('workbench.ui.harness-experimental', 'Experimental'), { tone: 'warn' }) : null,
                rt ? chip(l10n('workbench.ui.harness-realtime', 'Live'), { glyph: 'mic', title: l10n('workbench.ui.harness-realtime-why', 'It converses live') }) : null,
            ],
            tools: [d.homepage ? h('a', { class: 'tool', href: d.homepage, target: '_blank', rel: 'noreferrer', title: d.homepage, 'aria-label': l10n('workbench.ui.harness-open-homepage', 'Open its homepage'), 'data-icon': 'external' }, icon('external')) : null],
        });

        const about = card('about', 'doc', l10n('workbench.ui.harness-section-about', 'The harness'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.harness-label', 'Name'), d.label, v => v && s.set('label', v), { data: 'label' }),
                field(l10n('workbench.ui.harness-provider', 'Provider'), d.provider, v => s.set('provider', v), { data: 'provider' }),
                field(l10n('workbench.ui.harness-homepage', 'Homepage'), d.homepage, v => s.set('homepage', v), { data: 'homepage' }),
                flag(l10n('workbench.ui.harness-experimental-flag', 'Experimental'), d.experimental, v => s.set('experimental', v), { data: 'experimental' })),
            field(l10n('workbench.ui.harness-about', 'About'), d.about, v => s.set('about', v), { kind: 'long', data: 'about' }));

        const models = (agents ?? []).filter(a => a.model);
        const model = card('model', 'brain', l10n('workbench.ui.harness-section-model', 'Model'),
            d.kind === 'cli' ? h('p', {}, l10n('workbench.ui.harness-model-cli', 'The CLI chooses its model under your sign-in; an agent may name one.'), ' ', h('code', {}, d.cli ?? '')) : null,
            d.kind === 'program' ? h('p', {}, l10n('workbench.ui.harness-model-program', 'A program: it calls no model.')) : null,
            d.kind === 'api' ? (agents === null ? none(l10n('workbench.ui.surface-finding-agents', 'Finding the agents near this file…'))
                : models.length ? h('ul', { class: 'ds-list', 'data-models': '' }, models.map(a => h('li', { 'data-model': a.model }, icon('brain', 12), ' ', h('code', {}, a.model), h('span', { class: 'muted' }, ` · ${a.name}`))))
                    : none(l10n('workbench.ui.harness-no-models', 'No agent near this file names a model of it: its base agents name them.'))) : null);

        const toolsSaid = [
            rt?.out?.includes('tools') ? h('li', { 'data-tools': 'realtime' }, l10n('workbench.ui.harness-tools-realtime', 'It calls tools while it converses: at most {hz} a second.', { hz: rt.hz ?? '?' })) : null,
            tasks.includes('act') ? h('li', { 'data-tools': 'act' }, l10n('workbench.ui.harness-tools-act', 'Each step it answers one input action, which the control tools send under the agent\'s standing grant and the driver\'s bounds.')) : null,
            tasks.length && !tasks.includes('act') ? h('li', { 'data-tools': 'none' }, l10n('workbench.ui.harness-tools-none', 'It calls no tools: it does one task a turn and answers.')) : null,
            d.kind === 'cli' ? h('li', { 'data-tools': 'cli' }, l10n('workbench.ui.harness-tools-cli', 'The CLI\'s own tools, in the folder its code grant names.')) : null,
            d.kind === 'api' && !rt && !tasks.length ? h('li', { 'data-tools': 'agent' }, l10n('workbench.ui.harness-tools-api', 'The tools its agent is given: CommandAGI\'s tools, called as the agent.')) : null,
        ].filter(Boolean);
        const agentTools = [...new Set((agents ?? []).flatMap(a => Array.isArray(a.doc.tools) ? a.doc.tools : []))];
        const toolsCard = card('tools', 'gear', l10n('workbench.ui.harness-section-tools', 'Tools'),
            toolsSaid.length ? h('ul', { class: 'ds-list' }, toolsSaid) : none(l10n('workbench.ui.harness-tools-unknown', 'The file does not say how it calls tools.')),
            agentTools.length ? h('div', { class: 'ds-chips' }, agentTools.map(t => chip(String(t), { glyph: 'gear' }))) : null);

        const words = runWords();
        const sandbox = card('runs', 'monitor', l10n('workbench.ui.harness-section-runs', 'Where it runs'),
            h('div', { class: 'ds-options' }, RUNS.map(r => h('label', { class: 'ds-option', 'data-runs': r, title: words[r][1] },
                (() => {
                    const box = h('input', { type: 'checkbox', class: 'cagi-check', 'aria-label': words[r][0], checked: runs.includes(r) });
                    box.addEventListener('change', () => { const next = RUNS.filter(x => (x === r ? box.checked : runs.includes(x))); s.set('runs', next); });
                    return box;
                })(),
                h('span', {}, h('strong', {}, words[r][0]), h('small', { class: 'muted' }, words[r][1]))))),
            !runs.length ? h('p', { class: 'muted', 'data-runs-none': '' }, l10n('workbench.ui.harness-runs-none', 'It runs nowhere yet: no runtime of CommandAGI starts it.')) : null);

        const limits = [];
        if (rt) {
            limits.push([l10n('workbench.ui.harness-limit-in', 'Takes'), (rt.in ?? []).join(', ')], [l10n('workbench.ui.harness-limit-out', 'Gives'), (rt.out ?? []).join(', ')]);
            if (rt.audio)
                limits.push([l10n('workbench.ui.harness-limit-audio', 'Audio'), `${(rt.audio.in ?? []).join(', ')} → ${(rt.audio.out ?? []).join(', ')}`]);
            if (rt.fps !== undefined)
                limits.push([l10n('workbench.ui.harness-limit-fps', 'Video frames a second'), String(rt.fps)]);
            if (rt.hz !== undefined)
                limits.push([l10n('workbench.ui.harness-limit-hz', 'Tool calls a second'), String(rt.hz)]);
            if (rt.minutes !== undefined)
                limits.push([l10n('workbench.ui.harness-limit-minutes', 'Minutes a session'), String(rt.minutes)]);
            if (rt.videoMinutes !== undefined)
                limits.push([l10n('workbench.ui.harness-limit-video-minutes', 'Minutes of video a session'), String(rt.videoMinutes)]);
        }
        if (tasks.length)
            limits.push([l10n('workbench.ui.harness-limit-tasks', 'Tasks it does'), tasks.map(taskWords).join(', ')]);
        const limitsCard = card('limits', 'adjust', l10n('workbench.ui.harness-section-limits', 'Limits'),
            limits.length ? h('dl', { class: 'ds-facts' }, limits.flatMap(([k, v]) => [h('dt', {}, k), h('dd', { 'data-limit': k }, v)]))
                : none(l10n('workbench.ui.harness-limits-none', 'The file states no limits: the model\'s provider and the agent\'s own bounds decide.')));

        const used = card('agents', 'bot', l10n('workbench.ui.harness-section-agents', 'Agents that use it'),
            agentList(s, agents, { empty: l10n('workbench.ui.harness-no-agents', 'No agent near this file uses it.'), extra: a => a.harness ? null : chip(l10n('workbench.ui.harness-fork', 'A fork'), { glyph: 'branch' }) }));

        return [head, about, model, toolsCard, sandbox, limitsCard, used];
    }

    return codeSurface(container, file, ctx, {
        id: 'harness', render,
        ready: async s => {
            const id = idOf(s.path);
            // Its base agents (`harness="<id>"`), then the forks of those: a fork's `parent` names a base agent's folder
            // (a ref or an address), and an agent's id is its folder's name.
            const all = await agentsNear(s, () => true);
            const bases = all.filter(a => a.harness === id), ids = new Set(bases.map(a => a.id));
            const forks = all.filter(a => !a.harness && typeof a.doc.parent === 'string' && ids.has(a.doc.parent.replace(/\/+$/, '').split('/').pop()));
            agents = [...bases, ...forks];
            s.draw();
        },
    });
}

export default {
    id: 'harness', name: 'Agent harness', icon: 'bot', extensions: [], match: path => HARNESS.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountHarness(container, file, ctx),
};
