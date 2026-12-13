/**
 * Host drivers `host-wire-sealed-frames`, `host-wire-sealed-index` and `host-wire-sealed-state`: the channels a device
 * seals itself (`seals: "device"`, docs/integrity.md), recorded from the realtime socket that the device dials. It is
 * the cloud's wire (api-worker thread-run.ts deviceSample), so the same firmware records to this host when its
 * `apiBaseUrl` names this host's LAN listener (./lan-relay.mjs: the key the person typed into both, then
 * `/rt/run/<session>?device=…&token=…` with the token that connect-device gave for that key).
 *
 *   device → host  { type: 'channels', channels: [{ channelId, kind, channel?: { id, medium, seals, … } }] }
 *                  { type: 'frame', channelId, url: 'data:image/jpeg;base64,…' }      one stamped frame
 *                  { type: 'data', channelId, url: 'data:text/plain;base64,…' }      lines, ending with a seal
 *                  { type: 'seal_resumed', channelIds }
 *                  { type: 'frame_sealed', requestId, channelId, seq, hash } | { …, refused }
 *   host → device  { type: 'seal_resume', streams: [{ channelId, seq, prev, counter, key, file?, bytes? }], reason }
 *                  { type: 'frame_request', channelId, requestId, expedite }
 *
 * One device has one socket and several channels, and each channel is its own session (one per stream): the sessions
 * of one device key share a hub. The hub's keeper (./seal-keeper.mjs, which the other device-sealed transports share)
 * holds each group until its seal comes and keeps it only when it extends the file as it stands; otherwise it tells
 * every channel of the device where its file stands (`seal_resume`). The device is told the same when it declares its
 * channels (a reboot, a lost link) and when a channel opens. Every kept seal goes to the host's anchors, like the
 * host's own.
 *
 * A frame on demand (docs/integrity.md § a frame on demand): control.frame records the request, then calls
 * `frameRequest({ requestId, expedite })` on the channel of frames. The hub sends `frame_request` and waits for
 * `frame_sealed`. It answers `{ seq, hash }` once the seal the device names is one the hub kept (and so handed over in
 * `onLines`), or once `answerMs` has passed with a seal named and not kept (control.frame then finds it is not in the
 * file). It answers `{ refused }` when nothing was sent (no socket) or the device says it did not capture. It throws
 * when what the device did is unknown: no answer, a lost link, a closed session. Anchoring at once is control.frame's.
 *
 * The device's key and its socket hand out no control: the listener serves only the device's own routes.
 *
 * The same socket carries the device's `firmware` channel, which this host records (./host-wire-firmware.mjs): the
 * hub hands it the `firmware_*` messages, and the listener serves an image the host offers to this key alone. It
 * carries its `speaker` too (./host-wire-speaker.mjs): the hub hands it the `audio_*` messages, and it sends
 * `play_audio` and `present_stop` on the socket.
 */
