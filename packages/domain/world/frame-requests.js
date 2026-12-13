/**
 * A frame on demand (docs/integrity.md § a frame on demand). A principal with a standing grant asks a camera channel that
 * its device seals for a frame now. The device captures at once, sends the stamped frame and its index line, seals both
 * streams at once (not at the next second), and answers with the seal over the frame.
 *
 *   to the device    { "type": "frame_request", "channelId", "requestId", "expedite": bool }
 *   from the device  { "type": "frame_sealed", "requestId", "channelId", "seq", "hash" }   (cam's seal: its seq, sha256)
 *                    { "type": "frame_sealed", "requestId", "channelId", "refused": "<why>" }   (it did not capture)
 *
 * The request is a sensing action: it reads the channel and changes no physical state. So the grant verb is `open`, the
 * verb that lets a principal open a channel and read it. The device's sealed files take no line from anyone else, so the
 * request and its outcome are recorded in a companion stream of the unit, `<channel>-req`, before it is sent.
 *
 * `askFrame` is the one way a frame is asked for, whoever holds the channel: the host (control.mjs frame, for an agent
 * or for the page's person) or the page (devices.js requestFrame). The holder lends it its edges: the request stream,
 * the session, the stream the seal must be in, and the anchors. Pure: no DOM, network or device.
 */
import { sha256, hex } from './seals.js';
export const FRAME_VERB = 'frame';
export const FRAME_GRANT_VERB = 'open';
/** How long the recorder waits for the device's answer. After that, whether a frame was captured is unknown. */
export const FRAME_TIMEOUT_MS = 15_000;
const HEX = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9._:-]{1,96}$/;
/** The companion stream of a channel its device seals, for what the recorder says about it (a frame request, a thread's command, their outcomes): into the device, records, written by the recorder. */
export const requestChannelOf = channel => ({ id: `${channel.id}-req`, dir: 'in', medium: 'records', format: 'frame-requests' });
/** Whether a channel takes a frame request: a video channel its device seals. */
export const takesFrameRequest = channel => channel?.medium === 'video' && channel?.seals === 'device';
export function frameRequestMessage({ channelId, requestId, expedite = false }) {
    if (!ID.test(channelId ?? '') || !ID.test(requestId ?? ''))
        throw Error('a frame request names its channel and its request id');
    return { type: 'frame_request', channelId, requestId, expedite: expedite === true };
}
/** The device's answer, or null when the message is not one. → { requestId, channelId, seq, hash } | { requestId, channelId, refused } */
export function parseFrameSealed(m) {
    if (m?.type !== 'frame_sealed' || !ID.test(m.requestId ?? '') || !ID.test(m.channelId ?? ''))
        return null;
    if (typeof m.refused === 'string')
        return { requestId: m.requestId, channelId: m.channelId, refused: m.refused.slice(0, 300) || 'refused' };
    if (!Number.isInteger(m.seq) || m.seq < 1 || !HEX.test(m.hash ?? ''))
        return null;
    return { requestId: m.requestId, channelId: m.channelId, seq: m.seq, hash: m.hash };
}
/** The request as a record of `<channel>-req`, written before it is sent. `by` is the principal (person:…, agent:…, contract:…). */
export const requestRecord = ({ t, requestId, channel, expedite, by }) => ({ t, src: 'operator', kind: 'command', verb: FRAME_VERB, payload: { requestId, channel, expedite: !!expedite }, by });
/**
 * What became of a request, never more than is known: `sealed` (the device answered and the recorder kept the seal it
 * names), `captured` (a simulated camera drew a frame; nothing sealed it), `refused` (not sent, or the device or the recorder said no) or `unknown` (sent, and no answer in time: the
 * device may have captured).
 */
