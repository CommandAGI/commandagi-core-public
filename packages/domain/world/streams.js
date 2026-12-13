/**
 * Devices, channels and streams (docs/devices.md). A device declares channels: named ways data goes into or comes
 * out of it. A stream is one channel of one unit recorded during one run. Each replica that records it writes its own
 * folder, a strand: runs/<run>/streams/<uid>.<channel>@<replica>/ (docs/sync.md § rule 2). A reader merges the strands
 * of one stream (sync.js mergeStrands). Records are plain JSON lines with one fold. This is not an event-sourcing
 * framework.
 */
import { mayAppend, validRef } from './refs.js';
import { resolveRef } from './addresses.js';
import { catalogFile, codeFile, isDesign, isWorld, realWorld } from './catalogs.js';
import { validateEncoding } from './bytes.js';
import { validateSeal, isErased } from './seals.js';
import { strandFolder, strandOf } from './sync.js';
import { validateJoints, validateCoupled, validateUnitCoupled } from './protocols/servo.js';
import { validateSyringe } from './protocols/labrat-servo-hub.js';
import { pipetteProblems } from './liquid.js';
import { workholdingProblems } from './machining.js';
import { boundsProblems, unitInterlocksOf } from './declared-bounds.js';
import { TACTILE, tactileChannelProblems, tactileEncoding } from './tactile.js';
import { mtconnectChannelProblems } from './protocols/mtconnect.js';
import { opcuaChannelProblems } from './protocols/opcua.js';
const ID = /^[a-z0-9][a-z0-9-]*$/;
const STREAM_ID = /^([a-z0-9][a-z0-9-]*)\.([a-z0-9][a-z0-9-]*)$/;
export const DIRS = ['in', 'out', 'duplex'];
export const MEDIA = ['records', 'video', 'audio', 'bytes'];
/** session: a hand connection; recipe: a recipe; thread: a run started to converse (a run with a conversation). */
export const RUN_KINDS = ['session', 'recipe', 'thread'];
/** Who may read a thread (run.json `visibility`): its owner and members, anyone with the link, or everyone. */
export const VISIBILITIES = ['private', 'unlisted', 'public'];
/** A thread's deliverable (run.json `result`): what its agent says it produced, with an optional ref to it. */
const validResult = r => !!r && typeof r === 'object' && !Array.isArray(r) && typeof r.summary === 'string' && r.summary.length <= 20000 &&
    (r.status === undefined || ['ok', 'error', 'cancelled'].includes(r.status)) && (r.ref === undefined || (typeof r.ref === 'string' && r.ref.length <= 1000)) &&
    typeof r.t === 'string' && !Number.isNaN(Date.parse(r.t)) && Object.keys(r).every(k => ['summary', 'status', 'ref', 't'].includes(k));
