/**
 * Native-messaging transport tests (docs/architecture/platform/SURFACES.md §2b):
 *  - framing: length-prefixed (4-byte LE) JSON encode/decode across arbitrary chunk boundaries;
 *  - install: manifest registration into a temp dir override (content + idempotence);
 *  - the REAL relay: spawn native-host.ts with a fake-extension stdio harness on one side and the
 *    daemon's ExtensionBridge socket on the other, and round-trip a request both directions.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import type { EdgeIntegrationEvent } from "@commandagi/host-core";

import {
  BROWSER_CLIPBOARD_GRANT_TTL_MS,
  ExtensionBridge,
  ExtensionBrowserClipboardProvider,
  ExtensionBrowserContextProvider,
  ExtensionTabProvider,
  ExtensionUserNotificationsProvider,
  ExtensionWhatsAppWebProvider,
  mapBrowserContextOperation,
  mapBrowserClipboardOperation,
  mapExtensionUserNotificationOperation,
  mapWhatsAppWebOperation,
  MAX_BROWSER_CLIPBOARD_CODE_POINTS,
  MAX_BROWSER_CLIPBOARD_UTF8_BYTES,
  normalizeBrowserClipboardText,
  normalizeExtensionUserNotificationMetadata,
  normalizeExtensionUserNotificationsStatus,
  type BrowserExtensionEvent,
  type ExtensionIntegrationEvent,
} from "./bridge.js";
import { encodeFrame, FrameDecoder } from "./framing.js";
import { buildManifest, NATIVE_HOST_NAME, registerNativeHost } from "./install.js";

interface CapabilityContract {
  DESTRUCTIVE_METHODS: Set<string>;
  OPTIONAL_PERMISSIONS: string[];
  OPTIONAL_ORIGINS: string[];
  capabilityForMethod(method: string): string | null;
  permissionPlan(
    capabilities: string[],
    origins?: string[],
  ): {
    permissions: string[];
    origins: string[];
  };
  publicCatalog(): Array<{ id: string; origins?: string[]; operations: string[] }>;
}

function productionCapabilityContract(): CapabilityContract {
  const source = readFileSync(
    fileURLToPath(new URL("../../extension/capabilities.js", import.meta.url)),
    "utf8",
  );
  const context: { CommandAgiBrowserCapabilities?: CapabilityContract } = {};
  runInNewContext(source, context, { filename: "capabilities.js" });
  assert.ok(context.CommandAgiBrowserCapabilities);
  return context.CommandAgiBrowserCapabilities;
}

test("manifest installs with only the core local bridge and per-tab permissions", () => {
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../extension/manifest.json", import.meta.url)), "utf8"),
  ) as {
    permissions: string[];
    optional_permissions: string[];
    optional_host_permissions: string[];
    incognito: string;
  };
  assert.deepEqual(manifest.permissions.sort(), [
    "activeTab",
    "alarms",
    "nativeMessaging",
    "offscreen",
    "scripting",
    "storage",
  ]);
  assert.ok(!manifest.permissions.includes("tabs"));
  assert.ok(!manifest.permissions.includes("history"));
  assert.deepEqual(manifest.optional_host_permissions.sort(), ["http://*/*", "https://*/*"]);
  assert.equal(manifest.incognito, "not_allowed");
});

test("production capability contract creates least-privilege permission plans", () => {
  const contract = productionCapabilityContract();
  assert.equal(contract.capabilityForMethod("history.search"), "history");
  assert.equal(contract.capabilityForMethod("page.extract"), "page");
  assert.equal(contract.capabilityForMethod("cookies.getAll"), null, "credential APIs stay absent");
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(contract.permissionPlan(["tabs", "bookmarks"], ["https://example.com/*"])),
    ),
    {
      permissions: ["bookmarks", "tabGroups", "tabs"],
      origins: ["https://example.com/*"],
    },
  );
  assert.throws(
    () => contract.permissionPlan(["history"], ["file:///*"]),
    /unsupported site origin/,
  );
  assert.throws(() => contract.permissionPlan(["cookies"]), /unknown browser capability/);
  assert.deepEqual(JSON.parse(JSON.stringify(contract.permissionPlan(["whatsapp"]))), {
    permissions: [],
    origins: ["https://web.whatsapp.com/*"],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(contract.permissionPlan(["clipboard-write"]))), {
    permissions: ["clipboardWrite"],
    origins: [],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(contract.permissionPlan(["clipboard-read"]))), {
    permissions: ["clipboardRead"],
    origins: [],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(contract.permissionPlan(["user-notifications"]))), {
    permissions: ["notifications"],
    origins: [],
  });
  assert.equal(contract.capabilityForMethod("clipboard.status"), null);
  assert.equal(contract.capabilityForMethod("clipboard.write"), "clipboard-write");
  assert.equal(contract.capabilityForMethod("clipboard.consumeSelection"), "clipboard-read");
  assert.equal(contract.capabilityForMethod("clipboard.read"), null);
  assert.equal(contract.DESTRUCTIVE_METHODS.has("whatsapp.send"), true);
  const operations = new Set(contract.publicCatalog().flatMap((item) => item.operations));
  for (const required of [
    "tabs.list",
    "windows.list",
    "groups.list",
    "bookmarks.search",
    "history.search",
    "downloads.search",
    "sessions.recent",
    "clipboard.consumeSelection",
    "clipboard.write",
    "notifications.status",
    "notifications.show",
    "notifications.active",
    "notifications.close",
    "notifications.disconnect",
    "page.extract",
    "page.act",
    "whatsapp.status",
    "whatsapp.threads",
    "whatsapp.send",
  ]) {
    assert.ok(operations.has(required), `missing ${required}`);
  }
});

