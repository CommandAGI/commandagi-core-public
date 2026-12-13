import { safetyError } from '../../domain/world/errors.js';
import { parseGcode } from '../../domain/world/gcode.js';
import { ASSUMED_RAPID_MM_PER_MIN } from '../../domain/world/twin.js';
import { validateCoupled, coupledRefusal } from '../../domain/world/protocols/servo.js';
import { unitBuses } from './drivers/unit-buses.js';
import { jointAngles, goalOfAngles, angleFields, calibratedJoints } from '../../domain/world/calibration.js';
import { toolGoal, pointFields } from '../../domain/world/sim-robots.js';
import { untilReached } from '../../domain/world/protocols/servo.js';
import { portIdentity } from './drivers/serial-bytes.js';
/** The G-code drivers live in ./gcode-drivers.js. This file re-exports GrblDriver for existing callers. */
export { GrblDriver, MarlinDriver, SmoothieDriver } from './gcode-drivers.js';
export class LineDecoder {
    constructor(onLine) { this.buffer = ''; this.onLine = onLine; }
    push(chunk) { this.buffer += chunk; if (this.buffer.length > 65536)
        throw Error('serial line buffer overflow'); let i; while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).replace(/\r$/, '');
        this.buffer = this.buffer.slice(i + 1);
        if (line)
            this.onLine(line);
    } }
}
const claimedPorts = new Set();
/**
 * A USB serial port in the page (Web Serial). The person picks the port in the browser's own chooser — the explicit
 * action — and one port serves one channel. Writes are latin1: one character is one byte, so GRBL's realtime override
 * bytes 0x90–0x94 go out as themselves (utf-8 would send C2 90). When a port stops reading, the onClose listeners get
 * the reason. Nothing invents lines into the line stream.
 */
export class WebSerialTransport {
    static choosing = false;
    constructor(port) { this.port = port; this.listeners = new Set(); this.closers = new Set(); this.closing = false; this.decoder = new LineDecoder(s => { for (const f of [...this.listeners])
        f(s); }); }
    /** `serial`: Web Serial, or a port of the same shape that the local host lends (local-host/drivers/node-serial.mjs). */
    static async connect({ baudRate = 115200, serial = globalThis.navigator?.serial } = {}) {
        if (!serial)
            throw safetyError('Web Serial requires desktop Chrome and HTTPS or localhost');
        if (WebSerialTransport.choosing)
            throw Error('another serial chooser is open');
        WebSerialTransport.choosing = true;
        let port;
        try {
            port = await serial.requestPort();
        }
        finally {
            WebSerialTransport.choosing = false;
        }
        if (claimedPorts.has(port))
            throw safetyError('port already assigned to another device');
        claimedPorts.add(port);
        try {
            await port.open({ baudRate });
            const t = new WebSerialTransport(port);
            t.reader = port.readable.getReader();
            t.writer = port.writable.getWriter();
            t.reading = t.readLoop();
            return t;
        }
        catch (e) {
            claimedPorts.delete(port);
            throw e;
        }
    }
    identity() { return portIdentity(this.port); }
    onLine(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    onClose(fn) { this.closers.add(fn); return () => this.closers.delete(fn); }
    async readLoop() {
        const decoder = new TextDecoder();
        let reason = 'serial port closed';
        try {
            while (true) {
                const { value, done } = await this.reader.read();
                if (done)
                    break;
                this.decoder.push(decoder.decode(value, { stream: true }));
            }
        }
        catch (e) {
            reason = `serial read failed: ${e.message}`;
        }
        finally {
            this.reader.releaseLock();
            // A port that went away has no reader to cancel: close still has to end the stream.
            this.reader = null;
            if (!this.closing)
                for (const f of [...this.closers])
                    f(reason);
        }
    }
    async write(text) {
        const bytes = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            if (c > 0xff)
                throw safetyError('only single bytes can be written to a serial controller');
            bytes[i] = c;
        }
        await this.writer.write(bytes);
    }
    async close() {
        this.closing = true;
        try {
            await this.reader?.cancel();
            await this.reading;
        }
        finally {
            this.writer.releaseLock();
            try {
                await this.port.close();
            }
            finally {
                claimedPorts.delete(this.port);
            }
        }
    }
}
/** A simulated position [x, y, z, a?, b?, c?]: the rotary axes a move names, else where they were. */
const at = (xyz, axes = {}, prev = []) => { const rot = ['a', 'b', 'c'].map((k, i) => axes[k] ?? prev[3 + i]); const n = rot.findLastIndex(v => v !== undefined) + 1; return [...xyz.slice(0, 3), ...rot.slice(0, n).map(v => v ?? 0)]; };
/**
 * The G-code simulator. Its state is the simulation's own truth (src sim). It starts at `start` (the folded state at
 * a fork point, else the machine origin). It moves at the commanded feed: a G1, G2 or G3 at its F (mm/min), a G0 at
 * the machine's rapid rate (its channel's `rapidMmPerMin`, else ASSUMED_RAPID_MM_PER_MIN; a feed move with no F yet
 * too), a G4 dwells its P seconds. Along each move it reports where the tool is every `stepMs`, so a posed tool follows
 * the program in the 3D view and on replay, and a sketch's time is the machine's at commanded feed (a lower bound: no
 * acceleration). `wait(ms)` is the simulation's clock: the wall clock (a timer) by default; a sketch run headless
 * passes its own, which moves the run's time without waiting. On the wall clock `speed` plays the moves that many
 * times faster than the machine would (the run's simulator setting; its stream says so).
 */
