// The voice taken out of mixtures whose stems are known, measured by BSS Eval (SDR, SIR, SAR in dB) against the
// true voice and the true rest: the classical method's estimates, and the model's (offline, and as the effect
// streams it) where the model is fetched (packages/runtime/separation-model: `pnpm workbench:bundle` fetches it).
// Each threshold is the figure measured on 2026-11-12 less 0.3 dB; docs/music.md § separation has the table.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/separation/separation.test.ts
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { EffectSpec, Pcm } from "../performance";
import { makeEffect, prng } from "../registry";
import { render } from "../render";
import { decodeWav } from "../wav";
import { bssEval, type BssScores } from "./bss-eval";
import { band, mixture, ROOM, type Mixture } from "./mixtures";
import { modelSeparator, type ModelStream, type StemsModel, type VoiceModel } from "./model";
import { separate } from "./separate";

const recording = (name: string) => decodeWav(new Uint8Array(readFileSync(new URL(`../../fixtures/recordings/${name}.wav`, import.meta.url))));

/** The mixtures: a kernel band in a room (the voice 3.3 dB under it); a real septet placed at 25° in the room with
 *  the voice 4 dB up; a real piano and the voice, both one channel with no room (nothing is centred apart). Each
 *  with the kernel's sung line, and again with a recorded voice (`sung, …`: a chant in the public domain, about
 *  3 dB under the accompaniment): a trained model hears a person singing, not the kernel's line. */
const SUNG = () => recording("makemi-breves-dies-hominis");
const MIXTURES: (() => Mixture)[] = [
  () => mixture("band", band(10), { seconds: 10 }),
  () => mixture("septet", [{ id: "rec", clips: [{ t: 0, src: "rec" }], place: { azimuth: 25, distance: 3, width: 0.6 } }], { seconds: 10, media: { rec: recording("marine-band-ravel-septet") }, voiceGainDb: 4 }),
  () => mixture("piano, one channel", [{ id: "rec", clips: [{ t: 0, src: "rec" }] }], { seconds: 10, media: { rec: recording("ishizaka-goldberg-aria") }, voiceGainDb: 4, room: null, place: false }),
  () => mixture("sung, band", band(10), { seconds: 10, voiceClip: "sung", media: { sung: SUNG() }, voiceGainDb: -3 }),
  () => mixture("sung, septet", [{ id: "rec", clips: [{ t: 0, src: "rec" }], place: { azimuth: 25, distance: 3, width: 0.6 } }], { seconds: 10, voiceClip: "sung", media: { sung: SUNG(), rec: recording("marine-band-ravel-septet") }, voiceGainDb: 1 }),
  () => mixture("sung, piano, one channel", [{ id: "rec", clips: [{ t: 0, src: "rec" }] }], { seconds: 10, voiceClip: "sung", media: { sung: SUNG(), rec: recording("ishizaka-goldberg-aria") }, voiceGainDb: 1.5, room: null, place: false }),
];

const through = (pcm: Pcm, effects: EffectSpec[]): Pcm => {
  const n = pcm.channels[0]!.length;
  const r = render({ duration: n / pcm.sampleRate, parts: [{ id: "a", clips: [{ t: 0, src: "x" }], effects }] }, { media: { x: pcm } });
  return { sampleRate: r.sampleRate, channels: r.channels.map((c) => c.subarray(0, n)) };
};
const minus = (a: Pcm, b: Pcm): Pcm => ({ sampleRate: a.sampleRate, channels: a.channels.map((c, i) => Float32Array.from(c, (v, j) => v - b.channels[i]![j]!)) });