import { attach, lanOptions } from './lan-relay.mjs';
import { createSealKeeper } from './seal-keeper.mjs';
import { frameRequestMessage, parseFrameSealed, FRAME_TIMEOUT_MS } from '../../../domain/world/frame-requests.js';
import { SHA256 } from '../../../domain/world/firmware.js';
/** The hub answers before control.frame stops waiting, so a seal named and not kept is told apart from silence. */
const ANSWER_MAX_MS = FRAME_TIMEOUT_MS - 1000;
const hubs = new Map();
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
export async function open({ channel = {}, unit = {}, config = {}, stands = null, streamAt = null, onLines = () => { }, onMedia = () => { }, onLink = () => { }, onFrame = () => { }, onLog = () => { }, onStatus = () => { }, services = {} }) {
    if (channel.seals !== 'device')
        throw Error(`${channel.id} is not sealed by its device (seals: "device"); this driver keeps only what a device sealed`);
    const answerMs = Math.max(100, Math.min(ANSWER_MAX_MS, Number(config.answerMs) || 10000));
    const hub = await hubFor({ unit, config, services, refused: h => h.keeper.channels.has(channel.id) && `${unit.uid}.${channel.id} is already open: one recorder per stream` });
    const sc = hub.keeper.add({ channel, stands, at: streamAt, onLines, onMedia, onLink, onFrame, onLog, onStatus, intervalMs: Math.max(200, Math.min(3600000, Number(config.intervalMs) || 1000)) });
    onLog(`listening for ${unit.uid ?? 'the device'} on ${hub.link.url} (port ${hub.link.port}): its firmware's apiBaseUrl is this address, with the device key`);
    sc.say(hub.ws ? 'connected · resuming' : 'waiting for the device');
    // A channel that opens while the device is connected: the device learns where every file stands (once no group
    // waits for its seal: the device still holds that group).
    if (hub.ws && hub.keeper.declared)
        hub.keeper.queue(() => hub.keeper.opened(`${channel.id} opened`));
    return {
        get status() { return sc.status; },
        busy: false,
        lan: { url: hub.link.url, port: hub.link.port },
        get kept() { return { groups: sc.groups, seq: sc.file.seq, bytes: sc.file.media?.bytes ?? null }; },
        // Only the channel of frames takes a frame request; control.frame refuses the others by its absence.
        ...(channel.medium === 'video' ? { frameRequest: ({ requestId, expedite = false }) => hub.requestFrame(sc, String(requestId ?? ''), expedite === true, answerMs) } : {}),
        async stop() { return { stopped: true, note: 'a sealed channel moves nothing; stop changes nothing on the device' }; },
        async close() {
            hub.keeper.remove(channel.id);
            for (const [id, p] of hub.pending)
                if (p.sc === sc)
                    hub.fail(id, 'the session closed before an answer');
            if (hub.idle())
                await hub.close();
        }
    };
}
/**
 * The hub of one device's socket, opened on first use: by the device key (`config.key`, with the port and TLS of
 * LAN_CONFIG), or, with no key, the hub that already holds the unit (a channel of it opened with the key). `refused(hub)`
 * → why this channel may not join it, or false. The device's other channels on the socket (./host-wire-firmware.mjs)
 * join through it.
 */