/** `seal`: a signed checkpoint over the records and media before it (seals.js, docs/integrity.md). */
export const KINDS = ['command', 'event', 'ack', 'reply', 'state', 'evidence', 'note', 'seal'];
/** Which record kinds a channel direction carries (from the device's side: in = into the device). */
export const KINDS_BY_DIR = { in: ['command', 'event', 'note', 'seal'], out: ['event', 'ack', 'reply', 'state', 'evidence', 'note', 'seal'], duplex: KINDS };
const SOURCES = ['device', 'sim', 'operator'];
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const HLC = /^\d{15}-\d{5}$/;
/** A device definition's channels (any number; none for passive things). Keeps unknown formats. */
export function validateChannels(channels, { recorded = false } = {}) {
    if (channels === undefined)
        return [];
    if (!Array.isArray(channels))
        throw Error('channels must be a list');
    const ids = new Set();
    for (const c of channels) {
        if (!ID.test(c?.id ?? ''))
            throw Error(`invalid channel id ${c?.id}`);
        if (ids.has(c.id))
            throw Error(`duplicate channel ${c.id}`);
        ids.add(c.id);
        if (!DIRS.includes(c.dir))
            throw Error(`channel ${c.id}: dir must be in, out or duplex`);
        if (!MEDIA.includes(c.medium))
            throw Error(`channel ${c.id}: medium must be one of ${MEDIA.join(', ')}`);
        if (typeof c.format !== 'string' || !c.format)
            throw Error(`channel ${c.id}: format required`);
        if (c.transport !== undefined && (typeof c.transport !== 'string' || !c.transport))
            throw Error(`channel ${c.id}: transport must be a name`);
        // A device that seals what it records itself (docs/integrity.md): it alone writes the stream, so only out channels.
        if (c.seals !== undefined && (c.seals !== 'device' || c.dir !== 'out'))
            throw Error(`channel ${c.id}: seals is 'device', on an out channel only`);
        if (c.encoding !== undefined)
            try {
                validateEncoding(c.encoding);
            }
            catch (e) {
                throw Error(`channel ${c.id}: ${e.message}`);
            }
        // A tactile skin (tactile.js): a grid of taxels on one face of a link, its frames written from the grid.
        // A stream's own copy of its channel (validateStream) has no skin: its encoding says the grid's shape and unit.
        if ((c.format === TACTILE && !recorded) || c.skin !== undefined) {
            const problems = c.format === TACTILE ? tactileChannelProblems(c) : ['skin is on a tactile channel only'];
            if (problems.length)
                throw Error(`channel ${c.id}: ${problems.join('; ')}`);
        }
        // A camera's lens: the diagonal field of view and the shape of its frame. What the view draws and the world's
        // test reads; a channel with none has no declared field (nothing is assumed).
        if (c.fieldOfViewDeg !== undefined && (!Number.isFinite(c.fieldOfViewDeg) || !(c.fieldOfViewDeg > 0 && c.fieldOfViewDeg < 180)))
            throw Error(`channel ${c.id}: fieldOfViewDeg is an angle in degrees, above 0 and below 180`);
        if (c.frameAspect !== undefined && (!Array.isArray(c.frameAspect) || c.frameAspect.length !== 2 || c.frameAspect.some(x => !(Number.isFinite(x) && x > 0))))
            throw Error(`channel ${c.id}: frameAspect is two positive numbers (width, height)`);
        // What a servo-bus session does to torque at open and close (docs/devices.md § servo-bus). Absent = torque-off.
        if (c.release !== undefined && (c.format !== 'servo-bus' || !['hold', 'torque-off'].includes(c.release)))
            throw Error(`channel ${c.id}: release must be hold or torque-off, on a servo-bus channel only`);
        // Limits across joints that the driver holds (docs/formats.md § coupled limits), checked against the joint map.
        if (c.coupled !== undefined) {
            if (c.format !== 'servo-bus')
                throw Error(`channel ${c.id}: coupled is on a servo-bus channel only`);
            try {
                validateCoupled(validateJoints(c.joints), c.coupled);
            }
            catch (e) {
                throw Error(`channel ${c.id}: ${e.message}`);
            }
        }
        // A machine cell's controllers (docs/devices.md § MTConnect, § OPC UA): what the channel reads and writes, by name.
        // A stream's own copy of its channel (validateStream) keeps only its id, dir, medium and format.
        if ((c.format === 'mtconnect' || c.format === 'opc-ua') && !recorded) {
            const problems = c.format === 'mtconnect' ? mtconnectChannelProblems(c) : opcuaChannelProblems(c);
            if (problems.length)
                throw Error(`channel ${c.id}: ${problems.join('; ')}`);
        }
        // The bounds the admission gate holds every command to, driver or not (declared-bounds.js).
        const boundErrors = boundsProblems(c.bounds);
        if (boundErrors.length)
            throw Error(`channel ${c.id}: ${boundErrors.join('; ')}`);
        // The rate a G0 moves at on this machine (mm/min; GRBL's $110): what the G-code simulator times a rapid by.
        if (c.rapidMmPerMin !== undefined && (c.format !== 'gcode-chat' || !(typeof c.rapidMmPerMin === 'number' && Number.isFinite(c.rapidMmPerMin) && c.rapidMmPerMin > 0)))
            throw Error(`channel ${c.id}: rapidMmPerMin is a rate above 0 (mm/min), on a gcode-chat channel only`);
        // The spindle fitted to this machine (docs/devices.md § channels): the motor's own maximum rpm, which the GRBL
        // driver holds even when the controller's $30 was set higher. Declared, never guessed; GRBL only, because it is
        // the driver that holds the bound. Its power is the definition's (`process.mill.spindle_power_w`).
        if (c.spindle !== undefined) {
            const s = c.spindle;
            if (c.format !== 'gcode-chat' || c.dialect !== 'grbl' || !s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).join() !== 'maxRpm' || !(typeof s.maxRpm === 'number' && Number.isFinite(s.maxRpm) && s.maxRpm > 0))
                throw Error(`channel ${c.id}: spindle is { maxRpm }, a positive number, on a GRBL gcode-chat channel only`);
        }
        // What holds the stock on a mill and the tool in it, as a world declares them (machining.js): the admission gate
        // refuses a program that strikes them, and the twin removes the stock along the program.
        if (c.workholding !== undefined) {
            const problems = c.format === 'gcode-chat' || c.format === 'linuxcnc-rsh' ? workholdingProblems(c.workholding) : ['workholding is on a channel that runs G-code programs (gcode-chat, linuxcnc-rsh)'];
            if (problems.length)
                throw Error(`channel ${c.id}: ${problems.join('; ')}`);
        }
        // A plunger's tip, as a world places it: the unit whose tool carries it and the tip's definition (liquid.js).
        if (c.pipette !== undefined) {
            const problems = c.syringe === undefined ? ['pipette is on a channel that declares its syringe'] : pipetteProblems(c.pipette);
            if (problems.length)
                throw Error(`channel ${c.id}: ${problems.join('; ')}`);
        }
        // What LabRat wires to the servo hub's continuous channel: the syringe plunger (protocols/labrat-servo-hub.js),
        // which the hub simulator moves. The firmware knows nothing of it; only a simulated run reads it.
        if (c.syringe !== undefined) {
            if (c.format !== 'json-records' || c.dialect !== 'labrat-servo-hub')
                throw Error(`channel ${c.id}: syringe is on a labrat-servo-hub channel only`);
            try {
                validateSyringe(c.syringe);
            }
            catch (e) {
                throw Error(`channel ${c.id}: ${e.message}`);
            }
        }
        // What a simulator reports for this channel (adapters/drivers/simulate.js): a `state` channel's values, a
        // `firmware` channel's running image. Only a simulated run reads it; a driver never does.
        if (c.simulated !== undefined) {
            const s = c.simulated, okValues = v => v === undefined || (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'number' && Number.isFinite(x)));
            if (!s || typeof s !== 'object' || Array.isArray(s) || !okValues(s.values))
                throw Error(`channel ${c.id}: simulated is { values?: { name: number }, firmware?: { sha256, version? } }`);
            if (s.firmware !== undefined && (c.format !== 'firmware' || !/^[0-9a-f]{64}$/.test(s.firmware?.sha256 ?? '')))
                throw Error(`channel ${c.id}: simulated.firmware is { sha256 (64 lowercase hex), version? }, on a firmware channel only`);
        }
        // Where the state's x, y, z put the tool in the model's frame (core/pose.js). Declared, never guessed.
        if (c.tool !== undefined && (!Array.isArray(c.tool?.origin_mm) || c.tool.origin_mm.length !== 3 || !c.tool.origin_mm.every(Number.isFinite) || (c.tool.sign !== undefined && (!Array.isArray(c.tool.sign) || c.tool.sign.length !== 3 || !c.tool.sign.every(v => v === 1 || v === -1)))))
            throw Error(`channel ${c.id}: tool needs origin_mm [x, y, z] (and sign [±1, ±1, ±1] if an axis runs backwards)`);
        // Where the lens is in the model's frame, so the view can draw the frame and the world's test read what it sees (world/lens.js).
        if (c.lensAtMm !== undefined && (c.fieldOfViewDeg === undefined || !Array.isArray(c.lensAtMm) || c.lensAtMm.length !== 3 || !c.lensAtMm.every(Number.isFinite)))
            throw Error(`channel ${c.id}: lensAtMm is [x, y, z] in millimetres, on a channel that declares fieldOfViewDeg`);
    }
    return channels;
}
/** A unit's channels: its definition's, with per-unit tuning by id. A unit cannot add channels or change transports. */
export function channelsOf(def, unit = {}) {
    const base = validateChannels(def?.channels);
    const tweaks = new Map((unit.channels ?? []).map(c => [c.id, c]));
    for (const [id, t] of tweaks) {
        const c = base.find(c => c.id === id);
        if (!c)
            throw Error(`unit ${unit.uid}: channel ${id} is not declared by device ${def?.id}`);
        if (t.transport !== undefined && t.transport !== c.transport)
            throw Error(`unit ${unit.uid}: channel ${id} cannot change its transport`);
    }
    const channels = validateChannels(base.map(c => tweaks.has(c.id) ? { ...c, ...tweaks.get(c.id), id: c.id, dir: c.dir, medium: c.medium } : c));
    // A definition's limits across its servo buses hold against the unit's own (tuned) joint maps, or no channel opens.
    validateUnitCoupled(channels, def?.coupled, def);
    const limits = programLimitsOf(def);
    return limits.length ? channels.map(c => PROGRAM_FORMATS.has(c.format) ? { ...c, programLimits: limits } : c) : channels;
}
/** The formats whose programs are G-code, so that a definition's travel can hold them (admission.js `programReach`). */
const PROGRAM_FORMATS = new Set(['gcode-chat', 'linuxcnc-rsh', 'print-job']);
/** Where a definition declares how far its machine reaches, one row per process (docs/devices.md § the admission gate). */
const PROCESS_REACH = [['mill', 'travel_mm'], ['laser', 'bed_mm'], ['print', 'build_mm']];
/**
 * What a definition's programs are held to: [{ of: 'process.mill.travel_mm', mm: [x, y, z?], from? }], every process
 * it declares, since a channel does not say which head it drives. `from` is the process's `travel_from`: where the
 * machine's home, or a position declared with no `at`, stands in that reach, 'min' | 'max' or one per axis. A definition
 * that declares none gives [].
 */
