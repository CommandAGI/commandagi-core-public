/** CommandAGI synchronized ADS1299 capture. Raw counts retain bank status; no calibration is implied. */
export const COUNTS = [16, 32, 64, 128, 256];
export const PADS = ['air', 'round-tip', 'spike-tip', 'gel'];
export const MAX_PACKET = 900;
const CAUSES = ['none', 'interlock', 'identity', 'configuration', 'clock', 'readout', 'storage', 'overflow'];
export function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}
export function decode(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 36 || bytes.length > MAX_PACKET)
        throw Error('EEG frame size');
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = v.getUint16(4, true), type = bytes[6], pad = PADS[bytes[7]], channels = v.getUint16(8, true);
    if (bytes[0] !== 69 || bytes[1] !== 69 || bytes[2] !== 71 || bytes[3] !== 33 || length !== bytes.length)
        throw Error('EEG frame header');
    if (!COUNTS.includes(channels) || !pad || v.getUint16(10, true) !== 500 || ![1, 2, 3].includes(type))
        throw Error('EEG acquisition configuration');
    if (length !== (type === 1 ? 36 + channels / 8 * 27 : 36)) throw Error('EEG payload size');
    if (crc32(bytes.subarray(0, length - 4)) !== v.getUint32(length - 4, true)) throw Error('EEG frame CRC');
    const tick = v.getBigUint64(20, true);
    if (tick > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('EEG tick exceeds exact range');
    const flags = v.getUint32(28, true);
    const base = { src: 'device', session: v.getUint32(12, true), sequence: v.getUint32(16, true),
        tickUs: Number(tick), channels, pad, rate: 500, gain: 1, unit: 'count', calibrated: false };
    if (!base.session) throw Error('EEG session must be nonzero');
    if (type !== 1) {
        const state = ['stopped', 'recording', 'fault'][flags & 255], cause = CAUSES[flags >>> 8];
        if (!state || !cause || (state === 'fault') !== (cause !== 'none') || (type === 3 && state !== 'stopped'))
            throw Error('EEG state flags');
        return { ...base, kind: type === 3 ? 'end' : 'state', state, cause };
    }
    if (flags !== 0) throw Error('EEG sample flags');
    const counts = [], bankStatus = [], clipped = [];
    for (let b = 0; b < channels / 8; b++) {
        const offset = 32 + b * 27;
        if ((bytes[offset] & 240) !== 192) throw Error('EEG bank synchronization');
        bankStatus.push((bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2]);
        for (let i = 0; i < 8; i++) {
            const p = offset + 3 + i * 3;
            let value = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
            if (value & 0x800000) value -= 0x1000000;
            counts.push(value);
            if (value === -8388608 || value === 8388607) clipped.push(b * 8 + i);
        }
    }
    return { ...base, kind: 'samples', counts, bankStatus, clipped, contactQuality: 'unknown' };
}
/** Bounded framing: corruption fails the stream; it never searches ahead and silently drops bytes. */
export function decoder() {
    let pending = new Uint8Array(0), ended = false;
    return {
        push(chunk) {
            if (ended) throw Error('EEG decoder is closed');
            const results = [];
            let offset = 0;
            while (offset < chunk.length) {
                const target = pending.length < 6 ? 6 : pending[4] | pending[5] << 8;
                if (target < 6 || target > MAX_PACKET) throw Error('EEG frame size');
                const count = Math.min(target - pending.length, chunk.length - offset);
                const next = new Uint8Array(pending.length + count);
                next.set(pending); next.set(chunk.subarray(offset, offset + count), pending.length);
                pending = next; offset += count;
                if (pending.length >= 6) {
                    const size = pending[4] | pending[5] << 8;
                    if (size < 36 || size > MAX_PACKET) throw Error('EEG frame size');
                    if (pending.length === size) { results.push(decode(pending)); pending = new Uint8Array(0); }
                }
            }
            return results;
        },
        finish() { ended = true; if (pending.length) throw Error('EEG recording interrupted inside a frame'); },
    };
}
/** A reader can join mid-capture, but cannot merge sessions or hide a missing sample. */
export function sequenceCheck() {
    let previous = null, terminal = false;
    return record => {
        if (terminal) throw Error('EEG records after terminal state');
        if (previous && (record.session !== previous.session || record.channels !== previous.channels || record.pad !== previous.pad))
            throw Error('EEG acquisition changed within a stream');
        const expected = previous ? previous.sequence + (previous.kind === 'samples' ? 1 : 0) : record.sequence;
        if (record.sequence !== expected || (previous && record.tickUs < previous.tickUs)) throw Error('EEG sequence or clock gap');
        if (record.kind === 'samples' && previous?.kind === 'samples' && (record.tickUs - previous.tickUs < 1800 || record.tickUs - previous.tickUs > 2200))
            throw Error('EEG sample clock gap');
        terminal = record.kind === 'end' || record.state === 'fault';
        previous = record;
        return record;
    };
}
