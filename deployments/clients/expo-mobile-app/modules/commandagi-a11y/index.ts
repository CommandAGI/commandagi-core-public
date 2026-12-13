/**
 * Android accessibility control with two independent authorities:
 *
 * 1. the durable, system-owned AccessibilityService grant; and
 * 2. a fresh, time-limited CommandAGI session for an owner-selected app allowlist.
 *
 * The in-memory native token from (2) is checked by every tree read and action. It is shared by the
 * Host input/structure seams and the edge coordination provider, but is never exposed over either
 * transport. Remote paths can stop a session and can never start one.
 *
 * ## HOW FAR THIS REACHES — and where the platform says no
 *
 * "Control an app in the background" is three different requests on Android with three different
 * answers, and the difference is not obvious from the outside. {@link ANDROID_CONTROL_REACH} states it
 * as data, in the same `blocked` / `unbuilt` vocabulary `packages/domain/core/src/hid-relay.ts` uses for HID:
 *
 * - **(a) Drive a foreground app while CommandAGI itself is backgrounded.** SUPPORTED, and it is what
 *   this module did before window targeting existed. An AccessibilityService is a system-bound service;
 *   it keeps reading and dispatching gestures while our own Activity is nowhere on screen.
 *
 * - **(b) Truly offscreen control — run the target on a virtual display nobody is looking at.** BLOCKED,
 *   permanently, for a normal app. Creating a display an app can be launched onto needs
 *   `ADD_TRUSTED_DISPLAY` (or `CREATE_VIRTUAL_DEVICE` on 34+), both `signature|privileged`; that is why
 *   `scrcpy --new-display` works only when it runs as the shell UID over ADB. There is no user-grantable
 *   permission, no accessibility flag and no MediaProjection trick that reaches it. Nothing in this
 *   module attempts it, and nothing here should be read as approximating it.
 *
 * - **(c) Two apps on screen at once, each separately addressable.** SUPPORTED — this is what window
 *   targeting builds. Split-screen (or freeform/multi-window on a large screen) puts two visible apps up,
 *   and `AccessibilityService.getWindows()` hands back every interactive window with an id, a package and
 *   screen bounds, so a caller can read and act on the pane that is NOT the focused one. The owner still
 *   has to put the apps into split-screen; we cannot enter it for them.
 *
 * ## COORDINATES — window-normalized in, screen-normalized on the wire
 *
 * The public API (`perform`, `capture`) takes coordinates in the frame of whatever the caller named:
 * omit `windowId` and 0..1 spans the DISPLAY, name a window and 0..1 spans THAT WINDOW's bounds. That
 * choice follows from the tree: a targeted `capture()` normalizes element bboxes against the same window
 * bounds, so a caller can tap what it just read without knowing where the pane sits. If gestures took
 * screen coordinates while trees came back window-relative, every caller would have to redo the
 * translation and split-screen taps would silently land in the neighbouring app.
 *
 * The translation itself ({@link windowPointToScreen}) happens HERE, once, against bounds re-read
 * immediately before the gesture — the native wire stays screen-normalized in both modes. The service
 * then re-resolves the named window and refuses if the translated point no longer falls inside it, so a
 * window that moved between the read and the dispatch fails loudly instead of tapping a stranger.
 */
import {
  KEYBOARD_PAYLOAD_SCHEMAS,
  POINTER_PAYLOAD_SCHEMAS,
  type InputAdapter,
  type StructureCapture,
  type StructureElementLite,
  type StructureProvider,
  type StructureSource,
} from "@commandagi/host-core";
import {
  getNativeModule,
  type AndroidA11yNativeStatus,
  type AndroidA11yNativeWindow,
  type AndroidA11yNativeWindows,
  type AndroidA11yWindowBounds,
  type AndroidA11yWindowType,
  type AndroidControllableApp,
  type CommandagiA11yNativeModule,
} from "./src/CommandagiA11yModule";

export {
  __setNativeModuleForTests,
  getNativeModule,
  type AndroidA11yNativeStatus,
  type AndroidA11yNativeWindow,
  type AndroidA11yNativeWindows,
  type AndroidA11yWindowBounds,
  type AndroidA11yWindowType,
  type AndroidControllableApp,
  type CommandagiA11yNativeModule,
} from "./src/CommandagiA11yModule";

export const MAX_A11Y_TREE_ELEMENTS = 500;
export const MAX_A11Y_TREE_BYTES = 256 * 1024;
export const MAX_A11Y_TYPE_CHARS = 4_000;
export const MAX_A11Y_WINDOWS = 32;
const MAX_ALLOWED_PACKAGES = 64;
const PACKAGE_NAME = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/u;
/** A window-normalized 1.0 is the right/bottom EDGE; one pixel in keeps the point out of the neighbour. */
const EDGE_INSET_PX = 1;

