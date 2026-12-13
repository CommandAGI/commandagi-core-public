/**
 * Host driver `scpi-tcp`: a SCPI instrument over a raw LAN socket (RIGOL DP832 / DS1054Z on 5555, Siglent SDG1032X on
 * 5025). Format `scpi`; grammar and ratings in packages/domain/world/protocols/scpi.js.
 *
 * - `*IDN?` is the identify step; a reply that is not an identity refuses the open.
 * - A record `{ text }` (or `{ verb: 'scpi', text }`) is one line; any other verb is refused, whatever line it holds. A query needs no arming and is answered by one reply
 *   record; any other line changes the instrument and needs the session armed (./arming.mjs). Every line is recorded
 *   as a command before it is sent, and sent once.
 * - On a supply the set points are checked against the output's rating before anything goes out (`channel.limits.outputs`
 *   replaces the model's ratings), and a changing line the grammar does not read is refused. One command per line: a ";"
 *   would hide a second command from the check.
 * - The output a bare VOLT, CURR or APPL addresses is read from the supply before each such line (`INST?`, then its queue
 *   read), because a button on the panel moves it without a word to this session. The line is judged against that answer,
 *   and a supply that does not name its output refuses it. Nothing is remembered between lines. A safing line and stop
 *   do not wait for the read, and a stop during it cancels the line.
 * - A written line is an ack from the socket. What the instrument did with it is its own error queue (`SYST:ERR?`), read
 *   after every changing line and after stop: each error it holds is recorded (`event: 'error'`) and the send answers
 *   `status: 'error'` rather than `sent`. Models without the queue (or `config.errorQueue: false`) skip the read.
 * - stop() is never gated: the model's `OUTP … OFF` on every output, then disarm. `OUTP OFF` is allowed while disarmed.
 * - One query in flight. No answer in time, an answer nobody asked for or a closed socket loses the link: the state is
 *   unknown, nothing reconnects or resends, and an output's state is unknown until it is read again.
 */
import { connectLines } from './tcp.mjs';
import { createArming } from './arming.mjs';
import { networkIdentity, askLine } from './identity.mjs';
import { PORT, RATINGS, SAFING, ERROR_QUERY, ERROR_QUEUE_MODELS, SELECTED_QUERY, parseIdn, parseErrorQueue, parseSelected, checkLine, isQuery, isSafing, namesNoOutput, checkSupply } from '../../../domain/world/protocols/scpi.js';
/** Its address's MAC and what `*IDN?` says, on a connection of its own. `*IDN?` only reads. */
export async function identity({ config = {} }) {
    const host = String(config.host ?? '').trim(), port = Number(config.port || PORT);
    const [idn, machine] = await Promise.all([connectLines({ host, port, connectTimeoutMs: 2000 }).then(t => askLine(t, '*IDN?', l => !!l.trim())).then(parseIdn).catch(() => null), networkIdentity(port)({ config }).catch(() => null)]);
    return { ...machine, ...(idn?.serial && idn.serial !== '0' ? { serial: idn.serial } : {}), firmware: idn?.text };
}

const refuse = (message, extra) => Object.assign(Error(message), extra);

