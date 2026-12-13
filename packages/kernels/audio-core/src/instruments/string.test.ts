import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type NoteEvent } from "../performance";
import "./index";
import type { StringSpec } from "./string";
import { attackRatio, centroid, cents, decayTime, finite, largestStep, peakNear, rms, same, solo, spectrum, strongestStray } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const one = (spec: StringSpec, note: Partial<NoteEvent>, duration = 1.5) =>
  render(solo(spec, [{ t: 0.05, dur: duration - 0.3, pitch: 60, vel: 0.7, ...note }], duration)).channels[0]!;

test("a plucked and a struck string sound their pitch within 1 cent from E1 to E7, with a stiff string too", () => {
  for (const excitation of ["pluck", "strike"] as const) {
    for (const inharmonicity of [0, 0.0004]) {
      for (const pitch of [28, 40, 52, 64, 76, 88, 100]) {
        const x = one({ kind: "string", excitation, inharmonicity, decay: 3 }, { pitch });
        const found = peakNear(spectrum(x, at(0.2), 32768, 2), fs, pitchToHz(pitch), 80).hz;
        assert.ok(Math.abs(cents(found, pitchToHz(pitch))) < 1, `${excitation} B=${inharmonicity} pitch ${pitch}: ${cents(found, pitchToHz(pitch)).toFixed(2)} cents`);
      }
    }
  }
});

test("a stiff string's partials 2 to 8 are within 3 cents of n·f0·sqrt(1 + B·n²), and far from the harmonics", () => {
  for (const B of [0.0004, 0.002]) {
    for (const pitch of [36, 48, 60]) {
      const x = one({ kind: "string", excitation: "strike", inharmonicity: B, decay: 6, decayHigh: 3, hammer: { hardness: 1 } }, { pitch, vel: 1 });
      const mags = spectrum(x, at(0.1), 32768, 2);
      const f0 = pitchToHz(pitch) / Math.sqrt(1 + B);
      for (let n = 2; n <= 8; n++) {
        const law = n * f0 * Math.sqrt(1 + B * n * n);
        const found = peakNear(mags, fs, law, 30).hz;
        assert.ok(Math.abs(cents(found, law)) < 3, `B=${B} pitch ${pitch} partial ${n}: ${cents(found, law).toFixed(2)} cents from the law`);
      }
      const eighth = 8 * f0 * Math.sqrt(1 + B * 64);
      assert.ok(cents(eighth, 8 * pitchToHz(pitch)) > 20, "the law differs from a harmonic series by more than the tolerance");
    }
  }
});

test("the fundamental falls 60 dB in the seconds the spec gives, at pitch 60 and by the tracking an octave up", () => {
  for (const [decay, pitch, expected] of [[2, 60, 2], [4, 60, 4], [2, 72, 1.5], [1, 84, 0.5625]] as const) {
    const x = one({ kind: "string", decay, decayTracking: 0.75, decayHigh: 0.3 }, { pitch, dur: 3 }, 3);
    const measured = decayTime(x, fs, pitchToHz(pitch), 0.3, Math.min(2.5, 0.3 + expected * 0.6));
    assert.ok(Math.abs(measured / expected - 1) < 0.05, `decay ${decay} at pitch ${pitch}: ${measured.toFixed(3)} s, expected ${expected}`);
  }
});

test("high partials die sooner than the fundamental, by the decay the spec gives near 6 kHz", () => {
  const x = one({ kind: "string", decay: 4, decayHigh: 0.4, brightness: 1 }, { pitch: 57, vel: 1, dur: 2 }, 2.2);
  const high = decayTime(x, fs, 220 * 27, 0.1, 0.4);
  assert.ok(Math.abs(high / 0.4 - 1) < 0.15, `partial 27 (5940 Hz): ${high.toFixed(3)} s`);
});

