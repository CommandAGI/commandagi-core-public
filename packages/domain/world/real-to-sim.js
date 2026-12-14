/**
 * Extensible Real-to-Sim Reconstruction Pipeline (Section 7)
 * for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * compatible with Node >=22 and browsers, strict SI units (m, kg, s, rad), Z-up.
 *
 * Implements:
 *   - MCAP v0 Binary Reader & Writer (`MCAP_MAGIC`, `MCAP_OPCODES`, `encodeMcapBuffer`, `parseMcapBuffer`)
 *   - LeRobot v2/v3 Episode Importer (`importLeRobotEpisode`)
 *   - Timestamped Multi-Modal Stream Importer (`importTimestampedStream`)
 *   - Pluggable 8-Stage Perception Registry (`PERCEPTION_STAGES`, `PerceptionRegistry`)
 *   - Built-in Offline Geometric Reference Adapters:
 *       * `inferArticulationFromTrajectory` (exact SE(3) Rodrigues + 6x6 least-squares hinge/axis inference)
 *       * `inferContactsFromTrajectory`     (onset, duration, normal & stick/slip phase transitions)
 *       * `inferMultiviewBounds`            (conservative AABB & convex hull triangulation)
 *   - Strict Visual vs Mechanical Representation Separation (`RealToSimPipeline`, 9-stage pipeline)
 *     producing canonical CommandAGI scenes validated by `sim.js` (`validateSim`) and audited by
 *     `physical-integrity-audit.js` (`auditPhysicalIntegrity`), plus uncertainty-driven
 *     Active SysID acquisition proposals via `active-sysid.js`.
 */

import { validateSim } from './sim.js';
import { MATERIALS } from './physical-mechanics.js';
import {
    auditPhysicalIntegrity,
    tagBodyMaterial,
    tagContactExclusion,
} from './physical-integrity-audit.js';
import {
    ActiveSysIdPlanner,
    proposeStandardExperiments,
} from './active-sysid.js';

// ---------------------------------------------------------------------------
// 1. MCAP v0 Binary Format Reader & Writer (Zero External Dependencies)
// ---------------------------------------------------------------------------

/** Official MCAP v0 8-byte magic header & footer: \x89MCAP0\r\n */
export const MCAP_MAGIC = new Uint8Array([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);

/** MCAP v0 record opcodes */
export const MCAP_OPCODES = Object.freeze({
    HEADER: 0x01,
    FOOTER: 0x02,
    SCHEMA: 0x03,
    CHANNEL: 0x04,
    MESSAGE: 0x05,
    CHUNK: 0x06,
    MESSAGE_INDEX: 0x07,
    CHUNK_INDEX: 0x08,
    ATTACHMENT: 0x09,
    ATTACHMENT_INDEX: 0x0a,
    STATISTICS: 0x0b,
    METADATA: 0x0c,
    METADATA_INDEX: 0x0d,
    SUMMARY_OFFSET: 0x0e,
    DATA_END: 0x0f,
});

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('Expected Uint8Array, ArrayBuffer, or TypedArray view');
}

function bytesEqual(a, offsetA, b) {
    if (offsetA < 0 || offsetA + b.length > a.length) return false;
    for (let i = 0; i < b.length; i++) {
        if (a[offsetA + i] !== b[i]) return false;
    }
    return true;
}

class BinaryWriter {
    constructor(initialCapacity = 1024) {
        this.buf = new Uint8Array(initialCapacity);
        this.view = new DataView(this.buf.buffer);
        this.offset = 0;
    }

    _ensure(extra) {
        const needed = this.offset + extra;
        if (needed <= this.buf.length) return;
        let nextCap = this.buf.length * 2;
        while (nextCap < needed) nextCap *= 2;
        const next = new Uint8Array(nextCap);
        next.set(this.buf.subarray(0, this.offset), 0);
        this.buf = next;
        this.view = new DataView(this.buf.buffer);
    }

    writeBytes(bytes) {
        this._ensure(bytes.length);
        this.buf.set(bytes, this.offset);
        this.offset += bytes.length;
    }

    writeUint8(v) {
        this._ensure(1);
        this.view.setUint8(this.offset, v & 0xff);
        this.offset += 1;
    }

    writeUint16LE(v) {
        this._ensure(2);
        this.view.setUint16(this.offset, v, true);
        this.offset += 2;
    }

    writeUint32LE(v) {
        this._ensure(4);
        this.view.setUint32(this.offset, v >>> 0, true);
        this.offset += 4;
    }

    writeUint64LE(v) {
        this._ensure(8);
        const big = typeof v === 'bigint' ? v : BigInt(Math.max(0, Math.round(Number(v) || 0)));
        this.view.setBigUint64(this.offset, big, true);
        this.offset += 8;
    }

    writeMcapString(str) {
        const encoded = textEncoder.encode(String(str ?? ''));
        this.writeUint32LE(encoded.length);
        this.writeBytes(encoded);
    }

    writeMcapBytes(data) {
        const bytes = typeof data === 'string'
            ? textEncoder.encode(data)
            : toUint8Array(data ?? new Uint8Array(0));
        this.writeUint32LE(bytes.length);
        this.writeBytes(bytes);
    }

    writeMcapMap(mapObj) {
        const entries = mapObj && typeof mapObj === 'object' ? Object.entries(mapObj) : [];
        const inner = new BinaryWriter(64);
        for (const [k, v] of entries) {
            inner.writeMcapString(k);
            inner.writeMcapString(v);
        }
        const raw = inner.finish();
        this.writeUint32LE(raw.length);
        this.writeBytes(raw);
    }

    writeRecord(opcode, bodyBytes) {
        this.writeUint8(opcode);
        this.writeUint64LE(BigInt(bodyBytes.length));
        this.writeBytes(bodyBytes);
    }

    finish() {
        return this.buf.slice(0, this.offset);
    }
}

class BinaryReader {
    constructor(bytes, start = 0, end = bytes.length) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.offset = start;
        this.end = end;
    }

    remaining() {
        return this.end - this.offset;
    }

    _check(n) {
        if (this.offset + n > this.end) {
            throw new Error(`Unexpected EOF in MCAP stream: needed ${n} bytes, ${this.remaining()} remaining`);
        }
    }

    readUint8() {
        this._check(1);
        const v = this.view.getUint8(this.offset);
        this.offset += 1;
        return v;
    }

    readUint16LE() {
        this._check(2);
        const v = this.view.getUint16(this.offset, true);
        this.offset += 2;
        return v;
    }

    readUint32LE() {
        this._check(4);
        const v = this.view.getUint32(this.offset, true);
        this.offset += 4;
        return v;
    }

    readUint64LE() {
        this._check(8);
        const v = this.view.getBigUint64(this.offset, true);
        this.offset += 8;
        return v;
    }

    readBytes(len) {
        this._check(len);
        const slice = this.bytes.slice(this.offset, this.offset + len);
        this.offset += len;
        return slice;
    }

    readMcapString() {
        const len = this.readUint32LE();
        return textDecoder.decode(this.readBytes(len));
    }

    readMcapBytes() {
        const len = this.readUint32LE();
        return this.readBytes(len);
    }

    readMcapMap() {
        const byteLen = this.readUint32LE();
        this._check(byteLen);
        const sub = new BinaryReader(this.bytes, this.offset, this.offset + byteLen);
        this.offset += byteLen;
        const out = {};
        while (sub.remaining() > 0) {
            const k = sub.readMcapString();
            const v = sub.readMcapString();
            out[k] = v;
        }
        return out;
    }
}

/**
 * Encode an MCAP v0 binary buffer containing Header, Schemas, Channels, Messages, and Footer,
 * framed by the 8-byte MCAP v0 header and footer magic bytes.
 *
 * @param {object} spec
 * @param {object} [spec.header]   - { profile?: string, library?: string }
 * @param {Array}  [spec.schemas]  - [{ id, name, encoding, data }]
 * @param {Array}  [spec.channels] - [{ id, schemaId, topic, messageEncoding, metadata? }]
 * @param {Array}  [spec.messages] - [{ channelId, sequence?, logTime, publishTime?, data }]
 * @param {object} [spec.footer]   - { summaryStart?, summaryOffsetStart?, summaryCrc? }
 * @returns {Uint8Array} Spec-compliant MCAP v0 binary bytes
 */
export function encodeMcapBuffer({
    header = {},
    schemas = [],
    channels = [],
    messages = [],
    footer = {},
} = {}) {
    const out = new BinaryWriter(2048);

    // 1. Header magic
    out.writeBytes(MCAP_MAGIC);

    // 2. Header record (0x01)
    {
        const body = new BinaryWriter(64);
        body.writeMcapString(header.profile ?? '');
        body.writeMcapString(header.library ?? 'commandagi-real-to-sim');
        out.writeRecord(MCAP_OPCODES.HEADER, body.finish());
    }

    // 3. Schema records (0x03)
    for (const s of schemas) {
        const body = new BinaryWriter(128);
        body.writeUint16LE(s.id ?? 0);
        body.writeMcapString(s.name ?? '');
        body.writeMcapString(s.encoding ?? 'jsonschema');
        body.writeMcapBytes(s.data ?? new Uint8Array(0));
        out.writeRecord(MCAP_OPCODES.SCHEMA, body.finish());
    }

    // 4. Channel records (0x04)
    const channelEncodingById = new Map();
    for (const ch of channels) {
        const body = new BinaryWriter(128);
        body.writeUint16LE(ch.id ?? 0);
        body.writeUint16LE(ch.schemaId ?? 0);
        body.writeMcapString(ch.topic ?? '');
        const msgEnc = ch.messageEncoding ?? 'json';
        body.writeMcapString(msgEnc);
        body.writeMcapMap(ch.metadata ?? {});
        out.writeRecord(MCAP_OPCODES.CHANNEL, body.finish());
        channelEncodingById.set(ch.id ?? 0, msgEnc);
    }

    // 5. Message records (0x05)
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const body = new BinaryWriter(128);
        const chId = msg.channelId ?? 0;
        body.writeUint16LE(chId);
        body.writeUint32LE(msg.sequence ?? i);
        const logTime = msg.logTime ?? 0n;
        const publishTime = msg.publishTime ?? logTime;
        body.writeUint64LE(logTime);
        body.writeUint64LE(publishTime);

        let payloadBytes;
        if (msg.data instanceof Uint8Array || msg.data instanceof ArrayBuffer || ArrayBuffer.isView(msg.data)) {
            payloadBytes = toUint8Array(msg.data);
        } else if (typeof msg.data === 'string') {
            payloadBytes = textEncoder.encode(msg.data);
        } else {
            payloadBytes = textEncoder.encode(JSON.stringify(msg.data ?? null));
        }
        body.writeBytes(payloadBytes);
        out.writeRecord(MCAP_OPCODES.MESSAGE, body.finish());
    }

    // 6. Footer record (0x02)
    {
        const body = new BinaryWriter(20);
        body.writeUint64LE(footer.summaryStart ?? 0n);
        body.writeUint64LE(footer.summaryOffsetStart ?? 0n);
        body.writeUint32LE(footer.summaryCrc ?? 0);
        out.writeRecord(MCAP_OPCODES.FOOTER, body.finish());
    }

    // 7. Trailing footer magic
    out.writeBytes(MCAP_MAGIC);

    return out.finish();
}

/**
 * Parse a spec-compliant MCAP v0 binary buffer into structured header, schemas, channels,
 * messages, and footer records.
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input
 * @param {object} [options]
 * @param {boolean} [options.decodeJson=true] - Automatically decode JSON payloads for 'json' channels
 */
