// Named instruments. A preset of a real instrument's name is tones measured on that instrument (the `measured`
// kind, § the measured instruments of docs/music.md) or, for the harpsichord, the tubular bell and the taiko, a
// physical model with the instrument's numbers. The others are designed sounds. A song names one, or names one
// and changes fields.
//
// Rule: a preset holds the instrument's own numbers, not corrections for a mix. Level and place belong to the part.
import type { InstrumentSpec } from "../performance";
import type { StringSpec } from "./string";
import type { ModalSpec } from "./modal";
import type { AdditiveSpec } from "./additive";
import type { SubtractiveSpec } from "./subtractive";
import type { DrumsSpec } from "./drums";
import type { WavetableSpec } from "./wavetable";
import type { GranularInstrumentSpec } from "./granular";
import type { StackSpec } from "./stack";
import type { FxSpec } from "./fx";
import type { MeasuredSpec } from "./measured";
import type { MeasuredTableName } from "./measured/index";

const strings = {
  /** A quill on a jack plucks two thin wires near the nut, the same at every touch (`touch: 0`); a felt on the jack
   *  stops them when the key comes up. The case is light: its board rings above the strings' own low notes. */
  harpsichord: {
    kind: "string", excitation: "pluck", touch: 0, strings: 2, detune: 1.5, decay: 5, decayTracking: 0.72, decayHigh: 0.9, release: 0.07, position: 0.11,
    brightness: 0.95, noise: 0.35, inharmonicity: 0.00004, spread: 0.5,
    body: { modes: [[110, 5, 0.2], [190, 6, 0.3], [320, 5, 0.3], [520, 4, 0.25], [2600, 1.5, 0.35]], direct: 0.9 },
  },
} satisfies Record<string, StringSpec>;

const struck = {
  tubularBell: { kind: "modal", modes: "tube", count: 12, decay: 9, decayTracking: 0.85, damping: 0.5, hardness: 0.8, position: 0.1 },
} satisfies Record<string, ModalSpec>;

/** A preset read from a real instrument: one of the kernel's tables of measured tones (measured/index.ts), and the
 *  fields that are not in a tone. `gainDb` keeps the level the preset's name had before its tones were measured,
 *  within 3 dB, so a song's balance stays. */
const read = (table: MeasuredTableName, more: Partial<MeasuredSpec> = {}): MeasuredSpec => ({ kind: "measured", table, ...more });

const measured = {
  /** A Yamaha C5 grand at four strengths, every minor third (the Salamander Grand Piano, Alexander Holm, CC BY 3.0). */
  grandPiano: read("grandPiano", { velocityCurve: 1.4, spread: 0.6, gainDb: -1 }),
  /** An acoustic guitar, plucked (Iowa's, from A2 up: the notes under it sound its lowest tone). */
  nylonGuitar: read("nylonGuitar", { velocityCurve: 1.5, gainDb: -6 }),
  /** A steel-string guitar, an electric bass and an electric piano: each the instrument of NSynth's training notes
   *  nearest to the others of its family. NSynth is sampled at 16 kHz: these hold nothing over 7.2 kHz. */
  steelGuitar: read("steelGuitar", { velocityCurve: 1.5, gainDb: -6 }),
  electricBass: read("electricBass", { gainDb: -3 }),
  electricPiano: read("electricPiano", { spread: 0.4, gainDb: 3 }),
  /** A bass guitar played with the fingers, recorded direct: a Squier Bass VI on flatwound strings, the neck
   *  pickup, at four strengths (Karoryfer Samples' Pastabass, CC0). 44.1 kHz, so it has its string noise. */
  fingerBass: read("fingerBass", { velocityCurve: 1.4, gainDb: 3 }),
  /** The bowed strings, each with its plucked notes (`pizzicato`). */
  violin: read("violin", { gainDb: 3 }),
  viola: read("viola"),
  cello: read("cello", { gainDb: -3 }),
  doubleBass: read("doubleBass", { gainDb: -8 }),
  /** A string section holding its notes with vibrato: the cello, viola and violin sections of one orchestra as one
   *  instrument from C2 to D6, soft and loud (VSCO-2 Community Edition, Versilian Studios, CC0). */
  stringSection: read("stringSection", { spread: 0.5, gainDb: -8 }),
  /** A flute played with vibrato, a B flat clarinet without, an alto saxophone with, a B flat trumpet without. How
   *  much louder a harder note is (`velocityCurve`) is not measured for Iowa's instruments (their recordings are
   *  levelled): a trumpet's and a clarinet's range is taken wide, a flute's narrow. The piano's is measured. */
  flute: read("flute", { velocityCurve: 1.2, gainDb: 2 }),
  clarinet: read("clarinet", { velocityCurve: 2 }),
  saxophone: read("saxophone", { gainDb: -2 }),
  trumpet: read("trumpet", { velocityCurve: 2, gainDb: -2 }),
  /** A concert harp, and a church's pipe organ with its loud registration (in its church: its release is the room's). */
  harp: read("harp", { spread: 0.5, gainDb: -7 }),
  pipeOrgan: read("pipeOrgan", { velocityCurve: 1, gainDb: -2 }),
  /** A marimba under yarn mallets, a vibraphone with its pedal down and its motor off, orchestra bells under plastic mallets. */
  marimba: read("marimba", { spread: 0.5 }),
  vibraphone: read("vibraphone", { spread: 0.5, gainDb: -4 }),
  glockenspiel: read("glockenspiel", { spread: 0.4 }),
  /** Two synthesizers that their fitted synthesis could not come near (docs/music.md § the synthesizers): a
   *  pad and a bell-like pluck, each NSynth's synthesizer of its kind nearest to the sound the name had. 16 kHz. */
  warmPad: read("warmPad", { spread: 0.6, gainDb: -6 }),
  bellPluck: read("bellPluck", { spread: 0.3, gainDb: 3.5 }),
} satisfies Record<string, MeasuredSpec>;

