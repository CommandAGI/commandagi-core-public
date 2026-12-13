// An effect's curve is read at the performance's time, whatever the renderer did before: a part that slept, a
// cycle that turned, an update that moved the position, a start in the middle.
//
// How the curves are found: every `spec.<name>Curve` that a file of effects/ reads, for each kind the file
// registers. The scan must see every registered kind, so a kind with a curve cannot be left out. The curve's fixed
// field is the kind's described number that begins with the curve's name (`gainCurve`: `gainDb`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BLOCK, createRenderer, render, type Renderer } from "./render";
import type { EffectSpec, Pcm, Performance } from "./performance";
import { effectKinds, prng } from "./registry";
import { EFFECT_FIELDS } from "./describe";
import "./effects/index";
import { same } from "./instruments/measure";

const fs = 48000;
const seconds = (frame: number) => frame / fs;

interface Probe {
  kind: string;
  curve: string;
  fixed: string;
  /** The kind's default, and another value in the field's range. */
  a: number;
  b: number;
}

function probes(): Probe[] {
  const folder = fileURLToPath(new URL("./effects/", import.meta.url));
  const found: Probe[] = [];
  const kinds: string[] = [];
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const text = readFileSync(folder + file, "utf8");
    const registered = [...text.matchAll(/registerEffect\("([^"]+)"/g)].map((match) => match[1]!);
    assert.equal(registered.length, (text.match(/registerEffect\(/g) ?? []).length, `${file}: a kind is registered by a name the scan cannot read`);
    kinds.push(...registered);
    for (const curve of new Set([...text.matchAll(/\bspec\.(\w+Curve)\b/g)].map((match) => match[1]!))) {
      assert.ok(registered.length > 0, `${file} reads ${curve} and registers no kind`);
      for (const kind of registered) {
        const stem = curve.slice(0, -"Curve".length);
        const field = (EFFECT_FIELDS[kind] ?? []).find((f) => f.type === "number" && f.name.startsWith(stem));
        assert.ok(field && typeof field.default === "number" && field.min !== undefined, `${kind}.${curve}: no described number begins with "${stem}"`);
        found.push({ kind, curve, fixed: field.name, a: field.default, b: field.default + 0.4 * (field.min - field.default) });
      }
    }
  }
  assert.deepEqual(kinds.sort(), effectKinds(), "the scan sees every registered kind");
  return found;
}

const noise = (() => {
  const random = prng(11);
  const channel = new Float32Array(3 * fs);
  for (let i = 0; i < channel.length; i++) channel[i] = random() - 0.5;
  return { sampleRate: fs, channels: [channel] } satisfies Pcm;
})();
const media = { noise };

function pull(renderer: Renderer, frames: number): [Float32Array, Float32Array] {
  const left = new Float32Array(frames), right = new Float32Array(frames);
  renderer.process(left, right, frames);
  return [left, right];
}

const song = (clips: NonNullable<Performance["parts"][number]["clips"]>, effect: EffectSpec, duration = 3): Performance => ({ duration, parts: [{ id: "tape", clips, effects: [effect] }] });
/** `a` until `step`, `b` from the frame after it. With `back` and `again`: `a` once more from `back`, and `b` once
 *  more after `again` (the time went back and reaches the step a second time). */
const stepped = (p: Probe, step: number, back?: number, again?: number): EffectSpec => ({
  kind: p.kind,
  [p.curve]: [[0, p.a], [seconds(step), p.a], [seconds(step + 1), p.b], ...(back === undefined || again === undefined ? [] : [[seconds(back - 1), p.b], [seconds(back), p.a], [seconds(again), p.a], [seconds(again + 1), p.b]])],
});
const fixedAt = (p: Probe, value: number): EffectSpec => ({ kind: p.kind, [p.fixed]: value });
const both = (actual: [Float32Array, Float32Array], expected: [Float32Array, Float32Array], what: string) => {
  same(actual[0], expected[0], `${what}, left`);
  same(actual[1], expected[1], `${what}, right`);
};
const cut = (pcm: Pcm, from: number, to: number): [Float32Array, Float32Array] => [pcm.channels[0]!.slice(from, to), pcm.channels[1]!.slice(from, to)];

test("the curves of the effect kinds are found: gain, pan and filter have one each", () => {
  assert.deepEqual(probes().map((p) => `${p.kind}.${p.curve}:${p.fixed}`), ["filter.hzCurve:hz", "gain.gainCurve:gainDb", "pan.panCurve:pan"]);
});

test("a clip after a part's sleep is at the curve's value there, for every curve of every effect kind", () => {
  for (const p of probes()) {
    const step = fs, clip = 2 * fs, end = clip + fs * 0.3;
    // The part sleeps until its clip: the curve changed while it slept.
    const late = render(song([{ t: 2, src: "noise", dur: 0.3 }], stepped(p, step)), { media });
    const expected = render(song([{ t: 2, src: "noise", dur: 0.3 }], fixedAt(p, p.b)), { media });
    assert.ok(expected.channels[0]!.slice(clip, end).some((v) => v !== 0), `${p.kind}: the clip sounds`);
    both(cut(late, clip, end), cut(expected, clip, end), `${p.kind}.${p.curve} after a sleep from the start`);
    // The same clip rendered from a start in the sleep.
    const [left, right] = pull(createRenderer(song([{ t: 2, src: "noise", dur: 0.3 }], stepped(p, step)), { media, start: 1.5 }), end - 1.5 * fs);
    both([left.slice(clip - 1.5 * fs), right.slice(clip - 1.5 * fs)], cut(expected, clip, end), `${p.kind}.${p.curve} from a start in the sleep`);
  }
});

test("a gainCurve that falls 40 dB at 1 s gives a clip at 2 s 40 dB down, when the part slept between two clips", () => {
  const level = (x: Float32Array, from: number, to: number) => 10 * Math.log10(x.subarray(from, to).reduce((sum, v) => sum + v * v, 0) / (to - from));
  const out = render(song([{ t: 0, src: "noise", dur: 0.3 }, { t: 2, src: "noise", dur: 0.3 }], { kind: "gain", gainCurve: [[0, 0], [1, 0], [1.001, -40]] }), { media }).channels[0]!;
  const first = level(out, 0, 0.3 * fs), second = level(out, 2 * fs, 2.3 * fs);
  assert.ok(Math.abs(first - second - 40) < 0.01, `the second clip is ${(first - second).toFixed(3)} dB under the first`);
});

test("a cycle's turn puts every curve at the cycle's start: the samples are those of the turn written out", () => {
  for (const p of probes()) {
    // The turn is in the middle of a block, after the curve's step.
    const step = fs, turn = BLOCK * 562 + 64, to = fs / 2, length = BLOCK * 800;
    const renderer = createRenderer(song([{ t: 0, src: "noise" }], stepped(p, step)), { media });
    renderer.cycle({ at: seconds(turn), to: seconds(to) });
    const cycled = pull(renderer, length);
    const written = render(song([{ t: 0, src: "noise", dur: seconds(turn) }, { t: seconds(turn), src: "noise", offset: seconds(to) }], stepped(p, step, turn, turn + step - to)), { media, to: seconds(length) });
    both(cycled, cut(written, 0, length), `${p.kind}.${p.curve} over a cycle's turn`);
  }
});

test("an update that moves the position puts every curve there: the samples are those of the move written out", () => {
  for (const p of probes()) {
    const step = fs, move = BLOCK * 563, to = fs / 2, length = BLOCK * 800;
    const playing = song([{ t: 0, src: "noise" }], stepped(p, step));
    const renderer = createRenderer(playing, { media });
    const before = pull(renderer, move);
    assert.equal(renderer.update(playing, { position: seconds(to) }), true);
    const after = pull(renderer, length - move);
    const written = render(song([{ t: 0, src: "noise", dur: seconds(move) }, { t: seconds(move), src: "noise", offset: seconds(to) }], stepped(p, step, move, move + step - to)), { media, to: seconds(length) });
    both([Float32Array.from([...before[0], ...after[0]]), Float32Array.from([...before[1], ...after[1]])], cut(written, 0, length), `${p.kind}.${p.curve} over a moved position`);
  }
});