export function parseMcapBuffer(input, { decodeJson = true } = {}) {
    const bytes = toUint8Array(input);
    if (bytes.length < MCAP_MAGIC.length * 2) {
        throw new Error(`Invalid MCAP buffer: length ${bytes.length} is shorter than header+footer magic`);
    }
    if (!bytesEqual(bytes, 0, MCAP_MAGIC)) {
        throw new Error('Invalid MCAP buffer: missing MCAP v0 header magic (\\x89MCAP0\\r\\n)');
    }
    if (!bytesEqual(bytes, bytes.length - MCAP_MAGIC.length, MCAP_MAGIC)) {
        throw new Error('Invalid MCAP buffer: missing MCAP v0 footer magic (\\x89MCAP0\\r\\n)');
    }

    const reader = new BinaryReader(bytes, MCAP_MAGIC.length, bytes.length - MCAP_MAGIC.length);
    let header = null;
    let footer = null;
    const schemas = [];
    const channels = [];
    const channelById = new Map();
    const messages = [];

    while (reader.remaining() > 0) {
        const opcode = reader.readUint8();
        const lenBig = reader.readUint64LE();
        const recordLen = Number(lenBig);
        if (!Number.isSafeInteger(recordLen) || recordLen < 0 || recordLen > reader.remaining()) {
            throw new Error(`Corrupt MCAP record length ${lenBig} for opcode 0x${opcode.toString(16)}`);
        }
        const recStart = reader.offset;
        const recEnd = recStart + recordLen;
        const sub = new BinaryReader(bytes, recStart, recEnd);
        reader.offset = recEnd;

        switch (opcode) {
            case MCAP_OPCODES.HEADER: {
                const profile = sub.readMcapString();
                const library = sub.readMcapString();
                header = { profile, library };
                break;
            }
            case MCAP_OPCODES.FOOTER: {
                const summaryStart = sub.readUint64LE();
                const summaryOffsetStart = sub.readUint64LE();
                const summaryCrc = sub.readUint32LE();
                footer = { summaryStart, summaryOffsetStart, summaryCrc };
                break;
            }
            case MCAP_OPCODES.SCHEMA: {
                const id = sub.readUint16LE();
                const name = sub.readMcapString();
                const encoding = sub.readMcapString();
                const data = sub.readMcapBytes();
                schemas.push({
                    id,
                    name,
                    encoding,
                    data,
                    dataText: textDecoder.decode(data),
                });
                break;
            }
            case MCAP_OPCODES.CHANNEL: {
                const id = sub.readUint16LE();
                const schemaId = sub.readUint16LE();
                const topic = sub.readMcapString();
                const messageEncoding = sub.readMcapString();
                const metadata = sub.readMcapMap();
                const ch = { id, schemaId, topic, messageEncoding, metadata };
                channels.push(ch);
                channelById.set(id, ch);
                break;
            }
            case MCAP_OPCODES.MESSAGE: {
                const channelId = sub.readUint16LE();
                const sequence = sub.readUint32LE();
                const logTime = sub.readUint64LE();
                const publishTime = sub.readUint64LE();
                const data = sub.readBytes(sub.remaining());
                const ch = channelById.get(channelId) ?? null;
                let decoded = null;
                if (decodeJson && ch?.messageEncoding === 'json') {
                    try {
                        decoded = JSON.parse(textDecoder.decode(data));
                    } catch {
                        decoded = null;
                    }
                }
                messages.push({
                    channelId,
                    topic: ch?.topic ?? null,
                    sequence,
                    logTime,
                    publishTime,
                    timestampS: Number(logTime) * 1e-9,
                    data,
                    decoded,
                });
                break;
            }
            default:
                // Skip optional / extension MCAP records (Statistics, DataEnd, SummaryOffset, etc.)
                break;
        }
    }

    return {
        magicValid: true,
        header,
        schemas,
        channels,
        messages,
        footer,
    };
}

// ---------------------------------------------------------------------------
// 2. LeRobot Episode Importer & Timestamped Stream Importer
// ---------------------------------------------------------------------------

function parseJsonlOrArray(input) {
    if (Array.isArray(input)) return input;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed : [parsed];
        }
        return trimmed
            .split(/\r?\n/)
            .map(l => l.trim())
            .filter(Boolean)
            .map(l => JSON.parse(l));
    }
    throw new TypeError('Input must be an array, object, or JSON/JSONL string');
}

function deepFreeze(obj) {
    if (!obj || typeof obj !== 'object' || ArrayBuffer.isView(obj)) return obj;
    Object.freeze(obj);
    for (const v of Object.values(obj)) {
        if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
    }
    return obj;
}

/**
 * Parse a LeRobot v2/v3 episode (JSON object, columnar dict, array of frame dicts, or JSONL string)
 * into normalized immutable timestamped multi-rate streams with explicit provenance.
 *
 * @param {object|Array|string} rawEpisode
 * @param {object} [options]
 * @param {string} [options.sourceUri='memory://lerobot']
 * @param {string} [options.schemaVersion='lerobot-v2']
 */
export function importLeRobotEpisode(rawEpisode, {
    sourceUri = 'memory://lerobot',
    schemaVersion = null,
} = {}) {
    let frames = [];
    let topEpisodeIndex = 0;
    let topTask = null;
    let topFps = null;
    let detectedVersion = schemaVersion ?? 'lerobot-v2';

    let parsed = rawEpisode;
    if (typeof rawEpisode === 'string') {
        const trimmed = rawEpisode.trim();
        if (trimmed.includes('\n') && !trimmed.startsWith('[') && !trimmed.startsWith('{')) {
            parsed = parseJsonlOrArray(trimmed);
        } else {
            try {
                parsed = JSON.parse(trimmed);
            } catch {
                parsed = parseJsonlOrArray(trimmed);
            }
        }
    }

    if (Array.isArray(parsed)) {
        frames = parsed;
    } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.frames)) {
            frames = parsed.frames;
            topEpisodeIndex = parsed.episode_index ?? parsed.episodeIndex ?? 0;
            topTask = parsed.task ?? null;
            topFps = parsed.fps ?? null;
            if (parsed.schema_version || parsed.version) detectedVersion = String(parsed.schema_version ?? parsed.version);
        } else if (
            Array.isArray(parsed['observation.state']) ||
            Array.isArray(parsed.action) ||
            Array.isArray(parsed.timestamp)
        ) {
            // Columnar / tabular LeRobot dict
            const stateCol = parsed['observation.state'] ?? [];
            const actionCol = parsed.action ?? [];
            const tsCol = parsed.timestamp ?? [];
            const idxCol = parsed.frame_index ?? [];
            const epCol = parsed.episode_index ?? [];
            const taskCol = parsed.task;
            const camCol = parsed.camera_frames ?? {};
            const n = Math.max(stateCol.length, actionCol.length, tsCol.length, idxCol.length);
            topEpisodeIndex = Array.isArray(epCol) ? (epCol[0] ?? 0) : (epCol ?? 0);
            topTask = Array.isArray(taskCol) ? (taskCol[0] ?? null) : (taskCol ?? null);
            topFps = parsed.fps ?? null;
            if (parsed.schema_version || parsed.version) detectedVersion = String(parsed.schema_version ?? parsed.version);

            for (let i = 0; i < n; i++) {
                const camFrame = {};
                if (camCol && typeof camCol === 'object' && !Array.isArray(camCol)) {
                    for (const [camName, arr] of Object.entries(camCol)) {
                        if (Array.isArray(arr) && arr[i] !== undefined) camFrame[camName] = arr[i];
                    }
                }
                frames.push({
                    'observation.state': stateCol[i],
                    action: actionCol[i],
                    timestamp: tsCol[i],
                    frame_index: idxCol[i] ?? i,
                    episode_index: Array.isArray(epCol) ? epCol[i] : topEpisodeIndex,
                    task: Array.isArray(taskCol) ? taskCol[i] : topTask,
                    camera_frames: Object.keys(camFrame).length > 0 ? camFrame : undefined,
                });
            }
        } else {
            throw new Error('Unrecognized LeRobot episode structure: expected frames array, JSONL, or columnar dict');
        }
    } else {
        throw new Error('importLeRobotEpisode requires an object, array, or JSON/JSONL string');
    }

    if (frames.length === 0) {
        throw new Error('LeRobot episode contains zero frames');
    }

    const stateSamples = [];
    const actionSamples = [];
    const cameraBuckets = new Map();
    let episodeIndex = topEpisodeIndex;
    let task = topTask;

    for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const frameIndex = Number.isInteger(f.frame_index) ? f.frame_index : i;
        const t = typeof f.timestamp === 'number' && Number.isFinite(f.timestamp)
            ? f.timestamp
            : (topFps ? frameIndex / topFps : frameIndex / 30);

        if (i === 0) {
            if (f.episode_index !== undefined) episodeIndex = f.episode_index;
            if (f.task !== undefined && task === null) task = f.task;
        }

        const stateVec = f['observation.state'] ?? f.observation?.state ?? null;
        if (stateVec !== null && stateVec !== undefined) {
            stateSamples.push({ t, frameIndex, values: Array.isArray(stateVec) ? stateVec.slice() : [stateVec] });
        }

        const actionVec = f.action ?? null;
        if (actionVec !== null && actionVec !== undefined) {
            actionSamples.push({ t, frameIndex, values: Array.isArray(actionVec) ? actionVec.slice() : [actionVec] });
        }

        // Camera frames either in `camera_frames: { cam: ref }` or `observation.images.<cam>` keys
        const camFrames = f.camera_frames ?? f.observation?.images ?? null;
        if (camFrames && typeof camFrames === 'object') {
            for (const [camName, val] of Object.entries(camFrames)) {
                if (!cameraBuckets.has(camName)) cameraBuckets.set(camName, []);
                cameraBuckets.get(camName).push({ t, frameIndex, frame: val });
            }
        }
        for (const [k, val] of Object.entries(f)) {
            if (k.startsWith('observation.images.')) {
                const camName = k.slice('observation.images.'.length);
                if (!cameraBuckets.has(camName)) cameraBuckets.set(camName, []);
                cameraBuckets.get(camName).push({ t, frameIndex, frame: val });
            }
        }
    }

    const byTime = (a, b) => a.t - b.t;
    stateSamples.sort(byTime);
    actionSamples.sort(byTime);

    const allTimes = stateSamples.length > 0
        ? stateSamples.map(s => s.t)
        : actionSamples.map(s => s.t);
    const startTimeS = allTimes.length > 0 ? allTimes[0] : 0;
    const endTimeS = allTimes.length > 0 ? allTimes[allTimes.length - 1] : 0;
    const durationS = Math.max(0, endTimeS - startTimeS);
    const estimatedHz = durationS > 0 && allTimes.length > 1
        ? (allTimes.length - 1) / durationS
        : (topFps ?? 0);

    const cameras = {};
    for (const [camName, samples] of cameraBuckets.entries()) {
        samples.sort(byTime);
        cameras[camName] = {
            modality: 'video_metadata',
            cameraId: camName,
            sampleCount: samples.length,
            samples,
        };
    }

    return deepFreeze({
        format: detectedVersion,
        episodeIndex,
        task,
        frameCount: frames.length,
        startTimeS,
        endTimeS,
        durationS,
        estimatedHz,
        provenance: {
            sourceFormat: detectedVersion,
            sourceUri,
            evidenceKind: 'empirical_calibration',
            importedAt: new Date().toISOString(),
        },
        streams: {
            state: {
                modality: 'joint_state',
                dim: stateSamples[0]?.values?.length ?? 0,
                sampleCount: stateSamples.length,
                samples: stateSamples,
            },
            action: {
                modality: 'action',
                dim: actionSamples[0]?.values?.length ?? 0,
                sampleCount: actionSamples.length,
                samples: actionSamples,
            },
            cameras,
        },
    });
}

