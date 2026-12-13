/**
 * The device-sealed group keeper (docs/integrity.md § who seals) that the local host's drivers of `seals: "device"`
 * channels share: the realtime socket a camera dials (./host-wire.mjs) and the Centaur-002 leg bridge's serial port
 * (./centaur-link-sealed.mjs). The transport hands it the device's sealed-stream messages; it says what to send back.
 *
 *   device → host  { type: 'channels', channels: [{ channelId, channel?: { id, medium, seals, … } }] }
 *                  { type: 'frame', channelId, url: 'data:image/jpeg;base64,…' }      one stamped frame
 *                  { type: 'data', channelId, url: 'data:text/plain;base64,…' }      lines, ending with a seal
 *                  { type: 'seal_resumed', channelIds }
 *   host → device  { type: 'seal_resume', streams: [{ channelId, seq, prev, counter, key, file?, bytes? }], reason }
 *
 * The keeper holds each group (the lines and frames since a seal) until its seal comes, and keeps it only when it
 * extends the file as it stands (seals.js checkSealGroup), because nobody can repair what the device signed. Then the
 * recorder gets the bytes (`onMedia`) and the lines (`onLines`) exactly as sent, and the seal goes to the host's anchors.
 * Otherwise nothing of it is kept, and every channel of the device is told where its file stands (`seal_resume`): one
 * stream may describe another (an index line names its frame's bytes). What the device sends before it answers
 * `seal_resumed` belongs to groups it dropped. A lost link is `onLink('lost')` once, never a line in the device's stream.
 * `key` is the key of the file's last seal: a device whose key is another (a reflashed unit) starts a new chain, with
 * prev null, after the file's last seq (docs/integrity.md § one key, one chain).
 *
 * A group outlives the link, and with a `store` (../seal-groups.mjs) the host too. A device whose link drops still holds
 * the group and sends its seal when it is back, so a device that declares its channels while a group waits is not told
 * to resume: its seal decides (kept, or refused and resumed). A group the store held for a file this keeper does not
 * record now (the host started again, into a new run) is finished in that file, and then the device is told where the
 * files it records into now stand.
 */
import { checkSealGroup } from '../../../domain/world/seals.js';
import { appendRecord } from '../../../domain/world/streams.js';
/** What a device sent since its last seal, held until that seal comes (the cloud recorder's bound). */
export const MAX_HELD_BYTES = 32 * 1024 * 1024;
const KEPT_SEALS = 256;
export const WIRE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PHYSICAL = { reality: 'physical', id: 'device' };
/** A data URL's bytes, or null. */
export function dataUrl(url) {
    const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(typeof url === 'string' ? url : '');
    if (!m)
        return null;
    try {
        return /;base64/.test(m[2]) ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    }
    catch {
        return null;
    }
}
/** Where a stream stands when nobody says (a new stream): no seq, no seal, no media bytes. */
const fresh = channel => ({ seq: 0, prev: null, counter: null, key: null, keys: {}, media: channel.medium === 'video' ? { file: 'video.mjpeg', bytes: 0 } : null });
const empty = () => ({ lines: [], media: [], bytes: 0 });
/**
 * `send(message)`: to the device, dropped by the transport while it has no link. `anchors`: the host's (`add(sealLine)`).
 * `onKept(sc)`: after each kept group (a frame request waits for one).
 */