test("semantic browser-context operations dispatch only through fixed extension RPCs", () => {
  assert.deepEqual(mapBrowserContextOperation("tabs", { action: "windows.list" }), {
    method: "windows.list",
    params: {},
  });
  assert.deepEqual(mapBrowserContextOperation("page", { tabId: 7 }), {
    method: "page.extract",
    params: { tabId: 7 },
  });
  assert.deepEqual(
    mapBrowserContextOperation("interact", {
      action: "setValue",
      tabId: 7,
      selector: "#subject",
      value: "Hello",
    }),
    {
      method: "page.act",
      params: {
        action: "setValue",
        tabId: 7,
        selector: "#subject",
        value: "Hello",
      },
    },
  );
  const workerSource = readFileSync(
    fileURLToPath(new URL("../../extension/background.js", import.meta.url)),
    "utf8",
  );
  assert.doesNotMatch(workerSource, /chrome\.(cookies|storage)/);
  assert.match(workerSource, /conversation_required:must_exactly_match_the_open_conversation/);
  assert.match(workerSource, /whatsapp_send_requires_explicit_tabId/);
  assert.match(workerSource, /composer_not_empty/);
  assert.doesNotMatch(workerSource, /recipient_mismatch:open=/);
  assert.deepEqual(
    mapBrowserContextOperation("library-write", {
      action: "bookmarks.remove",
      id: "42",
      confirmed: true,
    }),
    {
      method: "bookmarks.remove",
      params: { id: "42", confirmed: true },
    },
  );
  assert.throws(
    () => mapBrowserContextOperation("library", { action: "cookies.search" }),
    /unsupported_browser_context_action/,
  );
  assert.throws(
    () => mapBrowserContextOperation("authorize", {}),
    /unsupported_browser_context_operation/,
  );
});

