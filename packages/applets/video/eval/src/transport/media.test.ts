import { test } from "node:test";
import assert from "node:assert/strict";
import { temporaryMediaExtension } from "./media.js";
test("ffmpeg input suffix distinguishes MPEG video from audio and normalizes headers", () => {
  assert.equal(temporaryMediaExtension("video/mpeg"), "mpeg");
  assert.equal(temporaryMediaExtension(" AUDIO/MPEG; codecs=mp3"), "mp3");
  assert.equal(temporaryMediaExtension("application/custom+mp4"), "bin");
  assert.equal(temporaryMediaExtension(), "bin");
});
