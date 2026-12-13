/**
 * One conversation with a line-oriented controller, shared by every G-code driver over serial and TCP (GRBL, FluidNC
 * and grblHAL, Marlin, Smoothieware) and by linuxcncrsh. It owns the part with the sharp edges:
 *
 * - One command in flight. The link refuses a second request while one is pending; it does not queue it. A forced
 *   line is the exception: it goes out at once beside what is pending, because the exchange in flight may be the
 *   silence the stop is about. Every line written and not answered stays in `flight`, oldest first, and an answer
 *   goes to the oldest exchange that claims it. A keyword finds its own; an `ok` is the oldest's, in the order the
 *   controller reads. An exchange the link gave up on still owes its answer, so that answer is never taken for the
 *   next line's. An owed answer that never comes leaves the next safing line unanswered: state unknown, the safe way.
 * - A command resolves when the controller acknowledges it and rejects on the controller's error; a keepalive
 *   (Marlin's `busy:`) extends its deadline. An acknowledgement never means the commanded state was reached.
 * - No acknowledgement in time: the link is poisoned. Its state is unknown, a `state: unknown` record says so, and
 *   the link sends no ordinary command until the person reconnects. The link retries nothing.
 * - Realtime bytes (GRBL `?` `!` `~` 0x18, override bytes) bypass the one-in-flight rule and are allowed even on a
 *   poisoned link: a feed hold that waited its turn behind the command it interrupts is useless.
 * - The transport going away is the same as a timeout, with the reason: state unknown, poisoned, closed.
 *
 * transport: { write(text) (latin1: one char is one byte), onLine(fn) -> off, onClose?(fn) -> off, close() }
 * Records go to onRecord as { src, kind, ... } without t/seq (the page's recorder numbers them).
 */
