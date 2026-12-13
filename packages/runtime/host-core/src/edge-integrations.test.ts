import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { EdgeIntegrationProvider } from "./adapters.js";
import { HostClient } from "./client.js";
import {
  FakeWebSocket,
  delay,
  installFakeWebSocket as installBaseFakeWebSocket,
} from "./testkit.js";

/** The hub routes these consumer fixtures through the producer-declared exact `edge` control. */
function installFakeWebSocket(): () => void {
  const restore = installBaseFakeWebSocket();
  const pushMessage = FakeWebSocket.prototype.pushMessage;
  FakeWebSocket.prototype.pushMessage = function pushAddressedEdgeMessage(value: unknown): void {
    const message = value as Record<string, unknown> | null;
    pushMessage.call(
      this,
      message?.type === "control" &&
        (message.action === "edge_integrations_list" || message.action === "edge_integration_call")
        ? { ...message, channelId: "edge" }
        : value,
    );
  };
  return () => {
    FakeWebSocket.prototype.pushMessage = pushMessage;
    restore();
  };
}

let restoreWs: (() => void) | null = null;
afterEach(() => {
  restoreWs?.();
  restoreWs = null;
});

function resultFor(ws: FakeWebSocket, requestId: string): Record<string, unknown> | undefined {
  return ws
    .outbound<{ type: string; requestId?: string; result?: Record<string, unknown> }>()
    .find((message) => message.type === "action_result" && message.requestId === requestId)?.result;
}

test("one integration can select among several compile-target shims at runtime", async () => {
  restoreWs = installFakeWebSocket();
  const calls: string[] = [];
  const providers: EdgeIntegrationProvider[] = [
    {
      id: "apple-health",
      shim: "apple-health/watchkit",
      available: async () => false,
      call: async () => {
        throw new Error("unreachable");
      },
    },
    {
      id: "apple-health",
      shim: "apple-health/react-native",
      available: async () => true,
      call: async (operation, args) => {
        calls.push(operation);
        return { steps: 1234, args };
      },
    },
  ];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: providers,
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list") as {
    integrations?: Array<{
      id: string;
      available: boolean;
      shims: Array<{ shim: string; available: boolean }>;
    }>;
  };
  assert.equal(listed.integrations?.[0]?.id, "apple-health");
  assert.equal(listed.integrations?.[0]?.available, true);
  assert.deepEqual(
    listed.integrations?.[0]?.shims.map((shim) => shim.available),
    [false, true],
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "call",
    payload: {
      integration: "apple-health",
      operation: "summary",
      args: { from: 1, to: 2 },
    },
  });
  await delay(0);
  const called = resultFor(ws, "call") as {
    ok?: boolean;
    bindingId?: string;
    shim?: string;
    result?: { steps?: number };
  };
  assert.equal(called.ok, true);
  assert.equal(called.bindingId, "iphone-ipad");
  assert.equal(called.shim, "apple-health/react-native");
  assert.equal(called.result?.steps, 1234);
  assert.deepEqual(calls, ["summary"]);
  client.stop();
});

test("terminal stop disposes every edge provider exactly once without disposing on transient reconnect", async () => {
  restoreWs = installFakeWebSocket();
  const disposed: string[] = [];
  const shared: EdgeIntegrationProvider = {
    id: "apple-health",
    shim: "apple-health/react-native",
    available: async () => true,
    call: async () => ({}),
    dispose: () => {
      disposed.push("apple-health/react-native");
    },
  };
  const notifications: EdgeIntegrationProvider = {
    id: "user-notifications",
    shim: "user-notifications/mobile-local",
    available: async () => true,
    call: async () => ({}),
    dispose: async () => {
      disposed.push("user-notifications/mobile-local");
    },
  };
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [shared, shared, notifications],
    fetchImpl: globalThis.fetch,
  });

  await client.start();
  await delay(0);
  FakeWebSocket.last().close();
  await delay(0);
  assert.deepEqual(disposed, [], "a reconnectable socket close is not terminal provider teardown");

  client.stop();
  await delay(0);
  assert.deepEqual(disposed.sort(), [
    "apple-health/react-native",
    "user-notifications/mobile-local",
  ]);

  client.stop();
  await delay(0);
  assert.equal(disposed.length, 2, "repeated stop must not dispose a provider twice");
});

