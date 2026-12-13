/**
 * Host driver `lan-audio-push`: the microphone of a CommandAGI camera on this network (CommandAGI-Cam-002's PDM
 * microphone, through the camera firmware). The sound has no socket to hold: the camera posts one whole 1 s WAV clip
 * at a time to the LAN listener this host serves (./lan-relay.mjs), with the key the person provisioned it with:
 *
 *   POST /v1/streams/:sid/:did/frame?channel=mic&kind=audio&intervalMs=1000   audio/wav → { ok, intervalMs }
 *
 * A clip is handed on as it came: the channel's one media file keeps the clips appended whole (`audio.wav`), and the
 * `-at` stream beside it says where each one is and when it arrived (docs/formats.md § audio clips). The driver never
 * decodes, re-encodes, joins or trims a clip.
 *
 * - Only a WAV clip of the channel this session declared is taken. Another content type, bytes that are not a WAV
 *   clip, or a clip the camera posted on another channel is refused and logged; it is never converted to something the
 *   stream could hold.
 * - A clip is the device's own data, not a command: nothing moves, so the channel is not armed (docs/devices.md § arming),
 *   and there is no safing action to send.
 * - The time kept is when the clip arrived here, never a capture time the camera did not state.
 * - The interval the camera asks with is answered by the pace this host asks for (`intervalMs`, 1 s by default).
 * - The route and the clip are the camera firmware's own (`src/cloud.cpp`'s `postAudio`, `src/config.h`).
 *   `tests/workbench/audio-push.test.mjs` reads them from its source and posts to the URL it composes, so a change on
 *   either side fails there instead of losing a camera's sound.
 */
import { attach, lanOptions } from './lan-relay.mjs';
import { clipContainer } from '../../../domain/world/clips.js';

const refuse = (message, status = 422) => Object.assign(Error(message), { status });

export async function open({ channel = {}, unit = {}, config = {}, onMedia = () => { }, onLog = () => { }, onStatus = () => { } }) {
    if (channel.medium !== 'audio')
        throw refuse(`${channel.id ?? 'this channel'} is ${channel.medium ?? 'unnamed'}, not audio: lan-audio-push keeps a camera's microphone clips`);
    const paceMs = Number(config.intervalMs) > 0 ? Number(config.intervalMs) : 1000;
    let clips = 0, bytes = 0, lastAt = null;
    const link = { status: 'waiting for the camera to post a clip' };
    const lan = await attach({
        ...lanOptions(config), kind: 'camera', unit: unit.key ?? unit.uid,
        onRegistered: name => onLog(`camera registered${name ? ` as "${name}"` : ''}`),
        frame: async ({ bytes: clip, type, channel: posted, intervalMs }) => {
            if (posted && posted !== channel.id)
                throw refuse(`this session is ${unit.uid ?? 'the camera'}.${channel.id}; the camera posted a clip on ${posted}`, 409);
            if (type !== 'audio/wav')
                throw refuse(`a microphone clip must arrive as audio/wav; the camera sent ${type || 'no content type'}`, 415);
            const container = clipContainer(clip);
            if (container !== 'wav')
                throw refuse(`the camera's clip is ${container ? `a ${container} clip` : 'not a clip this host knows'}; this channel keeps WAV clips only`, 415);
            const t = new Date().toISOString();
            onMedia(clip, t);
            clips += 1;
            bytes += clip.length;
            lastAt = t;
            link.status = `${clips} clip${clips === 1 ? '' : 's'} kept, ${bytes} bytes; the last arrived at ${lastAt}`;
            onStatus(link.status);
            // One line says the sound is arriving; the count is the status, so a clip a second does not flood the log.
            if (clips === 1)
                onLog(`the microphone's first clip: ${clip.length} bytes${Number(intervalMs) > 0 ? `, the camera asked for one every ${Number(intervalMs)} ms` : ''}; the host asks for one every ${paceMs} ms`);
            return [200, { ok: true, intervalMs: paceMs }];
        }
    });
    onLog(`listening for ${unit.uid ?? 'the camera'}'s microphone on ${lan.url} (port ${lan.port}); provision the camera with this address and the device key`);
    return {
        get status() { return link.status; },
        get busy() { return false; },
        /** What the camera posts to, so the page can show where to point it. */
        lan: { url: lan.url, port: lan.port },
        async close() { await lan.detach(); }
    };
}
