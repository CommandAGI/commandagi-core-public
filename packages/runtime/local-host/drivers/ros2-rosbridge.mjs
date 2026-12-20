/**
 * Host driver `ros2-rosbridge`: a ROS 2 mobile base through rosbridge (./rosbridge-link.mjs), first the Clearpath
 * Jackal J100 on Clearpath's ROS 2 Humble platform. Format `ros2-base`, transport `rosbridge`.
 *
 * Topics (Clearpath's ROS 2 API, clearpathrobotics/cpr-documentation@f63dfd215903f755db6ad7dc431419cbc675384d,
 * docs_versioned_docs/version-ros2humble/ros/api/{platform_api,mcu_api,overview}.mdx), under the robot's namespace
 * (`config.namespace`; "by default … obtained from the serial number": cpr-j100-0001 → j100_0001):
 *   cmd_vel                  geometry_msgs/Twist     what this driver publishes (System Default QoS: reliable, volatile)
 *   platform/joint_states    sensor_msgs/JointState  the wheels' positions and velocities: the state, and the watched topic
 *   platform/emergency_stop  std_msgs/Bool           the MCU's report of the hardware stop loop
 *   platform/mcu/status      clearpath_platform_msgs/Status  hardware_id and firmware_version, logged once
 * A channel may rename any of them by `topics={{ cmd_vel, joint_states, emergency_stop, mcu_status }}` (relative names).
 *
 * twist_mux (clearpathrobotics/clearpath_common@4fd8748f1ebf871c58ad32fe7a70bf8c32e12b61,
 * clearpath_control/config/twist_mux.yaml): cmd_vel is the input "external", priority 1, timeout 0.5 s; the joystick
 * (10) and RC (12) outrank it; the lock e_stop on platform/emergency_stop (255) blocks every input. The diff drive
 * controller (config/j100/control.yaml) drops a velocity older than cmd_vel_timeout 0.5 s and limits linear.x to
 * ±2.0 m/s and angular.z to ±4.0 rad/s.
 *
 * - The session opens disarmed, after the first JointState (none within `identifyMs`: not this robot, nothing sent).
 *   Arming (./arming.mjs) moves nothing.
 * - `drive { linear, angular, durationMs }`: refused (422) above the channel's limits.linear, .angular, .durationMs,
 *   never clamped; recorded first; then one Twist every 1/limits.rateHz s for the duration, then one zero Twist.
 *   twist_mux and the controller stop the base 0.5 s after the last Twist, so a drive must repeat its Twist faster
 *   than 2 Hz: the repetition is the command's own form on this robot, not a retry.
 * - stop and protective-stop are never gated: recorded, disarm, end a drive, one zero Twist. Clearpath's ROS 2 API
 *   documents no software emergency stop (platform/emergency_stop is the MCU's state, a lock that twist_mux reads), so
 *   protective-stop says so; the latched stop is the robot's own e-stop button.
 * - Lost link (closed, failed, or no JointState for `silentMs`): one state record `unknown`, disarm, close; nothing
 *   reconnects or resends, and every later command is refused.
 */
import { topicName } from '../../../domain/world/protocols/rosbridge.js';
import { openRosbridge } from './rosbridge-link.mjs';
import { createArming } from './arming.mjs';
import { networkIdentity } from './identity.mjs';
// rosbridge runs on the Jackal's own computer (its wired address 192.168.131.1 in Clearpath's networking docs), so the
// address names the robot's computer.
export const identity = networkIdentity(9090);
const refuse = (message, extra) => Object.assign(Error(message), extra);
const conflict = p => p.catch(e => { if (e.safety && e.status === undefined)
    e.status = 409; throw e; });
const finite = v => typeof v === 'number' && Number.isFinite(v);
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
/** twist_mux's input timeout (0.5 s) is the slowest a drive may repeat; 10 Hz sends five Twists inside it. */
export const DEFAULT_RATE_HZ = 10;
const MIN_RATE_HZ = 2;
const TWIST = 'geometry_msgs/msg/Twist';
const twist = (linear, angular) => ({ linear: { x: linear, y: 0, z: 0 }, angular: { x: 0, y: 0, z: angular } });
const ESTOP_ADVICE = 'press the Jackal\'s emergency stop button';
const round = v => Math.round(v * 1e4) / 1e4;