/**
 * The three ways "control an app that is not in front of me" can be meant, and what Android actually
 * allows for each. Rows, not prose, for the same reason `HID_RELAY_PROVIDERS` is: a surface can ask
 * "why can't I do that" and get an answer, and `blocked` (the platform forbids it, no amount of work
 * changes that) never silently decays into `unbuilt` (possible, nobody did it). See the file header.
 */
export type AndroidControlReachId = "foreground-app" | "offscreen-virtual-display" | "multi-window";

export type AndroidControlReachSupport =
  | { status: "supported"; note: string }
  | { status: "blocked"; reason: string }
  | { status: "unbuilt"; reason: string };

export interface AndroidControlReachDef {
  id: AndroidControlReachId;
  support: AndroidControlReachSupport;
}

export const ANDROID_CONTROL_REACH: readonly AndroidControlReachDef[] = Object.freeze([
  Object.freeze({
    id: "foreground-app",
    support: Object.freeze({
      status: "supported",
      note:
        "An AccessibilityService is system-bound: it keeps reading and dispatching gestures while the " +
        "CommandAGI app itself is backgrounded. The target app is still the one on screen.",
    }),
  }),
  Object.freeze({
    id: "offscreen-virtual-display",
    support: Object.freeze({
      status: "blocked",
      reason:
        "Launching an app onto a display nobody is looking at needs ADD_TRUSTED_DISPLAY (or " +
        "CREATE_VIRTUAL_DEVICE on API 34+), both signature|privileged. That is why scrcpy --new-display " +
        "works only as the shell UID over ADB. No user grant, accessibility flag or MediaProjection " +
        "path reaches it, so this module never attempts it.",
    }),
  }),
  Object.freeze({
    id: "multi-window",
    support: Object.freeze({
      status: "supported",
      note:
        "getWindows() + flagRetrieveInteractiveWindows makes every visible window separately " +
        "addressable by id, so the pane that is NOT focused can be read and acted on. The owner must " +
        "put the apps into split-screen/freeform themselves; entering it is not ours to do.",
    }),
  }),
] as AndroidControlReachDef[]);

/** The window types a caller can meaningfully aim at. Overlays are chrome, not targets. */
export const ADDRESSABLE_WINDOW_TYPES: readonly AndroidA11yWindowType[] = Object.freeze([
  "application",
  "system",
  "input-method",
  "split-screen-divider",
]);

/**
 * One addressable window. `bounds` are SCREEN pixels (what the service reports); the coordinates a
 * caller hands to {@link AndroidA11ySessionController.perform} are normalized against these bounds.
 */
export interface AndroidA11yWindow {
  windowId: number;
  packageName: string | null;
  type: AndroidA11yWindowType;
  layer: number;
  active: boolean;
  focused: boolean;
  bounds: AndroidA11yWindowBounds;
}

export interface AndroidA11yWindowSnapshot {
  screen: { width: number; height: number };
  windows: AndroidA11yWindow[];
}

export interface AndroidA11ySessionStatus {
  platformSupported: boolean;
  osAuthorized: boolean;
  serviceConnected: boolean;
  notificationsEnabled: boolean;
  embodimentLocked: boolean;
  activePackageName: string | null;
  sessionEnabled: boolean;
  allowedPackages: string[];
  sessionExpiresAt: number | null;
  /** Static capability truth, carried by reference. See {@link ANDROID_CONTROL_REACH}. */
  reach: readonly AndroidControlReachDef[];
  revision: number;
}

/**
 * Omit `windowId` and the action lands on the foreground with 0..1 spanning the DISPLAY — unchanged
 * from before window targeting existed. Give it and 0..1 spans THAT WINDOW, which must itself be in
 * the session allowlist. `global` has no window form: system navigation is display-wide.
 */
type WindowScoped = { windowId?: number };

export type AndroidA11ySessionAction =
  | ({ type: "tap"; x: number; y: number; count: 1 | 2 } & WindowScoped)
  | ({ type: "long-press"; x: number; y: number } & WindowScoped)
  | ({
      type: "swipe";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      durationMs: number;
    } & WindowScoped)
  | ({ type: "type-text"; text: string } & WindowScoped)
  | { type: "global"; name: "back" | "home" | "recents" };

type AndroidA11ySessionListener = (status: AndroidA11ySessionStatus) => void;