const timer = ms => new Promise(r => setTimeout(r, ms));
const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
/** The safing controls a host sends to any G-code channel whatever its dialect (drivers.js LINE_VERBS is the rest). */
const SIM_SAFING = new Set(['stop', 'pause', 'estop']);
/** A line that sets G54's work offset: G10 L2 (at machine coordinates) or G10 L20 (so that the tool's place has these words). */
const WORK_OFFSET_LINE = /^G0*10\s*L(2|20)\s*P(\d)\s*(.*)$/i;
export class SimulatedDevice {
    constructor(id, { onRecord = () => { }, start = [0, 0, 0], stepMs = 80, rapidMmPerMin = ASSUMED_RAPID_MM_PER_MIN, wait = timer, speed = 1, verbs = [], admit = null } = {}) { this.id = id; this.status = 'disconnected'; this.busy = false; this.onRecord = onRecord; this.position = [...start]; this.stepMs = stepMs;
        // The work offset of G54, the one frame this controller has: where the words' zero stands from the machine's
        // home, in mm. `position` is the tool in the words' frame (a controller's WPos); the machine's is `position +
        // offset`. On a machine whose home is at the top of Z the work is below the home, so its Z is negative.
        this.offset = [0, 0, 0]; this.rapidMmPerMin = rapidMmPerMin;
        // `speed`: how many times faster than the machine's time a move plays on this clock. Each step is still `stepMs`
        // of the machine's time, so a stream holds the same states at any speed; only the wait between them shrinks.
        this.wait = speed > 0 && speed !== 1 ? ms => wait(ms / speed) : wait;
        // `admit(segments)`: what the simulated world says of a program's path before it moves (a tip that would strike a
        // well: domain/world/liquid.js contact); a string refuses the program (409: nothing of it was sent, so the place stays known).
        this.admit = admit;
        // The controller settings the line-link verbs set (drivers.js LINE_VERBS), as the machine's own state: a person
        // practices the whole panel in a simulation, and the stream says what each verb set. `verbs` is the channel's
        // dialect's table, so a value is checked against the bounds the controls show, not another dialect's.
        this.machine = { feed: 100, spindle: 0, laser: 0, temps: {} };
        this.verbs = new Map(verbs.map(s => [s.verb, s]));
        this.halted = false;
        // The program that runs (run()), so a stop or E-stop ends it, not only a single line's send.
        this.runAbort = null;
        this.haltMessage = null; }
    /** The controller's settings now, as a state record's values. */
    settings() { const { feed, spindle, laser, temps } = this.machine; return { feed, ...(spindle ? { spindle } : {}), ...(laser ? { laser } : {}), ...temps }; }
    /** Where the tool is and what the controller holds, as the simulation's own truth. */
    recordState(status = this.status) { const [x, y, z] = this.position; this.onRecord({ src: 'sim', kind: 'state', status, values: { x, y, z, ...this.settings() } }); }
    /**
     * A printer's heaters as a program sets them (M104/M140 set a target, M109/M190 set it and wait): the state says each
     * target, so a twin that follows the stream shows what the print asked for. The simulator has no thermal model: a
     * wait takes no time and leaves the heater at its target, and the stream says so once, before the first wait.
     */
    heat(line) {
        const m = /^M0*(104|109|140|190)(?![\d.])/.exec(line), s = /\bS([+-]?\d+(?:\.\d*)?)/.exec(line);
        if (!m || !s)
            return;
        const heater = m[1] === '104' || m[1] === '109' ? 'nozzle' : 'bed', target = Number(s[1]), waits = m[1] === '109' || m[1] === '190';
        this.machine.temps[`${heater}Target`] = target;
        if (waits) {
            if (!this.heatSaid) {
                this.heatSaid = true;
                this.onRecord({ src: 'sim', kind: 'note', text: `${this.id}: the simulator has no thermal model: M109 and M190 wait for no time, and the heater reads its target` });
            }
            this.machine.temps[heater] = target;
        }
        this.recordState('run');
    }
    /**
     * The spindle as a program sets it: M3 or M4 turns it at the line's S (else the last S), M5 stops it, an S alone
     * while it turns changes its speed. The state says it, so a machine of the scene turns its spindle with it.
     */
    spin(line) {
        const m = /^M0*([345])(?![\d.])/.exec(line), s = /\bS([+-]?\d+(?:\.\d*)?)/.exec(line);
        if (s)
            this.machine.rpm = Number(s[1]);
        const was = this.machine.spindle;
        if (m)
            this.machine.spindle = m[1] === '5' ? 0 : this.machine.rpm ?? 0;
        else if (s && this.machine.spindle)
            this.machine.spindle = this.machine.rpm;
        if (this.machine.spindle !== was)
            this.onRecord({ src: 'sim', kind: 'state', status: 'run', values: { x: this.position[0], y: this.position[1], z: this.position[2], ...this.settings() } });
    }
    /** A simulation obeys the world timeline: while paused, it takes no step and writes no record. */
    pause() { this.paused = true; if (this.busy)
        this.status = 'paused'; }
    resume() { this.paused = false; if (this.busy)
        this.status = 'running'; for (const w of this.waiters ?? [])
        w(); this.waiters = []; }
    async whilePaused(signal) { while (this.paused && !signal?.aborted && !this.runAbort?.signal.aborted)
        await new Promise(r => { (this.waiters ??= []).push(r); setTimeout(r, 250); }); }
    async connect() { this.status = 'ready'; }
    /** Where the tool is, as a controller's own report says it: kept as a state record, never assumed from a line sent. */
    state() { this.onRecord({ src: 'sim', kind: 'state', status: this.busy ? 'run' : 'idle', values: { x: this.position[0], y: this.position[1], z: this.position[2] } }); }
    async run(text, { onProgress = () => { }, signal } = {}) {
        if (this.status === 'disconnected')
            throw Error('not connected');
        if (this.busy)
            throw Error('device busy');
        if (this.halted)
            throw Error('the machine is halted: unlock it before another program');
        const parsed = parseGcode(text, { start: this.position });
        if (!parsed.executable)
            throw Error(parsed.warnings.join('; '));
        // The simulated world is in the machine's frame: a path is judged where the machine will make it.
        const inMachine = p => p.map((v, k) => k < 3 ? v + this.offset[k] : v);
        const refused = this.admit?.(this.offset.some(v => v !== 0) ? parsed.segments.map(s => ({ ...s, from: inMachine(s.from), to: inMachine(s.to) })) : parsed.segments);
        if (refused)
            throw Object.assign(Error(refused), { status: 409 });
        // One normalized command per line, so each segment's and dwell's line number is its command's index + 1.
        const normal = parseGcode(parsed.commands.join('\n'), { start: this.position }), moves = new Map(), dwells = new Map(normal.dwells.map(d => [d.line - 1, d.seconds]));
        for (const s of normal.segments)
            moves.set(s.line - 1, [...(moves.get(s.line - 1) ?? []), s]);
        // The run's own stop: a stop or E-stop verb() aborts this controller, which ends the whole program.
        const halt = new AbortController();
        this.runAbort = halt;
        const reason = () => signal?.aborted ? 'cancelled' : halt.signal.aborted ? (this.haltMessage ?? 'stopped') : null;
        const check = async () => {
            const why = reason();
            if (why)
                throw Error(why);
            await this.whilePaused(signal);
            const after = reason();
            if (after)
                throw Error(after);
        };
        this.busy = true;
        this.status = this.paused ? 'paused' : 'running';
        try {
            for (let i = 0; i < parsed.commands.length; i++) {
                await check();
                this.onRecord({ src: 'operator', kind: 'command', line: parsed.commands[i] });
                this.onRecord({ src: 'sim', kind: 'reply', text: 'ok' });
                this.heat(parsed.commands[i]);
                this.spin(parsed.commands[i]);
                const spindle = this.machine.spindle ? { spindle: this.machine.spindle } : {};
                for (const seg of moves.get(i) ?? []) {
                    // Feed override scales a feed move; rapid stays at the machine's rapid rate, as on a controller.
                    const rate = seg.rapid ? this.rapidMmPerMin : (seg.feed ?? this.rapidMmPerMin) * this.machine.feed / 100, ms = span(seg.from, seg.to) / (rate / 60) * 1000;
                    for (let done = 0; done < ms;) {
                        const step = this.stepMs > 0 ? Math.min(this.stepMs, ms - done) : ms - done;
                        await this.wait(step);
                        await check();
                        done += step;
                        const f = Math.min(1, done / ms), p = seg.from.map((v, k) => v + (seg.to[k] - v) * f);
                        this.position = at(p, seg.axes, this.position);
                        this.onRecord({ src: 'sim', kind: 'state', status: 'run', values: { x: p[0], y: p[1], z: p[2], ...seg.axes, ...spindle } });
                    }
                }
                if (dwells.get(i))
                    await this.wait(dwells.get(i) * 1000);
                onProgress((i + 1) / parsed.commands.length);
            }
            await check();
            const last = parsed.segments.at(-1), end = last?.to ?? this.position;
            this.position = last ? at(end, last.axes, this.position) : this.position;
            this.onRecord({ src: 'sim', kind: 'state', status: 'idle', values: { x: end[0], y: end[1], z: end[2], ...last?.axes } });
            this.status = 'simulated';
            return { status: 'simulated' };
        }
        catch (e) {
            this.status = 'interrupted';
            this.onRecord({ src: 'sim', kind: 'state', status: 'unknown' });
            throw e;
        }
        finally {
            this.busy = false;
            if (this.runAbort === halt) {
                this.runAbort = null;
                this.haltMessage = null;
            }
        }
    }
    /**
     * One command record, in the shape a physical G-code driver's send takes (gcode-drivers.js): `{ line }` runs that one
     * line as a program of one line (its command and reply are recorded, and the tool moves at its feed); `{ verb }` is
     * one of the controller's own verbs (verb()). G-code's modal state (G91, a feed) is not kept between lines: each
     * line starts where the tool is, absolute, as a program does. Nothing reaches hardware (src sim).
     */
    async send(record = {}) {
        if (record.verb)
            return this.verb(record);
        const line = String(record.line ?? '').trim();
        if (!line)
            throw Error('nothing to send');
        if (this.busy)
            throw Error('a program is running; a single command waits until it ends');
        const offset = WORK_OFFSET_LINE.exec(line.replace(/\([^)]*\)/g, '').split(';')[0].trim());
        if (offset)
            return this.setOffset(line, offset);
        this.lineAbort = new AbortController();
        await this.run(line, { signal: this.lineAbort.signal });
        return { replies: ['ok'], simulated: true };
    }
    /**
     * `G10 L2 P1 …` puts the words' zero at the named machine coordinates; `G10 L20 P1 …` makes the tool's place the
     * named words (grbl doc/markdown/commands.md, "G10 L2, G10 L20"). Nothing moves: the tool's words change. An axis the
     * line does not name keeps its offset. P0 is the frame in use, which is G54.
     */
    setOffset(line, [, l, p, words]) {
        if (p !== '0' && p !== '1')
            throw Object.assign(Error(`the G-code simulator keeps one work frame, G54 (P1): ${line} names another`), { status: 422 });
        const named = [...words.matchAll(/([XYZ])\s*([+-]?(?:\d+\.?\d*|\.\d+))/gi)].map(m => ['XYZ'.indexOf(m[1].toUpperCase()), Number(m[2])]);
        if (!named.length || words.replace(/[XYZ]\s*[+-]?(?:\d+\.?\d*|\.\d+)/gi, '').trim())
            throw Object.assign(Error(`the G-code simulator reads X, Y and Z in mm on a work offset line, and not ${line}`), { status: 422 });
        this.onRecord({ src: 'operator', kind: 'command', line });
        for (const [i, v] of named) {
            const machine = this.position[i] + this.offset[i];
            this.offset[i] = l === '2' ? v : machine - v;
            this.position[i] = machine - this.offset[i];
        }
        this.onRecord({ src: 'sim', kind: 'reply', text: 'ok' });
        this.recordState();
        return { replies: ['ok'], simulated: true };
    }
    /**
     * One controller verb (drivers.js LINE_VERBS) as the simulation's own machine: hold and resume act on the program,
     * stop and E-stop end the motion that runs (a program or a single line), home returns the tool to the machine origin when it is idle, a declared position moves nothing, unlock and a
     * soft reset clear a halt, and feed override, spindle, laser and temperatures are kept and said in the stream. A
     * value is checked against the bounds of the verb's row in the channel's dialect, the same row the controls show, so
     * a command that arrives off the panel is checked as the panel would. Nothing reaches hardware (src sim).
     */
    verb({ verb, value, target }) {
        // A verb this controller does not have is refused before anything is recorded or moves: a record naming one is a
        // caller's mistake, and the stream must not say it was sent. The channel's dialect's table is the whole set of
        // verbs the panel and an agent's act tool offer; the safing controls are a host's, not a dialect's.
        if (!this.verbs.has(verb) && !SIM_SAFING.has(verb))
            throw Error(`the G-code simulator has no ${verb} verb`);
        // The operator's command is recorded before it acts, as on every link.
        this.onRecord({ src: 'operator', kind: 'command', verb });
        const spec = this.verbs.get(verb) ?? {}, name = spec.label ?? verb;
        const set = apply => {
            const v = Number(value);
            if (value === '' || value === undefined || value === null || !Number.isFinite(v))
                throw Error(`${name}: type a number${spec.unit ? ` in ${spec.unit}` : ''}`);
            if ((spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max))
                throw Error(`${name}: ${spec.min ?? '…'}..${spec.max ?? '…'} ${spec.unit ?? ''}`.trim());
            apply(v);
            this.recordState();
            return { [verb]: true, simulated: true };
        };
        if (verb === 'hold' || verb === 'pause') { this.pause(); this.recordState(); return { hold: true, simulated: true }; }
        if (verb === 'resume') { this.resume(); this.recordState(); return { resume: true, simulated: true }; }
        if (verb === 'stop') { this.haltMessage = 'stopped'; this.lineAbort?.abort(); this.runAbort?.abort(); return { stop: true, simulated: true }; }
        if (verb === 'estop') { this.haltMessage = 'e-stop: the machine is halted'; this.lineAbort?.abort(); this.runAbort?.abort(); this.halted = true; this.status = 'interrupted'; this.recordState(); return { estop: true, simulated: true }; }
        // The simulation always knows where its tool is; the statement moves nothing, and the gate takes it as a home.
        if (verb === 'declare-position') { this.recordState(); return { 'declare-position': true, simulated: true, note: "a principal's statement that the head is where the controller reports it, not a measurement" }; }
        if (verb === 'unlock' || verb === 'reset') {
            if (!this.halted && this.status !== 'interrupted')
                throw Error(`nothing to ${verb}: the machine is not halted`);
            this.halted = false;
            this.status = 'simulated';
            this.recordState();
            return { [verb]: true, simulated: true };
        }
        if (verb === 'home') {
            if (this.busy)
                throw Error('homing moves the machine: stop the program first');
            // The home is the machine's zero, and the controller keeps its work offset through it.
            this.position = this.offset.map(v => 0 - v);
            this.recordState('simulated');
            return { home: true, simulated: true };
        }
        if (verb === 'feedOverride')
            return set(v => { this.machine.feed = v; });
        if (verb === 'spindle')
            return set(v => { this.machine.spindle = v; });
        if (verb === 'laser')
            return set(v => { this.machine.laser = v; });
        if (verb === 'temp') {
            if (!(spec.targets ?? ['nozzle', 'bed']).includes(target))
                throw Error(`temp: target is ${(spec.targets ?? ['nozzle', 'bed']).join(' or ')}`);
            return set(v => { this.machine.temps[target] = v; });
        }
        throw Error(`the G-code simulator has no ${verb} verb`);
    }
    async close() { this.status = 'disconnected'; }
}
/**
 * A simulated servo bus. It clamps goals to the declared joint limits (and keeps the requested values when a clamp
 * changed them). It refuses a goal that breaks a coupled limit, as the real bus does. Torque on/off and home work as on
 * the real bus. With no `body` its joints reach their goals after one step; with one (scene-servo.js sharedScene attach: a
 * scene's robot) a command sets goals and returns, and the body's reads are its state records, as a bus polls. Its positions are the simulation's own truth
 * (src sim). Nothing here reaches hardware, so there is no arming.
 */
