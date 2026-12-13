/**
 * Terminals in the workbench (docs/devices.md § device, session, connection). The local host owns each terminal
 * session (local-host/device-sessions.mjs); this page only connects to them. A terminal pane is one connection to one
 * session: closing the pane, or reloading the page, lets go and leaves the shell running, and the pane connects again
 * after a reload (its state names the session). Only "end" ends a session.
 *
 *   terminalMenu(anchor)   the terminal icon's menu: + new terminal (where: a cloud instance, or a machine of yours that
 *                          can launch one: this host's, or a paired host's), then every active terminal, to connect a pane
 *   mountTerminal(node, { paneState })   the `terminal` app: one connection, drawn by xterm
 *   openNewTerminal(place)  a new session at a machine's shell channel, and a pane connected to it (Connect on a unit)
 *   connectTerminal(session, host?)  a pane connected to a session that is open (a paired host's: `host`)
 *   channelTerminals(place) a shell channel's view in the devices app: its open sessions, and a new one
 *
 * A paired host's terminal is a session of that host (its device sessions, ../../runtime/local-host/device-sessions.mjs),
 * reached through the relay: opened with its `open` (the caller is connected there, as `<person>@<this host>`), typed
 * into with `send`, followed (`follow`: its retained output first, then as it comes), and ended with `close`, which is
 * its opener's end. A pane names the session and its host, so a reload follows it again. Closing the pane stops
 * following; the session runs on there.
 */
import { h, tool, button, notice } from './dom.js';
import { agentsClient } from './agents.js';
import { openMenu } from './menu.js';
import { icon } from './icons.js';
import { terminalView } from './terminal.js';
import { plainText, MAX_INPUT } from '../../domain/world/protocols/shell.js';
import { DRIVERS } from '../../domain/world/drivers.js';
import { callPeer, followPeer, networkState, peerAnswer } from './network.js';
import { l10n } from './i18n.js';
let ctx = null;
/**
 * App services: token() (the page token, or null), folderHeader() (the focused pane's folder), openTerminal({ session,
 * host? }) (a pane connected to it), confirm(options), toast(message, error?).
 */
