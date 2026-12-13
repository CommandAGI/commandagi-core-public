jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  getRandomBytes: jest.fn((length: number) => new Uint8Array(length)),
  digestStringAsync: jest.fn(async () => "0".repeat(64)),
}));
jest.mock("expo-file-system", () => ({
  documentDirectory: "file:///documents/",
  readAsStringAsync: jest.fn(async () => {
    throw new Error("not found");
  }),
  writeAsStringAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  AndroidImportance: { DEFAULT: 5 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  AndroidNotificationPriority: { DEFAULT: "default" },
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
  setNotificationHandler: jest.fn(),
}));
jest.mock("react-native-web/dist/exports/AppState", () => ({ currentState: "active" }), {
  virtual: true,
});
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });

import type { EdgeIntegrationEvent } from "@commandagi/host-core";
import * as ExpoNotifications from "expo-notifications";

import {
  MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS,
  MOBILE_USER_NOTIFICATION_CHANNEL_ID,
  MobileLocalUserNotificationsShim,
  MobileUserNotificationsController,
  installMobileUserNotificationForegroundHandler,
  normalizeMobileUserNotificationText,
} from "./userNotifications";

const DEFAULT_ACTION = "expo.modules.notifications.actions.DEFAULT";

class FakeFiles {
  documentDirectory: string | null = "file:///documents/";
  value: string | null = null;

  async readAsStringAsync(): Promise<string> {
    if (this.value === null) throw new Error("not found");
    return this.value;
  }

  async writeAsStringAsync(_path: string, value: string): Promise<void> {
    this.value = value;
  }

  async deleteAsync(): Promise<void> {
    this.value = null;
  }
}

class FakeNotifications {
  readonly DEFAULT_ACTION_IDENTIFIER = DEFAULT_ACTION;
  readonly AndroidImportance = { DEFAULT: 5 };
  readonly AndroidNotificationVisibility = { PRIVATE: 0 };
  readonly AndroidNotificationPriority = { DEFAULT: "default" };
  readonly IosAuthorizationStatus = {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  };
  permission = permissionStatus("granted");
  channel: Record<string, unknown> | null = null;
  presented: Array<Record<string, unknown>> = [];
  handler: Record<string, unknown> | null = null;
  readonly requestPermissionsAsync = jest.fn(async () => this.permission);
  readonly dismissNotificationAsync = jest.fn(async (identifier: string) => {
    this.presented = this.presented.filter(
      (notification) => (notification.request as Record<string, unknown>).identifier !== identifier,
    );
  });
  readonly setNotificationChannelAsync = jest.fn(
    async (id: string, configuration: Record<string, unknown>) => {
      this.channel = {
        id,
        name: configuration.name,
        importance: configuration.importance,
        sound: configuration.sound ?? null,
      };
      return this.channel;
    },
  );
  readonly scheduleNotificationAsync = jest.fn(async (request: Record<string, unknown>) => {
    const identifier = request.identifier as string;
    const content = request.content as Record<string, unknown>;
    this.presented.push({
      date: 1,
      request: {
        identifier,
        content: {
          ...content,
          sound: content.sound === false ? null : content.sound,
        },
        trigger: request.trigger,
      },
    });
    return identifier;
  });

  async getPermissionsAsync() {
    return this.permission;
  }

  async getPresentedNotificationsAsync() {
    return this.presented;
  }

  async getNotificationChannelAsync() {
    return this.channel;
  }

  setNotificationHandler(handler: Record<string, unknown> | null) {
    this.handler = handler;
  }
}

function permissionStatus(status: "granted" | "denied" | "undetermined", iosStatus?: number) {
  return {
    status,
    granted: status === "granted",
    canAskAgain: status !== "denied",
    expires: "never",
    ...(iosStatus === undefined
      ? {}
      : {
          ios: {
            status: iosStatus,
            allowsAlert: true,
            allowsSound: true,
            allowsDisplayInNotificationCenter: true,
            allowsDisplayOnLockScreen: true,
            allowsDisplayInCarPlay: false,
            allowsBadge: false,
            alertStyle: 1,
          },
        }),
  };
}

