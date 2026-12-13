/**
 * Hermetic tests for the depth-camera ({@link DesktopDepthSource}) and force ({@link DesktopForceSource})
 * adapters: file + command round-trips, capability gating (absent ⇒ unavailable, announces nothing),
 * and force-frame coercion. No real camera/embodiment/helper is touched (no COMMANDAGI_NATIVE_SENSOR_HELPER),
 * so these also assert the correct "no sensor present" default. Only node: builtins.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { DesktopDepthSource } from "./depth-capture.js";
import { DesktopForceSource, coerceForceSample } from "./force-capture.js";

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "cagi-depthforce-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

// ── Depth ──────────────────────────────────────────────────────────────────

test("depth: absent config + no helper ⇒ unavailable and pulls nothing", async () => {
  const src = new DesktopDepthSource({});
  assert.equal(await src.available(), false);
  assert.equal(await src.pull(), null);
});

test("depth: a missing file ⇒ unavailable", async () => {
  const src = new DesktopDepthSource({ file: join(dir, "nope.cagipcd1") });
  assert.equal(await src.available(), false);
});

test("depth: a file emitting cagipcd1 bytes is available and yields a base64 sample", async () => {
  const path = join(dir, "depth.cagipcd1");
  const blob = Buffer.concat([Buffer.from("CAGIPCD1"), Buffer.from([0, 0, 0, 0])]);
  writeFileSync(path, blob);
  const src = new DesktopDepthSource({ file: path });
  assert.equal(await src.available(), true);
  assert.match(String(src.describe), /^depth-file:/);
  const sample = await src.pull();
  assert.ok(sample);
  assert.equal(sample?.format, "cagipcd1");
  assert.equal(sample?.mime, "application/octet-stream");
  assert.deepEqual(Buffer.from(String(sample?.base64), "base64"), blob);
});

test("depth: a command source forwards its stdout as a cagipcd1 sample", async () => {
  const src = new DesktopDepthSource({ command: ["printf", "CAGIPCD1"] });
  assert.equal(await src.available(), true);
  const sample = await src.pull();
  assert.equal(Buffer.from(String(sample?.base64), "base64").toString(), "CAGIPCD1");
});

test("depth: COMMANDAGI_DEPTH_FILE env is honored", async () => {
  const path = join(dir, "env-depth.cagipcd1");
  writeFileSync(path, Buffer.from("CAGIPCD1"));
  const prev = process.env.COMMANDAGI_DEPTH_FILE;
  process.env.COMMANDAGI_DEPTH_FILE = path;
  try {
    const src = new DesktopDepthSource({});
    assert.equal(await src.available(), true);
  } finally {
    if (prev === undefined) delete process.env.COMMANDAGI_DEPTH_FILE;
    else process.env.COMMANDAGI_DEPTH_FILE = prev;
  }
});

// ── Force ──────────────────────────────────────────────────────────────────

test("force: absent config + no helper ⇒ unavailable and pulls nothing", async () => {
  const src = new DesktopForceSource({});
  assert.equal(await src.available(), false);
  assert.equal(await src.pull(), null);
});

test("force: a missing file ⇒ unavailable", async () => {
  const src = new DesktopForceSource({ file: join(dir, "nope.json") });
  assert.equal(await src.available(), false);
});

test("force: a file with a force-v1 JSON frame is available and yields a coerced sample", async () => {
  const path = join(dir, "force.json");
  const frame = {
    readings: [
      { id: "tip", pos: [0, 0, 1], f: [0, 0, -2], n: 2, unit: "N" },
      { id: "bogus" }, // missing vectors — still valid (id only)
      { junk: true }, // dropped (no id)
    ],
    t: 1234,
    frame: "glove",
  };
  writeFileSync(path, JSON.stringify(frame));
  const src = new DesktopForceSource({ file: path });
  assert.equal(await src.available(), true);
  assert.match(String(src.describe), /^force-file:/);
  const sample = await src.pull();
  assert.ok(sample);
  assert.equal(sample?.readings.length, 2);
  assert.equal(sample?.readings[0]?.id, "tip");
  assert.deepEqual(sample?.readings[0]?.f, [0, 0, -2]);
  assert.equal(sample?.t, 1234);
  assert.equal(sample?.frame, "glove");
});

test("force: a command source forwards a force-v1 JSON frame", async () => {
  const frame = JSON.stringify({ readings: [{ id: "a", n: 1 }] });
  const src = new DesktopForceSource({ command: ["printf", "%s", frame] });
  assert.equal(await src.available(), true);
  const sample = await src.pull();
  assert.equal(sample?.readings[0]?.id, "a");
  assert.equal(sample?.readings[0]?.n, 1);
});

test("force: malformed JSON from a source yields null (never throws)", async () => {
  const src = new DesktopForceSource({ command: ["printf", "not json"] });
  assert.equal(await src.available(), true); // a command source is 'present'…
  assert.equal(await src.pull(), null); // …but unparsable output ⇒ no sample.
});

test("coerceForceSample rejects non-frames and keeps only valid readings", () => {
  assert.equal(coerceForceSample(null), null);
  assert.equal(coerceForceSample({}), null);
  assert.equal(coerceForceSample({ readings: "x" }), null);
  const s = coerceForceSample({ readings: [{ id: "x", pos: [1, 2] }, { id: "y" }] });
  assert.equal(s?.readings.length, 2);
  assert.equal(s?.readings[0]?.pos, undefined); // pos with wrong arity dropped
});
