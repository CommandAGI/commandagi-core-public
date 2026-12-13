/**
 * Follow policies on a unit (docs/follow.md § UI): the **sim control** toggle on a physical unit with a servo bus (the
 * real unit follows its twin) and the **digital twin** toggle on the same unit shown in its twin (the twin follows the
 * real unit). The unit's card in the world view (unit-affordance.js) and the unit's details in the right dock
 * (devices-app.js) show the same section.
 *
 * Each toggle starts or stops the world's declared policy of its direction for the unit. When the world declares none,
 * the toggle first writes one into world.tsx through the world's code write-back (the smallest change of its text),
 * with the defaults of the contract. The rate and speed cap fields write into the policy the same way. Code is the
 * source of truth: the toggle never runs a policy that the file does not declare.
 *
 * Sim control never starts away from the real pose (docs/follow.md § safety, "No jump at the start"): its toggle first
 * runs digital twin until the twin is within `divergence` of the real unit, then stops it and starts sim control on
 * the host. Each step is said on the section: "syncing the twin…", then "following the twin".
 *
 * Where each runs: sim control on this computer's host (POST /devices/follow; its state from GET /devices/follow);
 * digital twin in this page, on the world's twin run (the shell's `twin` service: twin-follow.js). The sync reads both
 * poses from GET /devices/latest-state. Stop is always shown; the unit's own Stop also stops a policy on the host.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { putPolicy, patchPolicy } from '../../domain/world/world-sets.js';
import { followSpec, followOf } from '../../domain/world/world-operations.js';
import { FOLLOW_DEFAULTS } from '../../domain/world/follow.js';
import { realWorld } from '../../domain/world/catalogs.js';

let svc = null;
/**
 * Services from the shell: headers() (the window token and the folder header), worldOf(id) (the world as read now),
 * write(world, change) (change: worldSet → worldSet; written into world.tsx, or the draft while it has unsaved edits),
 * openTwin(world) (a simulated run of the world is open, started if none was), openGrants() (settings → grants),
 * toast(e, bad), fetch (tests), and `twin`: the digital twin run in this page (twin-follow.js) as
 * { start(world, policyId), stop(world, policyId), status(world, policyId) → { state, reason?, synced? } | null }.
 */
export function configureFollow(services) { svc = services; }
const twinOf = () => {
    if (!svc.twin)
        throw Object.assign(Error(l10n('workbench.ui.follow-no-twin', 'This page cannot run the twin\'s follow policies')), { human: true });
    return svc.twin;
};

const fetchIt = (...a) => (svc?.fetch ?? fetch)(...a);
// i18n-ignore: the host's own error, or the HTTP status when it said none
const json = async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(Error(b.error ?? `HTTP ${r.status}`), { human: true }); return b; };
/** This computer's host's follow routes (docs/follow.md § host). */
export const followHost = {
    start: (world, policy) => fetchIt('/devices/follow', { method: 'POST', headers: { 'content-type': 'application/json', ...svc.headers() }, body: JSON.stringify({ world, policy, action: 'start' }) }).then(json),
    stop: (world, policy) => fetchIt('/devices/follow', { method: 'POST', headers: { 'content-type': 'application/json', ...svc.headers() }, body: JSON.stringify({ world, policy, action: 'stop' }) }).then(json),
    status: world => fetchIt(`/devices/follow?world=${encodeURIComponent(world)}`, { headers: svc.headers() }).then(json),
    jogTwin: (world, unit, angles) => fetchIt('/devices/follow', { method: 'POST', headers: { 'content-type': 'application/json', ...svc.headers() }, body: JSON.stringify({ world, unit, angles, action: 'jog-twin' }) }).then(json),
    latest: (world, run, unit, channel) => fetchIt(`/devices/latest-state?${new URLSearchParams({ world, run, unit, ...(channel ? { channel } : {}) })}`, { headers: svc.headers() }).then(json),
};

/** The largest gap (rad) between two poses over the joints both name, and which joint: { joint, gap } | null. */
export function poseGap(a, b) {
    let worst = null;
    for (const [joint, q] of Object.entries(a?.angles ?? {})) {
        const r = b?.angles?.[joint];
        if (typeof q !== 'number' || typeof r !== 'number')
            continue;
        const gap = Math.abs(q - r);
        if (!worst || gap > worst.gap)
            worst = { joint, gap };
    }
    return worst;
}

