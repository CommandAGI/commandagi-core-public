// The skin has two halves and each is anchored OUTSIDE this file.
//
// The BAKE is anchored on its own bytes: a pinned SHA-256 plus the PNG header decoded from the committed
// file. Nothing here re-derives the image from the code that wrote it — the point of the pin is that a
// re-bake, a re-encode or a lossy pass has to show up as a diff in this test rather than as a quiet
// change to every body's skin.
//
// The TONE is anchored on a number computed before this module existed. `docs/records/findings/
// 2026-08-26-every-published-human-glb-has-the-untoned-skin-bake.md` predicted the per-channel ratio a
// SURVIVING tone multiply would produce between the two library bodies at opposite ends of the race
// axis — 1.92 / 2.45 / 2.88 — and then measured 0.9998 / 0.9997 / 0.9996 on the bytes R2 was serving,
// which is how the dropped MULTIPLY node was found. Those three predicted ratios are a statement about
// `gen_one.py`'s arithmetic made independently of this port, so reproducing them is a real check on the
// port and not a restatement of it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  RACE_SKIN_TONES,
  SKIN_BAKE_FILE,
  SKIN_BAKE_SHA256,
  SKIN_BAKE_SIZE,
  skinTone,
} from "./skin";

const bakeBytes = (): Buffer => readFileSync(new URL(`./data/${SKIN_BAKE_FILE}`, import.meta.url));

test("the committed bake is the pinned bytes", () => {
  const png = bakeBytes();
  assert.equal(createHash("sha256").update(png).digest("hex"), SKIN_BAKE_SHA256);
});

test("the committed bake is a 1024x1024 8-bit RGB PNG", () => {
  const png = bakeBytes();
  // PNG signature, then the IHDR chunk: width, height, bit depth, colour type.
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(png.readUInt32BE(16), SKIN_BAKE_SIZE);
  assert.equal(png.readUInt32BE(20), SKIN_BAKE_SIZE);
  assert.equal(png.readUInt8(24), 8, "bit depth");
  // Colour type 2 = truecolour, no alpha. An alpha channel here would be a third of the file carrying
  // nothing, and glTF would read it as transparency on a body that is not transparent.
  assert.equal(png.readUInt8(25), 2, "colour type");
});

test("the caucasian/african tone ratio is the 1.92 / 2.45 / 2.88 the finding predicted", () => {
  const c = skinTone({ african: 0, asian: 0, caucasian: 1 });
  const a = skinTone({ african: 1, asian: 0, caucasian: 0 });
  const ratio = [c[0] / a[0], c[1] / a[1], c[2] / a[2]];
  assert.ok(Math.abs(ratio[0]! - 1.92) < 0.01, `R ratio ${ratio[0]}`);
  assert.ok(Math.abs(ratio[1]! - 2.45) < 0.01, `G ratio ${ratio[1]}`);
  assert.ok(Math.abs(ratio[2]! - 2.88) < 0.01, `B ratio ${ratio[2]}`);
  // And the size of the signal the measurement was looking for: 92% to 188%. A tone that survived export
  // could not have been mistaken for noise, which is what made the ~1.00 measurement conclusive.
  assert.ok(ratio[0]! - 1 > 0.9 && ratio[2]! - 1 > 1.8);
});

test("an all-zero mix is fully caucasian, not an error", () => {
  // `raceFactors` throws here, deliberately — a body has to be somewhere on the simplex. `skin_tone` did
  // not: it computed caucasian as max(0, 1 - african - asian), so the zero mix resolved to caucasian, and
  // the twelve published bodies were toned by that rule. Diverging would silently re-tone them.
  assert.deepEqual(skinTone({ african: 0, asian: 0, caucasian: 0 }), [1.0, 0.98, 0.95]);
});

test("the asian corner's out-of-range red is clamped to 1, not carried into baseColorFactor", () => {
  assert.equal(RACE_SKIN_TONES.asian[0], 1.02);
  assert.deepEqual(skinTone({ african: 0, asian: 1, caucasian: 0 }), [1.0, 0.9, 0.78]);
});

test("the tone is linear in the mix, and unnormalised weights are NOT renormalised", () => {
  const half = skinTone({ african: 0.5, asian: 0, caucasian: 0.5 });
  for (let i = 0; i < 3; i++) {
    const expected = 0.5 * RACE_SKIN_TONES.caucasian[i]! + 0.5 * RACE_SKIN_TONES.african[i]!;
    assert.ok(Math.abs(half[i]! - expected) < 1e-12);
  }
  // caucasian is DERIVED from the other two, so an under-sum leans caucasian rather than being scaled up.
  // `{african: 0.5, asian: 0, caucasian: 0}` is 0.5 african + 0.5 caucasian, identical to the above.
  assert.deepEqual(skinTone({ african: 0.5, asian: 0, caucasian: 0 }), half);
});

test("a negative or non-finite weight throws instead of producing a nonsense tone", () => {
  assert.throws(() => skinTone({ african: -0.1, asian: 0, caucasian: 1 }), /must be a finite number/);
  assert.throws(() => skinTone({ african: Number.NaN, asian: 0, caucasian: 1 }), /must be a finite/);
});
