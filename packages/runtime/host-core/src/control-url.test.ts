import assert from "node:assert/strict";
import test from "node:test";
import { runtimeControlUrl } from "./control-url.mjs";
import vectors from "./control-url.vectors.json" with { type: "json" };

// This vectors file is the CROSS-LANGUAGE contract: `scripts/checks/check-runtime-control-url.mjs` (the
// guard) reads the same file to functionally verify the seven Python runtimes that cannot import
// `control-url.mjs` at all still build the identical URL. Keep it in sync with the JSDoc contract in
// `control-url.mjs`, not the other way around — this file's whole job is to pin that contract, not
// describe an independent one.

test("runtimeControlUrl matches every cross-language golden vector", () => {
  for (const v of vectors as Array<{ name: string; controlUrl: string; token: string; expected: string }>) {
    assert.equal(runtimeControlUrl(v.controlUrl, v.token), v.expected, v.name);
  }
});

test("runtimeControlUrl defaults role to agent", () => {
  const url = runtimeControlUrl("wss://api-dev.commandagi.com/v1/rt/run/thread-1", "tok123");
  assert.equal(new URL(url).searchParams.get("role"), "agent");
});

test("runtimeControlUrl honors an explicit role override", () => {
  const url = runtimeControlUrl("wss://api-dev.commandagi.com/v1/rt/run/thread-1", "tok123", {
    role: "viewer",
  });
  assert.equal(new URL(url).searchParams.get("role"), "viewer");
});

test("runtimeControlUrl throws loudly on a missing controlUrl (NO FALLBACKS)", () => {
  assert.throws(() => runtimeControlUrl("", "tok123"), /controlUrl is required/);
});

test("runtimeControlUrl throws loudly on a missing token (NO FALLBACKS)", () => {
  assert.throws(() => runtimeControlUrl("wss://api-dev.commandagi.com/v1/rt/run/thread-1", ""), /token is required/);
});
