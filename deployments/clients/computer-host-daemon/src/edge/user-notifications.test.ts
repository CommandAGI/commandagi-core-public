import assert from "node:assert/strict";
import test from "node:test";

import type { EdgeIntegrationEvent } from "@commandagi/host-core";

import {
  MAX_ACTIVE_USER_NOTIFICATIONS,
  USER_NOTIFICATION_HOUR_LIMIT,
  UserNotificationsProvider,
  normalizeUserNotificationText,
  type UserNotificationBackend,
  type UserNotificationBackendHandlers,
  type UserNotificationBackendInput,
  type UserNotificationHandle,
  type UserNotificationPreviewMode,
} from "./user-notifications.js";

class FakeBackend implements UserNotificationBackend {
  supported = true;
  throwOnSupport = false;
  throwOnShow = false;
  invalidHandle = false;
  shown: Array<{
    input: UserNotificationBackendInput;
    handlers: UserNotificationBackendHandlers;
    handle: FakeHandle;
  }> = [];

  isSupported(): boolean {
    if (this.throwOnSupport) throw new Error("native support detail");
    return this.supported;
  }

  show(
    input: UserNotificationBackendInput,
    handlers: UserNotificationBackendHandlers,
  ): UserNotificationHandle {
    if (this.throwOnShow) throw new Error("native submission detail");
    const handle = new FakeHandle(handlers);
    this.shown.push({ input, handlers, handle });
    return this.invalidHandle ? ({} as UserNotificationHandle) : handle;
  }
}

class FakeHandle implements UserNotificationHandle {
  closeCalls = 0;
  throwOnClose = false;

  constructor(readonly handlers: UserNotificationBackendHandlers) {}

  close(): void {
    this.closeCalls += 1;
    if (this.throwOnClose) throw new Error("native close detail");
  }
}

function harness(
  options: {
    backend?: FakeBackend | null;
    now?: number;
    enabled?: boolean;
    soundEnabled?: boolean;
    previewMode?: UserNotificationPreviewMode;
    unlocked?: boolean;
    randomByte?: number;
  } = {},
) {
  const backend = options.backend === undefined ? new FakeBackend() : options.backend;
  let now = options.now ?? 1_000;
  let enabled = options.enabled ?? true;
  let soundEnabled = options.soundEnabled ?? false;
  let previewMode = options.previewMode ?? "generic";
  let unlocked = options.unlocked ?? true;
  let randomCounter = options.randomByte ?? 0;
  const provider = new UserNotificationsProvider({
    backend,
    policy: {
      enabled: () => enabled,
      soundEnabled: () => soundEnabled,
      previewMode: () => previewMode,
      unlocked: () => unlocked,
    },
    now: () => now,
    secureRandomBytes: (length) => {
      randomCounter = (randomCounter + 1) & 0xff;
      return new Uint8Array(length).fill(randomCounter);
    },
  });
  return {
    backend,
    provider,
    setNow(value: number) {
      now = value;
    },
    setEnabled(value: boolean) {
      enabled = value;
    },
    setSoundEnabled(value: boolean) {
      soundEnabled = value;
    },
    setPreviewMode(value: UserNotificationPreviewMode) {
      previewMode = value;
    },
    setUnlocked(value: boolean) {
      unlocked = value;
    },
  };
}

function showArgs(
  requestId = "request-1",
  overrides: Partial<Record<"title" | "body" | "silent", unknown>> = {},
): Record<string, unknown> {
  return {
    requestId,
    title: "Review build",
    body: "The build needs attention.",
    ...overrides,
  };
}

test("provider identity, support, and default-deny status are metadata-only", async () => {
  const backend = new FakeBackend();
  const { provider } = harness({ backend, enabled: false });
  assert.equal(provider.id, "user-notifications");
  assert.equal(provider.shim, "notifications/electron-owned");
  assert.deepEqual(provider.events, ["activated", "closed", "delivery-failed"]);
  assert.equal(await provider.available(), true);
  assert.deepEqual(await provider.call("status", {}), {
    provider: "electron-main-notification",
    available: true,
    enabled: false,
    soundEnabled: false,
    previewMode: "generic",
    unlocked: true,
    minuteLimit: 3,
    hourLimit: 20,
    delivery: "best-effort-submission",
    persistence: "process-memory-only",
    activeCount: 0,
    maxActive: 16,
  });
  await assert.rejects(provider.call("show", showArgs()), /user_notifications_disabled/);
  assert.equal(backend.shown.length, 0);
});

