// The boundary, end to end: the performance of each fixture is what the sound kernel renders. Nothing is mocked: the
// first seconds of each piece go through the kernel's instruments, room and master, and every part that plays in
// that span is heard in its own stem.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/render.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "@commandagi/audio-core";
import { blues } from "./fixtures/blues";
import { invention } from "./fixtures/invention";
import { quartet } from "./fixtures/quartet";
import { perform } from "./perform";

const SECONDS = 4;

test("the kernel renders the opening of each fixture: sound in every part that plays, no sample that is not a number", () => {
  for (const score of [invention, blues, quartet]) {
    const performance = perform(score);
    const out = render(performance, { from: 0, to: SECONDS, stems: true });
    assert.equal(out.sampleRate, 48000);
    assert.equal(out.channels.length, 2);
    assert.ok(out.channels[0]!.length >= SECONDS * 48000, `${score.name}: ${out.channels[0]!.length} frames`);
    const peak = (channel: Float32Array) => channel.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    for (const channel of out.channels) {
      assert.ok(channel.every((v) => Number.isFinite(v)), `${score.name}: a sample is not a number`);
      assert.ok(peak(channel) > 0.01 && peak(channel) <= 1, `${score.name}: peak ${peak(channel)}`);
    }
    for (const part of performance.parts) {
      const plays = part.notes!.some((n) => n.t < SECONDS - 0.5);
      const stem = out.stems![part.id];
      assert.ok(stem, `${score.name}: no stem for ${part.id}`);
      if (plays) assert.ok(Math.max(...stem.channels.map(peak)) > 1e-4, `${score.name}: ${part.id} plays and its stem is silent`);
    }
  }
});
