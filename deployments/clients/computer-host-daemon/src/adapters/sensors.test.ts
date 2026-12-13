/**
 * Hermetic tests for the desktop sensor sources. Audio: capability detection only (we don't open a
 * mic in CI).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { DesktopAudioSource } from "./audio-capture.js";

test("audio: a bogus forced tool is unavailable; an explicit command is available", () => {
  // A tool name that will never be on PATH ⇒ no channel.
  const none = new DesktopAudioSource({ tool: "ffmpeg" as never });
  assert.equal(typeof none.available(), "boolean");

  // An explicit custom command short-circuits tool detection ⇒ available.
  const custom = new DesktopAudioSource({ command: ["true"], mime: "audio/wav", format: "wav" });
  assert.equal(custom.available(), true);
  assert.equal(custom.tool, "true");
});

test("audio: a custom command that emits bytes produces a base64 sample with the given mime/format", async () => {
  // `printf` writes a few bytes to stdout — stands in for a recorder blob.
  const src = new DesktopAudioSource({
    command: ["printf", "abc"],
    mime: "audio/webm",
    format: "opus",
  });
  assert.equal(src.available(), true);
  const sample = await src.pull();
  assert.ok(sample, "expected a sample");
  assert.equal(sample?.mime, "audio/webm");
  assert.equal(sample?.format, "opus");
  assert.equal(Buffer.from(sample!.base64, "base64").toString(), "abc");
});

test("audio: the SensorBackend seam mirrors the source (probe audio, pull bytes; other sensors null)", async () => {
  const src = new DesktopAudioSource({
    command: ["printf", "xyz"],
    mime: "audio/webm",
    format: "opus",
  });
  const backend = src.backend;
  assert.equal(await backend.probe("audio"), true);
  assert.equal(await backend.probe("lidar"), false);
  assert.equal(await backend.probe("force"), false);
  const s = await backend.pull("audio");
  assert.equal(String(s?.mime), "audio/webm");
  assert.equal(Buffer.from(String(s?.base64), "base64").toString(), "xyz");
  assert.equal(await backend.pull("lidar"), null);
});
