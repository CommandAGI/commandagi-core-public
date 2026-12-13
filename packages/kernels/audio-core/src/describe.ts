// The fields of each kind of instrument and effect, as data: what an editor shows for a kind (a number with its range
// and unit, a choice, a switch) and what a vocabulary checks a song's code against. One list, read by both.
//
// A field here is a single value. A field that is a list or a curve (an equalizer's bands, an fm instrument's
// operators, a sampler's zones, a `gainCurve`) is written in the song's code and is not in this data.
//
// Rule: a default here is the kind's own default. describe.test.ts holds it: a spec with the field at its default
// is the same samples as a spec without the field.

import { KEYS, SCALE_NAMES } from "./dsp/pitch-shift";

export type Unit = "" | "s" | "dB" | "Hz" | "cents" | "deg" | "semitones" | "beats";

export interface Field {
  name: string;
  /** `part`: the id of a part or a bus of the performance (an effect's `sidechain`). It has no default: unset, the
   *  effect listens to its own input. */
  type: "number" | "choice" | "flag" | "part";
  /** Absent: the kind takes it from another field (a reverb's size from its preset). */
  default?: number | string | boolean;
  min?: number;
  max?: number;
  unit?: Unit;
  /** A whole number. */
  whole?: boolean;
  options?: readonly string[];
}

const n = (name: string, value: number | undefined, min: number, max: number, unit: Unit = "", whole = false): Field => ({ name, type: "number", ...(value === undefined ? {} : { default: value }), min, max, unit, ...(whole ? { whole } : {}) });
const c = (name: string, options: readonly string[], value: string): Field => ({ name, type: "choice", default: value, options });
const f = (name: string, value: boolean): Field => ({ name, type: "flag", default: value });
/** The part or bus an effect listens to (`EffectSpec.sidechain`). */
const sidechain: Field = { name: "sidechain", type: "part" };

const compressor = [
  n("thresholdDb", -18, -100, 0, "dB"),
  n("ratio", 4, 1, 20),
  n("kneeDb", 6, 0, 40, "dB"),
  n("attack", 0.01, 0, 2, "s"),
  n("release", 0.15, 0.001, 10, "s"),
  n("programRelease", 0.3, 0, 1),
  c("detector", ["peak", "rms"], "peak"),
  n("rmsTime", 0.03, 0.001, 1, "s"),
  n("sidechainHz", 0, 0, 2000, "Hz"),
  n("makeupDb", 0, -40, 40, "dB"),
];

/** `voiceRemove` and `voiceIsolate` (effects/voice.ts): one algorithm, two outputs. */
const voice = [
  n("amount", 1, 0, 1),
  c("method", ["model", "classical", "center", "melody", "repet"], "model"),
  n("centerWeight", 1, 0, 4),
  n("melodyWeight", 2, 0, 4),
  n("repetWeight", 1, 0, 4),
  n("width", 0.3, 0.01, 1),
  n("lowHz", 120, 20, 2000, "Hz"),
  n("highHz", 8000, 1000, 20000, "Hz"),
  f("percussion", true),
  c("latency", ["normal", "low"], "normal"),
  n("history", 8, 2, 30, "s"),
];

