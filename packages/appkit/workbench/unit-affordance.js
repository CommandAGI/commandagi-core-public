/**
 * A unit's controls in its world's 3D view (docs/devices.md § what you do with a device): a pin at each unit that has
 * something to act on, and, at the selected unit, a card with the three ways to act on it:
 *
 *   1. drive it: its key direct controls (a robot of the scene: each joint, the gripper, home), and stop, always shown.
 *      Stop is safing (AGENTS.md § autonomy): it holds a scene's robot, and sends each connected channel of the unit its
 *      declared safing verb: the page's own channels through their drivers (devices.js stopUnit), the host's through
 *      the host (POST /units/stop: control.mjs stopUnit, which then ends every agent's session on the unit). Each is
 *      noted with the person's name before it is sent; any principal with any grant on the unit may send it;
 *   2. tell it: one prompt line. Every typed instruction goes to a model agent with tools (4): no template reads it.
 *      With no model agent on this computer the card says so and sends nothing. Stop is the button, never a word;
 *   3. open its channels: the unit in the devices app, where each channel connects and records;
 *   4. who answers: one line, this computer's first model agent that can answer by default; its menu lists this host's model agents (cardAgentsOf: `GET
 *      /agents`), those that can answer now first. A click answers the typed prompt at once: an agent CLI of this
 *      computer (Claude Code, Codex) in a local thread of the world, acting through the host's MCP control tools
 *      (tellLocal, localUnitPrompt), or a realtime agent seated on the unit's channel (seatRealtimeAgent;
 *      docs/realtime-agents.md § robots).
 *
 * Its reality is always shown (simulation, or physical: real hardware), and a physical unit says whether a standing
 * grant covers it, with the way to make one (settings → grants, or an agent's MCP tool `grant`; never made here).
 *
 * The shell draws the world view again on each render; what a person typed and what was said stay here, by pane and
 * world, so a render never loses them. Toolbar buttons are icons with tooltips; prompt text is text.
 */
import { h, loading } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { stopFailedWords } from './agents.js';
import { robotState } from '../../domain/world/robot-tasks.js';
import { isDesign, realWorld } from '../../domain/world/catalogs.js';
import { followPrincipal } from '../../domain/world/follow.js';
import { markdownText } from './markdown-text.js';
import { toolPhrase, toolPillEl } from './tool-pills.js';

/** An agent's reply, as the Markdown it writes (bold, lists, code, links): DOM nodes from the parsed tree, never HTML. */
export const agentReply = text => markdownText(text, 'unit-md');

const kept = new Map();
/** The default answerer: the first agent CLI that can answer now, else the first agent that can. */
const firstAgent = agents => agents?.find(a => !a.missing && a.kind === 'cli') ?? agents?.find(a => !a.missing) ?? null;
/** Who the card's own lines are from: it sends nothing, it only says why nothing was sent. */
const CARD = 'agent:card';
/**
 * This host's model agents, read once per page and kept a minute (`sv.agentsKey` names the host; one when absent): a
 * card that opens later finds its menu filled, and an older list is shown while a fresh one is read in the background.
 */
const agentReads = new Map();
const AGENTS_FRESH_MS = 60000;
function hostAgents(sv) {
    const key = sv.agentsKey ?? '', last = agentReads.get(key);
    if (last && (last.pending || Date.now() - last.at < AGENTS_FRESH_MS))
        return last;
    const entry = { at: Date.now(), value: last?.value ?? null, pending: null };
    entry.pending = sv.modelAgents().then(list => {
        entry.value = [...list].sort((a, b) => !!a.missing - !!b.missing);
        return entry.value;
    }).catch(e => {
        if (agentReads.get(key) === entry)
            agentReads.delete(key);
        throw e;
    }).finally(() => { entry.at = Date.now(); entry.pending = null; });
    agentReads.set(key, entry);
    return entry;
}
const keep = key => kept.get(key) ?? kept.set(key, { draft: '', said: [], busy: false, seat: null, seating: false, stopped: null, picking: false, agents: null, expanded: false, who: null, local: null }).get(key);
const STEP = 0.12;
const deg = rad => `${Math.round(rad * 180 / Math.PI)}°`;
const iconButton = (glyph, label, onClick, attrs = {}) => h('button', { type: 'button', class: ['unit-act', attrs.class].filter(Boolean).join(' '), title: attrs.title ? `${label}\n${attrs.title}` : label, 'aria-label': label, onClick, ...Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== 'class' && k !== 'title')) }, icon(glyph, 14));
/** What to try first, by what the unit is. */
export const tryWords = robot => robot ? l10n('workbench.ui.unit-try-robot-agent', 'Try: "pick up the red cube" (a model agent plans it and moves the arm), then "put it on the tray"') : l10n('workbench.ui.unit-try-any', 'Try: "move in a 10 mm pentagon from here", or "what can this unit do?"');

/**
 * The model agents this host can seat on a unit, from its `GET /agents` listing: its realtime programs, which hold a
 * unit's channel live through the host's control path. Each is { id, label, principal, needs? } (`needs`: the key this
 * computer does not hold). The symbolic family is not here: the arm planner is the card's default, not a choice.
 */
export const modelAgentsOf = listing => (listing?.programs ?? []).filter(p => p.family === 'realtime');

/**
 * Who may answer a unit's card, from this host's `GET /agents` listing: the agent CLIs' instances of this computer
 * (Claude Code, Codex …: a local thread whose agent acts through this host's MCP control tools) and the realtime
 * agents (modelAgentsOf). Each is { id, label, kind: cli | realtime, missing }: `missing` is the one thing this
 * computer lacks for it (null when it can answer now). Available ones first, in the listing's order.
 */