function digest(value: string): Promise<string> {
  let first = 2_166_136_261;
  let second = 0x9e3779b9;
  for (const character of value) {
    first = Math.imul(first ^ character.codePointAt(0)!, 16_777_619) >>> 0;
    second = Math.imul(second ^ first, 2_246_822_519) >>> 0;
  }
  return Promise.resolve(
    `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`.repeat(4),
  );
}

function makeController(
  options: {
    platform?: "android" | "ios" | "other";
    foreground?: boolean;
    now?: number;
  } = {},
) {
  const files = new FakeFiles();
  const notifications = new FakeNotifications();
  let foreground = options.foreground ?? true;
  let now = options.now ?? 1_000_000;
  let random = 0;
  const controller = new MobileUserNotificationsController({
    files,
    notifications: notifications as never,
    platform: options.platform ?? "android",
    foreground: () => foreground,
    now: () => now,
    randomBytes: (length) => new Uint8Array(length).fill(++random),
    digest,
  });
  return {
    controller,
    files,
    notifications,
    setForeground(value: boolean) {
      foreground = value;
    },
    advance(milliseconds: number) {
      now += milliseconds;
    },
  };
}

async function enable(
  controller: MobileUserNotificationsController,
  previewMode: "generic" | "title-only" | "full" = "generic",
  soundEnabled = false,
) {
  return controller.configureFromForeground({ enabled: true, previewMode, soundEnabled });
}

function ownedResponse(notification: Record<string, unknown>) {
  return {
    actionIdentifier: DEFAULT_ACTION,
    notification,
  };
}

