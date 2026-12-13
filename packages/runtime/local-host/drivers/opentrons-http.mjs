/**
 * Host driver `opentrons-http`: an Opentrons Flex through its robot-server HTTP API (port 31950, the `Opentrons-Version`
 * header on every request). Format `opentrons-run`; what is asked and read, and the sources, are
 * packages/domain/world/protocols/opentrons.js.
 *
 * - The open reads GET /health: a body that is not robot-server's, or a robot that is not a Flex (`robot_model`
 *   "OT-3 Standard"), refuses it. It then reads GET /runs for the run that is current, if any (another client may have
 *   made it). The session opens disarmed.
 * - `run(program)` takes a Python protocol (the Flex exports of world/bio.js are one). It needs the session armed and
 *   the exact unit confirmed, and a robot with no run that has not ended. It uploads the protocol, creates a run of it
 *   and plays it: three requests, each recorded before it is sent, sent once, and its answer recorded. A refusal stops
 *   there and says what was done; nothing is retried.
 * - `resume` (play) needs arming. `pause` and `stop` are safing: never gated, recorded first, sent to the robot's current
 *   run (read fresh from GET /runs, so a run another client started is stopped too); `stop` disarms. With no run that has
 *   not ended, they send nothing and say so.
 * - The run's status is polled (GET /runs/{id}, else GET /runs) every `pollMs`; a state record is written when it
 *   changes. An answer is only the server's receipt: where the robot is comes from that status.
 * - A poll with no answer is a lost link: `state: unknown`, the session disarms, and every command but the safing ones is
 *   refused until a poll answers again (then the state is recorded again). Nothing is resent.
 */