export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { } }) {
    const rel = { cmd_vel: 'cmd_vel', joint_states: 'platform/joint_states', emergency_stop: 'platform/emergency_stop', mcu_status: 'platform/mcu/status', ...(channel.topics ?? {}) };
    const ns = String(config.namespace ?? '').trim();
    const topic = Object.fromEntries(Object.entries(rel).map(([k, v]) => [k, topicName(ns, v)]));
    const identifyMs = ms(config.identifyMs, 3000), silentMs = ms(config.silentMs, 1000), stateMs = ms(config.stateMs, 100);
    const readGraceMs = resolveReadGraceMs(config.readGraceMs ?? channel.readGraceMs, silentMs);
    const names = (channel.joints ?? []).map(j => j.name);
    let lost = null, closed = false, inGrace = false, graceTimer = null, lastRxAt = 0, last = null, lastKey = null, lastAt = -Infinity, estop = null, drive = null, identified = null, said = false;
    const statusOf = s => (lost ? 'link lost · state unknown' : `${s}${estop ? ' · e-stop' : ''}${inGrace ? ' · read grace' : ''}`);
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(statusOf(s), busy), idleMs: config.idleMs, label: 'base', minGapMs: 0, perMinute: Infinity });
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
        drive?.end('the link was lost');
        gate.disarm(`link lost (${reason})`);
        identified?.(null);
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (open a new session to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        link.close();
    }
    /** ROS joint names are the definition's with `_joint` (control.yaml: front_left_wheel_joint …). */
    function wheels(js) {
        const at = n => { const i = js.name.indexOf(n); return i >= 0 ? i : js.name.indexOf(`${n}_joint`); };
        const values = {}, position = {};
        for (const n of names) {
            const i = at(n);
            if (i < 0)
                continue;
            if (finite(js.velocity?.[i]))
                values[n] = round(js.velocity[i]);
            if (finite(js.position?.[i]))
                position[n] = round(js.position[i]);
        }
        return { values, position };
    }
    function record(force = false) {
        if (!last || lost)
            return;
        const r = { src: 'device', kind: 'state', status: estop ? 'emergency stop' : 'ready', values: last.values, position: last.position, ...(estop === null ? {} : { emergencyStop: estop }) };
        const key = JSON.stringify(r);
        if (key === lastKey || (!force && Date.now() - lastAt < stateMs))
            return;
        lastKey = key;
        lastAt = Date.now();
        onRecord(r);
    }
    try {
        link.subscribe(topic.joint_states, 'sensor_msgs/msg/JointState', msg => {
            if (!Array.isArray(msg.name))
                return;
            lastRxAt = Date.now();
            if (inGrace) {
                inGrace = false;
                onLog(`JointState resumed during read grace; outgoing motion re-enabled`);
                onStatus(statusOf(gate.status), gate.busy);
            }
            last = wheels(msg);
            identified?.(true);
            record();
        }, { throttleRate: Math.min(stateMs, 100), queueLength: 1 });
        link.subscribe(topic.emergency_stop, 'std_msgs/msg/Bool', msg => {
            const now = msg.data === true;
            if (now === estop)
                return;
            estop = now;
            if (now)
                gate.disarm('the robot reports its emergency stop');
            record(true);
            onStatus(statusOf(gate.status), gate.busy);
        });
        link.subscribe(topic.mcu_status, 'clearpath_platform_msgs/msg/Status', msg => {
            if (said)
                return;
            said = true;
            onLog(`MCU: ${String(msg.hardware_id ?? '').slice(0, 60)} · firmware ${String(msg.firmware_version ?? '').slice(0, 40)}`);
        }, { throttleRate: 1000, queueLength: 1 });
        link.advertise(topic.cmd_vel, TWIST);
    }
    catch (e) {
        closed = true;
        gate.close();
        link.close();
        throw e;
    }
    const first = await new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), identifyMs);
        timer.unref?.();
        identified = ok => { clearTimeout(timer); resolve(ok); };
    });
    identified = null;
    if (!first) {
        closed = true;
        gate.close();
        link.close();
        throw Error(lost ? `the rosbridge link was lost before the first JointState: ${lost}` : `no JointState on ${topic.joint_states} within ${identifyMs} ms through ${link.address}: check the namespace (the robot's serial, j100_xxxx); nothing was sent`);
    }
    lastRxAt = Date.now();
    link.watch(topic.joint_states, silentMs + readGraceMs);
    if (readGraceMs > 0) {
        graceTimer = setInterval(() => {
            if (lost || closed)
                return;
            const elapsed = Date.now() - lastRxAt;
            if (elapsed > silentMs && elapsed <= silentMs + readGraceMs) {
                if (!inGrace) {
                    inGrace = true;
                    onLog(`! nothing on ${topic.joint_states} for ${silentMs} ms: entering read grace (${readGraceMs} ms); outgoing motion paused (session remains armed)`);
                    onStatus(statusOf(gate.status), gate.busy);
                }
            }
            else if (elapsed > silentMs + readGraceMs) {
                lose(`nothing on ${topic.joint_states} for ${silentMs} ms (read grace ${readGraceMs} ms exceeded)`);
            }
        }, Math.max(10, Math.min(100, Math.floor(silentMs / 4))));
        graceTimer.unref?.();
    }
    onLog(`identified: a ROS 2 base on ${topic.joint_states} through ${link.address} · disarmed`);
    record(true);

    function checkDrive(r) {
        const limits = channel.limits ?? {};
        for (const k of ['linear', 'angular', 'durationMs'])
            if (!finite(limits[k]) || limits[k] <= 0)
                throw refuse(`the channel declares no limits.${k}: no drive goes out without that bound`, { status: 422 });
        const rateHz = limits.rateHz === undefined ? DEFAULT_RATE_HZ : limits.rateHz;
        if (!finite(rateHz) || rateHz <= MIN_RATE_HZ || rateHz > 50)
            throw refuse(`limits.rateHz ${rateHz}: a drive repeats its Twist above ${MIN_RATE_HZ} Hz (twist_mux stops the base 0.5 s after the last one) and at most 50 Hz`, { status: 422 });
        const linear = r.linear ?? 0, angular = r.angular ?? 0, durationMs = r.durationMs;
        if (!finite(linear) || !finite(angular))
            throw refuse('drive: linear (m/s) and angular (rad/s) are numbers', { status: 422 });
        if (!Number.isInteger(durationMs) || durationMs <= 0)
            throw refuse('drive: durationMs is a whole number of ms above 0', { status: 422 });
        if (Math.abs(linear) > limits.linear)
            throw refuse(`drive: linear ${linear} m/s is above limits.linear ${limits.linear} m/s; not sent`, { status: 422 });
        if (Math.abs(angular) > limits.angular)
            throw refuse(`drive: angular ${angular} rad/s is above limits.angular ${limits.angular} rad/s; not sent`, { status: 422 });
        if (durationMs > limits.durationMs)
            throw refuse(`drive: ${durationMs} ms is above limits.durationMs ${limits.durationMs} ms; not sent`, { status: 422 });
        return { linear, angular, durationMs, rateHz };
    }
    /** The drive's Twists: the first now, then one every period until the duration ends, then one zero Twist. */
    function runDrive({ linear, angular, durationMs, rateHz }) {
        return new Promise((resolve, reject) => {
            const started = Date.now(), period = Math.round(1000 / rateHz);
            let sent = 0, timer = null;
            const end = (why, zero) => {
                if (drive !== handle)
                    return;
                drive = null;
                clearTimeout(timer);
                if (zero) {
                    try {
                        link.publish(topic.cmd_vel, twist(0, 0));
                    }
                    catch (e) {
                        return reject(e);
                    }
                }
                onRecord({ src: 'operator', kind: 'note', text: `drive ended (${why}): ${sent} Twists on ${topic.cmd_vel}${zero ? ', then one zero Twist' : ''}` });
                if (lost)
                    reject(refuse(`link lost during the drive (${lost}); the base's state is unknown: ${ESTOP_ADVICE}`, { status: 502 }));
                else
                    resolve({ status: 'sent', twists: sent, note: 'Twists left this host; where the base went is its joint_states and odometry, not this answer' });
            };
            const handle = { end: why => end(why, false) };
            drive = handle;
            const tick = () => {
                if (Date.now() - started >= durationMs)
                    return end('its duration', true);
                if (inGrace) {
                    timer = setTimeout(tick, Math.min(period, Math.max(10, durationMs - (Date.now() - started))));
                    timer.unref?.();
                    return;
                }
                try {
                    link.publish(topic.cmd_vel, twist(linear, angular));
                    sent++;
                }
                catch {
                    return end('the link was lost', false);
                }
                timer = setTimeout(tick, Math.min(period, Math.max(0, durationMs - (Date.now() - started))));
                timer.unref?.();
            };
            tick();
        });
    }
    async function safing(verb, text) {
        onRecord({ src: 'operator', kind: 'command', verb });
        gate.disarm(verb);
        drive?.end(verb);
        if (lost || closed)
            return { stopped: false, reason: `link lost (${lost ?? 'closed'}); the base's state is unknown: ${ESTOP_ADVICE}` };
        try {
            link.publish(topic.cmd_vel, twist(0, 0));
        }
        catch (e) {
            return { stopped: false, reason: `${e.message}; the base's state is unknown: ${ESTOP_ADVICE}` };
        }
        return { stopped: true, note: text };
    }
    const session = {
        get status() { return statusOf(gate.status); },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get readGrace() { return inGrace; },
        async send(r = {}) {
            const verb = r?.verb;
            if (verb === 'stop')
                return session.stop();
            if (verb === 'protective-stop')
                return safing('protective-stop', `one zero Twist on ${topic.cmd_vel}. Clearpath's ROS 2 platform documents no software emergency stop: ${topic.emergency_stop} is the MCU's report of the hardware stop loop, which twist_mux reads as its lock. For a stop that latches, ${ESTOP_ADVICE}`);
            if (verb === 'disarm') {
                gate.disarm(`disarmed${r.by ? ` by ${r.by}` : ''}`);
                return { armed: false };
            }
            if (lost)
                throw refuse(`link lost (${lost}); the base's state is unknown: open a new session to go on (nothing is resent)`, { status: 502 });
            if (verb === 'arm')
                return gate.arm(r);
            if (verb !== 'drive')
                throw refuse(`${verb ?? 'a record with no verb'} is not a verb of this base (drive, stop, protective-stop)`, { status: 422 });
            return conflict(gate.act(async () => {
                if (inGrace)
                    throw refuse(`read grace: no JointState on ${topic.joint_states} for ${silentMs} ms; outgoing drive paused while holding (session remains armed)`, { status: 409 });
                if (estop)
                    throw refuse('the robot reports its emergency stop: release it there first; not sent', { status: 409 });
                const d = checkDrive(r);
                onRecord({ src: 'operator', kind: 'command', verb: 'drive', linear: d.linear, angular: d.angular, durationMs: d.durationMs, rateHz: d.rateHz, topic: topic.cmd_vel });
                return runDrive(d);
            }));
        },
        /** The safing action: never gated, recorded, one zero Twist. */
        stop() {
            return safing('stop', `one zero Twist on ${topic.cmd_vel} (twist_mux priority 1: a joystick or RC input outranks it)`);
        },
        async close() {
            closed = true;
            inGrace = false;
            clearInterval(graceTimer);
            graceTimer = null;
            drive?.end('the session closed');
            gate.close();
            link.close();
        }
    };
    return session;
}