export class AndroidA11ySessionController {
  private token: string | null = null;
  private selectedPackages: string[] = [];
  private revision = 0;
  private statusValue: AndroidA11ySessionStatus;
  private screenValue: { width: number; height: number } | null = null;
  private windowsValue: AndroidA11yWindow[] = [];
  private readonly listeners = new Set<AndroidA11ySessionListener>();

  constructor(private readonly mod: CommandagiA11yNativeModule) {
    this.statusValue = emptyStatus(true);
  }

  status(): AndroidA11ySessionStatus {
    return {
      ...this.statusValue,
      allowedPackages: [...this.statusValue.allowedPackages],
      revision: this.revision,
    };
  }

  async refresh(): Promise<AndroidA11ySessionStatus> {
    let native: AndroidA11yNativeStatus;
    try {
      native = normalizeNativeStatus(await this.mod.status());
    } catch {
      native = unavailableNativeStatus();
    }
    // A native session surviving a JS reload has no token in this coordination process. Fail closed.
    if (native.sessionActive && !this.token) {
      try {
        native = normalizeNativeStatus(await this.mod.stopSession(null));
      } catch {
        native = { ...native, sessionActive: false, allowedPackages: [], sessionExpiresAt: null };
      }
    }
    if (!native.sessionActive) this.token = null;
    this.updateFromNative(native);
    return this.status();
  }

  async startFromForeground(packages?: string[]): Promise<boolean> {
    const selected = normalizePackages(packages ?? this.selectedPackages);
    if (selected.length === 0) throw new Error("accessibility_app_selection_required");
    this.selectedPackages = selected;
    const before = await this.refresh();
    if (
      !before.osAuthorized ||
      !before.serviceConnected ||
      !before.notificationsEnabled ||
      before.embodimentLocked
    ) {
      return false;
    }
    try {
      const started = await this.mod.startSession(selected);
      const token = validToken(started.token) ? started.token : null;
      const native = normalizeNativeStatus(started.status);
      this.token = token;
      if (!token || !native.sessionActive) {
        this.token = null;
        this.updateFromNative({ ...native, sessionActive: false });
        return false;
      }
      this.updateFromNative(native);
      return true;
    } catch {
      this.token = null;
      await this.refresh();
      return false;
    }
  }

  /** Invalidate JS authority first, then stop native routing. The durable OS grant remains untouched. */
  async stop(): Promise<void> {
    const token = this.token;
    this.token = null;
    const changed = this.statusValue.sessionEnabled || this.statusValue.allowedPackages.length > 0;
    this.statusValue = {
      ...this.statusValue,
      sessionEnabled: false,
      allowedPackages: [],
      sessionExpiresAt: null,
    };
    if (changed) this.publish();
    try {
      this.updateFromNative(normalizeNativeStatus(await this.mod.stopSession(token)));
    } catch {
      // The local gate is already closed. OS-grant revocation remains owner-controlled in Settings.
    }
  }

  async available(): Promise<boolean> {
    const status = await this.refresh();
    return (
      this.token !== null &&
      status.osAuthorized &&
      status.serviceConnected &&
      status.sessionEnabled &&
      !status.embodimentLocked
    );
  }

  /**
   * Re-read the interactive windows. Always hits native: bounds move (a split-screen drag, a rotation,
   * the IME opening), and a stale rectangle is exactly how a gesture lands in the wrong app.
   */
  async windows(): Promise<AndroidA11yWindow[]> {
    return this.windowsWith(await this.requireToken());
  }

  /** The last enumeration, for UI that already called {@link windows}. Never used for targeting. */
  lastWindows(): AndroidA11yWindowSnapshot {
    return {
      screen: this.screenValue ? { ...this.screenValue } : { width: 0, height: 0 },
      windows: this.windowsValue.map((window) => ({ ...window, bounds: { ...window.bounds } })),
    };
  }

  async capture(options: { windowId?: number } = {}): Promise<StructureCapture> {
    const token = await this.requireToken();
    const windowId = normalizeWindowId(options.windowId);
    // Resolve + allowlist-check BEFORE reading: naming a window id must never become a way to read an
    // app the owner did not select.
    if (windowId !== null) await this.resolveWindow(token, windowId);
    const raw = await this.mod.captureTree(token, windowId);
    if (windowId !== null && normalizeWindowId(raw.windowId ?? undefined) !== windowId) {
      // The service could not resolve what we named. An empty tree is not the same answer as a
      // vanished window, and only one of them may be reported as "nothing on screen".
      throw new Error("accessibility_window_not_found");
    }
    const capture = boundedTree(raw);
    if (capture.elements.length === 0) {
      const status = await this.refresh();
      if (!status.sessionEnabled || status.embodimentLocked) {
        throw new Error("accessibility_session_inactive");
      }
    }
    return capture;
  }