export function programLimitsOf(def) {
    return PROCESS_REACH.flatMap(([process, key]) => {
        const row = def?.process?.[process], mm = row?.[key];
        return Array.isArray(mm) ? [{ of: `process.${process}.${key}`, mm, ...(row.travel_from !== undefined ? { from: row.travel_from } : {}) }] : [];
    });
}
/**
 * A unit's coupled limits across its servo buses (the definition's `coupled`, docs/formats.md § coupled limits), checked
 * against its tuned joint maps, each joint named `<channel>.<joint>`. Whoever holds the unit's buses checks them
 * (adapters/drivers/unit-buses.js).
 */
export const unitCoupledOf = (def, unit = {}) => validateUnitCoupled(channelsOf(def, unit), def?.coupled, def);
/**
 * A unit's stream is <uid>.<channel>. The run's own streams (its conversation) have no unit; their channel alone names
 * them (streams/chat/). `uid` null means the run's own.
 */
export const streamId = (uid, channel) => { if (uid === null || uid === undefined) {
    if (!ID.test(channel ?? ''))
        throw Error(`invalid run stream ${channel}`);
    return channel;
} const id = `${uid}.${channel}`; parseStreamId(id); return id; };
/**
 * A folder under streams/, `<stream>@<replica>`: a unit's stream (<uid>.<channel>) or one of the run's own (<channel>,
 * unit null), as the replica that wrote it recorded it. → { unit, channel, stream, replica }
 */
export function parseStreamDir(name) {
    const at = strandOf(name);
    if (!at)
        throw Error(`invalid stream folder ${name} (expected <stream>@<replica>)`);
    const id = ID.test(at.stream) && !at.stream.includes('.') ? { unit: null, channel: at.stream } : parseStreamId(at.stream);
    return { ...id, stream: at.stream, replica: at.replica };
}
export function parseStreamId(id) {
    const m = STREAM_ID.exec(id ?? '');
    if (!m)
        throw Error(`invalid stream id ${id} (expected <unit>.<channel>)`);
    return { unit: m[1], channel: m[2] };
}
/** 2026-09-27T21:04:05.123Z -> 20260927T210405Z (run ids start with it). */
export const stamp = t => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
/**
 * A media stream's one growing file. `mjpeg` is concatenated JPEG frames, each stamped with its capture time in a
 * JPEG comment (`t=<ISO>`): what a host-wire camera or screen sends (JPEG frames). The cloud thread that terminates
 * the host's socket records it as it arrived (the thread cannot encode video). An audio stream that a cloud thread
 * records is the host's clips appended whole (`audio.webm`, `.ogg`, `.wav` or `.mp4` by the clips' container; clips.js).
 * Each clip's `<channel>-at` timing record gives its place.
 */
export const MEDIA_FORMATS = ['webm', 'mp4', 'mjpeg', 'ogg', 'wav'];
/**
 * The MSE type of a growing WebM from its first bytes (the codec ids in its track entries: what a MediaRecorder wrote),
 * so a player elsewhere can append it as it grows. → e.g. `video/webm; codecs="vp9,opus"`, or null when the header does
 * not name a codec that this function knows (then a player plays the file only whole and never guesses).
 */
