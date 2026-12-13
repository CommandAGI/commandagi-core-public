/**
 * Host driver `host-relay`: the CommandAGI ESP32 arm (SO-101 on the ESP32 servo board, firmware unchanged) on this
 * network. The arm has no socket to hold: it polls `GET /v1/streams/:sid/:did/control` (./lan-relay.mjs) and runs the
 * one action it is handed. Format `robot-ctrl`, the old normalized control actions as command records:
 *
 *   { verb: 'pose', pose: { name: value, … } }   value -1..1 across the joint's travel (gripper 0..1: closed..open)
 *   { verb: 'gripper', value }          0..1
 *   { verb: 'home' | 'reset' }          the firmware's tucked home pose
 *   { verb: 'move' | 'back' | 'turn', value? }   coarse nudges of the base joints (-1..1)
 *   { verb: 'stop' }                    torque off (the safing action; never gated, delivered first)
 *
 * The driver refuses `joint`: the firmware takes the verb and the joint name from the same "name" key, so no joint
 * action can reach a joint (ESP32-SPI-SO101-arm cloud.cpp parseAction, main.cpp runAction). Use `pose` with one joint.
 *
 * - The gate does not pace discrete machine commands like input streams (docs/devices.md § arming). One at a time
 *   still holds.
 * - The session opens disarmed. The driver refuses motion until the session is armed for the exact unit
 *   (./arming.mjs). Arming lapses when idle; disarming drops every undelivered motion.
 * - The driver records every action as a command before it queues it, and delivers it at most once. The arm takes it
 *   on its next poll (recorded as an ack: the firmware accepted it — never that the arm got there). An action the arm
 *   has not taken within `maxAgeMs` (default 5 s) expires undelivered. The driver records that and never sends it late.
 * - The firmware reports no joint positions over this path, so the arm's pose stays unknown here. The driver reports
 *   a poll gap of `silentMs` (default 10 s) and records state unknown.
 */
