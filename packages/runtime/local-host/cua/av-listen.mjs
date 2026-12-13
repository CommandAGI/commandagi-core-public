/**
 * What a realtime chooser can hear: pure functions over 24 kHz signed 16-bit stereo blocks from a sink's monitor.
 * No game state enters here. A block is 10 ms; a chooser keeps its own short history. Nothing here understands
 * speech: spoken words are heard by a model (a speech model's transcript read by the model agent, or the realtime agent),
 * never matched to a closed list of reference phrases (AGENTS.md § code).
 */
export const RATE = 24000, BLOCK = 240;

/** One 10 ms block of interleaved s16le stereo → { l, r } rms (0..1) and the samples as two Float32Arrays. */
export function block(buf) {
    const n = buf.length / 4, l = new Float32Array(n), r = new Float32Array(n);
    let sl = 0, sr = 0;
    for (let i = 0; i < n; i++) {
        l[i] = buf.readInt16LE(i * 4) / 32768; r[i] = buf.readInt16LE(i * 4 + 2) / 32768;
        sl += l[i] * l[i]; sr += r[i] * r[i];
    }
    return { l, r, rmsL: Math.sqrt(sl / n), rmsR: Math.sqrt(sr / n), rms: Math.sqrt((sl + sr) / (2 * n)) };
}

/** Equal-power stereo pan (-1 left … +1 right) from the channel energies of the blocks, the inverse of a StereoPanner. */
export function panOf(blocks) {
    let l = 0, r = 0;
    for (const b of blocks) { l += b.rmsL * b.rmsL; r += b.rmsR * b.rmsR; }
    if (l + r < 1e-9) return null;
    return 4 / Math.PI * Math.atan2(Math.sqrt(r), Math.sqrt(l)) - 1;
}

/** Goertzel power of one frequency over mono samples. */
export function goertzel(samples, hz, rate = RATE) {
    const w = 2 * Math.cos(2 * Math.PI * hz / rate);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < samples.length; i++) { const s = samples[i] + w * s1 - s2; s2 = s1; s1 = s; }
    return (s1 * s1 + s2 * s2 - w * s1 * s2) / samples.length;
}
export const mono = blocks => { const out = new Float32Array(blocks.length * BLOCK); blocks.forEach((b, k) => b.l.forEach((v, i) => { out[k * BLOCK + i] = (v + b.r[i]) / 2; })); return out; };
/** The candidate pitch whose Goertzel power is greatest over these blocks. */
export const nearestPitch = (blocks, pitches) => { const m = mono(blocks), p = pitches.map(f => goertzel(m, f)); return p.indexOf(Math.max(...p)); };

/** Rising edge of sound: a block above `on` after `quiet` blocks below it. → { onset(block) } called per block. */
export function onsetDetector({ on = 0.01, quiet = 8 } = {}) {
    let silent = quiet;
    return rms => { const edge = rms >= on && silent >= quiet; silent = rms >= on ? 0 : silent + 1; return edge; };
}