function parseCsvRecords(csvText) {
    const lines = csvText.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map(h => h.trim());
    const out = [];
    for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map(c => c.trim());
        const row = {};
        for (let j = 0; j < headers.length; j++) {
            const raw = cols[j] ?? '';
            const num = Number(raw);
            row[headers[j]] = raw !== '' && Number.isFinite(num) ? num : raw;
        }
        out.push(row);
    }
    return out;
}

/**
 * Ingest a timestamped sensor stream (video metadata, depth, IMU, force/torque, audio,
 * or 6-DoF pose) from an array, JSONL string, or CSV string, applying explicit calibration
 * metadata (`intrinsics`, `extrinsics`, `clockOffset`).
 *
 * @param {Array|string} rawStream
 * @param {object} [options]
 * @param {string} [options.modality='generic']
 * @param {string} [options.format='auto']        - 'auto' | 'array' | 'jsonl' | 'csv'
 * @param {string} [options.sensorId='sensor-0']
 * @param {string} [options.frameId='world']
 * @param {object} [options.calibration]          - { intrinsics?, extrinsics?, clockOffset?, clockOffsetS?, clockDrift? }
 */
export function importTimestampedStream(rawStream, {
    modality = 'generic',
    format = 'auto',
    sensorId = 'sensor-0',
    frameId = 'world',
    calibration = {},
    sourceUri = 'memory://stream',
} = {}) {
    let records;
    if (Array.isArray(rawStream)) {
        records = rawStream;
    } else if (typeof rawStream === 'string') {
        const fmt = format === 'auto'
            ? (rawStream.trim().startsWith('{') || rawStream.trim().startsWith('[') ? 'jsonl' : 'csv')
            : format;
        records = fmt === 'csv' ? parseCsvRecords(rawStream) : parseJsonlOrArray(rawStream);
    } else {
        throw new TypeError('importTimestampedStream expects an array, JSONL string, or CSV string');
    }

    const clockOffsetS = Number(calibration.clockOffsetS ?? calibration.clockOffset ?? 0) || 0;
    const clockDrift = Number(calibration.clockDrift ?? 0) || 0;

    const rawNormalized = records.map((rec, idx) => {
        const tRaw = Number(rec.t ?? rec.timestamp ?? rec.time ?? rec.time_s ?? (rec.timestamp_ns !== undefined ? Number(rec.timestamp_ns) * 1e-9 : idx));
        if (!Number.isFinite(tRaw)) {
            throw new Error(`Stream record ${idx} is missing a finite timestamp`);
        }
        return { tRaw, rec };
    });

    const t0 = rawNormalized.length > 0 ? rawNormalized[0].tRaw : 0;
    let monotonic = true;
    const samples = rawNormalized.map(({ tRaw, rec }, idx) => {
        if (idx > 0 && tRaw < rawNormalized[idx - 1].tRaw) monotonic = false;
        const t = tRaw + clockOffsetS + clockDrift * (tRaw - t0);
        const { t: _t, timestamp: _ts, time: _tm, ...rest } = rec;
        return {
            t,
            tRaw,
            index: idx,
            data: rest,
        };
    });

    samples.sort((a, b) => a.t - b.t);

    let sumDt = 0;
    let sumDtSq = 0;
    let dtCount = 0;
    for (let i = 1; i < samples.length; i++) {
        const dt = samples[i].t - samples[i - 1].t;
        if (dt > 0) {
            sumDt += dt;
            sumDtSq += dt * dt;
            dtCount++;
        }
    }
    const meanDt = dtCount > 0 ? sumDt / dtCount : 0;
    const meanHz = meanDt > 0 ? 1 / meanDt : 0;
    const jitterS = dtCount > 1 ? Math.sqrt(Math.max(0, sumDtSq / dtCount - meanDt * meanDt)) : 0;

    return deepFreeze({
        modality,
        sensorId,
        frameId,
        sampleCount: samples.length,
        startTimeS: samples[0]?.t ?? 0,
        endTimeS: samples[samples.length - 1]?.t ?? 0,
        durationS: samples.length > 1 ? samples[samples.length - 1].t - samples[0].t : 0,
        meanHz,
        jitterS,
        monotonic,
        calibration: {
            intrinsics: calibration.intrinsics ?? null,
            extrinsics: calibration.extrinsics ?? null,
            clockOffsetS,
            clockDrift,
            frameId,
        },
        provenance: {
            sourceFormat: Array.isArray(rawStream) ? 'array' : format,
            sourceUri,
            evidenceKind: 'empirical_calibration',
            importedAt: new Date().toISOString(),
        },
        samples,
    });
}

// ---------------------------------------------------------------------------
// 3. 3D Geometry, Quaternion & Exact Linear Algebra Helpers
// ---------------------------------------------------------------------------

function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a, b) {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a, s) {
    return [a[0] * s, a[1] * s, a[2] * s];
}

function cross3(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}

