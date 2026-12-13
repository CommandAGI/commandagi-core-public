/**
 * LinuxCNC 2.9 through linuxcncrsh (TCP 5007), over the shared LineLink. Grammar in world/protocols/linuxcnc.js.
 *
 * - connect: `hello` → `set verbose on` → `set echo off` → `set enable` (passwords are never recorded).
 * - run: refuses unless the remote shell says E-stop off, machine on, program idle and no pending error; writes the
 *   program into the configured program directory (the protocol has no upload verb), then `set mode auto` →
 *   `set open <path>` → `set run 0`, and polls. Done is `RUNNING` (or `PAUSED`) seen, then `IDLE` with no error —
 *   never idle alone.
 * - stop: `set abort`. Pause/resume are `set pause` / `set resume`.
 * - `set abort`, `set pause` and `set estop on` skip the one-exchange lock and go out at once, once each, beside a `get`
 *   that may never be answered. Their replies name their setting, so the two exchanges cannot be confused. A poisoned
 *   link keeps its socket and the machine may move, so they go out there too. Every other line waits for a reconnect.
 *   A closed link sends nothing.
 * - never `set estop off` or `set machine on`; a person makes the machine ready at the machine.
 * - status polls are quiet: the driver does not record the `get` lines. It records the state they add up to (when
 *   it changes), and it records an operator error as the reply it is.
 *
 * - place: on a channel with declared limits, `get rel_act_pos` is the read of the work offsets: its answer says `place`
 *   (admission.js lineReach), null when it failed. A home does not read: `set home` answers before the joints have
 *   moved, and what it found then is no place. Open reads, so the stream says what the session found.
 *
 * opts: { channel, password = 'EMC', enablePassword = 'EMCTOO', writeProgram(name, text) -> path, onRecord, onLog, onStatus,
 *         pollMs = 1000, timeoutMs = 10000 }
 */