test("edge integration calls target an exact manifest binding and reject invalid targets", async () => {
  restoreWs = installFakeWebSocket();
  const calls: string[] = [];
  const client = new HostClient({
    connect: {
      controlUrl: "https://api.x/rt/run/t",
      token: "tok",
      embodimentId: "apple-embodiment",
    },
    edgeIntegrations: [
      {
        id: "apple-health",
        shim: "apple-health/react-native",
        available: async () => true,
        call: async () => {
          calls.push("iphone-ipad");
          return { source: "phone" };
        },
      },
      {
        id: "apple-health",
        shim: "apple-health/watchkit",
        available: async () => true,
        call: async () => {
          calls.push("apple-watch");
          return { source: "watch" };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  for (const [requestId, bindingId, operation] of [
    ["target-watch", "apple-watch", "summary"],
    ["unknown-binding", "missing-binding", "summary"],
    ["operation-not-compiled", "iphone-ipad", "workout"],
    ["binding-not-compiled", "vision-pro", "summary"],
  ] as const) {
    ws.pushMessage({
      type: "control",
      action: "edge_integration_call",
      requestId,
      payload: {
        integration: "apple-health",
        bindingId,
        operation,
        args: {},
      },
    });
    await delay(0);
  }

  assert.deepEqual(resultFor(ws, "target-watch"), {
    ok: true,
    integration: "apple-health",
    operation: "summary",
    bindingId: "apple-watch",
    shim: "apple-health/watchkit",
    egress: "stream",
    result: { source: "watch" },
  });
  assert.deepEqual(resultFor(ws, "unknown-binding"), {
    ok: false,
    error: "unknown_edge_integration_binding",
    integration: "apple-health",
    operation: "summary",
    bindingId: "missing-binding",
  });
  assert.deepEqual(resultFor(ws, "operation-not-compiled"), {
    ok: false,
    error: "edge_integration_operation_not_compiled",
    integration: "apple-health",
    operation: "workout",
    bindingId: "iphone-ipad",
    shim: "apple-health/react-native",
  });
  assert.deepEqual(resultFor(ws, "binding-not-compiled"), {
    ok: false,
    error: "edge_integration_binding_not_compiled",
    integration: "apple-health",
    operation: "summary",
    bindingId: "vision-pro",
    shim: "apple-health/visionos",
  });
  assert.deepEqual(calls, ["apple-watch"]);
  client.stop();
});

test("edge integration calls require a binding only after probing multiple providers available", async () => {
  restoreWs = installFakeWebSocket();
  const probes: string[] = [];
  let invoked = false;
  const client = new HostClient({
    connect: {
      controlUrl: "https://api.x/rt/run/t",
      token: "tok",
      embodimentId: "apple-embodiment",
    },
    edgeIntegrations: [
      {
        id: "apple-health",
        shim: "apple-health/react-native",
        available: async () => {
          probes.push("iphone-ipad");
          return true;
        },
        call: async () => {
          invoked = true;
          return {};
        },
      },
      {
        id: "apple-health",
        shim: "apple-health/watchkit",
        available: async () => {
          probes.push("apple-watch");
          return true;
        },
        call: async () => {
          invoked = true;
          return {};
        },
      },
      {
        id: "apple-health",
        shim: "apple-health/visionos",
        available: async () => {
          probes.push("vision-pro");
          return false;
        },
        call: async () => {
          invoked = true;
          return {};
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  probes.length = 0;
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "ambiguous",
    payload: { integration: "apple-health", operation: "summary", args: {} },
  });
  await delay(0);

  assert.deepEqual(resultFor(ws, "ambiguous"), {
    ok: false,
    error: "edge_integration_binding_required",
    integration: "apple-health",
    operation: "summary",
    availableBindingIds: ["apple-watch", "iphone-ipad"],
  });
  assert.deepEqual(probes.sort(), ["apple-watch", "iphone-ipad", "vision-pro"]);
  assert.equal(invoked, false);
  client.stop();
});

test("remote calls cannot trigger foreground permission UI", async () => {
  restoreWs = installFakeWebSocket();
  let invoked = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "health-connect",
        shim: "health-connect/react-native",
        available: async () => true,
        call: async () => {
          invoked = true;
          return {};
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "authorize",
    payload: { integration: "health-connect", operation: "authorize", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "authorize")?.error, "user_initiated_operation_required");
  assert.equal(invoked, false);
  client.stop();
});

test("remote calls cannot manufacture required user presence", async () => {
  restoreWs = installFakeWebSocket();
  let invoked = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "calendar-reminders",
        shim: "calendar/local-client-plugin",
        available: async () => true,
        call: async () => {
          invoked = true;
          return {};
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "respond",
    payload: {
      integration: "calendar-reminders",
      operation: "respond",
      args: {},
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "respond")?.error, "user_presence_required");
  assert.equal(invoked, false);
  client.stop();
});

test("operation-level egress restrictions are advertised and local-only actions never run remotely", async () => {
  restoreWs = installFakeWebSocket();
  let invoked = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "phone-telephony",
        shim: "phone-telephony/mobile-dialer",
        available: async () => true,
        call: async () => {
          invoked = true;
          return {};
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-phone",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-phone") as {
    integrations?: Array<{
      operations: Array<{ id: string; egress?: string }>;
    }>;
  };
  const operations = listed.integrations?.[0]?.operations ?? [];
  assert.equal(operations.find(({ id }) => id === "propose-dial")?.egress, "selected-data");
  assert.equal(operations.find(({ id }) => id === "dial")?.egress, "none");

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "dial",
    payload: {
      integration: "phone-telephony",
      operation: "dial",
      args: { number: "+1 555 0100" },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "dial")?.error, "user_initiated_operation_required");
  assert.equal(invoked, false);
  client.stop();
});

test("share proposals return metadata while the user-present system share sheet stays local-only", async () => {
  restoreWs = installFakeWebSocket();
  const calls: string[] = [];
  const proposalMetadata = {
    proposalId: "share-proposal-1",
    createdAt: 1_721_868_000_000,
    expiresAt: 1_721_868_300_000,
  };
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "clipboard-share",
        shim: "clipboard-share/mobile-share-sheet",
        available: async () => true,
        call: async (operation) => {
          calls.push(operation);
          return proposalMetadata;
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-share",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-share") as {
    integrations?: Array<{
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        egress?: string;
      }>;
    }>;
  };
  const operations = listed.integrations?.[0]?.operations ?? [];
  const propose = operations.find(({ id }) => id === "propose-share");
  assert.equal(propose?.userInitiated, false);
  assert.equal(propose?.userPresence, false);
  assert.equal(propose?.egress, "metadata-only");
  assert.deepEqual(
    operations.find(({ id }) => id === "share"),
    {
      id: "share",
      access: "execute",
      userInitiated: true,
      userPresence: true,
      sensitive: true,
      egress: "none",
    },
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "propose-share",
    payload: {
      integration: "clipboard-share",
      operation: "propose-share",
      args: { text: "Review locally", url: "https://example.com/item" },
    },
  });
  await delay(0);
  assert.deepEqual(calls, ["propose-share"]);
  assert.deepEqual(resultFor(ws, "propose-share"), {
    ok: true,
    integration: "clipboard-share",
    operation: "propose-share",
    bindingId: "mobile-share-sheet",
    shim: "clipboard-share/mobile-share-sheet",
    egress: "metadata-only",
    result: proposalMetadata,
  });

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "share",
    payload: {
      integration: "clipboard-share",
      operation: "share",
      args: { proposalId: proposalMetadata.proposalId },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "share")?.error, "user_initiated_operation_required");
  assert.deepEqual(calls, ["propose-share"], "remote share must not reach the provider");
  client.stop();
});

test("browser clipboard blocks remote selection while grant reads and bounded writes preserve egress", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "browser" },
    edgeIntegrations: [
      {
        id: "clipboard-share",
        shim: "clipboard-share/browser-clipboard",
        events: ["clipboard-selection-ready"],
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          if (operation === "status") {
            return {
              clipboardReadGranted: true,
              clipboardWriteGranted: true,
              maxCodePoints: 4000,
              maxUtf8Bytes: 12288,
              pendingGrant: null,
            };
          }
          if (operation === "read-selection") {
            return {
              grantId: "clipboard-grant-0123456789abcdef0123456789abcdef",
              createdAt: 1_721_868_000_000,
              expiresAt: 1_721_868_300_000,
              mediaType: "text/plain",
              text: "selected locally",
              codePoints: 16,
              utf8Bytes: 16,
            };
          }
          return { written: true, codePoints: 12, utf8Bytes: 12 };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-browser-clipboard",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-browser-clipboard") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        sensitive: boolean;
        egress?: string;
      }>;
    }>;
  };
  assert.deepEqual(listed.integrations?.[0]?.events, ["clipboard-selection-ready"]);
  assert.deepEqual(listed.integrations?.[0]?.operations, [
    {
      id: "status",
      access: "read",
      userInitiated: false,
      userPresence: false,
      sensitive: false,
      egress: "metadata-only",
    },
    {
      id: "select-clipboard",
      access: "execute",
      userInitiated: true,
      userPresence: true,
      sensitive: true,
      egress: "none",
    },
    {
      id: "read-selection",
      access: "read",
      userInitiated: false,
      userPresence: false,
      sensitive: true,
      egress: "selected-data",
    },
    {
      id: "write-clipboard",
      access: "write",
      userInitiated: false,
      userPresence: false,
      sensitive: true,
      egress: "metadata-only",
    },
  ]);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "select-browser-clipboard",
    payload: {
      integration: "clipboard-share",
      operation: "select-clipboard",
      args: {},
    },
  });
  await delay(0);
  assert.equal(
    resultFor(ws, "select-browser-clipboard")?.error,
    "user_initiated_operation_required",
  );
  assert.deepEqual(calls, []);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "read-browser-clipboard",
    payload: {
      integration: "clipboard-share",
      operation: "read-selection",
      args: { grantId: "clipboard-grant-0123456789abcdef0123456789abcdef" },
    },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "write-browser-clipboard",
    payload: {
      integration: "clipboard-share",
      operation: "write-clipboard",
      args: { text: "copy locally" },
    },
  });
  await delay(0);
  assert.deepEqual(calls, [
    {
      operation: "read-selection",
      args: { grantId: "clipboard-grant-0123456789abcdef0123456789abcdef" },
    },
    { operation: "write-clipboard", args: { text: "copy locally" } },
  ]);
  assert.deepEqual(resultFor(ws, "read-browser-clipboard"), {
    ok: true,
    integration: "clipboard-share",
    operation: "read-selection",
    bindingId: "browser-clipboard",
    shim: "clipboard-share/browser-clipboard",
    egress: "selected-data",
    result: {
      grantId: "clipboard-grant-0123456789abcdef0123456789abcdef",
      createdAt: 1_721_868_000_000,
      expiresAt: 1_721_868_300_000,
      mediaType: "text/plain",
      text: "selected locally",
      codePoints: 16,
      utf8Bytes: 16,
    },
  });
  assert.deepEqual(resultFor(ws, "write-browser-clipboard"), {
    ok: true,
    integration: "clipboard-share",
    operation: "write-clipboard",
    bindingId: "browser-clipboard",
    shim: "clipboard-share/browser-clipboard",
    egress: "metadata-only",
    result: { written: true, codePoints: 12, utf8Bytes: 12 },
  });
  client.stop();
});

