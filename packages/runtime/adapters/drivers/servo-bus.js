/**
 * One servo-bus session over a binary serial link, shared by the Feetech and Dynamixel page drivers; only the codec
 * (world/protocols/feetech.js, dynamixel.js) differs. Records follow docs/devices.md (format servo-bus):
 *   command { verb: goal | torque | home | stop, joints? | angles? | at? (tool point, mm; down?, gripper?), on? } | { verb: config, joint, id, register, from, to }   reply { text }   state { status, values, units }
 *
 * Safety:
 * - The session switches torque off on stop, and at open and close unless the channel says `release: 'hold'`. A held
 *   arm or head does not fall when a session opens or closes; the session records a note that it held and, until it
 *   arms or switches torque off, reports torque as unknown, because it did not set it. stop never throws.
 * - Motion needs the session to be armed, and arming needs an explicit confirmation for this exact unit. Arming reads
 *   every joint, refuses if one does not answer, writes goal = present position and only then enables torque, so
 *   arming itself does not move the arm. stop / torque off / a lost link disarm. A joint that rests outside its travel
 *   does not stop arming (holding it where it is moves nothing): arming answers with a warning, and a goal for that
 *   joint is refused unless it moves the joint toward or into its travel.
 * - A disabled joint (the calibration's `<joint disabled at>`: a broken servo, a reading that flickers) is never read,
 *   armed, commanded or written: its value in each state is the pin (`at`, else the definition's home), and the state
 *   says `disabled: [joint]` so nothing takes it for a reading. A goal for it is refused.
 * - The session clamps every goal to the joint's declared [min, max]. It refuses an unknown joint and never guesses.
 * - It refuses a goal (or home) that breaks one of the channel's coupled limits, or whose way there may cross one, and
 *   one that depends on a joint whose position it has not read (world/protocols/servo.js coupledRefusal). It never clamps
 *   or reorders such a goal. It refuses to arm in a pose that breaks one. Every refusal of a goal is recorded as a note
 *   with `refused` (the reason) and nothing is sent.
 * - The unit's coupled limits across its buses (`unit.coupled`, streams.js unitCoupledOf) are held the same way through
 *   the holder's registry of the unit's buses (`services.buses`, ./unit-buses.js), which sees where the other buses'
 *   joints are. A session given such rules and no registry sees no other bus, so it refuses every goal that a rule
 *   across buses depends on (state unknown).
 * - The session retries nothing. A failed write disarms, tries torque off once, and leaves the state unknown.
 * - State records carry positions read back from the servos (PRESENT_POSITION), never the commanded goals.
 * - A unit's calibration (`unit.calibration`, calibration.js appliedCalibration; docs/formats.md § a unit's
 *   calibration) is applied: a goal by the chain's angles (`angles`) is sent as the values at those angles plus each
 *   joint's zero, and every goal and every reading is recorded with the angle it means and the calibration that made
 *   it. Its gains are not written: these servos keep their own gain registers, which are not in N·m/rad.
 * - The calibration's measured travel is each joint's range (calibration.js calibratedJoints): goals are clamped to it
 *   and arming refuses a pose outside it; a joint it does not measure keeps its declared range.
 * - `recalibrate(applied)` takes new zeros and ranges between commands (control.mjs, at a command boundary, after the run
 *   recorded the change). It writes nothing to the bus: a change of calibration never moves the arm by itself.
 * - `read()` reads every joint now and records it: a guided calibration reads the joints with torque off this way.
 * - `setOffset(id, { to } | { by }, { confirmed })` writes one servo's position offset (its EEPROM; a codec with
 *   `offset`, the Feetech STS): the one write this session makes to a servo's memory. It needs the person's
 *   confirmation, torque known off (this session sent it) and the session not armed. It reads the offset there now
 *   (`by` is added to it, the sum taken mod a turn into the register's range), records a `config` command with both
 *   (`from`, `to`) before any byte goes, unlocks, writes, locks, and reads it back; a read-back that differs is
 *   recorded as state unknown and thrown. It never retries.
 */