  async perform(action: AndroidA11ySessionAction): Promise<boolean> {
    const token = await this.requireToken();
    const windowId = action.type === "global" ? null : normalizeWindowId(action.windowId);
    const target = windowId === null ? null : await this.resolveWindow(token, windowId);
    let performed = false;
    switch (action.type) {
      case "tap": {
        const point = this.toScreenPoint(target, action.x, action.y, "x", "y");
        performed = await this.mod.tap(token, point.x, point.y, action.count, windowId);
        break;
      }
      case "long-press": {
        const point = this.toScreenPoint(target, action.x, action.y, "x", "y");
        performed = await this.mod.longPress(token, point.x, point.y, windowId);
        break;
      }
      case "swipe": {
        const from = this.toScreenPoint(target, action.x1, action.y1, "x1", "y1");
        const to = this.toScreenPoint(target, action.x2, action.y2, "x2", "y2");
        performed = await this.mod.swipe(
          token,
          from.x,
          from.y,
          to.x,
          to.y,
          action.durationMs,
          windowId,
        );
        break;
      }
      case "type-text":
        performed = await this.mod.typeText(token, action.text, windowId);
        break;
      case "global":
        performed = await this.mod.globalAction(token, action.name);
        break;
    }
    if (!performed) {
      await this.refresh();
      throw new Error("accessibility_action_refused");
    }
    await this.refresh();
    return true;
  }

  selectedApps(): string[] {
    return [...this.selectedPackages];
  }

  subscribe(listener: AndroidA11ySessionListener): () => void {
    if (this.listeners.size >= 8) throw new Error("android_a11y_session_listener_limit");
    this.listeners.add(listener);
    try {
      listener(this.status());
    } catch (error) {
      this.listeners.delete(listener);
      throw error;
    }
    return () => this.listeners.delete(listener);
  }

  private async requireToken(): Promise<string> {
    if (!(await this.available()) || !this.token) throw new Error("accessibility_session_inactive");
    return this.token;
  }

  private async windowsWith(token: string): Promise<AndroidA11yWindow[]> {
    let raw: AndroidA11yNativeWindows;
    try {
      raw = await this.mod.listWindows(token);
    } catch {
      throw new Error("accessibility_windows_unavailable");
    }
    const snapshot = normalizeWindows(raw);
    this.screenValue = snapshot.screen.width > 0 ? snapshot.screen : null;
    this.windowsValue = snapshot.windows;
    return snapshot.windows.map((window) => ({ ...window, bounds: { ...window.bounds } }));
  }

  /**
   * The per-window privilege boundary. `authorized()` on the native side gates the FOREGROUND package;
   * once a caller may name a window, that check no longer covers what it is reaching, so the window's
   * OWN package is checked against the same owner-selected allowlist here. A window that is gone, or
   * whose package was never selected, is a refusal — never a quiet fall back to the foreground.
   */
  private async resolveWindow(token: string, windowId: number): Promise<AndroidA11yWindow> {
    const windows = await this.windowsWith(token);
    const found = windows.find((window) => window.windowId === windowId);
    if (!found) throw new Error("accessibility_window_not_found");
    if (!windowAllowed(found, this.statusValue.allowedPackages)) {
      throw new Error("accessibility_window_not_allowed");
    }
    return found;
  }

  private toScreenPoint(
    target: AndroidA11yWindow | null,
    x: number,
    y: number,
    xName: string,
    yName: string,
  ): { x: number; y: number } {
    if (!target) {
      return {
        x: unitCoordinate(x, xName),
        y: unitCoordinate(y, yName),
      };
    }
    if (!this.screenValue) throw new Error("accessibility_screen_unknown");
    return windowPointToScreen(target, this.screenValue, x, y, xName, yName);
  }

  private updateFromNative(native: AndroidA11yNativeStatus): void {
    const next: AndroidA11ySessionStatus = {
      platformSupported: native.platformSupported,
      osAuthorized: native.osAuthorized,
      serviceConnected: native.serviceConnected,
      notificationsEnabled: native.notificationsEnabled,
      embodimentLocked: native.embodimentLocked,
      activePackageName: native.activePackageName,
      sessionEnabled: native.sessionActive && this.token !== null,
      allowedPackages: native.sessionActive && this.token ? [...native.allowedPackages] : [],
      sessionExpiresAt: native.sessionActive && this.token ? native.sessionExpiresAt : null,
      reach: ANDROID_CONTROL_REACH,
      revision: this.revision,
    };
    if (!sameStatus(this.statusValue, next)) {
      this.statusValue = next;
      this.publish();
    }
  }