export async function hubFor({ unit = {}, config = {}, services = {}, refused = () => false }) {
    const unitKey = unit.key ?? unit.uid;
    let hub;
    if (config.key === undefined || config.key === '') {
        hub = [...hubs.values()].find(h => h.unit === unitKey);
        if (!hub)
            throw Error(`no device key given, and no channel of ${unit.uid ?? 'this unit'} holds its realtime socket on this host: open it with the device key`);
    }
    else {
        const opts = lanOptions(config), hubId = `${opts.bind}:${opts.port}#${opts.key}`;
        hub = hubs.get(hubId);
        if (hub && hub.unit !== unitKey)
            throw Error('another unit holds this device key; each device gets its own');
        if (!hub) {
            const h = hub = createHub(hubId, unitKey, services);
            hubs.set(hubId, h);
            // What a stop left held is read before the device can dial in. A store that does not read holds nothing to finish.
            h.ready = h.keeper.restore().catch(() => { }).then(() => attach({ ...opts, kind: null, unit: unit.uid, control: async () => h.control(), frame: async (x) => h.httpFrame(x), firmware: sha256 => h.image(sha256), socket: ws => h.accept(ws), public: pathname => services.publicChain?.(pathname) ?? null, onRegistered: name => h.keeper.log(`device registered${name ? ` as "${name}"` : ''}`) }))
                .then(link => { h.link = link; }, e => { hubs.delete(hubId); throw e; });
        }
    }
    let why = refused(hub);
    if (!why) {
        await hub.ready;
        why = refused(hub);
    }
    if (why)
        throw Error(why);
    return hub;
}
function createHub(id, unitKey, services) {
    const hub = {
        unit: unitKey, link: null, ws: null, pending: new Map(),
        /** The device's firmware channel on this socket (./host-wire-firmware.mjs): { message(m), connected(), lost() }, or null. */
        firmware: null,
        /** The device's speaker channel on this socket (./host-wire-speaker.mjs): { message(m), connected(), lost() }, or null. */
        speaker: null,
        idle: () => !hub.keeper.channels.size && !hub.firmware && !hub.speaker,
        /** An image the device may fetch: only while its firmware channel is open, and only one this host offers (services.images). */
        image: sha256 => hub.firmware && SHA256.test(String(sha256)) ? services.images?.image?.(sha256) ?? null : null,
        keeper: createSealKeeper({
            send: m => { if (hub.ws?.open)
                hub.ws.send(m); },
            anchors: services.anchors,
            // The groups that wait for their seal, on disk (../seal-groups.mjs): a host that stops mid-second keeps them.
            store: services.sealGroups?.(id) ?? null,
            // A frame request waits for the seal the device named to be kept.
            onKept: sc => {
                for (const [rid, p] of [...hub.pending])
                    if (p.claim && p.claim.sc === sc && sc.kept.get(p.claim.seq) === p.claim.hash)
                        hub.answer(rid, { seq: p.claim.seq, hash: p.claim.hash });
            }
        }),
        control() {
            const frames = [...hub.keeper.channels.values()].find(sc => sc.channel.medium === 'video');
            return { ok: true, intervalMs: frames?.intervalMs ?? 1000, sensors: { cam: true, mic: false } };
        },
        httpFrame({ type, kind }) {
            // The microphone's clips are not this driver's: the answer turns the microphone off instead of taking bytes nobody keeps.
            if (kind === 'audio' || /^audio\//.test(type ?? ''))
                return [200, hub.control()];
            return [415, { error: 'this route takes only the microphone\'s clips; frames arrive sealed on the realtime socket (/rt/run)' }];
        },
        accept(ws) {
            const old = hub.ws;
            hub.ws = ws;
            old?.close(1000);
            // Nothing is kept until the device has declared its channels and taken the resume that answers it.
            hub.keeper.connected();
            hub.firmware?.connected();
            hub.speaker?.connected();
            ws.onText(text => void hub.keeper.queue(() => hub.message(ws, text)));
            ws.onClose(() => void hub.keeper.queue(() => hub.lost(ws)));
        },
        lost(ws) {
            if (hub.ws !== ws)
                return;
            hub.ws = null;
            hub.keeper.lost();
            hub.firmware?.lost();
            hub.speaker?.lost();
            for (const id of [...hub.pending.keys()])
                hub.fail(id, 'the link was lost before an answer');
        },
        async message(ws, text) {
            if (hub.ws !== ws)
                return;
            let m;
            try {
                m = JSON.parse(text);
            }
            catch {
                return;
            }
            if (m?.type === 'frame_sealed')
                return hub.claimed(m);
            if (typeof m?.type === 'string' && m.type.startsWith('firmware_'))
                return hub.firmware?.message(m);
            if (typeof m?.type === 'string' && m.type.startsWith('audio_'))
                return hub.speaker?.message(m);
            await hub.keeper.message(m);
        },
        requestFrame(sc, requestId, expedite, answerMs) {
            const message = frameRequestMessage({ channelId: hub.keeper.wireOf(sc), requestId, expedite });
            if (hub.pending.has(requestId))
                throw refuse(`frame request ${requestId} is already waiting for its answer`);
            if (!hub.ws?.open)
                return { refused: 'the device is not connected: nothing was sent' };
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const p = hub.pending.get(requestId);
                    // A seal named and not kept: control.frame looks for it in the file and says it is not there.
                    if (p?.claim)
                        hub.answer(requestId, { seq: p.claim.seq, hash: p.claim.hash });
                    else
                        hub.fail(requestId, `no answer from the device in ${answerMs} ms`);
                }, answerMs);
                timer.unref?.();
                hub.pending.set(requestId, { sc, resolve, reject, timer, claim: null });
                hub.ws.send(message);
            });
        },
        claimed(m) {
            const a = parseFrameSealed(m), p = a ? hub.pending.get(a.requestId) : null;
            if (!p)
                return;
            if (a.refused)
                return hub.answer(a.requestId, { refused: a.refused });
            const sc = hub.keeper.byWire(a.channelId) ?? p.sc;
            p.claim = { sc, seq: a.seq, hash: a.hash };
            if (sc.kept.get(a.seq) === a.hash)
                hub.answer(a.requestId, { seq: a.seq, hash: a.hash });
        },
        answer(requestId, result) {
            const p = hub.pending.get(requestId);
            if (!p)
                return;
            hub.pending.delete(requestId);
            clearTimeout(p.timer);
            p.resolve(result);
        },
        /** What the device did is unknown: the request was sent and no answer will come. */
        fail(requestId, reason) {
            const p = hub.pending.get(requestId);
            if (!p)
                return;
            hub.pending.delete(requestId);
            clearTimeout(p.timer);
            p.reject(Error(reason));
        },
        async close() {
            hubs.delete(id);
            for (const rid of [...hub.pending.keys()])
                hub.fail(rid, 'the session closed before an answer');
            const ws = hub.ws;
            hub.ws = null;
            ws?.close(1001);
            await hub.link?.detach();
        }
    };
    return hub;
}
