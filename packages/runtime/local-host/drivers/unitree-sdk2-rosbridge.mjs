/**
 * Host driver `unitree-sdk2-rosbridge`: Unitree SDK2's low-level LowCmd and LowState (packages/domain/world/protocols/
 * unitree-sdk2.js) through rosbridge (./rosbridge-link.mjs). Format `unitree-sdk2`; the channel's `dialect` is
 * `unitree-go` (Go2) or `unitree-hg` (G1).
 *
 * The robot speaks DDS: rt/lowcmd and rt/lowstate. No DDS participant runs in this host (there is none here). A ROS 2
 * computer on the robot's network with unitree_ros2's message packages (unitree_go, unitree_hg) sees the same topics as
 * /lowcmd and /lowstate (unitreerobotics/unitree_ros2@668d1ec5a05d1c38d3306bdca7d59f2ba3581a88,
 * example/src/src/low_level_ctrl.cpp and g1/lowlevel/g1_low_level_example.cpp), and runs rosbridge_server; this driver
 * reaches the robot through it. A channel may rename them: `topics={{ lowcmd, lowstate }}` (for example lf/lowstate,
 * the low-frequency state the G1 example reads).
 *
 * - The session opens disarmed after the first LowState (none within `identifyMs`: nothing is sent). The channel must
 *   name every motor of its dialect (Go2 12, G1 29); joints that are no LowCmd slot (the Dex3 hands) are listed, not
 *   commanded. Arming (./arming.mjs) sends nothing.
 * - `targets { <joint>: { q, dq, kp, kd, tau } }`: every motor; q inside the joint's declared range; kp, kd, |tau|,
 *   |dq| at most limits.kp, .kd, .tau, .dq. Refused (422) before anything is recorded, never clamped; recorded first;
 *   one LowCmd, with its CRC, published once. A G1's LowCmd repeats its mode_machine, read from LowState: until a
 *   LowState names it, targets are refused (409).
 * - Unitree's own controllers send LowCmd at 500 Hz. This driver sends one per command; what the motors do after it
 *   is in the LowState records, and how long a motor holds a last command is the robot's firmware's rule.
 * - stop and protective-stop: the damping LowCmd (kp 0, Unitree's examples' kd, tau 0). torque {on:false}: every motor
 *   in mode 0 (Go2 "passive", G1 "Disable"); a robot that stands falls. Never gated; each disarms, is recorded first
 *   and is sent once.
 * - Lost link (closed, failed, or no LowState for `silentMs`): one state record `unknown`, disarm, close; nothing
 *   reconnects or resends; every later command is refused, and stop says to use the robot's own damping.
 * - The robot checks the LowCmd CRC; nothing here checks LowState's CRC (its IMU and BMS layouts are not modelled).
 */
import { dialectOf, slotsOf, admitTargets, targetsLowCmd, dampingLowCmd, torqueOffLowCmd, readLowState } from '../../../domain/world/protocols/unitree-sdk2.js';
import { topicName } from '../../../domain/world/protocols/rosbridge.js';
import { openRosbridge } from './rosbridge-link.mjs';
import { createArming } from './arming.mjs';
// No `identity` export: the rosbridge address names the ROS 2 computer, which may be another machine than the robot.
const refuse = (message, extra) => Object.assign(Error(message), extra);
const conflict = p => p.catch(e => { if (e.safety && e.status === undefined)
    e.status = 409; throw e; });
const ms = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
export const DEFAULT_READ_GRACE_MS = 3000;
const resolveReadGraceMs = (raw, baseSilentMs) => {
    if (raw === false)
        return 0;
    if (raw !== undefined && raw !== null && raw !== '') {
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    }
    return baseSilentMs >= 500 ? DEFAULT_READ_GRACE_MS : 0;
};
const round = v => Math.round(v * 1e4) / 1e4;
const SAFE_ADVICE = 'use the robot\'s own damping from its wireless controller, or cut its power with the robot supported';