test("generic preview hides content and defaults silent when sound remains disabled", async () => {
  const ctx = harness({ soundEnabled: false, previewMode: "generic" });
  const result = (await ctx.provider.call("show", {
    requestId: "generic-1",
    title: "Cafe\u0301",
    body: "Private body\r\nline",
  })) as Record<string, unknown>;
  assert.deepEqual(ctx.backend?.shown[0]?.input, {
    title: "CommandAGI",
    body: "CommandAGI needs your attention",
    silent: true,
  });
  assert.equal(result.titleCodePoints, 4);
  assert.equal(result.bodyCodePoints, 17);
  assert.equal(result.silent, true);
  assert.equal(JSON.stringify(result).includes("Private"), false);
  const active = (await ctx.provider.call("active", {})) as Record<string, unknown>;
  assert.equal(JSON.stringify(active).includes("Private"), false);
  assert.equal(JSON.stringify(active).includes("Café"), false);
});

test("title-only and full previews honor the local mode while sound requires both choices", async () => {
  const titleOnly = harness({
    soundEnabled: true,
    previewMode: "title-only",
    randomByte: 10,
  });
  const first = (await titleOnly.provider.call("show", {
    ...showArgs("title-only"),
    silent: false,
  })) as Record<string, unknown>;
  assert.deepEqual(titleOnly.backend?.shown[0]?.input, {
    title: "Review build",
    silent: false,
  });

  const full = harness({ soundEnabled: true, previewMode: "full", randomByte: 20 });
  const second = (await full.provider.call("show", {
    ...showArgs("full"),
    silent: false,
  })) as Record<string, unknown>;
  assert.deepEqual(full.backend?.shown[0]?.input, {
    title: "Review build",
    body: "The build needs attention.",
    silent: false,
  });
});

test("normalization enforces closed schemas, Unicode bounds, and safe text", async () => {
  assert.deepEqual(normalizeUserNotificationText("Review build", "The build needs attention."), {
    title: "Review build",
    body: "The build needs attention.",
    titleCodePoints: 12,
    bodyCodePoints: 26,
    utf8Bytes: 38,
  });
  const { provider } = harness();
  for (const [args, message] of [
    [{ requestId: "x", title: "ok", extra: true }, "invalid_user_notification_arguments"],
    [{ title: "ok" }, "invalid_user_notification_arguments"],
    [{ requestId: "bad id", title: "ok" }, "invalid_user_notification_request_id"],
    [{ requestId: "x", title: 1 }, "invalid_user_notification_title"],
    [{ requestId: "x", title: "ok", body: 1 }, "invalid_user_notification_body"],
    [{ requestId: "x", title: "ok", silent: "no" }, "invalid_user_notification_silent"],
    [{ requestId: "x", title: " \n " }, "invalid_user_notification_title"],
    [{ requestId: "x", title: `bad\u202etitle` }, "invalid_user_notification_title"],
    [{ requestId: "x", title: "bad\ud800title" }, "invalid_user_notification_title"],
    [{ requestId: "x", title: "x".repeat(65) }, "user_notification_title_too_large"],
    [{ requestId: "x", title: "😀".repeat(33) }, "user_notification_title_too_large"],
    [{ requestId: "x", title: "ok", body: "x".repeat(161) }, "user_notification_body_too_large"],
    [
      { requestId: "x", title: "a".repeat(100), body: "b".repeat(141) },
      "user_notification_too_large",
    ],
  ] as const) {
    await assert.rejects(
      provider.call("show", args as Record<string, unknown>),
      /user_notification/,
    );
  }
  await assert.rejects(provider.call("status", { content: true }), /payload_unsupported/);
  await assert.rejects(provider.call("active", { limit: 1 }), /payload_unsupported/);
  await assert.rejects(provider.call("close", {}), /payload_unsupported/);
  await assert.rejects(provider.call("authorize", {}), /unsupported_user_notifications_operation/);
});