import { safetyError, asSafety } from '../../domain/world/errors.js';
import * as rsh from '../../domain/world/protocols/linuxcnc.js';
import { LineLink } from './line-link.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
export class LinuxCncDriver {
    constructor(transport, opts = {}) {
        this.opts = opts;
        this.channel = opts.channel ?? null;
        this.transport = transport;
        this.log = opts.onLog ?? (() => { });
        this.onStatus = opts.onStatus ?? (() => { });
        this.pollMs = opts.pollMs ?? 1000;
        this.busy = false;
        this.connected = false;
        this.state = {};
        this.lastStateKey = null;
        this.lock = Promise.resolve();
        this.link = new LineLink(transport, { terminator: '\r\n', maxLine: 255, timeoutMs: opts.timeoutMs ?? 10000, onRecord: opts.onRecord ?? (() => { }), onLog: this.log });
        this.link.watch(line => { if (line === null)
            this.onStatus(this.status, this.busy); });
    }
    get status() {
        if (this.link.closed)
            return 'disconnected · state unknown';
        if (this.link.poisoned)
            return 'state unknown · reconnect';
        if (this.busy)
            return 'running';
        return this.connected ? `LinuxCNC · ${rsh.stateRecord(this.state).status}` : 'connected';
    }
    setBusy(b) { this.busy = b; this.onStatus(this.status, b); }
    /** One exchange at a time: replies carry no request id. */
    exclusive(fn) {
        const run = this.lock.then(fn, fn);
        this.lock = run.catch(() => { });
        return run;
    }
    /** A forced line does not take its turn: what holds the lock may be the silence it is sent to stop. */
    exchange(line, opts) {
        const request = () => this.link.request(line, opts);
        return opts.force ? request() : this.exclusive(request);
    }
    set(name, value, opts = {}) {
        const line = value === undefined ? `set ${name}` : `set ${name} ${value}`;
        return this.exchange(line, { match: rsh.matchSet(name), ...opts });
    }
    async connect() {
        const pw = this.opts.password ?? 'EMC', enable = this.opts.enablePassword ?? 'EMCTOO';
        if (!/^\S+$/.test(enable))
            throw Error('the linuxcncrsh enable password must be one word');
        await this.link.request(rsh.helloLine(pw), { match: rsh.matchHello, recordAs: 'hello ******** commandagi 1.0' });
        // verbose first: a successful set is silent without it, and `set verbose on` acknowledges itself.
        await this.link.request('set verbose on', { match: rsh.matchSet('verbose') });
        await this.link.request('set echo off', { match: rsh.matchSet('echo') });
        await this.link.request(`set enable ${enable}`, { match: rsh.matchSet('enable'), recordAs: 'set enable ********' });
        this.connected = true;
        await this.poll();
        await this.readPlace();
        this.schedule();
        return 'LinuxCNC (linuxcncrsh)';
    }
    schedule() {
        clearTimeout(this.timer);
        if (this.pollMs > 0 && !this.link.closed)
            this.timer = setTimeout(() => { void this.poll().catch(() => { }).finally(() => this.schedule()); }, this.pollMs);
        this.timer?.unref?.();
    }
    /** The place of the tool, or null: a read that fails leaves it unknown, and fails nothing else. */
    async readPlace() {
        if (!this.channel?.programLimits?.length || this.busy)
            return null;
        const get = name => this.exchange(`get ${name}`, { match: rsh.matchGet(name) }).then(ls => ls.at(-1));
        try {
            return rsh.placeOf(await get('rel_act_pos'), await get('program_codes'));
        }
        catch (e) {
            this.log(`! work offset not read (${e.message})`);
            return null;
        }
    }
    /** One snapshot of every polled field; concurrent callers share it. A timed-out get poisons the link and throws. */
    poll() {
        this.polling ??= this.exclusive(async () => {
            const replies = {};
            for (const k of rsh.POLL) {
                if (this.link.closed || this.link.poisoned)
                    throw safetyError(this.link.poisoned ?? 'connection lost; physical state unknown');
                replies[k] = await this.link.request(`get ${k}`, { match: rsh.matchGet(k), quiet: true }).then(ls => ls.at(-1), e => {
                    if (this.link.poisoned)
                        throw e;
                    return null;
                });
            }
            const s = rsh.readState(replies, { rotary: this.opts.rotary });
            if (s.error) {
                this.link.record({ src: 'device', kind: 'reply', text: replies.error });
                this.log('< ' + replies.error);
            }
            this.state = s;
            const fields = rsh.stateRecord(s), key = JSON.stringify(fields);
            if (this.busy || key !== this.lastStateKey) {
                this.lastStateKey = key;
                this.link.record({ src: 'device', kind: 'state', ...fields });
                this.onStatus(this.status, this.busy);
            }
            return s;
        }).finally(() => { this.polling = null; });
        return this.polling;
    }
    confirm(opts) {
        if (!opts.confirmed || !opts.unitKey || opts.unitKey !== opts.confirmedUnitKey)
            throw safetyError('confirm the exact target, file and setup before physical execution');
    }
    async run(program, opts = {}) {
        this.confirm(opts);
        if (typeof program !== 'string' || !program.trim())
            throw safetyError('the program is empty');
        if (!this.opts.writeProgram)
            throw safetyError('no program directory is configured; linuxcncrsh has no upload verb');
        if (!this.connected)
            throw safetyError('not connected to linuxcncrsh');
        if (this.busy)
            throw safetyError('device busy');
        if (this.link.closed || this.link.poisoned)
            throw safetyError(`${this.link.poisoned ?? 'not connected'}; reconnect and reconcile first`);
        this.abort = new AbortController();
        const onAbort = () => this.abort.abort();
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        this.setBusy(true);
        let started = false;
        try {
            const s = await this.poll();
            if (s.estop !== false)
                throw safetyError(s.estop ? 'E-stop is engaged; clear it at the machine' : 'E-stop state not reported; refusing to start');
            if (s.machine !== true)
                throw safetyError('the machine is off (or in E-stop reset); switch it on at the machine');
            if (s.program !== 'idle')
                throw safetyError(`the program state is ${s.program ?? 'not reported'}, not idle; refusing to start`);
            if (s.error)
                throw safetyError(`LinuxCNC reports: ${s.error}`);
            const path = await this.opts.writeProgram(rsh.programName(new Date().toISOString()), program.endsWith('\n') ? program : program + '\n');
            if (/\s/.test(path))
                throw safetyError('the program path contains whitespace, which set open cannot take');
            // A NAK here means nothing started: a refusal, not an unknown state.
            for (const [name, value] of [['mode', 'auto'], ['open', path], ['run', '0']]) {
                if (this.abort.signal.aborted)
                    throw safetyError('interrupted before the program started; nothing was run');
                await this.set(name, value).catch(e => { throw this.link.poisoned ? e : safetyError(`LinuxCNC refused set ${name}: ${e.message}`); });
            }
            started = true;
            const total = program.split(/\r?\n/).filter(l => l.trim()).length;
            let seen = false;
            for (;;) {
                if (this.abort.signal.aborted)
                    throw safetyError(`${this.abortReason ?? 'interrupted'}; physical state unknown`);
                await sleep(Math.max(20, this.pollMs));
                const now = await this.poll();
                if (now.estop)
                    throw safetyError('E-stop engaged during the program; physical state unknown');
                if (now.machine === false)
                    throw safetyError('the machine switched off during the program; physical state unknown');
                if (now.error)
                    throw safetyError(`LinuxCNC error during the program: ${now.error}; physical state unknown`);
                if (now.program === 'running' || now.program === 'paused') {
                    seen = true;
                    if (now.line && total)
                        opts.onProgress?.(Math.min(1, now.line / total));
                }
                else if (now.program === 'idle')
                    return seen
                        ? { status: 'reported-idle', note: 'LinuxCNC reported the program running, then idle with no error; dimensional and process verification still required' }
                        : { status: 'unknown', note: 'the program was idle at the first poll; LinuxCNC never reported it running, so completion is not established' };
            }
        }
        catch (e) {
            if (started && !this.link.poisoned)
                this.link.poison(`program interrupted (${e.message})`);
            throw asSafety(e);
        }
        finally {
            opts.signal?.removeEventListener('abort', onAbort);
            this.setBusy(false);
        }
    }
    /** The safing action: `set abort`, sent once even on a link whose state is unknown. */
    async stop() {
        this.abortReason = 'aborted';
        this.abort?.abort();
        if (this.link.closed)
            throw safetyError('not connected; abort it at the machine');
        await this.set('abort', undefined, { force: true });
        return { stopped: true, action: 'set abort' };
    }
    /** A person's get/set line (never the handshake, never E-stop off or machine on), or hold/resume/feedOverride/home/estop. */
    async send(record = {}) {
        const verbs = {
            hold: () => ['set pause'], resume: () => ['set resume'], estop: () => ['set estop on'],
            feedOverride: ({ value }) => { const v = Math.round(Number(value)); if (!Number.isFinite(v) || v < 0)
                throw Error('feed override is a percentage'); return [`set feed_override ${v}`]; },
            home: () => ['set mode manual', 'set home -1']
        };
        let lines;
        if (record.verb) {
            if (!verbs[record.verb])
                throw Error(`LinuxCNC has no ${record.verb} verb`);
            lines = verbs[record.verb](record);
        }
        else
            lines = [String(record.line ?? '').trim()];
        const replies = [];
        for (const line of lines) {
            const problem = rsh.sendProblem(line);
            if (problem)
                throw safetyError(problem);
            const [verb, name] = line.split(/\s+/);
            if (this.busy && verb === 'set' && !['pause', 'resume', 'abort', 'feed_override', 'estop', 'machine'].includes(name.toLowerCase()))
                throw safetyError(`a program is running; set ${name} waits until it ends`);
            if (/^set machine on/i.test(line))
                throw safetyError('commandagi never powers a machine on');
            const match = verb.toLowerCase() === 'get' ? rsh.matchGet(name) : rsh.matchSet(name);
            replies.push(...await this.exchange(line, { match, force: rsh.isSafingLine(line) }));
        }
        return { sent: lines, replies, ...(lines.some(l => /^get\s+rel_act_pos$/i.test(l)) && this.channel?.programLimits?.length ? { place: await this.readPlace() } : {}) };
    }
    dispose() {
        clearTimeout(this.timer);
        this.abortReason = 'disconnected';
        this.abort?.abort();
        this.link.dispose('disconnected');
    }
}