export function cardAgentsOf(listing) {
    const clis = (listing?.instances ?? []).map(i => ({ id: i.route ?? i.id, label: i.label ?? i.harnessLabel ?? i.id, kind: 'cli',
        missing: i.installed === false ? l10n('workbench.ui.unit-who-missing-install', '{cli} is not installed on this computer', { cli: i.harnessLabel ?? i.id })
            : i.refused ? String(i.refused.why ?? i.refused)
                : i.signedIn !== true ? l10n('workbench.ui.unit-who-missing-login', 'Not signed in: run /login in {cli}', { cli: i.harnessLabel ?? i.id }) : null }));
    const voices = modelAgentsOf(listing).map(p => ({ id: p.id, label: p.label ?? p.id, kind: 'realtime', principal: p.principal,
        missing: p.needs?.length ? l10n('workbench.ui.unit-who-missing-key', 'This computer holds no {key}', { key: p.needs.join(', ') }) : null }));
    const all = [...clis, ...voices];
    return [...all.filter(a => !a.missing), ...all.filter(a => a.missing)];
}
/**
 * The prompt a local agent CLI gets for a unit's card (docs/devices.md § who answers): the unit, its reality, and the
 * host's MCP control tools on its held channel. The agent reads it, not a person. `reality`: the run the card acts in;
 * a physical world's card acts on its twin (simulation) while the pane shows a simulated run of it.
 */
export const localUnitPrompt = ({ world, uid, name, text, reality = realWorld(world) ? 'physical' : 'simulation' }) => [
    // i18n-ignore: a prompt for a model agent, not text a person reads in the shell
    `A person typed this at the card of unit ${name} (${world.address}#${uid}), a unit of a ${isDesign(world) ? 'design (a .3d.tsx: simulated only)' : reality === 'physical' ? 'physical world: real hardware that this computer\'s host holds' : 'physical world, on its twin: a simulated run of the world, where the simulators answer and nothing reaches hardware'}:`,
    text,
    // i18n-ignore: a prompt for a model agent, not text a person reads in the shell
    `Act on it with the commandagi MCP control tools: list_units (world ${world.address}) to see its channels and open sessions, open_channel (reality ${reality}) on its channel when none is open, read_channel for its state, then send_command or run_program. On a G-code channel write the whole motion as one program (G21, G91 relative moves from where the head is now, a feed F, then G90) and run it with run_program: the host checks it against the machine's travel before it is sent. Read the state back with read_channel and say what it reports, never what you asked for. When the person connected the channel in the page, open_channel joins that session (list_units shows it open): it does not open the port again. If a tool refuses for want of a grant, grant it to yourself with the grant tool (world ${world.address}, units [${uid}], verbs open, send, run, arm, a few hours, a note that says why), then try again; the account sees it and may revoke it. If the position is unknown, declare it with send_command { verb: "declare-position" } only when the person said where the head is${reality === 'simulation' ? ', or here in a simulated run, where the simulator reports it' : ''}; else say why and stop. Work that needs other units of the world (a tool moved over a place, then another unit acts there) opens their channels the same way and runs the whole sequence with run_steps. Do not retry a refused command. Reply in short Markdown.`,
].join('\n\n');

/**
 * Seats a host realtime agent on unit `uid` of `world` (docs/realtime-agents.md § robots): a thread of the world with
 * the model agent `agent` (an id of modelAgentsOf), else this host's first realtime agent that has its key (else the
 * first one, whose refusal names the key), in the world's own reality, then a live session whose one medium is the
 * unit's first channel of records that the host binds. The session replies in text; the card's prompt and the thread's
 * conversation are its turns (tellSeated). Starting a thread of a physical world in its physical reality is the
 * act that grants the thread's agent its units until the thread closes (`threads.agentControl`,
 * docs/devices.md § threads); a simulation needs no grant. `agents`: the host's agents client (agents.js).
 * → { run, address, session, channel, agent, principal }
 */
export async function seatRealtimeAgent(agents, { world, uid, title, agent: chosen = null }) {
    const realtime = modelAgentsOf(await agents.list());
    const agent = chosen ? realtime.find(p => p.id === chosen) : realtime.find(p => !p.needs?.length) ?? realtime[0];
    if (!agent)
        throw Error(chosen ? l10n('workbench.ui.unit-seat-unknown-agent', '{agent} is not a model agent of this host', { agent: chosen }) : l10n('workbench.ui.unit-seat-no-agent', 'This host runs no realtime agent'));
    const thread = await agents.start(world.address, agent.id, title, realWorld(world) ? 'physical' : 'simulation');
    const ref = `${world.address}#${uid}`;
    try {
        const unit = ((await agents.realtimeUnits(thread.address)).units ?? []).find(x => x.ref === ref && x.medium === 'records');
        if (!unit)
            throw Error(l10n('workbench.ui.unit-seat-no-channel', 'This host binds no channel of records of {uid}, so a live agent cannot act on it', { uid }));
        const opened = await agents.realtime(thread.address, [{ source: 'unit', ref, channel: unit.channel }], { reply: 'text' });
        return { run: thread.run.id, address: thread.address, session: opened.session, channel: unit.channel, agent: agent.id, principal: agent.principal ?? `agent:${agent.id}` };
    }
    catch (e) {
        await agents.close(thread.address).catch(() => { });
        throw e;
    }
}
/**
 * A prompt to the agent `seat` holds (seatRealtimeAgent): one typed turn of its thread, which goes to its live session.
 * The host records the prompt and the answer in the thread's conversation. → { from, text }: the answer, as the card
 * shows it.
 */
export async function tellSeated(agents, seat, text) {
    const end = await agents.turn(seat.address, text, () => { });
    return { from: seat.principal, text: end?.text || l10n('workbench.ui.unit-seat-turn-ended', 'The turn ended: {state}', { state: end?.state ?? 'unknown' }) };
}
/**
 * What the card's stop did, one line per channel: the page's channels (devices.js stopUnit), then the host's (its own
 * words, control.mjs STOP_WORDS). Physical-safety text: word for word, in ASD-STE100 English (docs/regions.md § labels).
 */