test("a harder pluck, a harder hammer blow and a heavier bow stroke are brighter, not only louder", () => {
  for (const spec of [
    { kind: "string", excitation: "pluck" },
    { kind: "string", excitation: "strike", strings: 3 },
    { kind: "string", excitation: "bow", bow: { noise: 0 } },
  ] as StringSpec[]) {
    const brightness = [0.2, 0.5, 0.9].map((vel) => {
      const x = one(spec, { vel, pitch: 57 });
      return { centroid: centroid(spectrum(x, at(0.3), 16384, 1), fs), level: rms(x, at(0.3), at(0.6)) };
    });
    // The bow's tone changes by regime between soft strokes: it must rise at each step, and by a third over the range.
    const margin = spec.excitation === "bow" ? 1 : 1.1;
    assert.ok(brightness[2]!.centroid > 1.3 * brightness[0]!.centroid);
    assert.ok(brightness[0]!.centroid * margin < brightness[1]!.centroid && brightness[1]!.centroid * margin < brightness[2]!.centroid, `${spec.excitation} centroids ${brightness.map((b) => b.centroid.toFixed(0))}`);
    assert.ok(brightness[0]!.level < brightness[1]!.level && brightness[1]!.level < brightness[2]!.level, `${spec.excitation} levels`);
  }
});

test("two equal notes are not copies, and the same performance is the same samples", () => {
  const notes = [{ t: 0, dur: 0.4, pitch: 64, vel: 0.7 }, { t: 0.5, dur: 0.4, pitch: 64, vel: 0.7 }];
  for (const excitation of ["pluck", "strike", "bow"] as const) {
    const performance = solo({ kind: "string", excitation, strings: excitation === "strike" ? 3 : 1, release: 0.03 }, notes, 1);
    const a = render(performance).channels[0]!;
    const b = render(performance).channels[0]!;
    same(a, b);
    let differ = 0;
    for (let i = 0; i < at(0.4); i++) differ += (a[i]! - a[i + at(0.5)]!) ** 2;
    const relative = Math.sqrt(differ / at(0.4)) / rms(a, 0, at(0.4));
    assert.ok(relative > 0.02, `${excitation}: the second note differs from the first by ${relative.toFixed(4)} of its level`);
    assert.throws(() => same(render({ ...performance, seed: 8 }).channels[0], a), "another seed gives other samples");
  }
});

test("a legato note joins without a second attack; the same note detached has one", () => {
  for (const excitation of ["pluck", "bow"] as const) {
    const pair = (articulation: NoteEvent["articulation"]) =>
      render(solo({ kind: "string", excitation }, [{ t: 0, dur: 0.5, pitch: 62, vel: 0.7 }, { t: 0.5, dur: 0.5, pitch: 65, vel: 0.7, articulation }], 1.2)).channels[0]!;
    const joined = pair("legato");
    const detached = pair("normal");
    const second = peakNear(spectrum(joined, at(0.7), 8192, 2), fs, pitchToHz(65), 80).hz;
    assert.ok(Math.abs(cents(second, pitchToHz(65))) < 10, `${excitation}: the joined note sounds its pitch (${cents(second, pitchToHz(65)).toFixed(1)} cents)`);
    if (excitation === "pluck") {
      assert.ok(attackRatio(joined, fs, 0.5) < 1.6, `joined ${attackRatio(joined, fs, 0.5).toFixed(2)}`);
      assert.ok(attackRatio(detached, fs, 0.5) > 3, `detached ${attackRatio(detached, fs, 0.5).toFixed(2)}`);
    } else {
      // A detached bow stroke stops and starts: the level dips between the notes. A joined one keeps the string moving.
      const dip = (x: Float32Array) => {
        let least = Infinity;
        for (let t = 0.48; t < 0.62; t += 0.01) least = Math.min(least, rms(x, at(t), at(t + 0.01)));
        return least / rms(x, at(0.3), at(0.45));
      };
      assert.ok(dip(joined) > 0.85, `joined dip ${dip(joined).toFixed(2)}`);
      assert.ok(dip(detached) < 0.6, `detached dip ${dip(detached).toFixed(2)}`);
    }
  }
});