export class SimulatedServoBus {
    constructor(id, channel, { onRecord = () => { }, start = null, stepMs = 20, unit = null, buses = null, wait = timer, body = null } = {}) {
        this.id = id;
        this.body = body;
        this.wait = wait;
        // The unit's measured travel is each joint's range, as on the bus (calibration.js calibratedJoints).
        this.joints = calibratedJoints(channel.joints ?? [], unit?.calibration ?? null);
        this.coupled = validateCoupled(this.joints, channel.coupled);
        // The unit's limits across its buses, through the holder's registry as on hardware (drivers/unit-buses.js).
        this.member = (buses ?? unitBuses()).join({ unit, channel: channel.id, view: () => ({ spans: Object.fromEntries(Object.entries(this.positions).map(([n, v]) => [n, [v, v]])), goals: {}, known: this.status !== 'disconnected' }) });
        this.units = channel.units ?? null;
        // The unit's calibration (calibration.js appliedCalibration, which its holder read): a goal by angle is offset
        // by each joint's zero, and a state says the angle its reading means with that zero.
        this.channel = channel;
        this.calibration = unit?.calibration ?? null;
        this.frames = jointAngles(channel, this.calibration);
        this.onRecord = onRecord;
        this.stepMs = stepMs;
        if (body && start?.values)
            body.pose(start.values);
        if (body)
            body.onRead = values => {
                this.positions = values;
                this.state();
            };
        this.positions = body ? body.read() : { ...Object.fromEntries(this.joints.filter(j => Number.isFinite(j.home)).map(j => [j.name, j.home])), ...(start?.values ?? {}) };
        this.torque = start?.status === 'torque on';
        this.status = 'simulation ready';
        this.busy = false;
    }
    pause() { this.paused = true; }
    resume() { this.paused = false; }
    /**
     * New zeros for the goals and states after this (control.mjs, at a command boundary). The body is not touched: the
     * twin's robot stays where it is and its servos read what they read, as a physical arm's do when a file changes.
     */
    recalibrate(applied) {
        this.joints = calibratedJoints(this.channel.joints ?? [], applied ?? null);
        this.calibration = applied ?? null;
        this.frames = jointAngles(this.channel, this.calibration);
    }
    /**
     * `await`: the answer comes when the joints read back at the goal (protocols/servo.js untilReached), or after
     * `timeout_ms`: then the goal is not reached and its state is unknown, which a note records.
     */
    async reached(goals, record) {
        const gripper = this.joints.find(j => j.gripper || j.semantics?.min === 'closed' || j.semantics?.max === 'closed')?.name ?? null;
        const r = await untilReached({ goals, read: () => this.positions, wait: this.wait, gripper, tolerance: record.tolerance ?? 25, timeoutMs: record.timeout_ms ?? 8000 });
        // A joint stalled on a fixed body is where it read, short of its goal: a known state, not an unknown one.
        const contact = r.reached ? null : this.body?.contact?.() ?? null;
        if (contact)
            this.onRecord({ src: 'operator', kind: 'note', text: `goal not reached: ${contact.link ?? 'a link'} stopped on ${contact.body}, ${contact.joints.join(', ')} stalled where they read`, verb: 'goal', joints: goals, reached: false, state: 'contact-stop', contact });
        else if (!r.reached)
            this.onRecord({ src: 'operator', kind: 'note', text: `goal not reached in ${((record.timeout_ms ?? 8000) / 1000).toFixed(1)} s: its state is unknown`, verb: 'goal', joints: goals, reached: false, state: 'unknown' });
        return r.reached ? { reached: true, values: r.values } : contact ? { reached: false, state: 'contact-stop', contact, values: r.values } : { reached: false, state: 'unknown', values: r.values };
    }
    /** A goal by tool point → its solved joints, or a refusal recorded as a note with its reason. */
    solve(record) {
        try {
            return toolGoal(this.channel, { at: record.at, down: !!record.down, gripper: record.gripper, values: this.positions, calibration: this.calibration, joints: this.joints });
        }
        catch (e) {
            this.onRecord({ src: 'operator', kind: 'note', text: `refused goal: ${e.message}`, verb: 'goal', at: record.at, refused: e.message });
            throw e;
        }
    }
    state() { const contact = this.body?.contact?.(); this.onRecord({ src: 'sim', kind: 'state', status: this.torque ? 'torque on' : 'torque off', values: { ...this.positions }, ...(contact ? { contact } : {}), ...(this.units ? { units: this.units } : {}), ...angleFields(this.frames, this.calibration, this.positions) }); }
    async send(record) {
        const verb = record.verb;
        if (!['goal', 'torque', 'home', 'stop'].includes(verb))
            throw Error(`servo-bus: unknown verb ${verb}`);
        if (this.paused)
            throw Error('the simulation is paused');
        let goals = null, requested = null;
        // A goal by the chain's angles (`angles`) is the bus's values at those angles plus the unit's zeros.
        const byAngle = verb === 'goal' && record.angles !== undefined;
        if (verb === 'goal' && [record.joints, record.angles, record.at].filter(x => x !== undefined).length !== 1)
            throw Error('servo-bus: a goal gives one of joints (the bus\'s values), angles (rad) or at (the tool point, mm)');
        // A goal by tool point (sim-robots.js toolGoal): solved by the channel's kinematics, then gated as any goal.
        const byPoint = verb === 'goal' && record.at !== undefined ? this.solve(record) : null;
        if (verb === 'goal' || verb === 'home') {
            const asked = verb === 'home' ? Object.fromEntries(this.joints.map(j => [j.name, j.home])) : byPoint ? byPoint.joints : byAngle ? goalOfAngles(this.frames, record.angles) : record.joints;
            goals = {};
            for (const [name, v] of Object.entries(asked)) {
                const j = this.joints.find(j => j.name === name);
                if (!j)
                    throw Error(`servo-bus: no joint ${name}`);
                if (!Number.isFinite(v))
                    throw Error(`servo-bus: ${name} goal is not a number`);
                goals[name] = Math.max(j.min ?? -Infinity, Math.min(j.max ?? Infinity, v));
                if (goals[name] !== v)
                    (requested ??= {})[name] = v;
            }
            const here = Object.fromEntries(Object.entries(this.positions).map(([n, v]) => [n, [v, v]]));
            const no = coupledRefusal(this.coupled, here, goals) ?? this.member?.refusal(goals);
            if (no) {
                this.onRecord({ src: 'operator', kind: 'note', text: `refused ${verb}: ${no.reason}`, verb, joints: goals, refused: no.reason });
                throw safetyError(no.reason);
            }
        }
        this.onRecord({ src: 'operator', kind: 'command', verb, ...(goals ? { joints: goals } : {}), ...(requested ? { requested } : {}), ...(byAngle ? { requestedAngles: record.angles } : {}), ...(byPoint ? pointFields(record, byPoint) : {}), ...(goals ? angleFields(this.frames, this.calibration, goals, { command: byAngle }) : {}), ...(verb === 'torque' ? { on: !!record.on } : {}) });
        this.busy = true;
        try {
            if (this.body) {
                // As on hardware, the command sets goals; the body's reads say where the joints went. Torque is what the
                // bus wrote, so a change of it is said at once, with the positions last read.
                const was = this.torque;
                this.torque = verb === 'torque' ? !!record.on : verb !== 'stop';
                if (goals)
                    this.body.move(goals);
                else
                    this.body.torque(this.torque);
                if (this.torque !== was)
                    this.state();
                return verb === 'goal' && record.await ? await this.reached(goals, record) : undefined;
            }
            await this.wait(this.stepMs);
            if (verb === 'torque')
                this.torque = !!record.on;
            else if (verb === 'stop')
                this.torque = false;
            else {
                this.torque = true;
                Object.assign(this.positions, goals);
            }
            this.state();
            return verb === 'goal' && record.await ? await this.reached(goals, record) : undefined;
        }
        finally {
            this.busy = false;
        }
    }
    async close() { this.status = 'disconnected'; this.member?.leave(); this.member = null; this.body?.close(); }
}
export class CameraPool {
    constructor() { this.streams = new Map(); }
    async connect(id = 'default') { if (this.streams.has(id))
        return this.streams.get(id); if (!navigator.mediaDevices?.getUserMedia)
        throw Error('camera requires HTTPS or localhost'); const stream = await navigator.mediaDevices.getUserMedia({ video: id === 'default' ? true : { deviceId: { exact: id } }, audio: false }); this.streams.set(id, stream); return stream; }
    disconnect(id = 'default') { for (const t of this.streams.get(id)?.getTracks() ?? [])
        t.stop(); this.streams.delete(id); }
    close() { for (const id of this.streams.keys())
        this.disconnect(id); }
}