/** The synthesizers' fields are fitted to a real synthesizer of their kind: NSynth's synthetic instrument nearest
 *  to the sound the name had (named on each), on the shape of its tone (`scripts/music/tones.mts synth`;
 *  docs/music.md § the synthesizers). The fit starts from the designed sound and keeps what names it. */
const analog = {
  /** A saw and a pair of saws an octave under it, a low-pass that closes fast (NSynth's bass_synthetic_076). */
  synthBass: {
    kind: "subtractive",
    oscillators: [{ shape: "saw" }, { shape: "saw", semitones: -12, level: 0.55, unison: 2 }],
    filter: { cutoff: 480, resonance: 0.2, envelope: 1.95, decay: 0.099, sustain: 0.425, attack: 0.0025, keyTracking: 0.7 },
    decay: 0.176,
    sustain: 0.85,
    release: 0.0706,
    width: 0,
    drift: 0,
    attack: 0.00432,
  },
  /** Seven saws and a square an octave up under a slow low-pass, rising in a fifth of a second (NSynth's
   *  vocal_synthetic_012). */
  synthPad: {
    kind: "subtractive",
    oscillators: [{ shape: "saw", unison: 7, spread: 15.6, level: 0.775 }, { shape: "square", semitones: 12, unison: 1, spread: 18, level: 0.662 }],
    filter: { cutoff: 900, resonance: 0.2, envelope: 0.6, attack: 0.3, decay: 2, sustain: 0.7, release: 1.5, poles: 2, keyTracking: 0.7, velocity: 1 },
    attack: 0.192,
    decay: 1,
    sustain: 0.9,
    release: 0.474,
    drift: 0,
    gainDb: -3,
  },
  /** Three saws and a fourth 7 cents apart through a resonant low-pass that closes on each note (NSynth's
   *  synth_lead_synthetic_000). */
  synthLead: {
    kind: "subtractive",
    oscillators: [{ shape: "saw", unison: 3 }, { shape: "saw", cents: 7, level: 0.6 }],
    filter: { cutoff: 938, resonance: 0.45, envelope: 3.1, decay: 0.596, sustain: 0.238, keyTracking: 0.3, velocity: 1 },
    glide: 0.06,
    width: 0.2,
    decay: 0.34,
    sustain: 0.537,
    release: 0.506,
    attack: 0.00671,
    drift: 3.75,
    gainDb: 6.5,
  },
} satisfies Record<string, SubtractiveSpec>;

const kits = {
  drumKit: { kind: "drums" },
} satisfies Record<string, DrumsSpec>;