/**
 * What each unit's follow is doing here, by `<world>\n<uid>`: the sim control flow's phase (idle | syncing | starting |
 * on), its progress while syncing ({ joint, gap }), the digital twin's phase, and the last error.
 */
const flows = new Map();
const flowOf = (world, uid) => flows.get(`${world}\n${uid}`) ?? flows.set(`${world}\n${uid}`, { sim: 'idle', twin: 'idle', progress: null, error: null, cancel: null }).get(`${world}\n${uid}`);
/** The host's states of the world's policies, read at most once a second while a section shows them. */
const hostStates = new Map();
const sections = new Set();
let timer = null;
const tick = () => {
    for (const s of [...sections])
        if (!s.el.isConnected)
            sections.delete(s);
    if (!sections.size) {
        clearInterval(timer);
        timer = null;
        return;
    }
    for (const world of new Set([...sections].map(s => s.world)))
        void followHost.status(world).then(list => { hostStates.set(world, new Map((Array.isArray(list) ? list : []).map(x => [x.policy, x]))); paintAll(); }, () => { });
    // While sim control is on, the twin's pose (its newest state on the host) is what its joint controls step from.
    for (const s of sections)
        s.pose?.();
    paintAll();
};
const paintAll = () => { for (const s of sections)
    s.paint(); };
const watch = s => { sections.add(s); timer ??= setInterval(tick, 1000); };

/**
 * The world as read now, or as this page last wrote it while the file is read again (a write is followed by a read
 * of the file; until then the shell's copy lacks what was written).
 */
const written = new Map();
export function worldNow(world) {
    const read = svc.worldOf(world.id) ?? world, mine = written.get(world.id);
    if (!mine)
        return read;
    const ids = new Set((read.policies ?? []).map(p => JSON.stringify(p)));
    if ((mine.policies ?? []).every(p => ids.has(JSON.stringify(p)))) {
        written.delete(world.id);
        return read;
    }
    return mine;
}
/** Writes `change` (worldSet → worldSet) into the world's file, as every follow edit of this page does. */
export async function write(world, change) {
    const changed = change({ worlds: [world] }).worlds.find(w => w.id === world.id);
    await svc.write(world, change);
    written.set(world.id, changed);
}
/**
 * The unit's policies of `directions`, each written into world.tsx (in one edit) when the world declares none, with
 * the contract's defaults and `extra` fields. -> { <direction>: policy }
 */