function norm3(a) {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

function quatNormalize(q) {
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    if (l < 1e-12) return [0, 0, 0, 1];
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function quatConjugate(q) {
    return [-q[0], -q[1], -q[2], q[3]];
}

function quatMultiply(a, b) {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

function quatToRotMat(qRaw) {
    const [x, y, z, w] = quatNormalize(qRaw);
    const xx = x * x, yy = y * y, zz = z * z;
    const xy = x * y, xz = x * z, yz = y * z;
    const wx = w * x, wy = w * y, wz = w * z;
    return [
        [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
        [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
        [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
    ];
}

function rotMatVec(R, v) {
    return [
        R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
        R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
        R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
    ];
}

function rotMatTransposeVec(R, v) {
    return [
        R[0][0] * v[0] + R[1][0] * v[1] + R[2][0] * v[2],
        R[0][1] * v[0] + R[1][1] * v[1] + R[2][1] * v[2],
        R[0][2] * v[0] + R[1][2] * v[1] + R[2][2] * v[2],
    ];
}

function rotMatMul(A, B) {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            C[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
        }
    }
    return C;
}

function rotMatTranspose(A) {
    return [
        [A[0][0], A[1][0], A[2][0]],
        [A[0][1], A[1][1], A[2][1]],
        [A[0][2], A[1][2], A[2][2]],
    ];
}

function axisAngleToRotMat(axis, angle) {
    const [ux, uy, uz] = norm3(axis);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const t = 1 - c;
    return [
        [t * ux * ux + c, t * ux * uy - s * uz, t * ux * uz + s * uy],
        [t * ux * uy + s * uz, t * uy * uy + c, t * uy * uz - s * ux],
        [t * ux * uz - s * uy, t * uy * uz + s * ux, t * uz * uz + c],
    ];
}

function quatToRodrigues(qRaw) {
    let [x, y, z, w] = quatNormalize(qRaw);
    if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
    const sinHalf = Math.hypot(x, y, z);
    if (sinHalf < 1e-12) return { axis: [0, 0, 1], angle: 0, vec: [0, 0, 0] };
    const angle = 2 * Math.atan2(sinHalf, w);
    const axis = [x / sinHalf, y / sinHalf, z / sinHalf];
    return { axis, angle, vec: [axis[0] * angle, axis[1] * angle, axis[2] * angle] };
}

/** Exact 3x3 symmetric Jacobi eigendecomposition (eigenvalues sorted descending). */
function eigenSymmetric3x3(M) {
    const D = [
        [M[0][0], 0.5 * (M[0][1] + M[1][0]), 0.5 * (M[0][2] + M[2][0])],
        [0.5 * (M[0][1] + M[1][0]), M[1][1], 0.5 * (M[1][2] + M[2][1])],
        [0.5 * (M[0][2] + M[2][0]), 0.5 * (M[1][2] + M[2][1]), M[2][2]],
    ];
    const V = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
    ];
    for (let sweep = 0; sweep < 50; sweep++) {
        let maxOff = Math.max(Math.abs(D[0][1]), Math.abs(D[0][2]), Math.abs(D[1][2]));
        if (maxOff < 1e-15) break;
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
            const apq = D[p][q];
            if (Math.abs(apq) < 1e-15) continue;
            const tau = (D[q][q] - D[p][p]) / (2 * apq);
            const t = tau >= 0
                ? 1 / (tau + Math.sqrt(1 + tau * tau))
                : -1 / (-tau + Math.sqrt(1 + tau * tau));
            const c = 1 / Math.sqrt(1 + t * t);
            const s = t * c;
            D[p][p] -= t * apq;
            D[q][q] += t * apq;
            D[p][q] = 0;
            D[q][p] = 0;
            const k = 3 - p - q;
            const dkp = D[k][p], dkq = D[k][q];
            D[k][p] = D[p][k] = c * dkp - s * dkq;
            D[k][q] = D[q][k] = s * dkp + c * dkq;
            for (let r = 0; r < 3; r++) {
                const vrp = V[r][p], vrq = V[r][q];
                V[r][p] = c * vrp - s * vrq;
                V[r][q] = s * vrp + c * vrq;
            }
        }
    }
    const items = [0, 1, 2].map(i => ({
        val: D[i][i],
        vec: [V[0][i], V[1][i], V[2][i]],
    }));
    items.sort((a, b) => b.val - a.val);
    return {
        eigenvalues: items.map(it => it.val),
        eigenvectors: items.map(it => it.vec),
    };
}

/** Dense Gaussian elimination with partial pivoting for small linear systems. */
function solveDenseLinear(A, b) {
    const n = b.length;
    const M = A.map(row => row.slice());
    const rhs = b.slice();
    for (let col = 0; col < n; col++) {
        let pivot = col;
        let maxAbs = Math.abs(M[col][col]);
        for (let r = col + 1; r < n; r++) {
            const v = Math.abs(M[r][col]);
            if (v > maxAbs) { maxAbs = v; pivot = r; }
        }
        if (maxAbs < 1e-14 || !Number.isFinite(maxAbs)) return null;
        if (pivot !== col) {
            [M[col], M[pivot]] = [M[pivot], M[col]];
            [rhs[col], rhs[pivot]] = [rhs[pivot], rhs[col]];
        }
        const diag = M[col][col];
        for (let r = col + 1; r < n; r++) {
            const f = M[r][col] / diag;
            if (f === 0) continue;
            M[r][col] = 0;
            for (let k = col + 1; k < n; k++) M[r][k] -= f * M[col][k];
            rhs[r] -= f * rhs[col];
        }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = rhs[i];
        for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
        x[i] = s / M[i][i];
    }
    return x;
}

// ---------------------------------------------------------------------------
// 4. Built-in Offline Geometric Perception Reference Adapters
// ---------------------------------------------------------------------------

function normalizePoseSample(sample) {
    const p = sample.position ?? sample.at ?? sample.p ?? null;
    const q = sample.rotation ?? sample.rot ?? sample.q ?? [0, 0, 0, 1];
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
        throw new Error('Pose sample must have finite 3D position [x, y, z]');
    }
    if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) {
        throw new Error('Pose sample must have finite quaternion [x, y, z, w]');
    }
    return { p: p.slice(), q: quatNormalize(q) };
}

/**
 * Geometric SVD/Rodrigues/SE(3) articulation inference from a sequence of 6-DoF rigid-body poses.
 * Distinguishes:
 *   - 'fixed'     : negligible translational & rotational motion
 *   - 'prismatic' : linear translation along principal axis + travel limits + perpendicular RMS
 *   - 'revolute'  : rotation axis via pairwise Rodrigues scatter eigendecomposition + exact 6x6
 *                   least-squares hinge pivot & body-local anchor + unwrapped angular limits + RMS
 *
 * @param {Array<object>} poses - Sequence of SE(3) poses { position|at, rotation|rot }
 * @param {object} [options]
 * @param {number[]} [options.timestamps]
 * @param {number} [options.fixedPosTol=0.005] - metres
 * @param {number} [options.fixedRotTol=0.03]  - radians
 */
export function inferArticulationFromTrajectory(poses, {
    timestamps = null,
    fixedPosTol = 0.005,
    fixedRotTol = 0.03,
} = {}) {
    if (!Array.isArray(poses) || poses.length < 2) {
        throw new Error('inferArticulationFromTrajectory requires at least 2 SE(3) poses');
    }

    const normPoses = poses.map(normalizePoseSample);
    const N = normPoses.length;
    const RList = normPoses.map(s => quatToRotMat(s.q));

    // Centroid & position covariance matrix
    const pMean = [0, 0, 0];
    for (const s of normPoses) {
        pMean[0] += s.p[0] / N;
        pMean[1] += s.p[1] / N;
        pMean[2] += s.p[2] / N;
    }

    const Cp = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const s of normPoses) {
        const d = sub3(s.p, pMean);
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) Cp[r][c] += (d[r] * d[c]) / N;
        }
    }
    const posEig = eigenSymmetric3x3(Cp);
    const posSpread = Math.sqrt(Math.max(0, posEig.eigenvalues[0] + posEig.eigenvalues[1] + posEig.eigenvalues[2]));

    // Prismatic candidate along principal translation eigenvector
    let prismAxis = norm3(posEig.eigenvectors[0]);
    const netDisp = sub3(normPoses[N - 1].p, normPoses[0].p);
    if (dot3(netDisp, prismAxis) < -1e-9) prismAxis = scale3(prismAxis, -1);

    const sCoords = normPoses.map(s => dot3(sub3(s.p, normPoses[0].p), prismAxis));
    const sMin = Math.min(...sCoords);
    const sMax = Math.max(...sCoords);
    const prismTravel = sMax - sMin;

    // Perpendicular residual to best-fit line through pMean along prismAxis
    let prismSqSum = 0;
    for (const s of normPoses) {
        const d = sub3(s.p, pMean);
        const proj = scale3(prismAxis, dot3(d, prismAxis));
        const perp = sub3(d, proj);
        prismSqSum += dot3(perp, perp);
    }
    const prismResidualRmsM = Math.sqrt(prismSqSum / N);

    // Pairwise Rodrigues scatter matrix for rotation axis recovery (unbiased by q_0 noise!)
    const Cr = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const stride = N > 80 ? Math.ceil(N / 80) : 1;
    let maxPairAngle = 0;
    for (let i = 0; i < N; i += stride) {
        const qiInv = quatConjugate(normPoses[i].q);
        for (let j = i + stride; j < N; j += stride) {
            const qRel = quatMultiply(normPoses[j].q, qiInv); // world-frame delta rotation R_j * R_i^T
            const { angle, vec } = quatToRodrigues(qRel);
            if (angle > maxPairAngle) maxPairAngle = angle;
            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 3; c++) Cr[r][c] += vec[r] * vec[c];
            }
        }
    }
    // Ensure final pose pair is always included
    if ((N - 1) % stride !== 0) {
        const qRel = quatMultiply(normPoses[N - 1].q, quatConjugate(normPoses[0].q));
        const { angle, vec } = quatToRodrigues(qRel);
        if (angle > maxPairAngle) maxPairAngle = angle;
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) Cr[r][c] += vec[r] * vec[c];
        }
    }

    const rotEig = eigenSymmetric3x3(Cr);
    let revAxis = norm3(rotEig.eigenvectors[0]);

    // Compute signed unwrapped angles about revAxis relative to R_0
    const refOrtho = Math.abs(revAxis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const e1 = norm3(cross3(refOrtho, revAxis));
    const e2 = norm3(cross3(revAxis, e1));
    const R0T = rotMatTranspose(RList[0]);

    const angles = new Array(N);
    let prevAngle = 0;
    for (let i = 0; i < N; i++) {
        const Rrel = rotMatMul(RList[i], R0T);
        const re1 = rotMatVec(Rrel, e1);
        let raw = Math.atan2(dot3(e2, re1), dot3(e1, re1));
        if (i > 0) {
            while (raw - prevAngle > Math.PI) raw -= 2 * Math.PI;
            while (raw - prevAngle < -Math.PI) raw += 2 * Math.PI;
        }
        angles[i] = raw;
        prevAngle = raw;
    }

    // Orient revAxis so net angular excursion is non-negative
    if (angles[N - 1] - angles[0] < -1e-6) {
        revAxis = scale3(revAxis, -1);
        for (let i = 0; i < N; i++) angles[i] = -angles[i];
    }

    const angMin = Math.min(...angles);
    const angMax = Math.max(...angles);
    const angularSpanRad = angMax - angMin;

    // Geodesic angular residual against pure rotation about revAxis
    let revAngResidualSq = 0;
    let prismAngResidualSq = 0;
    for (let i = 0; i < N; i++) {
        const Rrel = rotMatMul(RList[i], R0T);
        // Prismatic assumes Rrel = I
        const trId = Math.max(-1, Math.min(1, (Rrel[0][0] + Rrel[1][1] + Rrel[2][2] - 1) * 0.5));
        const angFromId = Math.acos(trId);
        prismAngResidualSq += angFromId * angFromId;

        // Revolute assumes Rrel = exp([angles[i] * revAxis]_x)
        const Rpred = axisAngleToRotMat(revAxis, angles[i]);
        const Rerr = rotMatMul(Rrel, rotMatTranspose(Rpred));
        const trErr = Math.max(-1, Math.min(1, (Rerr[0][0] + Rerr[1][1] + Rerr[2][2] - 1) * 0.5));
        const angErr = Math.acos(trErr);
        revAngResidualSq += angErr * angErr;
    }
    const revAngResidualRmsRad = Math.sqrt(revAngResidualSq / N);
    const prismAngResidualRmsRad = Math.sqrt(prismAngResidualSq / N);

    // Exact 6x6 SE(3) least-squares hinge pivot c and local anchor r_local:
    //   minimize sum_i || c - R_i * r_local - p_i ||^2 + w * ((c - pMean) . revAxis)^2
    let pivot = pMean.slice();
    let localAnchor = [0, 0, 0];
    let revPosResidualRmsM = posSpread;

    if (angularSpanRad >= fixedRotTol * 0.5) {
        const wGauge = N;
        const H = Array.from({ length: 6 }, () => new Array(6).fill(0));
        const g = new Array(6).fill(0);

        for (let r = 0; r < 3; r++) {
            H[r][r] = N;
            H[r + 3][r + 3] = N;
            for (let c = 0; c < 3; c++) {
                H[r][c] += wGauge * revAxis[r] * revAxis[c];
            }
        }
        const pMeanDotU = dot3(pMean, revAxis);
        for (let r = 0; r < 3; r++) {
            g[r] += wGauge * pMeanDotU * revAxis[r];
        }

        for (let i = 0; i < N; i++) {
            const Ri = RList[i];
            const pi = normPoses[i].p;
            const RiTpi = rotMatTransposeVec(Ri, pi);
            for (let r = 0; r < 3; r++) {
                g[r] += pi[r];
                g[r + 3] -= RiTpi[r];
                for (let c = 0; c < 3; c++) {
                    H[r][c + 3] -= Ri[r][c];
                    H[c + 3][r] -= Ri[r][c];
                }
            }
        }

        const sol = solveDenseLinear(H, g);
        if (sol) {
            pivot = [sol[0], sol[1], sol[2]];
            localAnchor = [sol[3], sol[4], sol[5]];
            let sq = 0;
            for (let i = 0; i < N; i++) {
                const pred = sub3(pivot, rotMatVec(RList[i], localAnchor));
                const err = sub3(normPoses[i].p, pred);
                sq += dot3(err, err);
            }
            revPosResidualRmsM = Math.sqrt(sq / N);
        }
    }

    // Velocity summary if timestamps provided
    let peakSpeed = 0;
    if (Array.isArray(timestamps) && timestamps.length === N) {
        for (let i = 1; i < N; i++) {
            const dt = timestamps[i] - timestamps[i - 1];
            if (dt > 1e-6) {
                const dp = sub3(normPoses[i].p, normPoses[i - 1].p);
                const spd = Math.hypot(dp[0], dp[1], dp[2]) / dt;
                if (spd > peakSpeed) peakSpeed = spd;
            }
        }
    }

    // Hypothesis selection: fixed vs revolute vs prismatic
    const isFixed = prismTravel < fixedPosTol && angularSpanRad < fixedRotTol;
    if (isFixed) {
        return {
            type: 'fixed',
            axis: null,
            pivot: pMean,
            localAnchor: [0, 0, 0],
            limits: [0, 0],
            travel: 0,
            angularSpanRad,
            residualRmsM: posSpread,
            angularResidualRmsRad: prismAngResidualRmsRad,
            confidence: Math.max(0.5, 1 - posSpread / Math.max(1e-6, fixedPosTol) * 0.25),
            diagnostics: {
                sampleCount: N,
                posSpread,
                prismTravel,
                prismResidualRmsM,
                revPosResidualRmsM,
                revAngResidualRmsRad,
                prismAngResidualRmsRad,
                peakSpeed,
            },
        };
    }

    // Decide between revolute and prismatic
    const isRevolute =
        angularSpanRad >= fixedRotTol &&
        (revAngResidualRmsRad < prismAngResidualRmsRad * 0.5 || revPosResidualRmsM < prismResidualRmsM);

    if (isRevolute) {
        const relPosErr = revPosResidualRmsM / Math.max(0.05, Math.hypot(...localAnchor), posSpread);
        const relAngErr = revAngResidualRmsRad / Math.max(0.1, angularSpanRad);
        const confidence = Math.max(0.05, Math.min(0.999, 1 - 0.5 * (relPosErr + relAngErr)));
        return {
            type: 'revolute',
            axis: revAxis,
            pivot,
            localAnchor,
            limits: [angMin, angMax],
            travel: angularSpanRad,
            angularSpanRad,
            residualRmsM: revPosResidualRmsM,
            angularResidualRmsRad: revAngResidualRmsRad,
            confidence,
            diagnostics: {
                sampleCount: N,
                posSpread,
                prismTravel,
                prismResidualRmsM,
                revPosResidualRmsM,
                revAngResidualRmsRad,
                prismAngResidualRmsRad,
                rotAxisEigenvalues: rotEig.eigenvalues,
                peakSpeed,
            },
        };
    }

    const relPrismErr = prismResidualRmsM / Math.max(0.02, prismTravel);
    const confidence = Math.max(0.05, Math.min(0.999, 1 - relPrismErr - prismAngResidualRmsRad * 0.5));
    return {
        type: 'prismatic',
        axis: prismAxis,
        pivot: normPoses[0].p.slice(),
        localAnchor: [0, 0, 0],
        limits: [sMin, sMax],
        travel: prismTravel,
        angularSpanRad,
        residualRmsM: prismResidualRmsM,
        angularResidualRmsRad: prismAngResidualRmsRad,
        confidence,
        diagnostics: {
            sampleCount: N,
            posSpread,
            prismTravel,
            prismResidualRmsM,
            revPosResidualRmsM,
            revAngResidualRmsRad,
            prismAngResidualRmsRad,
            posEigenvalues: posEig.eigenvalues,
            peakSpeed,
        },
    };
}

