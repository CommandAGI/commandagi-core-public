/**
 * macOS TCC permission status for the two OS-gated capabilities the embedded host needs: Screen
 * Recording (the local host's computer driver runs `screencapture`; desktopCapturer) and Accessibility (its
 * osascript and cliclick keyboard/mouse control). Windows and Linux have no equivalent OS-level gate for either, so every check reports
 * "granted" there — there is nothing to walk the user through.
 */
import { shell, systemPreferences } from "electron";

export type PermissionState = "granted" | "denied" | "not-determined" | "restricted" | "unknown";

export interface PermissionsStatus {
  screenRecording: PermissionState;
  accessibility: PermissionState;
}

export function getPermissionsStatus(): PermissionsStatus {
  if (process.platform !== "darwin") {
    return { screenRecording: "granted", accessibility: "granted" };
  }
  return {
    screenRecording: systemPreferences.getMediaAccessStatus("screen") as PermissionState,
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
  };
}

/** Triggers the native Accessibility prompt if not already trusted (macOS only). There is no
 *  equivalent programmatic request on other platforms, so this is a no-op that reports granted. */
export function requestAccessibility(): boolean {
  if (process.platform !== "darwin") return true;
  return systemPreferences.isTrustedAccessibilityClient(true);
}

/** There is no programmatic request for Screen Recording on macOS — the OS only ever prompts the
 *  first time a capture call actually runs, and by then the user is mid-task with no context for
 *  why a dialog appeared. Deep-link straight to the relevant System Settings pane instead so the
 *  walkthrough can send them there before that happens. No-op on other platforms. */
export function openScreenRecordingSettings(): void {
  if (process.platform !== "darwin") return;
  void shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  );
}

/** Same deep-link pattern as {@link openScreenRecordingSettings}, for the Accessibility pane —
 *  used as a fallback next to the native prompt {@link requestAccessibility} triggers, in case the
 *  user dismissed that prompt without acting on it. No-op on other platforms. */
export function openAccessibilitySettings(): void {
  if (process.platform !== "darwin") return;
  void shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  );
}
