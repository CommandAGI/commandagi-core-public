// stack: one note plays every layer, each with its level, place, transposition, range of strength and delay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type InstrumentSpec, type NoteEvent } from "../performance";
import "./index";
import type { StackSpec } from "./stack";
import { cents, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const db = (ratio: number) => 20 * Math.log10(ratio);
/** A sine from phase 0: it draws no random number, so a layer of it is the same as the part (a layer has a seed of
 *  its own). */
const tone: InstrumentSpec = { kind: "wavetable", phase: 0, sustain: 1 };
const note = (more: Partial<NoteEvent> = {}): NoteEvent => ({ t: 0.05, dur: 1, pitch: 60, vel: 0.8, ...more });
const play = (instrument: InstrumentSpec, more: Partial<NoteEvent> = {}) => render(solo(instrument, [note(more)], 1.5));

test("a stack of one plain layer is the layer's own samples; a gain, a place and a transposition are what they say", () => {
  const alone = play(tone);
  const one = play({ kind: "stack", layers: [{ instrument: tone }] });
  same(one.channels[0], alone.channels[0], "left");
  same(one.channels[1], alone.channels[1], "right");
  const quieter = play({ kind: "stack", layers: [{ instrument: tone, gainDb: -12 }] }).channels[0]!;
  assert.ok(Math.abs(db(rms(quieter, at(0.3), at(1)) / rms(alone.channels[0]!, at(0.3), at(1))) + 12) < 0.01);
  const left = play({ kind: "stack", layers: [{ instrument: tone, pan: -1 }] });
  assert.ok(rms(left.channels[1]!) < 1e-6 && Math.abs(db(rms(left.channels[0]!) / rms(alone.channels[0]!)) - 3.01) < 0.01, "a mono layer placed left: all of it in the left channel, 3 dB up");
  const octave = play({ kind: "stack", layers: [{ instrument: tone }, { instrument: tone, transpose: 12.07 }] }).channels[0]!;
  const mags = spectrum(octave, at(0.3), 32768, 2);
  for (const [pitch, expected] of [[60, 60], [72.07, 72.07]] as const) {
    const off = cents(peakNear(mags, fs, pitchToHz(pitch), 30).hz, pitchToHz(expected));
    assert.ok(Math.abs(off) < 0.5, `the layer at ${expected}: ${off.toFixed(2)} cents`);
  }
});

test("a delayed layer starts exactly its delay late; a range of strength chooses the layers a note plays", () => {
  const delayed = play({ kind: "stack", layers: [{ instrument: tone, delay: 0.25 }] }).channels[0]!;
  const alone = play(tone).channels[0]!;
  same(delayed.slice(at(0.25), at(1.25)), alone.slice(0, at(1)), "the same sound, 0.25 s later");
  assert.ok(delayed.slice(0, at(0.3) - 1).every((v) => v === 0), "nothing before it");
  const split: StackSpec = { kind: "stack", layers: [{ instrument: tone, highVelocity: 0.5 }, { instrument: tone, lowVelocity: 0.5, transpose: 7 }] };
  for (const [vel, sounds, silent] of [[0.3, 60, 67], [0.8, 67, 60]] as const) {
    const mags = spectrum(play(split, { vel }).channels[0]!, at(0.3), 16384, 2);
    assert.ok(db(peakNear(mags, fs, pitchToHz(silent), 30).amp / peakNear(mags, fs, pitchToHz(sounds), 30).amp) < -60, `strength ${vel}: ${sounds} sounds and ${silent} does not`);
  }
});

test("presets are layers too, a stack may hold a stack, and a stack that holds itself is refused", () => {
  const hit = render(solo({ preset: "epicHit" } as unknown as InstrumentSpec, [note({ pitch: 36, dur: 2, vel: 1 })], 3)).channels[0]!;
  let peak = 0;
  for (const v of hit) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.1 && peak < 1, `the epic hit's peak: ${peak.toFixed(3)}`);
  const nested = play({ kind: "stack", layers: [{ instrument: { kind: "stack", layers: [{ instrument: tone }] } }] });
  same(nested.channels[0], play(tone).channels[0], "a stack of a stack of one");
  assert.throws(() => play({ kind: "stack", layers: [] }), /needs layers/);
  assert.throws(() => play({ kind: "stack", layers: [{ instrument: { preset: "theremin" } }] }), /the stack's layer 1: "theremin" is not a preset/);
  const loop: InstrumentSpec = { kind: "stack", layers: [] };
  (loop.layers as unknown[]).push({ instrument: loop });
  assert.throws(() => play(loop), /inside four other instruments/);
});