/** Every effect kind's single-valued fields, in the order an editor shows them. */
export const EFFECT_FIELDS: Readonly<Record<string, readonly Field[]>> = {
  gain: [n("gainDb", 0, -60, 24, "dB")],
  pan: [n("pan", 0, -1, 1)],
  width: [n("width", 1, 0, 4), n("midDb", 0, -60, 24, "dB"), n("sideDb", 0, -60, 24, "dB"), n("monoBelowHz", 0, 0, 2000, "Hz")],
  eq: [c("phase", ["minimum", "linear"], "minimum")],
  filter: [c("mode", ["lowpass", "highpass", "bandpass", "notch"], "lowpass"), n("hz", 1000, 20, 20000, "Hz"), n("q", Math.SQRT1_2, 0.05, 50)],
  compressor: [sidechain, ...compressor, n("lookahead", 0, 0, 0.1, "s"), n("mix", 1, 0, 1)],
  multiband: [],
  limiter: [n("ceilingDb", -1, -60, 0, "dB"), n("lookahead", 0.005, 0.0005, 0.05, "s"), n("release", 0.1, 0.001, 5, "s")],
  gate: [
    sidechain,
    n("thresholdDb", -40, -120, 0, "dB"),
    n("rangeDb", 60, 0, 200, "dB"),
    n("hysteresisDb", 4, 0, 24, "dB"),
    n("attack", 0.001, 0, 1, "s"),
    n("hold", 0.05, 0, 10, "s"),
    n("release", 0.1, 0.001, 10, "s"),
    n("lookahead", 0, 0, 0.1, "s"),
    n("sidechainHz", 0, 0, 5000, "Hz"),
  ],
  transient: [n("attackDb", 0, -24, 24, "dB"), n("sustainDb", 0, -24, 24, "dB")],
  deesser: [sidechain, n("hz", 5500, 1000, 16000, "Hz"), n("thresholdDb", -30, -100, 0, "dB"), n("ratio", 4, 1, 100), n("rangeDb", 12, 0, 60, "dB"), n("attack", 0.0005, 0, 0.1, "s"), n("release", 0.06, 0.001, 2, "s"), f("wide", false)],
  saturate: [c("curve", ["tape", "tube", "soft", "hard"], "tape"), n("driveDb", 6, -24, 48, "dB"), n("bias", 0.25, 0, 0.9), n("outputDb", 0, -48, 24, "dB"), n("mix", 1, 0, 1)],
  exciter: [n("hz", 3000, 500, 16000, "Hz"), n("driveDb", 12, 0, 48, "dB"), n("amount", 0.25, 0, 1)],
  duck: [sidechain, n("amountDb", 12, 0, 60, "dB"), n("thresholdDb", -30, -100, 0, "dB"), n("attack", 0.005, 0, 1, "s"), n("hold", 0.05, 0, 5, "s"), n("release", 0.2, 0.001, 10, "s")],
  delay: [n("time", 0.375, 0.001, 10, "s"), n("timeRight", undefined, 0.001, 10, "s"), n("feedback", 0.35, 0, 0.98), f("pingPong", false), n("lowCutHz", 100, 1, 20000, "Hz"), n("highCutHz", 6000, 20, 20000, "Hz"), n("mix", 0.3, 0, 1)],
  chorus: [n("voices", 3, 1, 6, "", true), n("rate", 0.8, 0.01, 10, "Hz"), n("depth", 0.003, 0, 0.02, "s"), n("delay", 0.018, 0.002, 0.1, "s"), n("spread", 1, 0, 1), n("mix", 0.5, 0, 1)],
  flanger: [n("rate", 0.25, 0.01, 10, "Hz"), n("delay", 0.0005, 0, 0.02, "s"), n("depth", 0.004, 0, 0.02, "s"), n("feedback", 0.5, -0.95, 0.95), n("stereoPhase", 90, -360, 360, "deg"), n("mix", 0.5, 0, 1)],
  phaser: [n("rate", 0.4, 0.01, 10, "Hz"), n("stages", 6, 2, 12, "", true), n("minHz", 300, 20, 16000, "Hz"), n("maxHz", 3000, 20, 20000, "Hz"), n("feedback", 0.5, -0.95, 0.95), n("stereoPhase", 90, -360, 360, "deg"), n("mix", 0.5, 0, 1)],
  tremolo: [n("rate", 5, 0.01, 40, "Hz"), n("depth", 0.5, 0, 1), c("shape", ["sine", "triangle", "square"], "sine"), n("stereoPhase", 0, -360, 360, "deg")],
  vibrato: [n("rate", 5.5, 0.05, 20, "Hz"), n("depthCents", 20, 0, 200, "cents")],
  reverb: [
    c("preset", ["hall", "room", "plate"], "hall"),
    n("rt60", undefined, 0.1, 20, "s"),
    n("size", undefined, 0.2, 3),
    n("predelay", undefined, 0, 0.5, "s"),
    n("diffusion", undefined, 0, 1),
    n("earlyLate", undefined, 0, 1),
    n("lowHz", 250, 40, 2000, "Hz"),
    n("highHz", 4000, 1000, 16000, "Hz"),
    n("modRate", 0.6, 0.01, 5, "Hz"),
    n("modDepth", undefined, 0, 20),
    n("mix", 0.3, 0, 1),
  ],
  vocoder: [sidechain, n("bands", 16, 8, 32, "", true), n("lowHz", 100, 20, 2000, "Hz"), n("highHz", 8000, 200, 20000, "Hz"), n("attack", 0.002, 0, 1, "s"), n("release", 0.02, 0.001, 2, "s"), f("flatten", true), n("gainDb", 0, -40, 40, "dB"), n("mix", 1, 0, 1)],
  convolve: [f("normalize", true), n("gainDb", 0, -60, 24, "dB"), n("mix", 1, 0, 1)],
  // Pitch and time.
  pitchShift: [n("semitones", 0, -24, 24, "semitones"), n("cents", 0, -100, 100, "cents"), f("formant", false), c("mode", ["vocoder", "psola"], "vocoder"), n("mix", 1, 0, 1)],
  harmonizer: [c("key", KEYS, "C"), c("scale", SCALE_NAMES, "major"), n("interval", 3, -15, 15, "", true), n("mix", 0.5, 0, 1)],
  autotune: [c("key", KEYS, "C"), c("scale", SCALE_NAMES, "chromatic"), n("speed", 0.05, 0, 2, "s"), n("humanize", 0, 0, 1), n("mix", 1, 0, 1)],
  shimmer: [n("rt60", 4, 0.3, 20, "s"), n("shift", 12, -24, 24, "semitones"), n("amount", 0.5, 0, 0.9), n("highHz", 8000, 1000, 20000, "Hz"), n("mix", 0.4, 0, 1)],
  // Character.
  bitcrush: [n("bits", 8, 1, 24, "", true), n("rateHz", 12000, 100, 192000, "Hz"), n("mix", 1, 0, 1)],
  ringMod: [n("hz", 440, 0, 20000, "Hz"), n("sweepHz", 0, 0, 5000, "Hz"), n("sweepRate", 0.5, 0.01, 20, "Hz"), n("mix", 1, 0, 1)],
  frequencyShift: [n("hz", 100, -5000, 5000, "Hz"), n("mix", 1, 0, 1)],
  waveshape: [n("driveDb", 0, -24, 48, "dB"), n("outputDb", 0, -48, 24, "dB"), n("mix", 1, 0, 1)],
  tapeStop: [n("at", 1, 0, 100000, "s"), n("atBeat", undefined, 0, 100000, "beats"), n("time", 0.5, 0.01, 10, "s"), n("shape", 1, 0.2, 5), n("hold", 0, 0, 10, "s"), n("spinUp", 0, 0, 10, "s")],
  stutter: [n("every", 4, 0.25, 64, "beats"), n("length", 0.25, 1 / 64, 4, "beats"), n("repeats", 4, 1, 64, "", true), n("gate", 1, 0.05, 1), n("mix", 1, 0, 1)],
  reverse: [n("length", 1, 1 / 16, 16, "beats"), n("fade", 0.005, 0, 0.5, "s"), n("mix", 1, 0, 1)],
  lofi: [n("wow", 12, 0, 100, "cents"), n("wowRate", 0.5, 0.05, 4, "Hz"), n("flutter", 4, 0, 50, "cents"), n("noiseDb", -30, -120, 0, "dB"), n("lowHz", 120, 10, 2000, "Hz"), n("highHz", 5000, 500, 20000, "Hz"), n("mix", 1, 0, 1)],
  // Space and spectrum.
  granular: [n("grainSize", 0.08, 0.005, 0.5, "s"), n("density", 20, 1, 200), n("delay", 0.1, 0, 2, "s"), n("positionSpread", 0.1, 0, 2, "s"), n("pitch", 0, -24, 24, "semitones"), n("pitchSpread", 0, 0, 24, "semitones"), n("spread", 0.5, 0, 1), n("feedback", 0, 0, 0.95), n("freeze", undefined, 0, 1000000, "s"), n("mix", 0.5, 0, 1)],
  spectralFreeze: [n("at", 0.25, 0, 1000000, "s"), n("length", 2, 0.05, 60, "s"), n("fade", 0.05, 0.001, 2, "s"), n("mix", 1, 0, 1)],
  haas: [n("time", 0.015, 0.001, 0.04, "s"), c("side", ["left", "right"], "right"), n("mix", 1, 0, 1)],
  autopan: [n("rate", 1, 0.01, 40, "Hz"), n("beats", undefined, 1 / 16, 64, "beats"), n("depth", 1, 0, 1), c("shape", ["sine", "triangle", "square"], "sine")],
  rotary: [c("speed", ["slow", "fast"], "slow"), n("switchAt", undefined, 0, 1000000, "s"), n("spread", 0.75, 0, 1), n("mix", 1, 0, 1)],
  // Repair and utility.
  denoise: [n("amount", 3, 0, 10), n("floorDb", -25, -80, 0, "dB"), n("reductionDb", 24, 0, 80, "dB"), n("memory", 4, 0.5, 30, "s"), n("learnFrom", undefined, 0, 3600, "s"), n("learnTo", undefined, 0, 3600, "s")],
  declick: [n("sensitivity", 0.5, 0, 1)],
  dehum: [n("hz", 50, 40, 70, "Hz"), n("harmonics", 8, 1, 40, "", true), n("width", 1.5, 0.2, 10, "Hz")],
  dcBlock: [n("hz", 5, 1, 40, "Hz")],
  polarity: [f("left", true), f("right", true)],
  loudnessMatch: [n("target", -16, -60, 0, "dB"), n("window", 3, 0.4, 30, "s"), n("maxGainDb", 24, 0, 40, "dB"), n("smooth", 0.5, 0.01, 10, "s")],
  clipper: [c("mode", ["soft", "hard"], "soft"), n("ceilingDb", -1, -24, 0, "dB"), n("kneeDb", 6, 0.1, 24, "dB"), n("driveDb", 0, 0, 24, "dB")],
  dynamicEq: [sidechain, c("type", ["bell", "lowShelf", "highShelf"], "bell"), n("hz", 1000, 20, 20000, "Hz"), n("q", 1, 0.1, 20), n("thresholdDb", -30, -100, 0, "dB"), n("ratio", 4, 1, 100), n("gainDb", -12, -24, 24, "dB"), n("attack", 0.005, 0, 1, "s"), n("release", 0.1, 0.001, 5, "s")],
  upwardCompressor: [n("thresholdDb", -30, -100, 0, "dB"), n("ratio", 2, 1, 20), n("maxGainDb", 12, 0, 40, "dB"), n("attack", 0.005, 0, 2, "s"), n("release", 0.2, 0.001, 10, "s"), c("detector", ["peak", "rms"], "rms")],
  expander: [n("thresholdDb", -40, -100, 0, "dB"), n("ratio", 2, 1, 20), n("rangeDb", 40, 0, 120, "dB"), n("attack", 0.002, 0, 2, "s"), n("release", 0.1, 0.001, 10, "s"), c("detector", ["peak", "rms"], "rms")],
  voiceRemove: voice,
  voiceIsolate: voice,
};