import { safetyError } from '../../../domain/world/errors.js';
import { validateJoints, validateCoupled, clampGoals, homeGoals, outOfRange, breaksAt, coupledRefusal, travelOf, jointCoord, untilReached } from '../../../domain/world/protocols/servo.js';
import { openSerialBytes } from './serial-bytes.js';
import { unitBuses } from './unit-buses.js';
import { toolGoal, pointFields } from '../../../domain/world/sim-robots.js';
import { jointAngles, goalOfAngles, angleFields, calibrationNote, calibratedJoints } from '../../../domain/world/calibration.js';
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const VERBS = ['goal', 'torque', 'home', 'stop'];
/**
 * codec: { label, baud, units, speed, position(packet) -> number|null, positionBytes, torque(id, on), broadcastOff(),
 *          speedPacket(id, v), goals([{ id, position }]), readPosition(id), parse(bytes, { echo }), errorText(err) }
 */
export async function openServoBus({ channel, unit, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {} }, codec) {
    let calibration = unit?.calibration ?? null, frames = jointAngles(channel, calibration);
    let joints = validateJoints(calibratedJoints(channel.joints, calibration));
    // A disabled joint (calibration `<joint disabled at>`): never read, armed or commanded; its value is the pin.
    const pinsOf = applied => new Map(Object.entries(applied?.disabled ?? {}).filter(([n]) => channel.joints.some(j => j.name === n)).map(([n, at]) => [n, at ?? channel.joints.find(j => j.name === n).home]));
    let pins = pinsOf(calibration);
    const live = () => joints.filter(j => !pins.has(j.name));
    /** The newest values read back (pins included), for the rule that a joint outside its range may only move in. */
    let lastValues = {};
    const coupled = validateCoupled(joints, channel.coupled);
    const units = channel.units ?? codec.units, timeoutMs = channel.timeoutMs ?? 50, pollMs = channel.poll ?? 250;
    const record = r => { try {
        onRecord(r);
    }
    catch (e) {
        onLog('! not recorded: ' + e.message);
    } };
    const link = await openSerialBytes({ baudRate: channel.baud ?? codec.baud, serial: services.serial });
    let member = null;
    let rx = new Uint8Array(), lastTx = null, waiter = null, queue = Promise.resolve();
    let armed = false, lost = false, closed = false, timer = null;
    const hold = channel.release === 'hold';
    /** Torque known off: only after this session sent torque off. A held bus starts unknown. */
    let torqueOffSent = false;
    const state = { status: 'connecting' };
    // The host relays a status only when told (devices.mjs onStatus), so every change of it is said.
    const setStatus = status => { state.status = status; try {
        onStatus(status);
    }
    catch { } };
    /**
     * Where each joint may be ({ joint: [lo, hi] }): its last read-back, the goal it was going to when that read was
     * asked for, and every goal written since, so a joint on its way counts at every place between. A joint with no
     * answer in the last read has no span: its position is unknown. `goalOf` is each joint's last goal while armed.
     */
    let spans = {}, goalOf = {};
    /** Per read in flight: each joint's goals from when it was asked for (a goal written meanwhile widens it). */
    const windows = new Set();
    const widen = (box, name, v) => { box[name] = box[name] ? [Math.min(box[name][0], v), Math.max(box[name][1], v)] : [v, v]; };
    const report = (id, err) => { const text = codec.errorText(err); if (text) {
        const j = joints.find(j => j.id === id);
        record({ src: 'device', kind: 'reply', text: `servo ${id}${j ? ` (${j.name})` : ''}: ${text}` });
    } };
    link.onData(chunk => {
        const { packets, rest } = codec.parse(concat(rx, chunk), { echo: lastTx });
        rx = rest.length > 4096 ? new Uint8Array() : rest;
        for (const p of packets) {
            if (p.error)
                report(p.id, p.error);
            if (waiter && p.id === waiter.id && p.params.length === waiter.want) {
                const w = waiter;
                waiter = null;
                clearTimeout(w.timer);
                w.resolve(p);
            }
        }
    });
    link.onClose(reason => {
        if (closed)
            return;
        lost = true;
        armed = false;
        clearTimeout(timer);
        setStatus('disconnected · link lost · state unknown');
        onLog(`! ${reason}; physical state unknown`);
        record({ src: 'device', kind: 'state', status: 'unknown' });
        try {
            onLink('lost');
        }
        catch { }
    });
    /** Serialize bus traffic: one transaction at a time. */
    const exclusive = fn => { const run = queue.then(fn, fn); queue = run.catch(() => { }); return run; };
    const send = async (bytes) => { lastTx = bytes; await link.write(bytes); };
    /** One READ: flush, write, wait for the status packet of that id and size, or null on timeout. */
    const request = (bytes, id, want) => new Promise((resolve, reject) => {
        rx = new Uint8Array();
        waiter = { id, want, resolve, timer: setTimeout(() => { waiter = null; resolve(null); }, timeoutMs) };
        send(bytes).catch(e => { clearTimeout(waiter?.timer); waiter = null; reject(e); });
    });
    const readAll = () => {
        const window = {};
        for (const [n, g] of Object.entries(goalOf))
            widen(window, n, g);
        windows.add(window);
        return exclusive(() => readJoints(window)).catch(e => { windows.delete(window); throw e; });
    };
    const readJoints = async (window) => {
        const values = {}, missing = [];
        for (const j of live()) {
            const p = await request(codec.readPosition(j.id), j.id, codec.positionBytes);
            const v = p ? codec.position(p) : null;
            if (v === null)
                missing.push(j.name);
            else
                values[j.name] = v;
        }
        for (const [n, v] of pins)
            values[n] = v;
        return { values, missing, window };
    };
    const publish = ({ values, missing, window = {} }) => {
        windows.delete(window);
        if (lost || closed)
            return;
        const next = {};
        for (const [n, v] of Object.entries(values)) {
            widen(next, n, v);
            if (window[n])
                window[n].forEach(g => widen(next, n, g));
        }
        spans = next;
        lastValues = values;
        // `disabled`: these values are pins, not readings.
        record({ src: 'device', kind: 'state', status: missing.length ? 'unknown' : armed ? 'torque on' : torqueOffSent ? 'torque off' : 'torque unknown', values, units, ...(missing.length ? { missing } : {}), ...(pins.size ? { disabled: [...pins.keys()] } : {}), ...angleFields(frames, calibration, values) });
    };
    const poll = async () => {
        if (closed || lost)
            return;
        try {
            publish(await readAll());
        }
        catch (e) {
            onLog('! read failed: ' + e.message);
        }
        if (!closed && !lost && pollMs > 0)
            timer = setTimeout(poll, pollMs);
    };
    const torqueOff = async (why) => {
        armed = false;
        // Free joints go where hands put them: no goal holds them, and arming reads them again.
        goalOf = {};
        try {
            record({ src: 'operator', kind: 'command', verb: 'torque', on: false });
            await exclusive(() => send(codec.broadcastOff()));
            torqueOffSent = true;
            onLog(`> torque off (${why})`);
        }
        catch (e) {
            onLog(`! torque off failed (${why}): ${e.message}; physical state unknown`);
            record({ src: 'device', kind: 'state', status: 'unknown' });
        }
    };
    /** At open and close: torque off, or with release hold nothing that changes torque, and a note that says so. */
    const release = async (when) => {
        if (!hold)
            return torqueOff(when);
        armed = false;
        record({ src: 'operator', kind: 'note', text: `release hold: torque not changed at ${when}` });
        onLog(`> release hold: torque not changed at ${when}`);
    };
    const fail = async (e) => {
        onLog(`! bus write failed: ${e.message}`);
        await torqueOff('after a failed write');
        record({ src: 'device', kind: 'state', status: 'unknown' });
        throw safetyError(`${codec.label}: write failed (${e.message}); disarmed, physical state unknown`);
    };
    /** A goal not sent: recorded with its reason, then thrown. */
    const refuse = (verb, wanted, reason) => {
        record({ src: 'operator', kind: 'note', text: `refused ${verb}: ${reason}`, verb, ...(wanted && typeof wanted === 'object' && !Array.isArray(wanted) ? { joints: wanted } : {}), refused: reason });
        return safetyError(reason);
    };
    const writeGoals = async (wanted, verb, requestedAngles = null, point = null) => {
        if (!armed)
            throw refuse(verb, wanted, 'not armed: arm this unit (explicit confirmation) before any motion');
        const off = Object.keys(wanted ?? {}).filter(n => pins.has(n));
        if (off.length)
            throw refuse(verb, wanted, `${off.join(', ')} ${off.length > 1 ? 'are' : 'is'} disabled in the calibration: its servo is not commanded; enable it first`);
        let goals;
        try {
            goals = clampGoals(joints, wanted);
        }
        catch (e) {
            throw refuse(verb, wanted, e.message);
        }
        // A joint that rests outside its range (armed in place) may only move toward or into it, never further out.
        for (const g of goals) {
            const j = joints.find(x => x.name === g.joint), at = lastValues[g.joint];
            if (at === undefined || !outOfRange([j], { [g.joint]: at }).length)
                continue;
            const [lo, hi] = travelOf(j), c = jointCoord(j, at), want = jointCoord(j, g.requested);
            if ((c > hi && want > c) || (c < lo && want < c))
                throw refuse(verb, wanted, `${g.joint} is at ${at}, outside its range [${j.min}, ${j.max}]: a goal may only move it toward its range, and ${g.requested} moves it further out`);
        }
        const to = Object.fromEntries(goals.map(g => [g.joint, g.position]));
        const no = coupledRefusal(coupled, spans, to, goalOf) ?? member?.refusal(to);
        if (no)
            throw refuse(verb, wanted, no.reason);
        const clamped = goals.filter(g => g.clamped);
        const sent = Object.fromEntries(goals.map(g => [g.joint, g.position]));
        record({ src: 'operator', kind: 'command', verb, joints: sent, ...(clamped.length ? { requested: Object.fromEntries(clamped.map(g => [g.joint, g.requested])) } : {}), ...(requestedAngles ? { requestedAngles } : {}), ...(point ?? {}), ...angleFields(frames, calibration, sent, { command: !!requestedAngles }) });
        for (const g of clamped)
            onLog(`! ${g.joint}: goal ${g.requested} clamped to ${g.position}`);
        for (const g of goals) {
            goalOf[g.joint] = g.position;
            if (spans[g.joint])
                widen(spans, g.joint, g.position);
            for (const w of windows)
                widen(w, g.joint, g.position);
        }
        await exclusive(() => send(codec.goals(goals))).catch(fail);
        return sent;
    };
    /**
     * `await` on a goal: the answer comes when the joints read back at it (protocols/servo.js untilReached), else after
     * `timeout_ms` the goal is not reached and its state is unknown, which a note records.
     */
    const reach = async (sent, r) => {
        if (!r.await)
            return undefined;
        const gripper = channel.joints.find(j => j.gripper || j.semantics?.min === 'closed' || j.semantics?.max === 'closed')?.name ?? null;
        const timeoutMs = r.timeout_ms ?? 8000;
        const got = await untilReached({ goals: sent, read: () => lastValues, wait: ms => new Promise(res => setTimeout(res, ms)), gripper, tolerance: r.tolerance ?? 25, timeoutMs });
        if (!got.reached)
            record({ src: 'operator', kind: 'note', text: `goal not reached in ${(timeoutMs / 1000).toFixed(1)} s: its state is unknown`, verb: 'goal', joints: sent, reached: false, state: 'unknown' });
        return got.reached ? { reached: true, values: got.values } : { reached: false, state: 'unknown', values: got.values };
    };
    const session = {
        get status() { return state.status; },
        busy: false,
        get armed() { return armed; },
        /** Enter the armed state. Needs an explicit confirmation for this exact unit. Holds the present pose; does not move. */
        async arm({ confirmed, unitKey, confirmedUnitKey } = {}) {
            if (!confirmed || !unitKey || unitKey !== confirmedUnitKey)
                throw safetyError('arming needs an explicit confirmation for this exact unit');
            if (lost || closed)
                throw safetyError('link lost; reconnect first');
            // A refusal is recorded with its reason (shown as recorded: a physical-safety message stays English).
            const no = reason => { record({ src: 'operator', kind: 'note', text: `refused arm: ${reason}`, verb: 'arm', refused: reason }); return safetyError(reason); };
            const now = await readAll();
            publish(now);
            if (now.missing.length)
                throw no(`not armed: no position from ${now.missing.join(', ')}`);
            // Arming holds each joint where it is, so a joint outside its range does not stop it: it is said as a warning,
            // and a goal may only move that joint back toward its range (writeGoals).
            const out = outOfRange(live(), now.values);
            const warning = out.length ? `armed in place, but ${out.map(j => `${j.name} at ${now.values[j.name]} is outside its range [${j.min}, ${j.max}]`).join('; ')}. A goal for ${out.length > 1 ? 'these joints' : 'this joint'} may only move it back toward its range` : null;
            const broken = breaksAt(coupled, now.values);
            if (broken.length)
                throw no(`not armed: the present pose breaks ${broken.map(r => `${r.name} (${r.why})`).join('; ')}; move it out by hand first`);
            // Across buses: holding the present pose moves nothing, so a bus not known yet does not stop arming; a pose
            // that breaks a rule with the other buses where they are does.
            const across = member?.refusal(now.values);
            if (across && across.kind !== 'unknown')
                throw no(`not armed: the present pose breaks ${across.rule.name} with the unit's other buses where they are (${across.rule.why}); move it out by hand first`);
            const held = live(), pose = held.map(j => ({ id: j.id, position: now.values[j.name] }));
            goalOf = Object.fromEntries(held.map(j => [j.name, now.values[j.name]]));
            try {
                await exclusive(async () => {
                    for (const j of held)
                        await send(codec.speedPacket(j.id, channel.speed ?? codec.speed));
                    await send(codec.goals(pose));
                    for (const j of held)
                        await send(codec.torque(j.id, true));
                });
            }
            catch (e) {
                await fail(e);
            }
            armed = true;
            setStatus(warning ? 'armed · torque on · a joint outside its range' : 'armed · torque on');
            record({ src: 'operator', kind: 'command', verb: 'torque', on: true, ...(pins.size ? { disabled: [...pins.keys()] } : {}) });
            if (warning)
                record({ src: 'operator', kind: 'note', text: warning, verb: 'arm', warning });
            onLog(`> armed ${unit?.uid ?? ''}: torque on, holding present pose${pins.size ? `; disabled: ${[...pins.keys()].join(', ')}` : ''}${warning ? `; ${warning}` : ''}`);
            return { armed: true, ...(warning ? { warning } : {}), ...(pins.size ? { disabled: [...pins.keys()] } : {}) };
        },
        /** A servo-bus command record ({ verb, joints?, on? }). Motion only while armed. */
        async send(r) {
            if (!VERBS.includes(r?.verb))
                throw Error(`unknown servo-bus verb ${r?.verb} (${VERBS.join(', ')})`);
            if (lost || closed)
                throw safetyError('link lost; physical state unknown');
            if (r.verb === 'stop')
                return session.stop();
            if (r.verb === 'torque') {
                if (r.on === false)
                    return session.stop();
                throw safetyError('torque on is arming: use arm with an explicit confirmation');
            }
            if (r.verb === 'home')
                return writeGoals(homeGoals(live()), 'home');
            if ([r.joints, r.angles, r.at].filter(x => x !== undefined).length !== 1)
                throw refuse('goal', r.joints, 'a goal gives one of joints (the bus\'s values), angles (rad) or at (the tool point, mm)');
            // A goal by tool point (sim-robots.js toolGoal): solved by the channel's kinematics from the joints' last
            // read-back (never a commanded goal), then gated as any goal; recorded with the point and the solved joints.
            if (r.at !== undefined) {
                let solved;
                try {
                    if (!channel.joints.every(j => Number.isFinite(lastValues[j.name]) || j.gripper))
                        throw Error('the joints\' positions are unknown (no read-back yet), so a tool point cannot be solved from them');
                    solved = toolGoal(channel, { at: r.at, down: !!r.down, gripper: r.gripper, values: lastValues, calibration, joints });
                }
                catch (e) {
                    throw refuse('goal', null, e.message);
                }
                return reach(await writeGoals(solved.joints, 'goal', null, pointFields(r, solved)), r);
            }
            if (r.angles !== undefined) {
                let wanted;
                try {
                    wanted = goalOfAngles(frames, r.angles);
                }
                catch (e) {
                    throw refuse('goal', null, e.message);
                }
                return reach(await writeGoals(wanted, 'goal', r.angles), r);
            }
            return reach(await writeGoals(r.joints, 'goal'), r);
        },
        /** Safing: torque off, disarm. Never throws. */
        async stop() {
            if (closed || lost)
                return;
            await torqueOff('stop');
            setStatus('connected · torque off');
        },
        /** New zeros and ranges (appliedCalibration's) for the goals and readings after this: nothing is written to the bus. */
        recalibrate(applied) {
            joints = validateJoints(calibratedJoints(channel.joints, applied));
            calibration = applied ?? null;
            const was = pins;
            pins = pinsOf(calibration);
            // A joint disabled while armed holds nothing from now on: its goal is dropped. One enabled again is read
            // at the next read; it is driven only after the next arming (its torque was never switched on here).
            for (const n of pins.keys())
                delete goalOf[n];
            if ([...was.keys()].some(n => !pins.has(n)) && armed)
                onLog('> a joint was enabled while armed: arm again to hold it');
            frames = jointAngles(channel, calibration);
        },
        identity: () => link.identity(),
        /** Write one servo's position offset (see the head comment). → { id, joint, from, to } */
        async setOffset(id, change = {}, { confirmed } = {}) {
            const off = codec.offset, j = joints.find(x => x.id === id);
            const no = reason => { record({ src: 'operator', kind: 'note', text: `refused config: ${reason}`, verb: 'config', refused: reason }); return safetyError(reason); };
            if (!off)
                throw no(`${codec.label} has no position offset to write`);
            if (confirmed !== true)
                throw no('writing a servo\'s memory needs the person\'s confirmation');
            if (lost || closed)
                throw no('link lost; physical state unknown');
            if (armed || !torqueOffSent)
                throw no(`servo ${id}: torque must be off (switched off by this session) before its offset is written`);
            if (!j)
                throw no(`servo ${id} is no joint of this channel`);
            if (pins.has(j.name))
                throw no(`servo ${id} (${j.name}) is disabled in the calibration: nothing is written to it`);
            const given = change?.to ?? change?.by;
            if (!Number.isInteger(given) || (change.to !== undefined) === (change.by !== undefined))
                throw no(`servo ${id}: an offset change is { to } or { by }, an integer`);
            const readOff = async () => { const p = await exclusive(() => request(off.read(id), id, 2)); return p ? off.value(p) : null; };
            const from = await readOff();
            if (from === null)
                throw no(`servo ${id} (${j.name}) did not answer a read of its offset`);
            const turn = 2 * (off.maxSteps + 1), half = off.maxSteps + 1;
            const steps = change.to ?? Math.max(-off.maxSteps, ((((from + change.by + half) % turn) + turn) % turn) - half);
            if (Math.abs(steps) > off.maxSteps)
                throw no(`servo ${id}: an offset is an integer in -${off.maxSteps}..${off.maxSteps}, not ${steps}`);
            record({ src: 'operator', kind: 'command', verb: 'config', joint: j.name, id, register: 'offset', from, to: steps });
            try {
                await exclusive(async () => { for (const bytes of off.writes(id, steps))
                    await send(bytes); });
            }
            catch (e) {
                record({ src: 'device', kind: 'state', status: 'unknown' });
                throw safetyError(`${codec.label}: offset write to servo ${id} failed (${e.message}); its offset is unknown`);
            }
            const back = await readOff();
            if (back !== steps) {
                record({ src: 'device', kind: 'state', status: 'unknown' });
                throw safetyError(`servo ${id} (${j.name}): its offset reads ${back ?? 'nothing'} after writing ${steps}; its offset is unknown`);
            }
            record({ src: 'device', kind: 'reply', text: `servo ${id} (${j.name}): offset ${back}` });
            onLog(`> servo ${id} (${j.name}): offset ${from} → ${back}`);
            return { id, joint: j.name, from, to: back };
        },
        /** Read every joint now (also recorded as a state). */
        async read() { const now = await readAll(); publish(now); return { values: now.values, missing: now.missing }; },
        async close() {
            if (closed)
                return;
            clearTimeout(timer);
            if (!lost)
                await release('close');
            closed = true;
            member?.leave();
            await link.close().catch(e => onLog('! close: ' + e.message));
            setStatus('closed');
        }
    };
    try {
        if (calibration)
            record({ src: 'operator', ...calibrationNote(calibration, `${unit.uid}.${channel.id}`, { gains: 'these servos keep their own gain registers, which are not in N·m/rad' }) });
        member = (services.buses ?? unitBuses()).join({ unit, channel: channel.id, view: () => ({ spans, goals: goalOf, known: !lost && !closed }) });
        await release('open');
        const first = await readAll();
        if (first.missing.length && first.missing.length === live().length)
            throw safetyError(`${codec.label}: no servo answered at ${channel.baud ?? codec.baud} baud; check power, ids and baud`);
        publish(first);
        const torque = hold ? 'torque not changed' : 'torque off';
        setStatus(first.missing.length ? `connected · ${torque} · no answer from ${first.missing.join(', ')}` : `connected · ${torque}`);
        if (pollMs > 0)
            timer = setTimeout(poll, pollMs);
        return session;
    }
    catch (e) {
        closed = true;
        member?.leave();
        clearTimeout(timer);
        await link.close().catch(() => { });
        throw e;
    }
}
