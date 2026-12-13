/**
 * Line-oriented G-code controllers — GRBL 1.1 (and FluidNC / grblHAL on TCP 23), Marlin and Smoothieware — as one
 * lifecycle over the shared LineLink, with the dialect as the only difference. Transport-agnostic: the page drivers
 * hand in a WebSerial transport, the host drivers a node:net one (docs/devices.md § drivers). The grammar is in
 * world/protocols/*; this file decides what the driver asks the machine to do, and when.
 *
 * What every dialect keeps:
 * - A physical run needs `confirmed` and the exact unit (`unitKey === confirmedUnitKey`), an identified firmware and
 *   a program the dialect accepts. Every refusal and every fault on this path is a safety error, shown verbatim.
 * - One line in flight; a fault at line N says line N. A fault while streaming leaves the link poisoned: the
 *   physical state is unknown until the person reconnects. Nothing retries.
 * - Completion is never "Idle" or "ok" alone: every line acknowledged, then the dialect's planner sync (GRBL `G4 P0`,
 *   Marlin/Smoothie `M400`) answered, then (GRBL/Smoothie) a fresh status report says Idle.
 * - `stop()` is the safing action and is always allowed: GRBL feed hold `!` and then, at Hold:0, the spindle stop
 *   0x9E; Smoothie halt 0x18; Marlin stop streaming and switch the heaters and steppers off.
 * - Idle status polls are quiet: while nothing runs, the driver records a report only when it changed.
 *
 * send(record) takes a command record — `{ line }`, or `{ line, realtime: true }` for one realtime byte (`?`, `!`,
 * `~`, `0x18`, …) — or a verb the dialect maps to its own lines: hold, resume, reset, unlock, home, status,
 * feedOverride {value}, laser {value %}, spindle {value}, temp {target: nozzle|bed, value}. The driver records what
 * it sends as `{ line, realtime? }`, like everything else.
 *
 * On a channel with declared limits, a home and the dialect's own read also ask the controller where the tool is in
 * the frame a word means: the answer says `place` (admission.js lineReach), null when the read failed. Open asks too,
 * so the stream says what the session found. Reading waits for the planner, so `at` is where the moves end.
 *
 * `{ letGo: true }` on the safing verb: the page that holds the channel lets go of it, so nobody is left to resume. It
 * always writes bytes, at once, before send's first await (a closing page runs nothing after that): `hold` on GRBL and
 * a grbl_mode Smoothie `!` (its `stop` is the halt 0x18 in either mode); `stop` on Marlin M112.
 *
 * An answer with `sent: false` says the verb wrote no bytes (a Marlin pause). A
 * stop of a unit reads it, so it never says "sent" for an empty hold.
 */