/** [voice, rest] scores: SDR, SIR, SAR at least these. Measured 2026-11-12 (and the unprocessed mixture's SDR). */
const FLOORS: Record<string, Record<string, [[number, number, number], [number, number, number]]>> = {
  // The band was measured again on 2026-11-13: the acoustic kit had been fitted to recorded hits that day (its
  // snare and cymbal ring longer), and the band is another mixture (the voice 2.2 dB under it, not 3.3).
  band: {
    mixture: [[-2.2, -2.2, 99], [2.2, 2.2, 99]],
    center: [[0.9, 7.6, 2.6], [4.4, 5.7, 11.4]],
    melody: [[2.7, 8.2, 4.7], [5.7, 7.4, 11.2]],
    repet: [[5.9, 13.8, 6.8], [6.2, 7.4, 13.0]],
    classical: [[4.7, 9.6, 6.9], [6.3, 7.3, 13.8]],
    separate: [[5.7, 11.2, 7.5], [6.7, 7.7, 14.5]],
  },
  septet: {
    mixture: [[0, 0, 99], [0, 0, 99]],
    center: [[-4.2, -2.2, 4.3], [2.2, 4.4, 7.6]],
    melody: [[0.6, 6.0, 3.0], [5.5, 8.0, 9.6]],
    repet: [[2.6, 6.2, 6.0], [6.7, 10.1, 9.8]],
    classical: [[1.2, 3.5, 6.5], [5.9, 7.8, 11.3]],
    separate: [[0.5, 1.5, 9.7], [5.9, 7.5, 11.8]],
  },
  "piano, one channel": {
    mixture: [[0, 0, 99], [0, 0, 99]],
    center: [[-3.0, -2.9, 20.7], [-2.6, 8.9, -1.7]],
    melody: [[-1.6, 0.5, 5.5], [3.6, 6.1, 8.1]],
    repet: [[-4.2, -3.6, 10.7], [1.3, 4.0, 6.1]],
    classical: [[-2.0, -1.6, 12.7], [3.5, 6.0, 8.2]],
    separate: [[-1.9, -1.6, 13.0], [3.5, 6.2, 7.8]],
  },
  "sung, band": {
    mixture: [[-2.9, -2.9, 99], [2.9, 2.9, 99]],
    classical: [[3.9, 7.1, 7.6], [7.3, 9.1, 12.5]],
    separate: [[4.1, 7.0, 8.0], [7.5, 9.3, 12.7]],
  },
  "sung, septet": {
    mixture: [[-2.8, -2.8, 99], [2.8, 2.8, 99]],
    classical: [[2.5, 4.9, 7.5], [6.4, 8.9, 10.4]],
    separate: [[0.7, 1.9, 9.0], [5.2, 7.7, 9.5]],
  },
  "sung, piano, one channel": {
    mixture: [[-3.0, -3.0, 99], [3.0, 3.0, 99]],
    classical: [[-1.5, -1.1, 12.8], [4.0, 7.5, 7.4]],
    separate: [[-1.8, -1.5, 13.7], [3.9, 7.1, 7.4]],
  },
};

const show = (s: BssScores) => `${s.sdr.toFixed(1)}/${s.sir.toFixed(1)}/${s.sar.toFixed(1)}`;

for (const make of MIXTURES) {
  const m = make();
  test(`${m.name}: each classical estimate and the classical method, as the effect and as separate, measured against the true stems`, async () => {
    const rows: string[] = [];
    const hold = (method: string, scores: BssScores[]) => {
      rows.push(`${method.padEnd(9)} voice ${show(scores[0]!)}  rest ${show(scores[1]!)}`);
      if (method === "mixture") return;
      const floors = FLOORS[m.name]![method]!;
      scores.forEach((s, i) => {
        const [sdr, sir, sar] = floors[i]!;
        assert.ok(s.sdr >= sdr - 0.3 && s.sir >= sir - 0.3 && s.sar >= sar - 0.3, `${m.name}, ${method}, ${i ? "rest" : "voice"}: ${show(s)} under ${sdr}/${sir}/${sar}`);
      });
    };
    hold("mixture", bssEval([m.voice, m.rest], [m.mix, m.mix]));
    for (const method of m.name.startsWith("sung") ? ["classical"] : ["center", "melody", "repet", "classical"]) {
      const rest = through(m.mix, [{ kind: "voiceRemove", method }]);
      // voiceIsolate is the other output of the same masks: the two add up to the mixture.
      hold(method, bssEval([m.voice, m.rest], [minus(m.mix, rest), rest]));
    }
    const stems = await separate(m.mix, { method: "classical" });
    const rest = { sampleRate: m.mix.sampleRate, channels: m.mix.channels.map((_, c) => Float32Array.from(m.mix.channels[c]!, (_, i) => stems.drums!.channels[c]![i]! + stems.bass!.channels[c]![i]! + stems.other!.channels[c]![i]!)) };
    hold("separate", bssEval([m.voice, m.rest], [stems.voice!, rest]));
    console.log(`${m.name} (SDR/SIR/SAR dB):\n${rows.join("\n")}`);
  });
}

