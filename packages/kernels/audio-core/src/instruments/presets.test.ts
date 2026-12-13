// A preset by name in a spec, and the presets that are a kind with fields of their own: the harpsichord (a
// string that every key plucks alike), the saxophone (measured; a reed on a cone is the wind kind's), and the
// cinematic palette (an 808 bass, a felt piano, a section of strings, a choir, a taiko).
import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import { pitchToHz, type InstrumentSpec, type NoteEvent } from "../performance";
import "./index";
import { presets, resolveInstrument } from "./presets";
import { centroid, cents, peakNear, rms, same, solo, spectrum } from "./measure";

const fs = 48000;
const at = (seconds: number) => Math.round(seconds * fs);
const one = (instrument: InstrumentSpec, note: Partial<NoteEvent> = {}, duration = 1.5) =>
  render(solo(instrument, [{ t: 0.05, dur: duration - 0.3, pitch: 60, vel: 0.7, ...note }], duration)).channels[0]!;
const db = (ratio: number) => 20 * Math.log10(ratio);

test("a spec that names a preset sounds the preset, and the spec's own fields replace the preset's", () => {
  const violin = one(presets.violin);
  same(one({ kind: "measured", preset: "violin" }), violin, "a kind and a preset");
  same(one({ preset: "violin" } as unknown as InstrumentSpec), violin, "a preset alone");
  // A field of the spec's own wins over the preset's: a piano whose decay times are a fifth of the measured ones is that piano.
  const short = resolveInstrument({ preset: "grandPiano", decay: 0.2 });
  assert.equal(short.decay, 0.2);
  assert.equal(short.kind, "measured");
  assert.equal(short.table, "grandPiano", "the preset's other fields stay");
  assert.equal("preset" in short, false, "the name is not a field the kind reads");
  same(one({ preset: "grandPiano", decay: 0.2 } as unknown as InstrumentSpec), one({ ...presets.grandPiano, decay: 0.2 }), "a preset with a field changed");
  assert.ok(rms(one(short), at(0.6), at(1)) < 0.25 * rms(one(presets.grandPiano), at(0.6), at(1)), "and the changed field is heard");
  // A spec with no preset is the spec.
  assert.deepEqual(resolveInstrument({ kind: "modal", modes: "bell" }), { kind: "modal", modes: "bell" });
});

