/**
 * Host driver `centaur-link-sealed-serial`: Centaur-002's `legs-state`, the leg and wheel state that the leg bridge's
 * security MCU seals itself (`seals: "device"`, docs/integrity.md), over its USB serial port, from the Jetson.
 *
 * NO FIRMWARE SPEAKS THIS YET. Centaur-002 is an architecture (hardware/CommandAGI-Centaur-002/README.md): the sealing
 * MCU and its firmware are not built. This is the host's half, against the one wire the documents give for a device's
 * sealed lines: the realtime socket's sealed-stream messages (channels, data, seal_resume, seal_resumed), unchanged, in
 * centaur-link WIRE frames (protocols/centaur-link.js § Centaur-002's sealed state).
 *
 * - The lines are kept byte for byte by the same keeper the camera's socket uses (./seal-keeper.mjs): a group is kept
 *   only when it extends the file as it stands (checkSealGroup); otherwise nothing of it is, and the device is told
 *   where the file stands (`seal_resume`). A device that boots declares its channels and is told the same; so is one
 *   that is there when the channel opens.
 * - A group that waits for its seal is on disk (../seal-groups.mjs, one hub per port and device), so a host that stops
 *   mid-group keeps it. The bridge cannot see that stop, so the next open does not tell it to resume: it may go on
 *   without declaring anything, and its seal finishes the group in the file it extends.
 * - A message a dropped frame broke does not parse and is dropped; the group it belonged to then fails its seal, and
 *   the device resumes. A device that has not answered `seal_resume` in `resumeMs` is told again: a lost frame may have
 *   carried the resume or the answer. That message moves nothing.
 * - No frame for `silentMs`, or a port that ends, is a lost link (`onLink('lost')`: the unit leaves the run, the span is
 *   interrupted). Frames that come again are a link back, and the device is told where the file stands, once no group
 *   waits for its seal. A port that ended stays lost: nothing reopens it.
 * - The channel moves nothing: stop changes nothing on the device.
 */
import * as link from '../../../domain/world/protocols/centaur-link.js';
import { createSealKeeper } from './seal-keeper.mjs';
import { closeWithin, openHostSerial } from './node-serial.mjs';
export { serialIdentity as identity } from './identity.mjs';
const ms = (v, fallback) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback;
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
export async function open({ channel = {}, unit = {}, config = {}, stands = null, streamAt = null, onLines = () => { }, onLink = () => { }, onLog = () => { }, onStatus = () => { }, services = {} }) {
    if (channel.seals !== 'device')
        throw Error(`${channel.id} is not sealed by its device (seals: "device"); this driver keeps only what a device sealed`);
    if (channel.medium !== 'records' || channel.dir !== 'out')
        throw Error(`${channel.id} must be an out channel of records: the leg bridge seals lines, not media`);
    const silentMs = ms(channel.silentMs, 3000), resumeMs = ms(config.resumeMs, 2000);
    let rx = new Uint8Array(0), seq = 0, closed = false, ended = false, silent = false, lastAt = Date.now(), resumedAt = 0, dropped = 0, droppedSaid = 0;
    const reader = link.wireReader();
    const keeper = createSealKeeper({
        send: m => {
            if (closed || ended)
                return;
            const { bytes, next } = link.wireFrames(link.WIRE.toDevice, seq, m);
            seq = next;
            resumedAt = Date.now();
            port.write(bytes).catch(e => onLog(`! a message to the bridge was not written: ${e.message}`));
        },
        anchors: services.anchors,
        store: services.sealGroups?.(`serial:${config.path}#${unit.key ?? unit.uid}`) ?? null
    });
    // What a stop left held is read before a frame can come. A store that does not read holds nothing to finish.
    await keeper.restore().catch(() => { });
    const port = await openHostSerial({ channel, config, services });
    const sc = keeper.add({ channel, stands, at: streamAt, onLines, onLink, onLog, onStatus });
    port.onData(chunk => {
        const p = link.parse(concat(rx, chunk));
        rx = p.rest;
        if (p.dropped) {
            dropped += p.dropped;
            if (Date.now() - droppedSaid > 1000) {
                droppedSaid = Date.now();
                onLog(`! ${dropped} bytes that are no frame were dropped so far (bad sync, length or CRC)`);
            }
        }
        for (const f of p.frames) {
            lastAt = Date.now();
            if (silent) {
                silent = false;
                keeper.queue(() => { keeper.connected(); keeper.linked('the link is back'); });
            }
            if (f.type !== link.WIRE.fromDevice) {
                onLog(`! a frame of type 0x${f.type.toString(16)} on the sealed port: ignored`);
                continue;
            }
            for (const m of reader.push(f.payload)) {
                if (m.malformed)
                    onLog(`! a message that does not parse was dropped (${m.malformed}); its group will not verify`);
                else
                    keeper.queue(() => keeper.message(m));
            }
        }
    });
    port.onClose(reason => {
        if (closed)
            return;
        ended = true;
        onLog(`! the serial port ended (${reason}); state unknown (nothing reopens it)`);
        keeper.queue(() => keeper.lost());
    });
    const watch = setInterval(() => {
        if (closed || ended)
            return;
        if (!silent && Date.now() - lastAt > silentMs) {
            silent = true;
            onLog(`! no frame from the bridge for ${silentMs} ms: link lost, state unknown`);
            keeper.queue(() => keeper.lost());
        }
        else if (!silent && sc.waiting && Date.now() - resumedAt > resumeMs)
            keeper.queue(() => keeper.resumeAll(`no seal_resumed in ${resumeMs} ms`));
    }, Math.max(20, Math.min(250, Math.min(silentMs, resumeMs) / 4)));
    watch.unref?.();
    onLog(`listening for ${unit.uid ?? 'the leg bridge'}'s sealed ${channel.id} on ${config.path ?? 'the serial port'}`);
    keeper.connected();
    keeper.linked(`${channel.id} opened`);
    return {
        get status() { return sc.status; },
        busy: false,
        get kept() { return { groups: sc.groups, seq: sc.file.seq }; },
        async stop() { return { stopped: true, note: 'a sealed channel moves nothing; stop changes nothing on the device' }; },
        async close() {
            closed = true;
            clearInterval(watch);
            keeper.remove(channel.id);
            await closeWithin(port, { onStuck: onLog });
        }
    };
}