import { attach, lanOptions } from './lan-relay.mjs';
import { createArming } from './arming.mjs';
/** The firmware's joint names (ESP32-SPI-SO101-arm main.cpp JOINT_NAMES), used when the channel declares no joint map. */
export const FIRMWARE_JOINTS = Object.freeze(['shoulder_pan', 'shoulder_lift', 'elbow_flex', 'wrist_flex', 'wrist_roll', 'gripper']);
const MOTION = new Set(['joint', 'pose', 'gripper', 'home', 'reset', 'move', 'back', 'turn']);
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const inRange = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
/** A validated command record → the firmware's action object `{ name: <verb>, … }`; refuses what the firmware would drop. */
export function firmwareAction(record, joints = FIRMWARE_JOINTS, gripper = 'gripper') {
    const verb = record?.verb;
    const check = (name, value) => {
        if (!joints.includes(name))
            throw refuse(`unknown joint ${name}; this arm has ${joints.join(', ')}`);
        const [lo, hi] = name === gripper ? [0, 1] : [-1, 1];
        if (!inRange(value, lo, hi))
            throw refuse(`${name}: value must be ${lo}..${hi}`);
    };
    if (verb === 'joint') {
        check(record.name, record.value);
        throw refuse(`the arm's firmware cannot run a joint action (it reads the verb and the joint from the same "name" key); send { "verb": "pose", "pose": { "${record.name}": ${record.value} } }`);
    }
    if (verb === 'pose') {
        const pose = record.pose;
        if (!pose || typeof pose !== 'object' || Array.isArray(pose) || !Object.keys(pose).length)
            throw refuse('pose needs { <joint>: value }');
        for (const [k, v] of Object.entries(pose))
            check(k, v);
        return { name: 'pose', pose: { ...pose } };
    }
    if (verb === 'gripper') {
        if (!inRange(record.value, 0, 1))
            throw refuse('gripper value must be 0..1');
        return { name: 'gripper', value: record.value };
    }
    if (verb === 'home' || verb === 'reset')
        return { name: verb };
    if (verb === 'move' || verb === 'back' || verb === 'turn') {
        if (record.value !== undefined && !inRange(record.value, -1, 1))
            throw refuse(`${verb} value must be -1..1`);
        return { name: verb, ...(record.value !== undefined ? { value: record.value } : {}) };
    }
    if (verb === 'stop')
        return { name: 'stop' };
    throw refuse(`unknown arm verb ${verb}; use pose, gripper, home, reset, move, back, turn, stop`);
}
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, now = Date.now }) {
    const joints = channel.joints?.length ? channel.joints.map(j => j.name) : [...FIRMWARE_JOINTS];
    const gripper = channel.joints?.find(j => j.gripper)?.name ?? 'gripper';
    const states = channel.dir !== 'in', maxAgeMs = config.maxAgeMs ?? 5000, silentMs = config.silentMs ?? 10000;
    const queue = [];
    let lastPoll = 0, polling = false, silent = null, closed = false;
    const link = { status: 'waiting for the arm to poll' };
    const report = () => onStatus(session.status, gate.busy);
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: () => report(), idleMs: config.idleMs, label: 'arm', minGapMs: 0, perMinute: Infinity });
    const drop = why => {
        const all = queue.splice(0), stops = all.filter(a => a.action.name === 'stop');
        queue.push(...stops.slice(0, 1));
        for (const a of all.filter(a => a.action.name !== 'stop'))
            onRecord({ src: 'operator', kind: 'note', text: `not delivered (${why}): ${JSON.stringify(a.action)}` });
    };
    const watch = () => {
        clearTimeout(silent);
        silent = setTimeout(() => {
            if (closed)
                return;
            polling = false;
            link.status = `arm silent for ${Math.round(silentMs / 1000)} s · state unknown`;
            if (states)
                onRecord({ src: 'device', kind: 'state', status: 'unknown' });
            onLog(`! the arm stopped polling; its state is unknown`);
            report();
        }, silentMs);
        silent.unref?.();
    };
    const lan = await attach({
        ...lanOptions(config), kind: 'robot', unit: unit.key ?? unit.uid,
        onRegistered: name => onLog(`arm registered${name ? ` as "${name}"` : ''}`),
        control: async () => {
            lastPoll = now();
            if (!polling) {
                polling = true;
                link.status = 'arm polling';
                if (states)
                    onRecord({ src: 'device', kind: 'state', status: 'polling' });
                report();
            }
            watch();
            if (!gate.armed && queue.some(a => a.action.name !== 'stop'))
                drop('disarmed');
            while (queue.length && queue[0].action.name !== 'stop' && now() - queue[0].at > maxAgeMs) {
                const a = queue.shift();
                onRecord({ src: 'operator', kind: 'note', text: `expired undelivered after ${maxAgeMs} ms (the arm did not poll in time): ${JSON.stringify(a.action)}` });
            }
            const next = queue.shift();
            if (!next)
                return {};
            onRecord(states ? { src: 'device', kind: 'ack', text: `taken on poll: ${next.action.name}` } : { src: 'operator', kind: 'note', text: `delivered on the arm's poll: ${next.action.name}` });
            return { action: next.action };
        }
    });
    onLog(`listening for ${unit.uid ?? 'the arm'} on ${lan.url} (port ${lan.port}); provision the arm with this address and the device key · disarmed`);
    const session = {
        get status() { return `${link.status} · ${gate.status}`; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get pending() { return queue.length; },
        lan: { url: lan.url, port: lan.port },
        async send(record) {
            if (record?.verb === 'arm')
                return gate.arm(record);
            if (record?.verb === 'disarm') {
                drop('disarmed');
                return { armed: false, changed: gate.disarm('by request') };
            }
            if (record?.verb === 'stop')
                return session.stop();
            if (!MOTION.has(record?.verb))
                throw refuse(`unknown arm verb ${record?.verb}`);
            return gate.act(async () => {
                const action = firmwareAction(record, joints, gripper);
                if (queue.length >= 32)
                    throw refuse('32 actions are already waiting for the arm; not queued', 429);
                const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = record;
                onRecord({ src: 'operator', kind: 'command', ...rest });
                queue.push({ action, at: now() });
                return { status: 'queued', note: polling ? 'the arm takes it on its next poll' : 'the arm is not polling now; it expires undelivered if the arm does not poll within ' + maxAgeMs + ' ms' };
            });
        },
        /** Torque off, delivered before anything else; drops every undelivered motion and disarms. */
        async stop() {
            onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            drop('stop');
            if (!queue.length)
                queue.push({ action: { name: 'stop' }, at: now() });
            gate.disarm('stop');
            return { stopped: false, queued: true, note: polling ? 'torque off is delivered first on the arm\'s next poll' : 'the arm is not polling; torque off waits for its next poll — cut its power if it must stop now' };
        },
        async close() {
            closed = true;
            clearTimeout(silent);
            gate.close();
            await lan.detach();
        }
    };
    report();
    return session;
}
