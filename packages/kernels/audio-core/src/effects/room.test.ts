// The room, measured on its impulse responses. The direct sound: later and quieter in the far ear by what a
// spherical head gives, and 6 dB down for each doubling of distance. The reflections: at the times and from the
// sides their images say. The late field: decays at the room's RT60, and its level against the direct sound falls
// with distance as (critical distance / distance)².
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/room.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Placement, Room } from "../performance";
import { createRoom, earDelay, earGain, HEAD_RADIUS, SPEED_OF_SOUND } from "./index";
import { RATE, context, db, decayTime, finite, noise, octave, peak, rms, same, spectrum } from "./test-signals";

interface Response {
  /** The source's own output: direct sound and early reflections. */
  left: Float32Array;
  right: Float32Array;
  /** The shared late field alone. */
  lateLeft: Float32Array;
  lateRight: Float32Array;
}

/** The room's response to `input` (default: one unit sample) at a place, block by block as the renderer calls it. */
function respond(room: Room | undefined, place: Placement | undefined, seconds: number, input?: Float32Array, pan = 0): Response {
  const n = Math.round(seconds * RATE);
  const sound = createRoom(room, context());
  const source = sound.source(place, pan);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  if (input) {
    left.set(input.subarray(0, n));
    right.set(input.subarray(0, n));
  } else {
    left[0] = 1;
    right[0] = 1;
  }
  const lateLeft = new Float32Array(n);
  const lateRight = new Float32Array(n);
  for (let at = 0; at < n; at += 512) {
    const frames = Math.min(512, n - at);
    source.process(left.subarray(at, at + frames), right.subarray(at, at + frames), frames);
    sound.late(lateLeft.subarray(at, at + frames), lateRight.subarray(at, at + frames), frames);
  }
  return { left, right, lateLeft, lateRight };
}

const energy = (x: ArrayLike<number>, from = 0, to = x.length) => rms(x, from, to) ** 2 * (to - from);
const argmax = (x: Float32Array, from = 0, to = x.length) => {
  let best = from;
  for (let i = from; i < to; i++) if (Math.abs(x[i]!) > Math.abs(x[best]!)) best = i;
  return best;
};

// Large and dead, so the direct sound stands alone for its first milliseconds.
const BIG: Room = { size: [30, 40, 20], rt60: { low: 0.5, mid: 0.5, high: 0.5 } };
const HALL: Room = { size: [8, 10, 3], rt60: { low: 0.9, mid: 0.7, high: 0.45 } };

test("a source at +90° is earlier in the right ear by (a/c)(1 + π/2) and louder by the head shadow's gains", () => {
  const distance = 2;
  const r = respond(BIG, { azimuth: 90, distance }, 0.05);
  const arrival = Math.round((distance / SPEED_OF_SOUND) * RATE);
  const first = argmax(r.right, 0, arrival + 200);
  assert.ok(Math.abs(first - arrival) <= 1, `the right ear hears it at ${first}, the path is ${arrival} frames`);
  const itd = (argmax(r.left, 0, arrival + 200) - first) / RATE;
  const model = (HEAD_RADIUS / SPEED_OF_SOUND) * (1 + Math.PI / 2);
  assert.ok(Math.abs(model - 656e-6) < 1e-6);
  assert.ok(Math.abs(itd - model) <= 1 / RATE, `ITD ${(itd * 1e6).toFixed(0)} µs, the model gives ${(model * 1e6).toFixed(0)} µs`);
  // The first 3 ms hold only the direct sound (the floor's reflection is 1.1 m longer).
  const span = (x: Float32Array) => spectrum(x.subarray(arrival - 8, arrival + 136), 1024);
  const left = span(r.left);
  const right = span(r.right);
  for (const hz of [750, 1500, 3000, 6000]) {
    const bin = Math.round((hz * 1024) / RATE);
    const measured = db(right[bin]! / left[bin]!);
    const want = db(earGain(0, hz) / earGain(Math.PI, hz));
    assert.ok(Math.abs(measured - want) < 0.6, `ILD at ${hz} Hz: ${measured.toFixed(2)} dB, the model gives ${want.toFixed(2)} dB`);
  }
  assert.ok(db(right[128]! / left[128]!) > 14, "at 6 kHz the near ear is more than 14 dB louder");
  assert.ok(Math.abs(db(right[0]! / left[0]!)) < 0.1, "at 0 Hz the head casts no shadow");
  assert.equal(earDelay(0), 0);
});

test("a source in front reaches both ears alike; one on the left is the mirror of one on the right", () => {
  const front = respond(BIG, { azimuth: 0, distance: 3 }, 0.3);
  for (let i = 0; i < front.left.length; i++) assert.ok(Math.abs(front.left[i]! - front.right[i]!) < 1e-6, `frame ${i}`);
  const a = respond(BIG, { azimuth: 40, distance: 3 }, 0.3);
  const b = respond(BIG, { azimuth: -40, distance: 3 }, 0.3);
  for (let i = 0; i < a.left.length; i++) assert.ok(Math.abs(a.left[i]! - b.right[i]!) < 1e-6 && Math.abs(a.right[i]! - b.left[i]!) < 1e-6, `frame ${i}`);
});