export function createSealKeeper({ send, anchors = null, onKept = () => { }, store = null }) {
    const k = {
        /** Channel id → a group the store held for a file not recorded here now: { channel, at, mediaFile, held }. */
        orphans: new Map(),
        /** Why the device must be told where its files stand, once no group waits for its seal. */
        resumeDue: null,
        /** The ontology channels of the device's open sessions, by channel id. */
        channels: new Map(),
        /** Wire channel id → ontology channel id, from the device's declaration. */
        wire: new Map(),
        declared: false,
        declaredChannels: new Map(),
        chain: Promise.resolve(),
        /** Run fn after everything queued before it (the device's messages are handled in order). */
        queue(fn) {
            k.chain = k.chain.then(fn).catch(e => k.log(`! ${e.message}`));
            return k.chain;
        },
        log(line) { for (const sc of k.channels.values())
            sc.onLog(line); },
        /** What the store held when the keeper began: before any channel is added. */
        async restore() {
            for (const g of (await store?.restore()) ?? [])
                k.orphans.set(g.channel.id, g);
        },
        /**
         * One channel's session: { channel, stands?, at?, onLines, onMedia, onLink, onFrame, onLog, onStatus, … } → its
         * state. `at`: the stream's folder, which names the group in the store (none: the group is held in memory only).
         */
        add({ channel, stands = null, at = null, onLines = () => { }, onMedia = () => { }, onLink = () => { }, onFrame = () => { }, onLog = () => { }, onStatus = () => { }, ...rest }) {
            const sc = { ...rest, channel, at, stored: false, file: stands ?? fresh(channel), held: empty(), waiting: true, lost: false, mismatch: null, kept: new Map(), groups: 0, onLines, onMedia, onLink, onFrame, onLog, onStatus, status: 'waiting for the device' };
            sc.say = s => { sc.status = s; onStatus(s, false); };
            // The group the store held is this stream's: it continues here.
            const o = k.orphans.get(channel.id);
            if (o && at && o.at === at) {
                k.orphans.delete(channel.id);
                Object.assign(sc, { held: o.held, stored: true });
            }
            k.channels.set(channel.id, sc);
            k.compare(sc);
            return sc;
        },
        /** Whether a group waits for its seal: one of a file before a restart, or one in hand. */
        pending() {
            return k.orphans.size > 0 || [...k.channels.values()].some(sc => sc.held.lines.length || sc.held.media.length);
        },
        /** A channel opened while the device is connected: it learns where every file stands, once no group waits. */
        opened(reason) {
            if (k.pending())
                k.resumeDue = reason;
            else
                k.resumeAll(reason);
        },
        remove(channelId) { k.channels.delete(channelId); },
        /** The ontology channel a wire channel id names (its declared `channel.id`, else the same id). */
        byWire(wireId) { return k.channels.get(k.wire.get(wireId) ?? wireId) ?? null; },
        wireOf(sc) {
            for (const [w, c] of k.wire)
                if (c === sc.channel.id)
                    return w;
            return sc.channel.id;
        },
        /** A new link: nothing is kept until the device has declared its channels (or been told where they stand). */
        connected() {
            k.declared = false;
            for (const sc of k.channels.values()) {
                sc.waiting = true;
                if (sc.lost) {
                    sc.lost = false;
                    sc.onLink('back');
                }
                sc.say('connected · resuming');
            }
        },
        /**
         * The link is there or back on a transport the device does not dial (a serial port): the device may never learn
         * the host stopped, so no declaration need come. It learns where its files stand now, or, while a group waits for
         * its seal, once that seal has decided. Its channels are as they were: a declaration it does send replaces them.
         */
        linked(reason) {
            if (!k.pending())
                return k.resumeAll(reason);
            k.declared = true;
            k.resumeDue = reason;
            k.awaitSeal();
        },
        /** The link is gone: each channel's link is lost once. What is held waits for the device's seal. */
        lost() {
            k.declared = false;
            for (const sc of k.channels.values()) {
                sc.waiting = true;
                if (!sc.lost) {
                    sc.lost = true;
                    sc.onLink('lost');
                }
                sc.say('link lost · state unknown');
            }
        },
        /** One parsed message from the device. Returns false for a type this keeper does not take. */
        async message(m) {
            if (m?.type === 'channels' && Array.isArray(m.channels)) {
                k.declare(m.channels.slice(0, 64));
                return true;
            }
            if (m?.type === 'seal_resumed' && Array.isArray(m.channelIds)) {
                for (const w of m.channelIds.slice(0, 64)) {
                    const sc = typeof w === 'string' ? k.byWire(w) : null;
                    if (!sc)
                        continue;
                    sc.held = empty();
                    sc.waiting = false;
                    if (!sc.mismatch)
                        sc.say(`live · ${sc.groups} groups kept`);
                }
                return true;
            }
            if (m?.type !== 'frame' && m?.type !== 'data')
                return false;
            if (k.orphans.size) {
                // A group of a file before the restart waits: what comes is the device's chain on those files.
                const o = typeof m.channelId === 'string' && k.declared ? k.orphans.get(k.wire.get(m.channelId) ?? m.channelId) : null;
                if (o)
                    await k.orphanMessage(o, m);
                return true;
            }
            const sc = typeof m.channelId === 'string' ? k.byWire(m.channelId) : null;
            // Sent before the device took the last resume: it belongs to a group the device has dropped.
            if (!sc || sc.waiting || sc.mismatch)
                return true;
            const bytes = dataUrl(m.url);
            if (!bytes)
                return true;
            if (m.type === 'frame') {
                if (sc.channel.medium !== 'video')
                    return true;
                await k.stored(sc);
                sc.held.media.push(bytes);
                sc.held.bytes += bytes.length;
                if (sc.stored)
                    await store.media(sc.channel.id, bytes);
                sc.onFrame({ data: bytes.toString('base64'), format: 'jpeg', t: new Date().toISOString() });
            }
            else {
                let rest = [];
                for (const line of linesOf(bytes)) {
                    if (kindOf(line) === 'seal') {
                        sc.held.lines.push(...rest);
                        rest = [];
                        await k.keep(sc, line);
                        if (sc.waiting)
                            break;
                        continue;
                    }
                    rest.push(line);
                }
                if (rest.length && !sc.waiting) {
                    await k.stored(sc);
                    sc.held.lines.push(...rest);
                    sc.held.bytes += rest.reduce((n, l) => n + l.length, 0);
                    if (sc.stored)
                        await store.lines(sc.channel.id, rest);
                }
            }
            if (sc.held.bytes > MAX_HELD_BYTES)
                k.resumeAll(`more than ${MAX_HELD_BYTES} bytes with no seal`);
            return true;
        },
        /**
         * Before a group's first bytes go to the store: every channel of the device whose group is not stored yet begins
         * one there, with the stream it extends. A channel whose lines come with their seal (an index) has its group
         * stored too, so a restart finishes it in the file it extends.
         */
        async stored(sc) {
            if (!store || sc.stored)
                return;
            for (const x of k.channels.values())
                if (!x.stored && x.at && !x.mismatch) {
                    x.stored = true;
                    await store.open(x.channel, { at: x.at, mediaFile: x.file.media?.file ?? null });
                }
        },
        /** What the device sends on a channel whose group of a file before the restart waits. */
        async orphanMessage(o, m) {
            const bytes = dataUrl(m.url);
            if (!bytes)
                return;
            const id = o.channel.id;
            if (m.type === 'frame') {
                if (o.channel.medium !== 'video')
                    return;
                o.held.media.push(bytes);
                o.held.bytes += bytes.length;
                await store?.media(id, bytes);
            }
            else {
                const rest = [];
                for (const line of linesOf(bytes)) {
                    if (kindOf(line) === 'seal') {
                        o.held.lines.push(...rest);
                        await k.finish(o, line);
                        return;
                    }
                    rest.push(line);
                }
                o.held.lines.push(...rest);
                o.held.bytes += rest.reduce((n, l) => n + l.length, 0);
                await store?.lines(id, rest);
            }
            if (o.held.bytes > MAX_HELD_BYTES)
                k.resumeAll(`more than ${MAX_HELD_BYTES} bytes with no seal`);
        },
        /**
         * A group of a file before the restart, with its seal: kept in that file when it extends it as it stands on disk.
         * When none waits any more, the device is told where the files it records into now stand.
         */
        async finish(o, sealText) {
            const id = o.channel.id;
            k.orphans.delete(id);
            const refused = refusal(o.channel, [...o.held.lines, sealText]);
            const media = o.held.media.length ? Buffer.concat(o.held.media) : null;
            const check = refused ? null : await checkSealGroup({ lines: o.held.lines, media, seal: sealText, after: await store.standsAt(o.at, o.mediaFile) });
            if (!check?.ok) {
                const reason = refused ?? check.reason;
                k.log(`! the group held over the restart is refused, the device resumes where the files stand: ${reason}`);
                k.resumeAll(reason);
                return;
            }
            await store.appendAt(o.at, o.mediaFile, [...o.held.lines, sealText], media);
            await store.close(id);
            k.log(`${id}: the group held over the restart is kept in its file (seal ${check.record.seq})`);
            await anchors?.add(sealText);
            if (!k.orphans.size)
                k.resumeAll('the group held over the restart is kept; the files now are these');
        },
        /** The device's channels: what each wire id is, and whether it still says it seals what the definition says. */
        declare(list) {
            k.wire = new Map();
            const declared = new Map();
            for (const c of list) {
                const w = typeof c?.channelId === 'string' && WIRE_ID.test(c.channelId) ? c.channelId : null;
                if (!w)
                    continue;
                const ch = c.channel && typeof c.channel === 'object' ? c.channel : null;
                const id = typeof ch?.id === 'string' && WIRE_ID.test(ch.id) ? ch.id : w;
                k.wire.set(w, id);
                declared.set(id, ch);
            }
            k.declaredChannels = declared;
            for (const sc of k.channels.values())
                k.compare(sc);
            k.declared = true;
            if (!k.pending())
                return k.resumeAll('connected');
            // The device holds the group that waits here: it is not told to drop it, and its seal decides.
            k.awaitSeal();
        },
        /** A group waits: what the device sends is taken again, and its seal decides. */
        awaitSeal() {
            for (const sc of k.channels.values()) {
                sc.waiting = false;
                if (!sc.mismatch)
                    sc.say('live · a group waits for its seal');
            }
        },
        /** Whether the device declares a channel as its definition does: sealed by the device, the same medium. */
        compare(sc) {
            const ch = k.declaredChannels.get(sc.channel.id);
            sc.mismatch = !ch ? null
                : ch.seals !== 'device' ? `the device declares ${sc.channel.id} without seals: "device"; nothing of it is kept`
                    : ch.medium !== undefined && ch.medium !== sc.channel.medium ? `the device declares ${sc.channel.id} as ${ch.medium}, its definition as ${sc.channel.medium}; nothing of it is kept` : null;
            if (sc.mismatch) {
                sc.onLog(`! ${sc.mismatch}`);
                sc.say(sc.mismatch);
            }
        },
        /**
         * Tell the device where each file of its sealed channels stands, in one message, and drop what it sends on them
         * until it says it resumed. All of them at once: one stream may describe another.
         */
        resumeAll(reason) {
            const streams = [];
            k.orphans.clear();
            k.resumeDue = null;
            void store?.clear();
            for (const sc of k.channels.values()) {
                sc.held = empty();
                sc.stored = false;
                sc.waiting = true;
                const f = sc.file;
                streams.push({ channelId: k.wireOf(sc), seq: f.seq, prev: f.prev, counter: f.counter, key: f.key, ...(f.media ? { file: f.media.file, bytes: f.media.bytes } : {}) });
            }
            if (streams.length)
                send({ type: 'seal_resume', streams, reason: String(reason).slice(0, 300) });
        },
        async keep(sc, sealText) {
            const h = sc.held;
            sc.held = empty();
            const refused = refusal(sc.channel, [...h.lines, sealText]);
            const media = h.media.length ? Buffer.concat(h.media) : null;
            const check = refused ? null : await checkSealGroup({ lines: h.lines, media, seal: sealText, after: sc.file });
            if (!check?.ok) {
                const reason = refused ?? check.reason;
                sc.onLog(`! group refused, the device resumes where the files stand: ${reason}`);
                k.resumeAll(reason);
                return;
            }
            if (media)
                sc.onMedia(media);
            sc.onLines([...h.lines, sealText]);
            if (sc.stored) {
                sc.stored = false;
                await store.close(sc.channel.id);
            }
            const f = sc.file;
            f.seq = check.record.seq;
            f.prev = check.hash;
            f.counter = check.record.seal.counter;
            f.key = check.key;
            if (check.spki)
                f.keys = { ...f.keys, [check.key]: check.spki };
            if (f.media && media)
                f.media = { ...f.media, bytes: f.media.bytes + media.length };
            sc.kept.set(f.seq, check.hash);
            if (sc.kept.size > KEPT_SEALS)
                sc.kept.delete(sc.kept.keys().next().value);
            sc.groups++;
            if (!sc.mismatch)
                sc.say(`live · ${sc.groups} groups kept`);
            await anchors?.add(sealText);
            onKept(sc);
            if (k.resumeDue && !k.pending())
                k.resumeAll(k.resumeDue);
        }
    };
    return k;
}
/** A data message's lines (not UTF-8: one line no seal covers, so the next seal is refused and the device resumes). */
function linesOf(bytes) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n').filter(l => l.trim());
    }
    catch {
        return ['\u0000'];
    }
}
function kindOf(line) {
    try {
        return JSON.parse(line)?.kind ?? null;
    }
    catch {
        return null; // checked with its group
    }
}
/**
 * Why a group's lines may not be kept on the channel, or null. A device writes its own stream: every line is the
 * device's (a physical run's src), of a kind its channel takes.
 */
function refusal(channel, lines) {
    for (const line of lines) {
        try {
            const r = JSON.parse(line);
            if (r?.src !== 'device')
                return `a ${String(r?.src)} line on a device's sealed channel`;
            appendRecord([], r, { run: PHYSICAL, channel, device: true });
        }
        catch (e) {
            return `a line is not a record of ${channel.id}: ${e.message}`;
        }
    }
    return null;
}
