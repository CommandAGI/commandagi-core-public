import assert from "node:assert/strict";
import test from "node:test";

import { HostClient } from "@commandagi/host-core";
import { buildBrowserHost } from "./host.js";

test("browser producer delegates its entire frame/config boundary to shared HostClient", () => {
  const host = buildBrowserHost({
    connect: {
      embodimentId: "browser-1",
      controlUrl: "https://api.example/rt/run/thread-1",
      token: "runtime-token",
    },
    resolveTab: async () => null,
    name: "Browser",
    clockEpoch: "epoch-under-test",
  });
  assert.ok(host instanceof HostClient);
  assert.equal(
    typeof host.pushFrame,
    "function",
    "browser frames must cross HostClient.send and its shared source gate",
  );
});