test("browser clipboard provider consumes only fresh local grants and keeps metadata content-free", async () => {
  const now = Date.now();
  const grant = {
    grantId: "clipboard-grant-0123456789abcdef0123456789abcdef",
    createdAt: now,
    expiresAt: now + BROWSER_CLIPBOARD_GRANT_TTL_MS,
    mediaType: "text/plain" as const,
    codePoints: 4,
    utf8Bytes: 5,
  };
  assert.deepEqual(mapBrowserClipboardOperation("status", {}), {
    method: "clipboard.status",
    params: {},
  });
  assert.deepEqual(mapBrowserClipboardOperation("read-selection", { grantId: grant.grantId }), {
    method: "clipboard.consumeSelection",
    params: { grantId: grant.grantId },
  });
  assert.deepEqual(
    mapBrowserClipboardOperation("write-clipboard", {
      text: "Cafe\u0301\r\nready",
    }),
    {
      method: "clipboard.write",
      params: { text: "Café\nready" },
    },
  );
  assert.throws(
    () => mapBrowserClipboardOperation("select-clipboard", {}),
    /user_initiated_operation_required/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("read-selection", { grantId: "AA:BB" }),
    /clipboard_grant_id_invalid/,
  );
  assert.throws(
    () =>
      mapBrowserClipboardOperation("read-selection", {
        grantId: grant.grantId,
        text: "must not be accepted",
      }),
    /clipboard_payload_unsupported/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("write-clipboard", { text: "ok", html: "<b>ok</b>" }),
    /clipboard_payload_unsupported/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("status", { origins: ["https://example.com"] }),
    /clipboard_payload_unsupported/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("write-clipboard", { text: "x".repeat(4_001) }),
    /clipboard_text_invalid/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("write-clipboard", { text: "😀".repeat(3_073) }),
    /clipboard_text_invalid/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("write-clipboard", { text: "safe\u202eunsafe" }),
    /clipboard_text_invalid/,
  );
  assert.throws(
    () => mapBrowserClipboardOperation("write-clipboard", { text: "unpaired\ud800" }),
    /clipboard_text_invalid/,
  );
  assert.deepEqual(normalizeBrowserClipboardText("Café"), {
    text: "Café",
    codePoints: 4,
    sizeBytes: 5,
  });
  assert.equal(MAX_BROWSER_CLIPBOARD_CODE_POINTS, 4_000);
  assert.equal(MAX_BROWSER_CLIPBOARD_UTF8_BYTES, 12_288);
  assert.equal(BROWSER_CLIPBOARD_GRANT_TTL_MS, 5 * 60 * 1_000);

  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let integrationListener: ((event: ExtensionIntegrationEvent) => void) | undefined;
  const requester = {
    connected: () => true,
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      return (
        method === "clipboard.status"
          ? {
              clipboardReadGranted: true,
              clipboardWriteGranted: true,
              pendingGrant: { ...grant, text: "status must not leak me" },
              clipboardText: "status must not leak me",
            }
          : method === "clipboard.consumeSelection"
            ? { ...grant, text: "Cafe\u0301", nativeDetail: "must not escape" }
            : true
      ) as T;
    },
    subscribe(): () => void {
      return () => {};
    },
    subscribeIntegration(
      integration: string,
      listener: (event: ExtensionIntegrationEvent) => void,
    ): () => void {
      assert.equal(integration, "clipboard-share");
      integrationListener = listener;
      return () => {
        integrationListener = undefined;
      };
    },
  };
  const provider = new ExtensionBrowserClipboardProvider(requester);
  assert.equal(provider.id, "clipboard-share");
  assert.equal(provider.shim, "clipboard-share/browser-clipboard");
  assert.equal(await provider.available(), true);
  const status = await provider.call("status", {});
  assert.deepEqual(status, {
    provider: "chromium-offscreen-clipboard",
    platformSupported: true,
    clipboardReadGranted: true,
    clipboardWriteGranted: true,
    readAvailable: true,
    writeAvailable: true,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: 4_000,
    maxUtf8Bytes: 12_288,
    persistence: "none",
    pendingGrant: grant,
  });
  assert.doesNotMatch(
    JSON.stringify(status),
    /status must not leak me|permissions|origins|clipboardText|content|history/iu,
  );
  assert.deepEqual(await provider.call("read-selection", { grantId: grant.grantId }), {
    ...grant,
    text: "Café",
  });
  assert.deepEqual(await provider.call("write-clipboard", { text: "Café" }), {
    written: true,
    mediaType: "text/plain",
    codePoints: 4,
    utf8Bytes: 5,
  });
  await assert.rejects(provider.call("select-clipboard", {}), /user_initiated_operation_required/);

  const events: EdgeIntegrationEvent[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  integrationListener?.({
    integration: "clipboard-share",
    event: "clipboard-selection-ready",
    payload: { grant: { ...grant, text: "event must not leak me" }, content: "also secret" },
    observedAt: now + 1,
    id: "untrusted-id-with-secret",
  });
  assert.deepEqual(events, [
    {
      event: "clipboard-selection-ready",
      payload: { grant },
      observedAt: now + 1,
      id: `clipboard-selection-ready:${grant.grantId}`,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(events), /event must not leak me|also secret|untrusted/);
  integrationListener?.({
    integration: "clipboard-share",
    event: "clipboard-selection-ready",
    payload: {
      grant: {
        ...grant,
        grantId: "malformed",
      },
    },
  });
  assert.equal(events.length, 1);
  unsubscribe();

  assert.deepEqual(calls, [
    { method: "clipboard.status", params: undefined },
    { method: "clipboard.status", params: {} },
    { method: "clipboard.consumeSelection", params: { grantId: grant.grantId } },
    { method: "clipboard.write", params: { text: "Café" } },
  ]);

  const revokedProvider = new ExtensionBrowserClipboardProvider({
    ...requester,
    async request<T>(method: string): Promise<T> {
      return (
        method === "clipboard.status"
          ? {
              clipboardReadGranted: true,
              clipboardWriteGranted: false,
              pendingGrant: null,
            }
          : true
      ) as T;
    },
  });
  assert.equal(await revokedProvider.available(), true);
  assert.deepEqual(await revokedProvider.call("status", {}), {
    provider: "chromium-offscreen-clipboard",
    platformSupported: true,
    clipboardReadGranted: true,
    clipboardWriteGranted: false,
    readAvailable: false,
    writeAvailable: false,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: 4_000,
    maxUtf8Bytes: 12_288,
    persistence: "none",
    pendingGrant: null,
  });

  const malformedProvider = new ExtensionBrowserClipboardProvider({
    ...requester,
    async request<T>(method: string): Promise<T> {
      return (
        method === "clipboard.status"
          ? {
              clipboardReadGranted: true,
              clipboardWriteGranted: false,
              pendingGrant: { ...grant, expiresAt: grant.createdAt },
            }
          : { ...grant, codePoints: 3, text: "Café" }
      ) as T;
    },
  });
  await assert.rejects(malformedProvider.call("status", {}), /browser_clipboard_status_invalid/);
  await assert.rejects(
    malformedProvider.call("read-selection", { grantId: grant.grantId }),
    /browser_clipboard_selection_invalid/,
  );

  const staleGrant = {
    ...grant,
    createdAt: now - BROWSER_CLIPBOARD_GRANT_TTL_MS,
    expiresAt: now - 1,
  };
  const staleProvider = new ExtensionBrowserClipboardProvider({
    ...requester,
    async request<T>(method: string): Promise<T> {
      if (method === "clipboard.status") {
        return {
          clipboardReadGranted: true,
          clipboardWriteGranted: true,
          pendingGrant: staleGrant,
        } as T;
      }
      if (method === "clipboard.consumeSelection") {
        throw new Error("clipboard_grant_missing_or_expired");
      }
      return true as T;
    },
  });
  await assert.rejects(staleProvider.call("status", {}), /browser_clipboard_status_invalid/);
  await assert.rejects(
    staleProvider.call("read-selection", { grantId: grant.grantId }),
    /clipboard_grant_missing_or_expired/,
  );

  const futureDatedProvider = new ExtensionBrowserClipboardProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return {
        clipboardReadGranted: true,
        clipboardWriteGranted: false,
        pendingGrant: {
          ...grant,
          createdAt: now + BROWSER_CLIPBOARD_GRANT_TTL_MS,
          expiresAt: now + 2 * BROWSER_CLIPBOARD_GRANT_TTL_MS,
        },
      } as T;
    },
  });
  await assert.rejects(futureDatedProvider.call("status", {}), /browser_clipboard_status_invalid/);

  const writeOnlyStatus = await new ExtensionBrowserClipboardProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return {
        clipboardReadGranted: false,
        clipboardWriteGranted: true,
        pendingGrant: null,
      } as T;
    },
  }).call("status", {});
  assert.deepEqual(
    {
      readAvailable: (writeOnlyStatus as { readAvailable: boolean }).readAvailable,
      writeAvailable: (writeOnlyStatus as { writeAvailable: boolean }).writeAvailable,
      clipboardReadGranted: (writeOnlyStatus as { clipboardReadGranted: boolean })
        .clipboardReadGranted,
      clipboardWriteGranted: (writeOnlyStatus as { clipboardWriteGranted: boolean })
        .clipboardWriteGranted,
    },
    {
      readAvailable: false,
      writeAvailable: true,
      clipboardReadGranted: false,
      clipboardWriteGranted: true,
    },
  );

  const workerSource = readFileSync(
    fileURLToPath(new URL("../../extension/background.js", import.meta.url)),
    "utf8",
  );
  const offscreenSource = readFileSync(
    fileURLToPath(new URL("../../extension/offscreen.js", import.meta.url)),
    "utf8",
  );
  const hostSource = readFileSync(fileURLToPath(new URL("../host.ts", import.meta.url)), "utf8");
  assert.match(workerSource, /case "clipboard\.consumeSelection":/);
  assert.doesNotMatch(workerSource, /case "clipboard\.read":/);
  assert.match(workerSource, /MAX_CLIPBOARD_CODE_POINTS = 4000/);
  assert.match(workerSource, /MAX_CLIPBOARD_UTF8_BYTES = 12288/);
  assert.match(workerSource, /message\?\.type === "cagi\.clipboard\.selectLocal"/);
  assert.match(workerSource, /function consumeClipboardSelection\(params\)/);
  assert.match(offscreenSource, /sender\.id !== chrome\.runtime\.id/);
  assert.match(hostSource, /new ExtensionBrowserClipboardProvider\(this\.extensionBridge\)/);
});

