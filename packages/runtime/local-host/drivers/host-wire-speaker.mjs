/**
 * Host driver `host-wire-speaker`: the `speaker` channel of a CommandAGI camera (CommandAGI-Cam-002's MAX98357
 * amplifier), on the realtime socket the camera already dials (./host-wire.mjs). One device has one socket, so the
 * channel joins the hub of the device's sealed channels (the same device key and port as those; with no key, the hub
 * that already holds the unit). The device does not seal this channel: this host records it.
 *
 *   host → device  { type: 'play_audio', channelId, requestId, format, bytes, url }
 *                  { type: 'present_stop', channelId }                   silence (the presence action's name)
 *   device → host  { type: 'audio_played', requestId, ms? }              it played the whole clip
 *                  { type: 'audio_refused', requestId, why? }           it did not play it
 *
 * These are the presence actions the camera firmware's own declaration names (working/home+user-commandagi/
 * hardware/CommandAGI-Cam-002/firmware/firmware.tsx: `play_audio` and `present_stop` on the realtime socket). No
 * firmware answers `audio_played` or `audio_refused` yet, and none is written here: a send says what was sent, and an
 * answer the device does say is recorded; nothing is assumed about what was heard.
 *
 * `url` is the clip as a data URL (`data:audio/wav;base64,…`), so the device decodes one message and needs no client.
 * A clip is a whole file in a container the stream media knows (`domain/world/clips.js`): a WAV, OGG, WebM or MP4
 * clip, whose own magic bytes say which. This driver never converts one container to another and never decodes audio.
 *
 * A command names the clip by `url`: a `data:` URL, or an `http(s)` URL that this host fetches once (at most 2 MiB,
 * 10 s; an agent's URL may not reach the local network, this computer or loopback, checked at each connect and each
 * redirect with agent-sandbox.mjs `localAddress`, as for the agent's own process; a person's may). It reads no file of this computer: a unit grant is no grant to read a folder (docs/devices.md § standing
 * grants), so a clip a person holds is the page's to turn into a data URL.
 *
 * Records: the command is recorded before the message is sent (`{ verb: 'play', format, bytes, sha256, url? }`, with
 * the digest of the clip's bytes); an answer the device sends later is recorded as an `event` of its own, and a clip
 * whose answer never comes stays unsaid, never "played". A lost link is the run's leave (members.jsonl) and the
 * stream's interrupted span; nothing is resent.
 *
 * Grant: `send`, with no arming gate. A speaker moves nothing; a standing grant on the unit is the authority to play
 * through it. Stop sends `present_stop` and answers at once: the device does not say whether the sound stopped, so
 * this host does not claim it did.
 *
 * Verified: loopback only (tests/workbench/host-wire-speaker.test.mjs: a simulated camera speaking this wire).
 */
import { createHash } from 'node:crypto';
import { hubFor } from './host-wire.mjs';
import { guardedFetch, localAddress } from '../agent-sandbox.mjs';
import { clipContainer, CLIP_CONTAINERS } from '../../../domain/world/clips.js';

const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const FETCH_MS = 10000;
const REDIRECTS = 5;
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const now = () => new Date().toISOString();
const num = v => Number.isFinite(v) && v >= 0 ? v : undefined;
const text = (x, n = 200) => typeof x === 'string' ? x.slice(0, n) : undefined;