/** The fields every instrument kind has (`instruments/voices.ts`). */
const voiced = (velocityCurve: number): Field[] => [n("gainDb", 0, -60, 24, "dB"), n("velocityCurve", velocityCurve, 0.2, 4)];

/** Every instrument kind's single-valued fields. A preset (`presets`) is a spec of one kind with these set. */
export const INSTRUMENT_FIELDS: Readonly<Record<string, readonly Field[]>> = {
  string: [
    c("excitation", ["pluck", "strike", "bow"], "pluck"),
    n("decay", 4, 0.05, 30, "s"),
    n("decayTracking", 0.75, 0, 1),
    n("decayHigh", 0.5, 0.02, 5, "s"),
    n("release", 0.12, 0.005, 2, "s"),
    f("damped", true),
    n("inharmonicity", 0, 0, 0.002),
    n("inharmonicityTracking", 1, 0, 4),
    n("position", 0.13, 0.02, 0.5),
    n("pickup", 0, 0, 0.5),
    n("brightness", 0.6, 0, 1),
    n("touch", 1, 0, 1),
    n("noise", 0.25, 0, 1),
    n("detune", 1.5, 0, 10, "cents"),
    n("spread", 0, 0, 1),
    ...voiced(1.6),
  ],
  modal: [
    c("modes", ["bar", "tunedBar", "membrane", "plate", "tube", "bell"], "bar"),
    n("count", 8, 1, 32, "", true),
    n("decay", 1.5, 0.05, 30, "s"),
    n("decayTracking", 0.7, 0, 1),
    n("damping", 1, 0.1, 4),
    n("hardness", 0.5, 0, 1),
    n("position", 0.3, 0.02, 0.5),
    n("resonator", 0, 0, 1),
    n("release", 0.15, 0.005, 2, "s"),
    n("spread", 0, 0, 1),
    ...voiced(1.5),
  ],
  wind: [c("bore", ["reed", "lip", "jet"], "reed"), n("cone", 0, 0, 0.45), n("noise", undefined, 0, 1), n("brightness", 0.5, 0, 1), n("release", 0.06, 0.005, 2, "s"), n("spread", 0, 0, 1), n("gainDb", 0, -60, 24, "dB")],
  measured: [
    n("brightness", 0, -6, 6, "dB"),
    n("attack", 1, 0.25, 8),
    n("decay", 1, 0.25, 4),
    n("release", 1, 0.25, 8),
    n("noise", 1, 0, 4),
    n("vibrato", 1, 0, 4),
    n("glide", 0.04, 0, 1, "s"),
    n("spread", 0, 0, 1),
    ...voiced(1.6),
  ],
  additive: [n("release", 0.08, 0.005, 5, "s"), n("velocityTilt", 0, 0, 12, "dB"), n("inharmonicity", 0, 0, 0.002), n("variation", 0, 0, 1), n("glide", 0.03, 0, 1, "s"), ...voiced(1)],
  fm: [n("glide", 0.03, 0, 1, "s"), n("spread", 0, 0, 1), ...voiced(1.5)],
  subtractive: [n("attack", 0.005, 0, 5, "s"), n("decay", 0.2, 0.001, 10, "s"), n("sustain", 0.8, 0, 1), n("release", 0.2, 0.005, 10, "s"), n("drift", 3, 0, 30, "cents"), n("width", 0.7, 0, 1), n("glide", 0.04, 0, 1, "s"), n("vibratoCents", 0, 0, 100, "cents"), n("vibratoRate", 5.5, 0.5, 12, "Hz"), n("vibratoDelay", 0.2, 0, 3, "s"), ...voiced(1.3)],
  // The set (one of the kernel's by name, `SAMPLE_SET_NAMES`, or a set of the song's own written whole) is in the song's code. How loudness follows the stroke
  // and how a soft note is dulled are the set's own where the part does not say.
  sampled: [n("brightness", 0, -12, 12, "dB"), n("attack", 1, 0.25, 8), n("decay", 1, 0.25, 2), n("release", 1, 0.25, 8), n("roundRobin", 0.5, 0, 1), n("velocityTone", undefined, 0, 1), n("humanize", 0.3, 0, 1), n("spread", 0, 0, 1), n("gainDb", 0, -60, 24, "dB"), n("velocityCurve", undefined, 0.2, 4)],
  sampler: [n("attack", 0.002, 0, 2, "s"), n("release", 0.15, 0.005, 5, "s"), n("velocityTone", 0.5, 0, 1), n("humanize", 0.3, 0, 1), n("spread", 0, 0, 1), ...voiced(1.3)],
  drums: [c("kit", ["acoustic", "808", "909"], "acoustic"), n("tune", 0, -12, 12, "semitones"), n("decay", 1, 0.2, 4), n("width", 0.6, 0, 1), ...voiced(1.6)],
  wavetable: [
    c("table", ["classic", "harmonics", "vowels", "pwm"], "classic"),
    n("position", 0, 0, 1),
    n("lfoRate", 0.5, 0.01, 20, "Hz"),
    n("lfoDepth", 0, 0, 1),
    n("positionVelocity", 0, -1, 1),
    c("warp", ["none", "sync", "bend", "fm"], "none"),
    n("warpAmount", 0.5, 0, 1),
    n("fmRatio", 2, 1, 8, "", true),
    n("unison", 1, 1, 16, "", true),
    n("detune", 20, 0, 100, "cents"),
    n("spread", 0.7, 0, 1),
    n("phase", undefined, 0, 1),
    n("attack", 0.005, 0, 10, "s"),
    n("decay", 0.2, 0.001, 10, "s"),
    n("sustain", 0.8, 0, 1),
    n("release", 0.2, 0.005, 10, "s"),
    n("pitchEnvelope", 0, -48, 48, "semitones"),
    n("pitchDecay", 0.05, 0.001, 2, "s"),
    n("drive", 0, 0, 36, "dB"),
    n("glide", 0.04, 0, 1, "s"),
    n("vibratoCents", 0, 0, 100, "cents"),
    n("vibratoRate", 5.5, 0.5, 12, "Hz"),
    n("vibratoDelay", 0.2, 0, 3, "s"),
    ...voiced(1.3),
  ],
  granular: [
    n("root", undefined, 0, 127, "semitones"),
    n("position", 0.3, 0, 1),
    n("scan", 0.2, -4, 4),
    f("freeze", false),
    n("size", 0.09, 0.002, 1, "s"),
    n("density", 40, 0.5, 400, "Hz"),
    n("jitter", 0.03, 0, 2, "s"),
    n("pitchSpread", 8, 0, 1200, "cents"),
    n("panSpread", 0.6, 0, 1),
    c("shape", ["hann", "triangle", "tukey", "decay", "rise"], "hann"),
    n("reverse", 0, 0, 1),
    n("attack", 0.3, 0, 10, "s"),
    n("decay", 0.5, 0.001, 10, "s"),
    n("sustain", 0.9, 0, 1),
    n("release", 1, 0.005, 10, "s"),
    ...voiced(1.3),
  ],
  stack: [n("gainDb", 0, -60, 24, "dB")],
  fx: [
    c("sound", ["riser", "downlifter", "impact", "subDrop", "whoosh", "reverseSwell", "braam", "drone", "tick", "pulse"], "riser"),
    n("semitones", undefined, -48, 48, "semitones"),
    n("curve", 2, 0.2, 6),
    n("tone", undefined, 0, 1),
    n("brightness", 0.7, 0, 1),
    n("drive", undefined, 0, 36, "dB"),
    n("width", 0.8, 0, 1),
    ...voiced(1.3),
  ],
};