test("browser context provider is discoverable, semantic, and forwards declared events", async () => {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let listener: ((event: BrowserExtensionEvent) => void) | undefined;
  const requester = {
    connected: () => true,
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      return (method === "ping" ? "pong" : { method, params }) as T;
    },
    subscribe(next: (event: BrowserExtensionEvent) => void): () => void {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    subscribeIntegration(): () => void {
      return () => {};
    },
  };
  const provider = new ExtensionBrowserContextProvider(requester);
  assert.equal(provider.id, "browser-context");
  assert.equal(provider.shim, "browser/context-extension");
  assert.equal(await provider.available(), true);
  assert.deepEqual(await provider.call("tabs", { action: "current" }), {
    method: "tabs.current",
    params: {},
  });
  assert.deepEqual(
    calls.map((call) => call.method),
    ["ping", "tabs.current"],
  );

  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  listener?.({ event: "tab-changed", payload: { tabId: 7 }, observedAt: 123 });
  assert.deepEqual(events, [{ event: "tab-changed", payload: { tabId: 7 }, observedAt: 123 }]);
  unsubscribe();
  assert.equal(listener, undefined);
});

function extensionNotificationsStatus(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    provider: "chromium-extension-notifications",
    platformSupported: true,
    permissionGranted: true,
    browserPermissionLevel: "granted",
    enabled: true,
    soundEnabled: false,
    previewMode: "generic",
    activeCount: 0,
    maxActive: 16,
    minuteLimit: 3,
    hourLimit: 20,
    delivery: "best-effort-submission",
    persistence: "extension-memory-only",
    ...overrides,
  };
}

function extensionNotificationMetadata(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    notificationId: "user-notification-0123456789abcdef0123456789abcdef",
    createdAt: Date.now() - 10,
    submitted: true,
    mediaType: "text/plain",
    titleCodePoints: 4,
    bodyCodePoints: 4,
    utf8Bytes: 9,
    silent: true,
    ...overrides,
  };
}