import { safetyError, asSafety } from '../../domain/world/errors.js';
import { parseGcode } from '../../domain/world/gcode.js';
import { programLines, maxSWord, byteLabel } from '../../domain/world/protocols/gcode-lines.js';
import * as grbl from '../../domain/world/protocols/grbl.js';
import * as marlin from '../../domain/world/protocols/marlin.js';
import * as smoothie from '../../domain/world/protocols/smoothie.js';
import { LineLink } from './line-link.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const unref = t => { t?.unref?.(); return t; };
/** The shared lifecycle. Dialects override the hooks at the bottom. */
export class GcodeDriver {
    constructor(transport, opts, { name, verdict, maxLine, timeoutMs }) {
        this.name = name;
        this.transport = transport;
        this.opts = opts;
        this.channel = opts.channel ?? null;
        this.log = opts.onLog ?? (() => { });
        this.onRecord = opts.onRecord ?? (() => { });
        this.onStatus = opts.onStatus ?? (() => { });
        this.busy = false;
        this.paused = false;
        this.identified = false;
        this.injected = [];
        this.lastStateKey = null;
        this.pollMs = opts.pollMs ?? 1000;
        this.link = new LineLink(transport, { verdict, skip: l => this.skip(l), onRecord: r => this.onRecord(r), onLog: l => this.log(l), maxLine, timeoutMs: opts.timeoutMs ?? timeoutMs });
        this.link.watch(line => line === null ? this.onStatus(this.status, this.busy) : this.observe(line));
    }
    get poisoned() { return !!this.link.poisoned; }
    /**
     * The spindle the channel declares (`spindle.maxRpm`), its motor's own maximum rpm, or null when the controller's
     * own scale ($30) is the only bound. A controller whose $30 was set above the motor's rating would take an S word
     * the spindle cannot turn; this is the bound the machine was commissioned with (docs/devices.md § channels).
     */
    get spindleMaxRpm() { const v = this.channel?.spindle?.maxRpm; return Number.isFinite(v) && v > 0 ? v : null; }
    get status() {
        if (this.link.closed)
            return 'disconnected · state unknown';
        if (this.link.poisoned)
            return 'state unknown · reconnect';
        if (this.busy)
            return this.paused ? 'paused' : 'running';
        return this.identified ? `${this.name} identified` : 'connected';
    }
    setBusy(busy) { this.busy = busy; this.onStatus(this.status, busy); }
    record(r) { this.link.record(r); }
    /** A state record. While nothing runs, the driver does not repeat an unchanged one. */
    emitState(fields) {
        const key = JSON.stringify(fields);
        if (!this.busy && key === this.lastStateKey)
            return;
        this.lastStateKey = key;
        this.record({ src: 'device', kind: 'state', ...fields });
    }
    /** One command outside a program (identification, a person's line). Waits out a quiet poll, never a real command. */
    command(line, timeoutMs) {
        if (this.busy)
            return Promise.reject(safetyError('device busy'));
        const send = () => this.link.request(line, { timeoutMs: timeoutMs ?? this.lineTimeout(line) });
        // Write now when the line is free, so the driver never misses an answer that follows at once.
        return this.link.pending?.quiet ? this.quietDone().then(send) : send();
    }
    /** Let an idle status poll already in flight finish (≤ 5 s) before a real command takes the line. */
    async quietDone() {
        for (let i = 0; i < 250 && this.link.pending?.quiet; i++)
            await sleep(20);
    }
    /** A line while a program streams goes between two program lines; otherwise now. */
    line(line, timeoutMs) {
        if (!this.busy)
            return this.command(line, timeoutMs);
        return new Promise((resolve, reject) => this.injected.push({ line, timeoutMs, resolve, reject }));
    }
    startPolling() {
        clearInterval(this.poller);
        if (this.pollMs > 0)
            this.poller = unref(setInterval(() => { try {
                this.tick();
            }
            catch (e) {
                this.log('! poll: ' + e.message);
            } }, this.pollMs));
    }
    confirm(opts) {
        const unitKey = opts.unitKey ?? opts.deviceId, confirmedKey = opts.confirmedUnitKey ?? opts.confirmedDeviceId;
        if (!opts.confirmed || !unitKey || unitKey !== confirmedKey)
            throw safetyError('confirm the exact target, file and setup before physical execution');
    }
    async run(text, opts = {}) {
        this.confirm(opts);
        const lines = this.prepare(text);
        if (!lines.length)
            throw safetyError('the program has no lines to send');
        if (!this.identified)
            throw safetyError(`${this.name} firmware must be identified before running`);
        if (this.busy)
            throw safetyError('device busy');
        if (this.link.closed || this.link.poisoned)
            throw safetyError(`${this.link.poisoned ?? 'not connected'}; reconnect and reconcile first`);
        this.abort = new AbortController();
        this.abortReason = null;
        this.paused = false;
        this.setBusy(true);
        const onAbort = () => this.interrupt('interrupted');
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        try {
            try {
                if (opts.signal?.aborted)
                    throw safetyError('interrupted before the first line; nothing was sent');
                await this.quietDone();
                await this.beforeRun();
            }
            catch (e) {
                throw Object.assign(asSafety(e), { refused: true });
            }
            for (let i = 0; i < lines.length; i++) {
                await this.between();
                try {
                    await this.link.request(lines[i].text, { timeoutMs: this.lineTimeout(lines[i].text) });
                }
                catch (e) {
                    throw safetyError(`${e.message} — at program line ${i + 1} of ${lines.length} (source line ${lines[i].n})`);
                }
                opts.onProgress?.((i + 1) / lines.length);
            }
            await this.between();
            return await this.complete(lines);
        }
        catch (e) {
            // A refusal before the first line leaves the machine as it was; anything later leaves it unknown.
            if (!e.refused && !this.link.poisoned)
                this.link.poison(`program interrupted (${e.message})`);
            throw asSafety(e);
        }
        finally {
            opts.signal?.removeEventListener('abort', onAbort);
            for (const job of this.injected.splice(0))
                job.reject(safetyError('the program ended before this line was sent'));
            this.paused = false;
            this.setBusy(false);
        }
    }
    /** Between program lines: stop if interrupted or lost, send what a person queued, wait while paused, poll if due. */
    async between() {
        for (;;) {
            if (this.abort?.signal.aborted)
                throw safetyError(`${this.abortReason ?? 'interrupted'}; physical state unknown`);
            if (this.link.closed || this.link.poisoned)
                throw safetyError(this.link.poisoned ?? 'connection lost; physical state unknown');
            const job = this.injected.shift();
            if (job) {
                await this.link.request(job.line, { timeoutMs: job.timeoutMs ?? this.lineTimeout(job.line) }).then(job.resolve, job.reject);
                continue;
            }
            if (this.paused) {
                await sleep(20);
                continue;
            }
            await this.duePoll();
            return;
        }
    }
    /** Abandon the running program: whatever was in flight is unknown. */
    interrupt(reason) {
        this.abortReason = reason;
        this.abort?.abort();
        if (this.busy)
            this.link.poison(`${reason}; physical state unknown`);
    }
    /** A status report asked for now (`?`) and answered after the asking, or null. */
    freshReport(timeoutMs = 2000) {
        return new Promise(resolve => {
            let timer = null, off = () => { };
            const done = r => { clearTimeout(timer); off(); resolve(r); };
            off = this.link.watch(line => { if (line === null)
                done(null);
            else {
                const r = this.reportOf(line);
                if (r)
                    done(r);
            } });
            timer = setTimeout(() => done(null), timeoutMs);
            try {
                this.link.realtime('?', { quiet: !this.busy });
            }
            catch {
                done(null);
            }
        });
    }
    /** Refuse to stream unless a fresh report says Idle (a TCP controller may be mid-job for another client). */
    async requireIdle() {
        const r = await this.freshReport();
        if (!r)
            throw safetyError('no status reply to ?; refusing to stream');
        if (r.state === 'Alarm')
            throw safetyError('the controller is in Alarm; home or unlock it explicitly first');
        if (r.state !== grbl.STREAMABLE)
            throw safetyError(`the controller reports ${r.state}, not Idle; refusing to stream`);
    }
    /** After the planner sync: a fresh report must say Idle within a few seconds; Alarm or silence is unknown. */
    async waitIdle(timeoutMs = 10000) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            if (this.abort?.signal.aborted)
                throw safetyError(`${this.abortReason ?? 'interrupted'}; physical state unknown`);
            const r = await this.freshReport(1000);
            if (r?.state === grbl.STREAMABLE)
                return r;
            if (r?.state === 'Alarm')
                throw safetyError('the controller reported Alarm at the end of the program; physical state unknown');
            if (Date.now() > deadline)
                throw safetyError(`the controller did not report Idle after the program (last: ${r?.state ?? 'no reply'}); physical state unknown`);
            await sleep(100);
        }
    }
    /** send(record): a line, one realtime byte, or a verb (see the header). Always an explicit person's action. */
    async send(record = {}) {
        if (record.verb) {
            const verb = this.verbs()[record.verb];
            if (!verb)
                throw Error(`${this.name} has no ${record.verb} verb`);
            const answer = await verb(record);
            return record.verb === 'home' || record.verb === 'declare-position' ? this.withPlace(answer) : answer;
        }
        const line = String(record.line ?? '').trim();
        if (record.realtime) {
            const byte = this.realtimeByte(String(record.line ?? ''));
            if (!byte)
                throw safetyError(`${JSON.stringify(record.line)} is not a realtime command ${this.name} takes`);
            this.link.realtime(byte);
            return { sent: byteLabel(byte), realtime: true };
        }
        if (!line)
            throw Error('nothing to send');
        const answer = { replies: await this.line(line) };
        return this.readsPlace(line) ? this.withPlace(answer) : answer;
    }
    /** The place of the tool, or null: a read that fails leaves it unknown, and fails nothing else. */
    async readPlace() {
        if (!this.channel?.programLimits?.length || this.busy)
            return null;
        try {
            return await this.place();
        }
        catch (e) {
            this.log(`! work offset not read (${e.message})`);
            return null;
        }
    }
    async withPlace(answer) { return this.channel?.programLimits?.length ? { ...answer, place: await this.readPlace() } : answer; }
    realtime(bytes) { this.link.realtime(bytes); return { sent: [...bytes].map(byteLabel).join(' '), realtime: true }; }
    async lines(...ls) { const replies = []; for (const l of ls)
        replies.push(...await this.line(l)); return { sent: ls, replies }; }
    idleOnly(what) { if (this.busy)
        throw safetyError(`a program is running; ${what} waits until it ends`); }
    dispose() {
        clearInterval(this.poller);
        if (this.busy)
            this.interrupt('disconnected');
        this.link.dispose('disconnected');
    }
    // Dialect hooks.
    skip() { return false; }
    observe() { }
    reportOf() { return null; }
    realtimeByte() { return null; }
    tick() { }
    async duePoll() { }
    async beforeRun() { }
    lineTimeout() { return undefined; }
    readsPlace() { return false; }
    async place() { return null; }
    prepare() { throw safetyError('no dialect'); }
    async complete() { throw safetyError('no dialect'); }
    verbs() { return {}; }
}
/**
 * GRBL 1.1 — over USB serial, and FluidNC / grblHAL on TCP 23 (the same bytes: `network: true` adds the link watchdog
 * and keeps the idle poll running, since a socket can go half-open without anyone noticing).
 * opts: { onRecord, onLog, onStatus, pollMs = 1000, timeoutMs = 5000, linkTimeoutMs (network; default 5 polls, ≥ 4 s) }
 */
