/**
 * Pure-logic tests for the push helpers — specifically `routeForNotification`, which maps a tapped
 * notification's data bag to a route. The native modules (expo-notifications / expo-router / config)
 * are stubbed since only the pure mapping is exercised here.
 */
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  getLastNotificationResponseAsync: jest.fn(),
  clearLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
}));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("./config", () => ({
  getApiKey: jest.fn(),
  getBaseUrl: jest.fn(),
}));
jest.mock("../modules/commandagi-edge", () => ({
  configureMobilePushNotificationsController: jest.fn(),
  handleOwnedUserNotificationResponse: jest.fn(),
  installMobileUserNotificationForegroundHandler: jest.fn(() => jest.fn()),
  mobilePushNotificationsStatus: jest.fn(),
  refreshMobilePushNotificationEnrollment: jest.fn(),
}));
jest.mock("./mobilePushBackend", () => ({
  makeCommandAGIMobilePushBackend: jest.fn(() => ({ backend: "mobile-push" })),
}));

import { router } from "expo-router";
import * as Notifications from "expo-notifications";
import {
  handleOwnedUserNotificationResponse,
  mobilePushNotificationsStatus,
  refreshMobilePushNotificationEnrollment,
} from "../modules/commandagi-edge";
import {
  handleNotificationResponse,
  JOBS_ROUTE,
  mobilePushForegroundPresentation,
  refreshExistingMobilePushEnrollment,
  routeForNotification,
  webDeeplinkForNotification,
} from "./push";

describe("routeForNotification", () => {
  it("routes to jobs for an explicit job type", () => {
    expect(routeForNotification({ type: "job" })).toBe(JOBS_ROUTE);
    expect(routeForNotification({ kind: "job" })).toBe(JOBS_ROUTE);
  });

  it("routes to jobs when a job/bid id is present", () => {
    expect(routeForNotification({ jobId: "o1" })).toBe(JOBS_ROUTE);
    expect(routeForNotification({ bidId: "b1" })).toBe(JOBS_ROUTE);
  });

  it("routes to jobs for an explicit screen hint", () => {
    expect(routeForNotification({ screen: "jobs" })).toBe(JOBS_ROUTE);
  });

  it("opens a Fumbl match's conversation in the app's own screens", () => {
    expect(routeForNotification({ fumbl: "member-9" })).toBe("/fumbl/chat/member-9");
  });

  it("does not let other notification data reach a member's chat", () => {
    expect(routeForNotification({ fumbl: "../settings" })).toBeNull();
    expect(routeForNotification({ fumbl: 9 })).toBeNull();
  });

  it("returns null for unrelated or missing data", () => {
    expect(routeForNotification({ type: "chat" })).toBeNull();
    expect(routeForNotification({})).toBeNull();
    expect(routeForNotification(null)).toBeNull();
    expect(routeForNotification("nope")).toBeNull();
    expect(routeForNotification(undefined)).toBeNull();
  });
});

describe("webDeeplinkForNotification", () => {
  it("extracts the path + query from an absolute deeplink url", () => {
    expect(
      webDeeplinkForNotification({ url: "https://commandagi.com/run/abc?prompt=xyz" }),
    ).toBe("/run/abc?prompt=xyz");
    expect(webDeeplinkForNotification({ deeplink: "https://commandagi.com/run/abc" })).toBe(
      "/run/abc",
    );
  });

  it("accepts an already-relative path", () => {
    expect(webDeeplinkForNotification({ url: "/run/abc?prompt=xyz" })).toBe(
      "/run/abc?prompt=xyz",
    );
  });

  it("falls back to a bare threadId", () => {
    expect(webDeeplinkForNotification({ threadId: "s1" })).toBe("/run/s1");
  });

  it("never produces a web deeplink for a job notification (handled natively)", () => {
    expect(webDeeplinkForNotification({ type: "job", threadId: "s1" })).toBeNull();
  });

  it("returns null when there is no web target", () => {
    expect(webDeeplinkForNotification({})).toBeNull();
    expect(webDeeplinkForNotification(null)).toBeNull();
    expect(webDeeplinkForNotification({ foo: "bar" })).toBeNull();
  });
});