export function webmType(head) {
    const b = head instanceof Uint8Array ? head : new Uint8Array(head ?? []);
    if (b.length < 4 || b[0] !== 0x1a || b[1] !== 0x45 || b[2] !== 0xdf || b[3] !== 0xa3)
        return null;
    const text = String.fromCharCode(...b.subarray(0, Math.min(b.length, 8192)));
    const ids = [['V_VP9', 'vp9'], ['V_VP8', 'vp8'], ['V_AV1', 'av01.0.08M.08'], ['A_OPUS', 'opus'], ['A_VORBIS', 'vorbis']].filter(([id]) => text.includes(id)).map(([, c]) => c);
    if (!ids.length)
        return null;
    return `${ids.some(c => !['opus', 'vorbis'].includes(c)) ? 'video' : 'audio'}/webm; codecs="${ids.join(',')}"`;
}
/**
 * The MSE type of a growing fragmented MP4 from its first bytes: the codec each track's sample entry names in the `moov`
 * (avc1 → `avc1.PPCCLL` from its avcC, av01 from its av1C, mp4a → `mp4a.40.<object type>` from its esds, Opus → `opus`),
 * so a player elsewhere can append it as it grows (what Safari's MediaRecorder writes; Chrome's too, for mp4). → e.g.
 * `video/mp4; codecs="avc1.64001F,mp4a.40.2"`. null while the moov is not whole yet, when this function does not know a
 * track's codec (HEVC, …), or when it is not an MP4: then a player plays the file only whole and never guesses.
 */
export function mp4Type(head) {
    const b = head instanceof Uint8Array ? head : new Uint8Array(head ?? []);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const ascii = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
    // The whole boxes in [from, to): a box that runs past `to` (not all read yet) ends the walk.
    const boxes = (from, to) => {
        const out = [];
        for (let i = from; i + 8 <= to;) {
            let size = dv.getUint32(i), body = i + 8;
            if (size === 1) {
                if (i + 16 > to)
                    break;
                size = Number(dv.getBigUint64(i + 8));
                body = i + 16;
            }
            else if (size === 0)
                size = to - i;
            if (size < body - i || i + size > to)
                break;
            out.push({ type: ascii(i + 4, 4), body, end: i + size });
            i += size;
        }
        return out;
    };
    const top = boxes(0, b.length);
    if (top[0]?.type !== 'ftyp' && top[0]?.type !== 'moov')
        return null;
    const moov = top.find(x => x.type === 'moov');
    if (!moov)
        return null;
    const find = (parent, ...path) => path.reduce((boxesHere, type) => boxesHere.flatMap(x => boxes(x.body, x.end).filter(y => y.type === type)), [parent]);
    const codecs = [];
    let video = false;
    for (const stsd of find(moov, 'trak', 'mdia', 'minf', 'stbl', 'stsd')) {
        // version and flags (4), entry count (4), then the sample entries.
        for (const entry of boxes(stsd.body + 8, stsd.end)) {
            const hex = (...v) => v.map(x => x.toString(16).toUpperCase().padStart(2, '0')).join('');
            if (entry.type === 'avc1' || entry.type === 'avc3') {
                const avcC = boxes(entry.body + 78, entry.end).find(x => x.type === 'avcC');
                if (!avcC || avcC.end - avcC.body < 4)
                    return null;
                codecs.push(`${entry.type}.${hex(b[avcC.body + 1], b[avcC.body + 2], b[avcC.body + 3])}`);
                video = true;
            }
            else if (entry.type === 'av01') {
                const c = boxes(entry.body + 78, entry.end).find(x => x.type === 'av1C');
                if (!c || c.end - c.body < 4)
                    return null;
                const profile = b[c.body + 1] >> 5, level = b[c.body + 1] & 31, tier = b[c.body + 2] >> 7, high = (b[c.body + 2] >> 6) & 1, twelve = (b[c.body + 2] >> 5) & 1;
                codecs.push(`av01.${profile}.${String(level).padStart(2, '0')}${tier ? 'H' : 'M'}.${String(twelve ? 12 : high ? 10 : 8).padStart(2, '0')}`);
                video = true;
            }
            else if (entry.type === 'mp4a') {
                const esds = boxes(entry.body + 28, entry.end).find(x => x.type === 'esds');
                if (!esds)
                    return null;
                // version and flags (4), then descriptors: 0x03 ES (id 2, flags 1), 0x04 decoder config (object type 1, …), 0x05 specific info.
                let i = esds.body + 4;
                const tag = () => { const t = b[i++]; let n = 0; for (let k = 0; k < 4; k++) {
                    const c = b[i++];
                    n = (n << 7) | (c & 0x7f);
                    if (!(c & 0x80))
                        break;
                } return { t, n }; };
                let d = tag();
                if (d.t !== 0x03)
                    return null;
                i += 3;
                d = tag();
                if (d.t !== 0x04)
                    return null;
                const oti = b[i];
                i += 13;
                d = tag();
                if (oti === 0x40 && d.t === 0x05 && d.n >= 1)
                    codecs.push(`mp4a.40.${b[i] >> 3}`);
                else if (oti === 0x6b)
                    codecs.push('mp3');
                else
                    return null;
            }
            else if (entry.type === 'Opus')
                codecs.push('opus');
            else
                return null;
        }
    }
    return codecs.length ? `${video ? 'video' : 'audio'}/mp4; codecs="${codecs.join(',')}"` : null;
}
/**
 * Where a stream's files are. A video/audio stream is ONE ordinary file (video.webm, audio.mp4) that grows while it
 * records. A bytes stream grows data.bin. Beside a media file or data.bin, records.jsonl holds what the bytes cannot
 * say (a raw capture's timing, what went into the channel: a terminal's input, docs/worlds-and-runs.md; the seals over
 * the bytes, docs/integrity.md). The writer creates it only when the stream has records.
 * `replica` is the id of the replica that writes these files (a host's id, `cloud`, a browser's id): the folder is its
 * strand, and no other replica ever writes there (docs/sync.md § rule 2).
 */