  private publish(): void {
    this.revision += 1;
    this.statusValue = { ...this.statusValue, revision: this.revision };
    const status = this.status();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch {
        // One UI observer cannot prevent a privacy stop reaching the Host and provider.
      }
    }
  }
}

/** One controller instance per linked native-module identity, shared across app routes. */
let shared:
  | { module: CommandagiA11yNativeModule; controller: AndroidA11ySessionController }
  | undefined;

export function getAndroidA11ySessionController(): AndroidA11ySessionController | null {
  const mod = getNativeModule();
  if (!mod) return null;
  if (!shared || shared.module !== mod) {
    shared = { module: mod, controller: new AndroidA11ySessionController(mod) };
  }
  return shared.controller;
}

export async function isAndroidA11yAvailable(): Promise<boolean> {
  const status = await getAndroidA11ySessionController()?.refresh();
  return status?.osAuthorized === true && status.serviceConnected;
}

export async function openA11ySettings(): Promise<void> {
  try {
    await getNativeModule()?.openSettings();
  } catch {
    // The system settings surface is best effort and always owner initiated.
  }
}

export async function openA11yNotificationSettings(): Promise<void> {
  try {
    await getNativeModule()?.openNotificationSettings();
  } catch {
    // The system settings surface is best effort and always owner initiated.
  }
}

export async function listAndroidControllableApps(): Promise<AndroidControllableApp[]> {
  const mod = getNativeModule();
  if (!mod) return [];
  try {
    const seen = new Set<string>();
    return (await mod.listControllableApps())
      .filter(
        (app) =>
          PACKAGE_NAME.test(app.packageName) &&
          typeof app.label === "string" &&
          !seen.has(app.packageName) &&
          seen.add(app.packageName),
      )
      .slice(0, 200)
      .map((app) => ({ packageName: app.packageName, label: safeLabel(app.label) }));
  } catch {
    return [];
  }
}

const CANON = { width: 1280, height: 800 };

/** Shared Host input + one-shot/continuous structure adapter over the guarded session. */
export class AndroidA11yControl implements InputAdapter, StructureProvider, StructureSource {
  readonly controls = [
    {
      channelId: "pointer",
      kind: "pointer",
      label: "Accessibility gestures",
      actions: ["click", "double_click", "right_click", "middle_click", "scroll", "drag"],
      payloadSchema: {
        click: POINTER_PAYLOAD_SCHEMAS.click,
        double_click: POINTER_PAYLOAD_SCHEMAS.double_click,
        right_click: POINTER_PAYLOAD_SCHEMAS.right_click,
        middle_click: POINTER_PAYLOAD_SCHEMAS.middle_click,
        scroll: POINTER_PAYLOAD_SCHEMAS.scroll,
        drag: {
          type: "object",
          properties: {
            x: { type: "number", minimum: -100_000, maximum: 100_000 },
            y: { type: "number", minimum: -100_000, maximum: 100_000 },
            toX: { type: "number", minimum: -100_000, maximum: 100_000 },
            toY: { type: "number", minimum: -100_000, maximum: 100_000 },
          },
          required: ["x", "y", "toX", "toY"],
          additionalProperties: false,
        },
      },
    },
    {
      channelId: "keyboard",
      kind: "keyboard",
      label: "Accessibility text and keys",
      actions: ["type", "key"],
      payloadSchema: KEYBOARD_PAYLOAD_SCHEMAS,
    },
  ];
  private lastTree = "";

  constructor(private readonly session: AndroidA11ySessionController) {}

  available(): Promise<boolean> {
    return this.session.available();
  }

  capture(): Promise<StructureCapture> {
    return this.session.capture();
  }

  async pull(): Promise<StructureCapture | null> {
    const capture = await this.capture();
    const serialized = JSON.stringify(capture);
    if (serialized === this.lastTree) return null;
    this.lastTree = serialized;
    return capture.elements.length > 0 ? capture : null;
  }

  /** Host sensor `on` cannot opt in; `off` is a safe session stop. */
  async setEnabled(on: boolean): Promise<void> {
    if (!on) await this.session.stop();
  }