describe("handleNotificationResponse", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("queues an owned local activation without routing it as a job or web deeplink", async () => {
    jest.mocked(handleOwnedUserNotificationResponse).mockResolvedValue(true);
    await handleNotificationResponse({
      actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
      notification: {
        request: {
          identifier: "user-notification-0123456789abcdef0123456789abcdef",
          content: { data: { type: "job", jobId: "must-not-route" } },
        },
      },
    } as never);
    expect(handleOwnedUserNotificationResponse).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("preserves existing job routing for every foreign notification", async () => {
    jest.mocked(handleOwnedUserNotificationResponse).mockResolvedValue(false);
    await handleNotificationResponse({
      actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
      notification: {
        request: {
          identifier: "foreign-push",
          content: { data: { type: "job" } },
        },
      },
    } as never);
    expect(router.push).toHaveBeenCalledWith(JOBS_ROUTE);
  });

  it("routes the closed server-owned mobile-push Jobs purpose", async () => {
    jest.mocked(handleOwnedUserNotificationResponse).mockResolvedValue(false);
    await handleNotificationResponse({
      actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
      notification: {
        request: {
          identifier: "remote-push",
          content: {
            data: {
              commandagi: {
                kind: "user-notification",
                deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001",
                purpose: "jobs",
              },
            },
          },
        },
      },
    } as never);
    expect(router.push).toHaveBeenCalledWith(JOBS_ROUTE);
  });
});

describe("mobilePushForegroundPresentation", () => {
  it("allows a strict authenticated-relay marker and derives sound from rendered content", () => {
    const notification = {
      request: {
        content: {
          sound: "default",
          data: {
            commandagi: {
              kind: "user-notification",
              deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001",
            },
          },
        },
      },
    } as never;
    expect(mobilePushForegroundPresentation(notification)).toEqual({
      show: true,
      playSound: true,
    });
  });

  it("rejects malformed, extended, and foreign markers", () => {
    for (const commandagi of [
      null,
      { kind: "job", deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001" },
      { kind: "user-notification", deliveryId: "attacker-controlled" },
      {
        kind: "user-notification",
        deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001",
        url: "https://attacker.invalid",
      },
      {
        kind: "user-notification",
        deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001",
        purpose: "arbitrary-route",
      },
    ]) {
      expect(
        mobilePushForegroundPresentation({
          request: { content: { sound: null, data: { commandagi } } },
        } as never),
      ).toBeNull();
    }
  });

  it("accepts the closed server-owned Jobs purpose without accepting a URL", () => {
    expect(
      mobilePushForegroundPresentation({
        request: {
          content: {
            sound: null,
            data: {
              commandagi: {
                kind: "user-notification",
                deliveryId: "mobile-push-delivery-00000000-0000-4000-8000-000000000001",
                purpose: "jobs",
              },
            },
          },
        },
      } as never),
    ).toEqual({ show: true, playSound: false });
  });
});

describe("refreshExistingMobilePushEnrollment", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rotates only a previously enabled and currently effective enrollment", async () => {
    jest.mocked(mobilePushNotificationsStatus).mockResolvedValue({
      ownerEnabled: true,
      effective: true,
    } as never);
    jest.mocked(refreshMobilePushNotificationEnrollment).mockResolvedValue({} as never);

    await expect(refreshExistingMobilePushEnrollment()).resolves.toBe(true);
    expect(refreshMobilePushNotificationEnrollment).toHaveBeenCalledTimes(1);
  });

  it("never prompts or enrolls when owner policy is off", async () => {
    jest.mocked(mobilePushNotificationsStatus).mockResolvedValue({
      ownerEnabled: false,
      effective: false,
    } as never);

    await expect(refreshExistingMobilePushEnrollment()).resolves.toBe(false);
    expect(refreshMobilePushNotificationEnrollment).not.toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });
});