test("mobile BLE selection stays local while opaque reads, streams, and disconnect remain remote-safe", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "nearby-hardware",
        shim: "hardware/mobile-ble-read-session",
        events: ["embodiment-data"],
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          if (operation === "read") {
            return {
              capabilityId: "cap-opaque-1",
              observedAt: 1_721_868_000_000,
              sizeBytes: 3,
              encoding: "base64",
              valueBase64: "AQID",
            };
          }
          if (operation === "stream") return { streaming: true, capabilityCount: 1 };
          return { connected: false, capabilityCount: 0, streamCount: 0 };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-mobile-ble",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-mobile-ble") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        egress?: string;
      }>;
    }>;
  };
  assert.deepEqual(listed.integrations?.[0]?.events, ["embodiment-data"]);
  assert.deepEqual(
    listed.integrations?.[0]?.operations.map(({ id, userInitiated, userPresence, egress }) => ({
      id,
      userInitiated,
      userPresence,
      egress,
    })),
    [
      {
        id: "status",
        userInitiated: false,
        userPresence: false,
        egress: "metadata-only",
      },
      { id: "pair", userInitiated: true, userPresence: true, egress: "none" },
      {
        id: "read",
        userInitiated: false,
        userPresence: false,
        egress: "selected-data",
      },
      {
        id: "stream",
        userInitiated: false,
        userPresence: false,
        egress: "selected-data",
      },
      {
        id: "disconnect",
        userInitiated: false,
        userPresence: false,
        egress: "metadata-only",
      },
    ],
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "pair-mobile-ble",
    payload: { integration: "nearby-hardware", operation: "pair", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "pair-mobile-ble")?.error, "user_initiated_operation_required");
  assert.deepEqual(calls, []);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "read-mobile-ble",
    payload: {
      integration: "nearby-hardware",
      operation: "read",
      args: { capabilityId: "cap-opaque-1" },
    },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "stream-mobile-ble",
    payload: {
      integration: "nearby-hardware",
      operation: "stream",
      args: { capabilityId: "cap-opaque-1", enabled: true },
    },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "disconnect-mobile-ble",
    payload: { integration: "nearby-hardware", operation: "disconnect", args: {} },
  });
  await delay(0);

  assert.equal(resultFor(ws, "read-mobile-ble")?.egress, "selected-data");
  assert.equal(resultFor(ws, "stream-mobile-ble")?.egress, "selected-data");
  assert.equal(resultFor(ws, "disconnect-mobile-ble")?.egress, "metadata-only");
  assert.deepEqual(calls, [
    { operation: "read", args: { capabilityId: "cap-opaque-1" } },
    {
      operation: "stream",
      args: { capabilityId: "cap-opaque-1", enabled: true },
    },
    { operation: "disconnect", args: {} },
  ]);
  client.stop();
});