export function configureTerminals(services) { ctx = services; }
async function call(path, { method = 'GET', body } = {}) {
    const r = await fetch(path, { method, headers: { 'x-commandagi-window': ctx?.token?.() ?? '', ...(ctx?.folderHeader?.() ?? {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text(), json = text ? JSON.parse(text) : null;
    if (!r.ok)
        throw Object.assign(Error(json?.error ?? text), { status: r.status });
    return json;
}
export const listTerminals = () => call('/sessions').then(r => r.sessions);
export const terminalPlaces = () => call('/sessions/places').then(r => r.places);
/** A session by its stream's name (`<unit>.<channel>`, `<unit>.<channel>-2` …): two terminals of one channel differ. */
const sessionName = s => s.stream.split('/').pop().replace(/@[^@]*$/, '');
/** The cloud terminal's declared policy (drivers.js, the `cloud-shell` row): what a person agrees to before it starts. */
const CLOUD_DRIVER = 'cloud-shell';
const cloudPolicy = () => Object.fromEntries((DRIVERS.find(d => d.id === CLOUD_DRIVER)?.config ?? []).map(f => [f.key, f.default]));
/** What a cloud session costs, as its host says it: its price an hour and its bound, in USD. */
const costLine = cost => cost ? l10n('workbench.ui.terminal-cost', '{spent} of {bound} USD so far · {perHour} USD an hour', { spent: cost.spent.toFixed(2), bound: cost.bound.toFixed(2), perHour: cost.perHour.toFixed(2) }) : null;
/**
 * A new terminal at `place` ({ world, unit, name, channel }), and a pane connected to it. A host that refuses for want of
 * a grant gets the offer to make one, the person's explicit act, then the open goes once more.
 */
export async function openNewTerminal(place) {
    // A paired host's machine: its session is opened there, under that host's grants for you (made on that host).
    if (place.host)
        return connectTerminal((await callPeer(place.host, 'open', { world: place.world, reality: 'physical', unit: place.unit, channel: place.channel })).session, place.host);
    const open = () => call('/sessions', { method: 'POST', body: { world: place.world, unit: place.unit, channel: place.channel } });
    let s;
    try {
        s = await open();
    }
    catch (e) {
        if (e.status !== 403)
            throw e;
        const cloud = place.driver === CLOUD_DRIVER ? cloudPolicy() : null;
        const ok = await ctx.confirm({ title: l10n('workbench.ui.terminal-grant-title', 'Grant yourself {unit}’s terminal?', { unit: place.name }), body: [l10n('workbench.ui.terminal-grant-body', '{reason}. a grant for 8 hours lets you open terminals on {unit} and type into them; every input is recorded with your name before it is written.', { reason: e.message, unit: place.name }), cloud ? l10n('workbench.ui.terminal-cloud-cost', 'Each terminal starts a cloud computer ({machine}) billed by the minute to your account. It ends when it has cost {maxUsd} USD, or {idleMinutes} minutes after its last connection, and the computer is released.', cloud) : null].filter(Boolean).join(' '), confirmLabel: l10n('workbench.ui.terminal-grant-confirm', 'Grant for 8 hours') });
        if (!ok)
            return;
        await call('/devices/grants', { method: 'POST', body: { world: place.world, units: [place.unit], channels: [place.channel], verbs: ['open', 'send'], hours: 8, note: l10n('workbench.ui.terminal-grant-note', 'To open terminals') } });
        s = await open();
    }
    connectTerminal(s.session);
}
/** A pane connected to an open session: this host's, or `host`'s (a paired host). */
export const connectTerminal = (session, host = null) => ctx.openTerminal({ session, ...(host ? { host } : {}) });
/**
 * The shell channels and the terminal sessions of the paired hosts, as each last answered a reach (network.js
 * reachPeer: its worlds' units and channels, and the sessions it holds): [{ places, sessions }] by host.
 */
function pairedTerminals() {
    const out = { places: [], sessions: [] };
    for (const peer of networkState()?.peers ?? []) {
        const tree = peerAnswer(peer.id)?.tree;
        if (!tree)
            continue;
        const shells = new Set();
        for (const w of tree.worlds ?? [])
            for (const u of w.units ?? [])
                for (const c of u.channels ?? [])
                    if (c.format === 'shell' && c.driver && c.runs === 'host') {
                        shells.add(`${w.id}#${u.uid}/${c.id}`);
                        out.places.push({ host: peer.id, hostName: peer.name ?? peer.id, world: w.id, unit: u.uid, name: u.name ?? u.uid, channel: c.id });
                    }
        for (const s of tree.sessions ?? [])
            if (s.session && shells.has(`${s.world}#${s.unit}/${s.channel}`))
                out.sessions.push({ ...s, host: peer.id, hostName: peer.name ?? peer.id });
    }
    return out;
}
/**
 * The terminal icon's menu. "+ new terminal" asks where; below it, every terminal session open on this host. Asked of
 * the host each time it opens: a session another page, pane or agent opened is there too.
 */
export async function terminalMenu(given) {
    // A press that did not focus its button (Safari) names the page: the menu opens in its upper middle.
    const anchor = given instanceof Element && given !== document.body ? given : { x: innerWidth / 2, y: innerHeight / 3 };
    if (!ctx?.token?.())
        return openMenu(anchor, [{ note: l10n('workbench.ui.terminal-needs-host', 'Terminals run on a commandagi host: open this folder with the desktop app or `pnpm commandagi daemon`.') }], { class: 'terminal-menu' });
    const [sessions, all] = await Promise.all([listTerminals(), terminalPlaces()]);
    const places = all.filter(p => p.driver !== CLOUD_DRIVER), policy = cloudPolicy(), paired = pairedTerminals();
    const act = fn => () => void fn().catch(e => ctx.toast(e, true));
    // The cloud computer is the person's own unit (its world at the user level, written by this act the first time).
    const cloud = async () => openNewTerminal(await call('/sessions/cloud', { method: 'POST' }));
    const where = () => [
        { label: l10n('workbench.ui.terminal-cloud-instance', 'Ephemeral cloud instance'), icon: 'cloud', detail: l10n('workbench.ui.terminal-cloud-bound', 'At most {maxUsd} USD', policy), title: l10n('workbench.ui.terminal-cloud-instance-title', 'A new cloud computer ({machine}) for this terminal, billed by the minute to your account; it ends at {maxUsd} USD, or {idleMinutes} minutes after its last connection', policy), run: act(cloud) },
        places.length || paired.places.length ? { head: l10n('workbench.ui.terminal-your-machines', 'Your machines') } : { note: l10n('workbench.ui.terminal-no-machine', 'No machine here can launch a terminal: place a computer (a device with a `shell` channel, like generic-computer) in a physical world of this folder.') },
        ...places.map(p => ({ label: p.name, detail: p.channel, icon: 'monitor', title: p.world, run: act(() => openNewTerminal(p)) })),
        ...paired.places.map(p => ({ label: p.name, detail: l10n('workbench.ui.terminal-on-host', 'On {host}', { host: p.hostName }), icon: 'network', title: p.world, run: act(() => openNewTerminal(p)) }))
    ];
    const active = sessions.length + paired.sessions.length;
    openMenu(anchor, [
        { label: l10n('workbench.ui.terminal-new', 'New terminal'), icon: 'plus', items: where },
        active ? { sep: true } : null,
        active ? { head: l10n('workbench.ui.terminal-active', 'Active terminals') } : null,
        ...sessions.map(s => ({ label: sessionName(s), detail: [l10n('workbench.ui.terminal-connections', '{n, plural, one {# connected} other {# connected}}', { n: s.connections.length }), costLine(s.cost)].filter(Boolean).join(' · '), icon: s.driver === CLOUD_DRIVER ? 'cloud' : 'terminal', title: s.stream, run: () => connectTerminal(s.session) })),
        ...paired.sessions.map(s => ({ label: `${s.unit}.${s.channel}`, detail: l10n('workbench.ui.terminal-on-host', 'On {host}', { host: s.hostName }), icon: 'network', title: s.session, run: () => connectTerminal(s.session, s.host) }))
    ], { class: 'terminal-menu', align: 'end' });
}
/**
 * Typed text to the session, one input at a time, in order (the driver takes one action at a time; a refusal drops
 * what waits, and nothing is retried). One promise chain holds the order: no flag says whether a send is under way.
 */
function inputQueue(send, failed) {
    let waiting = '', chain = Promise.resolve();
    return data => {
        waiting += data;
        chain = chain.then(async () => {
            while (waiting) {
                const chunk = waiting.slice(0, MAX_INPUT);
                waiting = waiting.slice(chunk.length);
                await send(chunk);
            }
        }).catch(e => { waiting = ''; failed(e); });
    };
}
/** The connection's response, read as newline-delimited events until it ends. */
export async function readEvents(response, onEvent) {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done)
            return;
        buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, i);
            buffer = buffer.slice(i + 1);
            if (line.trim())
                onEvent(JSON.parse(line));
        }
    }
}
const fromBase64 = data => Uint8Array.from(atob(data), c => c.charCodeAt(0));
/**
 * How a pane reaches its session: this host's routes, or a paired host's through the relay. `connect(signal, on)` runs
 * until the connection ends, calling `on` with { type: 'attached', ...session }, { type: 'bytes', bytes },
 * { type: 'record', record } and { type: 'session', state: 'ended', why }.
 */
function linkOf(id, host) {
    if (host)
        return {
            send: record => callPeer(host, 'send', { session: id, record }),
            stop: () => callPeer(host, 'stop', { session: id }),
            end: () => callPeer(host, 'close', { session: id }),
            async connect(signal, on) {
                let gone;
                const done = new Promise(resolve => { gone = resolve; });
                const f = await followPeer(host, { session: id, from: 0 }, {
                    onData: d => { if (d.kind === 'output')
                        on({ type: 'bytes', bytes: d.bytes });
                    else if (d.kind === 'records')
                        for (const record of d.records)
                            on({ type: 'record', record }); },
                    onEnd: ({ reason }) => { if (!signal.aborted)
                        on({ type: 'session', state: 'ended', why: reason }); gone(); }
                });
                signal.addEventListener('abort', () => f.close(), { once: true });
                // The follow's answer is the session as that host describes it; its stream folder is `path`.
                on({ type: 'attached', ...f.answer, stream: f.answer.path ?? f.answer.session, host });
                await done;
            }
        };
    const post = (op, body) => call(`/sessions/${encodeURIComponent(id)}/${op}`, { method: 'POST', body: body ?? {} });
    return {
        send: record => post('send', { record }),
        stop: () => post('stop'),
        end: () => post('end'),
        async connect(signal, on) {
            const r = await fetch(`/sessions/${encodeURIComponent(id)}/connect`, { headers: { 'x-commandagi-window': ctx?.token?.() ?? '' }, signal });
            if (!r.ok)
                return on({ type: 'session', state: 'ended', why: (await r.json().catch(() => null))?.error ?? String(r.status) });
            await readEvents(r, e => {
                if (e.type === 'attached') {
                    on(e);
                    if (e.output?.data)
                        on({ type: 'bytes', bytes: fromBase64(e.output.data) });
                }
                else
                    on(e.type === 'bytes' ? { type: 'bytes', bytes: fromBase64(e.data) } : e);
            });
        }
    };
}
const agents = agentsClient({ windowToken: () => ctx?.token?.() ?? '', folder: () => ctx?.folderHeader?.() ?? {} });
/** An instance's button title: the principal it starts, its mode, and the route a routed agent's turns are billed to. */
const instanceTitle = i => i.via ? l10n('workbench.ui.start-label-here-as-principal-billed', 'Start {label} here as {principal}, on {model} through {route} (billed to your own key; {mode}; CommandAGI\'s tools under its grants)', { label: i.label, principal: i.principal, model: i.model, route: i.via, mode: i.mode }) : l10n('workbench.ui.start-label-here-as-principal-signed', 'Start {label} here as {principal}, signed in as you ({mode}; CommandAGI\'s tools under its grants)', { label: i.label, principal: i.principal, mode: i.mode });
/**
 * One button per agent this folder can start (docs/agent-clis.md § where you use them), each typing its command into
 * this terminal: the host records the line as the shell's input, and the agent's turns in the session's run.
 */
function agentButtons(s, type) {
    const row = h('span', { class: 'agent-clis' });
    void agents.list().then(v => row.replaceChildren(...(v.instances ?? []).filter(i => i.installed && !i.missing).map(i => button(i.label, () => void agents.terminal(i.route, s.run).then(t => type(t.command + '\r'), e => ctx.toast(e, true)), { class: 'quiet', title: instanceTitle(i) }))), () => { });
    return row;
}
/**
 * The `terminal` app: a pane connected to the session its state names. What the shell said before is drawn first (the
 * host keeps its last 256 KB; the stream's data.bin has all of it), then what it says while the pane is open.
 */
export function mountTerminal(node, { paneState }) {
    const id = paneState()?.session ?? null, host = paneState()?.host ?? null, abort = new AbortController();
    const head = h('div', { class: 'toolbar terminal-head' }), notes = h('div'), slot = h('div', { class: 'terminal-slot' });
    node.append(h('div', { class: 'terminal-pane' }, head, notes, slot));
    if (!id) {
        notes.replaceChildren(notice(l10n('workbench.ui.terminal-pane-empty', 'This pane is connected to no terminal: open one from the terminal icon of a code editor.'), 'muted'));
        return () => { };
    }
    const link = linkOf(id, host);
    const type = inputQueue(data => link.send({ kind: 'command', verb: 'input', data }), e => ctx.toast(e, true));
    let resizeTimer = null;
    const view = terminalView({ label: l10n('workbench.ui.terminal', 'Terminal'), onData: type, onResize: ({ cols, rows }) => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => void link.send({ kind: 'command', verb: 'resize', cols, rows }).catch(() => { }), 150); } });
    slot.append(view.el);
    const output = [];
    const ended = why => {
        head.querySelectorAll('button[data-live]').forEach(b => { b.disabled = true; });
        notes.replaceChildren(notice(l10n('workbench.ui.terminal-ended', 'This terminal ended ({why}). Its stream keeps everything it said.', { why }), 'muted'));
    };
    const paintHead = s => head.replaceChildren(
        h('span', { class: 'terminal-name' }, sessionName(s)),
        h('small', { class: 'muted selectable', title: s.run }, s.stream),
        host ? h('small', { class: 'terminal-host', title: host }, l10n('workbench.ui.terminal-on-host', 'On {host}', { host: networkState()?.peers?.find(p => p.id === host)?.name ?? host })) : null,
        s.cost ? h('small', { class: 'terminal-cost', 'data-cost': '', title: l10n('workbench.ui.terminal-cost-title', 'Billed to your account; it ends by {until}', { until: new Date(s.cost.until).toLocaleTimeString() }) }, costLine(s.cost)) : null,
        tool('stop-square', l10n('workbench.ui.terminal-stop', 'Stop'), () => void link.stop().catch(e => ctx.toast(e, true)), { title: l10n('workbench.ui.terminal-stop-title', 'Interrupt what runs (ctrl-c); always allowed'), 'data-live': '' }),
        tool('copy', l10n('workbench.ui.copy-text', 'Copy text'), () => void navigator.clipboard?.writeText(plainText(joinBytes(output))).then(() => ctx.toast(l10n('workbench.ui.terminal-text-copied', 'Terminal text copied')), e => ctx.toast(e, true)), { title: l10n('workbench.ui.the-output-as-plain-text', 'The output as plain text') }),
        tool('trash', l10n('workbench.ui.terminal-end', 'End terminal'), () => void link.end().catch(e => ctx.toast(e, true)), { title: l10n('workbench.ui.terminal-end-title', 'End the shell for everyone connected; closing this pane only lets go'), 'data-live': '' }),
        // The agents this folder can start are this host's: a paired host's shell has its own.
        host ? null : agentButtons(s, type));
    const keep = bytes => { output.push(bytes); let kept = output.reduce((n, x) => n + x.length, 0); while (kept > 1024 * 1024 && output.length > 1)
        kept -= output.shift().length; view.write(bytes); };
    void (async () => {
        try {
            let shown = null;
            await link.connect(abort.signal, e => {
                if (e.type === 'attached') {
                    paintHead(shown = e);
                    queueMicrotask(() => { view.fit(); view.focus(); });
                }
                else if (e.type === 'bytes')
                    keep(e.bytes);
                // A cloud computer's records say what it has cost (drivers/cloud-shell.mjs).
                else if (e.type === 'record' && e.record?.cost && shown)
                    paintHead(shown = { ...shown, cost: e.record.cost });
                else if (e.type === 'session' && e.state === 'ended')
                    ended(e.why);
            });
        }
        catch (e) {
            if (!abort.signal.aborted)
                ended(e.message);
        }
    })();
    // The pane closes, or the page goes: the connection ends, and the session runs on.
    return () => { abort.abort(); clearTimeout(resizeTimer); view.dispose(); };
}
const joinBytes = list => { const all = new Uint8Array(list.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of list) {
    all.set(x, at);
    at += x.length;
} return all; };
/** A shell channel in the devices app: the terminal sessions the host holds on it, each opened in a pane, and a new one. */
export function channelTerminals(place) {
    const list = h('ul', { class: 'devices-terminals' }), el = h('div', { class: 'card devices-channel-terminals' },
        h('h3', {}, l10n('workbench.ui.terminal-sessions-of', '{channel} · terminals', { channel: place.channel })),
        notice(l10n('workbench.ui.terminal-sessions-note', 'Each terminal is a shell on the computer running the commandagi host, held by the host: closing its pane lets go and the shell runs on; only end stops it. What you type is recorded with your name before it is written, under your grant on this unit.'), 'muted'),
        list, h('div', { class: 'toolbar' }, button([icon('plus', 14), l10n('workbench.ui.terminal-new', 'New terminal')], () => void openNewTerminal(place).catch(e => ctx.toast(e, true)), { class: 'primary' })));
    void listTerminals().then(all => list.replaceChildren(...all.filter(s => s.world === place.world && s.unit === place.unit && s.channel === place.channel).map(s => h('li', {}, button([icon('terminal', 14), sessionName(s)], () => connectTerminal(s.session), { class: 'quiet', title: s.stream }))))).catch(e => list.replaceChildren(h('li', { class: 'muted' }, e.message)));
    return el;
}