test("voiceRemove and voiceIsolate add up to the input, late by the latency they report; separate's four stems add up to it", async () => {
  const m = MIXTURES[0]!();
  const n = m.mix.channels[0]!.length;
  for (const latency of ["normal", "low"] as const) {
    const ctx = () => ({ sampleRate: 48000, tuningHz: 440, media: {}, random: prng(1) });
    const remove = makeEffect({ kind: "voiceRemove", latency }, ctx()), isolate = makeEffect({ kind: "voiceIsolate", latency }, ctx());
    assert.equal(remove.latency, latency === "normal" ? 9215 : 4607, "a window less one sample and five hops");
    const out = [0, 1].map(() => [Float32Array.from(m.mix.channels[0]!), Float32Array.from(m.mix.channels[1]!)]);
    for (let at = 0; at < n; at += 300) {
      const k = Math.min(300, n - at);
      remove.process(out[0]![0]!.subarray(at, at + k), out[0]![1]!.subarray(at, at + k), k);
      isolate.process(out[1]![0]!.subarray(at, at + k), out[1]![1]!.subarray(at, at + k), k);
    }
    let worst = 0;
    for (let c = 0; c < 2; c++) for (let i = remove.latency!; i < n; i++) worst = Math.max(worst, Math.abs(out[0]![c]![i]! + out[1]![c]![i]! - m.mix.channels[c]![i - remove.latency!]!));
    assert.ok(worst < 1e-4, `the sum is the input ${remove.latency} frames late, within ${worst}`);
  }
  const stems = await separate(m.mix, { method: "classical" });
  let worst = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(stems.voice!.channels[c]![i]! + stems.drums!.channels[c]![i]! + stems.bass!.channels[c]![i]! + stems.other!.channels[c]![i]! - m.mix.channels[c]![i]!));
  assert.ok(worst < 1e-4, `the four stems add up to the recording within ${worst}`);
});

/** The effect over a mixture with a stream that waits for each read of the model, as a worker that is always on
 *  time: the quality of the streaming plan alone. Out: the rest, aligned to the mixture. */
async function streamed(m: Mixture, model: VoiceModel, latency: "normal" | "low"): Promise<{ rest: Pcm; latency: number; stream: ModelStream }> {
  const separator = modelSeparator(model);
  const fx = makeEffect({ kind: "voiceRemove", latency }, { sampleRate: m.mix.sampleRate, tuningHz: 440, media: {}, random: prng(1), separator });
  const late = fx.latency!, n = m.mix.channels[0]!.length;
  const out = [0, 1].map((c) => {
    const x = new Float32Array(n + late);
    x.set(m.mix.channels[c]!);
    return x;
  });
  for (let at = 0; at < n + late; at += 128) {
    const k = Math.min(128, n + late - at);
    fx.process(out[0]!.subarray(at, at + k), out[1]!.subarray(at, at + k), k);
    await separator.streams[0]!.idle();
  }
  return { rest: { sampleRate: m.mix.sampleRate, channels: out.map((c) => c.slice(late, late + n)) }, latency: late, stream: separator.streams[0]! };
}

/** A stand-in for the model with no weights (the sums do not depend on what the model says): the voice is the
 *  louder of the two channels' magnitudes, the rest the other. */
const standIn: VoiceModel = async (x, frames) => {
  const voice = new Float32Array(x.length), rest = new Float32Array(x.length);
  const half = frames * 1024;
  for (let i = 0; i < half; i++) {
    const a = x[i]!, b = x[half + i]!;
    voice[i] = voice[half + i] = Math.max(a, b);
    rest[i] = rest[half + i] = Math.min(a, b);
  }
  return { voice, rest };
};

