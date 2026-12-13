/**
 * What an instrument harness hears: the notes a phrase was played as, read from the mono s16le PCM a private sink's
 * monitor recorded (`parec --raw --channels=1 --format=s16le`). Pure functions over the recording; no model, no file
 * format of our own, and no access to the player's score. A harness that echoes a phrase must take the phrase from
 * here, so the take can be judged against what was heard (docs/computer-use.md § the music studio as an instrument).
 */
export const RATE = 24000;

/** The recording as normalized mono samples. */
export function monoSamples(buffer, rate = RATE) {
    const count = Math.floor(buffer.length / 2);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = buffer.readInt16LE(i * 2) / 32768;
    return { samples: out, rate };
}

const blockRms = (samples, from, to) => {
    let sum = 0;
    for (let i = from; i < to && i < samples.length; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, to - from));
};

/**
 * Where each sound starts: a block rising above `onRms` after at least `gapMs` under it. A synth note's release is
 * quiet enough that one note reads as one segment; a legato phrase would read as one long segment, which is why the
 * phrases this bench plays leave a beat between notes.
 */
export function onsets({ samples, rate = RATE }, { blockMs = 10, onRms = 0.006, gapMs = 60 } = {}) {
    const size = Math.max(1, Math.round(rate * blockMs / 1000));
    const runs = [];
    let speaking = false, start = 0, quiet = 0;
    for (let at = 0; at + size <= samples.length; at += size) {
        const loud = blockRms(samples, at, at + size) >= onRms;
        if (loud && !speaking) { speaking = true; start = at; quiet = 0; }
        else if (loud) quiet = 0;
        else if (speaking && ++quiet * blockMs >= gapMs) {
            speaking = false;
            runs.push({ fromMs: start * 1000 / rate, toMs: (at - quiet * size) * 1000 / rate });
        }
    }
    if (speaking) runs.push({ fromMs: start * 1000 / rate, toMs: samples.length * 1000 / rate });
    return runs;
}

export const midiFrequency = midi => 440 * 2 ** ((midi - 69) / 12);

/** Energy at one frequency (Goertzel) over a window of samples. */
export function toneEnergy(samples, fromMs, toMs, hz, rate = RATE) {
    const from = Math.max(0, Math.round(fromMs * rate / 1000)), to = Math.min(samples.length, Math.round(toMs * rate / 1000));
    const k = Math.cos(2 * Math.PI * hz / rate);
    let s0 = 0, s1 = 0, s2 = 0;
    for (let i = from; i < to; i++) { s0 = samples[i] + 2 * k * s1 - s2; s2 = s1; s1 = s0; }
    return (s1 * s1 + s2 * s2 - 2 * k * s1 * s2) / Math.max(1, to - from) ** 2;
}

/** The nearest equal-tempered pitch to what one segment plays: the strongest of MIDI `min`..`max`. */
export function nearestMidi(samples, fromMs, toMs, { rate = RATE, min = 48, max = 84, attackMs = 40 } = {}) {
    const from = fromMs + attackMs, to = Math.max(from + 40, Math.min(toMs, from + 200));
    let best = null, bestEnergy = -Infinity;
    for (let midi = min; midi <= max; midi++) {
        const energy = toneEnergy(samples, from, to, midiFrequency(midi), rate);
        if (energy > bestEnergy) { bestEnergy = energy; best = midi; }
    }
    return { midi: best, energy: bestEnergy };
}

/**
 * The phrase a recording holds: pitch and onset (ms from the recording's first sound) per note heard. The onsets keep
 * the intervals that were actually played, so an echo of this phrase is judged on the heard rhythm, not a fixed grid.
 */
export function heardPhrase(buffer, options = {}) {
    const { samples, rate } = monoSamples(buffer, options.rate ?? RATE);
    const segments = onsets({ samples, rate }, options);
    const notes = segments.map(segment => ({
        pitch: nearestMidi(samples, segment.fromMs, segment.toMs, { ...options, rate }).midi,
        onsetMs: segment.fromMs,
    }));
    return { notes, segments, durationMs: samples.length * 1000 / rate };
}