test("mobile document picking advertises an asymmetric grant surface and stays user-present", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const proposal = {
    id: "file-pick-1",
    createdAt: 1_721_868_000_000,
    expiresAt: 1_721_868_300_000,
  };
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "embodiment-files",
        shim: "files/mobile-document-picker",
        events: ["file-selected"],
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          if (operation === "status") {
            return {
              provider: "mobile-document-picker",
              platformSupported: true,
              pickerAvailable: true,
              selectionMode: "single-file",
              grantMode: "memory-only-single-use",
              maxFileBytes: 512 * 1024,
              pendingProposal: null,
              grant: null,
            };
          }
          if (operation === "propose-pick") {
            return { state: "pending-user-confirmation", proposal };
          }
          throw new Error(`unexpected_operation:${operation}`);
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-files",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-files") as {
    integrations?: Array<{
      events: string[];
      shims: Array<{
        bindingId: string;
        shim: string;
        operations: string[];
        events: string[];
        execution?: { egress?: string };
      }>;
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        egress?: string;
      }>;
    }>;
  };
  const integration = listed.integrations?.[0];
  assert.equal(integration?.shims[0]?.shim, "files/mobile-document-picker");
  assert.equal(integration?.shims[0]?.bindingId, "mobile-document-picker");
  assert.deepEqual(integration?.shims[0]?.operations, ["status", "propose-pick", "pick", "read"]);
  assert.deepEqual(integration?.shims[0]?.events, ["file-selected"]);
  assert.deepEqual(integration?.events, ["file-selected"]);
  assert.equal(integration?.shims[0]?.execution?.egress, "selected-data");
  assert.deepEqual(
    integration?.operations.map(({ id, userInitiated, userPresence, egress }) => ({
      id,
      userInitiated,
      userPresence,
      egress,
    })),
    [
      { id: "status", userInitiated: false, userPresence: false, egress: "metadata-only" },
      {
        id: "propose-pick",
        userInitiated: false,
        userPresence: false,
        egress: "metadata-only",
      },
      { id: "pick", userInitiated: true, userPresence: true, egress: "none" },
      { id: "read", userInitiated: false, userPresence: false, egress: "selected-data" },
    ],
  );

  for (const [requestId, operation, args] of [
    ["file-status", "status", {}],
    ["propose-pick", "propose-pick", {}],
  ] as const) {
    ws.pushMessage({
      type: "control",
      action: "edge_integration_call",
      requestId,
      payload: { integration: "embodiment-files", operation, args },
    });
    await delay(0);
  }
  assert.equal(resultFor(ws, "file-status")?.egress, "metadata-only");
  assert.deepEqual(resultFor(ws, "file-status")?.result, {
    provider: "mobile-document-picker",
    platformSupported: true,
    pickerAvailable: true,
    selectionMode: "single-file",
    grantMode: "memory-only-single-use",
    maxFileBytes: 512 * 1024,
    pendingProposal: null,
    grant: null,
  });
  assert.equal(resultFor(ws, "propose-pick")?.egress, "metadata-only");
  assert.deepEqual(resultFor(ws, "propose-pick")?.result, {
    state: "pending-user-confirmation",
    proposal,
  });
  assert.deepEqual(calls, [
    { operation: "status", args: {} },
    { operation: "propose-pick", args: {} },
  ]);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "pick",
    payload: {
      integration: "embodiment-files",
      operation: "pick",
      args: { proposalId: proposal.id },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "pick")?.error, "user_initiated_operation_required");

  for (const operation of ["write", "search"]) {
    ws.pushMessage({
      type: "control",
      action: "edge_integration_call",
      requestId: `files-${operation}`,
      payload: { integration: "embodiment-files", operation, args: {} },
    });
    await delay(0);
    assert.equal(
      resultFor(ws, `files-${operation}`)?.error,
      "edge_integration_operation_not_compiled",
    );
  }
  assert.equal(
    calls.length,
    2,
    "picker, write, and search must not reach this narrow shim remotely",
  );
  client.stop();
});

