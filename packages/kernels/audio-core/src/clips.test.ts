// A clip's own operations: a span of the source stretched in time at the same pitch, and played backward. Measured
// on the render.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/clips.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "./render";
import type { AudioClip, Pcm } from "./performance";

const fs = 48000;

/** The frequency of a steady tone between two times: rising zero crossings, placed between samples, over their span. */
function frequency(x: Float32Array, from: number, to: number): number {
  const crossings: number[] = [];
  for (let i = Math.round(from * fs); i < Math.round(to * fs); i++) if (x[i - 1]! < 0 && x[i]! >= 0) crossings.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!));
  return ((crossings.length - 1) * fs) / (crossings.at(-1)! - crossings[0]!);
}
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const played = (clip: Omit<AudioClip, "t">, media: Record<string, Pcm>, duration: number) => render({ duration, parts: [{ id: "a", clips: [{ t: 0, ...clip }] }] }, { media }).channels[0]!;

test("a stretched clip is as long as asked and keeps its pitch, in both modes", () => {
  const sine = Float32Array.from({ length: fs }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / fs));
  const media = { tone: { sampleRate: fs, channels: [sine] } };
  for (const stretchMode of ["vocoder", "wsola"] as const) {
    const out = played({ src: "tone", stretch: 2, stretchMode }, media, 2.2);
    // It sounds to 2 s and not after.
    let last = 0;
    for (let i = 0; i < out.length; i++) if (Math.abs(out[i]!) > 1e-3) last = i;
    assert.ok(Math.abs(last / fs - 2) < 0.01, `${stretchMode}: ends at ${(last / fs).toFixed(3)} s`);
    const off = cents(frequency(out, 0.3, 1.7), 440);
    assert.ok(Math.abs(off) < 2, `${stretchMode}: ${off.toFixed(3)} cents`);
  }
});

test("a clip played backward is its span, sample for sample, the other way round; `dur` and `offset` choose the span", () => {
  const ramp = Float32Array.from({ length: fs }, (_, i) => (i / fs) * Math.sin(i * 0.37));
  const media = { ramp: { sampleRate: fs, channels: [ramp] } };
  const out = played({ src: "ramp", offset: 0.25, dur: 0.5, reverse: true }, media, 0.5);
  const from = 0.25 * fs, n = 0.5 * fs;
  for (let i = 0; i < n; i++) assert.equal(out[i], ramp[from + n - 1 - i], `sample ${i}`);
  // Stretched and reversed: the dur is of the played sound, so the span read is dur / stretch long.
  const both = played({ src: "ramp", dur: 1, stretch: 2, reverse: true }, media, 1);
  const level = (x: Float32Array, a: number, b: number) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
  // The ramp rises over the first half second of the source: played backward it falls.
  assert.ok(level(both, 0, fs / 4) > 2 * level(both, (3 * fs) / 4, fs));
});