export function outcomeRecord({ t, requestId, outcome, seal = null, reason = null, anchor = null }) {
    if (!['sealed', 'captured', 'refused', 'unknown'].includes(outcome))
        throw Error(`a frame request's outcome is sealed, captured, refused or unknown, not ${outcome}`);
    return { t, src: 'operator', kind: 'event', event: `frame-${outcome}`, requestId, ...(outcome === 'unknown' ? { state: 'unknown' } : {}), ...(seal ? { seal } : {}), ...(reason ? { reason: String(reason).slice(0, 500) } : {}), ...(anchor ? { anchor } : {}) };
}
/** Whether `lines` (a stream's lines as its file has them) hold the seal a device named: its seq and the sha256 of its line. */
export async function sealKept(lines, seq, hash) {
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (typeof line !== 'string' || !line.includes('"seal"'))
            continue;
        const r = JSON.parse(line);
        if (r.kind === 'seal' && r.seq === seq)
            return hex(await sha256(line)) === hash;
    }
    return false;
}
const SIMULATED_ANCHOR = 'a simulated frame is sealed by no device, so there is nothing to anchor';
/**
 * Ask for a frame now: the same steps whoever holds the channel (docs/integrity.md § a frame on demand).
 *   1. The request record, with the principal `by` and the time, is appended to `log` (the unit's `<channel>-req`
 *      stream) and flushed before anything is sent.
 *   2. `ask({ requestId, expedite })` asks the session once. After `timeoutMs` with no answer, or when it throws (a lost
 *      link, a closed session), what the device did is unknown. Nothing is retried.
 *   3. An answer that names a seal is checked: `kept(seq, hash)` must find that seal in the stream's file, else the
 *      request is refused.
 *   4. With `expedite`, a kept seal's hash goes to `anchor(hash)` (→ { checkpoint, proofs } | { refused, limit? }). A
 *      refusal is named (`limit: 'expedite-limit'` when the account's hourly limit said no), and the frame stands.
 *   5. The outcome is appended and flushed: sealed, captured (a simulated camera drew a frame; nothing sealed it),
 *      refused, or unknown with `state: unknown`.
 * → { requestId, outcome, seal?, captured?, reason?, expedite?: { anchored } | { refused, limit? }, checkpoint?, proof? }.
 * It throws only when the request could not be recorded, and then nothing was sent.
 */
export async function askFrame({ log, ask, kept, anchor = null, channel, by, expedite = false, timeoutMs = FRAME_TIMEOUT_MS }) {
    const requestId = `fr-${hex(globalThis.crypto.getRandomValues(new Uint8Array(12)))}`;
    const now = () => new Date().toISOString();
    log.append(requestRecord({ t: now(), requestId, channel, expedite, by }));
    await log.flush();
    const settle = async ({ outcome, seal = null, reason = null, anchored = null }, extra = {}) => {
        log.append(outcomeRecord({ t: now(), requestId, outcome, seal, reason, anchor: anchored }));
        await log.flush();
        return { requestId, outcome, ...(seal ? { seal } : {}), ...(reason ? { reason } : {}), ...extra };
    };
    let answer, timer;
    try {
        answer = await Promise.race([ask({ requestId, expedite: !!expedite }), new Promise(r => { timer = setTimeout(() => r(null), timeoutMs); })]);
    }
    catch (e) {
        return settle({ outcome: 'unknown', reason: `${e.message}: whether the device captured a frame is unknown` });
    }
    finally {
        clearTimeout(timer);
    }
    if (!answer)
        return settle({ outcome: 'unknown', reason: `no answer in ${timeoutMs / 1000} s: whether the device captured a frame is unknown` });
    if (typeof answer.refused === 'string')
        return settle({ outcome: 'refused', reason: `the device did not capture: ${answer.refused}` });
    if (typeof answer.captured === 'string')
        return settle({ outcome: 'captured', ...(expedite ? { reason: `not expedited: ${SIMULATED_ANCHOR}` } : {}) }, { captured: answer.captured, ...(expedite ? { expedite: { refused: SIMULATED_ANCHOR } } : {}) });
    if (!Number.isInteger(answer.seq) || !HEX.test(answer.hash ?? ''))
        return settle({ outcome: 'unknown', reason: 'the answer named neither a seal nor a frame: whether the device captured a frame is unknown' });
    if (!await kept(answer.seq, answer.hash))
        return settle({ outcome: 'refused', reason: `the device named seal ${answer.seq}, which the recorder did not keep in the stream's file` });
    const seal = { seq: answer.seq, hash: answer.hash };
    if (!expedite)
        return settle({ outcome: 'sealed', seal });
    const x = anchor ? await anchor(answer.hash).catch(e => ({ refused: e.message })) : { refused: 'this host is not signed in to the platform' };
    if (x?.refused) {
        const named = { refused: String(x.refused), ...(x.limit ? { limit: x.limit } : {}) };
        return settle({ outcome: 'sealed', seal, reason: `not expedited: ${named.limit ? `${named.limit}: ` : ''}${named.refused}` }, { expedite: named });
    }
    const cp = x?.checkpoint ?? null;
    return settle({ outcome: 'sealed', seal, anchored: cp ? { seq: cp.seq, status: cp.status, ...(cp.tx ? { tx: cp.tx } : {}) } : null }, { expedite: { anchored: cp }, ...(cp ? { checkpoint: cp, proof: x.proofs?.[answer.hash] ?? null } : {}) });
}