test("a bowed string sounds its pitch within 10 cents from G2 to A6, and a bend moves it by the cents asked", () => {
  for (const pitch of [43, 55, 69, 81, 93]) {
    for (const vel of [0.3, 0.8]) {
      const x = one({ kind: "string", excitation: "bow" }, { pitch, vel });
      const found = peakNear(spectrum(x, at(0.5), 32768, 2), fs, pitchToHz(pitch), 80).hz;
      assert.ok(Math.abs(cents(found, pitchToHz(pitch))) < 10, `pitch ${pitch} vel ${vel}: ${cents(found, pitchToHz(pitch)).toFixed(1)} cents`);
    }
  }
  for (const excitation of ["pluck", "bow"] as const) {
    const x = one({ kind: "string", excitation }, { pitch: 64, pitchCurve: [[0.2, 0], [0.4, 100]] }, 2);
    const found = peakNear(spectrum(x, at(0.6), 32768, 2), fs, pitchToHz(65), 80).hz;
    assert.ok(Math.abs(cents(found, pitchToHz(65))) < (excitation === "bow" ? 10 : 2), `${excitation} bent a semitone: ${cents(found, pitchToHz(65)).toFixed(1)} cents`);
  }
});

test("a swell raises a bowed note's level, more bow pressure brightens it, and a vibrato moves its pitch", () => {
  const swell = one({ kind: "string", excitation: "bow" }, { pitch: 67, ampCurve: [[0, 0.3], [1.5, 1]] }, 2);
  assert.ok(rms(swell, at(1.3), at(1.6)) > 1.8 * rms(swell, at(0.3), at(0.5)));
  const pressed = one({ kind: "string", excitation: "bow", bow: { noise: 0 } }, { pitch: 67, timbreCurve: [[0.3, 0.1], [1.4, 1]] }, 2);
  const early = centroid(spectrum(pressed, at(0.25), 8192, 1), fs), late = centroid(spectrum(pressed, at(1.4), 8192, 1), fs);
  assert.ok(late > early * 1.3, `centroid ${early.toFixed(0)} → ${late.toFixed(0)}`);
  const vibrato: [number, number][] = [];
  for (let t = 0; t <= 1.6; t += 0.01) vibrato.push([t, 40 * Math.sin(2 * Math.PI * 5 * t)]);
  const x = one({ kind: "string", excitation: "bow" }, { pitch: 67, pitchCurve: vibrato }, 2);
  const up = peakNear(spectrum(x, at(1.1) - 1024, 2048, 8), fs, pitchToHz(67), 100).hz;
  const down = peakNear(spectrum(x, at(1.2) - 1024, 2048, 8), fs, pitchToHz(67), 100).hz;
  assert.ok(cents(up, down) > 60, `vibrato swings ${cents(up, down).toFixed(1)} cents between its crest and its trough`);
});

test("a pizzicato on a bowed string is a pluck that dies fast; a tremolo is many strokes; a muted pluck is short and dull", () => {
  const bowed = { kind: "string", excitation: "bow" } as StringSpec;
  const pizzicato = one(bowed, { pitch: 62, articulation: "pizzicato" }, 2);
  assert.ok(rms(pizzicato, at(0.05), at(0.1)) > 6 * rms(pizzicato, at(0.6), at(0.65)));
  const tremolo = one(bowed, { pitch: 62, articulation: "tremolo" }, 2);
  const held = one(bowed, { pitch: 62 }, 2);
  const dips = (x: Float32Array) => {
    let n = 0, low = false;
    const whole = rms(x, at(0.4), at(1.4));
    for (let t = 0.4; t < 1.4; t += 0.004) {
      const now = rms(x, at(t), at(t + 0.008)) < 0.75 * whole;
      if (now && !low) n++;
      low = now;
    }
    return n;
  };
  assert.ok(dips(tremolo) >= 8 && dips(held) === 0, `tremolo dips ${dips(tremolo)}, held ${dips(held)}`);
  const open = one({ kind: "string" }, { pitch: 52 });
  const muted = one({ kind: "string" }, { pitch: 52, articulation: "muted" });
  assert.ok(rms(muted, at(0.5), at(0.6)) < 0.2 * rms(open, at(0.5), at(0.6)));
  assert.ok(centroid(spectrum(muted, at(0.06), 4096, 1), fs) < centroid(spectrum(open, at(0.06), 4096, 1), fs));
});

