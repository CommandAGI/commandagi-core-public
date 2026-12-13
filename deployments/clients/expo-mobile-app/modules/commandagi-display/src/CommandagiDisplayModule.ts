import { requireOptionalNativeModule } from "expo";

/**
 * The typed surface of the native `CommandagiDisplay` module (Swift / Kotlin) — the external-display
 * capability for CommandAGI presence (docs/architecture/platform/PRESENCE.md §3, "Phone/tablet — wired external").
 *
 * It does two things, both capability-gated so a phone with nothing plugged in is a graceful no-op:
 *   1. **Enumerate** connected external displays (USB-C DisplayPort / HDMI adapters, AirPlay/cast
 *      screens) — Android `DisplayManager`, iOS external `UIScreen`s. Announced by host-core as
 *      `external` {@link import("@commandagi/host-core").OutputSpecLite}s.
 *   2. **Present** a self-contained scene (the same `@commandagi/core` renderer HTML the in-app WebView
 *      uses) onto an external display via a native WebView in an Android `Presentation` / iOS
 *      `UIWindow`, and drive it live (`evalExternalJs` for face amplitude + whiteboard ops).
 *
 * `requireOptionalNativeModule` returns `null` when the module isn't linked (Expo Go, web,
 * jest-expo/node) instead of throwing, so the JS glue degrades to "no external displays" and stays
 * unit-testable. Tests inject a mock via {@link __setNativeModuleForTests}.
 */

/** One external display the native side reports. */
export interface ExternalDisplayInfo {
  /** Stable id within this embodiment (Android `Display.getDisplayId()`, iOS UIScreen index). */
  id: string;
  /** Human label, e.g. "HDMI display", "LG TV (AirPlay)". */
  name: string;
  /** Physical pixel size + backing scale (best-effort; 0 when unknown). */
  width: number;
  height: number;
  scale: number;
}

export interface CommandagiDisplayNativeModule {
  /** Every external (non-built-in) display currently attached. `[]` when none / unsupported. */
  listExternalDisplays(): Promise<ExternalDisplayInfo[]>;
  /**
   * Show `html` fullscreen (kiosk, chrome-less) on the external display identified by `displayId`
   * (the id from {@link listExternalDisplays}; empty string ⇒ the first external display). Creates the
   * native window + WebView on first call and reloads it thereafter. Resolves true once shown.
   */
  presentHtml(displayId: string, html: string): Promise<boolean>;
  /** Run `js` inside the external WebView (drive `window.__faceLevel` / `__whiteboardOp` / …). No-op
   *  when nothing is presented. */
  evalExternalJs(js: string): Promise<void>;
  /** Tear down the external presentation window, handing the display back. */
  clearExternal(): Promise<void>;
}

/** Expo modules that declare `Events(...)` are event emitters — this is the JS-visible union. */
export interface CommandagiDisplayEvents {
  /** Fired when a display is connected/disconnected (hotplug) so the host can re-announce outputs. */
  onDisplaysChanged: () => void;
}

let nativeModule: CommandagiDisplayNativeModule | null =
  requireOptionalNativeModule<CommandagiDisplayNativeModule>("CommandagiDisplay");

/** Test-only seam: inject a fake native module (or null to simulate an unlinked module). */
export function __setNativeModuleForTests(mod: CommandagiDisplayNativeModule | null): void {
  nativeModule = mod;
}

/** The native module if linked on this platform, else null. */
export function getNativeModule(): CommandagiDisplayNativeModule | null {
  return nativeModule;
}