const stoppedWords = (sent, host) => [
    // i18n-ignore: a physical-safety message, word for word in English (docs/regions.md § labels)
    ...sent.map(x => x.state === 'unknown' ? `${x.channel}: ${x.verb} was sent, then the link failed (${x.error}). The state of the device is unknown. Do a check of the device before you continue.`
        // i18n-ignore: a physical-safety message, word for word in English (docs/regions.md § labels)
        : x.error ? `${x.channel}: ${x.verb} was NOT sent (${x.error}).` : `${x.channel}: ${x.verb} was sent. The reply is what the device said. The reply does not show that the device stopped.`),
    ...(host.said ?? []),
    ...(host.error ? [stopFailedWords(host.error)] : []),
].join('\n');

/** Opens (or, with `on` false, closes) a unit's choice of model agent, reading this host's agents once. */
async function pickAgents(st, sv, on = !st.picking) {
    st.picking = on;
    sv.render();
    if (st.picking && !st.agents) {
        try {
            const read = hostAgents(sv);
            st.agents = read.value ?? await read.pending;
        }
        catch (e) {
            st.picking = false;
            sv.toast(e, true);
        }
        sv.render();
    }
}

/**
 * The world view's agents tab (docs/regions.md § a world's agents tab): who can act on this world. Its threads (the
 * open runs of the world, with the agents that joined each), then each unit the view gives controls to, with the
 * agents that act on it: a model agent seated on it (the card's seat), the world's follow policies whose robot it is
 * (`agent:policy-<id>`). Seating and telling go through
 * the unit's own card (cardOf), so there is one way to do each. `sv` is mountUnitAffordance's, plus
 * threads() → [{ id, label, agents }] and startThread()?.
 */
export function paintWorldAgents(el, sv, units) {
    const physical = realWorld(sv.world);
    const threads = sv.threads?.() ?? [];
    const row = (attrs, ...kids) => h('div', { class: 'world-agents-row', ...attrs }, ...kids);
    const who = (principal, words) => h('li', { 'data-world-agent': principal }, h('code', {}, principal), h('span', { class: 'muted' }, ` ${words}`));
    const unitRows = units.map(u => {
        const st = keep(`${sv.key}\n${u.uid}`), robot = !!sv.control?.robotOf(u.uid);
        const acting = [
            ...(st.seat ? [who(st.seat.principal ?? st.seat.agent, l10n('workbench.ui.world-agents-seated', 'Seated: {agent} holds its {channel} channel', { agent: st.seat.label, channel: st.seat.channel }))] : []),
            ...(sv.world.policies ?? []).filter(p => p.robot === u.uid).map(p => who(followPrincipal(p), l10n('workbench.ui.world-agents-follow', 'Follow policy: it follows {leader}', { leader: p.leader?.unit ?? '?' }))),
        ];
        return h('li', { 'data-world-agents-unit': u.uid },
            row({}, icon(robot ? 'bot' : 'channels', 14), h('strong', {}, u.name), h('span', { class: 'unit-tools-gap' }),
                iconButton('chat', l10n('workbench.ui.world-agents-tell', 'Tell it what to do'), () => sv.select(u.uid), { 'data-world-agents-tell': u.uid }),
                sv.seatAgent && !st.seat ? iconButton('brain', l10n('workbench.ui.unit-seat-choose', 'Choose a model agent for it'), () => { sv.select(u.uid); void pickAgents(st, sv, true); }, { 'data-world-agents-seat': u.uid }) : null),
            acting.length ? h('ul', { class: 'world-agents-who' }, ...acting) : h('p', { class: 'muted' }, l10n('workbench.ui.world-agents-none-on-unit', 'No agent acts on it now')));
    });
    el.replaceChildren(
        h('section', { 'data-world-agents-threads': '' },
            row({}, h('strong', {}, l10n('workbench.ui.world-agents-threads', 'Threads of this world')), h('span', { class: 'unit-tools-gap' }),
                sv.startThread ? iconButton('plus', l10n('workbench.ui.world-agents-start', 'Start a thread of this world'), () => sv.startThread(), { 'data-world-agents-start': '' }) : null),
            threads.length ? h('ul', {}, ...threads.map(t => h('li', { 'data-world-agents-thread': t.id },
                row({}, h('span', {}, t.label), h('span', { class: 'unit-tools-gap' }), sv.openThread ? iconButton('chat', l10n('workbench.ui.unit-seat-open', 'Open its thread'), () => sv.openThread(t.id)) : null),
                t.agents.length ? h('ul', { class: 'world-agents-who' }, ...t.agents.map(a => who(a, l10n('workbench.ui.world-agents-member', 'A member of the thread')))) : null)))
                : h('p', { class: 'muted' }, l10n('workbench.ui.world-agents-no-threads', 'No thread of this world is open'))),
        h('section', { 'data-world-agents-units': '' },
            h('strong', {}, l10n('workbench.ui.world-agents-units', 'Its units')),
            units.length ? h('ul', {}, ...unitRows) : h('p', { class: 'muted' }, l10n('workbench.ui.world-agents-no-units', 'No unit here has a robot or a channel to act on'))));
}

