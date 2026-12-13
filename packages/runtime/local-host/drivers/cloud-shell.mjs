/**
 * Host driver `cloud-shell`: the shell of an ephemeral cloud computer (docs/compute.md § an ephemeral cloud terminal,
 * docs/devices.md § device, session, connection). Each session is its own computer, started for it and released when
 * it ends. The platform launches it as it launches any thread's computer (`POST /v1/threads/:id/computers`: the
 * provisioner's pool of cloud accounts, billed per minute from the account's purse), in a private agentless thread of
 * its own; its runtime's pseudo-terminal (`pty_open`, `pty_input`, `pty_resize`, `pty-v1` bytes) is reached over the
 * thread's socket as its owner, with this host's account key. The host records the session as any terminal's.
 *
 *   in   { kind: 'command', verb: 'input', data }        typed text, recorded by the host before it is sent
 *        { kind: 'command', verb: 'resize', cols, rows }
 *   out  onBytes(chunk)                                   what the computer's terminal says
 *        state { status: starting | open | exited, reason? } a `state: exited` ends the session (the cost bound, the
 *                                                         computer's own end); the host then closes this driver
 *
 * The policy is declared in the catalog row's config (drivers.js), and each value is said in the stream when it opens:
 *   machine      the platform's machine class (vm.cpu-2)
 *   idleMinutes  ../device-sessions.mjs ends the session when this long passes with no connection
 *   maxUsd       the cost bound: the session ends when its time at the class's price reaches it. The platform's own idle
 *                stop (the computer's keepalive) is set to the same time, so a host that dies still bounds the cost
 * `cost()` answers { perHour, bound, spent, until } in USD: what a person sees beside the terminal.
 *
 * close() releases the computer (DELETE /v1/threads/:id quiesces the thread: its computer is released, its slot freed).
 * Nothing is retried: a launch is made once; a refusal (no credits, no capacity) is the open's error.
 */