async function ensurePolicies(world, uid, directions, extra = {}) {
    const now = worldNow(world);
    const out = {}, add = [];
    for (const d of directions) {
        out[d] = followOf(now, uid, d);
        if (out[d])
            continue;
        out[d] = { ...followSpec({ ...now, policies: [...(now.policies ?? []), ...add] }, d === 'sim-control' ? { robot: uid, run: 'twin', reality: 'physical' } : { robot: uid, run: 'physical', reality: 'simulation' }), ...extra };
        add.push(out[d]);
    }
    if (add.length)
        await write(now, ws => add.reduce((x, spec) => putPolicy(x, now.id, spec), ws));
    return out;
}
/** The rate or speed cap of the unit's policy of `direction`, written into world.tsx (the policy too, when it is not declared). */
async function setField(world, uid, direction, field, value) {
    const now = worldNow(world), had = followOf(now, uid, direction);
    if (!had)
        return ensurePolicies(world, uid, [direction], { [field]: value });
    if (had[field] !== value)
        await write(now, ws => patchPolicy(ws, now.id, had.id, { [field]: value }));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** One press of a twin joint's −/+ in sim control: 7°, as the simulated robots' own joint controls. */
const JOG_STEP = 7 * Math.PI / 180;

/**
 * Sim control, on: digital twin until the twin is within `divergence` of the real unit (the host refuses a start away
 * from the real pose), then digital twin off and sim control on, on the host. Each step is recorded where it runs.
 */
async function simControlOn(world, uid, channel) {
    const f = flowOf(world.id, uid);
    if (f.sim !== 'idle')
        return;
    const cancelled = { now: false };
    Object.assign(f, { sim: 'syncing', progress: null, error: null, cancel: cancelled });
    paintAll();
    let twinPolicy = null, runner = null;
    try {
        const both = await ensurePolicies(world, uid, ['sim-control', 'digital-twin']), sim = both['sim-control'];
        twinPolicy = both['digital-twin'];
        const divergence = sim.divergence ?? FOLLOW_DEFAULTS.divergence;
        await svc.openTwin(world);
        runner = twinOf();
        await runner.start(worldNow(world), twinPolicy.id);
        for (const until = Date.now() + 30000;;) {
            if (cancelled.now)
                return;
            const [real, twin] = await Promise.all([followHost.latest(world.id, 'physical', uid, channel), followHost.latest(world.id, 'twin', uid, channel)]);
            f.progress = real && twin ? poseGap(real, twin) : null;
            paintAll();
            if ((f.progress && f.progress.gap <= divergence) || runner.status(world, twinPolicy.id)?.synced)
                break;
            if (Date.now() > until)
                throw Object.assign(Error(!real ? l10n('workbench.ui.follow-no-real-pose', 'No pose of the real unit: connect its servo bus first') : !twin ? l10n('workbench.ui.follow-no-twin-pose', 'No pose of the twin: is the twin running?') : l10n('workbench.ui.follow-not-synced', 'The twin did not reach the real pose: {joint} is {gap} rad away', { joint: f.progress.joint, gap: f.progress.gap.toFixed(2) })), { human: true });
            await sleep(200);
        }
        await runner.stop(world, twinPolicy.id);
        if (cancelled.now)
            return;
        f.sim = 'starting';
        paintAll();
        await followHost.start(world.id, sim.id);
        f.sim = 'on';
    }
    catch (e) {
        f.sim = 'idle';
        f.error = e.message;
        await runner?.stop(world, twinPolicy.id).catch(() => { });
    }
    finally {
        f.cancel = null;
        f.progress = null;
        paintAll();
    }
}
/** Stop: the sim control flow (wherever it is), the host's policy, and the twin's. Safe to press at any time. */
async function stopAll(world, uid) {
    const f = flowOf(world.id, uid), now = worldNow(world);
    if (f.cancel)
        f.cancel.now = true;
    const sim = followOf(now, uid, 'sim-control'), twin = followOf(now, uid, 'digital-twin');
    await Promise.all([
        sim ? followHost.stop(world.id, sim.id).catch(e => { f.error = e.message; }) : null,
        twin && svc.twin ? svc.twin.stop(world, twin.id).catch(e => { f.error = e.message; }) : null,
    ]);
    Object.assign(f, { sim: 'idle', twin: 'idle', progress: null });
    paintAll();
}
async function digitalTwin(world, uid, on) {
    const f = flowOf(world.id, uid);
    f.error = null;
    try {
        const spec = (await ensurePolicies(world, uid, ['digital-twin']))['digital-twin'];
        const runner = twinOf();
        if (on)
            await runner.start(worldNow(world), spec.id);
        else
            await runner.stop(world, spec.id);
        f.twin = on ? 'on' : 'idle';
    }
    catch (e) {
        f.twin = 'idle';
        f.error = e.message;
    }
    paintAll();
}

const STATE_WORDS = () => ({
    waiting: l10n('workbench.ui.follow-waiting', 'Waiting'),
    following: l10n('workbench.ui.follow-following', 'Following'),
    holding: l10n('workbench.ui.follow-holding', 'Holding'),
    stopped: l10n('workbench.ui.follow-stopped', 'Stopped'),
});

/**
 * The follow section of unit `uid` of the physical world `world`, or null when it has none here: a physical unit with
 * a servo-bus channel. `twinShown`: the view shows the world's twin (a simulated run), so the toggle is digital twin.
 * `where`: 'card' | 'details' (its data attribute, for the two places that show it).
 */
export function followSection({ world, uid, channels, twinShown, where }) {
    if (!svc || !realWorld(world))
        return null;
    const bus = (channels ?? []).find(c => c.format === 'servo-bus');
    if (!bus)
        return null;
    const f = flowOf(world.id, uid);
    // Sim control opens the twin to sync it: while its flow runs, the twin's view shows it too, never a second toggle.
    const direction = twinShown && f.sim === 'idle' ? 'digital-twin' : 'sim-control';
    const declared = () => followOf(worldNow(world), uid, direction);
    const on = () => direction === 'sim-control' ? f.sim !== 'idle' : f.twin === 'on';
    const label = direction === 'sim-control' ? l10n('workbench.ui.follow-sim-control', 'Sim control') : l10n('workbench.ui.follow-digital-twin', 'Digital twin');
    const what = direction === 'sim-control' ? l10n('workbench.ui.follow-sim-control-title', 'Sim control: the real unit follows its twin. It first syncs the twin to the real pose, so the real unit does not jump. Recorded in the physical run as the policy.') : l10n('workbench.ui.follow-digital-twin-title', 'Digital twin: the twin follows the real unit. Nothing reaches hardware.');
    const toggle = h('button', { type: 'button', role: 'switch', class: 'follow-toggle', 'data-follow-toggle': direction, title: what, onClick: () => {
            if (on())
                void stopAll(world, uid);
            else if (direction === 'sim-control')
                void simControlOn(world, uid, bus.id);
            else
                void digitalTwin(world, uid, true);
        } }, h('span', { class: 'follow-knob', 'aria-hidden': 'true' }), h('span', {}, label));
    const field = (name, unit, title) => {
        const input = h('input', { type: 'number', class: 'follow-field', min: '0', step: name === 'hz' ? '1' : '0.1', 'data-follow-field': name, title, 'aria-label': title,
            onChange: () => { const v = Number(input.value); if (Number.isFinite(v) && v > 0)
                void setField(world, uid, direction, name, v).catch(e => svc.toast(e, true)); } });
        return { input, el: h('label', { class: 'follow-num', title }, input, h('span', { class: 'muted' }, unit)) };
    };
    const hz = field('hz', 'Hz', l10n('workbench.ui.follow-rate', 'Rate: goals per second to the follower (written into world.tsx)'));
    const speed = field('maxSpeed', 'rad/s', l10n('workbench.ui.follow-speed-cap', 'Speed cap of each joint (written into world.tsx)'));
    const stop = h('button', { type: 'button', class: 'unit-act danger', 'data-follow-stop': direction, title: l10n('workbench.ui.follow-stop-title', 'Stop following: the follower holds where it is'), 'aria-label': l10n('workbench.ui.follow-stop', 'Stop following'), onClick: () => void stopAll(world, uid) }, icon('stop-square', 14));
    const state = h('div', { class: 'follow-state', 'data-follow-state': '', 'aria-live': 'polite' });
    // A refusal for want of a grant naming the policy's principal: the way to make one (settings → grants), never made here.
    const grants = h('button', { type: 'button', class: 'unit-act', hidden: true, 'data-follow-grants': '', title: l10n('workbench.ui.follow-grants-title', 'Settings → grants: a standing grant naming the policy (agent:policy-<id>) on this unit is your own act; nothing here makes one'), 'aria-label': l10n('workbench.ui.manage-grants', 'Manage grants…'), onClick: () => svc.openGrants?.() }, icon('key', 14));
    // Sim control's leader is the twin: each joint's −/+ moves the twin by a step from its newest angle (POST
    // /devices/follow jog-twin), and the real unit follows it through the policy's gate.
    const jointNames = (bus.joints ?? []).map(j => j.name ?? j).filter(Boolean);
    const values = new Map();
    const jog = async (joint, by) => {
        try {
            const twin = await followHost.latest(world.id, 'twin', uid, bus.id);
            const at = twin?.angles?.[joint];
            if (typeof at !== 'number')
                throw Object.assign(Error(l10n('workbench.ui.follow-jog-no-angle', 'The twin has no angle of {joint} yet', { joint })), { human: true });
            await followHost.jogTwin(world.id, uid, { [joint]: at + by });
            f.twinPose = { ...twin, angles: { ...twin.angles, [joint]: at + by } };
            paintAll();
        }
        catch (e) {
            svc.toast(e, true);
        }
    };
    const jogRow = h('div', { class: 'unit-joints', 'data-follow-jog': '', hidden: true }, ...jointNames.map(name => {
        const v = h('span', { class: 'unit-joint-value' }, '–');
        values.set(name, v);
        const arrow = (dir, sign) => h('button', { type: 'button', class: 'unit-act', 'data-jog-twin': `${name}${sign > 0 ? '+' : '-'}`, title: sign > 0 ? l10n('workbench.ui.follow-jog-more', 'Twin {joint} +7°: the real unit follows', { joint: name }) : l10n('workbench.ui.follow-jog-less', 'Twin {joint} −7°: the real unit follows', { joint: name }), 'aria-label': sign > 0 ? l10n('workbench.ui.follow-jog-more', 'Twin {joint} +7°: the real unit follows', { joint: name }) : l10n('workbench.ui.follow-jog-less', 'Twin {joint} −7°: the real unit follows', { joint: name }), onClick: () => void jog(name, sign * JOG_STEP) }, icon(dir, 14));
        return h('div', { class: 'unit-joint', 'data-joint': name }, h('span', { class: 'unit-joint-name' }, name.replace(/_/g, ' ')), arrow('arrow-left', -1), v, arrow('arrow-right', 1));
    }));
    const el = h('div', { class: 'unit-follow', 'data-follow': uid, 'data-follow-where': where }, h('div', { class: 'follow-row' }, toggle, hz.el, speed.el, stop), h('div', { class: 'follow-row' }, state, grants), jogRow);
    const s = { el, world: world.id, pose: () => {
            if (direction === 'sim-control' && f.sim === 'on' && jointNames.length)
                void followHost.latest(world.id, 'twin', uid, bus.id).then(t => { if (t?.angles) { f.twinPose = t; s.paint(); } }, () => { });
        }, paint: () => {
            jogRow.hidden = !(direction === 'sim-control' && f.sim === 'on' && jointNames.length);
            for (const [name, v] of values) {
                const q = f.twinPose?.angles?.[name];
                v.textContent = typeof q === 'number' ? `${Math.round(q * 180 / Math.PI)}°` : '–';
            }
            const spec = declared();
            toggle.setAttribute('aria-checked', String(on()));
            for (const [x, name] of [[hz.input, 'hz'], [speed.input, 'maxSpeed']])
                if (document.activeElement !== x)
                    x.value = String(spec?.[name] ?? FOLLOW_DEFAULTS[name]);
            const host = direction === 'sim-control' && spec ? hostStates.get(world.id)?.get(spec.id) : null;
            const twin = direction === 'digital-twin' && spec && f.twin === 'on' ? svc.twin?.status(world, spec.id) : null;
            const words = STATE_WORDS();
            const line = f.error ? l10n('workbench.ui.follow-error', 'Not started: {reason}', { reason: f.error })
                : direction === 'sim-control' && f.sim === 'syncing' ? (f.progress ? l10n('workbench.ui.follow-syncing-gap', 'Syncing the twin… {joint} is {gap} rad away', { joint: f.progress.joint, gap: f.progress.gap.toFixed(2) }) : l10n('workbench.ui.follow-syncing', 'Syncing the twin…'))
                    : direction === 'sim-control' && f.sim === 'starting' ? l10n('workbench.ui.follow-starting', 'Starting sim control…')
                        : host ? (host.state === 'following' ? l10n('workbench.ui.follow-following-twin', 'Following the twin')
                            // A twin nobody moves sends no fresh state: the real arm holds where the twin stands, which is following it.
                            : host.state === 'holding' ? l10n('workbench.ui.follow-following-twin-still', 'Following the twin · twin still') : `${words[host.state] ?? host.state}${host.reason ? ` · ${host.reason}` : ''}`)
                            : twin ? (twin.state === 'following' ? l10n('workbench.ui.follow-following-real', 'Following the real unit') : `${words[twin.state] ?? twin.state}${twin.reason ? ` · ${twin.reason}` : ''}`)
                                : on() ? words.waiting : !spec ? l10n('workbench.ui.follow-not-declared', 'Off · turning it on writes a {id} policy into world.tsx', { id: direction }) : l10n('workbench.ui.follow-off', 'Off');
            state.textContent = line;
            grants.hidden = !(f.error && /grant/i.test(f.error));
            state.dataset.state = f.error ? 'error' : direction === 'sim-control' && (f.sim === 'syncing' || f.sim === 'starting') ? f.sim : host?.state ?? twin?.state ?? (on() ? 'waiting' : 'off');
            // A host that stopped the policy (a divergence, a lost link, the unit's Stop) ends the flow here too.
            if (direction === 'sim-control' && f.sim === 'on' && host?.state === 'stopped')
                f.sim = 'idle';
        } };
    s.paint();
    watch(s);
    return el;
}