/** The modern synthesizer's palette, on the `wavetable` kind. */
const tables = {
  /** Seven copies between a saw and a square spread across 58 cents and the whole stereo width, a little filtered
   *  (NSynth's synth_lead_synthetic_005). */
  superSaw: {
    kind: "wavetable",
    position: 0.817,
    unison: 7,
    detune: 57.6,
    spread: 1,
    filter: { cutoff: 3130, resonance: 0.2, envelope: 0.5, keyTracking: 0.6, velocity: 0.6, poles: 2, decay: 1, sustain: 0.8 },
    attack: 0.00556,
    decay: 0.294,
    sustain: 0.85,
    release: 0.595,
    drive: 3,
  },
  /** The harmonic series, bright and moving slowly, on a swell of half a second: a pad that rings like glass
   *  (NSynth's vocal_synthetic_012). */
  glassPad: {
    kind: "wavetable",
    table: "harmonics",
    position: 0.55,
    lfoRate: 0.15,
    lfoDepth: 0.35,
    unison: 1,
    detune: 10,
    spread: 0.8,
    positionEnvelope: { amount: 0.3, attack: 1.5, decay: 3, sustain: 0.4, release: 2 },
    filter: { cutoff: 3500, resonance: 0.15, envelope: 0, keyTracking: 0.5, velocity: 0.6, poles: 2 },
    attack: 0.497,
    decay: 2,
    sustain: 0.85,
    release: 0.99,
  },
  /** A narrow pulse, six copies wide, moving: the pad a shimmer reverb is put on (NSynth's vocal_synthetic_012). */
  shimmerPad: {
    kind: "wavetable",
    table: "pwm",
    position: 0.79,
    unison: 6,
    detune: 14,
    spread: 1,
    lfoRate: 0.3,
    lfoDepth: 0.15,
    filter: { cutoff: 3080, resonance: 0.15, envelope: 0, keyTracking: 0.3, velocity: 1, poles: 2 },
    attack: 0.536,
    decay: 2,
    sustain: 0.9,
    release: 1.18,
    gainDb: -4,
  },
  /** Three copies of the harmonic series whose filter snaps shut: a short, bright pluck (NSynth's
   *  guitar_synthetic_007). */
  pluck: {
    kind: "wavetable",
    position: 0.607,
    unison: 3,
    detune: 9.49,
    spread: 0.6,
    filter: { cutoff: 759, resonance: 0.35, envelope: 2.9, decay: 0.425, sustain: 0.15, release: 0.2, velocity: 1.5, attack: 0.00354, keyTracking: 0.6 },
    attack: 0.00111,
    decay: 1.16,
    sustain: 0,
    release: 0.25,
    table: "harmonics",
    gainDb: -7,
  },
  /** Two saws 28 cents apart under a low-pass, driven: the bass that beats and growls (NSynth's
   *  bass_synthetic_127). */
  reeseBass: {
    kind: "wavetable",
    position: 2 / 3,
    unison: 2,
    detune: 28,
    spread: 0.3,
    filter: { cutoff: 481, resonance: 0.1, envelope: 0.6, decay: 0.68, sustain: 0.85, keyTracking: 0.7, velocity: 0.625 },
    drive: 6,
    attack: 0.005,
    sustain: 1,
    release: 0.379,
    glide: 0.08,
  },
  /** The long 808 bass: a sine from its first phase whose pitch falls 4 semitones onto the note in a few
   *  hundredths of a second, dying over 1.6 s through a hard-driven soft clip; a legato note slides to its pitch
   *  (NSynth's bass_synthetic_019). */
  "808bass": {
    kind: "wavetable",
    position: 0,
    phase: 0,
    pitchEnvelope: 4,
    pitchDecay: 0.0154,
    drive: 15.3,
    attack: 0.001,
    decay: 1.58,
    sustain: 0,
    release: 0.12,
    glide: 0.09,
    velocityCurve: 1,
  },
} satisfies Record<string, WavetableSpec>;

const felt = {
  /** The grand piano with a layer of felt between hammer and strings: a slower, softer blow, fewer high partials,
   *  less of the hammer's knock and a shorter ring. A designed sound on the measured piano, not a measured one. */
  pianoFelt: { ...measured.grandPiano, brightness: -6, attack: 3, decay: 0.7, noise: 0.4, velocityCurve: 2, gainDb: 3 },
} satisfies Record<string, MeasuredSpec>;

const membranes = {
  /** A large, low barrel drum: a membrane's modes, struck by a heavy, soft stick, ringing about a second. */
  taiko: { kind: "modal", modes: "membrane", count: 10, decay: 1.4, decayTracking: 0.3, damping: 1.6, hardness: 0.35, position: 0.25, spread: 0.2 },
} satisfies Record<string, ModalSpec>;

/** A sung vowel on the additive kind: harmonics falling `slope` times 6 dB an octave (a rounded vowel's lips take
 *  more of the highs), the vowel's formants as peaks, a slow onset and a breath. */
