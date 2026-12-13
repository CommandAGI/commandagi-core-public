/**
 * Electron main-process adapter for CommandAGI-owned operating-system notifications.
 *
 * This deliberately exposes only Electron 33's portable show/click/close surface. There is no
 * renderer IPC, notification history, inline reply, arbitrary actions, custom icon/sound, urgency,
 * scheduling, or OS-notification-center enumeration.
 */
import type { UserNotificationBackend } from "@commandagi/computer-host-daemon";
import { Notification } from "electron";

export const electronUserNotificationBackend: UserNotificationBackend = {
  isSupported: () => Notification.isSupported(),
  show: (notification, handlers) => {
    const native = new Notification({
      title: notification.title,
      body: notification.body,
      silent: notification.silent,
    });
    native.on("click", () => handlers.onActivated());
    native.on("close", () => handlers.onClosed());
    // Electron 33 documents this event as Windows-only. Registering it elsewhere is harmless; the
    // provider normalizes it to metadata and deliberately receives no native error text.
    native.on("failed", () => handlers.onFailed());
    native.show();
    return {
      close: () => native.close(),
    };
  },
};
