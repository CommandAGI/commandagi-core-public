/**
 * The workflow surface of a `.flow.*` editor (docs/workflows.md § the app): the steps as the graph their `after` edges
 * make, the run's inputs bound beside them, and a supervised run of the file. The document is edited by the tables
 * below (editors/systems.js) and this view writes nothing into it but the entry the person binds values for.
 *
 * The host does the work (local-host/workflows.mjs): `POST /workflows/start` begins a run beside the file and
 * `/workflows/<id>/{state,step,run,pause,takeover,resume,stop,approve,reject}` moves it. The run waits between steps, so a hold never
 * re-runs a step; a stop cuts the step under way. What the view shows is the run's own record: each step, each `<expect>` against what was observed,
 * and where a surprise went. A drive with no local host has no door: the view says where a workflow runs.
 */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';

const PRIVATE_REF = /^\$\{env:[A-Za-z_][A-Za-z0-9_]*\}$/;
const joinPath = (...parts) => parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/');

/** The word a run's state is shown by; a state this view does not know is shown as the host said it. */
const STATE = () => ({
    starting: l10n('workbench.ui.workflow-starting', 'Starting'), held: l10n('workbench.ui.workflow-held', 'Waiting for you'),
    running: l10n('workbench.ui.workflow-running', 'Running'), paused: l10n('workbench.ui.pause', 'Pause'),
    'taken-over': l10n('workbench.ui.workflow-taken-over', 'Taken over'), completed: l10n('workbench.ui.workflow-completed', 'Completed'),
    stopped: l10n('workbench.ui.workflow-stopped', 'Stopped'), failed: l10n('workbench.ui.failed', 'Failed'),
    waiting: l10n('workbench.ui.workflow-waiting-approval', 'Waiting for an approval'),
});

/**
 * The surface: `getDocument` reads the document the tables edit, `settled` waits for the code session's last write,
 * `write` puts a change back into the code. → { element, update, dispose }.
 */