test("with the model, voiceRemove and voiceIsolate add up to the input late by the latency they report, a render of two passes too, and separate's stems add up to the recording", async () => {
  const m = MIXTURES[0]!();
  const n = m.mix.channels[0]!.length;
  for (const latency of ["normal", "low"] as const) {
    const separator = modelSeparator(standIn);
    const ctx = () => ({ sampleRate: 48000, tuningHz: 440, media: {}, random: prng(1), separator });
    const remove = makeEffect({ kind: "voiceRemove", latency }, ctx()), isolate = makeEffect({ kind: "voiceIsolate", latency }, ctx());
    assert.equal(remove.latency, latency === "normal" ? 19455 : 13311, "a window less one sample and the plan's frames (model.ts STREAM_PLANS)");
    const out = [0, 1].map(() => [Float32Array.from(m.mix.channels[0]!), Float32Array.from(m.mix.channels[1]!)]);
    for (let at = 0; at < n; at += 128) {
      const k = Math.min(128, n - at);
      remove.process(out[0]![0]!.subarray(at, at + k), out[0]![1]!.subarray(at, at + k), k);
      isolate.process(out[1]![0]!.subarray(at, at + k), out[1]![1]!.subarray(at, at + k), k);
      for (const s of separator.streams) await s.idle();
    }
    let worst = 0;
    for (let c = 0; c < 2; c++) for (let i = remove.latency!; i < n; i++) worst = Math.max(worst, Math.abs(out[0]![c]![i]! + out[1]![c]![i]! - m.mix.channels[c]![i - remove.latency!]!));
    assert.ok(worst < 1e-4, `the sum is the input ${remove.latency} frames late, within ${worst}`);
    assert.ok(separator.counts.reads > 100, `the model was read (${separator.counts.reads} reads)`);
  }
  const { twoRenders } = await import("./model");
  const song = (effect: string) => ({ duration: n / m.mix.sampleRate, parts: [{ id: "a", clips: [{ t: 0, src: "x" }], effects: [{ kind: effect }] }] });
  const [removed, isolated] = await Promise.all(["voiceRemove", "voiceIsolate"].map((e) => twoRenders(standIn, (separator) => render(song(e), { media: { x: m.mix }, separator }))));
  let worst = 0, taken = 0;
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < n; i++) {
      worst = Math.max(worst, Math.abs(removed!.channels[c]![i]! + isolated!.channels[c]![i]! - m.mix.channels[c]![i]!));
      taken += Math.abs(isolated!.channels[c]![i]!);
    }
  assert.ok(worst < 1e-4 && taken > 1, `the two renders add up to the recording within ${worst}, and the voice is not nothing`);
  const stems = await separate(m.mix, { model: standIn });
  assert.equal(stems.method, "model");
  worst = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(stems.voice!.channels[c]![i]! + stems.drums!.channels[c]![i]! + stems.bass!.channels[c]![i]! + stems.other!.channels[c]![i]! - m.mix.channels[c]![i]!));
  assert.ok(worst < 1e-4, `the model's voice and the classical drums, bass and other add up to the recording within ${worst}`);
});

/** The model's [voice, rest] floors: offline (`separate`), and streamed by the effect with each latency. */
const MODEL_FLOORS: Record<string, Partial<Record<"offline" | "normal" | "low", [[number, number, number], [number, number, number]]>>> = {
  // Offline measured again on 2026-11-14: windows of 256 frames (model.ts OFFLINE; they were 64, the `quick`
  // method's). On these mixtures the rest is 1.7 to 2.9 dB farther from its truth than with 64 (more of the chant
  // and of the kernel's line is left in it); on real music it is nearer (the test "real music" below,
  // docs/music.md § separation). The streamed plans did not change.
  band: { offline: [[3.2, 21.7, 3.3], [4.0, 4.2, 18.6]] },
  septet: { offline: [[4.3, 29.7, 4.4], [6.6, 7.4, 15.1]] },
  "piano, one channel": { offline: [[3.6, 22.7, 3.6], [6.1, 6.8, 15.0]] },
  "sung, band": { offline: [[13.7, 31.0, 13.7], [8.9, 9.7, 17.5]], normal: [[9.8, 15.4, 11.3], [11.6, 17.1, 13.2]], low: [[10.1, 17.3, 11.1], [11.5, 16.3, 13.3]] },
  "sung, septet": { offline: [[11.5, 28.9, 11.6], [10.7, 12.4, 15.9]], normal: [[9.6, 14.0, 11.8], [12.3, 16.5, 14.5]], low: [[7.2, 11.0, 9.8], [10.6, 16.3, 12.1]] },
  "sung, piano, one channel": { offline: [[8.3, 20.3, 8.7], [7.9, 9.0, 15.0]], normal: [[2.5, 4.8, 7.6], [7.6, 12.9, 9.3]], low: [[0.7, 3.4, 5.6], [4.4, 11.0, 5.8]] },
};

const fetched = await (async () => {
  try {
    const { nodeVoiceModel } = await import("../../../../runtime/separation-model/node.mjs");
    return await nodeVoiceModel({ fetch: false });
  } catch (e) {
    return (e as Error).message;
  }
})();