export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { } }) {
    const d = dialectOf(channel);
    const { missing, extra } = slotsOf(d.id, channel.joints ?? []);
    if (missing.length)
        throw Error(`the channel does not name ${missing.length} ${d.robot} motor${missing.length > 1 ? 's' : ''} of LowCmd (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}): one LowCmd carries every motor`);
    const rel = { lowcmd: 'lowcmd', lowstate: 'lowstate', ...(channel.topics ?? {}) };
    const topic = { lowcmd: topicName('', rel.lowcmd), lowstate: topicName('', rel.lowstate) };
    const identifyMs = ms(config.identifyMs, 3000), silentMs = ms(config.silentMs, 1000), stateMs = ms(config.stateMs, 100);
    const readGraceMs = resolveReadGraceMs(config.readGraceMs ?? channel.readGraceMs, silentMs);
    const kdLimit = Number.isFinite(channel.limits?.kd) ? channel.limits.kd : Infinity;
    let lost = null, closed = false, inGrace = false, graceTimer = null, lastRxAt = 0, modeMachine = 0, lastKey = null, lastAt = -Infinity, identified = null;
    const statusOf = s => (lost ? 'link lost · state unknown' : inGrace ? `${s} · read grace` : s);
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(statusOf(s), busy), idleMs: config.idleMs, label: 'motors', minGapMs: 0, perMinute: Infinity });
    const link = await openRosbridge({
        url: config.url, connectMs: ms(config.connectMs, 5000), onLog,
        onLost: reason => lose(reason),
        onStatus: m => onLog(`rosbridge ${m.level}: ${m.msg}`)
    });
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        inGrace = false;
        clearInterval(graceTimer);
        graceTimer = null;
        gate.disarm(`link lost (${reason})`);
        identified?.(null);
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (open a new session to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        link.close();
    }
    function onState(msg) {
        let s;
        try {
            s = readLowState(d.id, msg);
        }
        catch (e) {
            return void onLog(`! ${e.message}: not recorded`);
        }
        lastRxAt = Date.now();
        if (inGrace) {
            inGrace = false;
            onLog(`${d.lowState} resumed during read grace; outgoing targets re-enabled`);
            onStatus(statusOf(gate.status), gate.busy);
        }
        if (d.id === 'unitree-hg' && s.modeMachine && s.modeMachine !== modeMachine) {
            if (modeMachine)
                onLog(`! the G1 reports mode_machine ${s.modeMachine}, not ${modeMachine}`);
            modeMachine = s.modeMachine;
        }
        identified?.(true);
        const values = {};
        for (const [name, j] of Object.entries(s.joints))
            if (j.q !== null)
                values[name] = round(j.q);
        if (d.id === 'unitree-hg')
            values.mode_machine = modeMachine;
        const key = JSON.stringify(values);
        if (key === lastKey || Date.now() - lastAt < stateMs)
            return;
        lastKey = key;
        lastAt = Date.now();
        onRecord({ src: 'device', kind: 'state', status: 'reading', values });
    }
    try {
        link.subscribe(topic.lowstate, d.lowState, onState, { throttleRate: Math.min(stateMs, 100), queueLength: 1 });
        link.advertise(topic.lowcmd, d.lowCmd);
    }
    catch (e) {
        closed = true;
        gate.close();
        link.close();
        throw e;
    }
    const ok = await new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), identifyMs);
        timer.unref?.();
        identified = v => { clearTimeout(timer); resolve(v); };
    });
    identified = null;
    if (!ok) {
        closed = true;
        gate.close();
        link.close();
        throw Error(lost ? `the rosbridge link was lost before the first LowState: ${lost}` : `no ${d.lowState} on ${topic.lowstate} within ${identifyMs} ms through ${link.address}: is unitree_ros2's ${d.id === 'unitree-go' ? 'unitree_go' : 'unitree_hg'} built on that computer, and is it on the robot's network? Nothing was sent`);
    }
    lastRxAt = Date.now();
    link.watch(topic.lowstate, silentMs + readGraceMs);
    if (readGraceMs > 0) {
        graceTimer = setInterval(() => {
            if (lost || closed)
                return;
            const elapsed = Date.now() - lastRxAt;
            if (elapsed > silentMs && elapsed <= silentMs + readGraceMs) {
                if (!inGrace) {
                    inGrace = true;
                    onLog(`! nothing on ${topic.lowstate} for ${silentMs} ms: entering read grace (${readGraceMs} ms); outgoing targets paused (session remains armed)`);
                    onStatus(statusOf(gate.status), gate.busy);
                }
            }
            else if (elapsed > silentMs + readGraceMs) {
                lose(`nothing on ${topic.lowstate} for ${silentMs} ms (read grace ${readGraceMs} ms exceeded)`);
            }
        }, Math.max(10, Math.min(100, Math.floor(silentMs / 4))));
        graceTimer.unref?.();
    }
    onLog(`identified: ${d.robot} low-level state (${d.lowState}) on ${topic.lowstate} through ${link.address}${d.id === 'unitree-hg' ? ` · mode_machine ${modeMachine || 'not yet known'}` : ''}${extra.length ? ` · not commanded here: ${extra.length} joints that are no LowCmd motor (${extra.slice(0, 3).join(', ')}${extra.length > 3 ? ' …' : ''})` : ''} · disarmed`);

    /** Record first, then publish once. A safing command is sent even before mode_machine is known (it says so). */
    function sendLowCmd(msg) {
        link.publish(topic.lowcmd, msg);
    }
    async function safing(verb, build, note, extraFields = {}) {
        onRecord({ src: 'operator', kind: 'command', verb, ...extraFields });
        gate.disarm(verb === 'torque' ? 'torque off' : verb);
        if (lost || closed)
            return { stopped: false, reason: `link lost (${lost ?? 'closed'}); the robot's state is unknown: ${SAFE_ADVICE}` };
        const msg = build();
        try {
            sendLowCmd(msg);
        }
        catch (e) {
            return { stopped: false, reason: `${e.message}; the robot's state is unknown: ${SAFE_ADVICE}` };
        }
        const unknownMachine = d.id === 'unitree-hg' && !modeMachine ? '; mode_machine was not yet known (sent as 0), so the G1 may ignore it' : '';
        return { stopped: true, crc: msg.crc, note: `${note}${unknownMachine}` };
    }
    const damping = verb => safing(verb, () => dampingLowCmd(d.id, { modeMachine, kdLimit }), `one damping LowCmd on ${topic.lowcmd}: every motor kp 0, kd ${d.id === 'unitree-go' ? Math.min(1, kdLimit) : 'per Unitree\'s G1 example'}, tau 0; the joints resist motion and hold no pose`);
    const session = {
        get status() { return statusOf(gate.status); },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get readGrace() { return inGrace; },
        dialect: d.id,
        get modeMachine() { return modeMachine; },
        async send(r = {}) {
            const verb = r?.verb;
            if (verb === 'stop')
                return session.stop();
            if (verb === 'protective-stop')
                return damping('protective-stop');
            if (verb === 'torque' && r.on === false)
                return safing('torque', () => torqueOffLowCmd(d.id, { modeMachine }), `one LowCmd on ${topic.lowcmd} with every motor in mode 0 (disabled). WARNING: the motors are no longer driven; a standing robot falls`, { on: false });
            if (verb === 'disarm') {
                gate.disarm(`disarmed${r.by ? ` by ${r.by}` : ''}`);
                return { armed: false, note: 'nothing sent: the motors keep their last command; stop sends the damping command' };
            }
            if (lost)
                throw refuse(`link lost (${lost}); the robot's state is unknown: open a new session to go on (nothing is resent)`, { status: 502 });
            if (verb === 'arm')
                return gate.arm(r);
            if (verb !== 'targets')
                throw refuse(`${verb === 'torque' ? 'torque on' : verb ?? 'a record with no verb'} is not a verb of this channel (targets, stop, protective-stop, torque off)`, { status: 422 });
            return conflict(gate.act(async () => {
                if (inGrace)
                    throw refuse(`read grace: no ${d.lowState} on ${topic.lowstate} for ${silentMs} ms; outgoing targets paused while holding (session remains armed)`, { status: 409 });
                if (d.id === 'unitree-hg' && !modeMachine)
                    throw refuse('the G1\'s mode_machine is not known yet (no LowState has named it): its LowCmd must repeat it; not sent', { status: 409 });
                const a = admitTargets(d.id, channel, r.targets);
                if (a.refusal)
                    throw refuse(`targets refused by the declared bounds, not sent: ${a.refusal}`, { status: 422 });
                const msg = targetsLowCmd(d.id, a.targets, { modeMachine });
                onRecord({ src: 'operator', kind: 'command', verb: 'targets', joints: a.targets, crc: msg.crc, ...(d.id === 'unitree-hg' ? { mode_machine: modeMachine } : {}) });
                sendLowCmd(msg);
                return { status: 'sent', crc: msg.crc, note: 'one LowCmd left this host; where the joints are is the LowState records, not this answer' };
            }));
        },
        /** The safing action: never gated, recorded, the damping LowCmd sent once. */
        stop() {
            return damping('stop');
        },
        async close() {
            closed = true;
            inGrace = false;
            clearInterval(graceTimer);
            graceTimer = null;
            gate.close();
            link.close();
        }
    };
    return session;
}
