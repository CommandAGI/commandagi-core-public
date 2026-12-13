/**
 * The simulation editor's Agents tab (docs/regions.md § a simulation's World and Run tabs; docs/formats.md §
 * simulations, agents in a scene): the agents the design attaches to its robots, and the conversation of the scene's
 * run beside the scene. It is the unit card's pattern (unit-affordance.js: the speaker column, the lines, the state dot,
 * the prompt field), over the session's own conversation: what a person types is a line of the run
 * (`streams/chat@<replica>/`), and each agent it is for answers through runtime/adapters/sim-agents.js with the
 * session's commands. Nothing here reads the words: whom a line is for is the picker's choice.
 */
import { h, tool as toolButton } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { agentReply, speakerCell, stepRows } from '../unit-affordance.js';
import { agentsClient } from '../agents.js';
import { attachSceneAgents, hostModelChat } from '../../../runtime/adapters/sim-agents.js';
import { agentModel } from '../../../domain/world/sim-agents.js';

/**
 * `session`: the editor's session. `me()`: the page's principal. `robots()`: { <id>: { joints: [{ name, lo, hi }] } }.
 * `client`: the host's agents door (agents.js agentsClient). → { el, attach(), detach() }; `attach` after the first
 * start, when the session knows its verbs.
 */
