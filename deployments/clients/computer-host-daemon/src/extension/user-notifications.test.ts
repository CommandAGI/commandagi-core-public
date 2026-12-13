import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TextEncoder } from "node:util";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

interface NotificationController {
  initialize(): Promise<void>;
  status(): Promise<Record<string, unknown>>;
  configure(policy: Record<string, unknown>): Promise<Record<string, unknown>>;
  show(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  active(): Promise<Record<string, unknown>>;
  close(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  disconnect(): Promise<Record<string, unknown>>;
  reset(): Promise<Record<string, unknown>>;
  transportDisconnected(): Promise<Record<string, unknown>>;
}

interface NotificationContract {
  createController(options: Record<string, unknown>): NotificationController;
  normalizeShowPayload(params: Record<string, unknown>): Record<string, unknown>;
  constants: {
    POLICY_KEY: string;
    SESSION_KEY: string;
    MAX_TITLE_CODE_POINTS: number;
    MAX_TITLE_UTF8_BYTES: number;
    MAX_BODY_CODE_POINTS: number;
    MAX_UTF8_BYTES: number;
    MAX_ACTIVE: number;
    MAX_PER_MINUTE: number;
    MAX_PER_HOUR: number;
  };
}

function productionContract(): NotificationContract {
  const source = readFileSync(
    fileURLToPath(new URL("../../extension/user-notifications.js", import.meta.url)),
    "utf8",
  );
  const context: {
    CommandAgiUserNotifications?: NotificationContract;
    crypto: Crypto;
    TextEncoder: typeof TextEncoder;
  } = { crypto: webcrypto as Crypto, TextEncoder };
  runInNewContext(source, context, { filename: "user-notifications.js" });
  assert.ok(context.CommandAgiUserNotifications);
  return context.CommandAgiUserNotifications;
}

function fakeChrome() {
  let permission = true;
  let permissionLevel = "granted";
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const notifications = new Map<string, Record<string, unknown>>();
  const clicked: Array<(notificationId: string) => void> = [];
  const closed: Array<(notificationId: string, byUser: boolean) => void> = [];
  return {
    state: {
      local,
      session,
      notifications,
      setPermission(value: boolean) {
        permission = value;
      },
      setPermissionLevel(value: string) {
        permissionLevel = value;
      },
      click(notificationId: string) {
        for (const listener of clicked) listener(notificationId);
      },
    },
    chrome: {
      permissions: {
        async contains() {
          return permission;
        },
      },
      storage: {
        local: storageArea(local),
        session: {
          ...storageArea(session),
          async setAccessLevel() {},
        },
      },
      notifications: {
        async getPermissionLevel() {
          return permissionLevel;
        },
        async getAll() {
          return Object.fromEntries(notifications);
        },
        async create(notificationId: string, options: Record<string, unknown>) {
          notifications.set(notificationId, options);
          return notificationId;
        },
        async clear(notificationId: string) {
          const existed = notifications.delete(notificationId);
          if (existed) for (const listener of closed) listener(notificationId, false);
          return existed;
        },
        onClicked: {
          addListener(listener: (notificationId: string) => void) {
            clicked.push(listener);
          },
        },
        onClosed: {
          addListener(listener: (notificationId: string, byUser: boolean) => void) {
            closed.push(listener);
          },
        },
      },
    },
  };
}

function storageArea(values: Record<string, unknown>) {
  return {
    async get(key: string) {
      return { [key]: values[key] };
    },
    async set(update: Record<string, unknown>) {
      Object.assign(values, structuredClone(update));
    },
    async remove(key: string) {
      delete values[key];
    },
  };
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

test("Chromium notifications are owner-enabled, content-free in storage, and metadata-only", async () => {
  const contract = productionContract();
  const browser = fakeChrome();
  const events: Array<{ event: string; payload: Record<string, unknown>; eventId: string }> = [];
  let timestamp = 1_800_000;
  const controller = contract.createController({
    chrome: browser.chrome,
    crypto: webcrypto,
    now: () => timestamp,
    iconUrl: "icon-192.png",
    emit(event: string, payload: Record<string, unknown>, eventId: string) {
      events.push({ event, payload, eventId });
    },
  });
  await controller.initialize();
  assert.deepEqual(JSON.parse(JSON.stringify(await controller.status())), {
    provider: "chromium-extension-notifications",
    platformSupported: true,
    permissionGranted: true,
    browserPermissionLevel: "granted",
    enabled: false,
    soundEnabled: false,
    previewMode: "generic",
    activeCount: 0,
    maxActive: 16,
    minuteLimit: 3,
    hourLimit: 20,
    delivery: "best-effort-submission",
    persistence: "extension-memory-only",
  });
  await controller.configure({
    enabled: true,
    previewMode: "generic",
    soundEnabled: false,
  });
  const result = await controller.show({
    requestId: "test:one",
    title: "Private account notice",
    body: "Never persist this secret body",
  });
  assert.match(String(result.notificationId), /^user-notification-[a-f0-9]{32}$/u);
  assert.deepEqual(
    { ...result, notificationId: "<id>" },
    {
      notificationId: "<id>",
      createdAt: timestamp,
      submitted: true,
      mediaType: "text/plain",
      titleCodePoints: 22,
      bodyCodePoints: 30,
      utf8Bytes: 52,
      silent: true,
    },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(browser.state.notifications.get(String(result.notificationId)))),
    {
      type: "basic",
      iconUrl: "icon-192.png",
      title: "CommandAGI",
      message: "CommandAGI needs your attention.",
      silent: true,
    },
  );
  const persisted = JSON.stringify({
    local: browser.state.local,
    session: browser.state.session,
  });
  assert.doesNotMatch(persisted, /Private account notice|Never persist this secret body|test:one/u);
  assert.match(persisted, /[a-f0-9]{64}/u, "only request and payload digests persist");
  assert.deepEqual(
    await controller.show({
      requestId: "test:one",
      title: "Private account notice",
      body: "Never persist this secret body",
    }),
    result,
    "same request is idempotent",
  );
  await assert.rejects(
    controller.show({
      requestId: "test:one",
      title: "Different title",
      body: "Never persist this secret body",
    }),
    /notification_request_conflict/,
  );
  assert.deepEqual(plain(await controller.active()), {
    notifications: [plain(result)],
    activeCount: 1,
  });
  browser.state.click(String(result.notificationId));
  await controller.status();
  assert.equal(events[0]?.event, "activated");
  assert.doesNotMatch(JSON.stringify(events), /Private|secret body/u);
  assert.deepEqual(plain(await controller.close({ notificationId: result.notificationId })), {
    notificationId: result.notificationId,
    closeRequested: true,
  });
  assert.deepEqual(plain(await controller.active()), { notifications: [], activeCount: 0 });
  assert.equal(events.filter((event) => event.event === "closed").length, 1);

  timestamp += 1;
  await controller.show({ requestId: "preserve-policy", title: "One" });
  const previewChanged = await controller.configure({
    enabled: true,
    previewMode: "title-only",
    soundEnabled: false,
  });
  assert.equal(previewChanged.activeCount, 0, "preview changes close old content handles");
  assert.equal(
    (
      browser.state.session[contract.constants.SESSION_KEY] as {
        rateTimestamps: number[];
      }
    ).rateTimestamps.length,
    2,
    "preview changes preserve rate accounting",
  );
  await controller.show({ requestId: "transport", title: "Transport" });
  const transportLost = await controller.transportDisconnected();
  assert.equal(transportLost.enabled, true, "native-port loss preserves owner policy");
  assert.equal(transportLost.activeCount, 0);
  const disconnected = await controller.disconnect();
  assert.equal(disconnected.enabled, true, "remote disconnect preserves owner policy");
  assert.equal(disconnected.activeCount, 0);
  const reset = await controller.reset();
  assert.equal(reset.enabled, false, "local reset revokes owner policy");
});

test("Chromium notification normalization, sound consent, permission level, and rates fail closed", async () => {
  const contract = productionContract();
  assert.equal(contract.constants.MAX_TITLE_CODE_POINTS, 64);
  assert.equal(contract.constants.MAX_TITLE_UTF8_BYTES, 128);
  assert.equal(contract.constants.MAX_BODY_CODE_POINTS, 160);
  assert.equal(contract.constants.MAX_UTF8_BYTES, 240);
  assert.equal(contract.constants.MAX_ACTIVE, 16);
  assert.equal(contract.constants.MAX_PER_MINUTE, 3);
  assert.equal(contract.constants.MAX_PER_HOUR, 20);
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "x", body: null }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "x", body: "  " }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "line\nbreak" }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "x", silent: null }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "😀".repeat(33) }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "safe\u202eunsafe" }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "unpaired\ud800" }),
    /notification_payload_invalid/,
  );
  assert.throws(
    () => contract.normalizeShowPayload({ requestId: "x", title: "x", extra: true }),
    /notification_payload_unsupported/,
  );

  const browser = fakeChrome();
  let timestamp = 5_000_000;
  const controller = contract.createController({
    chrome: browser.chrome,
    crypto: webcrypto,
    now: () => timestamp,
  });
  await controller.initialize();
  await controller.configure({ enabled: true, previewMode: "full", soundEnabled: false });
  await assert.rejects(
    controller.show({ requestId: "sound", title: "Sound", silent: false }),
    /notification_sound_not_authorized/,
  );
  for (let index = 0; index < 3; index += 1) {
    await controller.show({ requestId: `rate-${index}`, title: `Notice ${index}` });
  }
  await assert.rejects(
    controller.show({ requestId: "rate-3", title: "One too many" }),
    /notification_rate_limited/,
  );
  timestamp += 60_001;
  await controller.configure({ enabled: true, previewMode: "full", soundEnabled: true });
  const audible = await controller.show({
    requestId: "sound-allowed",
    title: "Sound",
    silent: false,
  });
  assert.equal(audible.silent, false);

  browser.state.setPermissionLevel("denied");
  const denied = await controller.status();
  assert.equal(denied.permissionGranted, true);
  assert.equal(denied.browserPermissionLevel, "not-granted");
  assert.equal(denied.enabled, false);
  assert.equal(denied.soundEnabled, false);
  await assert.rejects(
    controller.show({ requestId: "denied", title: "Denied" }),
    /notification_not_authorized/,
  );

  browser.state.setPermissionLevel("granted");
  const corruptId = "user-notification-0123456789abcdef0123456789abcdef";
  browser.state.notifications.set(corruptId, {});
  browser.state.session[contract.constants.SESSION_KEY] = {
    records: {
      [corruptId]: {
        metadata: {
          notificationId: corruptId,
          createdAt: timestamp,
          submitted: true,
          mediaType: "text/plain",
          titleCodePoints: 2,
          bodyCodePoints: 0,
          utf8Bytes: 1,
          silent: true,
        },
        requestDigest: "a".repeat(64),
      },
    },
    requests: {},
    rateTimestamps: [],
  };
  assert.equal((await controller.status()).activeCount, 0);
  assert.equal(browser.state.notifications.has(corruptId), false);
});