/** The bytes of a clip the command names: a data: URL's own, or one this host fetches once. Throws with why not. */
export async function clipBytes(url, { local = null } = {}) {
    const said = String(url ?? '').trim();
    if (!said)
        throw refuse('a clip names a url: a data: URL of a WAV, OGG, WebM or MP4 clip, or an http(s) URL this host fetches');
    let u;
    try {
        u = new URL(said);
    }
    catch {
        throw refuse(`a clip is a URL, not ${JSON.stringify(said.slice(0, 60))}`);
    }
    if (u.protocol === 'data:') {
        const comma = said.indexOf(',');
        if (comma < 0 || !/;base64$/i.test(said.slice('data:'.length, comma)))
            throw refuse('a data: clip is base64 (data:audio/wav;base64,…)');
        const bytes = Buffer.from(said.slice(comma + 1), 'base64');
        if (!bytes.length)
            throw refuse('the data: clip holds no bytes');
        if (bytes.length > MAX_CLIP_BYTES)
            throw refuse(`the clip is ${bytes.length} bytes; a clip is at most ${MAX_CLIP_BYTES}`);
        return bytes;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
        throw refuse(`a clip is a data: or http(s): URL, not ${u.protocol}`);
    return fetchBytes(u, local);
}

const CLIP_REFUSALS = {
    local: 'an agent\'s clip URL does not reach the local network, this computer or loopback; nothing was fetched',
    tooBig: max => `the clip is more than ${max} bytes; a clip is at most ${max}`,
    badRedirect: 'the clip\'s URL redirects to something that is no URL',
    redirectScheme: protocol => `the clip's URL redirects to ${protocol}, not http(s)`,
    redirects: max => `the clip's URL redirects more than ${max} times`,
    failed: why => `the clip could not be fetched: ${why}`
};

/** One http(s) GET with at most REDIRECTS hops (agent-sandbox.mjs `guardedFetch`); `local` is an agent's address rule. */
async function fetchBytes(u, local) {
    const fail = (kind, detail) => {
        const m = CLIP_REFUSALS[kind];
        return refuse(typeof m === 'function' ? m(detail) : m);
    };
    const r = await guardedFetch(u, { local, redirects: REDIRECTS, maxBytes: MAX_CLIP_BYTES, timeoutMs: FETCH_MS, fail });
    if (r.status < 200 || r.status >= 300)
        throw refuse(`the clip's URL answered ${r.status}; nothing was sent`);
    return r.bytes;
}

export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {}, actor = () => undefined }) {
    if (channel.medium !== 'records')
        throw Error(`${channel.id} keeps ${channel.medium ?? 'no medium'}, not records: a speaker's stream holds what it was sent`);
    if (channel.dir !== 'in')
        throw Error(`${channel.id} is an ${channel.dir} channel; a speaker takes sound in`);
    if (channel.seals === 'device')
        throw Error(`${channel.id} says its device seals it; the camera does not seal its speaker: this host records it`);
    const hub = await hubFor({ unit, config, services, refused: h => h.speaker && `${unit.uid}.${channel.id} is already open: one recorder per stream` });
    let lost = false, status = '';
    const say = s => { status = s; onStatus(s, false); };
    const wire = m => hub.ws?.open ? (hub.ws.send(m), true) : false;
    const speaker = {
        connected() {
            if (lost) {
                lost = false;
                onLink('back');
            }
            say('connected');
        },
        lost() {
            if (!lost) {
                lost = true;
                onLink('lost');
            }
            say('link lost · state unknown');
        },
        /** What the device says of a clip it was sent: its own words, recorded as an event, never as the state reached. */
        message(m) {
            if (m.type !== 'audio_played' && m.type !== 'audio_refused')
                return;
            const requestId = text(m.requestId, 80);
            if (m.type === 'audio_played') {
                const ms = num(m.ms);
                onRecord({ src: 'device', kind: 'event', t: now(), event: 'played', verb: 'play', ...(requestId ? { requestId } : {}), ...(ms !== undefined ? { ms } : {}) });
                say(`played${ms !== undefined ? ` (${ms} ms)` : ''}`);
            }
            else {
                const why = text(m.why) ?? 'the device did not say why';
                onRecord({ src: 'device', kind: 'event', t: now(), event: 'refused', verb: 'play', ...(requestId ? { requestId } : {}), why });
                say(`refused: ${why}`);
            }
        }
    };
    hub.speaker = speaker;
    onLog(`speaker of ${unit.uid ?? 'the device'} on ${hub.link.url} (port ${hub.link.port}): the device dials this host with its key`);
    if (hub.ws?.open)
        speaker.connected();
    else
        say('waiting for the device');
    return {
        get status() { return status; },
        busy: false,
        async send(r) {
            const verb = r?.verb;
            if (!['play', 'stop'].includes(verb))
                throw refuse(`the speaker takes play and stop, not ${JSON.stringify(verb ?? r).slice(0, 80)}`);
            if (!hub.ws?.open)
                throw refuse('the device is not connected: nothing was sent');
            if (verb === 'stop') {
                wire({ type: 'present_stop', channelId: channel.id });
                return { sent: 'stop', note: 'silence sent; the device does not say whether the sound stopped' };
            }
            // An agent's clip stays off the local network, as its own process does (agent-sandbox.mjs); a person's may name a machine there.
            const bytes = await clipBytes(r.url, { local: String(actor() ?? '').startsWith('agent:') ? localAddress : null });
            const format = clipContainer(bytes);
            if (!format)
                throw refuse('the clip is none of the containers a speaker plays (WAV, OGG, WebM, MP4); nothing was sent');
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            // Recorded before it is sent, with the digest of the bytes: the message below is this record's.
            onRecord({ src: 'operator', kind: 'command', t: now(), verb: 'play', format, bytes: bytes.length, sha256, ...(/^https?:/i.test(String(r.url)) ? { url: String(r.url) } : {}) });
            const requestId = `play-${sha256.slice(0, 12)}-${Date.now().toString(36)}`;
            wire({ type: 'play_audio', channelId: channel.id, requestId, format, bytes: bytes.length, url: `data:${CLIP_CONTAINERS[format]};base64,${bytes.toString('base64')}` });
            say(`sent ${format}, ${bytes.length} bytes`);
            return { sent: 'play', format, bytes: bytes.length, sha256, note: 'sent; whether it played is what the device reports, and it reports nothing yet' };
        },
        async stop() {
            // Safing: silence, always allowed, and it never throws for a device that is already quiet or gone.
            if (hub.ws?.open)
                wire({ type: 'present_stop', channelId: channel.id });
            return { stopped: true, note: hub.ws?.open ? 'silence sent; the device does not say whether the sound stopped' : 'the device is not connected: nothing is playing from this host' };
        },
        async close() {
            if (hub.speaker === speaker)
                hub.speaker = null;
            if (hub.idle())
                await hub.close();
        }
    };
}