/**
 * Geometric contact & phase-transition inference from multi-body trajectories.
 * Detects contact onset, duration, surface normal direction, and
 * separated / impact / sticking / sliding transitions.
 *
 * @param {object} bodyPoses - Map `{ [bodyId]: Array<{ t, position|at, velocity?, forceN?, radius? }> }`
 * @param {object} [options]
 * @param {number} [options.proximityThreshold=0.02] - Surface gap threshold (m)
 * @param {number} [options.velocityThreshold=0.015] - Tangential slip threshold between sticking and sliding (m/s)
 * @param {number} [options.forceThreshold=0.5]      - Optional contact normal force threshold (N)
 * @param {number|null} [options.groundZ=null]       - Optional static ground plane Z height (m)
 * @param {object} [options.bodyRadii={}]            - Optional per-body bounding sphere radii (m)
 */
export function inferContactsFromTrajectory(bodyPoses, {
    proximityThreshold = 0.02,
    velocityThreshold = 0.015,
    forceThreshold = 0.5,
    groundZ = null,
    bodyRadii = {},
} = {}) {
    if (!bodyPoses || typeof bodyPoses !== 'object') {
        throw new Error('inferContactsFromTrajectory expects a map of bodyId -> pose samples');
    }

    const ids = Object.keys(bodyPoses);
    const episodes = [];
    const transitions = [];

    const getSamplePos = s => s.position ?? s.at ?? [0, 0, 0];
    const getSampleVel = (arr, i) => {
        if (Array.isArray(arr[i].velocity) && arr[i].velocity.length === 3) return arr[i].velocity;
        if (i === 0 && arr.length > 1) {
            const dt = Math.max(1e-6, (arr[1].t ?? 1) - (arr[0].t ?? 0));
            return scale3(sub3(getSamplePos(arr[1]), getSamplePos(arr[0])), 1 / dt);
        }
        if (i > 0) {
            const dt = Math.max(1e-6, (arr[i].t ?? i) - (arr[i - 1].t ?? (i - 1)));
            return scale3(sub3(getSamplePos(arr[i]), getSamplePos(arr[i - 1])), 1 / dt);
        }
        return [0, 0, 0];
    };

    const analyzePair = (idA, idB, frames) => {
        let prevPhase = 'separated';
        let activeEpisode = null;

        for (let i = 0; i < frames.length; i++) {
            const fr = frames[i];
            const inContact = fr.gap <= proximityThreshold || (fr.forceN !== null && fr.forceN >= forceThreshold);
            let phase = 'separated';
            if (inContact) {
                if (prevPhase === 'separated' && fr.normalApproachSpeed > velocityThreshold) {
                    phase = 'impact';
                } else if (fr.tangentialSpeed <= velocityThreshold) {
                    phase = 'sticking';
                } else {
                    phase = 'sliding';
                }
            }

            if (phase !== prevPhase) {
                transitions.push({
                    pair: [idA, idB],
                    t: fr.t,
                    from: prevPhase,
                    to: phase,
                    normal: fr.normal,
                    gap: fr.gap,
                    tangentialSpeed: fr.tangentialSpeed,
                });
            }

            if (inContact && !activeEpisode) {
                activeEpisode = {
                    pair: [idA, idB],
                    onsetTimeS: fr.t,
                    endTimeS: fr.t,
                    durationS: 0,
                    normal: fr.normal.slice(),
                    minGapM: fr.gap,
                    peakTangentialSpeedMs: fr.tangentialSpeed,
                    phases: [phase],
                };
            } else if (inContact && activeEpisode) {
                activeEpisode.endTimeS = fr.t;
                activeEpisode.durationS = Math.max(0, activeEpisode.endTimeS - activeEpisode.onsetTimeS);
                if (fr.gap < activeEpisode.minGapM) activeEpisode.minGapM = fr.gap;
                if (fr.tangentialSpeed > activeEpisode.peakTangentialSpeedMs) {
                    activeEpisode.peakTangentialSpeedMs = fr.tangentialSpeed;
                }
                if (activeEpisode.phases[activeEpisode.phases.length - 1] !== phase) {
                    activeEpisode.phases.push(phase);
                }
            } else if (!inContact && activeEpisode) {
                episodes.push(activeEpisode);
                activeEpisode = null;
            }

            prevPhase = phase;
        }

        if (activeEpisode) episodes.push(activeEpisode);
    };

    // Body-body pairs
    for (let aIdx = 0; aIdx < ids.length; aIdx++) {
        const idA = ids[aIdx];
        const trajA = bodyPoses[idA] ?? [];
        const rA = bodyRadii[idA] ?? trajA[0]?.radius ?? 0;

        for (let bIdx = aIdx + 1; bIdx < ids.length; bIdx++) {
            const idB = ids[bIdx];
            const trajB = bodyPoses[idB] ?? [];
            const rB = bodyRadii[idB] ?? trajB[0]?.radius ?? 0;
            const len = Math.min(trajA.length, trajB.length);
            if (len === 0) continue;

            const frames = [];
            for (let i = 0; i < len; i++) {
                const pA = getSamplePos(trajA[i]);
                const pB = getSamplePos(trajB[i]);
                const diff = sub3(pB, pA);
                const dist = Math.hypot(diff[0], diff[1], diff[2]);
                const normal = dist > 1e-9 ? scale3(diff, 1 / dist) : [0, 0, 1];
                const gap = dist - (rA + rB);
                const vRel = sub3(getSampleVel(trajB, i), getSampleVel(trajA, i));
                const vNorm = dot3(vRel, normal);
                const vTanVec = sub3(vRel, scale3(normal, vNorm));
                const tangentialSpeed = Math.hypot(vTanVec[0], vTanVec[1], vTanVec[2]);
                const fA = trajA[i].forceN;
                const fB = trajB[i].forceN;
                const forceN = Number.isFinite(fA) ? fA : (Number.isFinite(fB) ? fB : null);
                frames.push({
                    t: Number(trajA[i].t ?? i),
                    gap,
                    normal,
                    normalApproachSpeed: -vNorm,
                    tangentialSpeed,
                    forceN,
                });
            }
            analyzePair(idA, idB, frames);
        }

        // Optional ground plane contact
        if (typeof groundZ === 'number' && Number.isFinite(groundZ) && trajA.length > 0) {
            const frames = [];
            for (let i = 0; i < trajA.length; i++) {
                const pA = getSamplePos(trajA[i]);
                const vA = getSampleVel(trajA, i);
                const gap = (pA[2] - rA) - groundZ;
                const tangentialSpeed = Math.hypot(vA[0], vA[1]);
                const forceN = Number.isFinite(trajA[i].forceN) ? trajA[i].forceN : null;
                frames.push({
                    t: Number(trajA[i].t ?? i),
                    gap,
                    normal: [0, 0, 1],
                    normalApproachSpeed: -vA[2],
                    tangentialSpeed,
                    forceN,
                });
            }
            analyzePair(idA, 'ground', frames);
        }
    }

    return {
        episodes,
        transitions,
        contactCount: episodes.length,
    };
}

/**
 * Triangulate conservative 3D AABB and convex hull proxy points from multi-view
 * 3D point observations and/or calibrated camera viewpoint observations.
 *
 * @param {Array<object>} observations - Array of { points3d?, bounds?, cameraAt?, targetEstimate?, depthUncertaintyM? }
 */
export function inferMultiviewBounds(observations = []) {
    if (!Array.isArray(observations) || observations.length === 0) {
        throw new Error('inferMultiviewBounds requires at least one observation');
    }

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const allPts = [];
    const viewDirs = [];

    const pushPt = p => {
        if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) return;
        allPts.push(p.slice());
        for (let k = 0; k < 3; k++) {
            if (p[k] < min[k]) min[k] = p[k];
            if (p[k] > max[k]) max[k] = p[k];
        }
    };

    for (const obs of observations) {
        if (Array.isArray(obs.points3d)) {
            for (const pt of obs.points3d) pushPt(pt);
        }
        if (obs.bounds && Array.isArray(obs.bounds.min) && Array.isArray(obs.bounds.max)) {
            pushPt(obs.bounds.min);
            pushPt(obs.bounds.max);
        }
        if (Array.isArray(obs.position) && obs.position.length === 3) {
            const half = Array.isArray(obs.halfExtents) ? obs.halfExtents : [0.05, 0.05, 0.05];
            pushPt([obs.position[0] - half[0], obs.position[1] - half[1], obs.position[2] - half[2]]);
            pushPt([obs.position[0] + half[0], obs.position[1] + half[1], obs.position[2] + half[2]]);
        }
        if (Array.isArray(obs.cameraAt) && Array.isArray(obs.targetEstimate)) {
            viewDirs.push(norm3(sub3(obs.cameraAt, obs.targetEstimate)));
            const r = Number(obs.estimatedRadiusM) || 0.05;
            const c = obs.targetEstimate;
            pushPt([c[0] - r, c[1] - r, c[2] - r]);
            pushPt([c[0] + r, c[1] + r, c[2] + r]);
        }
    }

    if (!Number.isFinite(min[0])) {
        throw new Error('inferMultiviewBounds found no valid 3D geometric observations');
    }

    // Pad degenerate axes conservatively so collision proxies are always watertight
    for (let k = 0; k < 3; k++) {
        if (max[k] - min[k] < 1e-3) {
            const mid = 0.5 * (min[k] + max[k]);
            min[k] = mid - 0.005;
            max[k] = mid + 0.005;
        }
    }

    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const center = [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])];
    const halfExtents = [0.5 * size[0], 0.5 * size[1], 0.5 * size[2]];

    // Compute view-diversity score from angular spread between camera rays
    let maxBaselineAngleRad = 0;
    for (let i = 0; i < viewDirs.length; i++) {
        for (let j = i + 1; j < viewDirs.length; j++) {
            const ang = Math.acos(Math.max(-1, Math.min(1, dot3(viewDirs[i], viewDirs[j]))));
            if (ang > maxBaselineAngleRad) maxBaselineAngleRad = ang;
        }
    }
    const viewCount = Math.max(observations.length, viewDirs.length);
    const geometricUncertaintyM = viewCount >= 3 && maxBaselineAngleRad > 0.6
        ? 0.005
        : (viewCount === 2 ? 0.015 : 0.04);

    // 8 AABB corners in local body frame (centered at `center`)
    const localHullPoints = [];
    for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
            for (const sz of [-1, 1]) {
                localHullPoints.push([sx * halfExtents[0], sy * halfExtents[1], sz * halfExtents[2]]);
            }
        }
    }

    return {
        min,
        max,
        center,
        size,
        halfExtents,
        localHullPoints,
        pointCount: allPts.length,
        viewCount,
        maxBaselineAngleRad,
        geometricUncertaintyM,
    };
}

// ---------------------------------------------------------------------------
// 5. Pluggable 8-Stage Perception Registry
// ---------------------------------------------------------------------------

export const PERCEPTION_STAGES = Object.freeze([
    'slam_vio',
    'human_hand_pose',
    'detection_segmentation',
    'object_6dof_tracking',
    'multiview_geometry',
    'articulation_inference',
    'contact_inference',
    'task_segmentation',
]);

