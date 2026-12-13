// The drum machines (`drums` with `kit: "808"` or `"909"`): each circuit's pitches, decays and bursts, read back
// from the sound against the numbers of its table (fitted to recorded hits: scripts/music/tones.mts hits), and a
// pattern that plays on any kit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import type { NoteEvent } from "../performance";
import "./index";
import { drumNotes, type DrumsSpec } from "./drums";
import { MACHINE_PIECES } from "./drum-machine";
import { centroid, decayTime, finite, peakNear, rms, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const db = (ratio: number) => 20 * Math.log10(ratio);
const hit = (kit: "808" | "909", pitch: number, more: Partial<DrumsSpec> = {}, notes: Partial<NoteEvent>[] = [{}], seconds = 2.5) =>
  render(solo({ kind: "drums", kit, ...more }, notes.map((n) => ({ t: 0.05, dur: 0.1, pitch, vel: 0.9, ...n })), seconds)).channels[0]!;

const kick = (kit: "808" | "909") => MACHINE_PIECES[kit][36]!.tones![0]!;

test("a kick is a falling sine at its table's pitch and ring: the 808's long boom, the 909's deeper fall and a short one", () => {
  for (const [kit, bend] of [["808", 1.02], ["909", 1.3]] as const) {
    const { hz, seconds } = kick(kit);
    const x = hit(kit, 36);
    const found = peakNear(spectrum(x, at(0.15), 16384, 4), fs, hz, 150).hz;
    assert.ok(Math.abs(found / hz - 1) < 0.02, `${kit}: ${found.toFixed(1)} Hz`);
    // The first whole period from 5 ms after the stroke, against one at 0.3 s: rising zero crossings.
    const period = (from: number) => {
      const up: number[] = [];
      for (let i = at(from); up.length < 2; i++) if (x[i - 1]! <= 0 && x[i]! > 0) up.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!));
      return up[1]! - up[0]!;
    };
    const ratio = period(0.35) / period(0.055);
    assert.ok(ratio > bend, `${kit}: the first period is ${ratio.toFixed(2)} times as fast as the boom's`);
    // The boom's decay (−60 dB) is the circuit's, and `decay` scales it.
    const measured = decayTime(x, fs, hz, 0.2, Math.min(1.2, 0.2 + seconds));
    assert.ok(Math.abs(measured / seconds - 1) < 0.2, `${kit}: the boom falls 60 dB in ${measured.toFixed(2)} s (${seconds} s asked)`);
    const longer = decayTime(hit(kit, 36, { decay: 2 }), fs, hz, 0.2, Math.min(2.2, 0.2 + 2 * seconds));
    assert.ok(Math.abs(longer / measured - 2) < 0.4, `${kit}: decay 2 gives ${longer.toFixed(2)} s`);
  }
});

test("a snare is two head modes and noise; a clap is three bursts 10 ms apart and a tail", () => {
  const snare = hit("808", 38);
  const mags = spectrum(snare, at(0.06), 4096, 4);
  for (const { hz } of MACHINE_PIECES["808"][38]!.tones!) assert.ok(peakNear(mags, fs, hz, 60).amp > 4 * peakNear(mags, fs, hz * 1.3, 30).amp, `the 808 snare's mode at ${hz} Hz`);
  const high = (x: Float32Array) => {
    const m = spectrum(x, at(0.06), 4096, 1);
    let above = 0, all = 0;
    m.forEach((v, k) => {
      all += v * v;
      if ((k * fs) / (2 * m.length) > 2000) above += v * v;
    });
    return above / all;
  };
  assert.ok(high(snare) > 0.3, `the wires: ${(100 * high(snare)).toFixed(0)}% of the energy above 2 kHz`);
  for (const kit of ["808", "909"] as const) {
    const clap = hit(kit, 39);
    // The level each millisecond over the first 40: three rises before the tail.
    const ms = Array.from({ length: 40 }, (_, k) => rms(clap, at(0.05 + k * 0.001), at(0.05 + (k + 1) * 0.001)));
    let rises = 0;
    for (let k = 2; k < 40; k++) if (ms[k]! > 1.8 * ms[k - 2]! && ms[k]! > 0.2 * Math.max(...ms)) rises++, (k += 4);
    assert.ok(rises >= 3, `${kit}: ${rises} bursts in the first 40 ms`);
    assert.ok(rms(clap, at(0.15), at(0.2)) > 0.05 * Math.max(...ms), `${kit}: the clap has a tail`);
  }
});

test("hats and cymbals are six squares through band-passes: bright, a closed hat chokes an open one, and longer for a cymbal", () => {
  for (const kit of ["808", "909"] as const) {
    const closed = hit(kit, 42), open = hit(kit, 46), crash = hit(kit, 49, {}, [{}], 4);
    assert.ok(centroid(spectrum(closed, at(0.05), 2048, 1), fs) > 6000, `${kit}: the closed hat's centroid is ${centroid(spectrum(closed, at(0.05), 2048, 1), fs).toFixed(0)} Hz`);
    const tail = (x: Float32Array) => rms(x, at(0.35), at(0.45));
    assert.ok(tail(open) > 30 * tail(closed) && rms(crash, at(1.2), at(1.3)) > 10 * rms(open, at(1.2), at(1.3)) + 1e-9, `${kit}: closed, open and crash ring longer in turn`);
    const choked = hit(kit, 46, {}, [{}, { t: 0.2, pitch: 42 }]);
    assert.ok(db(rms(choked, at(0.3), at(0.4)) / rms(open, at(0.3), at(0.4))) < -20, `${kit}: a closed hat 150 ms after the open one stops it`);
    assert.ok(finite(crash));
  }
  const bell = spectrum(hit("808", 56), at(0.06), 8192, 4);
  for (const hz of MACHINE_PIECES["808"][56]!.metal!.hz) assert.ok(peakNear(bell, fs, hz, 30).amp > 3 * peakNear(bell, fs, hz * 1.17, 30).amp, `the 808 cowbell's square at ${hz} Hz`);
});

test("a pattern plays on every kit: each note of the acoustic kit that the machines have sounds on all three", () => {
  const notes = drumNotes("808");
  assert.deepEqual(notes, drumNotes("909"));
  for (const pitch of notes) {
    assert.ok(drumNotes().includes(pitch), `the acoustic kit has ${pitch} too`);
    for (const kit of ["acoustic", "808", "909"] as const) {
      const x = render(solo({ kind: "drums", kit }, [{ t: 0.05, dur: 0.1, pitch, vel: 0.9 }], 1)).channels[0]!;
      let peak = 0;
      for (const v of x) peak = Math.max(peak, Math.abs(v));
      assert.ok(peak > 0.01 && peak < 1, `${kit} ${pitch}: peak ${peak.toFixed(3)}`);
    }
  }
  const soft = rms(hit("808", 38, {}, [{ vel: 0.3 }])), hard = rms(hit("808", 38));
  assert.ok(db(hard / soft) > 6, `a harder stroke is louder: ${db(hard / soft).toFixed(1)} dB`);
});
