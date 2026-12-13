import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DesktopEmbodimentContextProvider,
  desktopEdgePlatform,
  readDesktopEmbodimentContext,
} from "./embodiment-context.js";

test("desktop platform mapping is explicit and rejects unsupported hosts", () => {
  assert.equal(desktopEdgePlatform("darwin"), "macos");
  assert.equal(desktopEdgePlatform("win32"), "windows");
  assert.equal(desktopEdgePlatform("linux"), "linux");
  assert.throws(() => desktopEdgePlatform("aix"), /unsupported_desktop_platform/);
});

test("embodiment context is bounded and excludes secrets, addresses, paths, and processes", () => {
  const snapshot = readDesktopEmbodimentContext(123);
  assert.equal(snapshot.observedAt, 123);
  assert.ok(snapshot.compute.logicalProcessors > 0);
  assert.ok(snapshot.memory.totalBytes > 0);
  assert.ok(snapshot.memory.freeBytes >= 0);
  const keys = new Set<string>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      keys.add(key.toLowerCase());
      visit(child);
    }
  };
  visit(snapshot);
  for (const forbidden of [
    "homedir",
    "hostname",
    "username",
    "environment",
    "interfaces",
    "address",
    "processes",
  ]) {
    assert.equal(keys.has(forbidden), false);
  }
});

test("embodiment context provider advertises status and snapshot only", async () => {
  const provider = new DesktopEmbodimentContextProvider();
  assert.equal(provider.id, "embodiment-context");
  assert.equal(provider.shim, "embodiment-context/node");
  assert.equal(await provider.available(), true);
  assert.equal(((await provider.call("status")) as { available: boolean }).available, true);
  assert.equal(((await provider.call("snapshot")) as { observedAt: number }).observedAt > 0, true);
  await assert.rejects(
    () => provider.call("raw-environment"),
    /unsupported_embodiment_context_operation/,
  );
});