test("extension notification operations map only exact, locally authorized RPCs", () => {
  assert.deepEqual(mapExtensionUserNotificationOperation("status", {}), {
    method: "notifications.status",
    params: {},
  });
  assert.deepEqual(
    mapExtensionUserNotificationOperation("show", {
      requestId: "build:1",
      title: "Cafe\u0301",
      body: "Done\r\n",
    }),
    {
      method: "notifications.show",
      params: {
        requestId: "build:1",
        title: "Café",
        body: "Done\n",
        silent: true,
      },
    },
  );
  assert.deepEqual(mapExtensionUserNotificationOperation("active", {}), {
    method: "notifications.active",
    params: {},
  });
  assert.deepEqual(
    mapExtensionUserNotificationOperation("close", {
      notificationId: "user-notification-0123456789abcdef0123456789abcdef",
    }),
    {
      method: "notifications.close",
      params: {
        notificationId: "user-notification-0123456789abcdef0123456789abcdef",
      },
    },
  );
  assert.deepEqual(mapExtensionUserNotificationOperation("disconnect", {}), {
    method: "notifications.disconnect",
    params: {},
  });
  assert.throws(
    () => mapExtensionUserNotificationOperation("authorize", {}),
    /user_initiated_operation_required/,
  );
  assert.throws(
    () => mapExtensionUserNotificationOperation("show", { requestId: "x", title: "ok", raw: true }),
    /payload_unsupported/,
  );
  assert.throws(
    () =>
      mapExtensionUserNotificationOperation("close", {
        notificationId: "another-app-notification",
      }),
    /user_notification_id_invalid/,
  );
  assert.throws(
    () => mapExtensionUserNotificationOperation("show", { requestId: "x", title: "bad\u202etext" }),
    /user_notification_payload_invalid/,
  );
});

test("extension notification provider returns bounded metadata and never raw content", async () => {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let listener: ((event: ExtensionIntegrationEvent) => void) | undefined;
  const first = extensionNotificationMetadata({
    privateTitle: "must not escape",
    privateBody: "must not escape either",
  });
  const requester = {
    connected: () => true,
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      if (method === "notifications.status" || method === "notifications.disconnect") {
        return extensionNotificationsStatus() as T;
      }
      if (method === "notifications.show") return first as T;
      if (method === "notifications.active") {
        return {
          notifications: [first],
          activeCount: 1,
          rawBrowserHistory: "must not escape",
        } as T;
      }
      if (method === "notifications.close") {
        return {
          notificationId: params?.notificationId,
          closeRequested: true,
          browserResult: "must not escape",
        } as T;
      }
      throw new Error("unexpected method");
    },
    subscribe(): () => void {
      return () => {};
    },
    subscribeIntegration(
      integration: string,
      next: (event: ExtensionIntegrationEvent) => void,
    ): () => void {
      assert.equal(integration, "user-notifications");
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  const provider = new ExtensionUserNotificationsProvider(requester);
  assert.equal(provider.id, "user-notifications");
  assert.equal(provider.shim, "user-notifications/chromium-extension");
  assert.deepEqual(provider.events, ["activated", "closed", "delivery-failed"]);
  assert.equal(await provider.available(), true);
  const status = await provider.call("status", {});
  assert.deepEqual(status, extensionNotificationsStatus());
  const shown = await provider.call("show", {
    requestId: "notify-1",
    title: "Café",
    body: "Done",
  });
  assert.deepEqual(shown, {
    notificationId: first.notificationId,
    createdAt: first.createdAt,
    submitted: true,
    mediaType: "text/plain",
    titleCodePoints: 4,
    bodyCodePoints: 4,
    utf8Bytes: 9,
    silent: true,
  });
  const active = await provider.call("active", {});
  assert.deepEqual(active, { notifications: [shown], activeCount: 1 });
  assert.deepEqual(await provider.call("close", { notificationId: first.notificationId }), {
    notificationId: first.notificationId,
    closeRequested: true,
  });
  assert.deepEqual(await provider.call("disconnect", {}), extensionNotificationsStatus());
  assert.doesNotMatch(
    JSON.stringify({ status, shown, active }),
    /must not escape|privateTitle|privateBody|rawBrowserHistory|browserResult/iu,
  );
  assert.deepEqual(
    calls.map(({ method }) => method),
    [
      "notifications.status",
      "notifications.status",
      "notifications.show",
      "notifications.active",
      "notifications.close",
      "notifications.disconnect",
    ],
  );

  const events: EdgeIntegrationEvent[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  const createdAt = Date.now() - 20;
  listener?.({
    integration: "user-notifications",
    event: "activated",
    payload: {
      notificationId: first.notificationId,
      createdAt,
      title: "must not escape",
      body: "must not escape",
    },
    observedAt: createdAt + 1,
    id: "hostile-secret-id",
  });
  listener?.({
    integration: "user-notifications",
    event: "closed",
    payload: { notificationId: "hostile", createdAt, body: "secret" },
  });
  listener?.({
    integration: "user-notifications",
    event: "other-event",
    payload: { notificationId: first.notificationId, createdAt },
  });
  assert.deepEqual(events, [
    {
      event: "activated",
      payload: { notificationId: first.notificationId, createdAt },
      observedAt: createdAt + 1,
      id: `activated:${first.notificationId}`,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(events), /secret|hostile/iu);
  unsubscribe();
  assert.equal(listener, undefined);
});

test("extension notification provider rejects hostile replies and masks extension errors", async () => {
  assert.throws(
    () =>
      normalizeExtensionUserNotificationsStatus(extensionNotificationsStatus({ activeCount: 17 })),
    /status_invalid/,
  );
  assert.throws(
    () =>
      normalizeExtensionUserNotificationsStatus(
        extensionNotificationsStatus({
          permissionGranted: false,
          browserPermissionLevel: "granted",
          enabled: false,
        }),
      ),
    /status_invalid/,
  );
  assert.deepEqual(
    normalizeExtensionUserNotificationsStatus(
      extensionNotificationsStatus({
        browserPermissionLevel: "not-granted",
        enabled: false,
      }),
    ).browserPermissionLevel,
    "not-granted",
  );
  const osDeniedProvider = new ExtensionUserNotificationsProvider({
    connected: () => true,
    async request<T>(): Promise<T> {
      return extensionNotificationsStatus({
        browserPermissionLevel: "not-granted",
        enabled: false,
      }) as T;
    },
    subscribe: () => () => {},
    subscribeIntegration: () => () => {},
  });
  assert.equal(
    await osDeniedProvider.available(),
    true,
    "OS denial remains a callable binding whose status can explain the local state",
  );
  for (const bad of [
    extensionNotificationMetadata({ notificationId: "other-app-id" }),
    extensionNotificationMetadata({ createdAt: Date.now() + 60_000 }),
    extensionNotificationMetadata({ titleCodePoints: 0 }),
    extensionNotificationMetadata({ bodyCodePoints: 161 }),
    extensionNotificationMetadata({ utf8Bytes: 241 }),
    extensionNotificationMetadata({ silent: "yes" }),
  ]) {
    assert.throws(() => normalizeExtensionUserNotificationMetadata(bad), /metadata_invalid/);
  }

  let calls = 0;
  const requester = {
    connected: () => true,
    async request<T>(): Promise<T> {
      calls += 1;
      throw new Error("raw browser profile path and private title");
    },
    subscribe(): () => void {
      return () => {};
    },
    subscribeIntegration(): () => void {
      return () => {};
    },
  };
  const provider = new ExtensionUserNotificationsProvider(requester);
  assert.equal(await provider.available(), false);
  await assert.rejects(
    provider.call("show", { requestId: "x", title: "ok" }),
    (error: Error) =>
      error.message === "browser_user_notifications_show_failed" &&
      !/profile|private|title/iu.test(error.message),
  );
  const beforeAuthorize = calls;
  await assert.rejects(provider.call("authorize", {}), /user_initiated_operation_required/);
  assert.equal(calls, beforeAuthorize, "remote authorize must fail before any extension request");

  const invalidActive = new ExtensionUserNotificationsProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return {
        notifications: [extensionNotificationMetadata(), extensionNotificationMetadata()],
        activeCount: 2,
      } as T;
    },
  });
  await assert.rejects(
    invalidActive.call("active", {}),
    /browser_user_notifications_active_failed/,
  );

  const mismatchedShow = new ExtensionUserNotificationsProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return extensionNotificationMetadata({ titleCodePoints: 3 }) as T;
    },
  });
  await assert.rejects(
    mismatchedShow.call("show", {
      requestId: "mismatch",
      title: "Café",
      body: "Done",
    }),
    /browser_user_notifications_show_failed/,
  );

  const widenedSilentShow = new ExtensionUserNotificationsProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return extensionNotificationMetadata({
        titleCodePoints: 7,
        bodyCodePoints: 0,
        utf8Bytes: 7,
        silent: true,
      }) as T;
    },
  });
  await assert.rejects(
    widenedSilentShow.call("show", {
      requestId: "sound-mismatch",
      title: "Audible",
      silent: false,
    }),
    /browser_user_notifications_show_failed/,
  );
});

