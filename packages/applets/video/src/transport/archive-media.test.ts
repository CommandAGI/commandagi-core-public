import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveMediaExtension } from "./archive-media";
test("archive suffix preserves a safe source spelling and refuses unsafe suffixes", () => {
  assert.equal(archiveMediaExtension("take.MOV", "video/quicktime"), "mov");
  assert.equal(archiveMediaExtension("take", "video/mp4; codecs=avc1"), "mp4");
  assert.equal(archiveMediaExtension("take.../../escape"), "bin");
});