test("selected file data crosses with selected-data egress and remains transport-bounded", async () => {
  restoreWs = installFakeWebSocket();
  const maximumRawFile = Buffer.alloc(512 * 1024, 0xa5).toString("base64");
  const readArgs: Record<string, unknown>[] = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "embodiment-files",
        shim: "files/mobile-document-picker",
        available: async () => true,
        call: async (operation, args) => {
          assert.equal(operation, "read");
          readArgs.push(args);
          if (args.grantId === "oversized") {
            return { base64: "x".repeat(1024 * 1024 + 1) };
          }
          return {
            id: "opaque-grant",
            name: "selected.bin",
            mediaType: "application/octet-stream",
            sizeBytes: 512 * 1024,
            base64: maximumRawFile,
          };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "read-selected-file",
    payload: {
      integration: "embodiment-files",
      operation: "read",
      args: { grantId: "opaque-grant" },
    },
  });
  await delay(0);
  const selected = resultFor(ws, "read-selected-file") as {
    egress?: string;
    result?: Record<string, unknown>;
  };
  assert.equal(selected.egress, "selected-data");
  assert.deepEqual(
    {
      ...selected.result,
      base64: undefined,
      base64Length: String(selected.result?.base64).length,
    },
    {
      id: "opaque-grant",
      name: "selected.bin",
      mediaType: "application/octet-stream",
      sizeBytes: 512 * 1024,
      base64: undefined,
      base64Length: maximumRawFile.length,
    },
  );
  assert.equal("path" in (selected.result ?? {}), false);
  assert.equal("uri" in (selected.result ?? {}), false);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "oversized-selected-file",
    payload: {
      integration: "embodiment-files",
      operation: "read",
      args: { grantId: "oversized" },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "oversized-selected-file")?.error, "edge_integration_failed");
  assert.equal(
    resultFor(ws, "oversized-selected-file")?.detail,
    "edge_integration_result_too_large",
  );
  assert.deepEqual(readArgs, [{ grantId: "opaque-grant" }, { grantId: "oversized" }]);
  client.stop();
});

test("consumer WhatsApp proposals stay destination-neutral and compile no inbox or silent send", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const proposal = {
    state: "pending-user-confirmation",
    proposal: {
      id: "whatsapp-share-1",
      createdAt: 1_721_868_000_000,
      expiresAt: 1_721_868_300_000,
    },
  };
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "whatsapp-consumer",
        shim: "whatsapp/mobile-share-sheet",
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          return proposal;
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-whatsapp-share",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-whatsapp-share") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        egress?: string;
      }>;
    }>;
  };
  const integration = listed.integrations?.[0];
  assert.deepEqual(integration?.events, []);
  assert.deepEqual(
    integration?.operations.map(({ id }) => id),
    ["status", "propose-share", "share"],
  );
  assert.equal(
    integration?.operations.some(({ id }) => id === "threads"),
    false,
  );
  assert.equal(
    integration?.operations.some(({ id }) => id === "send"),
    false,
  );
  assert.equal(
    integration?.operations.some(({ id }) => id === "reply"),
    false,
  );
  assert.equal(
    integration?.operations.find(({ id }) => id === "propose-share")?.egress,
    "metadata-only",
  );
  assert.deepEqual(
    integration?.operations.find(({ id }) => id === "share"),
    {
      id: "share",
      access: "execute",
      userInitiated: true,
      userPresence: true,
      sensitive: true,
      egress: "none",
    },
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "propose-whatsapp-share",
    payload: {
      integration: "whatsapp-consumer",
      operation: "propose-share",
      args: { text: "Review locally", url: "https://example.com/item" },
    },
  });
  await delay(0);
  const proposed = resultFor(ws, "propose-whatsapp-share");
  assert.equal(proposed?.egress, "metadata-only");
  assert.deepEqual(proposed?.result, proposal);
  assert.doesNotMatch(JSON.stringify(proposed), /destination|recipient|delivered|sent/iu);
  assert.deepEqual(calls, [
    {
      operation: "propose-share",
      args: { text: "Review locally", url: "https://example.com/item" },
    },
  ]);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "share-to-whatsapp",
    payload: {
      integration: "whatsapp-consumer",
      operation: "share",
      args: { proposalId: proposal.proposal.id },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "share-to-whatsapp")?.error, "user_initiated_operation_required");
  assert.equal(calls.length, 1, "remote share must not reach the embodiment provider");
  client.stop();
});