const PERCEPTION_STAGE_SET = new Set(PERCEPTION_STAGES);

/**
 * Pluggable perception provider registry covering all 8 mandated perception stages,
 * pre-populated with deterministic offline geometric reference adapters.
 */
export class PerceptionRegistry {
    constructor({ registerDefaults = true } = {}) {
        this._providers = new Map();
        this._active = new Map();
        for (const stage of PERCEPTION_STAGES) {
            this._providers.set(stage, new Map());
        }
        if (registerDefaults) {
            this._registerBuiltInAdapters();
        }
    }

    _registerBuiltInAdapters() {
        this.register('slam_vio', 'geometric_odometry_ref', (input = {}) => {
            const poses = Array.isArray(input.cameraPoses) ? input.cameraPoses : [];
            return {
                provider: 'geometric_odometry_ref',
                cameraTrajectory: poses.map((p, idx) => ({
                    t: Number(p.t ?? idx),
                    position: (p.position ?? p.at ?? [0, 0, 1]).slice(),
                    rotation: quatNormalize(p.rotation ?? p.rot ?? [0, 0, 0, 1]),
                })),
                driftEstimateM: poses.length > 1 ? 0.002 * Math.sqrt(poses.length) : 0,
            };
        }, { offline: true, kind: 'reference' });

        this.register('human_hand_pose', 'kinematic_hand_ref', (input = {}) => {
            const tracks = Array.isArray(input.handSamples) ? input.handSamples : [];
            return {
                provider: 'kinematic_hand_ref',
                hands: tracks.map((h, idx) => ({
                    t: Number(h.t ?? idx),
                    side: h.side ?? 'right',
                    wrist: (h.wrist ?? h.position ?? [0, 0, 0]).slice(),
                    pinchApertureM: Number(h.pinchApertureM ?? 0.04),
                })),
            };
        }, { offline: true, kind: 'reference' });

        this.register('detection_segmentation', 'geometric_cluster_ref', (input = {}) => {
            const objs = Array.isArray(input.objects) ? input.objects : [];
            return {
                provider: 'geometric_cluster_ref',
                detections: objs.map((obj, idx) => ({
                    id: obj.id ?? `object-${idx}`,
                    category: obj.category ?? 'rigid_object',
                    confidence: Number(obj.confidence ?? 0.8),
                    affordances: Array.isArray(obj.affordances) ? obj.affordances.slice() : ['graspable'],
                })),
            };
        }, { offline: true, kind: 'reference' });

        this.register('object_6dof_tracking', 'pose_stream_ref', (input = {}) => {
            const tracks = {};
            for (const [id, samples] of Object.entries(input.objectTrajectories ?? {})) {
                tracks[id] = (samples ?? []).map((s, idx) => ({
                    t: Number(s.t ?? idx),
                    position: (s.position ?? s.at ?? [0, 0, 0]).slice(),
                    rotation: quatNormalize(s.rotation ?? s.rot ?? [0, 0, 0, 1]),
                }));
            }
            return { provider: 'pose_stream_ref', tracks };
        }, { offline: true, kind: 'reference' });

        this.register('multiview_geometry', 'conservative_hull_triangulator_ref', (input = {}) => {
            return inferMultiviewBounds(input.observations ?? input);
        }, { offline: true, kind: 'reference' });

        this.register('articulation_inference', 'se3_rodrigues_svd_ref', (input = {}) => {
            return inferArticulationFromTrajectory(input.poses ?? input, input.options ?? {});
        }, { offline: true, kind: 'reference' });

        this.register('contact_inference', 'proximity_stick_slip_ref', (input = {}) => {
            return inferContactsFromTrajectory(input.bodyPoses ?? input, input.options ?? {});
        }, { offline: true, kind: 'reference' });

        this.register('task_segmentation', 'contact_phase_segmenter_ref', (input = {}) => {
            const transitions = Array.isArray(input.transitions) ? input.transitions : [];
            const segments = [];
            for (let i = 0; i < transitions.length; i++) {
                const tr = transitions[i];
                const nextT = transitions[i + 1]?.t ?? tr.t;
                segments.push({
                    index: i,
                    label: `${tr.from}_to_${tr.to}`,
                    startTimeS: tr.t,
                    endTimeS: nextT,
                    pair: tr.pair ?? null,
                });
            }
            return { provider: 'contact_phase_segmenter_ref', segments };
        }, { offline: true, kind: 'reference' });
    }

    register(stage, name, providerFn, metadata = {}) {
        if (!PERCEPTION_STAGE_SET.has(stage)) {
            throw new Error(`Unknown perception stage "${stage}". Expected one of: ${PERCEPTION_STAGES.join(', ')}`);
        }
        if (typeof name !== 'string' || !name.trim()) {
            throw new Error('Perception provider name must be a non-empty string');
        }
        if (typeof providerFn !== 'function') {
            throw new TypeError(`Perception provider "${name}" for stage "${stage}" must be a function`);
        }
        this._providers.get(stage).set(name, { name, fn: providerFn, metadata: { ...metadata } });
        if (!this._active.has(stage)) {
            this._active.set(stage, name);
        }
        return this;
    }

    setActive(stage, name) {
        if (!PERCEPTION_STAGE_SET.has(stage)) {
            throw new Error(`Unknown perception stage "${stage}"`);
        }
        if (!this._providers.get(stage).has(name)) {
            throw new Error(`Perception provider "${name}" is not registered for stage "${stage}"`);
        }
        this._active.set(stage, name);
        return this;
    }

    get(stage, name = null) {
        if (!PERCEPTION_STAGE_SET.has(stage)) {
            throw new Error(`Unknown perception stage "${stage}"`);
        }
        const key = name ?? this._active.get(stage);
        const entry = this._providers.get(stage).get(key);
        if (!entry) throw new Error(`No active provider registered for stage "${stage}"`);
        return entry;
    }

    list(stage = null) {
        if (stage !== null) {
            if (!PERCEPTION_STAGE_SET.has(stage)) {
                throw new Error(`Unknown perception stage "${stage}"`);
            }
            return [...this._providers.get(stage).keys()];
        }
        const out = {};
        for (const st of PERCEPTION_STAGES) {
            out[st] = {
                active: this._active.get(st) ?? null,
                providers: [...this._providers.get(st).keys()],
            };
        }
        return out;
    }

    run(stage, input, { providerName = null } = {}) {
        const entry = this.get(stage, providerName);
        return entry.fn(input);
    }
}

// ---------------------------------------------------------------------------
// 6. Strict Visual vs Mechanical Separation — 9-Stage RealToSimPipeline
// ---------------------------------------------------------------------------

function sanitizeBodyId(raw, fallback = 'obj') {
    const clean = String(raw ?? fallback)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    if (/^[a-z0-9][a-z0-9-]{0,47}$/.test(clean)) return clean;
    return `${fallback}-0`;
}

function defaultMaterialForCategory(category) {
    const cat = String(category ?? '').toLowerCase();
    if (/wood|cabinet|drawer|door|desk|table/.test(cat)) return 'oak_wood';
    if (/glass|beaker|flask|window|screen/.test(cat)) return 'borosilicate_glass';
    if (/steel|metal|rack|frame|rail|hinge/.test(cat)) return 'steel_s235';
    if (/alum/.test(cat)) return 'aluminum_6061';
    if (/paper|book|sheet/.test(cat)) return 'bond_paper';
    if (/rubber|eraser/.test(cat)) return 'rubber_eraser';
    if (/key|cap|plastic|mouse|housing/.test(cat)) return 'pbt_plastic';
    return 'abs_plastic';
}

function estimateMassFromShapeAndMaterial(shape, materialKey) {
    const mat = MATERIALS[materialKey] ?? MATERIALS.abs_plastic;
    let vol = 0.001;
    if (shape.type === 'box') {
        vol = 8 * shape.hx * shape.hy * shape.hz;
    } else if (shape.type === 'sphere') {
        vol = (4 / 3) * Math.PI * shape.r * shape.r * shape.r;
    } else if (shape.type === 'cylinder') {
        vol = Math.PI * shape.r * shape.r * (2 * shape.half);
    } else if (shape.type === 'capsule') {
        vol = Math.PI * shape.r * shape.r * (2 * shape.half) + (4 / 3) * Math.PI * shape.r * shape.r * shape.r;
    }
    // Conservative shell fill factor (0.25) so hollow cabinets/objects don't become solid lead blocks
    return Math.max(0.05, Number((mat.density * vol * 0.25).toFixed(4)));
}

function buildCollisionProxyFromObject(obj, multiviewResult) {
    if (obj.collisionGeometry?.shape) {
        const sh = obj.collisionGeometry.shape;
        return {
            shape: sh,
            proxyKind: sh.type,
            watertight: true,
            derivedFrom: obj.collisionGeometry.derivedFrom ?? 'explicit_collider',
            isValidated: Boolean(obj.collisionGeometry.isValidated ?? true),
            bounds: obj.collisionGeometry.bounds ?? null,
        };
    }

    const bounds = multiviewResult ?? obj.visualGeometry?.bounds ?? null;
    if (bounds && Array.isArray(bounds.halfExtents)) {
        const hx = Math.max(0.005, bounds.halfExtents[0]);
        const hy = Math.max(0.005, bounds.halfExtents[1]);
        const hz = Math.max(0.005, bounds.halfExtents[2]);
        return {
            shape: { type: 'box', hx, hy, hz },
            proxyKind: 'box',
            watertight: true,
            derivedFrom: multiviewResult ? 'multiview_bounds' : 'visual_bounds_proxy',
            isValidated: Boolean(multiviewResult),
            bounds: { min: bounds.min, max: bounds.max, size: bounds.size ?? [2 * hx, 2 * hy, 2 * hz] },
        };
    }

    if (bounds && Array.isArray(bounds.min) && Array.isArray(bounds.max)) {
        const hx = Math.max(0.005, 0.5 * (bounds.max[0] - bounds.min[0]));
        const hy = Math.max(0.005, 0.5 * (bounds.max[1] - bounds.min[1]));
        const hz = Math.max(0.005, 0.5 * (bounds.max[2] - bounds.min[2]));
        return {
            shape: { type: 'box', hx, hy, hz },
            proxyKind: 'box',
            watertight: true,
            derivedFrom: 'visual_aabb_fallback',
            isValidated: false,
            bounds: { min: bounds.min, max: bounds.max, size: [2 * hx, 2 * hy, 2 * hz] },
        };
    }

    const half = Array.isArray(obj.halfExtents) && obj.halfExtents.length === 3
        ? obj.halfExtents.map(v => Math.max(0.005, Number(v) || 0.05))
        : [0.05, 0.05, 0.05];

    return {
        shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] },
        proxyKind: 'box',
        watertight: true,
        derivedFrom: 'default_primitive_fallback',
        isValidated: false,
        bounds: {
            min: [-half[0], -half[1], -half[2]],
            max: [half[0], half[1], half[2]],
            size: [2 * half[0], 2 * half[1], 2 * half[2]],
        },
    };
}

/**
 * 9-stage Real-to-Sim Reconstruction Pipeline:
 *   1. rawObservations
 *   2. calibratedTrajectories
 *   3. semanticGeometricReconstruction
 *   4. physicalSceneGraph
 *   5. executableCommandAgiScene (strictly validated by `validateSim`)
 *   6. inverseOptimizationHook
 *   7. uncertaintyAudit (runs `auditPhysicalIntegrity` + emits `visualCollisionIntegrityWarning` / `visualOnlyWarning`)
 *   8. independentValidationHook
 *   9. activeAcquisitionProposals (ranked by `ActiveSysIdPlanner`)
 */