export function streamPaths(run, uid, channel, replica, medium = 'records', format = null, runDir = `runs/${run}`) {
    if (!ID.test(run))
        throw Error(`invalid run id ${run}`);
    const dir = `${runDir}/streams/${strandFolder(streamId(uid, channel), replica)}`;
    const media = medium === 'video' || medium === 'audio';
    if (media && !MEDIA_FORMATS.includes(format))
        throw Error(`a ${medium} stream needs a format: ${MEDIA_FORMATS.join(' or ')}`);
    return { dir, meta: `${dir}/stream.json`, records: `${dir}/records.jsonl`, media: media ? `${dir}/${medium}.${format}` : null, ...(medium === 'bytes' ? { data: `${dir}/data.bin` } : {}), input: `${dir}/input` };
}
/** The name of a media stream's one file: `video.<format>` or `audio.<format>`. */
export function mediaFileName(medium, format) {
    if (!MEDIA_FORMATS.includes(format))
        throw Error(`a ${medium} stream needs a format: ${MEDIA_FORMATS.join(' or ')}`);
    return `${medium}.${format}`;
}
/**
 * The video stream of FRAMES a channel's driver yields beside its records (a CDP tab's screencast on the tab's
 * `cdp` records channel): `<channel>-video`, one growing video file, out of the device. The channel's records stay
 * its records. The picture is its own stream, so a run keeps both and never folds one into the other.
 */
export const framesChannelOf = channel => ({ id: `${channel.id}-video`, dir: 'out', medium: 'video', format: 'video' });
/** Where a run's members are: who joined and left while it ran (units, people, agents). */
export const membersPath = (run, runDir = `runs/${run}`) => { if (!ID.test(run ?? ''))
    throw Error(`invalid run id ${run}`); return `${runDir}/members.jsonl`; };
/** Whether `ref` names a world file (`world.tsx`): a relative path or an address. A world's name or id names nothing. */
export const worldFileRef = ref => validRef(ref) && catalogFile('worlds', ref.split('/').pop());
/** What a run is: real hardware recorded it, or a simulator did (run.json `reality`). */
export const REALITIES = ['physical', 'simulation'];
/**
 * The title a thread its person did not name takes from the first words they say in it: the first line, cut at 80
 * characters. Erasing that message drops the title too (local-host erase.mjs), so this is the one rule for both.
 */
export function titleFromWords(text) {
    const first = String(text ?? '').trim().split('\n')[0].trim();
    return first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
}
/**
 * run.json (docs/worlds-and-runs.md § runs): `of` is a ref to the file the run is of (a world, a 3D document, a study,
 * a schematic, a script …; `../../world.tsx` beside it, or any address; docs/addresses.md); a conversation about
 * nothing names none. `reality` is what the run is. The run's home writes it once, before the run's first device or
 * simulator record, and nothing changes it: a reader of evidence reads it here, never through the file the run is of.
 * `from` is the run and moment it forked from (`run` a ref to that run's run.json).
 */
export function validateRun(run) {
    if (!run || !ID.test(run.id ?? ''))
        throw Error('invalid run id');
    if (run.of !== undefined && !validRef(run.of))
        throw Error(`run ${run.id}: of must be a ref to the file the run is of, not ${JSON.stringify(run.of).slice(0, 120)}`);
    if (run.reality !== undefined && !REALITIES.includes(run.reality))
        throw Error(`run ${run.id}: reality must be physical or simulation`);
    if (!RUN_KINDS.includes(run.kind))
        throw Error(`run ${run.id}: kind must be session, recipe or thread`);
    if (!time(run.started) || (run.ended !== undefined && (!time(run.ended) || Date.parse(run.ended) < Date.parse(run.started))))
        throw Error(`run ${run.id}: invalid started/ended`);
    // Lineage: the run and moment this one forked from (a simulation starts with the folded state there).
    if (run.from !== undefined && (!validRef(run.from?.run) || !time(run.from.t)))
        throw Error(`run ${run.id}: from must be { run: <a ref to another run's run.json>, t: <ISO time> }`);
    // A child workflow run names the run whose step called it (docs/workflows.md § the run): one link per step of a tree
    // of runs, so a reader counts the tree without reading a stream.
    if (run.parent !== undefined && (!validRef(run.parent?.run) || typeof run.parent.step !== 'string' || !run.parent.step))
        throw Error(`run ${run.id}: parent must be { run: <a ref to the run whose step called it>, step: <the step's id> }`);
    // How a simulation ran, so that a later run can simulate it again: the simulator's driver id and its settings.
    if (run.simulator !== undefined && (typeof run.simulator?.driver !== 'string' || !run.simulator.driver || (run.simulator.settings !== undefined && (!run.simulator.settings || typeof run.simulator.settings !== 'object' || Array.isArray(run.simulator.settings) || !Object.values(run.simulator.settings).every(v => Number.isFinite(v) || typeof v === 'string' || typeof v === 'boolean')))))
        throw Error(`run ${run.id}: simulator must be { driver, settings? } with plain settings values`);
    if (run.simulator !== undefined && run.reality !== 'simulation')
        throw Error(`run ${run.id}: a simulator runs only in a simulated run (reality: simulation)`);
    // A surrogate's run names the model that stepped it, so no reader takes its frames for a simulator's.
    if (run.simulator?.driver === 'surrogate' && !(typeof run.simulator.settings?.model === 'string' && run.simulator.settings.model))
        throw Error(`run ${run.id}: a surrogate's run names its model (simulator.settings.model)`);
    if (run.title !== undefined && (typeof run.title !== 'string' || run.title.length > 300))
        throw Error(`run ${run.id}: title must be a short text`);
    // A thread's own fields (docs/sync.md § S4): what a person reads and edits of it. The file is their truth; the
    // platform's thread row is an index of them.
    if (run.thread !== undefined && (typeof run.thread !== 'string' || !run.thread || run.thread.length > 300))
        throw Error(`run ${run.id}: thread must be the id the platform knows the thread by`);
    if (run.visibility !== undefined && !VISIBILITIES.includes(run.visibility))
        throw Error(`run ${run.id}: visibility must be one of ${VISIBILITIES.join(', ')}`);
    if (run.description !== undefined && (typeof run.description !== 'string' || run.description.length > 5000))
        throw Error(`run ${run.id}: description must be a text of at most 5000 characters`);
    if (run.result !== undefined && !validResult(run.result))
        throw Error(`run ${run.id}: result must be { summary, status?: ok | error | cancelled, ref?, t }`);
    // A thread's settings (docs/worlds-and-runs.md § a thread's configuration): whether its object records what its
    // devices send, the credits its perception may spend, where it is, and the thread it hangs under.
    if (run.recordStreams !== undefined && typeof run.recordStreams !== 'boolean')
        throw Error(`run ${run.id}: recordStreams must be true or false`);
    if (run.perceptionBudget !== undefined && !(Number.isFinite(run.perceptionBudget) && run.perceptionBudget >= 0))
        throw Error(`run ${run.id}: perceptionBudget must be a number of credits, 0 or more`);
    if (run.geo !== undefined && !(run.geo && Number.isFinite(run.geo.lat) && Number.isFinite(run.geo.lng) && Math.abs(run.geo.lat) <= 90 && Math.abs(run.geo.lng) <= 180 && (run.geo.label === undefined || (typeof run.geo.label === 'string' && run.geo.label.length <= 300))))
        throw Error(`run ${run.id}: geo must be { lat, lng, label? } in degrees`);
    if (run.parentThread !== undefined && (typeof run.parentThread !== 'string' || !run.parentThread || run.parentThread.length > 300))
        throw Error(`run ${run.id}: parentThread must be the id the platform knows the parent thread by`);
    // The approved proposal a physical run acts under (docs/suggestions.md § proposals): a ref to its task file. A
    // simulated run is a sketch, which its proposal names (one direction).
    if (run.proposal !== undefined && !(validRef(run.proposal) && codeFile('\\.task', 'i').test(run.proposal)))
        throw Error(`run ${run.id}: proposal must be a ref to the proposal's task file (<name>.task.tsx)`);
    if (run.proposal !== undefined && run.reality !== 'physical')
        throw Error(`run ${run.id}: a simulated run is a sketch, which its proposal names; only a physical run names its proposal`);
    // The test plan (docs/testplans.md) or the firmware rollout (docs/firmware-updates.md) a run of a world carries out:
    // a ref to its file. The run stays the world's, so a unit still joins it only as its reality allows.
    if (run.testplan !== undefined && !(validRef(run.testplan) && codeFile('\\.testplan', 'i').test(run.testplan)))
        throw Error(`run ${run.id}: testplan must be a ref to the plan's file (<name>.testplan.tsx)`);
    if (run.rollout !== undefined && !(validRef(run.rollout) && codeFile('\\.rollout', 'i').test(run.rollout)))
        throw Error(`run ${run.id}: rollout must be a ref to the rollout's file (<name>.rollout.tsx)`);
    if (run.testplan !== undefined && run.rollout !== undefined)
        throw Error(`run ${run.id}: a run carries out one test plan or one rollout, not both`);
    return run;
}
/**
 * A run of a file: its `of`, read at `at` (the run.json's address), names that file (`file.address`). A design has
 * simulated runs only. A world has both: its physical runs reach its units' hardware, its simulated runs are its twin.
 * Any other file (a study, a script …) or none has simulated runs, or a physical run that no unit joins (data from the
 * world outside, a market feed): only a world's unit reaches hardware (unitMayJoin). `file` is null for a run of
 * nothing.
 */