test("visible camera proposals cannot remotely press the shutter or widen into photo-library access", async () => {
  restoreWs = installFakeWebSocket();
  const calls: string[] = [];
  const proposal = {
    state: "pending-user-confirmation",
    proposal: { id: "capture-1", createdAt: 1_721_868_000_000, expiresAt: 1_721_868_300_000 },
  };
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "camera-photo-library",
        shim: "camera/mobile-visible-camera",
        events: ["photo-captured"],
        available: async () => true,
        call: async (operation) => {
          calls.push(operation);
          return proposal;
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-camera",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-camera") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{
        id: string;
        userInitiated: boolean;
        userPresence: boolean;
        egress?: string;
      }>;
    }>;
  };
  const integration = listed.integrations?.[0];
  assert.deepEqual(integration?.events, ["photo-captured"]);
  assert.deepEqual(
    integration?.operations.map(({ id }) => id),
    ["status", "propose-capture", "capture", "read-capture"],
  );
  assert.equal(
    integration?.operations.find(({ id }) => id === "propose-capture")?.egress,
    "metadata-only",
  );
  assert.deepEqual(
    integration?.operations.find(({ id }) => id === "capture"),
    {
      id: "capture",
      access: "execute",
      userInitiated: true,
      userPresence: true,
      sensitive: true,
      egress: "none",
    },
  );
  assert.equal(
    integration?.operations.find(({ id }) => id === "read-capture")?.egress,
    "selected-data",
  );
  assert.equal(
    integration?.operations.some(({ id }) => id === "library"),
    false,
  );
  assert.equal(
    integration?.operations.some(({ id }) => id === "stream"),
    false,
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "propose-capture",
    payload: {
      integration: "camera-photo-library",
      operation: "propose-capture",
      args: {},
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "propose-capture")?.egress, "metadata-only");
  assert.deepEqual(resultFor(ws, "propose-capture")?.result, proposal);
  assert.deepEqual(calls, ["propose-capture"]);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "capture",
    payload: {
      integration: "camera-photo-library",
      operation: "capture",
      args: { proposalId: proposal.proposal.id },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "capture")?.error, "user_initiated_operation_required");
  assert.deepEqual(
    calls,
    ["propose-capture"],
    "remote capture must not reach the shutter provider",
  );
  client.stop();
});

test("a remotely callable voice stop returns metadata while voice start remains local-only", async () => {
  restoreWs = installFakeWebSocket();
  const calls: string[] = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "realtime-voice",
        shim: "realtime-voice/mobile-host-audio",
        available: async () => true,
        call: async (operation) => {
          calls.push(operation);
          return { captureEnabled: false };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "voice-start",
    payload: { integration: "realtime-voice", operation: "start", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "voice-start")?.error, "user_initiated_operation_required");
  assert.deepEqual(calls, []);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "voice-stop",
    payload: { integration: "realtime-voice", operation: "stop", args: {} },
  });
  await delay(0);
  assert.deepEqual(calls, ["stop"]);
  assert.deepEqual(resultFor(ws, "voice-stop"), {
    ok: true,
    integration: "realtime-voice",
    operation: "stop",
    bindingId: "mobile-host-audio",
    shim: "realtime-voice/mobile-host-audio",
    egress: "metadata-only",
    result: { captureEnabled: false },
  });
  client.stop();
});

test("Android media enrollment stays local while stop, playback reads, and transport retain bounded egress", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "media-session",
        shim: "media/android-session",
        events: ["playback-changed"],
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          if (operation === "now-playing") {
            return {
              revision: 7,
              sessions: [{ sessionId: "opaque-1", title: "Current title" }],
            };
          }
          if (operation === "transport") return { submitted: true };
          return { sharingEnabled: false, activeSessionCount: 0 };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-media",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-media") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{ id: string; egress?: string; userInitiated?: boolean }>;
    }>;
  };
  assert.deepEqual(listed.integrations?.[0]?.events, ["playback-changed"]);
  assert.deepEqual(
    listed.integrations?.[0]?.operations.map(({ id, egress, userInitiated }) => ({
      id,
      egress,
      userInitiated,
    })),
    [
      { id: "status", egress: "metadata-only", userInitiated: false },
      { id: "authorize", egress: "none", userInitiated: true },
      { id: "stop-sharing", egress: "metadata-only", userInitiated: false },
      { id: "now-playing", egress: "selected-data", userInitiated: false },
      { id: "transport", egress: "metadata-only", userInitiated: false },
    ],
  );

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "authorize-media",
    payload: { integration: "media-session", operation: "authorize", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "authorize-media")?.error, "user_initiated_operation_required");
  assert.deepEqual(calls, []);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "stop-media",
    payload: { integration: "media-session", operation: "stop-sharing", args: {} },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "read-media",
    payload: { integration: "media-session", operation: "now-playing", args: {} },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "transport-media",
    payload: {
      integration: "media-session",
      operation: "transport",
      args: { sessionId: "opaque-1", revision: 7, action: "pause" },
    },
  });
  await delay(0);

  assert.equal(resultFor(ws, "stop-media")?.egress, "metadata-only");
  assert.equal(resultFor(ws, "read-media")?.egress, "selected-data");
  assert.equal(resultFor(ws, "transport-media")?.egress, "metadata-only");
  assert.deepEqual(calls, [
    { operation: "stop-sharing", args: {} },
    { operation: "now-playing", args: {} },
    {
      operation: "transport",
      args: { sessionId: "opaque-1", revision: 7, action: "pause" },
    },
  ]);
  client.stop();
});