import * as ot from '../../../domain/world/protocols/opentrons.js';
import { baseUrl, httpClient } from './print-job.mjs';
import { createArming } from './arming.mjs';
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 422, ...extra });
export async function open({ unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { } }) {
    const base = baseUrl(config, ot.PORT);
    const request = httpClient(base, { timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 10000, headers: ot.headers });
    const json = (method, path, body) => request(method, path, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const pollMs = config.pollMs === undefined ? 2000 : Number(config.pollMs);
    let health;
    try {
        const res = await request('GET', '/health');
        if (res.status !== 200)
            throw Error(`/health answered ${res.status}: ${ot.errorText(res.json, res.status)}`);
        health = ot.parseHealth(res.json);
        health.served = res.headers.get(ot.VERSION_HEADER);
    }
    catch (e) {
        throw Error(`no Opentrons robot-server at ${base}: ${e.message}`);
    }
    if (health.model !== ot.FLEX)
        throw Error(`${health.name} is an ${health.model}; this driver is the Flex's (${ot.FLEX}): nothing was sent`);
    let run = null, unknown = false, closed = false, lastKey = null, polling = null, busy = false;
    const statusOf = () => unknown ? 'link lost · state unknown' : `${gate.status} · ${run && !ot.ENDED.includes(run.status) ? `run ${run.status}` : 'no run'}`;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: () => onStatus(statusOf(), busy), idleMs: config.idleMs, label: 'robot', minGapMs: 0, perMinute: Infinity });
    const say = () => onStatus(statusOf(), busy);
    function emit() {
        const state = { src: 'device', kind: 'state', status: run ? run.status : 'idle', run: run?.id ?? null, ...(run?.errors?.length ? { errors: run.errors } : {}) };
        const key = JSON.stringify(state);
        if (key !== lastKey)
            onRecord(state);
        lastKey = key;
        say();
    }
    /** What the robot runs now: its current run, else none (a run that ended stays named until another is current). */
    async function read() {
        const res = run && !ot.ENDED.includes(run.status) ? await request('GET', `/runs/${encodeURIComponent(run.id)}`) : await request('GET', '/runs');
        // A run deleted on the robot (its own app may delete one) is no run: the next read asks for the current one.
        if (res.status === 404 && run) {
            run = null;
            return read();
        }
        if (res.status !== 200)
            throw Object.assign(Error(`${res.status}: ${ot.errorText(res.json, res.status)}`), { status: 502, network: res.status >= 500 });
        run = Array.isArray(res.json?.data) ? ot.currentRun(res.json) ?? run : ot.parseRun(res.json?.data);
    }
    const pollOnce = () => polling ??= (async () => {
        await null;
        try {
            await read();
            if (closed)
                return;
            if (unknown) {
                unknown = false;
                onLog('the robot answers again: state recorded; nothing was resent');
                onLink('back');
            }
            emit();
        }
        catch (e) {
            if (closed || unknown)
                return;
            unknown = true;
            gate.disarm(`link lost (${e.message})`);
            lastKey = null;
            onRecord({ src: 'device', kind: 'state', status: 'unknown' });
            onLog(`! ${e.message}; the robot's state is unknown (nothing is resent)`);
            onLink('lost');
            say();
        }
        finally {
            polling = null;
        }
    })();
    const refresh = async () => { await polling; await pollOnce(); };
    await read();
    onLog(`identified: ${health.name} (${health.model}, robot-server ${health.apiVersion}, serial ${health.serial ?? 'not given'}; HTTP API ${health.served ?? '?'}) · disarmed`);
    onRecord({ src: 'device', kind: 'state', status: 'connected', identity: `${health.name} ${health.model} robot-server ${health.apiVersion}`, serial: health.serial, protocolApi: health.protocolApi, run: run?.id ?? null });
    emit();
    const timer = pollMs > 0 ? setInterval(() => { void pollOnce(); }, pollMs) : null;
    timer?.unref?.();
    /** One request, recorded before it is sent and answered by a reply record. → the response; throws when it is not `expect`. */
    async function call(record, method, path, body, expect) {
        onRecord({ src: 'operator', kind: 'command', ...record, method, path });
        let res;
        try {
            res = body instanceof FormData ? await request(method, path, { body }) : await json(method, path, body);
        }
        catch (e) {
            onRecord({ src: 'device', kind: 'reply', method, path, text: e.message });
            throw refuse(`${e.message}: what the robot did is unknown`, { status: 502 });
        }
        const text = expect.includes(res.status) ? `${res.status}` : `${res.status} ${ot.errorText(res.json, res.status)}`;
        onRecord({ src: 'device', kind: 'reply', method, path, http: res.status, text });
        if (!expect.includes(res.status))
            throw refuse(`${method} ${path} refused: ${text}`, { status: res.status === 409 ? 409 : 502 });
        return res;
    }
    /** The run a safing action goes to, read fresh: the robot's current run that has not ended, or null. */
    async function liveRun() {
        await refresh();
        if (unknown)
            throw refuse('the robot does not answer', { status: 502 });
        return run && !ot.ENDED.includes(run.status) ? run : null;
    }
    async function safing(actionType, record) {
        onRecord({ src: 'operator', kind: 'command', verb: record.verb });
        if (actionType === 'stop')
            gate.disarm('stop');
        let live;
        try {
            live = await liveRun();
        }
        catch (e) {
            return { stopped: false, reason: `${e.message}; its state is unknown: use the Flex's touchscreen or its emergency stop pendant` };
        }
        if (!live || (actionType === 'pause' && live.status !== 'running'))
            return { stopped: true, note: live ? `the run is ${live.status}: nothing to pause, nothing sent` : 'no run that has not ended: nothing sent' };
        try {
            await call({ verb: record.verb, run: live.id }, 'POST', `/runs/${encodeURIComponent(live.id)}/actions`, ot.action(actionType), [201]);
        }
        catch (e) {
            await refresh();
            return { stopped: false, reason: `${e.message}; use the Flex's touchscreen or its emergency stop pendant` };
        }
        await refresh();
        return { stopped: true, run: live.id, status: `${actionType} accepted · the run is ${run?.status ?? 'unknown'}` };
    }
    const session = {
        get status() { return statusOf(); },
        get busy() { return busy; },
        get armed() { return gate.armed; },
        identity: health,
        /** Upload a Python protocol, create a run of it and play it: armed, confirmed for this exact unit, no run going on. */
        async run(program, { confirmed, unitKey, confirmedUnitKey, name } = {}) {
            if (confirmed !== true || !unitKey || unitKey !== confirmedUnitKey)
                throw refuse('confirm the exact target unit before starting a run on the robot', { safety: true });
            if (typeof program !== 'string' || !program.trim())
                throw refuse('the protocol is empty');
            return gate.act(async () => {
                await refresh();
                if (unknown)
                    throw refuse('the robot does not answer: its state is unknown', { status: 502 });
                if (run && !ot.ENDED.includes(run.status))
                    throw refuse(`run ${run.id} is ${run.status} on the robot: stop it or let it end first; nothing was sent`, { status: 409 });
                busy = true;
                say();
                try {
                    const file = ot.protocolFile(name ?? unit.uid);
                    const form = new FormData();
                    form.append('files', new Blob([program], { type: 'text/x-python' }), file);
                    const up = await call({ verb: 'run', step: 'upload', file, bytes: new TextEncoder().encode(program).length }, 'POST', '/protocols', form, [200, 201]);
                    const protocolId = up.json?.data?.id;
                    if (typeof protocolId !== 'string')
                        throw refuse('the upload answered no protocol id: nothing else was sent', { status: 502 });
                    const made = await call({ verb: 'run', step: 'create', protocolId }, 'POST', '/runs', ot.createRun(protocolId), [201]);
                    run = ot.parseRun(made.json?.data);
                    await call({ verb: 'run', step: 'play', run: run.id }, 'POST', `/runs/${encodeURIComponent(run.id)}/actions`, ot.action('play'), [201]);
                    await refresh();
                    return { status: `started · the run is ${run.status}; the robot's own state follows`, run: run.id, protocol: protocolId, file };
                }
                finally {
                    busy = false;
                    say();
                }
            });
        },
        async send(record = {}) {
            const v = record.verb;
            if (v === 'arm')
                return gate.arm(record);
            if (v === 'disarm')
                return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
            if (v === 'stop')
                return safing('stop', record);
            if (v === 'pause')
                return safing('pause', record);
            if (v === 'status' || v === 'read') {
                await refresh();
                if (unknown)
                    throw refuse('the robot does not answer: its state is unknown', { status: 502 });
                return { status: 'answered', state: { status: run?.status ?? 'idle', run: run?.id ?? null, errors: run?.errors ?? [] } };
            }
            if (v === 'resume')
                return gate.act(async () => {
                    const live = await liveRun();
                    if (!live || !['paused', 'blocked-by-open-door'].includes(live.status))
                        throw refuse(live ? `the run is ${live.status}: only a paused run resumes; nothing was sent` : 'no run to resume: nothing was sent', { status: 409 });
                    await call({ verb: 'resume', run: live.id }, 'POST', `/runs/${encodeURIComponent(live.id)}/actions`, ot.action('play'), [201]);
                    await refresh();
                    return { status: `resumed · the run is ${run?.status ?? 'unknown'}` };
                });
            if (v === 'run')
                throw refuse('start a protocol with run: it uploads the protocol and needs confirmation for the exact unit');
            throw refuse(`${String(v).slice(0, 40)} is not a verb of this channel (run, resume, pause, stop, status): nothing was sent`);
        },
        stop: () => safing('stop', { verb: 'stop' }),
        async close() {
            closed = true;
            if (timer)
                clearInterval(timer);
            gate.close();
            await polling;
        }
    };
    return session;
}