export function validateRunOf(run, file, { at } = {}) {
    validateRun(run);
    if (at && file?.address && (run.of === undefined || resolveRef(at, run.of) !== file.address))
        throw Error(`run ${run.id} is of ${run.of === undefined ? 'nothing' : resolveRef(at, run.of)}, not ${file.address}`);
    if (run.reality === 'physical' && isDesign(file))
        throw Error(`run ${run.id}: a design has simulated runs only (${file.address})`);
    return run;
}
/**
 * Whether a unit may join this run of `file`: the run says its reality first, and a physical run's units are a
 * world's (the hardware gate is the world's file: a person's explicit line that these units are real).
 * → null, or why not.
 */
export function unitMayJoin(run, file) {
    if (!run?.reality)
        return `run ${run?.id} says no reality yet: say physical or simulation before a unit joins`;
    if (run.reality === 'physical' && !isWorld(file))
        return `run ${run.id}: a unit reaches hardware only in a physical run of a physical world, not of ${file?.address ?? 'nothing'}`;
    return null;
}
/** stream.json for one channel of one unit, opened now in this run. */
export function openStream(run, unit, channel, t, { format, encoding } = {}) {
    validateRun(run);
    validateChannels([channel]);
    const media = channel.medium === 'video' || channel.medium === 'audio';
    const enc = channel.medium === 'bytes' ? encoding ?? channel.encoding ?? (channel.format === TACTILE ? tactileEncoding(channel.skin) : undefined) : undefined;
    if (channel.medium === 'bytes' && !enc)
        throw Error(`a bytes stream needs an encoding (frames or raw): channel ${channel.id}`);
    // `seals`: who seals the stream is part of what it is, so a recorder that takes the run up from its files knows a
    // device's chain from its own without guessing by key (docs/integrity.md § one key, one chain).
    return validateStream({ run: run.id, ...(unit ? { unit: unit.uid, device: unit.device } : {}), channel: channel.id, dir: channel.dir, medium: channel.medium, format: channel.format, ...(channel.seals ? { seals: channel.seals } : {}), ...(media ? { file: mediaFileName(channel.medium, format) } : {}), ...(enc ? { encoding: enc } : {}), started: t }, run);
}
export function validateStream(s, run) {
    if (!s || s.run !== run?.id)
        throw Error('stream belongs to another run');
    const id = streamId(s.unit ?? null, s.channel);
    validateChannels([{ id: s.channel, dir: s.dir, medium: s.medium, format: s.format, ...(s.seals !== undefined ? { seals: s.seals } : {}) }], { recorded: true });
    if (!time(s.started) || (s.ended !== undefined && (!time(s.ended) || Date.parse(s.ended) < Date.parse(s.started))))
        throw Error(`stream ${id}: invalid started/ended`);
    if (s.medium === 'bytes')
        validateEncoding(s.encoding);
    if (s.format === TACTILE && !(s.medium === 'bytes' && s.encoding?.shape?.length === 2 && s.encoding.unit === 'kPa'))
        throw Error(`stream ${id}: a tactile stream's frames declare the grid's shape [rows, cols] and the unit kPa`);
    if (s.spans !== undefined) {
        // The spans it was bound: in order, each ended before the next starts; only the last may be open.
        if (!Array.isArray(s.spans) || !s.spans.length || s.spans[0]?.started !== s.started)
            throw Error(`stream ${id}: spans must start with the stream`);
        let last = -Infinity;
        s.spans.forEach((sp, i) => {
            const a = Date.parse(sp?.started), b = sp?.ended === undefined ? null : Date.parse(sp.ended);
            if (!time(sp?.started) || a < last || (b !== null && (!time(sp.ended) || b < a)) || (b === null && i < s.spans.length - 1))
                throw Error(`stream ${id}: invalid span ${i + 1}`);
            last = b ?? a;
        });
        if (s.ended !== s.spans.at(-1).ended)
            throw Error(`stream ${id}: ended must be the last span's end`);
    }
    return s;
}
/** Close a stream: write `ended`, and close its open span (if it keeps spans) with it. */
export const closeStream = (s, t) => ({ ...s, ended: t, ...(s.spans ? { spans: s.spans.map((sp, i) => i === s.spans.length - 1 && sp.ended === undefined ? { ...sp, ended: t } : sp) } : {}) });
/**
 * Close a stream whose link was lost: its open span ends at the last thing known about it (`knownUntil`), marked
 * interrupted, and so does the stream. What happened after that is unknown, never "bound and quiet".
 */