export function simAgentsPanel({ session, me, robots, toast = () => { }, client = agentsClient() }) {
    const states = new Map(), lines = h('div', { class: 'unit-said selectable', 'data-sim-chat': '', 'aria-live': 'polite' }), cards = h('div', { class: 'ev-sim-agents' });
    const agents = session.scene?.agents ?? [];
    const to = h('select', { 'aria-label': l10n('workbench.ui.sim-agents-to', 'Whom the line is for'), 'data-sim-chat-to': '' },
        h('option', { value: '' }, l10n('workbench.ui.sim-agents-everyone', 'Every agent')), ...agents.map(a => h('option', { value: `agent:${a.id}` }, a.label ?? a.id)));
    const field = h('input', { type: 'text', class: 'unit-prompt-field', 'data-sim-chat-field': '', autocomplete: 'off', placeholder: l10n('workbench.ui.sim-agents-placeholder', 'Tell the agents what to do…'), 'aria-label': l10n('workbench.ui.sim-agents-prompt', 'A line to the scene\'s agents'), onKeydown: e => { if (e.key === 'Enter')
            void send(); } });
    const noHost = client.available() ? null : h('p', { class: 'muted', 'data-sim-agents-no-host': '' }, l10n('workbench.ui.sim-agents-no-host', 'This page has no host on this computer: the agents cannot reach their model. Your lines are still written in the run'));
    let attached = null, unsay = null;
    const labelOf = from => agents.find(a => `agent:${a.id}` === from)?.label ?? null;
    function paintLines() {
        const said = session.conversation(), rows = stepRows(said, { me: me() });
        lines.replaceChildren(...rows.slice(-40).map((row, i, all) => {
            const run = i > 0 && all[i - 1].speaker.key === row.speaker.key, line = said[row.at];
            const speaker = row.speaker.kind === 'agent' ? { ...row.speaker, caption: labelOf(line.from) ?? row.speaker.caption } : row.speaker;
            return h('div', { class: 'unit-line', 'data-from': speaker.kind, 'data-run': run ? 'cont' : 'start', 'data-sim-chat-line': line.from },
                speakerCell(speaker, run), speaker.kind === 'agent' ? agentReply(row.text) : h('span', {}, row.text));
        }));
        lines.scrollTop = lines.scrollHeight;
    }
    function paintCards() {
        cards.replaceChildren(...agents.map(a => {
            const st = states.get(a.id) ?? { state: 'idle' }, words = st.state === 'thinking' ? l10n('workbench.ui.sim-agents-thinking', 'Working…') : st.state === 'error' ? l10n('workbench.ui.sim-agents-error', 'Its model did not answer: {why}', { why: st.error }) : st.stopped ? l10n('workbench.ui.sim-agents-stopped', 'Stopped: {why}', { why: st.stopped }) : l10n('workbench.ui.sim-agents-ready', 'Ready');
            return h('div', { class: 'ev-sim-robot', 'data-sim-agent': a.id, 'data-state': st.state },
                h('div', { class: 'ev-sim-robot-h' }, icon('bot', 14), h('span', { class: 'ev-sim-robot-name' }, a.label ?? a.id), h('span', { class: 'ev-sim-robot-machine', title: a.units.join(', ') }, a.units.join(', ')),
                    h('div', { class: 'toolbar' }, toolButton('stop-square', l10n('workbench.ui.sim-agents-halt', 'Stop this agent and hold its robots'), () => void halt(a.id), { class: 'danger safing', 'data-sim-agent-halt': a.id, title: l10n('workbench.ui.sim-agents-halt-title', 'End its turn and hold each robot it drives where it is (safing: always allowed)') }))),
                h('div', { class: 'unit-now', 'data-state': st.state === 'thinking' ? 'working' : st.state === 'error' ? 'stopped' : 'ready' }, h('span', { class: 'unit-dot' + (st.state === 'thinking' ? ' pulse' : '') }), h('span', { class: 'unit-now-text', title: words }, words)),
                // Its model, and what its calls in this session have cost at its route's list prices (each call is on record in the run).
                h('div', { class: 'muted', 'data-sim-agent-cost': st.costUsd ?? '' }, l10n('workbench.ui.sim-agents-model-cost', '{model} · {cost}', { model: agentModel(a), cost: typeof st.costUsd === 'number' ? `$${st.costUsd.toFixed(4)}` : l10n('workbench.ui.sim-agents-no-cost-yet', 'No call priced yet') })));
        }));
    }
    async function send() {
        const text = field.value.trim();
        if (!text)
            return;
        field.value = '';
        try {
            await session.say({ from: me(), text, ...(to.value ? { to: [to.value] } : {}) });
        }
        catch (e) {
            field.value = text;
            toast(l10n('workbench.ui.sim-agents-not-said', 'The line was not written: {message}', { message: e.message }), true);
        }
    }
    async function halt(id) {
        const stops = await attached?.halt(id, { by: me() }) ?? [];
        for (const r of stops)
            if (r?.error)
                toast(l10n('workbench.ui.sim-agents-stop-refused', 'A stop was refused: {message}', { message: r.error }), true);
    }
    const el = h('div', { class: 'ev-sim-panel', 'data-sim-panel': 'agents' },
        h('section', { class: 'ev-sim-sec' }, h('div', { class: 'ev-sim-sec-h' }, icon('bot', 12), h('span', {}, l10n('workbench.ui.sim-agents-on-units', 'Agents on its robots'))), cards),
        h('section', { class: 'ev-sim-sec' }, h('div', { class: 'ev-sim-sec-h' }, icon('chat', 12), h('span', {}, l10n('workbench.ui.sim-agents-conversation', 'The run\'s conversation'))), noHost, lines,
            h('div', { class: 'toolbar' }, to, field, toolButton('arrow-up', l10n('workbench.ui.send', 'Send'), () => void send(), { 'data-sim-chat-send': '' }))));
    paintCards();
    paintLines();
    return {
        el,
        /** The agents start hearing the run's conversation (once; again after a detach). */
        attach() {
            if (attached)
                return;
            attached = attachSceneAgents({ session, chatFor: agent => hostModelChat(client.model, agent), robots, onState: (id, st) => { states.set(id, st); paintCards(); } });
            unsay = session.subscribeSay(() => paintLines());
        },
        /** A new run is a new conversation: draw what the session holds now. */
        refresh: () => paintLines(),
        detach() { attached?.detach(); unsay?.(); attached = null; unsay = null; }
    };
}
