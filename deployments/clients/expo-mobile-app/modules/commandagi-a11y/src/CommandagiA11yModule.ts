import { requireOptionalNativeModule } from "expo";
import type { StructureElementLite } from "@commandagi/host-core";

export interface AndroidA11yNativeStatus {
  provider: "android-accessibility-service";
  platformSupported: boolean;
  osAuthorized: boolean;
  serviceConnected: boolean;
  notificationsEnabled: boolean;
  embodimentLocked: boolean;
  activePackageName: string | null;
  sessionActive: boolean;
  allowedPackages: string[];
  sessionExpiresAt: number | null;
}

export interface AndroidControllableApp {
  packageName: string;
  label: string;
}

export interface AndroidA11yNativeTree {
  viewport?: { width: number; height: number };
  packageName?: string | null;
  elements: StructureElementLite[];
  /**
   * Echo of the window this tree was read from, `null` when the caller named a window the service
   * could not resolve or is not allowed to read. A caller that asked for a window and gets `null`
   * back must treat it as a refusal — never as "the window was empty".
   */
  windowId?: number | null;
}

/**
 * `AccessibilityWindowInfo.getType()`, spelled out. `other` covers the magnification overlay and any
 * type a future platform release adds; the TS filter treats it as not addressable.
 */
export type AndroidA11yWindowType =
  | "application"
  | "system"
  | "input-method"
  | "split-screen-divider"
  | "accessibility-overlay"
  | "other";

/** Screen pixels, exactly as `AccessibilityWindowInfo.getBoundsInScreen` reports them. */
export interface AndroidA11yWindowBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface AndroidA11yNativeWindow {
  windowId: number;
  /** The window root's package, or `null` when the service cannot read it (a locked/foreign root). */
  packageName: string | null;
  type: AndroidA11yWindowType;
  layer: number;
  active: boolean;
  focused: boolean;
  bounds: AndroidA11yWindowBounds;
}

export interface AndroidA11yNativeWindows {
  /** The real display, in pixels — the frame `bounds` are expressed in. */
  screen: { width: number; height: number };
  windows: AndroidA11yNativeWindow[];
}

/**
 * Native Android AccessibilityService bridge.
 *
 * Durable OS authorization and the ephemeral owner-started session are separate. Tree/action methods
 * require the unexported in-memory token returned by `startSession`; the edge provider never receives
 * or returns that token.
 *
 * ## The trailing `windowId`
 *
 * Every tree/gesture/typing method takes a trailing `windowId`. `null` means "whatever is foreground"
 * and is byte-for-byte the behaviour that shipped before window targeting existed. A number names one
 * window from {@link CommandagiA11yNativeModule.listWindows}, and the native side then (a) resolves that
 * exact window or refuses, and (b) checks THAT window's package against the session allowlist rather
 * than the foreground's. Coordinates stay SCREEN-normalized on this wire in both modes — see the
 * `index.ts` header for why the translation happens one layer up.
 */
export interface CommandagiA11yNativeModule {
  isEnabled(): Promise<boolean>;
  status(): Promise<AndroidA11yNativeStatus>;
  openSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  listControllableApps(): Promise<AndroidControllableApp[]>;
  startSession(
    allowedPackages: string[],
  ): Promise<{ token: string | null; status: AndroidA11yNativeStatus }>;
  stopSession(token: string | null): Promise<AndroidA11yNativeStatus>;
  listWindows(token: string): Promise<AndroidA11yNativeWindows>;
  captureTree(token: string, windowId: number | null): Promise<AndroidA11yNativeTree>;
  tap(
    token: string,
    x: number,
    y: number,
    count: number,
    windowId: number | null,
  ): Promise<boolean>;
  longPress(token: string, x: number, y: number, windowId: number | null): Promise<boolean>;
  swipe(
    token: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number,
    windowId: number | null,
  ): Promise<boolean>;
  typeText(token: string, text: string, windowId: number | null): Promise<boolean>;
  /** System navigation is display-wide by construction; there is no window to aim it at. */
  globalAction(token: string, name: string): Promise<boolean>;
  /** False when the manifest does not declare the service (plugins/withPlayManifest.js). */
  readonly serviceDeclared?: boolean;
}

/**
 * Android only. iOS lets no app read or drive another app, so this module is not built for iOS and resolves to null
 * there: every caller treats that as "unavailable". An iPhone is driven from a computer instead, by the local host's
 * `ios-wda` driver (WebDriverAgent over USB; docs/ios-control.md), or through the BLE HID relay (../../src/hidRelay.ts).
 */
let nativeModule: CommandagiA11yNativeModule | null =
  requireOptionalNativeModule<CommandagiA11yNativeModule>("CommandagiA11y");

/** Test-only seam: inject a fake native module (or null to simulate an unlinked module). */
export function __setNativeModuleForTests(mod: CommandagiA11yNativeModule | null): void {
  nativeModule = mod;
}

/** Null when the module is not linked, or when this build's manifest leaves the service out (the Play build). */
export function getNativeModule(): CommandagiA11yNativeModule | null {
  return nativeModule && nativeModule.serviceDeclared !== false ? nativeModule : null;
}