test("HostManager constructs extension notifications only for its owner's direct host", () => {
  const source = readFileSync(fileURLToPath(new URL("../host.ts", import.meta.url)), "utf8");
  assert.match(source, /new ExtensionUserNotificationsProvider\(\s*this\.extensionBridge/);
  assert.match(source, /this\.buildAdapters\(true\)/);
  assert.match(source, /makeAdapters: \(\) => this\.buildAdapters\(\)/);
  assert.match(source, /ownerDirect && this\.extensionBridge/);
  assert.match(source, /disconnectExtensionUserNotifications\(\)/);
});

test("WhatsApp Web provider maps only truthful web-session operations and safeguards send args", async () => {
  assert.deepEqual(mapWhatsAppWebOperation("status", { ignored: true }), {
    method: "whatsapp.status",
    params: {},
  });
  assert.deepEqual(
    mapWhatsAppWebOperation("send", {
      tabId: 9,
      conversation: "Ada",
      text: "hello",
      confirmed: true,
    }),
    {
      method: "whatsapp.send",
      params: {
        tabId: 9,
        conversation: "Ada",
        text: "hello",
        confirmed: true,
      },
    },
  );
  assert.throws(() => mapWhatsAppWebOperation("reply", {}), /unsupported_whatsapp_web_operation/);

  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let integrationListener: ((event: ExtensionIntegrationEvent) => void) | undefined;
  const requester = {
    connected: () => true,
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      return (
        method === "whatsapp.status"
          ? { available: true, adapter: "whatsapp-web-accessibility-v1" }
          : { submitted: true }
      ) as T;
    },
    subscribe(): () => void {
      return () => {};
    },
    subscribeIntegration(
      integration: string,
      next: (event: ExtensionIntegrationEvent) => void,
    ): () => void {
      assert.equal(integration, "whatsapp-consumer");
      integrationListener = next;
      return () => {
        integrationListener = undefined;
      };
    },
  };
  const provider = new ExtensionWhatsAppWebProvider(requester);
  assert.equal(provider.id, "whatsapp-consumer");
  assert.equal(provider.shim, "whatsapp/web-session");
  assert.equal(await provider.available(), true);
  assert.deepEqual(
    await provider.call("send", {
      tabId: 9,
      conversation: "Ada",
      text: "hello",
      confirmed: true,
    }),
    { submitted: true },
  );
  assert.deepEqual(
    calls.map((call) => call.method),
    ["whatsapp.status", "whatsapp.send"],
  );

  const signedOutProvider = new ExtensionWhatsAppWebProvider({
    ...requester,
    async request<T>(): Promise<T> {
      return { available: false, signedIn: false } as T;
    },
  });
  assert.equal(
    await signedOutProvider.available(),
    true,
    "the authorized binding stays callable so status can explain signed-out state",
  );

  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  integrationListener?.({
    integration: "whatsapp-consumer",
    event: "message-received",
    payload: { thread: "Ada", unread: 1 },
  });
  integrationListener?.({
    integration: "whatsapp-consumer",
    event: "unsupported",
    payload: {},
  });
  assert.deepEqual(events, [
    {
      integration: "whatsapp-consumer",
      event: "message-received",
      payload: { thread: "Ada", unread: 1 },
    },
  ]);
  unsubscribe();
  assert.equal(integrationListener, undefined);
});