test("the sustain control holds a struck string after its note ends; without it the damper stops the string", () => {
  const spec = { kind: "string", excitation: "strike", strings: "piano", decay: 8 } as StringSpec;
  const notes = [{ t: 0, dur: 0.2, pitch: 60, vel: 0.8 }];
  const damped = render(solo(spec, notes, 1.5)).channels[0]!;
  const held = render({ duration: 1.5, seed: 7, parts: [{ id: "solo", instrument: spec, notes, controls: { sustain: [[0, 1], [1, 1], [1.001, 0]] } }] }).channels[0]!;
  assert.ok(rms(held, at(0.8), at(0.9)) > 20 * rms(damped, at(0.8), at(0.9)));
  assert.ok(rms(held, at(1.4), at(1.5)) < 0.05 * rms(held, at(0.8), at(0.9)), "the pedal's release damps it");
});

test("three strings of one note beat against each other; one string does not", () => {
  const wobble = (strings: number) => {
    const x = one({ kind: "string", excitation: "strike", strings, detune: 4, decay: 20, decayHigh: 20 }, { pitch: 69, dur: 3 }, 3.2);
    const levels: number[] = [];
    for (let t = 0.3; t < 2.8; t += 0.05) levels.push(peakNear(spectrum(x, at(t), 4096, 1), fs, 440, 80).amp);
    let most = 0;
    for (let i = 1; i < levels.length; i++) most = Math.max(most, levels[i]! / levels[i - 1]!);
    return most;
  };
  assert.ok(wobble(1) < 1.02, `one string only decays (${wobble(1).toFixed(3)})`);
  assert.ok(wobble(3) > 1.05, `three strings rise again between beats (${wobble(3).toFixed(3)})`);
});

test("no sample is NaN, a damped note ends without a click, and a high note holds nothing below -60 dB that is not a partial", () => {
  for (const excitation of ["pluck", "strike", "bow"] as const) {
    const out = render(solo({ kind: "string", excitation }, [{ t: 0, dur: 0.15, pitch: 45, vel: 1, articulation: "staccato" }, { t: 0.3, dur: 0.1, pitch: 96, vel: 1 }], 0.6));
    const x = out.channels[0]!;
    assert.ok(finite(x) && finite(out.channels[1]!));
    // A pluck's own wave has steps. A click is a step at a note's end that is well above any the note had while it sounded.
    assert.ok(largestStep(x, at(0.15), at(0.29)) <= 1.25 * largestStep(x, at(0.05), at(0.15)), `${excitation}: a step at the first note's end ${largestStep(x, at(0.15), at(0.29)).toFixed(4)} against ${largestStep(x, at(0.05), at(0.15)).toFixed(4)} while it sounded`);
    assert.ok(largestStep(x, at(0.4)) <= 1.25 * largestStep(x, at(0.33), at(0.4)), `${excitation}: a step at the second note's end ${largestStep(x, at(0.4)).toFixed(4)}`);
    assert.ok(largestStep(x, x.length - at(0.02)) < 1e-4, `${excitation}: the last 20 ms hold no step`);
    assert.ok(Math.abs(x[x.length - 1]!) < 1e-4, `${excitation}: the render ends in silence`);
  }
  for (const excitation of ["pluck", "strike"] as const) {
    const x = one({ kind: "string", excitation, brightness: 1, noise: 0, decay: 6, decayHigh: 6 }, { pitch: 98, vel: 1 }, 1);
    const stray = strongestStray(spectrum(x, at(0.1), 16384, 1), fs, pitchToHz(98), 60);
    assert.ok(stray < -60, `${excitation}: strongest stray component ${stray.toFixed(1)} dB`);
  }
  const bowed = one({ kind: "string", excitation: "bow", bow: { noise: 0 } }, { pitch: 93, vel: 1 }, 1);
  const stray = strongestStray(spectrum(bowed, at(0.4), 16384, 1), fs, pitchToHz(93) * 2 ** (peakOffset(bowed) / 1200), 80);
  assert.ok(stray < -40, `bow: strongest stray component ${stray.toFixed(1)} dB`);
});

function peakOffset(x: Float32Array): number {
  return cents(peakNear(spectrum(x, at(0.4), 32768, 2), fs, pitchToHz(93), 80).hz, pitchToHz(93));
}