export class GrblDriver extends GcodeDriver {
    constructor(transport, opts = {}) {
        super(transport, opts, { name: 'GRBL', verdict: grbl.verdict, maxLine: grbl.MAX_LINE, timeoutMs: 5000 });
        this.settings = {};
        this.info = [];
        this.axes = null;
        this.firmware = null;
        this.lastReportLine = null;
        this.linkTimeoutMs = opts.network ? (opts.linkTimeoutMs ?? Math.max(4000, this.pollMs * 5)) : null;
        // The machine's travel [x, y, z] mm: the open's, else the channel's, else the definition's process travel that
        // channelsOf attaches as programLimits (a mill's first). The $$ check holds the controller to it.
        const limits = this.channel?.programLimits ?? [];
        const process = (limits.find(l => l.of === 'process.mill.travel_mm') ?? limits[0])?.mm;
        const travel = opts.travelMm ?? this.channel?.travel_mm ?? process;
        this.travelMm = Array.isArray(travel) ? travel : null;
        this.settingsCheck = [];
    }
    get laserMode() { return this.settings[32] === 1; }
    skip(line) { return !this.busy && line === this.lastReportLine; }
    reportOf(line) { return grbl.parseReport(line); }
    observe(line) {
        const kind = grbl.classify(line);
        if (kind === 'report') {
            const r = grbl.parseReport(line);
            if (!r)
                return;
            this.lastReportLine = line;
            this.emitState(grbl.reportState(r, { laserMode: this.laserMode, axes: this.axes }));
        }
        else if (kind === 'message' && grbl.parseVersion(line) !== null)
            this.info.push(line);
        else if (kind === 'message' && grbl.parseAxes(line))
            this.axes = grbl.parseAxes(line);
        else if (kind === 'message' && grbl.parseFirmware(line))
            this.firmware = grbl.parseFirmware(line);
        else if (kind === 'setting') {
            const s = grbl.parseSetting(line);
            if (s)
                this.settings[s.key] = s.value;
        }
        else if (kind === 'alarm') {
            this.log('! alarm ' + grbl.describeAlarm(line));
            if (this.busy)
                this.link.poison(`${line} during the program; physical state unknown`);
            else
                this.link.record({ src: 'device', kind: 'state', status: 'unknown', reason: `${line}: the position may be lost` });
        }
        else if (kind === 'error' && this.busy && !this.link.pending)
            this.link.poison(`${line} during the program; physical state unknown`);
        else if (kind === 'welcome' && this.identified) {
            // The controller restarted (reset button, 0x18 from elsewhere, power): its planner and modal state are gone.
            if (this.busy)
                this.link.poison('the controller reset during the program; physical state unknown');
            else
            {
                this.log('! the controller reset; modal state and work offsets are as it booted');
                this.link.record({ src: 'device', kind: 'state', status: 'unknown', reason: 'the controller reset' });
            }
        }
    }
    realtimeByte(s) {
        const all = Object.values(grbl.REALTIME);
        return all.find(b => b === s || byteLabel(b) === s.toLowerCase()) ?? null;
    }
    tick() {
        if (this.link.closed)
            return;
        if (this.linkTimeoutMs && Date.now() - this.link.lastHeard > this.linkTimeoutMs) {
            this.link.lost(`no reply for ${Math.round((Date.now() - this.link.lastHeard) / 1000)} s (link watchdog)`);
            try {
                this.transport.close?.();
            }
            catch { }
            return;
        }
        this.link.realtime(grbl.REALTIME.status, { quiet: !this.busy });
    }
    async identify() {
        // Opening a USB serial port reboots most GRBL boards; wait for the banner (or bootMs) before asking.
        if (this.opts.bootMs > 0)
            await new Promise(resolve => { const timer = setTimeout(done, this.opts.bootMs), off = this.link.watch(l => { if (l === null || grbl.classify(l) === 'welcome')
                done(); }); function done() { clearTimeout(timer); off(); resolve(); } });
        this.info = [];
        this.axes = null;
        this.firmware = null;
        await this.command('$I');
        if (!this.info.length)
            throw safetyError('GRBL firmware identity not established');
        // $30 (maximum S) and $32 (laser mode) decide what an S word means. The driver reads them and never writes them.
        await this.command('$$').catch(e => this.log(`! settings not read (${e.message}); S words will be refused`));
        // Soft limits and travel against the machine's declared frame: a proposal for a person, never written here.
        this.settingsCheck = grbl.settingsProposal(this.settings, { travelMm: this.travelMm });
        for (const m of this.settingsCheck)
            this.log(`! ${m.setting}: the controller reads ${m.read === null ? 'nothing' : `$${m.key}=${m.read}`}, the machine is ${m.want}; to fix, send ${m.command}`);
        if (this.spindleMaxRpm !== null)
            this.log(`spindle: the channel declares up to ${this.spindleMaxRpm} rpm, the controller's $30 is ${this.settings[30] ?? 'not read'}; the lower one holds`);
        this.identified = true;
        await this.readPlace();
        this.startPolling();
        this.onStatus(this.status, false);
        return this.info.join('\n');
    }
    readsPlace(line) { return /^\$(?:H[XYZ]*|#)$/i.test(line); }
    /** `$$` read $13, so an answer in inches is not taken for millimetres. Alarm answers the first two and stops at the sync. */
    async place() {
        const parameters = await this.command('$#'), parserState = await this.command('$G');
        await this.quietDone();
        await this.sync();
        const report = await this.freshReport();
        return Number.isFinite(this.settings[13]) && report?.state === grbl.STREAMABLE ? grbl.placeOf(parameters, parserState, report, { inches: this.settings[13] === 1 }) : null;
    }
    /** GRBL answers G4 P0 only after every planned move has run. Status reports while it waits prove the link lives. */
    sync() { return this.link.request(grbl.SYNC, { timeoutMs: Math.max(5000, this.pollMs * 5), match: l => grbl.classify(l) === 'report' ? 'keepalive' : grbl.verdict(l) }); }
    prepare(text) {
        const parsed = parseGcode(text);
        if (!parsed.executable)
            throw safetyError('unsupported gcode: ' + parsed.warnings.join('; '));
        if (!parsed.commands.some(c => /G(?:20|21)(?!\d)/.test(c)))
            throw safetyError('explicit G20/G21 units required');
        const { lines, problems } = programLines(text, { maxLine: grbl.MAX_LINE, upper: true });
        problems.push(...grbl.gCodeProblems(lines, { firmware: this.firmware }), ...grbl.axisProblems(lines, this.axes));
        for (const { n, text: line } of lines)
            for (const match of line.matchAll(/M(\d+)/g))
                if (![3, 4, 5, 8, 9, 2, 30].includes(Number(match[1])))
                    problems.push(`line ${n}: M${match[1]} unsupported GRBL M command`);
        if (problems.length)
            throw safetyError(problems.join('; '));
        const s = maxSWord(lines);
        if (s !== null && s > 0) {
            const max = this.settings[30];
            if (!Number.isFinite(max))
                throw safetyError("the program sets S but the controller's $30 (maximum S) was not read; refusing to guess the power scale");
            if (s > max)
                throw safetyError(`the program's S${s} exceeds the controller's $30=${max}: it was made for another S scale, and GRBL would clamp it to full power`);
            const declared = this.spindleMaxRpm;
            if (declared !== null && s > declared)
                throw safetyError(`the program's S${s} exceeds the spindle the channel declares (up to ${declared} rpm): the controller's $30=${max} allows it, but the motor fitted does not`);
        }
        return lines;
    }
    beforeRun() { return this.requireIdle(); }
    async complete(lines) {
        await this.sync();
        await this.waitIdle();
        return { status: 'reported-idle', lines: lines.length, note: 'every line acknowledged, the planner synchronized (G4 P0) and the controller reports Idle; dimensional and process verification still required' };
    }
    lineTimeout(line) { return /^\$H/.test(line) ? 120000 : undefined; }
    /**
     * The safing action, for a machine with no person near it (owner decision 2026-10-04): feed hold, then the spindle
     * stop once motion has stopped.
     * - `!` now, past anything pending. A feed hold stops motion only, never the spindle (grbl commands.md "!").
     * - Poll `?` until a report says `Hold:0` (hold complete; `Hold:1` is decelerating) or `Idle` (the machine was not
     *   moving, so no hold comes), at most `stopWaitMs` (5 s).
     * - Then 0x9E once, only at Hold:0 and only if that report shows the spindle on. GRBL and FluidNC take 0x9E only
     *   in Hold, and it is a toggle: on a spindle that a spindle stop already turned off, it turns it back on. At Idle
     *   it is not sent at all: the report says where the spindle is, and that is what the answer says.
     * - The spindle state in the result is what the next reports show, never assumed.
     * - No Hold:0 in time: a note says that 0x9E was not sent and why. Nothing else follows. A soft reset (0x18) would
     *   stop the spindle but loses the position while in motion (ALARM:3); that choice is the principal's.
     * Resume (`~`) is a separate, explicit action. After a spindle stop it turns the spindle back on and waits for it
     * (GRBL: 4 s) before motion resumes (grbl commands.md "0x9E"; FluidNC Protocol.cpp protocol_manage_spindle).
     */
    async stop() {
        this.interrupt('feed hold requested');
        this.link.realtime(grbl.REALTIME.hold);
        const waitMs = this.opts.stopWaitMs ?? 5000, every = Math.min(this.pollMs > 0 ? this.pollMs : 250, 250);
        const note = text => this.record({ src: 'operator', kind: 'note', text });
        const poll = async (until, done) => {
            let last = null;
            while (!this.link.closed && Date.now() < until) {
                const r = await this.freshReport(Math.max(1, Math.min(1000, until - Date.now())));
                if (r) {
                    last = r;
                    if (done(r))
                        return { r, last };
                }
                await sleep(every);
            }
            return { r: null, last };
        };
        // A machine that was not moving takes no feed hold: it stays Idle, and nothing is decelerating. Idle is stopped.
        const stationary = r => grbl.holdComplete(r) || r.state === grbl.STREAMABLE;
        const where = r => (grbl.holdComplete(r) ? 'Hold:0' : 'Idle');
        const action = 'feed hold (!)';
        const held = await poll(Date.now() + waitMs, r => stationary(r) && grbl.spindleOf(r) !== null);
        if (!held.r) {
            const seen = held.last ? `last report ${held.last.state}${held.last.sub !== undefined ? ':' + held.last.sub : ''}` : 'no status report';
            const why = held.last && stationary(held.last) ? `the reports at ${where(held.last)} did not show the spindle` : `no Hold:0 within ${waitMs} ms (${seen})`;
            note(`spindle stop (0x9E) not sent: ${why}; motion and spindle state unknown; no further action taken`);
            return { stopped: true, action, spindleStop: 'not sent', reason: why, spindle: grbl.spindleOf(held.last) ?? 'unknown' };
        }
        if (grbl.spindleOf(held.r) === 'off') {
            note(`spindle stop (0x9E) not sent: the report at ${where(held.r)} shows the spindle off, and 0x9E would toggle it on`);
            return { stopped: true, action, spindleStop: 'not sent', reason: `spindle reported off at ${where(held.r)}`, spindle: 'off' };
        }
        if (!grbl.holdComplete(held.r)) {
            // 0x9E is a hold-time toggle. An Idle controller is not holding, so the byte would turn the spindle on.
            const spindle = grbl.spindleOf(held.r);
            note(`spindle stop (0x9E) not sent: the controller is Idle (nothing is moving) and the spindle is reported ${spindle}; 0x9E outside Hold:0 would toggle it on`);
            return { stopped: true, action, spindleStop: 'not sent', reason: 'the controller is Idle with the spindle on; 0x9E is a hold-time toggle', spindle };
        }
        this.link.realtime(grbl.REALTIME.spindleStop);
        const after = await poll(Date.now() + Math.min(2000, waitMs), r => grbl.spindleOf(r) === 'off');
        const spindle = grbl.spindleOf(after.r ?? after.last) ?? 'unknown';
        if (spindle !== 'off')
            note(`spindle stop (0x9E) sent at Hold:0, but the spindle is reported ${spindle}; no further action taken`);
        return { stopped: true, action: `${action}, then spindle stop (0x9E) at Hold:0`, spindleStop: 'sent', spindle };
    }
    verbs() {
        const R = grbl.REALTIME;
        return {
            hold: () => { if (this.busy)
                this.paused = true; return this.realtime(R.hold); },
            resume: () => { this.paused = false; return this.realtime(R.resume); },
            status: () => this.realtime(R.status),
            // A soft reset flushes the planner. GRBL keeps the position only if nothing was moving. Either way the program is gone.
            reset: () => { this.interrupt('soft reset'); const r = this.realtime(R.reset); this.link.poison('soft reset sent; physical state unknown'); return r; },
            feedOverride: ({ value }) => { const { bytes, target } = grbl.feedOverrideBytes(Number(value)); return { ...this.realtime(bytes), target }; },
            unlock: () => { this.idleOnly('unlock'); return this.lines('$X'); },
            home: () => { this.idleOnly('homing'); return this.lines('$H'); },
            // A machine without homing switches ($22=0) never homes. A principal states that the head stands where GRBL
            // reports it (its MPos, zero from power-on). Nothing is written: G92 or G10 would change the work frame and
            // move nothing. Refused in Alarm, where GRBL itself says the position may be lost.
            // `at`: where in the travel the head stands ('min' | 'max' | [x, y, z]); the admission gate holds moves to the travel from there.
            'declare-position': async ({ axes, at }) => {
                this.idleOnly('declaring the position');
                const r = await this.freshReport();
                if (!r)
                    throw safetyError('no status report from the controller; the position cannot be declared');
                if (r.state === 'Alarm')
                    throw safetyError('the controller is in Alarm, so its position may be lost; clear it ($X) only once the machine is known safe, then declare the position again');
                return { sent: false, declared: String(axes ?? '').toUpperCase() || 'XYZ', ...(at !== undefined ? { at } : {}), mpos: r.mpos ?? null, wpos: r.wpos ?? null, note: "a principal's statement that the head is where the controller reports it, not a measurement" };
            },
            settings: () => { this.idleOnly('reading settings'); return this.lines('$$'); },
            // The settings that differ from the machine, each with the command that fixes it. Reads nothing new, sends nothing.
            settingsCheck: () => ({ proposals: grbl.settingsProposal(this.settings, { travelMm: this.travelMm }) }),
            laser: ({ value }) => {
                this.idleOnly('laser power');
                if (this.settings[32] === undefined)
                    throw safetyError('laser mode ($32) was not read; refusing to fire');
                if (!this.laserMode)
                    throw safetyError('the controller is not in laser mode ($32=0); refusing to drive a laser as a spindle');
                return this.lines(grbl.laserLine(Number(value), this.settings[30]));
            },
            spindle: ({ value }) => {
                this.idleOnly('spindle speed');
                const rpm = Number(value), max = this.settings[30], declared = this.spindleMaxRpm;
                if (this.laserMode)
                    throw safetyError('the controller is in laser mode ($32=1); use laser power');
                if (!Number.isFinite(max))
                    throw safetyError("the controller's $30 (maximum S) was not read");
                const bound = declared === null ? max : Math.min(max, declared);
                if (!Number.isFinite(rpm) || rpm < 0 || rpm > bound)
                    throw safetyError(declared !== null && declared < max ? `spindle speed must be 0..${bound} rpm (the spindle the channel declares)` : `spindle speed must be 0..${max} ($30)`);
                return this.lines(Math.round(rpm) === 0 ? 'M5' : `M3 S${Math.round(rpm)}`);
            }
        };
    }
}
/**
 * Marlin over USB serial: `ok` acks, `busy:` keepalives, temperatures from M105. No realtime bytes: pausing is not
 * sending the next line, stopping is not sending it and then switching heaters and steppers off.
 * opts: { onRecord, onLog, onStatus, pollMs = 3000 (M105), timeoutMs = 30000, bootMs = 2000 (a board may reboot on open) }
 */
export class MarlinDriver extends GcodeDriver {
    constructor(transport, opts = {}) {
        super(transport, { pollMs: 3000, ...opts }, { name: 'Marlin', verdict: marlin.verdict, maxLine: marlin.MAX_LINE, timeoutMs: 30000 });
        this.bootMs = opts.bootMs ?? 2000;
        this.firmware = null;
        this.lastPoll = 0;
    }
    phase() { return this.busy ? (this.paused ? 'paused' : 'printing') : 'connected'; }
    observe(line) {
        const f = marlin.parseFirmware(line);
        if (f)
            this.firmware = f;
        const t = marlin.parseTemps(line);
        if (t)
            this.emitState({ status: this.phase(), values: t });
        const p = marlin.parsePosition(line);
        if (p)
            this.emitState({ status: this.phase(), values: p });
        if (/halted|kill\(\)/i.test(line) && /^(error|!!)/i.test(line))
            this.link.poison(`${line}; physical state unknown`);
        else if (/^start$/i.test(line) && this.identified)
            this.link.poison('the printer restarted; physical state unknown');
        else if (marlin.isResend(line))
            this.link.poison(`${line}: the board lost a line; physical state unknown`);
    }
    async identify() {
        if (this.bootMs > 0)
            await sleep(this.bootMs);
        await this.command(marlin.IDENTIFY, 5000);
        if (!this.firmware?.marlin)
            throw safetyError(`not Marlin firmware (${this.firmware?.name ?? 'no FIRMWARE_NAME in the M115 reply'})`);
        this.identified = true;
        await this.readPlace();
        this.startPolling();
        this.onStatus(this.status, false);
        return this.firmware.name;
    }
    readsPlace(line) { return /^(?:G0*28\b.*|M114)$/i.test(line); }
    /** M114's X, Y and Z are logical: a home offset (M206, which M503 lists), a G92 shift and a G54 are in them already. */
    async place() {
        await this.command(marlin.SYNC);
        const at = (await this.command('M114')).map(marlin.parsePosition).find(Boolean);
        return at ? { at: [at.x, at.y, at.z] } : null;
    }
    tick() {
        if (this.busy || this.link.pending || this.link.closed || this.link.poisoned)
            return;
        this.link.request(marlin.TEMPS, { quiet: true, timeoutMs: 5000 }).catch(() => { });
    }
    async duePoll() {
        if (!(this.pollMs > 0) || Date.now() - this.lastPoll < this.pollMs)
            return;
        this.lastPoll = Date.now();
        await this.link.request(marlin.TEMPS, { timeoutMs: 10000 });
    }
    prepare(text) {
        const { lines, problems } = programLines(text, { maxLine: marlin.MAX_LINE });
        problems.push(...marlin.programProblems(lines));
        if (problems.length)
            throw safetyError(problems.join('; '));
        return lines;
    }
    lineTimeout(line) { return /^(G28|G29|G34|M109|M190|M303|M48)\b/i.test(line) ? 300000 : undefined; }
    async complete(lines) {
        await this.link.request(marlin.SYNC);
        return { status: 'moves-finished', lines: lines.length, note: 'every line acknowledged and M400 returned: the planned moves finished. heaters are as the program left them; inspect the print' };
    }
    /** M112 past whatever is in flight: the emergency parser acts at once; a build without it reads M112 in its turn. */
    kill() {
        this.link.realtime(`${marlin.KILL}\n`, { label: marlin.KILL });
        return { sent: marlin.KILL, note: 'the emergency parser acts at once; a build without it reads M112 in its turn' };
    }
    /**
     * Stop streaming, then heaters off and steppers off: each sent once, at once and in order, past a line in flight and
     * even on a link whose state is unknown. No answer for one line holds back no other. The board reads them in its
     * turn: M104, M140 and M84 are not emergency-parser lines. During a line the board works on until it ends (G28, a
     * heat wait; lineTimeout) they would wait with it, so M112 goes instead, and the board needs a reset. A closed link
     * refuses.
     */
    async stop() {
        const inFlight = this.link.pending, blocking = inFlight && !inFlight.quiet && this.lineTimeout(inFlight.line) !== undefined;
        this.interrupt('print stopped');
        if (blocking) {
            const killed = this.kill();
            this.link.poison(`${marlin.KILL} sent during ${inFlight.line}; physical state unknown`);
            return { stopped: true, action: `streaming stopped; ${marlin.KILL} during ${inFlight.line}; reset the printer`, note: killed.note };
        }
        if (this.link.closed)
            throw safetyError(`not connected (${this.link.closedReason}); physical state unknown`);
        const sent = [];
        await Promise.all(marlin.SAFE_STOP.map(l => {
            if (this.link.closed)
                return;
            sent.push(l);
            return this.link.request(l, { force: true, timeoutMs: 5000 }).catch(e => this.log('! ' + e.message));
        }));
        return { stopped: true, action: 'streaming stopped; ' + sent.join(', ') };
    }
    verbs() {
        return {
            stop: ({ letGo }) => letGo ? this.kill() : this.stop(),
            hold: () => { if (!this.busy)
                throw safetyError('nothing is streaming to pause'); this.paused = true; this.onStatus(this.status, true); return { sent: false, paused: true, note: 'no further lines are sent; moves already queued on the board finish' }; },
            resume: () => { this.paused = false; this.onStatus(this.status, this.busy); return { paused: false }; },
            status: () => this.lines(marlin.TEMPS),
            home: () => { this.idleOnly('homing'); return this.lines(marlin.HOME); },
            temp: ({ target, value }) => this.lines(marlin.tempLine(target, Number(value))),
            feedOverride: ({ value }) => this.lines(marlin.feedRateLine(Number(value)))
        };
    }
}
/**
 * Smoothieware over USB serial. The person declares the fitted tool (M115 cannot tell): laser | spindle | fdm. The
 * person also declares a laser's laser_module_maximum_s_value (default 1.0; the driver refuses 2 or more).
 * opts: { tool, laserMaxS = 1, onRecord, onLog, onStatus, pollMs = 1000, timeoutMs = 20000 }
 */
export class SmoothieDriver extends GcodeDriver {
    /** The declared configuration, checked before any port opens. -> { tool, laserMaxS } */
    static config({ tool, laserMaxS } = {}) {
        const t = String(tool ?? '').trim().toLowerCase();
        if (!smoothie.TOOLS.includes(t))
            throw Error('declare the fitted tool: laser, spindle or fdm (Smoothie cannot report it)');
        return { tool: t, laserMaxS: smoothie.checkLaserMaxS(laserMaxS === undefined || laserMaxS === '' || laserMaxS === null ? 1 : Number(laserMaxS)) };
    }
    constructor(transport, opts = {}) {
        const { tool, laserMaxS } = SmoothieDriver.config(opts);
        super(transport, opts, { name: 'Smoothieware', verdict: smoothie.verdict, maxLine: smoothie.MAX_LINE, timeoutMs: 20000 });
        this.tool = tool;
        this.laserMaxS = laserMaxS;
        this.grblMode = null;
        this.caps = null;
        this.lastReportLine = null;
        this.lastStatus = 'connected';
        this.lastPoll = 0;
    }
    skip(line) { return !this.busy && line === this.lastReportLine; }
    reportOf(line) { return smoothie.parseReport(line); }
    observe(line) {
        const r = smoothie.parseReport(line);
        if (r) {
            this.lastReportLine = line;
            const s = smoothie.reportState(r);
            this.lastStatus = s.status;
            return this.emitState(s);
        }
        const caps = smoothie.parseCapabilities(line);
        if (caps) {
            this.caps = caps;
            if (typeof caps.grblMode === 'boolean')
                this.grblMode = caps.grblMode;
            return;
        }
        const t = this.tool === 'fdm' ? smoothie.parseTemps(line) : null;
        if (t)
            return this.emitState({ status: this.lastStatus, values: t });
        if (smoothie.isError(line) && this.busy && !this.link.pending)
            this.link.poison(`${line} during the program; physical state unknown`);
    }
    realtimeByte(s) {
        const R = smoothie.REALTIME;
        // `!`/`~` are out-of-band only in grbl_mode; elsewhere a bare `!` corrupts the next line.
        const ok = [R.status, R.halt, ...(this.grblMode === true ? [R.hold, R.resume] : [])];
        return ok.find(b => b === s || byteLabel(b) === s.toLowerCase()) ?? null;
    }
    tick() {
        if (this.link.closed)
            return;
        this.link.realtime(smoothie.REALTIME.status, { quiet: !this.busy });
        // A RepRap-mode build puts temperatures in the ? report; a grbl-mode build needs M105.
        if (this.tool === 'fdm' && this.grblMode !== false && !this.busy && !this.link.pending && !this.link.poisoned)
            this.link.request('M105', { quiet: true, timeoutMs: 5000 }).catch(() => { });
    }
    async duePoll() {
        if (this.tool !== 'fdm' || this.grblMode === false || Date.now() - this.lastPoll < 3000)
            return;
        this.lastPoll = Date.now();
        await this.link.request('M105', { timeoutMs: 10000 });
    }
    async identify() {
        await this.command(smoothie.IDENTIFY, 5000);
        if (!this.caps)
            throw safetyError('Smoothieware identity not established (no FIRMWARE_NAME:Smoothie… in the M115 reply)');
        this.identified = true;
        await this.readPlace();
        this.startPolling();
        this.onStatus(this.status, false);
        return this.caps.version ?? 'Smoothieware';
    }
    readsPlace(line) { return /^(?:\$H|M114)$/i.test(line); }
    /** The report's WPos has every offset the board holds in it. */
    async place() {
        await this.command(smoothie.SYNC, 60000);
        const r = await this.freshReport();
        return r?.state === 'Idle' && r.wpos ? { at: [r.wpos.x, r.wpos.y, r.wpos.z] } : null;
    }
    prepare(text) {
        const { lines, problems } = programLines(text, { maxLine: smoothie.MAX_LINE });
        problems.push(...smoothie.programProblems(lines, { tool: this.tool, laserMaxS: this.laserMaxS }));
        if (problems.length)
            throw safetyError(problems.join('; '));
        return lines;
    }
    beforeRun() { return this.requireIdle(); }
    lineTimeout(line) { return /^(\$H|G28|M109|M190)\b/i.test(line) ? 300000 : undefined; }
    async complete(lines) {
        await this.link.request(smoothie.SYNC, { timeoutMs: 60000 });
        await this.waitIdle();
        return { status: 'reported-idle', lines: lines.length, note: 'every line acknowledged, M400 returned and the board reports Idle; dimensional and process verification still required' };
    }
    /**
     * The safing action: 0x18 halts what is planned and flushes the receive buffer (spindle, laser and heaters stop
     * with it). Clearing the halt (M999) is the separate, explicit unlock.
     */
    async stop() {
        this.interrupt('halted');
        this.link.realtime(smoothie.REALTIME.halt);
        return { stopped: true, action: 'halt (0x18); clear it with unlock (M999) once the machine is safe' };
    }
    verbs() {
        const R = smoothie.REALTIME;
        const tool = (want, what) => { if (this.tool !== want)
            throw safetyError(`${what}: the declared tool is ${this.tool}`); };
        return {
            // The safing verb of a unit stop (drivers.js LINE_VERBS): 0x18 at once, past a line in flight, in either mode.
            stop: () => this.stop(),
            hold: ({ letGo }) => {
                if (this.busy)
                    this.paused = true;
                if (this.grblMode === true)
                    return this.realtime(R.hold);
                if (letGo)
                    return this.realtime(R.halt);
                return { sent: false, paused: this.busy, note: 'not in grbl_mode, so no ! is sent; no further lines are sent and moves already planned finish' };
            },
            resume: () => { this.paused = false; return this.grblMode === true ? this.realtime(R.resume) : { paused: false }; },
            status: () => this.realtime(R.status),
            reset: () => this.stop(),
            unlock: () => { this.idleOnly('clearing the halt'); return this.lines(smoothie.CLEAR_HALT); },
            home: () => { this.idleOnly('homing'); return this.lines(smoothie.HOME); },
            feedOverride: ({ value }) => this.lines(smoothie.feedOverrideLine(Number(value))),
            laser: ({ value }) => { tool('laser', 'laser power'); return this.lines(smoothie.laserScaleLine(Number(value))); },
            spindle: ({ value }) => { tool('spindle', 'spindle speed'); this.idleOnly('spindle speed'); return this.lines(smoothie.spindleLine(Number(value))); },
            temp: ({ target, value }) => { tool('fdm', 'temperature'); return this.lines(marlin.tempLine(target, Number(value))); }
        };
    }
}
/** A driver as a page/host session (packages/runtime/adapters/drivers/index.js). */
export function sessionOf(driver, closeTransport) {
    return {
        get status() { return driver.status; },
        get busy() { return driver.busy; },
        run: (program, opts) => driver.run(program, opts),
        stop: () => driver.stop(),
        send: record => driver.send(record),
        close: async () => { driver.dispose(); await closeTransport?.(); }
    };
}
