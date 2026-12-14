/**
 * A world's wiring (docs/regions.md § a world's wiring): what controls what, as a node graph. Each unit is a node with
 * a port per channel: commands in on its left edge, state out on its right. A unit of a world shows two sides, its
 * physical side and its twin (the world's simulated run). Between them stand blocks: each follow policy of world.tsx
 * `policies` (leader in, follower out), each agent seated in the open run, and, in a design, each policy of its scene. Agents and scene policies are read-only here.
 *
 * world.tsx is the only source of truth. The graph is drawn from the world as read, and every edit is written back into
 * the file through the follow section's own write (follow-ui.js): drag from a state port to a command port, or through
 * a follow block, and the follow policy is written; delete a block or its edge, and it is taken out; a field of the
 * inspector patches it. Each policy is checked by validateFollow first, and a refusal shows its message.
 *
 * The look follows the owner's Computaco topology editor: a dotted canvas, plain boxes with a hairline, ports that show
 * on hover or while linking, edges with a wide invisible hit path, a dashed rubber band while dragging, and an inspector
 * beside the canvas. Colours are the shell's tokens.
 */
import { h, tool } from './dom.js';
import { l10n } from './i18n.js';
import { followHost, worldNow, write } from './follow-ui.js';
import { followSpec } from '../../domain/world/world-operations.js';
import { realWorld, simulatedOnly } from '../../domain/world/catalogs.js';
import { putPolicy, patchPolicy, removePolicy } from '../../domain/world/world-sets.js';
import { validateFollow, followDirection, FOLLOW_DEFAULTS } from '../../domain/world/follow.js';

const SVG = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...children) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs))
        if (v !== undefined && v !== null && v !== false)
            k.startsWith('on') ? n.addEventListener(k.slice(2).toLowerCase(), v) : n.setAttribute(k, v);
    for (const c of children.flat(Infinity))
        if (c !== null && c !== undefined && c !== false)
            n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
}

const directionWord = d => ({
    'sim-control': l10n('workbench.ui.follow-sim-control', 'Sim control'),
    'digital-twin': l10n('workbench.ui.follow-digital-twin', 'Digital twin'),
    teleop: l10n('workbench.ui.wiring-teleop', 'Teleop'),
    replay: l10n('workbench.ui.wiring-replay', 'Replay'),
})[d] ?? d;
const sideWord = side => side === 'physical' ? l10n('workbench.ui.wiring-physical-side', 'Physical') : side === 'twin' ? l10n('workbench.ui.wiring-twin-side', 'Twin') : l10n('workbench.ui.wiring-sim-side', 'Simulation');

/** The sides a unit of `world` shows: a world's unit has its hardware and its twin; a design's unit one. */
export const sidesOf = world => realWorld(world) ? ['physical', 'twin'] : ['sim'];
/** The side a follow policy's leader reads (null: a run folder or another world leads) and the side it drives. */
const leaderSide = (spec, world) => spec.leader?.run === 'physical' ? 'physical' : spec.leader?.run === 'twin' ? 'twin' : null;
const followerSide = (spec, world) => spec.reality === 'physical' ? 'physical' : realWorld(world) ? 'twin' : 'sim';
/** A port's id: `<state|cmd>:<uid>:<side>:<channel>`. */
const portId = (dir, uid, side, channel) => `${dir}:${uid}:${side}:${channel}`;
const parsePort = id => { const [dir, uid, side, ...rest] = String(id).split(':'); return { dir, uid, side, channel: rest.join(':') }; };

/**
 * The graph of `world` → { units, blocks, edges }. `channelsOf(uid)` names a unit's channels ([{ id, format? }]);
 * `agents` the agents seated in the open run ([{ id, units?: [uid] }]). Pure: the view draws it, a test reads it.
 */
