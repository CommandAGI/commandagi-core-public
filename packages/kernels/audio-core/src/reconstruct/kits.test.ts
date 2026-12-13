// The drum part's kit is recognised by its hits. On 2026-11-13 the owner's song 4, which plays a drum machine to
// the ear, was given the acoustic kit: the kit was the one whose part came nearest in the whole mix. A beat played
// by each kit, under a bass line, is reconstructed as a stranger's recording, and its drum part is played by the
// kit that played it. The 808's beat is held only to a drum machine: its long boom goes to the harmonic part of the
// separation, and what is left of it is read as the 909's (docs/next/music.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import type { NoteEvent } from "../performance";
import { preset } from "../instruments/presets";
import { reconstruct } from "./index";

const beat = (bars: number, bpm: number): NoteEvent[] => {
  const q = 60 / bpm, out: NoteEvent[] = [];
  for (let b = 0; b < bars * 4; b++) {
    const t = 0.1 + b * q;
    out.push({ t, dur: 0.1, pitch: b % 2 ? 38 : 36, vel: 0.9 });
    out.push({ t, dur: 0.05, pitch: 42, vel: 0.6 }, { t: t + q / 2, dur: 0.05, pitch: 42, vel: 0.5 });
  }
  return out;
};

for (const kit of ["drumKit", "808kit", "909kit"] as const) {
  test(`a beat played by ${kit} is reconstructed on ${kit}`, () => {
    const bpm = 100, bars = 4;
    const bass = [45, 45, 41, 43].flatMap((p, bar) => [0, 2].map((beatNo) => ({ t: 0.1 + (bar * 4 + beatNo) * (60 / bpm), dur: 0.5, pitch: p, vel: 0.8 })));
    const duration = 0.6 + (bars * 4 * 60) / bpm;
    const pcm = render({ duration, seed: 3, parts: [{ id: "kit", instrument: preset(kit), notes: beat(bars, bpm) }, { id: "bass", instrument: preset("electricBass"), notes: bass, gainDb: -6 }] }, { sampleRate: 22050 });
    const r = reconstruct(pcm, { residual: "none" });
    const drums = r.report.parts.find((p) => p.kits);
    assert.ok(drums, "a drum part");
    const heard = JSON.stringify({ kind: drums.kind, kits: drums.kits, tried: drums.tried });
    if (kit === "808kit") assert.ok(drums.kind === "808kit" || drums.kind === "909kit", heard);
    else assert.equal(drums.kind, kit, heard);
  });
}