test("the direct sound falls 6 dB for each doubling of distance, and the air takes highs off a far source", () => {
  const direct = (distance: number) => {
    const r = respond(BIG, { azimuth: 0, distance }, 0.1);
    const arrival = Math.round((distance / SPEED_OF_SOUND) * RATE);
    // 40 frames: at 8 m the floor's reflection is 49 frames behind the direct sound.
    return spectrum(r.left.subarray(arrival - 8, arrival + 40), 512);
  };
  const [one, two, eight] = [direct(1), direct(2), direct(8)];
  assert.ok(Math.abs(db(two[0]! / one[0]!) + 6.02) < 0.05, `1 m to 2 m: ${db(two[0]! / one[0]!).toFixed(2)} dB`);
  assert.ok(Math.abs(db(eight[0]! / one[0]!) + 18.06) < 0.05, `1 m to 8 m: ${db(eight[0]! / one[0]!).toFixed(2)} dB`);
  // 8 kHz over 7 m more of air: about 0.1 dB a metre.
  const bin = Math.round((8000 * 512) / RATE);
  const air = db(eight[bin]! / one[bin]!) + 18.06;
  assert.ok(air < -0.4 && air > -1.2, `7 m of air takes ${(-air).toFixed(2)} dB off 8 kHz`);
});

test("the walls' reflections arrive when and where their images say", () => {
  // Narrow and long: the side walls' two images are alone at their time.
  const room: Room = { size: [6, 20, 10], rt60: { low: 0.6, mid: 0.6, high: 0.6 } };
  const r = respond(room, { azimuth: 0, distance: 2 }, 0.1);
  // The floor: the listener and the source are 1.2 m up and 2 m apart, so the image is √(2² + 2.4²) m away.
  const floor = Math.round((Math.hypot(2, 2.4) / SPEED_OF_SOUND) * RATE + earDelay(Math.PI / 2) * RATE);
  assert.equal(argmax(r.left, floor - 20, floor + 20), floor);
  // The side walls: images 6 m to each side of a source 2 m ahead.
  const metres = Math.hypot(6, 2);
  const near = Math.acos(6 / metres);
  const far = Math.PI - near;
  const at = (angle: number) => Math.round((metres / SPEED_OF_SOUND) * RATE + earDelay(angle) * RATE);
  assert.equal(at(far) - at(near), 27);
  for (const ear of [r.left, r.right]) {
    assert.equal(argmax(ear, at(near) - 10, at(near) + 10), at(near), "the near wall's image comes first");
    assert.equal(argmax(ear, at(far) - 10, at(far) + 10), at(far), "the far wall's image comes about 0.56 ms later");
    const ratio = db(Math.abs(ear[at(near)]!) / Math.abs(ear[at(far)]!));
    const want = db(earGain(near, 2000) / earGain(far, 2000));
    assert.ok(Math.abs(ratio - want) < 1, `the near wall's image is ${ratio.toFixed(1)} dB louder in this ear, the head gives ${want.toFixed(1)} dB`);
  }
  // A reflection is quieter than the direct sound by its path and by the wall.
  const direct = Math.abs(r.left[argmax(r.left, 0, 400)]!);
  assert.ok(Math.abs(r.left[floor]!) < direct * (2 / Math.hypot(2, 2.4)));
});

test("the late field decays at the room's RT60 in each band", () => {
  const r = respond(HALL, { azimuth: 20, distance: 3 }, 2.2);
  for (const [hz, want] of [[125, 0.9], [1000, 0.7], [8000, 0.45]] as const) {
    const got = decayTime(octave(r.lateLeft, hz), octave(r.lateRight, hz));
    assert.ok(Math.abs(got / want - 1) < 0.1, `RT60 at ${hz} Hz: ${got.toFixed(3)} s, asked ${want} s`);
  }
});

test("a far source has a lower direct-to-reverberant ratio than a near one, by the square of the distance", () => {
  const criticalDistance = 0.057 * Math.sqrt((8 * 10 * 3) / 0.7);
  // Energy between 500 Hz and 2 kHz (the band the critical distance's RT60 is of), by Parseval.
  const band = (x: Float32Array) => {
    const size = 2 ** Math.ceil(Math.log2(x.length));
    const bins = spectrum(x, size);
    let sum = 0;
    for (let k = Math.ceil((500 * size) / RATE); k <= (2000 * size) / RATE; k++) sum += bins[k]! ** 2;
    return (2 * sum) / size;
  };
  const ratio = (distance: number) => {
    const r = respond(HALL, { azimuth: 0, distance }, 2.5);
    const arrival = Math.round((distance / SPEED_OF_SOUND) * RATE);
    return 10 * Math.log10(band(r.left.subarray(arrival - 8, arrival + 56)) / band(r.lateLeft));
  };
  const near = ratio(1);
  const far = ratio(4);
  assert.ok(Math.abs(near - far - 12.04) < 0.5, `1 m: ${near.toFixed(1)} dB, 4 m: ${far.toFixed(1)} dB`);
  // At the critical distance the two are equal (the head shadow at the front takes 1 dB off the direct sound).
  const at = ratio(criticalDistance);
  assert.ok(Math.abs(at + 1) < 2, `at the critical distance (${criticalDistance.toFixed(2)} m): ${at.toFixed(1)} dB`);
  // `level` scales what the room adds, and not the direct sound.
  const quiet = respond({ ...HALL, level: 0.5 }, { azimuth: 0, distance: 2 }, 1);
  const full = respond(HALL, { azimuth: 0, distance: 2 }, 1);
  assert.ok(Math.abs(db(rms(quiet.lateLeft) / rms(full.lateLeft)) + 6.02) < 0.01);
  assert.equal(peak(quiet.left, 0, 400), peak(full.left, 0, 400));
});