const NAMES = ["band", "septet", "piano, one channel", "sung, band", "sung, septet", "sung, piano, one channel"];
for (const [i, make] of MIXTURES.entries()) {
  const name = NAMES[i]!;
  test(`${name}: the model, offline and as the effect streams it, measured against the true stems`, { skip: typeof fetched === "string" && `the model is not fetched here (${fetched})` }, async () => {
    const model = fetched as VoiceModel;
    const m = make();
    const rows: string[] = [];
    const hold = (how: "offline" | "normal" | "low", scores: BssScores[], extra = "") => {
      rows.push(`${how.padEnd(8)} voice ${show(scores[0]!)}  rest ${show(scores[1]!)}${extra}`);
      const floors = MODEL_FLOORS[m.name]?.[how];
      if (!floors) return;
      scores.forEach((s, i) => {
        const [sdr, sir, sar] = floors[i]!;
        assert.ok(s.sdr >= sdr - 0.3 && s.sir >= sir - 0.3 && s.sar >= sar - 0.3, `${m.name}, the model ${how}, ${i ? "rest" : "voice"}: ${show(s)} under ${sdr}/${sir}/${sar}`);
      });
    };
    const stems = await separate(m.mix, { model, stems: ["voice"] });
    hold("offline", bssEval([m.voice, m.rest], [stems.voice!, minus(m.mix, stems.voice!)]));
    if (m.name.startsWith("sung"))
      for (const latency of ["normal", "low"] as const) {
        const { rest, latency: late, stream } = await streamed(m, model, latency);
        assert.equal(stream.counts.late, 0, "a stream that waits for each read keeps no share before its own");
        hold(latency, bssEval([m.voice, m.rest], [minus(m.mix, rest), rest]), `  (${Math.round((1000 * late) / m.mix.sampleRate)} ms late)`);
      }
    console.log(`${m.name}, the model (SDR/SIR/SAR dB):\n${rows.join("\n")}`);
  });
}

/** A stand-in for a model of four stems (the sums do not depend on what it says): each stem a fixed share of the
 *  window's magnitudes. */
const standIn4: StemsModel = { stems: ["voice", "drums", "bass", "other"], read: async (x) => [0.2, 0.5, 0.9, 0.4].map((g) => Float32Array.from(x, (v) => v * g)) };

test("with a model of stems, separate's four stems are the model's, and they add up to the recording", async () => {
  const m = MIXTURES[0]!();
  const n = m.mix.channels[0]!.length;
  const stems = await separate(m.mix, { stemsModel: standIn4 });
  assert.equal(stems.method, "model");
  let worst = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(stems.voice!.channels[c]![i]! + stems.drums!.channels[c]![i]! + stems.bass!.channels[c]![i]! + stems.other!.channels[c]![i]! - m.mix.channels[c]![i]!));
  assert.ok(worst < 1e-4, `the four stems add up to the recording within ${worst}`);
  // The shares are the Wiener ratio of the squared estimates: the bass's (0.81 of 1.26) is the largest.
  const energy = (p: Pcm) => p.channels.reduce((s, c) => s + c.reduce((x, v) => x + v * v, 0), 0);
  assert.ok(energy(stems.bass!) > energy(stems.drums!) && energy(stems.drums!) > energy(stems.voice!), "each stem is its share");
});

const stemsModel = await (async () => {
  try {
    const { nodeStemsModel } = await import("../../../../runtime/separation-model/node.mjs");
    return await nodeStemsModel({ fetch: false, threads: 2 });
  } catch (e) {
    return (e as Error).message;
  }
})();

const KEYS = ["drums", "bass", "other"] as const;
const add = (...ps: Pcm[]): Pcm => ({ sampleRate: ps[0]!.sampleRate, channels: ps[0]!.channels.map((_, i) => Float32Array.from(ps[0]!.channels[i]!, (_, j) => ps.reduce((s, p) => s + (p.channels[i] ?? p.channels[0]!)[j]!, 0))) });

/** Drums, bass and other SDR (dB) of each method on a mixture whose three stems are known. A voice a method hears
 *  in it goes to `other`. */