test("live request ids are idempotent and conflicting reuse is rejected", async () => {
  const ctx = harness();
  const first = await ctx.provider.call("show", showArgs("same"));
  const second = await ctx.provider.call("show", showArgs("same"));
  assert.deepEqual(second, first);
  assert.equal(ctx.backend?.shown.length, 1);
  await assert.rejects(
    ctx.provider.call("show", showArgs("same", { title: "Different" })),
    /user_notification_request_conflict/,
  );
});

test("rate limits reject without queueing and recover across time windows", async () => {
  const ctx = harness({ now: 0 });
  for (let index = 0; index < 3; index += 1) {
    ctx.setNow(index);
    await ctx.provider.call("show", showArgs(`minute-${index}`));
  }
  await assert.rejects(
    ctx.provider.call("show", showArgs("minute-over")),
    /user_notifications_rate_limited/,
  );
  assert.equal(ctx.backend?.shown.length, 3);
  for (const shown of ctx.backend?.shown ?? []) shown.handlers.onClosed();

  for (let index = 3; index < USER_NOTIFICATION_HOUR_LIMIT; index += 1) {
    ctx.setNow(index * 60_001);
    const id = `hour-${index}`;
    await ctx.provider.call("show", showArgs(id));
    ctx.backend?.shown.at(-1)?.handlers.onClosed();
  }
  ctx.setNow((USER_NOTIFICATION_HOUR_LIMIT - 1) * 60_001 + 1);
  await assert.rejects(
    ctx.provider.call("show", showArgs("hour-over")),
    /user_notifications_rate_limited/,
  );
  ctx.setNow(3_700_000);
  await ctx.provider.call("show", showArgs("hour-recovered"));
});

test("the active set is capped and close accepts only a provider-owned live id", async () => {
  const ctx = harness();
  for (let index = 0; index < MAX_ACTIVE_USER_NOTIFICATIONS; index += 1) {
    ctx.setNow(index * 60_001);
    await ctx.provider.call("show", showArgs(`active-${index}`));
  }
  ctx.setNow(MAX_ACTIVE_USER_NOTIFICATIONS * 60_001);
  await assert.rejects(
    ctx.provider.call("show", showArgs("active-over")),
    /user_notifications_active_limit/,
  );
  const active = (await ctx.provider.call("active", {})) as {
    notifications: Array<{ notificationId: string }>;
  };
  const notificationId = active.notifications[0]!.notificationId;
  const closed = await ctx.provider.call("close", { notificationId });
  assert.deepEqual(closed, {
    notificationId,
    closeRequested: true,
  });
  assert.equal(ctx.backend?.shown[0]?.handle.closeCalls, 1);
  await assert.rejects(
    ctx.provider.call("close", { notificationId }),
    /user_notification_not_active/,
  );
  await assert.rejects(
    ctx.provider.call("close", { notificationId: "another-app-id" }),
    /user_notification_id_invalid/,
  );
});

test("activation and terminal callbacks emit metadata only and deduplicate terminal events", async () => {
  const ctx = harness();
  const events: EdgeIntegrationEvent[] = [];
  ctx.provider.subscribe((event) => events.push(event));
  ctx.provider.subscribe(() => {
    throw new Error("listener failure");
  });
  const result = (await ctx.provider.call("show", showArgs("events"))) as {
    notificationId: string;
  };
  const native = ctx.backend?.shown[0];
  native?.handlers.onActivated();
  native?.handlers.onClosed();
  native?.handlers.onFailed();
  native?.handlers.onActivated();
  assert.deepEqual(
    events.map((event) => event.event),
    ["activated", "closed"],
  );
  assert.equal(JSON.stringify(events).includes("Review build"), false);
  assert.equal(JSON.stringify(events).includes("needs attention"), false);
  assert.equal(
    (events[0]?.payload as { notificationId: string }).notificationId,
    result.notificationId,
  );
  const active = (await ctx.provider.call("active", {})) as { activeCount: number };
  assert.equal(active.activeCount, 0);
});