test("the late field's two channels are not copies: their correlation is near zero", () => {
  const r = respond(HALL, { azimuth: 0, distance: 3 }, 1.5);
  let lr = 0;
  for (let i = 0; i < r.lateLeft.length; i++) lr += r.lateLeft[i]! * r.lateRight[i]!;
  const correlation = lr / Math.sqrt(energy(r.lateLeft) * energy(r.lateRight));
  assert.ok(Math.abs(correlation) < 0.15, `correlation ${correlation.toFixed(3)}`);
});

test("a source with a width puts its left channel to the left of its right channel", () => {
  const n = RATE / 2;
  const sound = createRoom(BIG, context());
  const wide = sound.source({ azimuth: 0, distance: 3, width: 60 }, 0);
  const left = noise(0.5, 0.5, 21);
  const right = new Float32Array(n);
  wide.process(left, right, n);
  // Only the left channel sounded: it is at −30°, so the left ear is louder.
  assert.ok(db(rms(left) / rms(right)) > 6, `the left ear is ${db(rms(left) / rms(right)).toFixed(1)} dB louder`);
  // The same sound in both channels: a width makes the two ears less alike. The level stays within 2.5 dB (the
  // head's near side adds highs to a point 30° off the front).
  const likeness = (r: Response) => {
    let lr = 0;
    for (let i = 0; i < r.left.length; i++) lr += r.left[i]! * r.right[i]!;
    return lr / Math.sqrt(energy(r.left) * energy(r.right));
  };
  const narrow = respond(BIG, { azimuth: 0, distance: 3 }, 0.5, noise(0.5, 0.5, 21));
  const both = respond(BIG, { azimuth: 0, distance: 3, width: 60 }, 0.5, noise(0.5, 0.5, 21));
  assert.ok(likeness(narrow) > 0.99 && likeness(both) < 0.5, `the ears' correlation: ${likeness(narrow).toFixed(2)} narrow, ${likeness(both).toFixed(2)} wide`);
  assert.ok(Math.abs(db(rms(both.left) / rms(narrow.left))) < 2.5);
});

test("with no room, or with no place, a source is equal-power pan and the room adds nothing for it", () => {
  const x = noise(0.1, 0.5, 2);
  const centre = respond(undefined, { azimuth: 30, distance: 2 }, 0.1, x);
  assert.ok(same(centre.left, x) && same(centre.right, x), "pan 0 passes both channels");
  assert.equal(peak(centre.lateLeft), 0);
  const right = respond(undefined, undefined, 0.1, x, 1);
  assert.ok(peak(right.left) < 1e-12);
  assert.ok(Math.abs(db(rms(right.right) / rms(x)) - 3.01) < 0.01);
  const half = respond(undefined, undefined, 0.1, x, 0.5);
  assert.ok(Math.abs(rms(half.left) ** 2 + rms(half.right) ** 2 - 2 * rms(x) ** 2) < 1e-6, "the power is the same at every pan");
  const unplaced = respond(HALL, undefined, 0.1, x, -1);
  assert.ok(peak(unplaced.right) < 1e-12 && peak(unplaced.lateLeft) === 0);
  assert.equal(createRoom(undefined, context()).tail, 0);
  assert.ok(createRoom(HALL, context()).tail > 0.9);
});

test("the same input gives the same samples twice; silence, full scale and a DC step give no NaN", () => {
  const x = noise(0.5, 0.5, 9);
  const a = respond(HALL, { azimuth: -35, distance: 4, width: 20 }, 0.5, x);
  const b = respond(HALL, { azimuth: -35, distance: 4, width: 20 }, 0.5, x);
  assert.ok(same(a.left, b.left) && same(a.right, b.right) && same(a.lateLeft, b.lateLeft) && same(a.lateRight, b.lateRight));
  const step = new Float32Array(RATE / 2);
  step.fill(1, 1000);
  for (const input of [new Float32Array(RATE / 2), new Float32Array(RATE / 2).fill(1), step]) {
    const r = respond(HALL, { azimuth: 170, distance: 0.1, width: 90 }, 0.5, input);
    assert.ok(finite(r.left, r.right, r.lateLeft, r.lateRight));
  }
});
