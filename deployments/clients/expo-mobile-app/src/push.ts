/**
 * Push — bootstrap the owner-consented Expo enrollment backend, refresh an existing enrollment
 * without prompting, and route tapped job or CommandAGI-owned notifications.
 *
 * The notification→route mapping is kept pure (no native imports) so it's unit testable; the listener
 * wiring composes it with expo-notifications + expo-router.
 */
import { useEffect } from "react";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import {
  configureMobilePushNotificationsController,
  handleOwnedUserNotificationResponse,
  installMobileUserNotificationForegroundHandler,
  mobilePushNotificationsStatus,
  refreshMobilePushNotificationEnrollment,
} from "../modules/commandagi-edge";
import { makeCommandAGIMobilePushBackend } from "./mobilePushBackend";
import { fumblNotificationRoute } from "./fumbl/flow";

// Configure the stable enrollment singleton before any screen or HostClient registry can read it.
// This performs no network or permission work; those remain explicit foreground owner actions.
configureMobilePushNotificationsController({ backend: makeCommandAGIMobilePushBackend() });

/** The deep route a job notification opens. */
export const JOBS_ROUTE = "/jobs";
const MOBILE_PUSH_DELIVERY_ID = /^mobile-push-delivery-[a-f0-9-]{36}$/u;

function mobilePushMarker(
  data: unknown,
): { deliveryId: string; purpose?: "inbox" | "jobs" } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const marker = (data as Record<string, unknown>).commandagi;
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) return null;
  const fields = marker as Record<string, unknown>;
  if (
    Object.keys(fields).some(
      (key) => key !== "kind" && key !== "deliveryId" && key !== "purpose",
    ) ||
    fields.kind !== "user-notification" ||
    typeof fields.deliveryId !== "string" ||
    !MOBILE_PUSH_DELIVERY_ID.test(fields.deliveryId) ||
    (fields.purpose !== undefined && fields.purpose !== "inbox" && fields.purpose !== "jobs")
  ) {
    return null;
  }
  return {
    deliveryId: fields.deliveryId,
    ...(fields.purpose === "inbox" || fields.purpose === "jobs" ? { purpose: fields.purpose } : {}),
  };
}

/**
 * Refresh an existing owner enrollment without ever opening a permission prompt. The Jobs screen
 * uses this when an enrolled supplier comes online; enrollment itself remains an explicit Settings
 * action and the token never leaves the controller/backend call stack.
 */
export async function refreshExistingMobilePushEnrollment(): Promise<boolean> {
  try {
    const status = await mobilePushNotificationsStatus();
    if (!status.ownerEnabled || !status.effective) return false;
    await refreshMobilePushNotificationEnrollment();
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide where a tapped notification should route. A "job" notification (by `type: "job"` in its
 * data, or any data carrying a job/bid id) opens the native Jobs screen. Pure: takes the
 * notification's `data` bag and returns a route path, or null when it isn't a job notification.
 */
export function routeForNotification(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  // Fumbl's match and message notices open their conversation in the app's own screens (src/fumbl/flow.ts).
  const fumbl = fumblNotificationRoute(d);
  if (fumbl) return fumbl;
  const isJob =
    d.type === "job" ||
    d.kind === "job" ||
    typeof d.jobId === "string" ||
    typeof d.bidId === "string" ||
    d.screen === "jobs";
  return isJob ? JOBS_ROUTE : null;
}

/**
 * The in-app **web** deeplink a tapped agent notification should open in the WebView (e.g. an agent
 * raising its hand → its run by its address, `/file?path=<run.json>&question=xyz`). Returns the app-relative path (pathname + search), or
 * null when the notification carries no web target. Pure + native-import-free for testing. We prefer
 * an explicit `url`/`deeplink` (so the path tracks whatever the server linked), then fall back to a
 * bare `threadId` (`/run/<id>`: the shell finds its run).
 */
export function webDeeplinkForNotification(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  // Job notifications are handled natively (routeForNotification) — never a web deeplink.
  if (routeForNotification(d)) return null;
  const raw =
    typeof d.url === "string" ? d.url : typeof d.deeplink === "string" ? d.deeplink : null;
  if (raw) {
    try {
      const u = new URL(raw);
      return `${u.pathname}${u.search}`;
    } catch {
      if (raw.startsWith("/")) return raw;
    }
  }
  if (typeof d.threadId === "string" && d.threadId) return `/run/${d.threadId}`;
  return null;
}

/**
 * Route a tapped notification: a job → the native Jobs screen; anything carrying a web target (an
 * agent raising its hand, a proactive message) → the Home WebView pointed at that deeplink (passed as
 * the `to` param so Home loads/navigates to it). Shared by cold-start + warm taps.
 */
function handleNotificationData(data: unknown): void {
  const mobilePush = mobilePushMarker(data);
  if (mobilePush?.purpose === "jobs") {
    router.push(JOBS_ROUTE as never);
    return;
  }
  const native = routeForNotification(data);
  if (native) {
    router.push(native as never);
    return;
  }
  const web = webDeeplinkForNotification(data);
  if (web) router.push({ pathname: "/", params: { to: web } } as never);
}

/**
 * Recognize only the fixed server-owned marker used by the authenticated mobile-push relay.
 * Caller-supplied delivery payloads cannot provide arbitrary data, links, or foreground behavior.
 */
export function mobilePushForegroundPresentation(
  notification: Notifications.Notification,
): { show: true; playSound: boolean } | null {
  if (!mobilePushMarker(notification.request.content.data)) return null;
  return {
    show: true,
    playSound: typeof notification.request.content.sound === "string",
  };
}

/**
 * Keep CommandAGI-owned local attention prompts out of the job/web deep-link router. Their strict
 * marker is handled by the local notification provider, which queues metadata-only activation for
 * the next direct-host connection. Every other notification preserves the existing routing path.
 */
export async function handleNotificationResponse(
  response: Notifications.NotificationResponse,
): Promise<void> {
  if (await handleOwnedUserNotificationResponse(response)) return;
  handleNotificationData(response.notification.request.content.data);
}

/**
 * `useJobNotificationRouter` — wires the tapped-notification listener at app root. Routes a tapped
 * notification to its native screen or its in-app web deeplink. Call once in the root layout; also
 * handles a cold-start tap (app launched from a notification).
 */
export function useJobNotificationRouter(): void {
  useEffect(() => {
    let mounted = true;
    const uninstallForegroundHandler = installMobileUserNotificationForegroundHandler(
      mobilePushForegroundPresentation,
    );

    // Cold start: app opened by tapping a notification.
    void Notifications.getLastNotificationResponseAsync()
      .then(async (response) => {
        if (!mounted || !response) return;
        try {
          await handleNotificationResponse(response);
        } finally {
          // Prevent an already-consumed cold-start response from activating or routing again on the
          // next render. The owned provider also keeps a bounded dedupe record as defense in depth.
          await Notifications.clearLastNotificationResponseAsync().catch(() => {});
        }
      })
      .catch(() => {});

    // Warm taps while the app is running.
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      void handleNotificationResponse(response).catch(() => {});
    });

    return () => {
      mounted = false;
      sub.remove();
      uninstallForegroundHandler();
    };
  }, []);
}