export function wiringGraph(world, { channelsOf = () => [], agents = [] } = {}) {
    const sides = sidesOf(world);
    const units = (world?.units ?? []).map(u => {
        const channels = (channelsOf(u.uid) ?? []).map(c => ({ id: c.id, servo: c.format === 'servo-bus' }));
        return { uid: u.uid, name: u.name ?? u.uid, sides, channels: channels.length ? channels : [{ id: '*', servo: false }] };
    });
    const byUid = new Map(units.map(u => [u.uid, u]));
    /** The channel a policy names on a unit, else its servo bus, else its first channel. */
    const channelOn = (uid, named) => { const u = byUid.get(uid); return !u ? named ?? '*' : (u.channels.find(c => c.id === named) ?? u.channels.find(c => c.servo) ?? u.channels[0]).id; };
    const blocks = [], edges = [];
    for (const p of world?.policies ?? []) {
        if (p.kind !== 'follow')
            continue;
        const id = `policy:${p.id}`, direction = followDirection(p), ls = leaderSide(p, world);
        blocks.push({ id, kind: 'follow', policy: p, direction, physical: p.reality === 'physical', editable: true });
        const local = byUid.has(p.leader?.unit) && ls;
        const from = local ? portId('state', p.leader.unit, ls, channelOn(p.leader.unit, p.leader.channel)) : `source:${p.leader?.unit ?? ''}@${p.leader?.run ?? ''}`;
        edges.push({ id: `${id}:in`, from, to: `${id}:in`, policy: p.id, source: local ? null : { unit: p.leader?.unit, run: p.leader?.run } });
        edges.push({ id: `${id}:out`, from: `${id}:out`, to: portId('cmd', p.robot, followerSide(p, world), channelOn(p.robot, p.channel)), policy: p.id });
    }
    for (const a of agents) {
        const id = `agent:${a.id}`;
        blocks.push({ id, kind: 'agent', principal: a.id, editable: false });
        for (const uid of a.units ?? [])
            if (byUid.has(uid))
                edges.push({ id: `${id}:${uid}`, from: `${id}:out`, to: portId('cmd', uid, realWorld(world) ? 'physical' : 'sim', channelOn(uid)), readOnly: true });
    }
    if (simulatedOnly(world))
        for (const p of world.scene?.policies ?? []) {
            const id = `scene:${p.id}`;
            blocks.push({ id, kind: 'scene', policy: p, editable: false });
            const robot = p.robot ?? p.body ?? p.root;
            if (byUid.has(robot))
                edges.push({ id: `${id}:out`, from: `${id}:out`, to: portId('cmd', robot, 'sim', channelOn(robot)), readOnly: true });
        }
    return { units, blocks, edges };
}

/** "a=b, c=d" ⇄ { a: 'b', c: 'd' } for a follow policy's joint map. */
const mapText = m => Object.entries(m ?? {}).map(([f, l]) => `${f}=${l}`).join(', ');
const parseMap = t => { const out = {}; for (const part of t.split(',').map(x => x.trim()).filter(Boolean)) {
    const [f, l] = part.split('=').map(x => x.trim());
    out[f] = l ?? '';
} return Object.keys(out).length ? out : undefined; };

const UNIT_W = 200, HEAD = 30, SIDE_H = 20, ROW = 22, BLOCK_W = 180, BLOCK_H = 70, GAP = 26;

/**
 * The wiring view of `world` → { el, refresh }. `services`: channelsOf(uid), agents() (seated agents), toast(e, bad),
 * and, for tests, write(world, change) and
 * status(worldId) in place of the follow section's.
 */