test("a name that is no preset is refused by name with the list, in the kernel's render too", () => {
  const list = Object.keys(presets).join(", ");
  assert.throws(() => resolveInstrument({ preset: "theremin" }), new RegExp(`an instrument: "theremin" is not a preset \\(${list}\\)`));
  assert.throws(() => render(solo({ kind: "string", preset: "theremin" }, [{ t: 0, dur: 1, pitch: 60, vel: 0.7 }], 1)), /the part "solo"'s instrument: "theremin" is not a preset \(nylonGuitar, /);
  // A property of every object is not a preset.
  assert.throws(() => resolveInstrument({ preset: "constructor" }), /"constructor" is not a preset/);
  assert.throws(() => resolveInstrument({ kind: "string", preset: "marimba" }), /the preset marimba is a measured, not a string/);
  assert.throws(() => resolveInstrument({ decay: 2 }, "the track \"Keys\"'s instrument"), /the track "Keys"'s instrument names its kind or a preset \(nylonGuitar, /);
});

test("the harpsichord sounds its pitch within 3 cents from F1 to F6, and a key's strength changes nothing", () => {
  for (const pitch of [29, 41, 53, 60, 65, 77, 89]) {
    const x = one(presets.harpsichord, { pitch });
    const found = peakNear(spectrum(x, at(0.2), 32768, 2), fs, pitchToHz(pitch), 80).hz;
    assert.ok(Math.abs(cents(found, pitchToHz(pitch))) < 3, `pitch ${pitch}: ${cents(found, pitchToHz(pitch)).toFixed(2)} cents`);
  }
  // A quill plucks every note alike: a soft key and a hard key are the same samples. A guitar's are not.
  same(one(presets.harpsichord, { vel: 0.15 }), one(presets.harpsichord, { vel: 1 }), "a soft and a hard key");
  same(one(presets.harpsichord, { vel: 0.5, articulation: "accent" }), one(presets.harpsichord, { vel: 0.5 }), "an accent");
  const guitar = [0.15, 1].map((vel) => rms(one(presets.nylonGuitar, { vel }), at(0.1), at(0.6)));
  assert.ok(db(guitar[1]! / guitar[0]!) > 12, `a guitar's hard pluck is ${db(guitar[1]! / guitar[0]!).toFixed(1)} dB over its soft one`);
  // It is bright (a quill near the nut): its centroid is above a nylon guitar's at the same pitch.
  const bright = (spec: InstrumentSpec) => centroid(spectrum(one(spec, { vel: 1 }), at(0.1), 16384, 1), fs);
  assert.ok(bright(presets.harpsichord) > 1.3 * bright(presets.nylonGuitar), `${bright(presets.harpsichord).toFixed(0)} Hz against ${bright(presets.nylonGuitar).toFixed(0)} Hz`);
});

test("the harpsichord's damper stops the string when the key comes up; with the sustain control down it rings", () => {
  // A key held 0.3 s: 0.25 s after it comes up the string is 40 dB under what it is while a key is still held.
  const short = one(presets.harpsichord, { dur: 0.3 }, 1.5);
  const held = one(presets.harpsichord, { dur: 1.2 }, 1.5);
  const after = db(rms(short, at(0.6), at(0.8)) / rms(held, at(0.6), at(0.8)));
  assert.ok(after < -40, `${after.toFixed(1)} dB`);
  const pedal = render(solo(presets.harpsichord, [{ t: 0.05, dur: 0.3, pitch: 60, vel: 0.7 }], 1.5, { parts: [{ id: "solo", instrument: presets.harpsichord, notes: [{ t: 0.05, dur: 0.3, pitch: 60, vel: 0.7 }], controls: { sustain: [[0, 1]] } }] })).channels[0]!;
  assert.ok(db(rms(pedal, at(0.6), at(0.8)) / rms(held, at(0.6), at(0.8))) > -3, "the string rings on while the dampers are held off");
});

test("the saxophone sounds its note within 8 cents, soft and loud, over an alto's range; a reed on a cone sounds its even harmonics", () => {
  const pitchOf = (x: Float32Array, pitch: number) => cents(peakNear(spectrum(x, at(0.5), 16384, 2), fs, pitchToHz(pitch), 120).hz, pitchToHz(pitch));
  // Its own vibrato is taken off: the pitch is read over a third of a second.
  const sax = { ...presets.saxophone, vibrato: 0 };
  for (const pitch of [49, 56, 63, 70, 77, 80]) {
    for (const vel of [0.15, 0.55, 0.95]) {
      const off = pitchOf(one(sax, { pitch, vel, dur: 1.2 }), pitch);
      assert.ok(Math.abs(off) < 8, `pitch ${pitch} strength ${vel}: ${off.toFixed(1)} cents`);
    }
  }
  // The second harmonic against the first: a cone sounds it (within 15 dB), a cylinder does not (30 dB under or more).
  const second = (spec: InstrumentSpec, pitch: number) => {
    const mags = spectrum(one(spec, { pitch, dur: 1.2 }), at(0.5), 16384, 2);
    return db(peakNear(mags, fs, 2 * pitchToHz(pitch), 60).amp / peakNear(mags, fs, pitchToHz(pitch), 60).amp);
  };
  for (const pitch of [56, 63, 70]) {
    const cone = second({ kind: "wind", bore: "reed", cone: 0.36, noise: 0 }, pitch), cylinder = second({ kind: "wind", bore: "reed", noise: 0 }, pitch);
    assert.ok(cone > -15, `a cone at pitch ${pitch}: the second harmonic is ${cone.toFixed(1)} dB against the first`);
    assert.ok(cylinder < -30, `a cylinder at pitch ${pitch}: ${cylinder.toFixed(1)} dB`);
  }
  // The measured saxophone and clarinet say the same of the real ones, in the clarinet's low register.
  assert.ok(second(sax, 56) > second(presets.clarinet, 56) + 10, `the saxophone's second harmonic at pitch 56 is ${second(sax, 56).toFixed(1)} dB, the clarinet's ${second(presets.clarinet, 56).toFixed(1)} dB`);
  // More breath is louder and brighter, as on every wind.
  const [soft, loud] = [0.2, 0.95].map((vel) => {
    const x = one(sax, { pitch: 63, vel, dur: 1.2 });
    return { level: rms(x, at(0.5), at(1)), centroid: centroid(spectrum(x, at(0.5), 16384, 1), fs) };
  });
  assert.ok(loud!.level > 2.5 * soft!.level && loud!.centroid > 1.1 * soft!.centroid, `level ${soft!.level.toFixed(4)} → ${loud!.level.toFixed(4)}, centroid ${soft!.centroid.toFixed(0)} → ${loud!.centroid.toFixed(0)} Hz`);
});

test("the 808 bass settles on its note, slides to a legato note, and is driven; the felt piano is duller than the grand", () => {
  const bass = (notes: NoteEvent[]) => render(solo(presets["808bass"], notes, 2)).channels[0]!;
  const x = bass([{ t: 0.05, dur: 1.5, pitch: 36, vel: 1 }]);
  const off = cents(peakNear(spectrum(x, at(0.3), 32768, 2), fs, pitchToHz(36), 50).hz, pitchToHz(36));
  assert.ok(Math.abs(off) < 2, `on its note: ${off.toFixed(2)} cents`);
  const mags = spectrum(x, at(0.2), 16384, 2);
  const third = db(peakNear(mags, fs, 3 * pitchToHz(36), 30).amp / peakNear(mags, fs, pitchToHz(36), 30).amp);
  assert.ok(third > -30, `the soft clip's third harmonic: ${third.toFixed(1)} dB`);
  const slide = bass([{ t: 0.05, dur: 0.5, pitch: 36, vel: 1 }, { t: 0.55, dur: 1, pitch: 43, vel: 1, articulation: "legato" }]);
  const mid = peakNear(spectrum(slide, at(0.57), 2048, 16), fs, pitchToHz(39.5), 500).hz;
  const end = cents(peakNear(spectrum(slide, at(0.9), 16384, 4), fs, pitchToHz(43), 50).hz, pitchToHz(43));
  assert.ok(mid > pitchToHz(36.5) && mid < pitchToHz(42.5) && Math.abs(end) < 3, `in the slide ${mid.toFixed(1)} Hz, then ${end.toFixed(2)} cents from G2`);
  const bright = (name: "grandPiano" | "pianoFelt") => centroid(spectrum(one(presets[name], { vel: 0.9 }), at(0.1), 16384, 1), fs);
  assert.ok(bright("pianoFelt") < 0.7 * bright("grandPiano"), `felt ${bright("pianoFelt").toFixed(0)} Hz against ${bright("grandPiano").toFixed(0)} Hz`);
});

test("cinematic strings bite slowly and are wide; the choir's ah is open where its oo is closed; the taiko is low", () => {
  const level = (x: Float32Array, t: number) => rms(x, at(t), at(t + 0.05));
  const section = render(solo(presets.cinematicStrings, [{ t: 0.05, dur: 1.5, pitch: 67, vel: 0.8 }], 2));
  const violin = one(presets.violin, { pitch: 67, vel: 0.8 }, 2);
  const [l, r] = section.channels as [Float32Array, Float32Array];
  // The time from the stroke to within 3 dB of the level at 1 s.
  const speaks = (x: Float32Array) => {
    const held = level(x, 1);
    let t = 0.05;
    while (db(level(x, t) / held) < -3 && t < 1) t += 0.01;
    return t - 0.05;
  };
  assert.ok(speaks(l) > 2.5 * speaks(violin), `the section speaks in ${speaks(l).toFixed(2)} s, one violin in ${speaks(violin).toFixed(2)} s`);
  let lr = 0, ll = 0, rr = 0;
  for (let i = at(0.6); i < at(1.4); i++) {
    lr += l[i]! * r[i]!;
    ll += l[i]! * l[i]!;
    rr += r[i]! * r[i]!;
  }
  assert.ok(lr / Math.sqrt(ll * rr) < 0.9, `the desks are apart: correlation ${(lr / Math.sqrt(ll * rr)).toFixed(2)}`);
  const vowel = (name: "choirAah" | "choirOoh") => {
    const mags = spectrum(render(solo(presets[name], [{ t: 0.05, dur: 1.5, pitch: 55, vel: 0.8 }], 2)).channels[0]!, at(0.8), 16384, 1);
    const perBin = fs / (2 * mags.length);
    let band = 0, all = 0;
    mags.forEach((m, k) => {
      all += m * m;
      if (k * perBin > 600 && k * perBin < 1400) band += m * m;
    });
    return 10 * Math.log10(band / all);
  };
  assert.ok(vowel("choirAah") > vowel("choirOoh") + 6, `the share between 600 and 1400 Hz: ah ${vowel("choirAah").toFixed(1)} dB, oo ${vowel("choirOoh").toFixed(1)} dB`);
  const taiko = one(presets.taiko, { pitch: 36, vel: 1 }, 3);
  assert.ok(centroid(spectrum(taiko, at(0.1), 16384, 1), fs) < 400, `the taiko's centroid: ${centroid(spectrum(taiko, at(0.1), 16384, 1), fs).toFixed(0)} Hz`);
});