async function threeStems(truth: Record<(typeof KEYS)[number], Pcm>, model: StemsModel): Promise<Record<string, number[]>> {
  const mix = add(...KEYS.map((k) => truth[k]));
  const out: Record<string, number[]> = {};
  for (const [name, options] of [["classical", { method: "classical" as const }], ["four stems", { stemsModel: model }]] as const) {
    const st = await separate(mix, options);
    out[name] = bssEval(KEYS.map((k) => truth[k]), [st.drums!, st.bass!, add(st.other!, st.voice!)]).map((s) => +s.sdr.toFixed(2));
  }
  return out;
}

test("the four-stem model: the kernel's band apart into drums, bass and other, against the classical stems", { skip: typeof stemsModel === "string" && `the four-stem model is not fetched here (${stemsModel})` }, async () => {
  const parts = band(10);
  const one = (id: string) => {
    const r = render({ duration: 10, seed: 5, room: ROOM, parts: parts.filter((p) => p.id === id) });
    return { sampleRate: r.sampleRate, channels: r.channels.map((c) => c.slice(0, 10 * r.sampleRate)) };
  };
  const got = await threeStems({ drums: one("drums"), bass: one("bass"), other: add(one("piano"), one("pad")) }, stemsModel as StemsModel);
  console.log(`the kernel's band, SDR drums/bass/other dB: ${JSON.stringify(got)}`);
  // Measured 2026-11-13 (classical −0.1 / 2.0 / 2.6), less 0.3 dB.
  [1.2, 4.3, 6.2].forEach((floor, i) => assert.ok(got["four stems"]![i]! >= floor - 0.3, `${KEYS[i]}: ${got["four stems"]![i]} dB under ${floor}`));
});

// BabySlakh (Manilow et al., 2019; CC BY 4.0): MIDI songs rendered by sample libraries, every instrument a stem.
// Not in the repository: ~/.local/share/commandagi/music-datasets/babyslakh (docs/research/music.md § datasets).
const SLAKH = `${process.env.HOME}/.local/share/commandagi/music-datasets/babyslakh/extracted/babyslakh_16k`;
const slakh = existsSync(SLAKH);

test("the four-stem model on BabySlakh: drums, bass and other of six songs, against the classical stems", { skip: (typeof stemsModel === "string" && `the four-stem model is not fetched here (${stemsModel})`) || (!slakh && `BabySlakh is not here (${SLAKH})`) }, async () => {
  const medians: Record<string, number[][]> = {};
  for (const track of readdirSync(SLAKH).sort().slice(0, 6)) {
    const meta = readFileSync(`${SLAKH}/${track}/metadata.yaml`, "utf8");
    const groups: Record<(typeof KEYS)[number], Pcm[]> = { drums: [], bass: [], other: [] };
    for (const [, id, body] of meta.matchAll(/^ {2}(S\d\d):\n((?: {4}.*\n?)*)/gm)) {
      const file = `${SLAKH}/${track}/stems/${id}.wav`;
      if (!existsSync(file)) continue;
      groups[/is_drum: true/.test(body!) ? "drums" : /inst_class: Bass/.test(body!) ? "bass" : "other"].push(decodeWav(new Uint8Array(readFileSync(file))));
    }
    if (KEYS.some((k) => groups[k].length === 0)) continue;
    // Ten seconds from the song's middle.
    const n = Math.max(...KEYS.flatMap((k) => groups[k].map((p) => p.channels[0]!.length)));
    const len = 10 * 16000, at = Math.max(0, (n >> 1) - (len >> 1));
    const truth = Object.fromEntries(KEYS.map((k) => [k, { sampleRate: 16000, channels: [Float32Array.from({ length: len }, (_, i) => groups[k].reduce((s, p) => s + (p.channels[0]![at + i] ?? 0), 0))] }])) as Record<(typeof KEYS)[number], Pcm>;
    const got = await threeStems(truth, stemsModel as StemsModel);
    for (const [name, sdr] of Object.entries(got)) (medians[name] ??= []).push(sdr);
  }
  const median = (rows: number[][], i: number) => rows.map((r) => r[i]!).sort((a, b) => a - b)[rows.length >> 1]!;
  const table = Object.fromEntries(Object.entries(medians).map(([name, rows]) => [name, KEYS.map((_, i) => median(rows, i))]));
  console.log(`BabySlakh, ${medians["four stems"]?.length} songs, median SDR drums/bass/other dB: ${JSON.stringify(table)}`);
  KEYS.forEach((k, i) => assert.ok(table["four stems"]![i]! > table.classical![i]!, `${k}: the model ${table["four stems"]![i]} dB, classical ${table.classical![i]}`));
});