test("Android accessibility keeps enrollment local, stop remote-safe, and structure selected-data", async () => {
  restoreWs = installFakeWebSocket();
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "accessibility-automation",
        shim: "accessibility/android-mobile-control-session",
        available: async () => true,
        call: async (operation, args) => {
          calls.push({ operation, args });
          if (operation === "tree") {
            return {
              activePackageName: "com.example.allowed",
              source: "a11y-android",
              elements: [],
            };
          }
          return { sessionEnabled: false, allowedPackageCount: 0 };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integrations_list",
    requestId: "list-accessibility",
    payload: {},
  });
  await delay(0);
  const listed = resultFor(ws, "list-accessibility") as {
    integrations?: Array<{
      events: string[];
      operations: Array<{ id: string; egress?: string; userInitiated?: boolean }>;
    }>;
  };
  assert.deepEqual(listed.integrations?.[0]?.events, []);
  assert.deepEqual(
    listed.integrations?.[0]?.operations.map(({ id }) => id),
    ["status", "authorize", "start-session", "stop-session", "tree", "interact"],
  );
  assert.equal(
    listed.integrations?.[0]?.operations.find(({ id }) => id === "tree")?.egress,
    "selected-data",
  );

  for (const operation of ["authorize", "start-session"]) {
    ws.pushMessage({
      type: "control",
      action: "edge_integration_call",
      requestId: operation,
      payload: { integration: "accessibility-automation", operation, args: {} },
    });
    await delay(0);
    assert.equal(resultFor(ws, operation)?.error, "user_initiated_operation_required");
  }
  assert.deepEqual(calls, []);

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "stop-accessibility",
    payload: {
      integration: "accessibility-automation",
      operation: "stop-session",
      args: {},
    },
  });
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "tree-accessibility",
    payload: { integration: "accessibility-automation", operation: "tree", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "stop-accessibility")?.egress, "metadata-only");
  assert.equal(resultFor(ws, "tree-accessibility")?.egress, "selected-data");
  assert.deepEqual(calls, [
    { operation: "stop-session", args: {} },
    { operation: "tree", args: {} },
  ]);
  client.stop();
});

test("a no-egress binding cannot return provider data to the cloud", async () => {
  restoreWs = installFakeWebSocket();
  let invoked = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "phone-telephony",
        shim: "phone-telephony/apple-call-directory",
        available: async () => true,
        call: async () => {
          invoked = true;
          return { private: "must-not-egress" };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "status",
    payload: { integration: "phone-telephony", operation: "status", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "status")?.error, "edge_integration_egress_forbidden");
  assert.equal(invoked, false);
  client.stop();
});

test("an undeclared shim cannot widen a semantic integration", async () => {
  restoreWs = installFakeWebSocket();
  let invoked = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "apple-health",
        shim: "apple-health/unmanifested-privileged-shim",
        available: async () => true,
        call: async () => {
          invoked = true;
          return { leaked: true };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "call",
    payload: { integration: "apple-health", operation: "summary", args: {} },
  });
  await delay(0);
  assert.equal(resultFor(ws, "call")?.error, "edge_integration_operation_not_compiled");
  assert.equal(invoked, false);
  client.stop();
});

test("edge integration events become structured streams and unsubscribe on stop", async () => {
  restoreWs = installFakeWebSocket();
  type TestEvent = {
    event: string;
    payload: Record<string, unknown>;
    observedAt?: number;
    id?: string;
  };
  let emit: ((event: TestEvent) => void) | undefined;
  let unsubscribed = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "notification-center",
        shim: "notifications/android-listener",
        events: ["posted"],
        available: async () => true,
        call: async () => ({}),
        subscribe: async (listener) => {
          emit = listener;
          return () => {
            unsubscribed = true;
          };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  await delay(0);
  const ws = FakeWebSocket.last();
  const channels = ws
    .outbound<{ type: string; channels?: Array<{ channelId: string; kind: string }> }>()
    .filter((message) => message.type === "channels")
    .at(-1)?.channels;
  assert.ok(
    channels?.some(
      (channel) =>
        channel.channelId === "integration:notification-center" &&
        channel.kind === "integration-event",
    ),
  );

  assert.ok(emit);
  emit({
    event: "posted",
    payload: { packageName: "com.example.chat", title: "New message" },
    observedAt: 456,
    id: "sample-1",
  });
  const message = ws
    .outbound<{ type: string; channelId?: string; kind?: string; format?: string; url?: string }>()
    .find(
      (candidate) =>
        candidate.type === "data" && candidate.channelId === "integration:notification-center",
    );
  assert.equal(message?.kind, "integration-event");
  assert.equal(message?.format, "edge-event-v1");
  const body = JSON.parse(Buffer.from(message!.url!.split(",")[1]!, "base64").toString("utf8"));
  assert.deepEqual(body, {
    integration: "notification-center",
    event: "posted",
    payload: { packageName: "com.example.chat", title: "New message" },
    observedAt: 456,
    id: "sample-1",
    bindingId: "android-listener",
    shim: "notifications/android-listener",
  });

  client.stop();
  assert.equal(unsubscribed, true);
});

test("edge integration events subscribe every available shim and preserve binding identity", async () => {
  restoreWs = installFakeWebSocket();
  type TestEvent = {
    event: string;
    payload: Record<string, unknown>;
    observedAt?: number;
    id?: string;
  };
  const emitters = new Map<string, (event: TestEvent) => void>();
  const unsubscribed: string[] = [];
  const errors: string[] = [];
  const provider = (
    shim: string,
    subscribe: "fail" | ((listener: (event: TestEvent) => void) => () => void),
  ): EdgeIntegrationProvider => ({
    id: "nearby-hardware",
    shim,
    events: ["embodiment-data"],
    available: async () => true,
    call: async () => ({}),
    subscribe: async (listener) => {
      if (subscribe === "fail") throw new Error(`subscribe failed: ${shim}`);
      return subscribe(listener);
    },
  });
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "edge" },
    edgeIntegrations: [
      provider("hardware/mobile-ble-read-session", (listener) => {
        emitters.set("mobile-ble-read-session", listener);
        return () => unsubscribed.push("mobile-ble-read-session");
      }),
      provider("hardware/mobile-nearby", "fail"),
      provider("hardware/desktop-peripherals", (listener) => {
        emitters.set("desktop-peripherals", listener);
        return () => unsubscribed.push("desktop-peripherals");
      }),
    ],
    fetchImpl: globalThis.fetch,
    onError: (error) => errors.push(String(error)),
  });
  await client.start();
  await delay(0);
  await delay(0);
  const ws = FakeWebSocket.last();

  assert.deepEqual([...emitters.keys()].sort(), ["desktop-peripherals", "mobile-ble-read-session"]);
  emitters.get("mobile-ble-read-session")!({
    event: "embodiment-data",
    payload: { capabilityId: "opaque-mobile" },
    observedAt: 100,
  });
  emitters.get("desktop-peripherals")!({
    event: "embodiment-data",
    payload: { capabilityId: "opaque-desktop" },
    observedAt: 200,
  });

  const documents = ws
    .outbound<{ type: string; channelId?: string; url?: string }>()
    .filter(
      (message) =>
        message.type === "data" &&
        message.channelId === "integration:nearby-hardware" &&
        message.url,
    )
    .map((message) =>
      JSON.parse(Buffer.from(message.url!.split(",")[1]!, "base64").toString("utf8")),
    );
  assert.deepEqual(
    documents.map(({ bindingId, shim }) => ({ bindingId, shim })),
    [
      {
        bindingId: "mobile-ble-read-session",
        shim: "hardware/mobile-ble-read-session",
      },
      {
        bindingId: "desktop-peripherals",
        shim: "hardware/desktop-peripherals",
      },
    ],
  );
  assert.ok(errors.some((error) => /subscribe failed: hardware\/mobile-nearby/.test(error)));

  client.stop();
  assert.deepEqual(unsubscribed.sort(), ["desktop-peripherals", "mobile-ble-read-session"]);
});

