// What the audio thread can carry: the share of one core's real time that one voice of each instrument takes, one
// effect of each kind, and the meters. The audio thread has one core and a block's deadline (2.7 ms), so these
// figures say how many voices fit, and `freeze.ts` uses them to choose the parts to freeze. It prints the figures;
// docs/music.md § how the studio plays holds the ones of 2026-11-11.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK, createRenderer, effectKinds, presets, type EffectSpec, type InstrumentSpec, type Pcm, type Performance } from "@commandagi/audio-core";
import { StudioProcessor } from "./StudioProcessor";

const fs = 48000;
const SECONDS = 4;
const VOICES = 8;

/** Seconds of one core to make `SECONDS` of the performance in 128-frame pulls: the best of three runs. */
function cost(performance: Performance, media: Record<string, Pcm> = {}): number {
  let best = Infinity;
  for (let run = 0; run < 3; run++) {
    const renderer = createRenderer(performance, { sampleRate: fs, media });
    const left = new Float32Array(BLOCK), right = new Float32Array(BLOCK);
    const began = process.hrtime.bigint();
    for (let done = 0; done < SECONDS * fs; done += BLOCK) renderer.process(left, right, BLOCK);
    best = Math.min(best, Number(process.hrtime.bigint() - began) / 1e9);
  }
  return best;
}

const tone: Pcm = { sampleRate: fs, channels: [Float32Array.from({ length: fs }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 261.63 * i) / fs))] };
/** The kinds to measure: every preset, and a sampler of one recorded note (it has no preset). */
const kinds: Record<string, InstrumentSpec> = { ...presets, sampler: { kind: "sampler", zones: [{ src: "tone", root: 60 }] } };

/** `VOICES` notes at once, struck again every half second, with the voices bounded so that none is left over. */
const chord = (name: string): Performance => ({
  duration: SECONDS,
  parts: [
    {
      id: "a",
      instrument: { ...kinds[name]!, voices: VOICES },
      notes: Array.from({ length: SECONDS * 2 }, (_, beat) => Array.from({ length: VOICES }, (_, i) => ({ t: beat * 0.5, dur: 0.45, pitch: kinds[name]!.kind === "drums" ? [36, 38, 42, 46, 45, 49, 51, 41][i]! : name === "doubleBass" || name === "electricBass" ? 31 + i * 2 : 48 + i * 3, vel: 0.7 }))).flat(),
    },
  ],
});

test("the share of real time of one voice of each instrument, and how many fit", () => {
  const rows: string[] = [];
  const shares: Record<string, number> = {};
  for (const name of Object.keys(kinds)) {
    const share = cost(chord(name), { tone }) / SECONDS / VOICES;
    shares[name] = share;
    rows.push(`${name.padEnd(14)} ${kinds[name]!.kind.padEnd(12)} ${(share * 100).toFixed(2).padStart(6)} %   ${String(Math.floor(0.5 / share)).padStart(4)} voices in half a core`);
  }
  console.log(`one voice, share of real time at ${fs} Hz (${VOICES} voices held, best of 3):\n${rows.join("\n")}`);
  for (const [name, share] of Object.entries(shares)) assert.ok(share > 0 && share < 0.5, `${name}: one voice takes ${(share * 100).toFixed(1)} % of real time`);
});

test("the share of real time of one effect of each kind, of the room, and of the audio thread's own work", () => {
  const noise = new Float32Array(SECONDS * fs);
  let seed = 1;
  for (let i = 0; i < noise.length; i++) noise[i] = (((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1) * 0.2;
  const media = { noise: { sampleRate: fs, channels: [noise] }, ir: { sampleRate: fs, channels: [noise.slice(0, fs)] } };
  const tape = (effects: EffectSpec[], more: Partial<Performance> = {}, place = false): Performance => ({ duration: SECONDS, parts: [{ id: "a", clips: [{ t: 0, src: "noise" }], effects, ...(place ? { place: { azimuth: 30, distance: 3 } } : {}) }], ...more });
  const bare = cost(tape([]), media);
  const rows = [`a clip alone      ${((bare / SECONDS) * 100).toFixed(2).padStart(6)} %`];
  for (const kind of effectKinds()) {
    if (kind.startsWith("test.") || kind === "frozen") continue;
    const spec: EffectSpec = kind === "convolve" ? { kind, src: "ir" } : { kind };
    const share = (cost(tape([spec]), media) - bare) / SECONDS;
    rows.push(`${kind.padEnd(16)}  ${(share * 100).toFixed(2).padStart(6)} %`);
    assert.ok(share < 0.5, `${kind} takes ${(share * 100).toFixed(1)} % of real time`);
  }
  rows.push(`eq, linear phase  ${(((cost(tape([{ kind: "eq", phase: "linear", bands: [{ type: "bell", hz: 1000, gainDb: 3, q: 1 }] }]), media) - bare) / SECONDS) * 100).toFixed(2).padStart(6)} %`);
  const room = { size: [7, 9, 3.5] as const, rt60: { low: 0.7, mid: 0.5, high: 0.35 } };
  rows.push(`the room, 1 part  ${(((cost(tape([], { room }, true), media) - bare) / SECONDS) * 100).toFixed(2).padStart(6)} %`);

  // The audio thread's own work beside the renderer: the master's limiter, the meters, the states.
  const song = tape([], { master: { ceilingDb: -1 } });
  let best = Infinity;
  for (let run = 0; run < 3; run++) {
    const processor = new StudioProcessor(fs, () => {});
    processor.receive({ type: "song", performance: song, media });
    processor.receive({ type: "play", from: 0, end: SECONDS, cycle: null });
    const left = new Float32Array(BLOCK), right = new Float32Array(BLOCK);
    const began = process.hrtime.bigint();
    for (let done = 0; done < SECONDS * fs; done += BLOCK) processor.process(left, right);
    best = Math.min(best, Number(process.hrtime.bigint() - began) / 1e9);
  }
  rows.push(`limiter + meters  ${(((best - bare) / SECONDS) * 100).toFixed(2).padStart(6)} %`);
  console.log(`one effect, share of real time at ${fs} Hz on noise (best of 3):\n${rows.join("\n")}`);
  assert.ok((best - bare) / SECONDS < 0.2);
});