test("framing round-trips messages across arbitrary chunk boundaries", () => {
  const messages = [
    { id: 1, method: "ping", params: {} },
    { id: 2, result: "pong" },
    { id: 3, method: "tabs.list", params: { deep: { nested: [1, 2, 3], s: "üñïçødé ✓" } } },
  ];
  const wire = Buffer.concat(messages.map((m) => encodeFrame(m)));
  for (const chunkSize of [1, 3, 7, wire.length]) {
    const got: unknown[] = [];
    const dec = new FrameDecoder((m) => got.push(m));
    for (let i = 0; i < wire.length; i += chunkSize) dec.feed(wire.subarray(i, i + chunkSize));
    assert.deepEqual(got, messages, `chunkSize=${chunkSize}`);
  }
});

test("framing skips a malformed JSON frame without killing the stream", () => {
  const bad = Buffer.from("not json", "utf8");
  const badFrame = Buffer.alloc(4 + bad.length);
  badFrame.writeUInt32LE(bad.length, 0);
  bad.copy(badFrame, 4);
  const got: unknown[] = [];
  const errs: Error[] = [];
  const dec = new FrameDecoder(
    (m) => got.push(m),
    (e) => errs.push(e),
  );
  dec.feed(Buffer.concat([badFrame, encodeFrame({ ok: true })]));
  assert.equal(errs.length, 1);
  assert.deepEqual(got, [{ ok: true }]);
});