import { clientSocketUrl } from '../relay-platform.mjs';
/** The platform's rate is credits per minute; 1000 credits are 10 USD (packages/domain/core/src/billing.ts). */
const USD_PER_CREDIT = 0.01;
/** The base image every new computer boots (the api's seed snapshot `genesis`: Ubuntu with the runtime). */
export const BASE_SNAPSHOT = 'genesis';
/** How long the computer may take from the launch to an answering terminal, before the open says it failed. */
const START_MS = 8 * 60_000;
const json = async (r, what) => {
    const text = await r.text();
    const body = text ? (() => { try { return JSON.parse(text); } catch { return { error: text.slice(0, 200) }; } })() : {};
    if (!r.ok)
        throw Object.assign(Error(`${what}: the platform answered ${r.status}${body.error ? ` (${body.error})` : ''}`), { status: r.status === 402 || r.status === 403 ? r.status : 502 });
    return body;
};
const b64 = text => Buffer.from(text, 'utf8').toString('base64');
export async function open({ config = {}, onBytes, onRecord, onLog, onStatus = () => { }, services = {} }) {
    const credential = await services.platform?.();
    if (!credential?.apiKey)
        throw Object.assign(Error('an ephemeral cloud computer is started by the platform for your account: sign this host in to your account first (settings → account)'), { status: 409 });
    const { api, apiKey } = credential, fetchImpl = services.fetch ?? fetch, WebSocketImpl = services.WebSocket ?? WebSocket;
    const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
    const call = (method, route, body) => fetchImpl(`${api}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
    const machine = String(config.machine ?? 'vm.cpu-2'), maxUsd = Number(config.maxUsd ?? 1);
    if (!(maxUsd > 0))
        throw Object.assign(Error('maxUsd, the cost bound, is a number of USD above 0'), { status: 422 });
    const classes = (await json(await call('GET', '/v1/capacity'), 'the price of a cloud computer')).classes ?? [];
    const perMinute = classes.find(c => c.resourceClass === machine)?.offering?.creditsPerMinute;
    if (!(perMinute > 0))
        throw Object.assign(Error(`the platform offers no priced machine ${machine}`), { status: 422 });
    const perHour = perMinute * 60 * USD_PER_CREDIT, boundMs = Math.round(maxUsd / (perMinute * USD_PER_CREDIT) * 60_000);
    const thread = (await json(await call('POST', '/v1/embodiment-threads', { title: `ephemeral cloud terminal (${machine})`, visibility: 'private' }), 'a thread for the computer')).threadId;
    const release = () => call('DELETE', `/v1/threads/${encodeURIComponent(thread)}`).then(r => json(r, 'the release of the computer'));
    let launched;
    try {
        launched = await json(await call('POST', `/v1/threads/${encodeURIComponent(thread)}/computers`, { snapshotId: BASE_SNAPSHOT, resourceClass: machine }), 'the launch of a cloud computer');
        if (launched.status !== 'granted' || !launched.embodimentId)
            throw Object.assign(Error(`the platform did not start a computer: ${launched.reason ?? launched.status ?? 'no answer'}`), { status: 409 });
    }
    catch (e) {
        await release().catch(() => { });
        throw e;
    }
    const computer = launched.embodimentId, started = Date.now();
    // The platform's own idle stop is the backstop of the cost bound: a host that dies leaves no computer running past it.
    await call('POST', `/v1/threads/${encodeURIComponent(thread)}/embodiments/${encodeURIComponent(computer)}/config`, { keepaliveSec: Math.ceil(boundMs / 1000) }).then(r => json(r, 'the computer\'s keepalive')).catch(e => onLog?.(`! the platform's backstop is not set: ${e.message}`));
    const cost = () => ({ perHour: round(perHour), bound: maxUsd, spent: round(Math.min(maxUsd, (Date.now() - started) / 3_600_000 * perHour)), until: new Date(started + boundMs).toISOString() });
    onRecord({ kind: 'note', src: 'operator', text: `ephemeral cloud computer ${machine} (${computer} in thread ${thread}): ${round(perHour)} USD an hour; it ends when it has cost ${maxUsd} USD (${Math.round(boundMs / 6000) / 10} min), or after ${config.idleMinutes ?? 10} min with no connection`, cost: cost() });
    onRecord({ kind: 'state', status: 'starting' });
    onBytes(Buffer.from(`\r\nstarting a cloud computer (${machine}, ${round(perHour)} USD an hour, at most ${maxUsd} USD)…\r\n`));
    onStatus('starting');
    const socket = new WebSocketImpl(clientSocketUrl(api, thread, apiKey));
    const pending = new Map();
    let channelId = null, ended = null, seq = 0, where = null, heard = null;
    const control = (action, payload, wait = false) => {
        const requestId = wait ? `c-${++seq}` : undefined;
        socket.send(JSON.stringify({ t: 'control', embodimentId: computer, action, payload, ...(requestId ? { requestId } : {}) }));
        return requestId ? new Promise((resolve, reject) => { pending.set(requestId, resolve); setTimeout(() => { if (pending.delete(requestId))
            reject(Error(`${action} had no answer within 10 s`)); }, 10_000).unref?.(); }) : null;
    };
    /** The session ends on its own: said once as its state, which ends the host's session. */
    const end = reason => {
        if (ended)
            return;
        ended = reason;
        onRecord({ kind: 'state', status: 'exited', reason, cost: cost() });
    };
    const bound = setTimeout(() => end(`its cost reached the bound of ${maxUsd} USD`), boundMs);
    bound.unref?.();
    let live = null;
    const isLive = new Promise(resolve => { live = resolve; });
    socket.addEventListener('message', ev => {
        let m;
        try {
            m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
        }
        catch {
            return;
        }
        if (m.t === 'state') {
            const e = (m.state?.embodiments ?? []).find(x => x.id === computer);
            // What the thread says of its computer, each time it changes: provisioning, ready, live … or that it lists none.
            const said = e ? e.status ?? 'listed with no status' : 'not listed by its thread';
            if (said !== heard) {
                heard = said;
                onRecord({ kind: 'note', src: 'operator', text: `the cloud computer ${computer} is ${said}` });
            }
            if (e?.status === 'live')
                live();
            // Where it runs, once the platform says it: the provider's instance (ec2:i-…@aws/<account>, a GCE name).
            if (e?.providerRef && e.providerRef !== where) {
                where = e.providerRef;
                onRecord({ kind: 'note', src: 'operator', text: `the cloud computer ${computer} runs as ${where}` });
            }
            if (channelId && e && ['released', 'stopped', 'failed'].includes(e.status))
                end(`the platform says the computer is ${e.status}`);
        }
        else if (m.t === 'error') {
            // A refused control (CONTROL_REFUSED …) is the only word of why typed input went nowhere: say it in the stream.
            onRecord({ kind: 'note', src: 'operator', text: `the platform refused a control: ${m.code ?? 'error'}${m.message ? ` (${String(m.message).slice(0, 300)})` : ''}` });
        }
        else if (m.t === 'action_result' && pending.has(m.requestId)) {
            pending.get(m.requestId)(m.result);
            pending.delete(m.requestId);
        }
        else if (m.t === 'data' && m.embodimentId === computer && m.format === 'pty-v1' && (!channelId || m.channelId === channelId))
            onBytes(Buffer.from(String(m.url ?? '').split(',')[1] ?? '', 'base64'));
    });
    socket.addEventListener('close', ev => {
        if (ended)
            return;
        onRecord({ kind: 'note', src: 'operator', text: `the thread's socket closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})` });
        end('the platform closed the computer\'s socket');
    });
    // The computer answers once its runtime is up; its shell can take some seconds more (the web app's terminal waits
    // the same way). Each pty_open is one request; none is resent after an answer.
    void (async () => {
        await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', () => reject(Error('the thread socket did not open')), { once: true }); });
        await Promise.race([isLive, new Promise((_, reject) => setTimeout(() => reject(Error(`the computer did not start within ${START_MS / 60_000} min`)), START_MS).unref?.())]);
        for (const deadline = Date.now() + 180_000; !channelId && !ended && Date.now() < deadline;) {
            // The thread answers `{ ok, seq, answer }`: the runtime's own answer names the new terminal's channel.
            const r = await control('pty_open', { cols: 120, rows: 32 }, true).catch(() => null);
            if (r?.answer?.channelId)
                channelId = r.answer.channelId;
            else if (r?.ok === false)
                onLog?.(`! pty_open: ${r.error}`);
            else
                await new Promise(r => setTimeout(r, 2000));
        }
        if (!channelId)
            throw Error('the computer\'s terminal did not open');
        onRecord({ kind: 'state', status: 'open', cost: cost() });
        onStatus('open');
    })().catch(e => { onLog?.(`! ${e.message}`); end(e.message); });
    return {
        get status() { return ended ? 'exited' : channelId ? 'open' : 'starting'; },
        cost,
        async send(record) {
            if (!channelId)
                throw Object.assign(Error('the cloud computer is still starting: nothing was sent'), { status: 409 });
            if (record.verb === 'input')
                return control('pty_input', { data: b64(String(record.data ?? '')) }), { sent: true };
            if (record.verb === 'resize')
                return control('pty_resize', { cols: record.cols, rows: record.rows }), { sent: true };
            throw Object.assign(Error(`a cloud terminal takes input and resize, not ${record.verb}`), { status: 422 });
        },
        async stop() {
            if (!channelId)
                return { stopped: false, reason: 'still starting' };
            control('pty_input', { data: b64('\x03') });
            return { stopped: true, sent: 'ctrl-c' };
        },
        async close() {
            // The host ends it: the socket the release closes is no end of its own.
            ended ??= 'ended by the host';
            clearTimeout(bound);
            try {
                socket.close();
            }
            catch { /* already closed */ }
            const released = await release().then(() => true, e => { onLog?.(`! ${e.message}`); return false; });
            onRecord({ kind: 'note', src: 'operator', text: released ? `the cloud computer ${computer} was released` : `the release of the cloud computer ${computer} was not confirmed: its platform keepalive ends it by ${cost().until}`, cost: cost() });
        }
    };
}
const round = usd => Math.round(usd * 10_000) / 10_000;