export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? PORT : Number(config.port);
    if (!host)
        throw Error('the instrument address is required');
    const timeoutMs = config.timeoutMs ?? 3000;
    const transport = await connectLines({ host, port });
    let pending = null, chain = Promise.resolve(), lost = null, closed = false, stops = 0;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'instrument', minGapMs: 0, perMinute: Infinity });
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        pending?.reject(refuse(`link lost: ${reason}; what the instrument did is unknown`, { status: 502 }));
        pending = null;
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        transport.close();
    }
    transport.onLine(line => {
        if (!pending)
            return lose(`an answer nobody asked for: "${line.slice(0, 80)}"`);
        const p = pending;
        pending = null;
        clearTimeout(p.timer);
        p.resolve(line.replace(/\r$/, ''));
    });
    transport.onClose(lose);
    const write = line => {
        if (lost)
            throw refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 });
        transport.write(`${line}\n`);
    };
    /**
     * One query, one reply, strictly in order. No answer in time loses the link, except with `mayStaySilent`: a query a
     * model may not have, where it answers null. A reply later than that arrives unasked, which loses the link.
     */
    function query(line, { mayStaySilent = false } = {}) {
        const run = () => new Promise((resolve, reject) => {
            if (lost)
                return reject(refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 }));
            const timer = setTimeout(() => {
                if (!mayStaySilent)
                    return lose(`no answer to "${line}" within ${timeoutMs} ms`);
                pending = null;
                resolve(null);
            }, timeoutMs);
            timer.unref?.();
            pending = { resolve, reject, timer };
            try {
                transport.write(`${line}\n`);
            }
            catch (e) {
                clearTimeout(timer);
                pending = null;
                reject(e);
            }
        });
        const p = chain.then(run, run);
        chain = p.catch(() => { });
        return p;
    }
    let identity;
    try {
        identity = parseIdn(await query('*IDN?'));
    }
    catch (e) {
        closed = true;
        transport.close();
        throw Error(`not a SCPI instrument at ${host}:${port}: ${e.message}`);
    }
    onLog(`identified: ${identity.text} · disarmed`);
    onRecord({ src: 'device', kind: 'state', status: 'connected', identity: identity.text });
    const ratings = channel.limits?.outputs ?? RATINGS[identity.model];
    const safing = SAFING[identity.model] ?? ['OUTP OFF'];
    const strip = record => { const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = record; return rest; };
    const errorsChecked = config.errorQueue === true || (config.errorQueue !== false && ERROR_QUEUE_MODELS.includes(identity.model));
    if (!errorsChecked)
        onLog('no error-queue read: this model is not known to answer SYST:ERR? (set errorQueue to read it anyway)');
    /**
     * Read the instrument's error queue to empty, recording each entry: a written line is only an ack from the socket.
     * `after` names the line the errors are attributed to, or 'session open' for what stood in the queue before it.
     */
    let errorsQueueOff = null;
    async function drainErrors(after) {
        const errors = [];
        for (let i = 0; i < 8; i++) {
            onRecord({ src: 'operator', kind: 'command', text: ERROR_QUERY, check: 'error-queue', after });
            const raw = await query(ERROR_QUERY);
            let entry;
            try {
                entry = parseErrorQueue(raw);
            }
            catch (e) {
                // An instrument that does not speak the queue would answer here forever: say so, report the reply, and read no more.
                errorsQueueOff = e.message;
                onLog(`! ${e.message}; no more error-queue reads this session`);
                onRecord({ src: 'device', kind: 'event', event: 'error', text: String(raw).slice(0, 200), after });
                errors.push({ code: null, message: String(raw) });
                return errors;
            }
            if (!entry)
                return errors;
            errors.push(entry);
            onRecord({ src: 'device', kind: 'event', event: 'error', text: `${entry.code},"${entry.message}"`, after });
            onLog(`! instrument error after ${after}: ${entry.code} "${entry.message}"`);
        }
        return errors;
    }
    const readErrors = async after => (errorsChecked && !errorsQueueOff ? drainErrors(after) : []);
    const errorNote = errors => `the instrument reported ${errors.map(e => `${e.code === null ? '' : e.code + ' '}${e.message}`.trim()).join('; ')}`;
    // What stood in the queue before this session is not this session's ack: record it against the open, then go on.
    const openErrors = await readErrors('session open');
    if (openErrors.length)
        onLog(`the instrument held ${openErrors.length} error(s) before this session: ${errorNote(openErrors)}`);
    /** The output the supply says is selected, or null when it says nothing a check can use. */
    async function readSelected() {
        onRecord({ src: 'operator', kind: 'command', text: SELECTED_QUERY, check: 'selected-output' });
        const reply = await query(SELECTED_QUERY, { mayStaySilent: true });
        if (reply !== null)
            onRecord({ src: 'device', kind: 'reply', text: reply });
        const errors = await readErrors(SELECTED_QUERY);
        const selected = errors.length ? null : parseSelected(reply);
        if (!selected)
            onLog(`the selected output is not known (${SELECTED_QUERY} did not name one): a bare VOLT, CURR or APPL is refused`);
        return selected;
    }
    /** Runs in the gate, so no other changing line moves the selection between the read and the write. */
    async function checkBare(line) {
        const stopsBefore = stops;
        const selected = await readSelected();
        // The read takes a round trip, and arming again after a stop does not bring back a line sent before it.
        if (stops !== stopsBefore || !gate.armed)
            throw refuse(`"${line}" was stopped while the selected output was read: not sent`, { status: 422, safety: true });
        try {
            checkSupply(line, ratings, selected);
        }
        catch (e) {
            throw refuse(e.message, { status: 422, safety: true });
        }
    }
    const session = {
        get status() { return lost ? 'link lost · state unknown' : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        identity,
        async send(record) {
            if (record?.verb === 'arm')
                return gate.arm(record);
            if (record?.verb === 'disarm' || record?.verb === 'stop')
                return session.stop();
            // `verb` never selects a line: a verb this driver does not read must not reach the socket as `text`.
            if (record?.verb !== undefined && record.verb !== 'scpi')
                throw refuse(`${String(record.verb).slice(0, 40)} is not a command of this channel (scpi, arm, disarm, stop): nothing was sent`, { status: 422, safety: true });
            let line, bare = false;
            try {
                line = checkLine(record?.text ?? record?.line);
                if (!isQuery(line) && !isSafing(line) && ratings) {
                    bare = namesNoOutput(line);
                    if (!bare)
                        checkSupply(line, ratings);
                }
            }
            catch (e) {
                throw refuse(e.message, { status: 422, safety: true });
            }
            if (isQuery(line)) {
                onRecord({ src: 'operator', kind: 'command', ...strip(record), text: line });
                const reply = await query(line);
                onRecord({ src: 'device', kind: 'reply', text: reply });
                return { status: 'answered', reply };
            }
            const go = async () => {
                if (bare)
                    await checkBare(line);
                onRecord({ src: 'operator', kind: 'command', ...strip(record), text: line });
                write(line);
                onRecord({ src: 'device', kind: 'ack', text: line });
                const errors = await readErrors(line);
                return errors.length
                    ? { status: 'error', note: `${errorNote(errors)} — the line was sent, so the instrument is in whatever state it made`, errors: errors.map(e => e.code === null ? e.message : `${e.code} ${e.message}`) }
                    : { status: 'sent', note: errorsChecked ? 'written to the socket; the instrument reports no error' : 'written to the socket; the instrument\'s state is its own reply to a query' };
            };
            return isSafing(line) ? go() : gate.act(go);
        },
        /** The safing action: never gated, sent once. */
        async stop() {
            onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            stops++;
            gate.disarm('stop');
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); the outputs' state is unknown — use the instrument's own switch` };
            for (const line of safing) {
                write(line);
                onRecord({ src: 'device', kind: 'ack', text: line });
            }
            // A safing action never throws: if the queue read loses the link, the writes above still went, and the
            // records say the state is unknown.
            const errors = await readErrors('stop').catch(() => null);
            if (errors === null)
                return { stopped: true, note: 'the switch-off lines were written; the link was lost before their error queue could be read, so the outputs\' state is unknown' };
            return errors.length ? { stopped: true, errors: errors.map(e => e.code === null ? e.message : `${e.code} ${e.message}`), note: errorNote(errors) } : { stopped: true };
        },
        async close() {
            closed = true;
            gate.close();
            transport.close();
        }
    };
    return session;
}