export function interruptStream(s, knownUntil) {
    const spans = s.spans ?? [{ started: s.started }];
    const last = spans.at(-1);
    const end = knownUntil && Date.parse(knownUntil) >= Date.parse(last.started) ? knownUntil : last.started;
    return { ...s, ended: end, spans: [...spans.slice(0, -1), { ...last, ended: end, interrupted: true }] };
}
/**
 * A unit rejoins: the same stream folder continues (seq keeps increasing), `ended` is cleared and a new span opens.
 * A span that never closed (the link was lost: interrupted) ends at the last thing known about it (`knownUntil`, its
 * last record) and gets `interrupted`. The gap after it stays visible; nothing papers over it.
 */
export function rejoinStream(s, t, { knownUntil } = {}) {
    const spans = s.spans ?? [{ started: s.started, ...(s.ended ? { ended: s.ended } : {}) }];
    const last = spans.at(-1);
    const closed = last.ended !== undefined ? spans : [...spans.slice(0, -1), { ...last, ended: knownUntil && Date.parse(knownUntil) >= Date.parse(last.started) ? knownUntil : last.started, interrupted: true }];
    const { ended: _ended, ...rest } = s;
    return { ...rest, spans: [...closed, { started: t }] };
}
/** The spans a stream was bound, whether or not it keeps a list: [{ started, ended?, interrupted? }]. */
export const spansOf = s => s.spans ?? [{ started: s.started, ...(s.ended ? { ended: s.ended } : {}) }];
/** Whether the stream was bound at time t (ms). An open span counts only as far as `knownUntil` (ms), if given. */
export function boundAt(s, t, knownUntil = Infinity) {
    return spansOf(s).some(sp => Date.parse(sp.started) <= t && t <= (sp.ended === undefined ? knownUntil : Date.parse(sp.ended)));
}
/**
 * A run's own conversation (`streams/chat/`, no unit): whoever speaks appends to it, whenever they speak. There is no
 * link to lose and no state beyond its records. So with no end it is open (the conversation continues), never
 * interrupted.
 */
export const isConversation = s => !s?.unit && s?.channel === 'chat';
/**
 * open (someone holds it, or it is a conversation), closed (ended written) or interrupted: its last span was cut by a
 * lost link, or it has no end and nobody holds it. Either way state is unknown. A stream a link cut has an `ended`,
 * the last thing known about it, so `ended` alone never means it closed.
 */
export const streamStatus = (s, { live = false } = {}) => s.spans?.at(-1)?.interrupted ? 'interrupted' : s.ended ? 'closed' : live || isConversation(s) ? 'open' : 'interrupted';
export function validateRecord(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r))
        throw Error('record must be an object');
    if (!time(r.t))
        throw Error('record needs an ISO time t');
    if (!Number.isInteger(r.seq) || r.seq < 1)
        throw Error('record needs a positive integer seq');
    if (!SOURCES.includes(r.src))
        throw Error(`unknown record source ${r.src}`);
    if (!KINDS.includes(r.kind))
        throw Error(`unknown record kind ${r.kind}`);
    if (r.kind === 'state' && typeof r.status !== 'string')
        throw Error('state records need a status (use "unknown" when it is not known)');
    if (r.kind === 'seal')
        validateSeal(r);
    if (r.hlc !== undefined && !HLC.test(r.hlc))
        throw Error('a record\'s clock (hlc) is <15 digits of milliseconds>-<5 digits>');
    if (r.values !== undefined && (typeof r.values !== 'object' || !Object.values(r.values).every(v => typeof v === 'number' && Number.isFinite(v))))
        throw Error('record values must be finite numbers');
    return r;
}
/**
 * Parse JSONL. Reports every bad line and every seq gap or reorder with its line number. Repairs nothing. An erased
 * record (seals.js isErased) is not a record: its marker keeps its place in the seq and is listed in `erased`.
 */
export function parseRecords(text) {
    const records = [], problems = [], erased = [];
    let last = 0;
    text.split('\n').forEach((line, i) => {
        if (!line.trim())
            return;
        try {
            const raw = JSON.parse(line), gone = isErased(raw);
            const r = gone ? raw : validateRecord(raw);
            if (r.seq <= last)
                problems.push({ line: i + 1, message: `seq ${r.seq} does not increase (after ${last})` });
            else if (last && r.seq !== last + 1)
                problems.push({ line: i + 1, message: `seq gap ${last} -> ${r.seq}` });
            last = Math.max(last, r.seq);
            if (gone)
                erased.push({ seq: r.seq, ...(r.hlc ? { hlc: r.hlc } : {}) });
            else
                records.push(r);
        }
        catch (e) {
            problems.push({ line: i + 1, message: e.message });
        }
    });
    return { records, problems, erased };
}
export const serializeRecords = records => records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
/**
 * Append to a records stream (or to the records of a raw bytes channel: its timing and its input): the run's source
 * rule (its reality), the channel's direction, strictly increasing seq, and a clock (`hlc`) later than the record before it. New array.
 * `device`: the line is one a device sealed itself. It is kept as the device wrote it, with or without a clock.
 */