  /**
   * A Host action may carry an optional `windowId`. Absent, it means the foreground and the canonical
   * 1280x800 frame maps onto the whole display exactly as before; present, the same canonical frame
   * maps onto that window's bounds instead, so an agent driving the second split-screen pane writes the
   * coordinates it read from that pane's tree.
   */
  async execute(action: { type: string; [key: string]: unknown }): Promise<void> {
    const scope = windowScope(action.windowId);
    switch (action.type) {
      case "click":
      case "left_click":
        await this.session.perform({
          type: "tap",
          x: canonicalCoordinate(action.x, CANON.width, "x"),
          y: canonicalCoordinate(action.y, CANON.height, "y"),
          count: 1,
          ...scope,
        });
        return;
      case "double_click":
        await this.session.perform({
          type: "tap",
          x: canonicalCoordinate(action.x, CANON.width, "x"),
          y: canonicalCoordinate(action.y, CANON.height, "y"),
          count: 2,
          ...scope,
        });
        return;
      case "right_click":
      case "middle_click":
        await this.session.perform({
          type: "long-press",
          x: canonicalCoordinate(action.x, CANON.width, "x"),
          y: canonicalCoordinate(action.y, CANON.height, "y"),
          ...scope,
        });
        return;
      case "scroll": {
        const dx = boundedDelta(action.dx, "dx");
        const dy = boundedDelta(action.dy, "dy");
        if (dx === 0 && dy === 0) throw new Error("accessibility_scroll_delta_required");
        const amount = 0.3;
        await this.session.perform({
          type: "swipe",
          x1: 0.5,
          y1: 0.5,
          x2: clamp01(0.5 - Math.sign(dx) * (dx ? amount : 0)),
          y2: clamp01(0.5 - Math.sign(dy) * (dy ? amount : 0)),
          durationMs: 200,
          ...scope,
        });
        return;
      }
      case "drag":
        await this.session.perform({
          type: "swipe",
          x1: canonicalCoordinate(action.x, CANON.width, "x"),
          y1: canonicalCoordinate(action.y, CANON.height, "y"),
          x2: canonicalCoordinate(action.x2 ?? action.toX, CANON.width, "x2"),
          y2: canonicalCoordinate(action.y2 ?? action.toY, CANON.height, "y2"),
          durationMs: 300,
          ...scope,
        });
        return;
      case "type":
        await this.session.perform({
          type: "type-text",
          text: safeTypeText(action.text),
          ...scope,
        });
        return;
      case "key": {
        const name = globalActionName(action.key);
        if (!name) throw new Error("accessibility_key_unsupported");
        await this.session.perform({ type: "global", name });
        return;
      }
      default:
        throw new Error(`accessibility_host_action_unsupported:${action.type}`);
    }
  }
}

export function makeAndroidA11yControl(
  session = getAndroidA11ySessionController(),
): AndroidA11yControl | null {
  return session ? new AndroidA11yControl(session) : null;
}

export function boundedTree(raw: {
  viewport?: { width: number; height: number };
  packageName?: string | null;
  elements?: StructureElementLite[];
}): StructureCapture {
  const viewport =
    raw.viewport && positiveInteger(raw.viewport.width) && positiveInteger(raw.viewport.height)
      ? { width: raw.viewport.width, height: raw.viewport.height }
      : undefined;
  const elements = Array.isArray(raw.elements)
    ? raw.elements
        .slice(0, MAX_A11Y_TREE_ELEMENTS)
        .map(normalizeElement)
        .filter((element): element is StructureElementLite => element !== null)
    : [];
  let bounded = elements;
  while (
    bounded.length > 0 &&
    utf8Bytes(JSON.stringify({ source: "a11y-android", viewport, elements: bounded })) >
      MAX_A11Y_TREE_BYTES
  ) {
    bounded = bounded.slice(0, Math.floor(bounded.length / 2));
  }
  if (
    utf8Bytes(JSON.stringify({ source: "a11y-android", viewport, elements: bounded })) >
    MAX_A11Y_TREE_BYTES
  ) {
    throw new Error("accessibility_tree_oversized");
  }
  return { source: "a11y-android", ...(viewport ? { viewport } : {}), elements: bounded };
}

function normalizeElement(value: StructureElementLite): StructureElementLite | null {
  if (!value || typeof value !== "object" || !value.bbox) return null;
  const { x, y, width, height } = value.bbox;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (width <= 0 || height <= 0) return null;
  const bbox = {
    x: clamp01(x),
    y: clamp01(y),
    width: Math.min(clamp01(width), 1 - clamp01(x)),
    height: Math.min(clamp01(height), 1 - clamp01(y)),
  };
  if (bbox.width <= 0 || bbox.height <= 0) return null;
  return {
    bbox,
    ...(safeOptional(value.tag, 80) ? { tag: safeOptional(value.tag, 80)! } : {}),
    ...(safeOptional(value.class_name, 160)
      ? { class_name: safeOptional(value.class_name, 160)! }
      : {}),
    ...(safeOptional(value.aria_role, 80) ? { aria_role: safeOptional(value.aria_role, 80)! } : {}),
    ...(safeOptional(value.text, 512) ? { text: safeOptional(value.text, 512)! } : {}),
  };
}