export class RealToSimPipeline {
    constructor({
        perceptionRegistry = null,
        sysIdPlanner = null,
        inverseOptimizer = null,
        independentValidator = null,
        defaultHz = 240,
        gravity = [0, 0, -9.80665],
    } = {}) {
        this.perception = perceptionRegistry ?? new PerceptionRegistry();
        this.planner = sysIdPlanner ?? new ActiveSysIdPlanner();
        this.inverseOptimizer = typeof inverseOptimizer === 'function' ? inverseOptimizer : null;
        this.independentValidator = typeof independentValidator === 'function' ? independentValidator : null;
        this.defaultHz = defaultHz;
        this.gravity = gravity.slice();
    }

    reconstruct({
        sceneName = 'reconstructed-scene',
        description = 'Real-to-sim reconstructed physical scene',
        mcapBuffer = null,
        lerobotEpisode = null,
        streams = [],
        objects = [],
        cameraPoses = [],
        includeFloor = true,
        floorZ = 0,
        seed = 42,
    } = {}) {
        // -----------------------------------------------------------------
        // Stage 1: rawObservations
        // -----------------------------------------------------------------
        const parsedMcap = mcapBuffer ? parseMcapBuffer(mcapBuffer) : null;
        const parsedLeRobot = lerobotEpisode
            ? (lerobotEpisode.streams && lerobotEpisode.provenance ? lerobotEpisode : importLeRobotEpisode(lerobotEpisode))
            : null;
        const normalizedStreams = (streams ?? []).map(st =>
            st && st.samples && st.calibration ? st : importTimestampedStream(st.raw ?? st, st.options ?? {}),
        );

        const rawObservations = {
            mcap: parsedMcap
                ? {
                    header: parsedMcap.header,
                    schemaCount: parsedMcap.schemas.length,
                    channelCount: parsedMcap.channels.length,
                    messageCount: parsedMcap.messages.length,
                }
                : null,
            lerobot: parsedLeRobot
                ? {
                    format: parsedLeRobot.format,
                    episodeIndex: parsedLeRobot.episodeIndex,
                    task: parsedLeRobot.task,
                    frameCount: parsedLeRobot.frameCount,
                }
                : null,
            streamCount: normalizedStreams.length,
            objectInputCount: objects.length,
        };

        // -----------------------------------------------------------------
        // Stage 2: calibratedTrajectories
        // -----------------------------------------------------------------
        const slamOut = this.perception.run('slam_vio', { cameraPoses });
        const objectTrajectories = {};
        for (const obj of objects) {
            const id = sanitizeBodyId(obj.id, 'obj');
            if (Array.isArray(obj.trajectory) && obj.trajectory.length > 0) {
                objectTrajectories[id] = obj.trajectory;
            }
        }
        // Also extract pose_6dof streams mapped to object IDs
        for (const st of normalizedStreams) {
            if (st.modality === 'pose_6dof' && st.sensorId) {
                const id = sanitizeBodyId(st.sensorId, 'obj');
                if (!objectTrajectories[id]) {
                    objectTrajectories[id] = st.samples.map(s => ({
                        t: s.t,
                        position: s.data.position ?? s.data.at ?? [s.data.x ?? 0, s.data.y ?? 0, s.data.z ?? 0],
                        rotation: s.data.rotation ?? s.data.rot ?? [
                            s.data.qx ?? 0, s.data.qy ?? 0, s.data.qz ?? 0, s.data.qw ?? 1,
                        ],
                    }));
                }
            }
        }
        const trackingOut = this.perception.run('object_6dof_tracking', { objectTrajectories });
        const calibratedTrajectories = {
            cameraTrajectory: slamOut.cameraTrajectory,
            objectTracks: trackingOut.tracks,
        };

        // -----------------------------------------------------------------
        // Stage 3: semanticGeometricReconstruction (STRICT separation!)
        // -----------------------------------------------------------------
        const detectionOut = this.perception.run('detection_segmentation', { objects });
        const detectionById = new Map(detectionOut.detections.map(d => [sanitizeBodyId(d.id, 'obj'), d]));

        const reconstructedObjects = [];
        const usedIds = new Set();
        if (includeFloor) usedIds.add('floor');

        for (let i = 0; i < objects.length; i++) {
            const raw = objects[i];
            let id = sanitizeBodyId(raw.id, `obj-${i}`);
            while (usedIds.has(id)) id = `${id}-${i}`;
            usedIds.add(id);

            const track = trackingOut.tracks[id] ?? [];
            const mvBounds = Array.isArray(raw.multiviewObservations) && raw.multiviewObservations.length > 0
                ? this.perception.run('multiview_geometry', { observations: raw.multiviewObservations })
                : null;

            const articulation = track.length >= 2
                ? this.perception.run('articulation_inference', {
                    poses: track,
                    options: { timestamps: track.map(p => p.t) },
                })
                : {
                    type: raw.articulation?.type ?? 'fixed',
                    axis: raw.articulation?.axis ?? null,
                    pivot: raw.articulation?.pivot ?? null,
                    localAnchor: raw.articulation?.localAnchor ?? [0, 0, 0],
                    limits: raw.articulation?.limits ?? [0, 0],
                    travel: 0,
                    angularSpanRad: 0,
                    residualRmsM: 0,
                    angularResidualRmsRad: 0,
                    confidence: raw.articulation ? 0.8 : 0.4,
                };

            const visKind = raw.visualGeometry?.kind ?? raw.visualKind ?? 'mesh';
            const visualGeometry = {
                kind: visKind, // 'mesh' | 'gaussian_splat' | 'point_cloud' | 'parametric_cad'
                assetRef: raw.visualGeometry?.assetRef ?? raw.assetRef ?? null,
                vertexCount: raw.visualGeometry?.vertexCount ?? null,
                splatCount: raw.visualGeometry?.splatCount ?? null,
                bounds: raw.visualGeometry?.bounds ?? (mvBounds ? { min: mvBounds.min, max: mvBounds.max } : null),
                // Strictly false until physical inverse optimization / calibration verifies mechanical equivalence!
                mechanicallyValidated: Boolean(raw.visualGeometry?.mechanicallyValidated === true),
            };

            const collisionGeometry = buildCollisionProxyFromObject(raw, mvBounds);

            const det = detectionById.get(id);
            const category = raw.category ?? det?.category ?? 'rigid_object';
            const inferredSemantics = {
                category,
                affordances: Array.isArray(raw.affordances)
                    ? raw.affordances.slice()
                    : (det?.affordances ?? ['contact_surface']),
                articulation,
                parentId: raw.parentId ? sanitizeBodyId(raw.parentId) : null,
                confidence: Number(raw.confidence ?? det?.confidence ?? 0.75),
            };

            const matKey = raw.materialId && Object.hasOwn(MATERIALS, raw.materialId)
                ? raw.materialId
                : defaultMaterialForCategory(category);
            const matProvenance = raw.materialProvenance ?? (raw.materialId ? 'inferred' : 'assumed');
            const materialMetadata = {
                materialId: matKey,
                provenance: matProvenance, // 'assumed' | 'inferred' | 'measured'
                uncertainty: {
                    frictionStd: matProvenance === 'measured' ? 0.02 : (matProvenance === 'inferred' ? 0.08 : 0.18),
                    massRelStd: matProvenance === 'measured' ? 0.03 : (matProvenance === 'inferred' ? 0.15 : 0.35),
                    stiffnessRelStd: matProvenance === 'measured' ? 0.05 : (matProvenance === 'inferred' ? 0.25 : 0.50),
                },
                properties: MATERIALS[matKey],
            };

            const initialPos = track[0]?.position
                ?? (Array.isArray(raw.at) ? raw.at.slice() : null)
                ?? (mvBounds ? mvBounds.center.slice() : [0, 0, floorZ + (collisionGeometry.shape.hz ?? 0.05)]);
            const initialRot = track[0]?.rotation
                ?? (Array.isArray(raw.rot) ? quatNormalize(raw.rot) : [0, 0, 0, 1]);

            const isArticulatedChild = articulation.type === 'prismatic' || articulation.type === 'revolute';
            const bodyType = raw.bodyType ?? (isArticulatedChild || raw.dynamic ? 'dynamic' : 'fixed');
            const mass = bodyType === 'dynamic'
                ? (typeof raw.mass === 'number' && raw.mass > 0
                    ? raw.mass
                    : estimateMassFromShapeAndMaterial(collisionGeometry.shape, matKey))
                : undefined;

            reconstructedObjects.push({
                id,
                bodyType,
                at: initialPos,
                rot: initialRot,
                mass,
                visualGeometry,
                collisionGeometry,
                inferredSemantics,
                materialMetadata,
                hadExplicitCollider: Boolean(raw.collisionGeometry?.shape),
                multiviewUncertaintyM: mvBounds?.geometricUncertaintyM ?? 0.05,
            });
        }

        const semanticGeometricReconstruction = {
            objects: reconstructedObjects,
        };

        // -----------------------------------------------------------------
        // Stage 4: physicalSceneGraph
        // -----------------------------------------------------------------
        const contactInference = this.perception.run('contact_inference', {
            bodyPoses: trackingOut.tracks,
            options: { groundZ: includeFloor ? floorZ : null },
        });
        const taskSegmentation = this.perception.run('task_segmentation', {
            transitions: contactInference.transitions,
        });

        const jointEdges = [];
        for (const obj of reconstructedObjects) {
            const art = obj.inferredSemantics.articulation;
            if (art.type === 'prismatic' || art.type === 'revolute') {
                const parentId = obj.inferredSemantics.parentId
                    ?? (includeFloor ? 'floor' : null);
                if (parentId && (parentId === 'floor' || reconstructedObjects.some(o => o.id === parentId))) {
                    jointEdges.push({
                        id: sanitizeBodyId(`joint-${parentId}-${obj.id}`, 'joint'),
                        type: art.type,
                        parentId,
                        childId: obj.id,
                        axis: art.axis,
                        pivot: art.pivot,
                        localAnchor: art.localAnchor,
                        limits: art.limits,
                        confidence: art.confidence,
                    });
                }
            }
        }

        const physicalSceneGraph = {
            nodes: reconstructedObjects.map(o => ({
                id: o.id,
                bodyType: o.bodyType,
                visualKind: o.visualGeometry.kind,
                collisionProxy: o.collisionGeometry.proxyKind,
                materialId: o.materialMetadata.materialId,
                category: o.inferredSemantics.category,
            })),
            joints: jointEdges,
            inferredContacts: contactInference.episodes,
            taskSegments: taskSegmentation.segments,
        };

        // -----------------------------------------------------------------
        // Stage 5: executableCommandAgiScene (canonical `sim.js` scene)
        // -----------------------------------------------------------------
        const bodies = [];
        const constraints = [];
        const contacts = [];
        const bodyAtById = new Map();

        if (includeFloor) {
            const floorBody = {
                id: 'floor',
                type: 'fixed',
                shape: { type: 'box', hx: 5, hy: 5, hz: 0.05 },
                at: [0, 0, floorZ - 0.05],
                friction: MATERIALS.oak_wood.muDynamic,
                restitution: MATERIALS.oak_wood.restitution,
            };
            tagBodyMaterial(floorBody, 'oak_wood');
            bodies.push(floorBody);
            bodyAtById.set('floor', floorBody.at);
        }

        for (const obj of reconstructedObjects) {
            const mat = MATERIALS[obj.materialMetadata.materialId] ?? MATERIALS.abs_plastic;
            const body = {
                id: obj.id,
                type: obj.bodyType,
                shape: obj.collisionGeometry.shape,
                at: obj.at.slice(),
                rot: obj.rot.slice(),
                friction: mat.muDynamic,
                restitution: mat.restitution,
            };
            if (obj.bodyType === 'dynamic') {
                body.mass = obj.mass;
            }
            tagBodyMaterial(body, obj.materialMetadata.materialId);
            bodies.push(body);
            bodyAtById.set(obj.id, body.at);
        }

        for (const j of jointEdges) {
            const parentAt = bodyAtById.get(j.parentId) ?? [0, 0, 0];
            const childAt = bodyAtById.get(j.childId) ?? [0, 0, 0];
            const anchorA = j.pivot ? sub3(j.pivot, parentAt) : sub3(childAt, parentAt);
            const anchorB = Array.isArray(j.localAnchor) ? j.localAnchor.slice() : [0, 0, 0];
            const constraint = {
                id: j.id,
                type: j.type,
                a: j.parentId,
                b: j.childId,
                anchor_a: anchorA,
                anchor_b: anchorB,
                axis: norm3(j.axis ?? [1, 0, 0]),
                limits: [j.limits[0], j.limits[1]],
            };
            constraints.push(constraint);

            const excl = {
                id: sanitizeBodyId(`excl-${j.parentId}-${j.childId}`, 'excl'),
                a: j.parentId,
                b: j.childId,
                collide: false,
            };
            tagContactExclusion(excl, 'internal_joint_pair');
            contacts.push(excl);
        }

        const executableCommandAgiScene = validateSim({
            name: sceneName,
            description,
            hz: this.defaultHz,
            gravity: this.gravity.slice(),
            seed,
            bodies,
            constraints,
            contacts,
        });

        // -----------------------------------------------------------------
        // Stage 6: inverseOptimizationHook
        // -----------------------------------------------------------------
        let inverseOptimizationHook;
        if (this.inverseOptimizer) {
            const optResult = this.inverseOptimizer({
                scene: executableCommandAgiScene,
                objects: reconstructedObjects,
                trajectories: calibratedTrajectories,
                sceneGraph: physicalSceneGraph,
            });
            // Apply verified physical calibrations if returned
            if (optResult?.calibratedObjects && typeof optResult.calibratedObjects === 'object') {
                for (const obj of reconstructedObjects) {
                    const cal = optResult.calibratedObjects[obj.id];
                    if (!cal) continue;
                    if (cal.materialProvenance) obj.materialMetadata.provenance = cal.materialProvenance;
                    if (cal.mechanicallyValidated === true) obj.visualGeometry.mechanicallyValidated = true;
                    if (cal.collisionValidated === true) obj.collisionGeometry.isValidated = true;
                    if (cal.uncertainty) {
                        obj.materialMetadata.uncertainty = { ...obj.materialMetadata.uncertainty, ...cal.uncertainty };
                    }
                }
            }
            inverseOptimizationHook = {
                executed: true,
                status: 'calibrated',
                result: optResult ?? null,
            };
        } else {
            inverseOptimizationHook = {
                executed: false,
                status: 'pending_inverse_optimization',
                pendingTargets: reconstructedObjects
                    .filter(o => o.materialMetadata.provenance === 'assumed' || !o.visualGeometry.mechanicallyValidated)
                    .map(o => ({
                        bodyId: o.id,
                        materialProvenance: o.materialMetadata.provenance,
                        mechanicallyValidated: o.visualGeometry.mechanicallyValidated,
                    })),
            };
        }

        // -----------------------------------------------------------------
        // Stage 7: uncertaintyAudit (+ explicit visualCollisionIntegrityWarning!)
        // -----------------------------------------------------------------
        const integrityAudit = auditPhysicalIntegrity({
            bodies: executableCommandAgiScene.bodies,
            constraints: executableCommandAgiScene.constraints,
            contacts: executableCommandAgiScene.contacts,
            preset: sceneName,
            requireAllMaterials: true,
        });

        const visualCollisionIntegrityWarnings = [];
        for (const obj of reconstructedObjects) {
            const isSplat = obj.visualGeometry.kind === 'gaussian_splat';
            const unvalidatedVisual = !obj.visualGeometry.mechanicallyValidated;
            const missingExplicitCollider = !obj.hadExplicitCollider && !obj.collisionGeometry.isValidated;
            const uncalibratedParams = obj.materialMetadata.provenance === 'assumed';

            if (isSplat && (missingExplicitCollider || unvalidatedVisual || uncalibratedParams)) {
                visualCollisionIntegrityWarnings.push({
                    code: 'visual_collision_integrity_warning',
                    severity: 'warning',
                    bodyId: obj.id,
                    visualKind: obj.visualGeometry.kind,
                    mechanicallyValidated: obj.visualGeometry.mechanicallyValidated,
                    collisionValidated: obj.collisionGeometry.isValidated,
                    materialProvenance: obj.materialMetadata.provenance,
                    message:
                        `Body "${obj.id}" uses a raw Gaussian splat visual representation without verified collision approximation ` +
                        `or physical parameter identification (mechanicallyValidated=${obj.visualGeometry.mechanicallyValidated}, ` +
                        `collisionValidated=${obj.collisionGeometry.isValidated}, materialProvenance=${obj.materialMetadata.provenance}). ` +
                        `A Gaussian splat is visual-only and must NOT be treated as a mechanically validated collider.`,
                });
            } else if (unvalidatedVisual && (missingExplicitCollider || uncalibratedParams)) {
                visualCollisionIntegrityWarnings.push({
                    code: 'visual_collision_integrity_warning',
                    severity: 'warning',
                    bodyId: obj.id,
                    visualKind: obj.visualGeometry.kind,
                    mechanicallyValidated: obj.visualGeometry.mechanicallyValidated,
                    collisionValidated: obj.collisionGeometry.isValidated,
                    materialProvenance: obj.materialMetadata.provenance,
                    message:
                        `Body "${obj.id}" visual ${obj.visualGeometry.kind} is not mechanically validated ` +
                        `(collisionValidated=${obj.collisionGeometry.isValidated}, materialProvenance=${obj.materialMetadata.provenance}).`,
                });
            }
        }

        const hasVisualOnlyWarning = visualCollisionIntegrityWarnings.length > 0;
        const uncertaintyAudit = {
            physicalIntegrityAudit: integrityAudit,
            visualCollisionIntegrityWarning: hasVisualOnlyWarning ? visualCollisionIntegrityWarnings : null,
            visualCollisionIntegrityWarnings,
            visualOnlyWarning: hasVisualOnlyWarning,
            objectUncertainties: reconstructedObjects.map(o => ({
                bodyId: o.id,
                geometricUncertaintyM: o.multiviewUncertaintyM,
                materialProvenance: o.materialMetadata.provenance,
                materialUncertainty: o.materialMetadata.uncertainty,
                articulationType: o.inferredSemantics.articulation.type,
                articulationConfidence: o.inferredSemantics.articulation.confidence,
                mechanicallyValidated: o.visualGeometry.mechanicallyValidated,
            })),
        };

        // -----------------------------------------------------------------
        // Stage 8: independentValidationHook
        // -----------------------------------------------------------------
        let independentValidationHook;
        if (this.independentValidator) {
            const valOut = this.independentValidator({
                scene: executableCommandAgiScene,
                objects: reconstructedObjects,
                uncertaintyAudit,
            });
            independentValidationHook = {
                executed: true,
                validated: Boolean(valOut?.passed ?? valOut?.ok ?? false),
                result: valOut ?? null,
            };
        } else {
            independentValidationHook = {
                executed: false,
                validated: false,
                status: 'pending_independent_validation',
            };
        }

        // -----------------------------------------------------------------
        // Stage 9: activeAcquisitionProposals (via ActiveSysIdPlanner)
        // -----------------------------------------------------------------
        const candidateProtocols = [];
        for (const obj of reconstructedObjects) {
            // Geometric / visual-only uncertainty -> multiview camera capture
            if (!obj.collisionGeometry.isValidated || obj.multiviewUncertaintyM > 0.015) {
                const cams = proposeStandardExperiments('multiview_camera_capture', {
                    targetId: obj.id,
                    targetPosition: obj.at,
                    azimuthsDeg: [0, 120, 240],
                });
                const gVar = obj.multiviewUncertaintyM * obj.multiviewUncertaintyM;
                for (const c of cams) {
                    candidateProtocols.push({
                        ...c,
                        posteriorCov: [[gVar]],
                        jacobian: [[1.0]],
                        noiseCov: [[0.004 * 0.004]],
                        parameterNames: [`${obj.id}_geometry_extent_m`],
                    });
                }
            }

            // Assumed friction -> Stribeck sliding sweep
            if (obj.materialMetadata.provenance !== 'measured') {
                const slides = proposeStandardExperiments('stribeck_sliding_sweep', {
                    targetId: obj.id,
                    targetPosition: obj.at,
                    slidingVelocitiesMs: [0.005, 0.05],
                    normalForcesN: [5.0],
                });
                const muVar = Math.pow(obj.materialMetadata.uncertainty.frictionStd, 2);
                for (const s of slides) {
                    const fn = s.parameters.normalForceN;
                    candidateProtocols.push({
                        ...s,
                        posteriorCov: [[muVar, 0], [0, muVar * 0.5]],
                        jacobian: [[fn, fn * Math.exp(-Math.pow(s.parameters.velocityMs / 0.025, 2))]],
                        noiseCov: [[0.15 * 0.15]],
                        parameterNames: [`${obj.id}_mu_k`, `${obj.id}_delta_mu_s`],
                    });
                }
            }

            // Inferred articulation -> articulated travel sweep
            const artType = obj.inferredSemantics.articulation.type;
            if (artType === 'prismatic' || artType === 'revolute') {
                const sweeps = proposeStandardExperiments('articulated_travel_sweep', {
                    targetId: obj.id,
                    targetPosition: obj.at,
                    jointType: artType,
                    travelLimits: obj.inferredSemantics.articulation.limits,
                    sweepVelocitiesMs: [0.03, 0.15],
                });
                for (const sw of sweeps) {
                    const v = sw.parameters.velocityMs;
                    candidateProtocols.push({
                        ...sw,
                        posteriorCov: [[0.25, 0], [0, 0.5]],
                        jacobian: [[1.0, v]],
                        noiseCov: [[0.1 * 0.1]],
                        parameterNames: [`${obj.id}_rail_friction`, `${obj.id}_rail_damping`],
                    });
                }
            }
        }

        const activeAcquisitionProposals = candidateProtocols.length > 0
            ? this.planner.rankCandidates(candidateProtocols)
            : { best: null, ranked: [], summary: { candidateCount: 0 } };

        return {
            stages: {
                rawObservations,
                calibratedTrajectories,
                semanticGeometricReconstruction,
                physicalSceneGraph,
                executableCommandAgiScene,
                inverseOptimizationHook,
                uncertaintyAudit,
                independentValidationHook,
                activeAcquisitionProposals,
            },
            // Convenient top-level accessors
            scene: executableCommandAgiScene,
            objects: reconstructedObjects,
            sceneGraph: physicalSceneGraph,
            uncertaintyAudit,
            visualCollisionIntegrityWarning: uncertaintyAudit.visualCollisionIntegrityWarning,
            visualOnlyWarning: uncertaintyAudit.visualOnlyWarning,
            activeAcquisitionProposals,
        };
    }
}