const sung = (formants: readonly (readonly [number, number, number])[], slope: number): AdditiveSpec => ({
  kind: "additive",
  partials: Array.from({ length: 24 }, (_, k) => [k + 1, [[0, 0], [0.35, 0.12 / (k + 1) ** slope]]] as const),
  formants,
  noise: { frequency: 3, q: 0.8, level: [[0, 0], [0.35, 0.003]] },
  release: 0.6,
  variation: 0.15,
  velocityTilt: 6,
});

/** Desks of one sound: each a little out of tune, late and placed apart, as players of a section are. */
const desks = (instrument: StackSpec["layers"][number]["instrument"], gainDb: number): StackSpec => ({
  kind: "stack",
  layers: [
    { instrument, gainDb, pan: -0.55, transpose: 0, delay: 0 },
    { instrument, gainDb, pan: -0.15, transpose: 0.07, delay: 0.013 },
    { instrument, gainDb, pan: 0.2, transpose: -0.06, delay: 0.022 },
    { instrument, gainDb, pan: 0.55, transpose: 0.04, delay: 0.008 },
  ],
});

const layered = {
  /** Four desks of the bowed violin, each bow biting eight times as slowly. */
  cinematicStrings: desks({ preset: "violin", attack: 8 }, -7),
  /** Four voices singing "ah" (a, Peterson & Barney's formants), apart in tune and time. */
  choirAah: desks(sung([[730, 12, 4], [1090, 8, 5], [2440, 4, 6], [3400, 2, 5]], 1), -6),
  /** Four voices singing "oo". */
  choirOoh: desks(sung([[300, 14, 4], [870, 2, 5], [2240, -6, 6]], 1.5), -4),
  /** A cinematic hit: the impact's sub and tail, a taiko, and a braam on the same note. */
  epicHit: {
    kind: "stack",
    layers: [
      { instrument: { kind: "fx", sound: "impact" }, gainDb: -2 },
      { instrument: { preset: "taiko" }, gainDb: -3, transpose: 12 },
      { instrument: { kind: "fx", sound: "braam" }, gainDb: -8, delay: 0.01 },
    ],
  },
} satisfies Record<string, StackSpec>;

const machines = {
  "808kit": { kind: "drums", kit: "808" },
  "909kit": { kind: "drums", kit: "909" },
} satisfies Record<string, DrumsSpec>;

/** Designed transitions on the `fx` kind: each lasts its note. */
const designed = {
  riser8bars: { kind: "fx", sound: "riser" },
  downlifter: { kind: "fx", sound: "downlifter" },
  reverseSwell: { kind: "fx", sound: "reverseSwell" },
  whoosh: { kind: "fx", sound: "whoosh" },
  impact: { kind: "fx", sound: "impact" },
  subDrop: { kind: "fx", sound: "subDrop" },
  braam: { kind: "fx", sound: "braam" },
  drone: { kind: "fx", sound: "drone" },
  tick: { kind: "fx", sound: "tick" },
  pulse: { kind: "fx", sound: "pulse" },
} satisfies Record<string, FxSpec>;

const grains = {
  /** A vibraphone's note, rendered once and read as a slow cloud of grains: a pad from a struck bar. */
  grainPad: {
    kind: "granular", source: { preset: "vibraphone", pitch: 60, seconds: 3 }, position: 0.15, scan: 0.05, size: 0.12, density: 30, jitter: 0.05,
    pitchSpread: 6, panSpread: 0.8, attack: 0.8, release: 2,
  },
} satisfies Record<string, GranularInstrumentSpec>;

const { nylonGuitar, steelGuitar, electricBass, fingerBass, stringSection, harp, grandPiano, violin, viola, cello, doubleBass, marimba, vibraphone, glockenspiel, flute, clarinet, saxophone, trumpet, electricPiano, pipeOrgan, warmPad, bellPluck } = measured;

export const presets = {
  nylonGuitar, steelGuitar, electricBass, fingerBass, harp, ...strings, grandPiano, violin, viola, cello, doubleBass, stringSection, marimba, vibraphone, glockenspiel, ...struck,
  flute, clarinet, saxophone, trumpet, electricPiano, ...analog, pipeOrgan, ...kits,
  ...tables, warmPad, bellPluck, ...felt, ...membranes, ...layered, ...machines, ...designed, ...grains,
} satisfies Record<string, InstrumentSpec>;

export type PresetName = keyof typeof presets;

/** What a preset is to a listener. `family`: what it is named (the families the reconstruction recognises,
 *  reconstruct/recognise.ts, and `percussion`, `fx`, `kit`). `sound`: played (an acoustic instrument), electric (a
 *  played instrument heard through a pickup or a tine) or synth. `role`: `melodic` plays notes of a line or a
 *  chord; `one-shot` is a hit or an effect that sounds its own shape whatever the note's length (a taiko, a riser,
 *  a braam); `kit` plays drums by piece. */