function normalizeNativeStatus(value: AndroidA11yNativeStatus): AndroidA11yNativeStatus {
  const raw = value && typeof value === "object" ? value : unavailableNativeStatus();
  return {
    provider: "android-accessibility-service",
    platformSupported: raw.platformSupported === true,
    osAuthorized: raw.osAuthorized === true,
    serviceConnected: raw.serviceConnected === true,
    notificationsEnabled: raw.notificationsEnabled === true,
    embodimentLocked: raw.embodimentLocked !== false,
    activePackageName:
      typeof raw.activePackageName === "string" && PACKAGE_NAME.test(raw.activePackageName)
        ? raw.activePackageName
        : null,
    sessionActive: raw.sessionActive === true,
    allowedPackages: normalizePackages(raw.allowedPackages),
    sessionExpiresAt:
      typeof raw.sessionExpiresAt === "number" &&
      Number.isSafeInteger(raw.sessionExpiresAt) &&
      raw.sessionExpiresAt > Date.now()
        ? raw.sessionExpiresAt
        : null,
  };
}

function unavailableNativeStatus(): AndroidA11yNativeStatus {
  return {
    provider: "android-accessibility-service",
    platformSupported: true,
    osAuthorized: false,
    serviceConnected: false,
    notificationsEnabled: false,
    embodimentLocked: true,
    activePackageName: null,
    sessionActive: false,
    allowedPackages: [],
    sessionExpiresAt: null,
  };
}

function emptyStatus(platformSupported: boolean): AndroidA11ySessionStatus {
  return {
    platformSupported,
    osAuthorized: false,
    serviceConnected: false,
    notificationsEnabled: false,
    embodimentLocked: true,
    activePackageName: null,
    sessionEnabled: false,
    allowedPackages: [],
    sessionExpiresAt: null,
    reach: ANDROID_CONTROL_REACH,
    revision: 0,
  };
}

function normalizePackages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .filter((item): item is string => {
      if (typeof item !== "string" || !PACKAGE_NAME.test(item) || seen.has(item)) return false;
      seen.add(item);
      return true;
    })
    .slice(0, MAX_ALLOWED_PACKAGES);
}

function sameStatus(a: AndroidA11ySessionStatus, b: AndroidA11ySessionStatus): boolean {
  return (
    a.platformSupported === b.platformSupported &&
    a.osAuthorized === b.osAuthorized &&
    a.serviceConnected === b.serviceConnected &&
    a.notificationsEnabled === b.notificationsEnabled &&
    a.embodimentLocked === b.embodimentLocked &&
    a.activePackageName === b.activePackageName &&
    a.sessionEnabled === b.sessionEnabled &&
    a.sessionExpiresAt === b.sessionExpiresAt &&
    a.allowedPackages.join("\0") === b.allowedPackages.join("\0")
  );
}

function validToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9-]{36}$/u.test(value);
}

function safeLabel(value: string): string {
  return safeOptional(value, 120) ?? "Unnamed app";
}

function safeTypeText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_A11Y_TYPE_CHARS || !wellFormed(value)) {
    throw new Error("accessibility_text_invalid");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Error("accessibility_text_invalid");
  }
  return value;
}

function safeOptional(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string" || !wellFormed(value)) return null;
  const clean = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim()
    .slice(0, maxChars);
  return clean || null;
}

/**
 * Filter a raw native enumeration down to windows a caller can meaningfully aim at, in top-most-first
 * order. Overlays (ours, another accessibility service's, the magnifier) are chrome that a gesture can
 * never be *for*; degenerate or wholly off-display rectangles cannot be hit at all.
 *
 * Note what is deliberately NOT filtered: a window whose package is not in the allowlist still appears.
 * Enumeration is not authorization — the caller needs to see the layout to reason about it, and the
 * allowlist decision happens per action in {@link windowAllowed}.
 */
export function normalizeWindows(raw: AndroidA11yNativeWindows): AndroidA11yWindowSnapshot {
  const screen =
    raw && raw.screen && positiveInteger(raw.screen.width) && positiveInteger(raw.screen.height)
      ? { width: raw.screen.width, height: raw.screen.height }
      : { width: 0, height: 0 };
  const list = Array.isArray(raw?.windows) ? raw.windows : [];
  const seen = new Set<number>();
  const windows = list
    .map((window) => normalizeWindow(window))
    .filter((window): window is AndroidA11yWindow => window !== null)
    .filter((window) => isAddressableWindow(window, screen))
    .filter((window) => !seen.has(window.windowId) && seen.add(window.windowId))
    .sort((a, b) => b.layer - a.layer || a.windowId - b.windowId)
    .slice(0, MAX_A11Y_WINDOWS);
  return { screen, windows };
}