test("registerNativeHost writes per-browser manifests (idempotent) under a dir override", async () => {
  const base = mkdtempSync(join(tmpdir(), "cagi-nmh-"));
  try {
    const opts = {
      extensionIds: ["abcdefghijklmnopabcdefghijklmnop"],
      entryPath: "/opt/commandagi/native-host.js",
      launcherDir: join(base, "launcher"),
      baseDirOverride: join(base, "browsers"),
    };
    const first = await registerNativeHost(opts);
    assert.ok(first.launcher, "launcher script should be written");
    assert.ok(
      first.written.length >= 2,
      `should write into the browser dirs (got ${JSON.stringify(first)})`,
    );
    const manifestPath = first.written.find((p) => p.includes("chrome"))!;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.equal(manifest.name, NATIVE_HOST_NAME);
    assert.equal(manifest.type, "stdio");
    assert.equal(manifest.path, first.launcher);
    assert.deepEqual(manifest.allowed_origins, [
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/",
    ]);
    // The launcher must exec something on our entry.
    assert.match(readFileSync(first.launcher!, "utf8"), /native-host\.js/);

    const second = await registerNativeHost(opts);
    assert.equal(second.written.length, 0, "second run should change nothing");
    assert.ok(second.unchanged.length >= 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("registerNativeHost without extension ids reports the honest skip", async () => {
  const report = await registerNativeHost({ extensionIds: [], entryPath: "/x.js" });
  assert.equal(report.written.length, 0);
  assert.match(report.skipped[0]!, /no extension ids configured/);
});

test("buildManifest shape matches Chrome's native-messaging contract", () => {
  const m = buildManifest({ extensionIds: ["aaa", "bbb"], entryPath: "/e.js" }, "/launcher.sh");
  assert.deepEqual(Object.keys(m).sort(), [
    "allowed_origins",
    "description",
    "name",
    "path",
    "type",
  ]);
  assert.deepEqual(m.allowed_origins, ["chrome-extension://aaa/", "chrome-extension://bbb/"]);
});

test("REAL relay: fake-extension stdio harness ⇄ native-host.ts ⇄ ExtensionBridge", async () => {
  // Windows can't listen on a filesystem path — it needs a named pipe (\\.\pipe\…); POSIX uses a
  // unix domain socket in a temp dir. Mirror the production split in defaultSocketPath().
  const sock =
    process.platform === "win32"
      ? `\\\\.\\pipe\\cagi-ext-${process.pid}-${Date.now()}`
      : join(mkdtempSync(join(tmpdir(), "cagi-ext-")), "ext.sock");
  const bridge = new ExtensionBridge({ socketPath: sock });
  bridge.start();

  // Spawn the actual relay Chrome would spawn, pointed at our bridge socket.
  const entry = fileURLToPath(new URL("./native-host.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", entry], {
    env: { ...process.env, COMMANDAGI_EXT_SOCKET: sock },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    // The fake extension: decode daemon→extension frames from the child's stdout and answer them.
    const seen: Array<{ id: number; method: string }> = [];
    const dec = new FrameDecoder((msg) => {
      const m = msg as { id: number; method: string; params?: Record<string, unknown> };
      seen.push({ id: m.id, method: m.method });
      if (m.method === "ping") child.stdin.write(encodeFrame({ id: m.id, result: "pong" }));
      if (m.method === "tabs.list")
        child.stdin.write(
          encodeFrame({
            id: m.id,
            result: [{ id: 7, title: "Example", url: "https://example.com" }],
          }),
        );
      if (m.method === "tabs.viewport")
        child.stdin.write(encodeFrame({ id: m.id, result: { w: 1024, h: 768 } }));
    });
    child.stdout.on("data", (c: Buffer) => dec.feed(c));
    // Like the real background worker, announce ourselves so connected() flips true.
    child.stdin.write(encodeFrame({ hello: "commandagi-companion" }));

    // The relay connects at startup, so the only wait is the cold spawn (Node + tsx transpiling
    // native-host.ts), which takes seconds on a loaded machine (local CI runs every job at once).
    // The wait is on the wall clock, not a count of timer ticks, and ends early if the relay exits.
    let exited: number | null | undefined;
    child.once("exit", (code) => (exited = code));
    const until = async (done: () => boolean, ms: number) => {
      for (const end = Date.now() + ms; !done() && exited === undefined && Date.now() < end; )
        await new Promise((r) => setTimeout(r, 20));
    };
    await until(() => bridge.connected(), 60_000);
    assert.ok(bridge.connected(), `relay should connect to the daemon socket${exited !== undefined ? ` (it exited ${exited})` : ""}`);

    // daemon → extension → daemon round trips, through the provider surface.
    const provider = new ExtensionTabProvider(bridge);
    assert.equal(await provider.available(), true, "ping should round-trip");
    const tabs = await provider.listTabs();
    assert.deepEqual(tabs, [{ id: "7", title: "Example", url: "https://example.com" }]);
    const surface = await provider.attach("7");
    assert.deepEqual(await surface.viewport(), { w: 1024, h: 768 });
    assert.ok(
      seen.some((s) => s.method === "tabs.list"),
      "fake extension should have seen the request",
    );

    // extension → native host → daemon event observations use the same production transport.
    const edge = new ExtensionBrowserContextProvider(bridge);
    const edgeEvents: Array<{
      event: string;
      payload: Record<string, unknown>;
      observedAt?: number;
      id?: string;
    }> = [];
    const unsubscribe = edge.subscribe((event) => edgeEvents.push(event));
    child.stdin.write(
      encodeFrame({
        type: "edge-event",
        integration: "browser-context",
        event: "tab-changed",
        payload: { change: "activated", tabId: 7 },
        observedAt: 123,
        eventId: "evt-7",
      }),
    );
    await until(() => edgeEvents.length > 0, 10_000);
    assert.deepEqual(edgeEvents, [
      {
        event: "tab-changed",
        payload: { change: "activated", tabId: 7 },
        observedAt: 123,
        id: "evt-7",
      },
    ]);
    unsubscribe();

    const whatsApp = new ExtensionWhatsAppWebProvider(bridge);
    const messageEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const unsubscribeWhatsApp = whatsApp.subscribe((event) => messageEvents.push(event));
    child.stdin.write(
      encodeFrame({
        type: "edge-event",
        integration: "whatsapp-consumer",
        event: "message-received",
        payload: { thread: "Ada", unread: 1, source: "visible-unread-indicator" },
        observedAt: 456,
        eventId: "wa-7",
      }),
    );
    await until(() => messageEvents.length > 0, 10_000);
    assert.deepEqual(messageEvents, [
      {
        integration: "whatsapp-consumer",
        event: "message-received",
        payload: { thread: "Ada", unread: 1, source: "visible-unread-indicator" },
        observedAt: 456,
        id: "wa-7",
      },
    ]);
    unsubscribeWhatsApp();
  } finally {
    child.kill();
    bridge.stop();
  }
});
