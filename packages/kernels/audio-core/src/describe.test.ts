// The described fields against the kinds themselves: a kind with no description, a default that is not the kind's
// own, an option the kind does not take or a range it cannot run at would each show here, on rendered sound.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EFFECT_FIELDS, INSTRUMENT_FIELDS, type Field } from "./describe";
import { effectKinds, instrumentKinds } from "./registry";
import { render } from "./render";
import type { EffectSpec, InstrumentSpec, Pcm, Performance } from "./performance";
import { presets, sampleKey, sampleSet } from "./instruments/index";
import "./effects/index";

const fs = 48000;
// Noise that rises and falls, different in the two channels: every effect has something to work on.
let seed = 7;
const burst = () => Float32Array.from({ length: fs / 2 }, (_, i) => (((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1) * 0.3 * Math.sin((Math.PI * i) / (fs / 2)));
// A voice for the kinds that follow a pitch (noise has none, and they pass it as it is): eight harmonics of a note 30
// cents over A3, rising and falling the same way.
const voice = Float32Array.from({ length: fs / 2 }, (_, i) => {
  let sum = 0;
  for (let k = 1; k <= 8; k++) sum += Math.sin((2 * Math.PI * k * 220 * 2 ** (0.3 / 12) * i) / fs) / k;
  return 0.2 * sum * Math.sin((Math.PI * i) / (fs / 2));
});
const media: Record<string, Pcm> = { noise: { sampleRate: fs, channels: [burst(), burst()] }, voice: { sampleRate: fs, channels: [voice] } };
// A sampled set's recordings are not in the repository: each of the nylon guitar's is the voice here.
for (const zone of sampleSet("nylonGuitar").zones) media[sampleKey("nylonGuitar", zone.file)] = media.voice!;
const PITCHED = new Set(["harmonizer", "autotune"]);

const through = (effect: EffectSpec) => render({ duration: 0.5, parts: [{ id: "a", clips: [{ t: 0, src: PITCHED.has(effect.kind) ? "voice" : "noise" }], effects: [effect] }] }, { media });
const played = (instrument: InstrumentSpec) => {
  const song: Performance = { duration: 0.6, seed: 3, parts: [{ id: "a", instrument, notes: instrument.kind === "drums" ? [{ t: 0.01, dur: 0.1, pitch: 38, vel: 0.8 }, { t: 0.3, dur: 0.1, pitch: 46, vel: 0.5 }] : [{ t: 0.01, dur: 0.25, pitch: 50, vel: 0.8 }, { t: 0.2, dur: 0.2, pitch: 72, vel: 0.5 }, { t: 0.39, dur: 0.15, pitch: 76, vel: 0.6, articulation: "legato" }] }] };
  return render(song, { media });
};
const equal = (a: Pcm, b: Pcm) => a.channels[0]!.length === b.channels[0]!.length && a.channels.every((channel, c) => channel.every((v, i) => v === b.channels[c]![i]));
const sound = (pcm: Pcm) => pcm.channels.every((channel) => channel.every((v) => Number.isFinite(v)));

// The fields that change nothing on this file's short sounds, each with the reason: the list is exact, so a field
// the kind stops reading shows as one more name here.
const UNHEARD_EFFECTS: string[] = [
  "compressor.programRelease", // it shapes the release after a long loud span: half a second has none
  "gate.release", // the burst ends inside the gate's hold, so the gate never closes
  "tremolo.stereoPhase", // its two ends are whole turns of the default
  "denoise.memory", // the burst is shorter than the shortest memory: its quietest frames are its edges either way
  // REPET needs three similar frames at least 1 s apart: half a second has none
  "voiceRemove.repetWeight",
  "voiceRemove.history",
  "voiceIsolate.repetWeight",
  "voiceIsolate.history",
];
/** A field that only matters beside another one is tried with it. */
const BESIDE: Record<string, Record<string, unknown>> = {
  "ringMod.sweepRate": { sweepHz: 100 },
  "tapeStop.shape": { at: 0.1 },
  "denoise.learnFrom": { learnTo: 0.2 },
  "denoise.learnTo": { learnFrom: 0 },
  "pitchShift.formant": { semitones: 7 },
  "autotune.key": { scale: "major" },
};
const UNHEARD_INSTRUMENTS: string[] = [
  // Only a held tone has a vibrato and joins a legato note (the first measured preset is a guitar); measured.test.ts hears both.
  "measured.vibrato",
  "measured.glide",
  "modal.release", // only a damped bar is stopped (the first modal preset rings)
  "sampled.roundRobin", // a neighbour's recording plays a note that is played again: these three notes are three pitches; sampled.test.ts hears it
  // A vibrato's rate and start are heard only where it has a depth (no preset has one); synth.test.ts hears them.
  "subtractive.vibratoRate",
  "subtractive.vibratoDelay",
  "wavetable.vibratoRate",
  "wavetable.vibratoDelay",
  "wind.cone", // only a reed's bore is a cone (this file's wind is a jet); presets.test.ts hears it
];

/** A field that only matters beside another one is tried with it. */
const BESIDE_INSTRUMENTS: Record<string, Record<string, unknown>> = {
  "wavetable.lfoRate": { lfoDepth: 0.5 },
  "wavetable.warpAmount": { warp: "sync" },
  "wavetable.fmRatio": { warp: "fm" },
  "wavetable.pitchDecay": { pitchEnvelope: 12 },
  "granular.decay": { attack: 0.01 },
  "granular.sustain": { attack: 0.01 },
};

/** The values a field is tried at: its ends, or each of its options. A `part` names another part: sidechain.test.ts
 *  hears it. */
const tried = (field: Field): (number | string | boolean)[] => (field.type === "number" ? [field.min!, field.max!] : field.type === "choice" ? [...field.options!] : field.type === "flag" ? [true, false] : []);

test("every effect kind is described, and each field's default, options and range are the kind's own", () => {
  // Kinds another test file or the music studio registers for itself are not the kernel's.
  const kinds = effectKinds().filter((kind) => !kind.includes(".") && kind !== "frozen");
  assert.deepEqual(Object.keys(EFFECT_FIELDS).sort(), kinds);
  for (const kind of kinds) {
    const base: EffectSpec = kind === "convolve" ? { kind, src: "noise" } : kind === "eq" ? { kind, bands: [{ type: "bell", hz: 1000, gainDb: 6, q: 1 }] } : { kind };
    const plain = through(base);
    for (const field of EFFECT_FIELDS[kind]!) {
      if (field.default !== undefined) assert.ok(equal(through({ ...base, [field.name]: field.default }), plain), `${kind}.${field.name}: ${String(field.default)} is not the default`);
      for (const value of tried(field)) assert.ok(sound(through({ ...base, [field.name]: value })), `${kind}.${field.name} = ${String(value)} gives a sound that is not a number`);
      if (field.type === "number") assert.ok(field.min! < field.max! && (field.default === undefined || (field.default as number) >= field.min! && (field.default as number) <= field.max!), `${kind}.${field.name}: its range`);
    }
  }
});

test("a field that is set is heard: no described field is a name the kind does not read", () => {
  const unheard: string[] = [];
  for (const [kind, fields] of Object.entries(EFFECT_FIELDS)) {
    const base: EffectSpec = kind === "convolve" ? { kind, src: "noise" } : kind === "eq" ? { kind, bands: [{ type: "bell", hz: 1000, gainDb: 6, q: 1 }] } : kind === "reverb" ? { kind, modDepth: 5 } : kind === "compressor" || kind === "deesser" ? { kind, thresholdDb: -40 } : kind === "gate" || kind === "duck" ? { kind, thresholdDb: -20 } : kind === "limiter" ? { kind, ceilingDb: -20 } : { kind };
    for (const field of fields.filter((f) => f.type !== "part")) {
      // A field that only matters beside another one is tried with it.
      const beside = BESIDE[`${kind}.${field.name}`] ?? (field.name === "rmsTime" ? { detector: "rms" } : field.name === "bias" ? { curve: "tube" } : field.name === "hysteresisDb" || field.name === "hold" ? { thresholdDb: -20 } : {});
      const changes = tried(field).filter((value) => value !== field.default).some((value) => !equal(through({ ...base, ...beside, [field.name]: value }), through({ ...base, ...beside })));
      if (!changes) unheard.push(`${kind}.${field.name}`);
    }
  }
  assert.deepEqual(unheard, UNHEARD_EFFECTS);
});

test("every instrument kind is described, on a preset of the kind: defaults, options and ranges, and each field is heard", () => {
  assert.deepEqual(Object.keys(INSTRUMENT_FIELDS).sort(), instrumentKinds());
  const unheard: string[] = [];
  // The sampler, the sampled, the wind, the additive and the fm kind have no preset: a sampler of the burst, a
  // sampled guitar whose recordings are the voice, a flute's jet, a few pipes, a tine.
  const bases: Record<string, InstrumentSpec> = {
    sampler: { kind: "sampler", zones: [{ src: "noise", root: 60 }] },
    sampled: { kind: "sampled", set: "nylonGuitar" },
    wind: { kind: "wind", bore: "jet", noise: 0.14, brightness: 0.45, attack: 0.05 },
    fm: { kind: "fm", operators: [{ level: 1, decay: 2, sustain: 0.5 }, { ratio: 1, level: 3, to: 0, decay: 1, sustain: 0.4 }] },
    additive: { kind: "additive", partials: [[1, 0.16], [2, 0.11], [3, 0.06], [4, 0.08], [6, 0.03], [8, 0.03]], transient: { seconds: 0.03, hz: 3000, level: 0.04 }, release: 0.12, variation: 0.05 },
  };
  for (const spec of Object.values(presets) as InstrumentSpec[]) bases[spec.kind] ??= spec;
  for (const kind of instrumentKinds()) {
    const preset = bases[kind]!;
    for (const field of INSTRUMENT_FIELDS[kind]!) {
      // The kind's own default is seen where the preset does not set the field.
      const { [field.name]: _set, ...base } = preset;
      const plain = played(base as InstrumentSpec);
      assert.ok(sound(plain) && plain.channels[0]!.some((v) => v !== 0), `${kind}: it sounds`);
      if (field.default !== undefined) assert.ok(equal(played({ ...base, [field.name]: field.default } as InstrumentSpec), plain), `${kind}.${field.name}: ${String(field.default)} is not the default`);
      let heard = false;
      const beside = BESIDE_INSTRUMENTS[`${kind}.${field.name}`] ?? {};
      const without = Object.keys(beside).length > 0 ? played({ ...base, ...beside } as InstrumentSpec) : plain;
      for (const value of tried(field)) {
        const out = played({ ...base, ...beside, [field.name]: value } as InstrumentSpec);
        assert.ok(sound(out), `${kind}.${field.name} = ${String(value)} gives a sound that is not a number`);
        heard ||= !equal(out, without);
      }
      if (!heard) unheard.push(`${kind}.${field.name}`);
    }
  }
  assert.deepEqual(unheard, UNHEARD_INSTRUMENTS);
});