export function isAddressableWindow(
  window: AndroidA11yWindow,
  screen: { width: number; height: number },
): boolean {
  if (!ADDRESSABLE_WINDOW_TYPES.includes(window.type)) return false;
  const { left, top, right, bottom } = window.bounds;
  if (right - left <= 0 || bottom - top <= 0) return false;
  if (screen.width <= 0 || screen.height <= 0) return true;
  // Some overlap with the display, or nothing dispatched into it could ever land.
  return left < screen.width && top < screen.height && right > 0 && bottom > 0;
}

/** The per-window allowlist decision, as a value. Unknown package ⇒ refuse; empty allowlist ⇒ refuse. */
export function windowAllowed(window: AndroidA11yWindow, allowedPackages: string[]): boolean {
  return window.packageName !== null && allowedPackages.includes(window.packageName);
}

/**
 * Window-normalized (0..1 of the window) → screen-normalized (0..1 of the display), which is what the
 * native wire carries. See the file header for why the API takes the window frame.
 */
export function windowPointToScreen(
  window: AndroidA11yWindow,
  screen: { width: number; height: number },
  x: number,
  y: number,
  xName = "x",
  yName = "y",
): { x: number; y: number } {
  const nx = unitCoordinate(x, xName);
  const ny = unitCoordinate(y, yName);
  if (!(screen.width > 0 && screen.height > 0)) throw new Error("accessibility_screen_unknown");
  const width = window.bounds.right - window.bounds.left;
  const height = window.bounds.bottom - window.bounds.top;
  if (width <= 0 || height <= 0) throw new Error("accessibility_window_degenerate");
  const px = window.bounds.left + Math.max(0, Math.min(nx * width, width - EDGE_INSET_PX));
  const py = window.bounds.top + Math.max(0, Math.min(ny * height, height - EDGE_INSET_PX));
  return { x: clamp01(px / screen.width), y: clamp01(py / screen.height) };
}

function normalizeWindow(value: AndroidA11yNativeWindow): AndroidA11yWindow | null {
  if (!value || typeof value !== "object") return null;
  if (!Number.isSafeInteger(value.windowId) || value.windowId < 0) return null;
  const bounds = value.bounds;
  if (!bounds || typeof bounds !== "object") return null;
  const edges = [bounds.left, bounds.top, bounds.right, bounds.bottom];
  if (!edges.every((edge) => typeof edge === "number" && Number.isFinite(edge))) return null;
  return {
    windowId: value.windowId,
    packageName:
      typeof value.packageName === "string" && PACKAGE_NAME.test(value.packageName)
        ? value.packageName
        : null,
    type: windowType(value.type),
    layer: typeof value.layer === "number" && Number.isFinite(value.layer) ? value.layer : 0,
    active: value.active === true,
    focused: value.focused === true,
    bounds: {
      left: Math.round(bounds.left),
      top: Math.round(bounds.top),
      right: Math.round(bounds.right),
      bottom: Math.round(bounds.bottom),
    },
  };
}

function windowType(value: unknown): AndroidA11yWindowType {
  switch (value) {
    case "application":
    case "system":
    case "input-method":
    case "split-screen-divider":
    case "accessibility-overlay":
      return value;
    default:
      return "other";
  }
}

function normalizeWindowId(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error("accessibility_window_id_invalid");
  }
  return value as number;
}

function unitCoordinate(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`accessibility_${name}_invalid`);
  }
  return value;
}

function canonicalCoordinate(value: unknown, dimension: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > dimension) {
    throw new Error(`accessibility_${name}_invalid`);
  }
  return value / dimension;
}

function boundedDelta(value: unknown, name: string): number {
  const number = value === undefined ? 0 : value;
  if (typeof number !== "number" || !Number.isFinite(number) || Math.abs(number) > 100_000) {
    throw new Error(`accessibility_${name}_invalid`);
  }
  return number;
}

function windowScope(value: unknown): { windowId?: number } {
  if (value === undefined || value === null) return {};
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error("accessibility_window_id_invalid");
  }
  return { windowId: value as number };
}

function globalActionName(value: unknown): "back" | "home" | "recents" | null {
  const key = typeof value === "string" ? value.toLowerCase() : "";
  if (key === "back" || key === "escape" || key === "esc") return "back";
  if (key === "home" || key === "super" || key === "meta") return "home";
  if (key === "recents" || key === "apps") return "recents";
  return null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 32_768;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (next < 0xdc00 || next > 0xdfff) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}