export function appendRecord(records, record, rules) {
    checkAppend(records, record, rules);
    return [...records, record];
}
/** The rules of appendRecord without the copy: throws when the record does not belong after `records`. */
export function checkAppend(records, record, { run, channel, device = false }) {
    validateRecord(record);
    if (!device) {
        if (record.hlc === undefined)
            throw Error('a record needs a clock value (hlc)');
        const before = records.at(-1)?.hlc;
        if (before !== undefined && record.hlc <= before)
            throw Error(`clock ${record.hlc} must be later than ${before}`);
    }
    // Any stream may carry seals over its bytes; other records belong to records streams and raw captures.
    if (record.kind !== 'seal' && channel.medium !== 'records' && !(channel.medium === 'bytes' && channel.encoding?.type === 'raw'))
        throw Error(`channel ${channel.id} is ${channel.medium}, not records`);
    if (!KINDS_BY_DIR[channel.dir].includes(record.kind))
        throw Error(`a ${record.kind} record does not belong on ${channel.dir} channel ${channel.id}`);
    if (!mayAppend(run, record.src))
        throw Error(`${record.src} may not append to ${run.reality ? `a ${run.reality} run` : 'a run with no reality'} (${run.id})`);
    const last = records.at(-1)?.seq ?? 0;
    if (record.seq <= last)
        throw Error(`seq ${record.seq} must exceed ${last}`);
}
/** Fold records up to time t: last state status/values, commands not yet followed by a state record, evidence seen. */
export function stateAt(records, t) {
    const until = Date.parse(t);
    let status = 'unknown', values = {}, at = null, pending = [];
    const evidence = [];
    for (const r of records) {
        if (Date.parse(r.t) > until)
            break;
        if (r.kind === 'command')
            pending.push(r);
        else if (r.kind === 'state') {
            status = r.status;
            values = { ...values, ...(r.values ?? {}) };
            at = r.t;
            pending = [];
        }
        else if (r.kind === 'evidence')
            evidence.push(r);
    }
    return { status, values, at, pending, evidence };
}
/**
 * The state a stream last reported, for a summary line (pure). Only a `state` record reports state: a command is
 * what was asked, an ack or a reply is what the link answered, and neither says what the device is. So the answer is
 * `known` only when the newest state record was written in the stream's current span, says a status other than
 * `unknown`, and the stream is `open` (held, link not lost). Otherwise it is unknown, with `why` (`none`,
 * `reported-unknown`, `interrupted`, `before-gap`) and `at`, when the last report came.
 * → { known, status?, values?, at, why? }
 */
export function lastReported(records, { open = true, spans = null } = {}) {
    const last = [...(records ?? [])].reverse().find(r => r.kind === 'state');
    if (!last)
        return { known: false, at: null, why: 'none' };
    const unknown = why => ({ known: false, at: last.t, why });
    if (!open)
        return unknown('interrupted');
    if (last.status === 'unknown')
        return unknown('reported-unknown');
    const from = spans?.at(-1)?.started;
    if (from && Date.parse(last.t) < Date.parse(from))
        return unknown('before-gap');
    return { known: true, status: last.status, values: last.values ?? {}, at: last.t };
}
/**
 * The state a stream knew at moment t (pure): lastReported, as of t. A span that was interrupted, and one with no end
 * (a crash), know nothing after the last thing heard. A span closed in good order keeps its last report: a close is no
 * lost link. `values` are folded only from the reports t can stand on: none from before the span, or before a report
 * of unknown. → { known, status?, values?, at, why? }
 */
export function reportedAt(meta, records, t) {
    const until = Date.parse(t), seen = (records ?? []).filter(r => Date.parse(r.t) <= until);
    const spans = spansOf(meta).filter(sp => Date.parse(sp.started) <= until), span = spans.at(-1);
    const heard = Date.parse(span?.ended ?? records?.at(-1)?.t);
    const open = !((span?.ended === undefined || span.interrupted) && until > heard);
    const report = lastReported(seen, { open, spans });
    if (!report.known)
        return report;
    const from = Math.max(Date.parse(span?.started) || -Infinity, ...seen.filter(r => r.kind === 'state' && r.status === 'unknown').map(r => Date.parse(r.t)));
    return { ...report, values: stateAt(seen.filter(r => Date.parse(r.t) >= from && r.status !== 'unknown'), t).values };
}
/** A simulator's start from a fold of its stream (stateAt): an unknown state starts unknown, with no value of it. */
export const simulatorStart = st => !st.at ? null : st.status === 'unknown' ? { status: 'unknown' } : { status: st.status, values: st.values };
/** A unit's key: its world's address and its uid (`<world address>#<uid>`). */
export const unitKey = (world, uid) => `${world}#${uid}`;
/** A unit key split into { world, uid }. */
export function parseUnitKey(key) {
    const i = String(key ?? '').lastIndexOf('#');
    if (i < 1)
        throw Error(`not a unit key: ${key}`);
    return { world: key.slice(0, i), uid: key.slice(i + 1) };
}
/** Units of a world set that a page can talk to: those whose device declares channels. key = unitKey(world, uid). */
export function deviceUnits(set, defs) {
    const def = u => defs[u.deviceAddress ?? u.device];
    return set.worlds.flatMap(w => w.units.filter(u => def(u)?.channels?.length).map(u => ({ ...u, world: w.id, key: unitKey(w.id, u.uid), physical: realWorld(w), channels: channelsOf(def(u), u), coupled: unitCoupledOf(def(u), u), interlocks: unitInterlocksOf({ world: w, uid: u.uid, def: def(u), keyOf: other => unitKey(w.id, other) }) })));
}