/**
 * Mounts the pins and the card into a world view's `wrap`. Returns its cleanup.
 * `sv`: { key (pane and world), scene (SceneView), world, units (the units drawn), selected (uid | null),
 *   open (whether the card shows), channelsOf(uid) → channels, control (world-sim control, or null), me() → person,
 *   grant(uid, onRead) → { covered: boolean | null, words, reading? } (onRead: called once a read in flight ends), select(uid), close(), openChannels(uid), 
 *   openGrants(), simulate() (a physical world's twin), stopUnit(uid) → [{ channel, verb, reply?, error? }] (devices.js),
 *   stopOnHost(uid) → { channels, ended, said } (the host's POST /units/stop) | absent with no host,
 *   seatAgent(uid, agentId) → a seat (seatRealtimeAgent), modelAgents() → modelAgentsOf, tellSeated(seat, text) → { from, text }
 *   (all three absent with no host), openThread(runId)?, follow(uid) → the unit's follow section (follow-ui.js) | null, toast, render(),
 *   agentsEl? (the agents tab's element: paintWorldAgents fills it), threads()?, startThread()?, armWarning(uid)? → the
 *   arming warning of a channel this page holds | null, disabledJoints(uid)? → { <joint>: pinned raw | null } }
 */
export function mountUnitAffordance(wrap, sv) {
    const layer = h('div', { class: 'unit-layer', 'data-unit-layer': '' });
    wrap.append(layer);
    const units = sv.units.filter(u => sv.control?.robotOf(u.uid) || (sv.channelsOf(u.uid) ?? []).length);
    const anchorOf = uid => {
        const robot = sv.control?.robotOf(uid);
        const b = sv.scene.boundsOf(id => id === uid || (robot && typeof id === 'string' && id.startsWith(`robot:${robot.id}:`)));
        return b ? sv.scene.project([(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]]) : null;
    };
    const pins = new Map(units.map(u => {
        const robot = !!sv.control?.robotOf(u.uid);
        const pin = h('button', { type: 'button', class: 'unit-pin' + (sv.selected === u.uid ? ' selected' : ''), 'data-unit-pin': u.uid, title: l10n('workbench.ui.unit-pin-title', '{name}: tell it what to do, or drive it', { name: u.name }), 'aria-label': l10n('workbench.ui.unit-pin-title', '{name}: tell it what to do, or drive it', { name: u.name }), onClick: () => sv.select(u.uid) }, icon(robot ? 'bot' : 'channels', 14));
        layer.append(pin);
        return [u.uid, pin];
    }));
    if (sv.agentsEl)
        paintWorldAgents(sv.agentsEl, sv, units);
    const unit = sv.open ? units.find(u => u.uid === sv.selected) : null;
    const card = unit ? cardOf(unit, sv) : null;
    if (card)
        layer.append(card.el);
    const place = () => {
        for (const [uid, pin] of pins) {
            const at = anchorOf(uid);
            pin.hidden = !at;
            if (at)
                Object.assign(pin.style, { left: `${at.x}px`, top: `${at.y}px` });
        }
        if (card) {
            const at = anchorOf(unit.uid), w = wrap.clientWidth || 600, hh = wrap.clientHeight || 400, cw = card.el.offsetWidth || 320, ch = card.el.offsetHeight || 200;
            // Like Computatrum's cursor card: just below and beside the unit's pin, its corner at the pin, flipping to the
            // other side (and above) when the view has no room; inside the view, never over the pin.
            const right = at && at.x + 18 + cw <= w - 8, left = at && at.x - 18 - cw >= 8;
            const x = !at ? 8 : right ? at.x + 18 : left ? at.x - 18 - cw : Math.min(Math.max(8, at.x + 18), w - cw - 8);
            const below = at && at.y + 4 + ch <= hh - 48;
            const y = !at ? 8 : below ? at.y + 4 : Math.min(Math.max(8, at.y - ch - 36), hh - ch - 48);
            card.el.dataset.side = `${below ? 'below' : 'above'}-${right || !left ? 'right' : 'left'}`;
            Object.assign(card.el.style, { left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` });
            card.paint?.();
        }
    };
    const off = sv.scene.onDraw(() => requestAnimationFrame(place));
    requestAnimationFrame(place);
    return () => { off(); card?.dispose?.(); layer.remove(); };
}

/**
 * Who said a line of a conversation, for its narrow speaker column (an icon, a small-caps caption under it, as the CAD
 * ribbon's tiles): you, another person, a model agent (its short name), the planner, a policy, a device, the host, or
 * the system (the card's own lines). `key` is the same for one speaker, so a run of its lines shows the icon once.
 */
export function speakerOf(from, { me = null, label = null } = {}) {
    const f = String(from ?? ''), cut = f.indexOf(':'), kind = cut < 0 ? f : f.slice(0, cut), rest = cut < 0 ? '' : f.slice(cut + 1);
    const short = s => String(s ?? '').trim().split(/[\s@/]+/)[0] || '';
    if (f === CARD || kind === 'system' || kind === 'event')
        return { key: 'system', kind: 'system', icon: 'gear', caption: l10n('workbench.ui.speaker-system', 'System') };
    if (f === me)
        return { key: f, kind: 'person', icon: 'person', caption: l10n('workbench.ui.speaker-you', 'You') };
    if (kind === 'person' || kind === 'user')
        return { key: f, kind: 'person', icon: 'person', caption: short(rest) || l10n('workbench.ui.speaker-person', 'Person') };
    if (kind === 'agent')
        return { key: f, kind: 'agent', icon: 'bot', caption: short(label) || short(rest) || l10n('workbench.ui.speaker-agent', 'Agent') };
    if (kind === 'planner')
        return { key: f, kind: 'planner', icon: 'brain', caption: l10n('workbench.ui.speaker-planner', 'Planner') };
    if (kind === 'policy')
        return { key: f, kind: 'policy', icon: 'contract', caption: short(rest) || l10n('workbench.ui.speaker-policy', 'Policy') };
    if (kind === 'device' || kind === 'unit' || kind === 'channel')
        return { key: f, kind: 'device', icon: 'cpu', caption: short(label) || short(rest.split('#').pop()) || l10n('workbench.ui.speaker-device', 'Device') };
    if (kind === 'host')
        return { key: f, kind: 'host', icon: 'laptop', caption: l10n('workbench.ui.speaker-host', 'Host') };
    return { key: f, kind: 'system', icon: 'gear', caption: short(rest || f) || l10n('workbench.ui.speaker-system', 'System') };
}
/** The speaker column: its icon and caption on the first line of a run; on the next lines of the run, empty. */
export function speakerCell(speaker, run = false, current = false) {
    return h('span', { class: 'speaker', 'data-speaker': speaker.kind, ...(run ? {} : { title: speaker.caption }) },
        run ? null : h('span', { class: 'speaker-ic', 'aria-hidden': 'true' }, current ? h('span', { class: 'unit-dot pulse' }) : icon(speaker.icon, 13)),
        run ? null : h('span', { class: 'speaker-cap' }, speaker.caption));
}
/**
 * A conversation's lines as rows, each with its speaker. The tool calls one speaker makes in a row are one row
 * (`tools`: [{ tool, input }]), so a turn of seven calls is "used 7 tools"; its text reply stays its own row.
 */
export function stepRows(said, opts = {}) {
    const rows = [];
    said.forEach((m, at) => {
        const speaker = speakerOf(m.from, { ...opts, label: m.who ?? (String(m.from).startsWith('agent:') ? opts.label : null) });
        const prev = rows.at(-1), call = { tool: m.tool, input: m.input ?? null };
        if (m.tool && prev?.tools && prev.speaker.key === speaker.key)
            return void prev.tools.push(call);
        rows.push(m.tool ? { speaker, tools: [call], at } : { speaker, text: m.text, at });
    });
    return rows;
}
/** Up to this many calls in a row show as pills; more collapse into "used N tools", which opens to the pills. */
const TOOLS_SHOWN = 2;
function toolsRow(row, st, repaint) {
    const pills = () => h('div', { class: 'tool-pills' }, row.tools.map(c => toolPillEl(c.tool, c.input)));
    if (row.tools.length <= TOOLS_SHOWN)
        return h('div', { class: 'unit-tools-row', 'data-unit-tools': String(row.tools.length) }, pills());
    st.toolsOpen ??= new Set();
    const open = st.toolsOpen.has(row.at);
    return h('div', { class: 'unit-tools-row', 'data-unit-tools': String(row.tools.length) },
        h('button', { type: 'button', class: 'unit-tools-toggle', 'aria-expanded': String(open), 'data-unit-tools-toggle': '', onClick: () => { open ? st.toolsOpen.delete(row.at) : st.toolsOpen.add(row.at); repaint(); } },
            l10n('workbench.ui.unit-used-tools', 'Used {count} tools', { count: row.tools.length }), icon(open ? 'chevron-down' : 'chevron-right', 10)),
        open ? pills() : null);
}

function cardOf(u, sv) {
    // A physical world shown on its twin: the card acts in the simulation, so it says so and needs no grant.
    const st = keep(`${sv.key}\n${u.uid}`), robot = sv.control?.robotOf(u.uid) ?? null, physical = realWorld(sv.world) && !sv.twin?.();
    // Never waits: the line shows a read in flight and fills when it arrives (the prompt and the agents are usable at once).
    const grant = physical ? sv.grant(u.uid, () => sv.render()) : null;
    const reality = h('span', { class: 'badge ' + (physical ? 'warn' : 'ok'), 'data-reality': physical ? 'physical' : 'simulation', title: physical ? l10n('workbench.ui.unit-physical-title-real', 'Physical · real hardware: a unit of a physical world; what it is told reaches real hardware, under a standing grant') : l10n('workbench.ui.unit-simulated-title', 'A simulated unit: nothing reaches hardware, and no grant is needed') }, ...(physical ? [icon('zap', 11), ' ', l10n('workbench.ui.unit-real', 'Real')] : [l10n('workbench.ui.simulation', 'Simulation')]));
    // What it is doing, as steps (Computatrum's step tree): what was said, done; the agent's latest line, current
    // while a task runs; with nothing said, the next thing to try, planned. The card shows the last few; details, more.
    const said = h('div', { class: 'unit-said selectable', 'data-unit-said': '', 'aria-live': 'polite' });
    const nowLine = h('div', { class: 'unit-now', 'data-unit-now': '' });
    const paintSaid = () => {
        const rows = stepRows(st.said, { me: sv.me(), label: st.who?.label ?? st.seat?.label });
        const lines = rows.slice(st.expanded ? -12 : -3);
        said.replaceChildren(...lines.map((row, i) => {
            const agent = row.speaker.kind === 'agent', current = st.busy && agent && i === lines.length - 1;
            const run = i > 0 && lines[i - 1].speaker.key === row.speaker.key;
            const body = row.tools ? toolsRow(row, st, paintSaid) : agent ? agentReply(row.text) : h('span', {}, row.text);
            return h('div', { class: 'unit-line' + (current ? ' current' : ''), 'data-from': row.speaker.kind, 'data-step': current ? 'current' : 'done', 'data-run': run ? 'cont' : 'start' },
                speakerCell(row.speaker, run, current), body);
        }));
        // The live state in one line: stopped, working (with the agent's last words), a seated agent, or ready.
        const last = [...st.said].reverse().find(m => m.from.startsWith('agent:'));
        const lastWords = last?.tool ? l10n('workbench.ui.unit-using', 'Using: {tool}', { tool: toolPhrase(last.tool) }) : last?.text;
        const state = st.stopped ? 'stopped' : st.busy ? 'working' : st.seat ? 'seated' : 'ready';
        const words = state === 'stopped' ? l10n('workbench.ui.unit-now-stopped', 'Stopped: read what each channel said')
            : state === 'working' ? (lastWords ?? l10n('workbench.ui.unit-now-working', 'Working…'))
                : state === 'seated' ? l10n('workbench.ui.unit-now-seated', '{agent} is seated and waits for you', { agent: st.seat.label ?? st.seat.agent })
                    : l10n('workbench.ui.unit-now-ready-who', 'Ready · {agent} answers', { agent: (st.who ?? firstAgent(st.agents))?.label ?? l10n('workbench.ui.unit-who-model', 'A model agent on this computer') });
        nowLine.dataset.state = state;
        nowLine.title = words;
        nowLine.replaceChildren(h('span', { class: 'unit-dot' + (state === 'working' ? ' pulse' : '') }), h('span', { class: 'unit-now-text' }, words));
    };
    paintSaid();
    // A render draws a new card while a task runs: what is said goes to the card shown now.
    st.paint = paintSaid;
    const field = h('input', { type: 'text', class: 'unit-prompt-field', 'data-unit-prompt': u.uid, value: st.draft, autocomplete: 'off', placeholder: l10n('workbench.ui.unit-prompt-placeholder', 'Tell the {name} what to do…', { name: u.name }), 'aria-label': l10n('workbench.ui.unit-prompt', 'What to tell {name}', { name: u.name }), onInput: () => { st.draft = field.value; } });
    // Every typed instruction goes to a model agent with tools: the one chosen in "who answers", else this computer's
    // default. No template reads it; with no model agent, the card says so and sends nothing. Stop is the button.
    const send = async () => {
        const text = field.value.trim();
        if (!text || st.busy)
            return;
        st.draft = '';
        field.value = '';
        const agent = st.who ?? await defaultAgent();
        if (agent)
            return ask(agent, text);
        st.said.push({ from: sv.me(), text }, { from: CARD, text: sv.modelAgents ? l10n('workbench.ui.unit-ask-none-3', 'No model agent can answer on this computer: sign in to Claude Code (/login) or Codex, or hold an OpenAI key. Nothing was sent') : l10n('workbench.ui.unit-tell-no-host', 'No local route: this page has no host on this computer to reach the unit. Nothing was sent') });
        sv.render();
    };
    // The first model agent of this host that can answer now (cardAgentsOf's order), read once.
    const defaultAgent = async () => {
        if (!sv.modelAgents)
            return null;
        if (!st.agents) {
            const read = hostAgents(sv);
            st.agents = read.value ?? await read.pending.catch(() => []);
        }
        return firstAgent(st.agents);
    };
    const step = (agent, text, tool, input) => { st.said.push({ from: `agent:${agent.id}`, who: agent.label, ...(tool ? { tool, input } : { text }) }); st.paint?.(); };
    /**
     * `agent` answers `text` on this unit, at once, with its steps in the card: an agent CLI in a local thread of the
     * world (tellLocal: on a physical world the thread's start is the act that grants it the world's units until it
     * closes), a realtime agent seated on the unit's channel (seatAgent, then tellSeated). One that this computer
     * cannot run says why, in the card, and nothing is sent.
     */
    const ask = async (agent, text, echo = true) => {
        if (st.busy)
            return;
        if (echo)
            st.said.push({ from: sv.me(), text });
        if (!agent.missing)
            st.who = agent;
        else {
            st.said.push({ from: `agent:${agent.id}`, who: agent.label, text: l10n('workbench.ui.unit-who-cannot', '{agent} cannot answer here: {why}. Nothing was sent', { agent: agent.label, why: agent.missing }) });
            return sv.render();
        }
        st.busy = true;
        st.expanded = true;
        sv.render();
        try {
            if (agent.kind === 'cli') {
                if (!sv.tellLocal)
                    throw Error(l10n('workbench.ui.unit-tell-no-host', 'No local route: this page has no host on this computer to reach the unit. Nothing was sent'));
                step(agent, st.local?.agent === agent.id ? l10n('workbench.ui.unit-who-turn', 'Asking {agent} in its thread…', { agent: agent.label }) : l10n('workbench.ui.unit-who-start', 'Starting {agent} on this computer, in a thread of this world…', { agent: agent.label }));
                const r = await sv.tellLocal(u.uid, agent, text, ev => {
                    const tool = ev?.tool ?? ev?.name;
                    if (tool)
                        step(agent, null, String(tool), ev.input ?? null);
                }, st.local?.agent === agent.id ? st.local : null);
                st.local = { agent: agent.id, address: r.address, run: r.run };
                step(agent, r.text || l10n('workbench.ui.unit-seat-turn-ended', 'The turn ended: {state}', { state: r.state ?? 'unknown' }));
            }
            else {
                if (st.seat?.agent !== agent.id) {
                    step(agent, l10n('workbench.ui.unit-who-seating', 'Seating {agent} on its channel…', { agent: agent.label }));
                    st.seat = { ...await sv.seatAgent(u.uid, agent.id), label: agent.label };
                }
                st.said.push({ who: agent.label, ...await sv.tellSeated(st.seat, text) });
            }
        }
        catch (e) {
            step(agent, e.message);
        }
        finally {
            st.busy = false;
            sv.render();
        }
    };
    const form = h('form', { class: 'unit-prompt', onSubmit: e => { e.preventDefault(); void send(); } }, field,
        h('button', { type: 'submit', class: 'unit-prompt-send', disabled: st.busy, title: st.who ? l10n('workbench.ui.unit-send-who', 'Send: {agent} acts on it', { agent: st.who.label }) : l10n('workbench.ui.unit-send-model', 'Send: a model agent of this computer acts on it, in a local thread of this world'), 'aria-label': l10n('workbench.ui.send', 'Send') }, icon('arrow-up', 14)));
    // Direct controls: each joint of a robot of the scene, the gripper, home. Every press is a command recorded in the
    // simulation's run with the person's name before the engine gets it.
    const joints = h('div', { class: 'unit-joints', 'data-unit-joints': '' });
    const values = new Map();
    const give = cmd => sv.control.ensure().then(() => sv.control.give({ robotId: robot.id, ...cmd }, sv.me())).catch(e => sv.toast(e, true));
    const targetOf = name => { const s = robotState(sv.control.layout(), sv.control.frame(), robot.id); return s?.joints[name]?.target ?? robot.start[name] ?? 0; };
    // A joint its calibration disables (docs/devices.md § a disabled joint) is greyed, with where it is pinned and no −/+.
    const pinned = sv.disabledJoints?.(u.uid) ?? {};
    if (robot && !physical) {
        for (const name of robot.joints.filter(n => n !== 'gripper')) {
            if (name in pinned) {
                joints.append(h('div', { class: 'unit-joint muted', 'data-joint': name, 'data-disabled': '' }, h('span', { class: 'unit-joint-name' }, name.replace(/_/g, ' ')),
                    h('span', { class: 'unit-joint-value' }, l10n('workbench.ui.joint-disabled-pinned', 'Disabled · pinned at {at}', { at: pinned[name] ?? l10n('workbench.ui.joint-its-home', 'Its home') }))));
                continue;
            }
            const v = h('span', { class: 'unit-joint-value' }, deg(robot.start[name] ?? 0));
            values.set(name, v);
            joints.append(h('div', { class: 'unit-joint', 'data-joint': name }, h('span', { class: 'unit-joint-name' }, name.replace(/_/g, ' ')),
                iconButton('arrow-left', l10n('workbench.ui.unit-joint-less', '{joint} −7°', { joint: name }), () => void give({ verb: 'actuator', name, value: targetOf(name) - STEP }), { 'data-jog': `${name}-` }), v,
                iconButton('arrow-right', l10n('workbench.ui.unit-joint-more', '{joint} +7°', { joint: name }), () => void give({ verb: 'actuator', name, value: targetOf(name) + STEP }), { 'data-jog': `${name}+` })));
        }
    }
    const stopped = h('div', { class: 'unit-stopped selectable', 'data-unit-stopped': '', hidden: !st.stopped, style: { whiteSpace: 'pre-line' } }, st.stopped ?? '');
    const stopAct = () => void (async () => {
        if (robot && sv.control?.running)
            void sv.control.give({ robotId: robot.id, verb: 'stop' }, sv.me());
        // The channels this page holds get their safing verb here; the channels this computer's host holds (a live
        // agent's, seated here or not) get theirs from the host, which then ends the agents' sessions on them.
        const [sent, host] = await Promise.all([
            sv.stopUnit(u.uid).catch(e => [{ channel: u.uid, verb: 'stop', error: e.message }]),
            sv.stopOnHost ? sv.stopOnHost(u.uid).catch(error => ({ error })) : {},
        ]);
        if (!host.error)
            st.seat = null;
        st.stopped = sent.length || host.said?.length || host.error ? stoppedWords(sent, host) : null;
        sv.render();
    })();
    // Stop is the card's one wide button, always shown at its foot (Computatrum's red bar): safing is never behind details.
    const stopTitle = l10n('workbench.ui.unit-stop-title-2', 'Stop: hold it where it is now, end the live agent seated here, and send each connected channel its safing verb. A safing command: always allowed, recorded with your name before it is sent');
    const stop = h('button', { type: 'button', class: 'unit-stop', title: stopTitle, 'aria-label': l10n('workbench.ui.stop', 'Stop'), onClick: stopAct, 'data-unit-stop': '' }, icon('stop-square', 14), h('span', {}, l10n('workbench.ui.stop', 'Stop')));
    // Who answers (docs/devices.md § who answers): the planner by default; the menu lists this host's model agents,
    // those that can answer first, the others greyed with the one thing missing. A click answers the prompt at once.
    const pick = () => pickAgents(st, sv);
    const choose = agent => {
        st.picking = false;
        const text = field.value.trim() || st.draft.trim();
        if (text) {
            st.draft = '';
            return void ask(agent, text);
        }
        if (agent.missing)
            return void ask(agent, '', false);
        st.who = agent;
        sv.render();
        field.focus?.();
    };
    const seatLine = st.seat ? h('div', { class: 'unit-seat', 'data-unit-seat': st.seat.channel },
        h('span', {}, l10n('workbench.ui.unit-seat-live', 'A live agent ({agent}) holds its {channel} channel', { agent: st.seat.label, channel: st.seat.channel })),
        sv.openThread ? iconButton('chat', l10n('workbench.ui.unit-seat-open', 'Open its thread'), () => sv.openThread(st.seat.run), { 'data-unit-seat-open': '' }) : null) : null;
    const tools = h('div', { class: 'unit-tools' },
        robot && !physical ? iconButton('minimize', l10n('workbench.ui.unit-grip-close', 'Close the gripper'), () => void give({ verb: 'grip', close: true }), { 'data-unit-grip': 'close' }) : null,
        robot && !physical ? iconButton('maximize', l10n('workbench.ui.unit-grip-open', 'Open the gripper'), () => void give({ verb: 'grip', close: false }), { 'data-unit-grip': 'open' }) : null,
        robot && !physical ? iconButton('undo', l10n('workbench.ui.unit-home', 'Home: the pose the world starts it in'), () => void give({ verb: 'ctrl', targets: robot.start }), { 'data-unit-home': '' }) : null,
        physical ? iconButton('play', l10n('workbench.ui.simulate', 'Simulate'), () => sv.simulate(), { title: l10n('workbench.ui.unit-simulate-title', 'Try it on its twin first: a simulated run of this world, nothing reaches hardware') }) : null,
        iconButton('channels', l10n('workbench.ui.unit-channels', 'Its channels'), () => sv.openChannels(u.uid), { title: l10n('workbench.ui.unit-channels-title', 'The unit in the devices app: connect a channel, watch its stream, its runs and grants'), 'data-unit-channels': '' }),
        // A guided calibration of a connected servo bus (calibrate-modal.js): only on real hardware this page holds.
        ...(physical && sv.calibrateOf ? [sv.calibrateOf(u.uid)].filter(Boolean).map(open => iconButton('crosshair', l10n('workbench.ui.unit-calibrate', 'Calibrate'), open, { title: l10n('workbench.ui.unit-calibrate-title', 'Measure each joint end to end with torque off, and write the unit\'s calibration'), 'data-unit-calibrate': '' })) : []),
        h('span', { class: 'unit-tools-gap' }));
    // The default: the first model agent of this computer that can answer (read once, as the card opens).
    if (sv.modelAgents && st.agents === null)
        st.agents = hostAgents(sv).value;
    if (sv.modelAgents && st.agents === null && !st.reading) {
        st.reading = true;
        void defaultAgent().then(() => sv.render());
    }
    const current = st.who ?? firstAgent(st.agents);
    const who = h('div', { class: 'unit-who', 'data-unit-who': current?.id ?? 'none' },
        h('span', { class: 'muted' }, l10n('workbench.ui.unit-who', 'Who answers:')),
        h('button', { type: 'button', class: 'unit-who-pick', onClick: () => void pick(), 'aria-expanded': String(st.picking), 'aria-haspopup': 'menu', disabled: st.busy || !sv.modelAgents, title: physical ? l10n('workbench.ui.unit-who-physical-title', 'A model agent answers in a thread of this world on this computer, and acts on the real unit through this host under the standing grant the thread gives it') : l10n('workbench.ui.unit-who-title-2', 'A model agent of this computer answers in a thread of this world, with the host\'s control tools'), 'data-unit-seat-start': '' },
            h('span', {}, current?.label ?? (sv.modelAgents ? l10n('workbench.ui.unit-who-model', 'A model agent on this computer') : l10n('workbench.ui.unit-who-no-host', 'No host on this computer'))), icon('chevron-down', 11)));
    const agentRow = (attrs, label, missing, onClick) => h('button', { type: 'button', role: 'menuitem', class: 'unit-agent' + (missing ? ' muted' : ''), onClick, ...(missing ? { title: missing, 'aria-disabled': 'true', 'data-missing': '' } : {}), ...attrs }, h('span', {}, label));
    const picker = st.picking ? h('div', { class: 'unit-agents', role: 'menu', 'data-unit-agents': '', 'aria-label': l10n('workbench.ui.unit-who', 'Who answers:') },
        ...(st.agents === null ? [loading(l10n('workbench.ui.unit-agents-finding', 'Finding agents…'), { 'data-unit-agents-loading': '' })]
            : st.agents.length ? st.agents.map(a => agentRow({ 'data-unit-agent': a.id, 'aria-current': String(current?.id === a.id) }, a.label, a.missing, () => choose(a)))
                : [h('p', { class: 'unit-hint muted' }, l10n('workbench.ui.unit-agents-none', 'This host has no model agent'))])) : null;
    const grantLine = physical ? h('div', { class: 'unit-grant', 'data-unit-grant': grant?.reading ? 'reading' : grant?.covered === true ? 'covered' : 'none' }, grant?.reading ? loading(grant.words) : h('span', {}, grant?.words ?? ''), grant?.covered === true ? null : iconButton('key', l10n('workbench.ui.manage-grants', 'Manage grants…'), () => sv.openGrants(), { title: l10n('workbench.ui.unit-grant-title', 'Settings → grants: a standing grant is your own act; nothing here makes one') })) : null;
    const hint = st.said.length ? null : h('p', { class: 'unit-hint muted', 'data-step': 'planned' }, h('span', { class: 'unit-step-ic', 'aria-hidden': 'true' }, h('span', { class: 'unit-dot planned' })), h('span', {}, tryWords(!!robot && !physical)));
    // Sim control on a physical unit with a servo bus, digital twin on it in its twin (follow-ui.js; docs/follow.md § UI).
    const follow = sv.follow?.(u.uid) ?? null;
    // At a glance: name, reality, the live state in one line, what it did and does now, the prompt, stop. Details (the
    // chevron) hold the direct controls, follow, calibration and the agents; the card remembers which it shows.
    const more = iconButton(st.expanded ? 'chevron-down' : 'chevron-right', st.expanded ? l10n('workbench.ui.unit-less', 'Hide its controls') : l10n('workbench.ui.unit-more', 'Its controls: joints, gripper, follow, calibration, agents'),
        () => { st.expanded = !st.expanded; sv.render(); }, { 'aria-expanded': String(st.expanded), 'data-unit-more': '' });
    const details = st.expanded ? h('div', { class: 'unit-details', 'data-unit-details': '' }, tools, seatLine, joints.childElementCount ? joints : null, follow) : null;
    // Armed in place with a joint outside its range: the driver's warning, as recorded (English), on the card itself.
    const armed = physical ? sv.armWarning?.(u.uid) ?? null : null;
    const el = h('section', { class: 'unit-card', 'data-unit-card': u.uid, 'data-expanded': String(st.expanded), 'aria-label': u.name, 'aria-busy': String(st.busy) },
        h('header', {}, icon(robot ? 'bot' : 'channels', 14), h('strong', {}, u.name), reality, h('span', { class: 'unit-tools-gap' }), more, iconButton('x', l10n('workbench.ui.close', 'Close'), () => sv.close(), { class: 'quiet', 'data-unit-close': '' })),
        nowLine, armed ? h('div', { class: 'notice warn selectable', 'data-unit-arm-warning': '' }, armed) : null, grantLine, said, hint, details, who, picker, form, stop, stopped);
    // The joints read back from the simulation, as it runs.
    let off = null;
    const paint = () => {
        if (!robot || !sv.control?.running)
            return;
        off ??= sv.control.onFrame(() => paint());
        const s = robotState(sv.control.layout(), sv.control.frame(), robot.id);
        if (s)
            for (const [name, v] of values)
                v.textContent = deg(s.joints[name]?.q ?? 0);
    };
    return { el, paint, dispose: () => off?.() };
}