test("failure callbacks and backend exceptions fail closed without native detail leakage", async () => {
  const callbackBackend = new FakeBackend();
  callbackBackend.show = function (
    input: UserNotificationBackendInput,
    handlers: UserNotificationBackendHandlers,
  ): UserNotificationHandle {
    const handle = new FakeHandle(handlers);
    this.shown.push({ input, handlers, handle });
    handlers.onFailed();
    return handle;
  };
  const callback = harness({ backend: callbackBackend });
  const events: EdgeIntegrationEvent[] = [];
  callback.provider.subscribe((event) => events.push(event));
  await assert.rejects(
    callback.provider.call("show", showArgs("callback-fail")),
    /user_notification_show_failed/,
  );
  assert.deepEqual(
    events.map((event) => event.event),
    ["delivery-failed"],
  );

  const throwing = new FakeBackend();
  throwing.throwOnShow = true;
  await assert.rejects(
    harness({ backend: throwing }).provider.call("show", showArgs("throw")),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "user_notification_show_failed" &&
      !error.message.includes("native"),
  );
  const invalid = new FakeBackend();
  invalid.invalidHandle = true;
  await assert.rejects(
    harness({ backend: invalid }).provider.call("show", showArgs("invalid")),
    /user_notification_show_failed/,
  );
});

test("revocation, lock, disconnect, and close errors always discard content authority", async () => {
  const ctx = harness();
  await ctx.provider.call("show", showArgs("revoke"));
  ctx.backend!.shown[0]!.handle.throwOnClose = true;
  ctx.setEnabled(false);
  const disabled = ctx.provider.status();
  assert.equal(disabled.activeCount, 0);
  assert.equal(ctx.backend?.shown[0]?.handle.closeCalls, 1);
  await assert.rejects(ctx.provider.call("show", showArgs("disabled")), /disabled/);

  ctx.setEnabled(true);
  ctx.setUnlocked(false);
  await assert.rejects(ctx.provider.call("show", showArgs("locked")), /locked/);
  ctx.setUnlocked(true);
  await ctx.provider.call("show", showArgs("disconnect"));
  const status = (await ctx.provider.call("disconnect", {})) as { activeCount: number };
  assert.equal(status.activeCount, 0);
});

test("reset clears user-bound in-memory throttling while ordinary closeAll does not", async () => {
  const ctx = harness({ now: 0 });
  for (let index = 0; index < 3; index += 1) {
    ctx.setNow(index);
    await ctx.provider.call("show", showArgs(`boundary-${index}`));
  }
  ctx.provider.closeAll();
  await assert.rejects(
    ctx.provider.call("show", showArgs("still-throttled")),
    /user_notifications_rate_limited/,
  );
  ctx.provider.reset();
  await ctx.provider.call("show", showArgs("new-user"));
  assert.equal(ctx.backend?.shown.length, 4);
});

test("availability, policy exceptions, random failures, and platform mapping fail safely", async () => {
  assert.equal(await harness({ backend: null }).provider.available(), false);
  const unsupported = new FakeBackend();
  unsupported.supported = false;
  assert.equal(await harness({ backend: unsupported }).provider.available(), false);
  unsupported.throwOnSupport = true;
  assert.equal(await harness({ backend: unsupported }).provider.available(), false);

  const policyFailure = new UserNotificationsProvider({
    backend: new FakeBackend(),
    policy: {
      enabled: () => {
        throw new Error("local config");
      },
      soundEnabled: () => true,
      previewMode: () => {
        throw new Error("local config");
      },
      unlocked: () => true,
    },
  });
  assert.equal(policyFailure.status().enabled, false);
  assert.equal(policyFailure.status().previewMode, "generic");

  const badRandom = new UserNotificationsProvider({
    backend: new FakeBackend(),
    policy: {
      enabled: () => true,
      soundEnabled: () => false,
      previewMode: () => "generic",
      unlocked: () => true,
    },
    secureRandomBytes: () => new Uint8Array(15),
  });
  await assert.rejects(
    badRandom.call("show", showArgs("random")),
    /user_notifications_secure_random_unavailable/,
  );
});