export function workflowSurface({ ctx, getDocument, settled }) {
    const element = h('section', { class: 'ev-workflows', 'data-workflows': '', 'aria-label': l10n('workbench.ui.workflows', 'Workflows') });
    const bindings = {}, message = h('div', { 'aria-live': 'polite' });
    const graph = h('div', { class: 'workflow-graph', role: 'list', 'data-workflow-graph': '' });
    const inputs = h('div', { class: 'workflow-inputs' });
    // The thread a message or agent step acts in, for a person to name.
    const threadField = h('input', { type: 'text', 'data-workflow-thread': '', 'aria-label': l10n('workbench.ui.workflow-thread', 'Thread address') });
    const timeline = h('div', { 'data-workflow-timeline': '' });
    let state = null, pending = false, stopped = false, poll = null;
    const reality = h('select', { 'aria-label': l10n('workbench.ui.workflow-reality', 'The run\'s reality') },
        h('option', { value: 'simulation', selected: true }, l10n('workbench.ui.simulation', 'Simulation')),
        h('option', { value: 'physical' }, l10n('workbench.ui.physical', 'Physical')));

    /** One call to the host, the page's person's; the answer is the session's state. */
    const call = async (operation, body) => {
        const mount = ctx.source?.mount;
        if (!mount || !ctx.path)
            throw Error(l10n('workbench.ui.workflow-host-needed', 'A workflow runs on a local host.'));
        const token = ctx.source.token ?? document.querySelector('meta[name="commandagi-window"]')?.content ?? '';
        const url = operation === 'start' ? '/workflows/start' : `/workflows/${encodeURIComponent(state.id)}/${operation}`;
        const r = await fetch(url, {
            method: 'POST', cache: 'no-store',
            headers: { 'content-type': 'application/json', 'x-commandagi-window': token },
            body: JSON.stringify(operation === 'start' ? { mount, path: ctx.path, reality: reality.value, inputs: boundValues(), thread: threadField.value.trim() } : {}),
        });
        const answer = await r.json().catch(() => null);
        // i18n-ignore: the host's own sentence, shown as it said it
        if (!r.ok)
            throw Error(answer?.error ?? `HTTP ${r.status}`);
        return answer;
    };
    /** The values the person bound, by input name: a private input is the name of a secret, never its value. */
    function boundValues() {
        const declared = getDocument()?.inputs ?? [], values = {};
        for (const input of declared) {
            const value = bindings[input.name];
            if (value === undefined || value === '')
                continue;
            if (input.private === true && !PRIVATE_REF.test(String(value)))
                throw Error(l10n('workbench.ui.workflow-private-ref', 'Private environment reference'));
            values[input.name] = input.private === true ? value : input.type === 'number' ? Number(value) : input.type === 'boolean' ? value === 'true' || value === true : String(value);
        }
        return values;
    }
    const actions = h('div', { class: 'toolbar' });
    const controls = [
        ['start', l10n('workbench.ui.workflow-start', 'Start workflow')],
        ['step', l10n('workbench.ui.workflow-step', 'Run next step')],
        ['run', l10n('workbench.ui.workflow-run-all', 'Run workflow')],
        ['pause', l10n('workbench.ui.pause', 'Pause')],
        ['takeover', l10n('workbench.ui.workflow-takeover', 'Take over')],
        ['resume', l10n('workbench.ui.resume', 'Resume')],
        ['stop', l10n('workbench.ui.workflow-stop', 'Stop workflow')],
        ['approve', l10n('workbench.ui.workflow-approve', 'Approve step')],
        ['reject', l10n('workbench.ui.workflow-reject', 'Reject step')],
    ].map(([operation, label]) => {
        const b = button(label, () => operate(operation), { 'data-workflow-action': operation });
        actions.append(b);
        return [operation, b];
    });
    const ended = () => ['completed', 'stopped', 'failed'].includes(state?.status);

    /** An act on the session; `step` answers when the step is over, `run` answers at once and the view polls. */
    async function operate(operation) {
        if (pending || stopped)
            return;
        pending = true;
        if (operation !== 'state')
            element.dataset.busy = operation;
        drawControls();
        try {
            if (operation === 'start')
                await settled?.();
            state = await call(operation);
            if (stopped)
                return;
            message.replaceChildren();
            drawGraph();
            drawTimeline();
            clearTimeout(poll);
            // A run on its own is followed by asking, not by holding a request open.
            // A step that waits for an approval is followed too: another principal (an agent) may decide it.
            if (['running', 'starting', 'waiting'].includes(state.status))
                poll = setTimeout(() => operate('state'), 600);
        }
        catch (e) {
            if (!stopped)
                message.replaceChildren(notice(e.message, 'bad'));
        }
        finally {
            pending = false;
            delete element.dataset.busy;
            drawControls();
        }
    }
    /** What each control needs of the run: a start needs work to do and no run under way; a step needs a held run. */
    function drawControls() {
        const status = state?.status, live = Boolean(state) && !ended();
        const allow = {
            start: (getDocument()?.steps ?? []).some(s => s.kind && s.kind !== 'note') && !live,
            step: live && status === 'held',
            run: live && ['held', 'paused', 'taken-over', 'waiting'].includes(status),
            pause: live && ['held', 'running', 'starting', 'waiting'].includes(status),
            takeover: live && ['held', 'running', 'starting', 'waiting'].includes(status),
            resume: live && ['paused', 'taken-over'].includes(status),
            stop: live,
            // The host decides who may approve: the page's person tries, and a refusal says why.
            approve: live && Boolean(state?.approval),
            reject: live && Boolean(state?.approval),
        };
        for (const [operation, b] of controls)
            b.disabled = pending || !allow[operation];
    }
    function drawGraph() {
        const doc = getDocument() ?? {}, steps = doc.steps ?? [];
        if (!steps.length) {
            graph.replaceChildren(notice(l10n('workbench.ui.workflow-no-steps', 'This workflow has no step yet: add one in the steps table below.'), 'muted'));
            return;
        }
        const current = state?.current;
        graph.replaceChildren(...steps.map(step => {
            const after = typeof step.after === 'string' ? step.after.trim().split(/\s+/).filter(Boolean) : [];
            return h('article', { role: 'listitem', 'data-workflow-node': step.id, 'data-workflow-kind': step.kind ?? 'work', class: `notice${current === step.id ? ' workflow-current' : ''}` },
                h('strong', {}, step.id), ' ',
                h('span', { class: 'badge' }, step.kind ?? l10n('workbench.ui.work', 'Work')),
                step.channel ? h('code', {}, step.channel) : null,
                step.ref && ctx.openFile ? h('div', {}, button(step.ref, () => ctx.openFile(step.ref), { 'data-workflow-ref': step.ref })) : step.ref ? h('code', {}, step.ref) : null,
                after.length ? h('div', { class: 'workflow-edge' }, `${l10n('workbench.ui.follows', 'Follows')} ${after.join(', ')}`) : null);
        }));
    }
    function drawInputs() {
        const doc = getDocument() ?? {};
        inputs.replaceChildren(...(doc.inputs ?? []).map(input => {
            const value = bindings[input.name];
            const field = !input.private && input.type === 'boolean'
                // i18n-ignore: 'true' and 'false' are the document's values, not words
                ? h('select', { 'aria-label': input.name, onChange: e => { bindings[input.name] = e.target.value; } },
                    h('option', { value: '' }, '—'), h('option', { value: 'true', selected: value === 'true' }, 'true'), h('option', { value: 'false', selected: value === 'false' }, 'false'))
                : h('input', {
                    type: !input.private && input.type === 'number' ? 'number' : 'text',
                    'aria-label': input.name, 'data-workflow-input': input.name,
                    value: value === undefined ? '' : String(value),
                    // i18n-ignore: the placeholder shows the reference a private input takes, and the type's name
                    placeholder: input.private === true ? '${env:NAME}' : input.type ?? 'text',
                    onChange: e => { bindings[input.name] = e.target.value; },
                });
            return h('label', { class: 'sy-name' }, input.name, input.private === true ? ` · ${l10n('workbench.ui.workflow-private-ref', 'Private environment reference')}` : '', field);
        }), ...((doc.steps ?? []).some(s => s.kind === 'message' || s.kind === 'agent')
            ? [h('label', { class: 'sy-name' }, l10n('workbench.ui.workflow-thread-label', 'Thread'), threadField)] : []));
    }
    function drawTimeline() {
        if (!state) {
            timeline.replaceChildren();
            return;
        }
        const rows = (state.steps ?? []).map(step => h('tr', { 'data-workflow-step-state': step.status, 'data-workflow-step': step.id },
            h('td', {}, step.id), h('td', {}, step.kind ?? ''),
            h('td', { 'data-workflow-expects': '' }, ...(step.expects ?? []).map(e => h('div', {}, `${e.name}: ${e.status}`, e.detail ? h('span', { class: 'st-hint' }, ` · ${e.status === 'pass' ? l10n('workbench.ui.workflow-observed', 'Observed') : l10n('workbench.ui.workflow-expected', 'Expected')} ${e.equals === undefined ? '' : JSON.stringify(e.equals)}`) : null))),
            h('td', {}, step.status), h('td', {}, step.detail ?? '—',
                // A chain step that surprised the run shows what it expected and what the screen held instead.
                step.chain ? h('div', { 'data-workflow-chain': '', class: 'st-hint' },
                    h('div', {}, `${l10n('workbench.ui.workflow-expected', 'Expected')}: ${step.chain.expected ?? '—'}`),
                    h('div', {}, `${l10n('workbench.ui.workflow-seen', 'Seen')}: ${step.chain.seen ?? '—'}`)) : null,
                // Who decided a step that waited for an approval, and when: the run's record of that act.
                step.approval ? h('div', { 'data-workflow-approval': step.approval.decision, class: 'st-hint' },
                    l10n('workbench.ui.workflow-decided', '{decision} by {by} at {t}', { decision: step.approval.decision, by: step.approval.by, t: step.approval.t })) : null), h('td', {}, step.run ?? step.computer?.unit ?? '—')));
        // The step that waits for an approval is neither done nor failed: it is shown waiting, with who may approve it.
        const awaiting = state.approval;
        if (awaiting && !ended())
            rows.push(h('tr', { 'data-workflow-step-state': 'waiting', 'data-workflow-step': awaiting.step },
                h('td', {}, awaiting.step), h('td', {}, (getDocument()?.steps ?? []).find(s => s.id === awaiting.step)?.kind ?? ''), h('td', {}, '—'),
                h('td', {}, STATE().waiting),
                h('td', { 'data-workflow-approvers': '' }, l10n('workbench.ui.workflow-approvers', 'May approve: {who}', { who: awaiting.approval })), h('td', {}, '—')));
        const surprise = state.result?.surprise;
        timeline.replaceChildren(h('h3', {}, l10n('workbench.ui.workflow-run', 'Workflow run')),
            h('div', { 'data-workflow-state': state.status, class: 'st-hint' }, STATE()[state.status] ?? state.status,
                state.current ? ` · ${state.current}` : '', state.run ? h('code', {}, ` ${state.run}`) : null),
            state.error ? notice(state.error, 'bad') : null,
            h('div', { class: 'sy-scroll' }, h('table', { class: 'sy-table' }, h('thead', {}, h('tr', {},
                ...[l10n('workbench.ui.step', 'Step'), l10n('workbench.ui.kind', 'Kind'), l10n('workbench.ui.workflow-expected', 'Expected'),
                    l10n('workbench.ui.state', 'State'), l10n('workbench.ui.workflow-detail', 'Detail'), l10n('workbench.ui.workflow-child-run', 'Child run')].map(t => h('th', {}, t)))),
            h('tbody', {}, rows))),
            surprise ? notice(l10n('workbench.ui.workflow-surprise-sent', 'The run stopped at {step}: its surprise goes to {where}{to}.', { step: surprise.step, where: surprise.where, to: surprise.to ? ` (${surprise.to})` : '' }), 'warn') : null,
            h('div', { class: 'toolbar' }, button(l10n('workbench.ui.workflow-replay', 'Replay run'), () => {
                if (!state.run || !ctx.onOpenPath)
                    return;
                const dir = (ctx.path ?? '').split('/').slice(0, -1).join('/');
                ctx.onOpenPath(joinPath(dir, state.run, 'run.json'));
            }, { disabled: !state.run || !ctx.onOpenPath, 'data-workflow-action': 'replay' })));
    }
    function update() {
        drawGraph();
        drawInputs();
        drawControls();
    }
    element.append(
        h('h3', {}, l10n('workbench.ui.workflow-design', 'Workflow design')),
        h('label', { class: 'sy-name' }, l10n('workbench.ui.workflow-reality', 'The run\'s reality'), reality),
        graph, inputs, actions, message, timeline);
    return { element, update, dispose() { stopped = true; clearTimeout(poll); } };
}