import { safetyError } from '../../domain/world/errors.js';
import { validLine, byteLabel } from '../../domain/world/protocols/gcode-lines.js';
export class LineLink {
    /**
     * verdict(line) -> 'ack' | 'error' | 'keepalive' | null for the command in flight (a request may pass its own).
     * skip(line) -> true to leave an unremarkable line out of the record (an unchanged idle status report).
     */
    constructor(transport, { verdict = () => null, skip = () => false, onRecord = () => { }, onLog = () => { }, terminator = '\n', maxLine = 80, timeoutMs = 10000 } = {}) {
        Object.assign(this, { transport, verdict, skip, onRecord, onLog, terminator, maxLine, timeoutMs });
        this.pending = null;
        this.flight = [];
        this.poisoned = null;
        this.closed = false;
        this.lastHeard = Date.now();
        this.listeners = new Set();
        this.redacted = new Map();
        this.offLine = transport.onLine(line => this.receive(line));
        this.offClose = transport.onClose?.(reason => this.lost(reason)) ?? (() => { });
    }
    record(r) {
        try {
            this.onRecord(r);
        }
        catch (e) {
            this.onLog('! not recorded: ' + e.message);
        }
    }
    /** Every inbound line, trimmed, after it is recorded; null when the link is lost. -> off */
    watch(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    receive(raw) {
        const line = String(raw).trim();
        if (!line)
            return;
        this.lastHeard = Date.now();
        let p = null, v = null;
        for (const x of this.flight) {
            v = x.match ? x.match(line) : this.verdict(line);
            if (v) {
                p = x;
                break;
            }
        }
        p ??= this.pending;
        // A quiet request (a status poll) records neither itself nor its direct answer. The link records the state it yields.
        const quiet = (p?.quiet && !p.abandoned && v === 'ack') || (v !== 'error' && this.skip(line));
        if (!quiet) {
            // Record the echo of a line sent with recordAs (a password) the same way as that line.
            const shown = this.redacted.get(line) ?? line;
            this.onLog('< ' + shown);
            this.record({ src: 'device', kind: 'reply', text: shown });
        }
        for (const f of [...this.listeners])
            f(line);
        if (!p || !this.flight.includes(p))
            return;
        if (p.abandoned) {
            if (v === 'ack' || v === 'error')
                this.flight = this.flight.filter(x => x !== p);
            return;
        }
        if (v === 'keepalive')
            return p.arm();
        if (v === 'error')
            return this.settle(p, safetyError(line));
        p.lines.push(line);
        if (v === 'ack')
            this.settle(p, null);
    }
    /** End an exchange for its caller. unanswered: it stays in flight, because the controller may still answer it. */
    settle(p, error, unanswered = false) {
        if (unanswered)
            p.abandoned = true;
        else
            this.flight = this.flight.filter(x => x !== p);
        if (this.pending === p)
            this.pending = null;
        clearTimeout(p.timer);
        if (error)
            p.reject(error);
        else
            p.resolve(p.lines);
    }
    /**
     * Send one line and wait for its acknowledgement. -> Promise<lines received while it was in flight>.
     * force: send at once, past what is pending and even on a poisoned link (safing lines only: heaters off, abort,
     * pause, E-stop). A forced line never takes the one slot, so ordinary traffic goes on around it. quiet: a poll, not recorded.
     * recordAs: what the record says instead of the line (a password is never written to a stream).
     */
    request(line, { timeoutMs = this.timeoutMs, match, force = false, quiet = false, recordAs } = {}) {
        if (this.closed)
            return Promise.reject(safetyError(`not connected (${this.closedReason ?? 'closed'}); physical state unknown`));
        if (this.poisoned && !force)
            return Promise.reject(safetyError(`${this.poisoned}; reconnect and reconcile first`));
        if (this.pending && !force)
            return Promise.reject(safetyError(`command already pending (${this.pending.line})`));
        if (!validLine(line, this.maxLine))
            return Promise.reject(safetyError(`invalid line for this controller: ${JSON.stringify(String(line).slice(0, 40))}`));
        return new Promise((resolve, reject) => {
            const p = { line, lines: [], resolve, reject, match, quiet, timer: null };
            p.arm = () => {
                clearTimeout(p.timer);
                p.timer = setTimeout(() => {
                    const reason = `ack timeout: no answer to "${recordAs ?? line}" within ${timeoutMs} ms; physical state unknown`;
                    this.poison(reason);
                    if (!p.abandoned)
                        this.settle(p, safetyError(reason), true);
                }, timeoutMs);
            };
            this.flight.push(p);
            if (!force)
                this.pending = p;
            if (recordAs !== undefined)
                this.redacted.set(line, recordAs);
            p.arm();
            if (!quiet) {
                this.onLog('> ' + (recordAs ?? line));
                this.record({ src: 'operator', kind: 'command', line: recordAs ?? line });
            }
            this.write(line + this.terminator);
        });
    }
    /**
     * Write realtime bytes now, past anything pending, even when poisoned. quiet: an idle status poll, not recorded.
     * label: what the record says instead of the bytes (a whole line written past the line in flight).
     */
    realtime(bytes, { quiet = false, label: named } = {}) {
        if (this.closed)
            throw safetyError(`not connected (${this.closedReason ?? 'closed'}); physical state unknown`);
        if (!quiet) {
            const label = named ?? [...bytes].map(byteLabel).join(' ');
            this.onLog('> ' + label);
            this.record({ src: 'operator', kind: 'command', line: label, realtime: true });
        }
        this.write(bytes);
    }
    write(text) {
        try {
            const r = this.transport.write(text);
            if (r && typeof r.catch === 'function')
                r.catch(e => this.lost(`write failed: ${e?.message ?? e}`));
        }
        catch (e) {
            this.lost(`write failed: ${e?.message ?? e}`);
        }
    }
    /** Mark the physical state unknown: record it once, fail what is in flight, refuse ordinary commands from now on. */
    poison(reason) {
        if (!this.poisoned) {
            this.poisoned = reason;
            this.onLog('! ' + reason);
            this.record({ src: 'device', kind: 'state', status: 'unknown' });
        }
        if (this.pending)
            this.settle(this.pending, safetyError(reason), true);
    }
    /** Nothing more can come: every exchange still waiting fails, forced lines too. */
    failFlight(reason) {
        for (const p of this.flight.filter(x => !x.abandoned))
            this.settle(p, safetyError(reason), true);
        this.flight = [];
    }
    /** The transport went away (or stopped answering). No reconnect: the next connection is the person's. */
    lost(reason) {
        if (this.closed)
            return;
        this.closed = true;
        this.closedReason = `connection lost: ${reason}`;
        this.poison(`connection lost (${reason}); physical state unknown`);
        this.failFlight(`connection lost (${reason}); physical state unknown`);
        for (const f of [...this.listeners])
            f(null);
    }
    /** Detach from the transport. Whatever was pending is unknown. */
    dispose(reason = 'disconnected') {
        this.offLine?.();
        this.offClose?.();
        this.failFlight(`${reason}; physical state unknown`);
        this.closed = true;
        this.closedReason ??= reason;
    }
}