export interface PresetInfo {
  family: string;
  sound: "acoustic" | "electric" | "synth";
  role: "melodic" | "one-shot" | "kit";
}

const info = (family: string, sound: PresetInfo["sound"], role: PresetInfo["role"] = "melodic"): PresetInfo => ({ family, sound, role });

export const presetInfo: Readonly<Record<PresetName, PresetInfo>> = {
  nylonGuitar: info("guitar", "acoustic"), steelGuitar: info("guitar", "acoustic"), harp: info("guitar", "acoustic"),
  electricBass: info("bass", "electric"), fingerBass: info("bass", "electric"),
  harpsichord: info("keys", "acoustic"), grandPiano: info("keys", "acoustic"), pianoFelt: info("keys", "acoustic"), electricPiano: info("keys", "electric"),
  violin: info("strings", "acoustic"), viola: info("strings", "acoustic"), cello: info("strings", "acoustic"), doubleBass: info("strings", "acoustic"), cinematicStrings: info("strings", "acoustic"), stringSection: info("strings", "acoustic"),
  marimba: info("mallets", "acoustic"), vibraphone: info("mallets", "acoustic"), glockenspiel: info("mallets", "acoustic"), tubularBell: info("mallets", "acoustic"),
  flute: info("flute", "acoustic"), clarinet: info("reed", "acoustic"), saxophone: info("reed", "acoustic"), trumpet: info("brass", "acoustic"),
  pipeOrgan: info("organ", "acoustic"), choirAah: info("voice", "acoustic"), choirOoh: info("voice", "acoustic"),
  synthBass: info("synth bass", "synth"), reeseBass: info("synth bass", "synth"), "808bass": info("synth bass", "synth"),
  synthPad: info("synth pad", "synth"), warmPad: info("synth pad", "synth"), glassPad: info("synth pad", "synth"), shimmerPad: info("synth pad", "synth"), grainPad: info("synth pad", "synth"),
  synthLead: info("synth lead", "synth"), superSaw: info("synth lead", "synth"),
  pluck: info("synth pluck", "synth"), bellPluck: info("synth pluck", "synth"),
  taiko: info("percussion", "acoustic", "one-shot"), epicHit: info("percussion", "synth", "one-shot"),
  drumKit: info("kit", "acoustic", "kit"), "808kit": info("kit", "synth", "kit"), "909kit": info("kit", "synth", "kit"),
  riser8bars: info("fx", "synth", "one-shot"), downlifter: info("fx", "synth", "one-shot"), reverseSwell: info("fx", "synth", "one-shot"), whoosh: info("fx", "synth", "one-shot"),
  impact: info("fx", "synth", "one-shot"), subDrop: info("fx", "synth", "one-shot"), braam: info("fx", "synth", "one-shot"), drone: info("fx", "synth", "one-shot"),
  tick: info("fx", "synth", "one-shot"), pulse: info("fx", "synth", "one-shot"),
};

/** An instrument as a song writes it: a kind with its fields, a preset by name, or a preset with fields changed. */
export interface WrittenInstrument {
  kind?: string;
  preset?: string;
  [field: string]: unknown;
}

/**
 * The spec the kernel plays for an instrument as written. This is the one place where a preset's name becomes its
 * fields: a written field replaces the preset's. A name that is no preset is refused with the list of presets.
 */
export function resolveInstrument(spec: WrittenInstrument, who = "an instrument"): InstrumentSpec {
  const { preset: name, ...own } = spec;
  if (name === undefined) {
    if (typeof own.kind !== "string") throw new Error(`${who} names its kind or a preset (${Object.keys(presets).join(", ")})`);
    return own as InstrumentSpec;
  }
  const base = Object.hasOwn(presets, String(name)) ? (presets as Record<string, InstrumentSpec>)[String(name)]! : null;
  if (!base) throw new Error(`${who}: "${String(name)}" is not a preset (${Object.keys(presets).join(", ")})`);
  if (own.kind !== undefined && own.kind !== base.kind) throw new Error(`${who}: the preset ${String(name)} is a ${base.kind}, not a ${String(own.kind)}`);
  return { ...base, ...own, kind: base.kind };
}

/** A preset by name, with fields of its own kind changed. */
export function preset<N extends PresetName>(name: N, changes: Partial<(typeof presets)[N]> = {}): InstrumentSpec {
  return resolveInstrument({ preset: name, ...changes });
}
