/**
 * Host driver `mtconnect-http`: an MTConnect agent over HTTP, read only (ANSI/MTC1.4; grammar in
 * packages/domain/world/protocols/mtconnect.js, docs/devices.md § MTConnect).
 *
 * - Open reads `probe` (the device's DataItems) and `current` (each covered DataItem's value now), then reads `sample`
 *   from the agent's `nextSequence` every `intervalMs`, at once again while the agent holds more than one page.
 * - Each observation is one state record with the agent's own `timestamp` and `sequence`. UNAVAILABLE stays unknown.
 * - Sequences nobody can read again (the agent's buffer moved past them, OUT_OF_RANGE, or a restarted agent) are a
 *   `state: unknown` record naming them; the driver then reads `current` again. Nothing is filled in.
 * - A failed read loses the link once: `state: unknown`. Reads go on at the interval, because a read commands nothing;
 *   the first answer after it is `link back`, and `sample` goes on from the sequence the driver stood at.
 * - No command reaches the agent: the session has no send, arm, run or stop.
 */
import { parseProbe, parseStreams, parseError, documentKind, requestPath, sequenceReader, observationRecord, channelCovers } from '../../../domain/world/protocols/mtconnect.js';

const agentUrl = raw => {
    const text = String(raw ?? '').trim();
    let url;
    try {
        url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
    }
    catch {
        throw Error('the agent address is required (http://host:port)');
    }
    if (!text || !['http:', 'https:'].includes(url.protocol))
        throw Error('an MTConnect agent is reached over http or https');
    return url.href.replace(/\/+$/, '');
};

async function get(base, path, timeoutMs) {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/xml, text/xml' } });
    const text = await r.text();
    let kind;
    try {
        kind = documentKind(text);
    }
    catch {
        throw Error(`${path} answered HTTP ${r.status} with no MTConnect document`);
    }
    if (kind === 'error') {
        const errors = parseError(text);
        throw Object.assign(Error(`${path}: ${errors.map(e => `${e.errorCode} ${e.message}`).join('; ')}`), { mtconnect: errors });
    }
    return text;
}

/** The agent's device this channel reads: the config's, else the channel's, else the agent's only one. */
function pickDevice(probe, named) {
    const devices = probe.devices.filter(d => !d.agent);
    const d = named ? probe.devices.find(x => x.name === named || x.uuid === named || x.id === named) : devices.length === 1 ? devices[0] : null;
    if (!d)
        throw Error(named ? `the agent has no device ${named}` : `the agent has ${devices.length} devices: name one (${devices.map(x => x.name).join(', ')})`);
    return d;
}

/** What the agent says the device is, from its probe: its uuid and the agent's version. */
export async function identity({ channel = {}, config = {} }) {
    const base = agentUrl(config.url ?? config.host);
    const probe = parseProbe(await get(base, requestPath('probe'), 3000));
    const d = pickDevice(probe, String(config.device || channel.device || '').trim() || undefined);
    return { ...(d.uuid ? { serial: d.uuid } : {}), firmware: `MTConnect agent ${probe.header.version ?? ''}`.trim() };
}

export async function open({ channel = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { } }) {
    const base = agentUrl(config.url ?? config.host);
    const intervalMs = Number(config.intervalMs ?? 1000), timeoutMs = Number(config.timeoutMs ?? 5000), count = Number(config.count ?? 1000);
    if (!(intervalMs >= 100 && intervalMs <= 600000))
        throw Error('read every 100 ms to 10 min');
    if (!(timeoutMs >= 100 && timeoutMs <= 60000))
        throw Error('the read timeout is 100 ms to 60 s');
    if (!(Number.isInteger(count) && count >= 1 && count <= 100000))
        throw Error('count is 1 to 100000 observations a read');
    const named = String(config.device || channel.device || '').trim() || undefined;
    let device, covers;
    async function readProbe() {
        const probe = parseProbe(await get(base, requestPath('probe'), timeoutMs));
        device = pickDevice(probe, named);
        covers = channelCovers(channel, device);
        return probe;
    }
    const probe = await readProbe();
    const at = device.name;
    const reader = sequenceReader();
    let closed = false, timer = null, lost = null, state = 'connecting', reads = 0;
    const emit = observations => {
        for (const o of observations)
            if (covers(o))
                onRecord(observationRecord(o));
    };
    async function readCurrent() {
        const doc = parseStreams(await get(base, requestPath('current', { device: at }), timeoutMs));
        const { observations } = reader.start(doc);
        onRecord({ src: 'device', kind: 'state', status: 'connected', agent: doc.header.sender, instance: String(doc.header.instanceId), version: doc.header.version, device: device.uuid ?? device.name, next: reader.next });
        emit(observations);
    }
    const gap = (lostRange, more = {}) => {
        onRecord({ src: 'device', kind: 'state', status: 'unknown', lost: lostRange, ...more });
        onLog(`! ${lostRange.from === null ? lostRange.why : `sequences ${lostRange.from}..${lostRange.to} were lost: ${lostRange.why}`}; reading current again`);
    };
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        state = 'unknown';
        onRecord({ src: 'device', kind: 'state', status: 'unknown', reason });
        onLog(`! link lost: ${reason}; state unknown (reads go on every ${intervalMs} ms; nothing is filled in)`);
        onStatus('link lost · state unknown', false);
        onLink('lost');
    }
    function back() {
        if (!lost)
            return;
        onLog(`link back after: ${lost}`);
        lost = null;
        onLink('back');
    }
    /** One sample read; true when the agent holds more than this page. */
    async function step() {
        let doc;
        try {
            doc = parseStreams(await get(base, requestPath('sample', { device: at, from: reader.next, count }), timeoutMs));
        }
        catch (e) {
            if (!e.mtconnect?.some(x => x.errorCode === 'OUT_OF_RANGE'))
                throw e;
            back();
            gap({ from: reader.next, to: null, why: `the agent no longer holds them (${e.message})` });
            await readCurrent();
            return false;
        }
        back();
        const { observations, lost: missed, restarted } = reader.advance(doc);
        if (missed) {
            gap(missed);
            if (restarted)
                await readProbe();
            await readCurrent();
            return false;
        }
        emit(observations);
        reads++;
        return doc.header.nextSequence <= doc.header.lastSequence;
    }
    async function loop() {
        timer = null;
        if (closed)
            return;
        let more = false;
        try {
            more = await step();
            if (state !== 'reading') {
                state = 'reading';
                onStatus('reading', false);
            }
        }
        catch (e) {
            if (!closed)
                lose(e.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : e.message);
        }
        if (!closed)
            timer = setTimeout(loop, more ? 0 : intervalMs);
    }
    await readCurrent();
    onLog(`reading ${at} at ${base} (${probe.header.sender ?? 'agent'}, MTConnect ${probe.header.version ?? '?'}): ${device.dataItems.filter(d => covers({ dataItemId: d.id })).length} DataItems`);
    state = 'reading';
    onStatus('reading', false);
    timer = setTimeout(loop, intervalMs);
    return {
        get status() { return lost ? 'link lost · state unknown' : state; },
        get busy() { return false; },
        get reads() { return reads; },
        close() {
            closed = true;
            clearTimeout(timer);
        }
    };
}