// Real music (owner, 2026-11-14: the voice removed from song 1 "sounds bad"). MedleyDB's sample song Rainfall
// (Liz Nelson; CC BY-SA 4.0): a lead and two backing singers over two guitars, each a stem; and BabySlakh songs,
// which have no voice, so whatever is taken from them is damage. Not in the repository:
// ~/.local/share/commandagi/music-datasets (docs/research/music.md § datasets).
const RAINFALL = `${process.env.HOME}/.local/share/commandagi/music-datasets/medleydb-sample/extracted/MedleyDB_sample/Audio/LizNelson_Rainfall/LizNelson_Rainfall_STEMS/LizNelson_Rainfall_STEM_0`;
const plainSdr = (truth: Pcm, got: Pcm) => {
  let s = 0, e = 0;
  truth.channels.forEach((c, i) => c.forEach((v, j) => ((s += v * v), (e += (v - got.channels[i]![j]!) ** 2))));
  return 10 * Math.log10(s / e);
};

test("real music: the rest of Rainfall (three singers, two guitars) and of voiceless BabySlakh songs, the method model against quick", { skip: (typeof stemsModel === "string" && `the four-stem model is not fetched here (${stemsModel})`) || (typeof fetched === "string" && `the model is not fetched here (${fetched})`) || ((!slakh || !existsSync(`${RAINFALL}1.wav`)) && "BabySlakh or MedleyDB's sample is not here") }, async () => {
  const both = { model: fetched as VoiceModel, stemsModel: stemsModel as StemsModel, stems: ["voice"] as const };
  const restOf = async (mix: Pcm, method: "model" | "quick") => minus(mix, (await separate(mix, { ...both, method, stems: ["voice"] })).voice!);
  const stems = [1, 2, 3, 4, 5].map((k) => decodeWav(new Uint8Array(readFileSync(`${RAINFALL}${k}.wav`))));
  const cut = (p: Pcm, at: number) => ({ sampleRate: p.sampleRate, channels: p.channels.map((c) => c.slice(at * p.sampleRate, (at + 20) * p.sampleRate)) });
  const rows: Record<string, number[]> = { model: [], quick: [] };
  for (const at of [30, 75, 120]) {
    const voice = add(...stems.slice(0, 3).map((p) => cut(p, at))), guitars = add(...stems.slice(3).map((p) => cut(p, at)));
    const mix = add(voice, guitars);
    for (const method of ["model", "quick"] as const) rows[method]!.push(plainSdr(guitars, await restOf(mix, method)));
  }
  const voiceless: Record<string, number[]> = { model: [], quick: [] };
  for (const track of readdirSync(SLAKH).sort().slice(0, 6)) {
    const mix = decodeWav(new Uint8Array(readFileSync(`${SLAKH}/${track}/mix.wav`)));
    const at = Math.max(0, (mix.channels[0]!.length >> 1) - 80000);
    const ten = { sampleRate: mix.sampleRate, channels: mix.channels.map((c) => c.slice(at, at + 160000)) };
    for (const method of ["model", "quick"] as const) voiceless[method]!.push(plainSdr(ten, await restOf(ten, method)));
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  console.log(`Rainfall, the rest's SDR dB (three windows of 20 s): ${JSON.stringify(rows)}; voiceless BabySlakh, the rest's SDR dB: ${JSON.stringify(voiceless)}`);
  // Measured 2026-11-14, less 0.3 dB: Rainfall's mean 13.3 (quick 13.1); BabySlakh's median 22.5 (quick 16.6), and
  // each of the six songs 3.9 to 19 dB nearer.
  assert.ok(mean(rows.model!) >= Math.max(13.3, mean(rows.quick!)) - 0.3, `Rainfall: the rest ${mean(rows.model!).toFixed(2)} dB, quick ${mean(rows.quick!).toFixed(2)}`);
  assert.ok(median(voiceless.model!) >= Math.max(22.2, median(voiceless.quick!) + 3), `voiceless: the rest ${median(voiceless.model!).toFixed(1)} dB, quick ${median(voiceless.quick!).toFixed(1)}`);
  voiceless.model!.forEach((v, i) => assert.ok(v > voiceless.quick![i]!, `voiceless song ${i + 1}: the rest ${v.toFixed(1)} dB, quick ${voiceless.quick![i]!.toFixed(1)}`));
});