test("edge integration streams reject malformed, circular, and oversized events", async () => {
  restoreWs = installFakeWebSocket();
  type TestEvent = {
    event: string;
    payload: Record<string, unknown>;
    observedAt?: number;
    id?: string;
  };
  let emit: ((event: TestEvent) => void) | undefined;
  const errors: string[] = [];
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "notification-center",
        shim: "notifications/android-listener",
        events: ["posted"],
        available: async () => true,
        call: async () => ({}),
        subscribe: (listener) => {
          emit = listener;
          return () => {};
        },
      },
    ],
    fetchImpl: globalThis.fetch,
    onError: (error) => errors.push(String(error)),
  });
  await client.start();
  await delay(0);
  await delay(0);
  const ws = FakeWebSocket.last();
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  emit!({ event: "removed", payload: {} });
  emit!({ event: "posted", payload: [] as unknown as Record<string, unknown> });
  emit!({ event: "posted", payload: circular });
  emit!({ event: "posted", payload: { text: "💥".repeat(40_000) } });
  emit!({
    event: "posted",
    payload: {},
    id: 42,
  } as unknown as TestEvent);

  assert.equal(
    ws
      .outbound<{ type: string; channelId?: string }>()
      .filter(
        (message) =>
          message.type === "data" && message.channelId === "integration:notification-center",
      ).length,
    0,
  );
  assert.ok(errors.some((error) => error.includes("invalid or undeclared")));
  assert.ok(errors.some((error) => error.includes("non-object payload")));
  assert.ok(errors.some((error) => error.includes("non-serializable")));
  assert.ok(errors.some((error) => error.includes("exceeded 64 KiB")));
  assert.ok(errors.some((error) => error.includes("non-string event id")));
  client.stop();
});

test("edge integration calls bound and normalize provider results before socket egress", async () => {
  restoreWs = installFakeWebSocket();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/t", token: "tok", embodimentId: "phone" },
    edgeIntegrations: [
      {
        id: "apple-health",
        shim: "apple-health/react-native",
        available: async () => true,
        call: async (_operation, args) => {
          if (args.mode === "circular") return circular;
          if (args.mode === "large") return { text: "x".repeat(1024 * 1024 + 1) };
          return { observedAt: new Date(0), value: 7 };
        },
      },
    ],
    fetchImpl: globalThis.fetch,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();

  for (const [requestId, mode] of [
    ["circular", "circular"],
    ["large", "large"],
    ["valid", "valid"],
  ] as const) {
    ws.pushMessage({
      type: "control",
      action: "edge_integration_call",
      requestId,
      payload: {
        integration: "apple-health",
        operation: "summary",
        args: { mode },
      },
    });
    await delay(0);
  }

  assert.equal(resultFor(ws, "circular")?.error, "edge_integration_failed");
  assert.equal(resultFor(ws, "circular")?.detail, "edge_integration_result_not_serializable");
  assert.equal(resultFor(ws, "large")?.error, "edge_integration_failed");
  assert.equal(resultFor(ws, "large")?.detail, "edge_integration_result_too_large");
  assert.deepEqual(resultFor(ws, "valid")?.result, {
    observedAt: "1970-01-01T00:00:00.000Z",
    value: 7,
  });

  ws.pushMessage({
    type: "control",
    action: "edge_integration_call",
    requestId: "large-args",
    payload: {
      integration: "apple-health",
      operation: "summary",
      args: { query: "x".repeat(64 * 1024 + 1) },
    },
  });
  await delay(0);
  assert.equal(resultFor(ws, "large-args")?.error, "edge_integration_args_too_large");
  client.stop();
});