describe("MobileLocalUserNotificationsShim", () => {
  it("advertises the semantic provider while keeping authorization local", async () => {
    const { controller } = makeController();
    const provider = new MobileLocalUserNotificationsShim(controller);

    expect([provider.id, provider.shim, provider.events]).toEqual([
      "user-notifications",
      "user-notifications/mobile-local",
      ["activated", "closed", "delivery-failed"],
    ]);
    await expect(provider.call("authorize", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await expect(provider.call("disconnect", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await expect(provider.call("show", { title: "missing request" })).rejects.toThrow(
      "user_notification_payload_unsupported",
    );
  });

  it("is owner-off by default and configures only from the foreground", async () => {
    const context = makeController({ foreground: false });
    await expect(enable(context.controller)).rejects.toThrow(
      "mobile_user_notifications_not_foreground",
    );

    context.setForeground(true);
    const status = await enable(context.controller, "title-only", true);
    expect(status).toEqual({
      provider: "expo-local-notification",
      platformSupported: true,
      available: true,
      permissionGranted: true,
      permissionStatus: "authorized",
      canAskAgain: true,
      enabled: true,
      soundEnabled: true,
      previewMode: "title-only",
      foreground: true,
      activeCount: 0,
      maxActive: 16,
      minuteLimit: 3,
      hourLimit: 20,
      delivery: "best-effort-submission",
      persistence: "bounded-metadata-file",
      channelId: MOBILE_USER_NOTIFICATION_CHANNEL_ID,
    });
    expect(context.notifications.setNotificationChannelAsync).toHaveBeenCalledTimes(1);
    expect(context.notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
      MOBILE_USER_NOTIFICATION_CHANNEL_ID,
      expect.objectContaining({
        sound: "default",
        importance: 5,
        lockscreenVisibility: 0,
        enableVibrate: false,
        showBadge: false,
      }),
    );

    await enable(context.controller, "title-only", true);
    expect(context.notifications.setNotificationChannelAsync).toHaveBeenCalledTimes(1);
  });

  it.each([
    [2, "authorized"],
    [3, "provisional"],
    [4, "ephemeral"],
    [1, "denied"],
    [0, "not-determined"],
  ] as const)("normalizes iOS authorization status %s as %s", async (iosStatus, expected) => {
    const context = makeController({ platform: "ios" });
    context.notifications.permission = permissionStatus(
      iosStatus >= 2 ? "granted" : iosStatus === 0 ? "undetermined" : "denied",
      iosStatus,
    );
    const status = await context.controller.status();
    expect(status.permissionStatus).toBe(expected);
    expect(status.permissionGranted).toBe(iosStatus >= 2);
  });

  it("treats an indeterminate iOS sound setting as disallowed", async () => {
    const context = makeController({ platform: "ios" });
    const permission = permissionStatus("granted", 2);
    (permission.ios as { allowsSound: boolean | null }).allowsSound = null;
    context.notifications.permission = permission;
    const status = await enable(context.controller, "generic", true);
    expect(status).toMatchObject({
      permissionGranted: true,
      enabled: true,
      soundEnabled: false,
    });
    await expect(
      context.controller.call("show", {
        requestId: "ios-sound",
        title: "Sound",
        silent: false,
      }),
    ).rejects.toThrow("mobile_user_notifications_sound_disabled");
  });

  it("submits bounded content without persisting or returning proposed text or request ids", async () => {
    const context = makeController();
    await enable(context.controller, "generic");

    const result = await context.controller.call("show", {
      requestId: "private-request:42",
      title: "Private proposed title",
      body: "Private proposed body",
    });
    expect(result).toEqual({
      notificationId: expect.stringMatching(/^user-notification-[a-f0-9]{32}$/u),
      createdAt: 1_000_000,
      submitted: true,
      mediaType: "text/plain",
      titleCodePoints: 22,
      bodyCodePoints: 21,
      utf8Bytes: 43,
      silent: true,
    });
    const submitted = context.notifications.presented[0].request as Record<string, unknown>;
    expect(submitted.content).toMatchObject({
      title: "CommandAGI",
      body: "CommandAGI needs your attention",
      sound: null,
      data: {
        commandagiOwnedUserNotification: 1,
        commandagiUserNotificationId: (result as { notificationId: string }).notificationId,
        commandagiUserNotificationSilent: true,
      },
    });

    expect(context.files.value).not.toContain("private-request");
    expect(context.files.value).not.toContain("Private proposed");
    expect(JSON.stringify(result)).not.toContain("Private proposed");
  });

  it("enforces exact text, sound policy, idempotency, and request conflicts", async () => {
    const context = makeController();
    await enable(context.controller, "full", false);
    const request = { requestId: "same", title: "Review", body: "Build finished" };
    const first = await context.controller.call("show", request);
    await expect(context.controller.call("show", request)).resolves.toEqual(first);
    expect(context.notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    await expect(
      context.controller.call("show", { ...request, title: "Different" }),
    ).rejects.toThrow("user_notification_request_conflict");
    await expect(
      context.controller.call("show", { ...request, requestId: "sound", silent: false }),
    ).rejects.toThrow("mobile_user_notifications_sound_disabled");
    await expect(
      context.controller.call("show", { ...request, requestId: "null", body: null }),
    ).rejects.toThrow("user_notification_payload_invalid");
    await expect(
      context.controller.call("show", { ...request, requestId: "extra", extra: true }),
    ).rejects.toThrow("user_notification_payload_unsupported");
  });

  it("applies both rate windows and the active cap without queuing", async () => {
    const context = makeController();
    await enable(context.controller);
    for (let index = 0; index < MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS; index += 1) {
      if (index > 0 && index % 3 === 0) context.advance(60_001);
      await context.controller.call("show", {
        requestId: `rate-${index}`,
        title: `Notice ${index}`,
      });
    }
    await expect(
      context.controller.call("show", { requestId: "too-many", title: "Too many" }),
    ).rejects.toThrow("mobile_user_notifications_active_limit");

    const minute = makeController();
    await enable(minute.controller);
    for (let index = 0; index < 3; index += 1) {
      await minute.controller.call("show", {
        requestId: `minute-${index}`,
        title: `Minute ${index}`,
      });
    }
    await expect(
      minute.controller.call("show", { requestId: "minute-3", title: "Minute 3" }),
    ).rejects.toThrow("mobile_user_notifications_rate_limited");
  });

  it("reconciles and dismisses only strictly marked owned notifications", async () => {
    const context = makeController();
    await enable(context.controller);
    const shown = (await context.controller.call("show", {
      requestId: "owned",
      title: "Owned",
    })) as { notificationId: string };
    const foreign = {
      date: 1,
      request: {
        identifier: "foreign-job",
        content: { data: { type: "job" }, title: "Job" },
        trigger: null,
      },
    };
    context.notifications.presented.push(foreign);

    await expect(
      context.controller.call("close", { notificationId: shown.notificationId }),
    ).resolves.toEqual({
      notificationId: shown.notificationId,
      closeRequested: true,
    });
    expect(context.notifications.presented).toEqual([foreign]);

    await context.controller.reset();
    expect(context.notifications.presented).toEqual([foreign]);
    expect(context.files.value).toBeNull();
  });

  it("queues one metadata-only activation until a provider subscribes and deduplicates responses", async () => {
    const context = makeController();
    await enable(context.controller);
    const shown = (await context.controller.call("show", {
      requestId: "activate",
      title: "Secret title",
    })) as { notificationId: string };
    const notification = context.notifications.presented[0];
    const response = ownedResponse(notification);

    await expect(context.controller.handleResponse(response)).resolves.toBe(true);
    await expect(context.controller.handleResponse(response)).resolves.toBe(true);
    await expect(
      context.controller.handleResponse({
        ...response,
        actionIdentifier: "unexpected-action",
      }),
    ).resolves.toBe(false);

    const events: EdgeIntegrationEvent[] = [];
    context.controller.subscribe((event) => events.push(event));
    await context.controller.status();
    expect(events).toEqual([
      {
        event: "activated",
        payload: { notificationId: shown.notificationId, createdAt: 1_000_000 },
        observedAt: 1_000_000,
        id: `activated:${shown.notificationId}`,
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("Secret title");
  });

  it("persists bounded activation drain and dedupe across a controller restart", async () => {
    const context = makeController();
    await enable(context.controller);
    await context.controller.call("show", {
      requestId: "cold-activation",
      title: "Cold secret",
    });
    const response = ownedResponse(context.notifications.presented[0]);
    await expect(context.controller.handleResponse(response)).resolves.toBe(true);

    const restarted = new MobileUserNotificationsController({
      files: context.files,
      notifications: context.notifications as never,
      platform: "android",
      foreground: () => true,
      now: () => 1_000_001,
      randomBytes: (length) => new Uint8Array(length).fill(9),
      digest,
    });
    await expect(restarted.handleResponse(response)).resolves.toBe(true);
    const events: EdgeIntegrationEvent[] = [];
    restarted.subscribe((event) => events.push(event));
    await restarted.status();
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("activated");
    expect(context.files.value).not.toContain("Cold secret");
  });

  it("reports a metadata-only close when a known owned notification disappears", async () => {
    const context = makeController();
    await enable(context.controller);
    const shown = (await context.controller.call("show", {
      requestId: "swiped",
      title: "Swipe me",
    })) as { notificationId: string };
    const events: EdgeIntegrationEvent[] = [];
    context.controller.subscribe((event) => events.push(event));
    await context.controller.status();
    context.notifications.presented = [];

    await expect(context.controller.call("active", {})).resolves.toMatchObject({
      activeCount: 1,
    });
    expect(events).toEqual([]);
    context.advance(5_001);
    await expect(context.controller.call("active", {})).resolves.toEqual({
      notifications: [],
      activeCount: 0,
    });
    expect(events).toContainEqual({
      event: "closed",
      payload: { notificationId: shown.notificationId, createdAt: 1_000_000 },
      observedAt: 1_005_001,
      id: `closed:${shown.notificationId}`,
    });
  });

  it("fails active/close closed when backgrounded and terminal dispose resets owner policy", async () => {
    const context = makeController();
    await enable(context.controller, "full", true);
    const shown = (await context.controller.call("show", {
      requestId: "dispose",
      title: "Dispose",
    })) as { notificationId: string };
    context.setForeground(false);
    await expect(context.controller.call("active", {})).rejects.toThrow(
      "mobile_user_notifications_not_foreground",
    );
    await expect(
      context.controller.call("close", { notificationId: shown.notificationId }),
    ).rejects.toThrow("mobile_user_notifications_not_foreground");
    context.setForeground(true);
    const foreign = {
      date: 1,
      request: {
        identifier: "foreign-job",
        content: { data: { type: "job" }, title: "Job" },
        trigger: null,
      },
    };
    context.notifications.presented.push(foreign);

    const shim = new MobileLocalUserNotificationsShim(context.controller);
    await shim.dispose();
    await expect(context.controller.status()).resolves.toMatchObject({
      enabled: false,
      soundEnabled: false,
      previewMode: "generic",
      activeCount: 0,
    });
    expect(context.notifications.presented).toEqual([foreign]);
  });

  it("keeps a live request idempotent across restart using only salted metadata", async () => {
    const context = makeController();
    await enable(context.controller, "full");
    const request = {
      requestId: "restart-idempotency",
      title: "Restart secret",
      body: "Still secret",
    };
    const first = await context.controller.call("show", request);
    const restarted = new MobileUserNotificationsController({
      files: context.files,
      notifications: context.notifications as never,
      platform: "android",
      foreground: () => true,
      now: () => 1_000_001,
      randomBytes: (length) => new Uint8Array(length).fill(10),
      digest,
    });

    await expect(restarted.call("show", request)).resolves.toEqual(first);
    expect(context.notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(context.files.value).not.toMatch(/restart-idempotency|Restart secret|Still secret/u);
  });

  it("foreground handler presents only strict owned markers and trusts the effective-silent marker", async () => {
    const setHandler = ExpoNotifications.setNotificationHandler as jest.Mock;
    setHandler.mockClear();
    const uninstall = installMobileUserNotificationForegroundHandler();
    const handler = setHandler.mock.calls[0][0] as {
      handleNotification(notification: unknown): Promise<{
        shouldShowAlert: boolean;
        shouldPlaySound: boolean;
      }>;
    };
    const id = "user-notification-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const notification = {
      request: {
        identifier: id,
        content: {
          data: {
            commandagiOwnedUserNotification: 1,
            commandagiUserNotificationId: id,
            commandagiUserNotificationSilent: false,
          },
        },
      },
    };
    await expect(handler.handleNotification(notification)).resolves.toMatchObject({
      shouldShowAlert: true,
      shouldPlaySound: true,
    });
    await expect(
      handler.handleNotification({
        ...notification,
        request: {
          ...notification.request,
          content: { data: { type: "job" } },
        },
      }),
    ).resolves.toMatchObject({
      shouldShowAlert: false,
      shouldPlaySound: false,
    });
    uninstall();
    expect(setHandler).toHaveBeenLastCalledWith(null);
  });

  it("emits metadata-only close and delivery failure events", async () => {
    const context = makeController();
    await enable(context.controller);
    const events: EdgeIntegrationEvent[] = [];
    context.controller.subscribe((event) => events.push(event));
    const first = (await context.controller.call("show", {
      requestId: "close",
      title: "Close",
    })) as { notificationId: string };
    await context.controller.call("close", { notificationId: first.notificationId });

    context.notifications.scheduleNotificationAsync.mockRejectedValueOnce(
      new Error("native path/private content"),
    );
    await expect(
      context.controller.call("show", { requestId: "fail", title: "Failure" }),
    ).rejects.toThrow("mobile_user_notification_show_failed");
    expect(events.map((event) => event.event)).toEqual(["closed", "delivery-failed"]);
    expect(JSON.stringify(events)).not.toMatch(/native path|private content/iu);
  });
});

describe("normalizeMobileUserNotificationText", () => {
  it("matches the semantic integration's normalization and limits", () => {
    expect(normalizeMobileUserNotificationText("Cafe\u0301", "line\r\nnext")).toEqual({
      title: "Café",
      body: "line\nnext",
      titleCodePoints: 4,
      bodyCodePoints: 9,
      utf8Bytes: 14,
    });
    expect(() => normalizeMobileUserNotificationText("bad\nheading", undefined)).toThrow(
      "user_notification_payload_invalid",
    );
    expect(normalizeMobileUserNotificationText("tab\tallowed", undefined).title).toBe(
      "tab\tallowed",
    );
    expect(() => normalizeMobileUserNotificationText("x", "\u202esecret")).toThrow(
      "user_notification_payload_invalid",
    );
    expect(() => normalizeMobileUserNotificationText("x".repeat(65), undefined)).toThrow(
      "user_notification_payload_invalid",
    );
  });
});