export function wiringView(world, services = {}) {
    const writeIt = services.write ?? write, now = () => (services.worldNow ?? worldNow)(world);
    const status = services.status ?? (id => followHost.status(id));
    let pending = null, selected = null, error = null, drag = null, states = new Map(), shown = '';
    const svg = s('svg', { class: 'wr-svg', role: 'group', 'aria-label': l10n('workbench.ui.wiring-graph', 'What controls what in {name}', { name: world.name }) });
    const canvas = h('div', { class: 'wr-canvas' }, svg);
    const hostedInspector = services.inspectorHost ?? null;
    const inspector = h('div', { class: hostedInspector ? 'wr-inspector in-dock' : 'wr-inspector' });
    if (hostedInspector)
        hostedInspector.replaceChildren(inspector);
    const note = h('div', { class: 'wr-note', 'aria-live': 'polite' });
    const bar = h('div', { class: 'wr-tools' },
        tool('plus', l10n('workbench.ui.wiring-add-follow', 'Add a follow block'), () => { pending = { leader: null, robot: null }; selected = 'pending'; paint(); }, { 'data-wiring-add': 'follow', title: l10n('workbench.ui.wiring-add-follow-title', 'A follow block: drag a unit\'s state into it and its output to a unit\'s commands; it is written into world.tsx') }),
        note);
    const body = hostedInspector
        ? h('div', { class: 'wr-body hosted' }, canvas)
        : h('div', { class: 'wr-body' }, canvas, inspector);
    const el = h('div', { class: 'wr', 'data-wiring': world.id, tabIndex: 0, onKeydown: e => {
            if ((e.key === 'Delete' || e.key === 'Backspace') && selected && e.target === el)
                void removeSelected();
        } }, bar, body);

    const say = (e, bad = true) => { error = bad ? (e?.message ?? String(e)) : null; note.textContent = error ?? ''; note.classList.toggle('bad', !!error); if (bad)
        services.toast?.(e, true); };
    const graph = () => wiringGraph(now(), { channelsOf: services.channelsOf, agents: services.agents?.() ?? [] });

    /** Writes the follow policy from a leader port to a follower port, checked by validateFollow. */
    async function connect(fromPort, toPort, extra = {}) {
        const a = parsePort(fromPort), b = parsePort(toPort), w = now();
        const spec = { ...followSpec(w, { robot: b.uid, leader: a.uid, run: a.side === 'physical' ? 'physical' : 'twin', reality: b.side === 'physical' ? 'physical' : 'simulation' }), ...extra };
        try {
            validateFollow(spec, w);
        }
        catch (e) {
            return say(e);
        }
        pending = null;
        selected = `policy:${spec.id}`;
        say(null, false);
        await writeIt(w, ws => putPolicy(ws, w.id, spec)).catch(say);
        paint();
    }
    async function patch(id, fields) {
        const w = now(), had = (w.policies ?? []).find(p => p.id === id);
        if (!had)
            return;
        const next = Object.fromEntries(Object.entries({ ...had, ...fields }).filter(([, v]) => v !== undefined));
        try {
            validateFollow(next, w);
        }
        catch (e) {
            return say(e);
        }
        say(null, false);
        await writeIt(w, ws => patchPolicy(ws, w.id, id, fields)).catch(say);
        paint();
    }
    async function removeSelected() {
        if (selected === 'pending') {
            pending = null;
            selected = null;
            return paint();
        }
        const id = String(selected ?? '').match(/^policy:([^:]+)/)?.[1];
        if (!id)
            return;
        const w = now();
        selected = null;
        await writeIt(w, ws => removePolicy(ws, w.id, id)).catch(say);
        paint();
    }
    async function stop(id) {
        try {
            await (services.stop ?? ((wid, pid) => followHost.stop(wid, pid)))(world.id, id);
        }
        catch (e) {
            say(e);
        }
    }

    /** Where each node and port is: units in the left column, blocks in the middle, read-only blocks below them. */
    function layout(g) {
        const at = new Map(), ports = new Map();
        let y = GAP;
        for (const u of g.units) {
            const top = y;
            let row = top + HEAD;
            for (const side of u.sides) {
                row += SIDE_H;
                for (const c of u.channels) {
                    ports.set(portId('cmd', u.uid, side, c.id), [GAP, row + ROW / 2]);
                    ports.set(portId('state', u.uid, side, c.id), [GAP + UNIT_W, row + ROW / 2]);
                    row += ROW;
                }
            }
            at.set(u.uid, { x: GAP, y: top, w: UNIT_W, h: row - top + 6 });
            y = row + 6 + GAP;
        }
        const bx = GAP + UNIT_W + 120;
        let by = GAP;
        const all = [...g.blocks, ...(pending ? [{ id: 'pending', kind: 'follow', pending: true, editable: true }] : [])];
        for (const b of all) {
            at.set(b.id, { x: bx, y: by, w: BLOCK_W, h: BLOCK_H });
            ports.set(`${b.id}:in`, [bx, by + BLOCK_H / 2]);
            ports.set(`${b.id}:out`, [bx + BLOCK_W, by + BLOCK_H / 2]);
            by += BLOCK_H + GAP;
        }
        const sources = [...new Set(g.edges.filter(e => e.source).map(e => e.from))];
        sources.forEach((id, i) => { ports.set(id, [bx - 60, GAP + 8 + i * 24]); });
        return { at, ports, all, sources, w: bx + BLOCK_W + 160, h: Math.max(y, by) + GAP };
    }
    /** A curve from a to b that leaves rightwards and arrives from the left, looping back when b is behind a. */
    const curve = (a, b) => { const dx = Math.max(60, Math.abs(b[0] - a[0]) / 2); return `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`; };

    function paint() {
        const g = graph(), L = layout(g), parts = [];
        svg.setAttribute('viewBox', `0 0 ${L.w} ${L.h}`);
        // Fit to the canvas, as the Computaco editor does, down to a third: a short pane shows the whole graph.
        const cw = canvas.clientWidth, ch = canvas.clientHeight, zoom = cw && ch ? Math.max(0.3, Math.min(1, (cw - 8) / L.w, (ch - 8) / L.h)) : 1;
        svg.setAttribute('width', Math.round(L.w * zoom));
        svg.setAttribute('height', Math.round(L.h * zoom));
        for (const e of g.edges) {
            const a = L.ports.get(e.from), b = L.ports.get(e.to);
            if (!a || !b)
                continue;
            const d = curve(a, b), sel = selected && e.policy && selected === `policy:${e.policy}`;
            parts.push(s('path', { class: 'wr-hit', d, 'data-edge': e.id, onPointerdown: ev => { ev.stopPropagation(); if (e.policy) {
                    selected = `policy:${e.policy}`;
                    paint();
                } } }), s('path', { class: `wr-edge${e.readOnly ? ' ro' : ''}${sel ? ' sel' : ''}`, d, 'marker-end': 'url(#wr-arrow)' }));
        }
        for (const id of L.sources) {
            const [x, y] = L.ports.get(id);
            parts.push(s('g', { class: 'wr-source', 'data-source': id }, s('circle', { cx: x, cy: y, r: 4 }), s('text', { x: x - 8, y: y + 4, 'text-anchor': 'end' }, id.slice('source:'.length))));
        }
        for (const u of g.units) {
            const box = L.at.get(u.uid), kids = [s('rect', { class: 'wr-box', x: box.x, y: box.y, width: box.w, height: box.h, rx: 3 }), s('text', { class: 'wr-title', x: box.x + 10, y: box.y + 19 }, u.name), s('text', { class: 'wr-k', x: box.x + box.w - 10, y: box.y + 19, 'text-anchor': 'end' }, u.uid)];
            for (const side of u.sides) {
                const first = L.ports.get(portId('cmd', u.uid, side, u.channels[0].id));
                kids.push(s('text', { class: `wr-side ${side}`, x: box.x + 10, y: first[1] - ROW / 2 - 5 }, sideWord(side)));
                for (const c of u.channels) {
                    const cmd = portId('cmd', u.uid, side, c.id), st = portId('state', u.uid, side, c.id), [, py] = L.ports.get(cmd);
                    kids.push(s('text', { class: 'wr-ch', x: box.x + 14, y: py + 4 }, c.id),
                        s('circle', { class: 'wr-port in', cx: box.x, cy: py, r: 5, 'data-port': cmd }, s('title', {}, l10n('workbench.ui.wiring-cmd-port', 'Commands in: {channel} ({side})', { channel: c.id, side: sideWord(side) }))),
                        s('circle', { class: 'wr-port out', cx: box.x + box.w, cy: py, r: 5, 'data-port': st }, s('title', {}, l10n('workbench.ui.wiring-state-port', 'State out: {channel} ({side}); drag to a follow block or a unit\'s commands', { channel: c.id, side: sideWord(side) }))));
                }
            }
            parts.push(s('g', { class: 'wr-node unit', 'data-unit': u.uid }, kids));
        }
        for (const b of L.all) {
            const box = L.at.get(b.id), p = b.policy, st = b.kind === 'follow' && p ? states.get(p.id) : null;
            const title = b.pending ? l10n('workbench.ui.wiring-new-follow', 'Follow (not written yet)') : b.kind === 'follow' ? directionWord(b.direction) : b.kind === 'agent' ? b.principal : p.kind;
            const sub = b.pending ? (pending.leader ? l10n('workbench.ui.wiring-pending-out', 'Drag its output to a unit\'s commands') : l10n('workbench.ui.wiring-pending-in', 'Drag a unit\'s state into it')) : b.kind === 'follow' ? `${p.id} · ${p.hz ?? FOLLOW_DEFAULTS.hz} Hz` : b.kind === 'agent' ? l10n('workbench.ui.wiring-agent', 'Agent seated in the open run') : l10n('workbench.ui.wiring-scene-policy', 'Scene policy {id}', { id: p.id });
            const state = st ? `${st.state}${st.reason ? ` · ${st.reason}` : ''}` : b.kind === 'follow' && !b.pending ? l10n('workbench.ui.follow-waiting', 'Waiting') : '';
            const kids = [s('rect', { class: `wr-box block ${b.kind}${b.pending ? ' pending' : ''}`, x: box.x, y: box.y, width: box.w, height: box.h, rx: 3 }),
                s('text', { class: 'wr-title', x: box.x + 10, y: box.y + 19 }, title), s('text', { class: 'wr-k', x: box.x + 10, y: box.y + 36 }, sub),
                state ? s('text', { class: `wr-state ${st?.state ?? 'waiting'}`, x: box.x + 10, y: box.y + 56, 'data-wiring-state': p?.id }, state) : null];
            if (b.kind === 'follow')
                kids.push(s('circle', { class: 'wr-port in', cx: box.x, cy: box.y + box.h / 2, r: 5, 'data-port': `${b.id}:in` }), s('circle', { class: 'wr-port out', cx: box.x + box.w, cy: box.y + box.h / 2, r: 5, 'data-port': `${b.id}:out` }));
            if (b.physical)
                kids.push(s('g', { class: 'wr-stop', role: 'button', tabindex: 0, 'data-wiring-stop': p.id, transform: `translate(${box.x + box.w - 26},${box.y + 8})`, onPointerdown: ev => ev.stopPropagation(), onClick: ev => { ev.stopPropagation(); void stop(p.id); } },
                    s('title', {}, l10n('workbench.ui.wiring-stop', 'Stop this follow: the hardware holds or torques off by its onStop')), s('rect', { width: 18, height: 18, rx: 2 }), s('rect', { class: 'sq', x: 5, y: 5, width: 8, height: 8, rx: 1 })));
            parts.push(s('g', { class: `wr-node${selected === b.id ? ' sel' : ''}`, 'data-block': b.id, onPointerdown: ev => { if (!ev.target.closest?.('[data-port]')) {
                    selected = b.id;
                    paint();
                } } }, kids));
        }
        svg.replaceChildren(s('defs', {}, s('marker', { id: 'wr-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' }, s('path', { d: 'M0,0 L10,5 L0,10 z', class: 'wr-arrowhead' }))), ...parts);
        paintInspector(g);
    }

    function paintInspector(g) {
        const b = g.blocks.find(x => x.id === selected);
        if (selected === 'pending')
            return inspector.replaceChildren(h('h3', {}, l10n('workbench.ui.wiring-new-follow', 'Follow (not written yet)')), h('p', { class: 'muted' }, l10n('workbench.ui.wiring-pending-help', 'Drag a unit\'s state port into its input, then its output to a unit\'s command port. Nothing is written until both ends are set.')), tool('x', l10n('workbench.ui.wiring-remove-block', 'Remove this block'), () => void removeSelected(), { class: 'danger', 'data-wiring-remove': '' }));
        if (!b)
            return inspector.replaceChildren(h('p', { class: 'muted' }, l10n('workbench.ui.wiring-help', 'Drag from a unit\'s state (right) to a unit\'s commands (left) to write a follow policy into world.tsx. Select a block to edit or remove it.')));
        if (!b.editable)
            return inspector.replaceChildren(h('h3', {}, b.kind === 'agent' ? b.principal : b.policy.kind), h('p', { class: 'muted' }, b.kind === 'agent' ? l10n('workbench.ui.wiring-agent-seated', 'An agent seated in the open run: its run view (the run picker\'s "open the run") shows who is in it') : l10n('workbench.ui.wiring-scene-ro', 'A policy of the world\'s scene: edit it in world.tsx')));
        const p = b.policy;
        const num = (name, unit, step) => { const input = h('input', { type: 'number', min: '0', step, value: String(p[name] ?? FOLLOW_DEFAULTS[name]), 'data-wiring-field': name, onChange: () => void patch(p.id, { [name]: input.value === '' ? undefined : Number(input.value) }) }); return h('label', { class: 'wr-field' }, h('span', {}, name), input, h('span', { class: 'muted' }, unit)); };
        const onStop = h('select', { 'data-wiring-field': 'onStop', onChange: () => void patch(p.id, { onStop: onStop.value }) }, [l10n('workbench.ui.channel-verb-hold', 'Hold'), l10n('workbench.ui.torque-off-2', 'Torque-off')].map(v => h('option', { value: v, selected: (p.onStop ?? FOLLOW_DEFAULTS.onStop) === v }, v)));
        const map = h('input', { type: 'text', value: mapText(p.map), placeholder: l10n('workbench.ui.wiring-map-placeholder', 'follower=leader, …'), 'data-wiring-field': 'map', onChange: () => void patch(p.id, { map: parseMap(map.value) }) });
        inspector.replaceChildren(h('h3', {}, `${directionWord(b.direction)} · ${p.id}`),
            h('p', { class: 'muted' }, l10n('workbench.ui.wiring-follow-what', '{robot} ({reality}) follows {leader} ({run})', { robot: p.robot, reality: p.reality, leader: p.leader?.unit, run: p.leader?.run })),
            num('hz', 'Hz', '1'), num('maxSpeed', 'rad/s', '0.1'), num('divergence', 'rad', '0.05'),
            h('label', { class: 'wr-field' }, h('span', {}, l10n('workbench.ui.onstop', 'onStop')), onStop),
            h('label', { class: 'wr-field' }, h('span', {}, l10n('workbench.ui.map', 'Map')), map),
            h('div', { class: 'wr-actions' }, b.physical ? tool('stop-square', l10n('workbench.ui.wiring-stop', 'Stop this follow: the hardware holds or torques off by its onStop'), () => void stop(p.id), { class: 'danger' }) : null,
                tool('x', l10n('workbench.ui.wiring-remove-policy', 'Remove this policy from world.tsx'), () => void removeSelected(), { class: 'danger', 'data-wiring-remove': '' })));
    }

    // Drag and connect: a press on a port starts a rubber band; a release on another port connects them.
    const point = ev => { const m = svg.getScreenCTM?.(); if (!m || !svg.createSVGPoint)
        return [0, 0]; const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const q = pt.matrixTransform(m.inverse()); return [q.x, q.y]; };
    svg.addEventListener('pointerdown', ev => {
        const port = ev.target.closest?.('[data-port]')?.dataset?.port ?? ev.target.getAttribute?.('data-port');
        if (!port) {
            if (ev.target === svg) {
                selected = null;
                paint();
            }
            return;
        }
        ev.preventDefault();
        const a = [Number(ev.target.getAttribute('cx')), Number(ev.target.getAttribute('cy'))];
        drag = { from: port, a, line: s('path', { class: 'wr-rubber' }) };
        svg.append(drag.line);
        canvas.classList.add('linking');
    });
    svg.addEventListener('pointermove', ev => { if (drag) {
        const b = point(ev);
        drag.line.setAttribute('d', curve(drag.a, b));
    } });
    const release = ev => {
        if (!drag)
            return;
        const d = drag;
        drag = null;
        d.line.remove();
        canvas.classList.remove('linking');
        const to = ev?.target?.closest?.('[data-port]')?.getAttribute('data-port') ?? null;
        void link(d.from, to);
    };
    svg.addEventListener('pointerup', release);
    svg.addEventListener('pointerleave', () => { if (drag) {
        drag.line.remove();
        drag = null;
        canvas.classList.remove('linking');
    } });

    /** What a drag from port `from` to port `to` (null: the empty canvas) means. */
    async function link(from, to) {
        const f = parsePort(from), t = to ? parsePort(to) : null;
        const blockOf = id => String(id).replace(/:(in|out)$/, '');
        // A unit's state onto a unit's commands: one follow policy, written now.
        if (f.dir === 'state' && t?.dir === 'cmd')
            return connect(from, to);
        // A unit's state onto the canvas or the new block's input: the new block's leader.
        if (f.dir === 'state' && (!to || to === 'pending:in')) {
            pending = { ...(pending ?? {}), leader: from };
            selected = 'pending';
            return paint();
        }
        // The new block's output onto a unit's commands: written when it has its leader.
        if (from === 'pending:out' && t?.dir === 'cmd') {
            if (!pending?.leader)
                return say(Error(l10n('workbench.ui.wiring-no-leader', 'Drag a unit\'s state into the follow block first')));
            return connect(pending.leader, to);
        }
        // A written block's output onto another unit's commands: that block now drives that unit.
        const pid = blockOf(from).match(/^policy:(.+)$/)?.[1];
        if (pid && from.endsWith(':out') && t?.dir === 'cmd')
            return patch(pid, { robot: t.uid, reality: t.side === 'physical' ? 'physical' : 'simulation', channel: undefined });
        // A unit's state onto a written block's input: that block now follows that unit.
        const into = to ? blockOf(to).match(/^policy:(.+)$/)?.[1] : null;
        if (f.dir === 'state' && into && to.endsWith(':in'))
            return patch(into, { leader: { unit: f.uid, run: f.side === 'physical' ? 'physical' : 'twin' } });
        return paint();
    }

    // Live: each follow block's state from the host, once a second while the view is shown.
    const tick = async () => {
        if (!el.isConnected && timer)
            return clearInterval(timer);
        const got = await Promise.resolve(status(world.id)).catch(() => null), list = Array.isArray(got) ? got : [];
        const next = new Map(list.map(x => [x.policy, x])), key = JSON.stringify([[...next], now().policies ?? [], now().units.length]);
        if (key !== shown) {
            shown = key;
            states = next;
            if (!drag)
                paint();
        }
    };
    const timer = services.poll === false ? null : setInterval(() => void tick(), 1000);
    void tick();
    paint();
    // The canvas has its size once mounted, and a new one when its region is resized: the fit follows.
    if (typeof ResizeObserver === 'function')
        new ResizeObserver(() => { if (!drag)
            paint(); }).observe(canvas);
    return { el, refresh: paint, link, tick };
}
