jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import {
  ANDROID_CONTROL_REACH,
  getAndroidA11ySessionController,
  AndroidA11yControl,
  AndroidA11ySessionController,
  MAX_A11Y_TREE_BYTES,
  MAX_A11Y_TREE_ELEMENTS,
  boundedTree,
  normalizeWindows,
  windowAllowed,
  windowPointToScreen,
  type AndroidA11yWindow,
} from "../index";
import { __setNativeModuleForTests } from "./CommandagiA11yModule";
import type {
  AndroidA11yNativeStatus,
  AndroidA11yNativeWindows,
  CommandagiA11yNativeModule,
} from "./CommandagiA11yModule";

/**
 * A split-screen device, written down ONCE and read by both the fake native module and the assertions.
 *
 * 1080x2400 phone: the allowlisted app owns the TOP pane, a second app the owner never selected owns
 * the BOTTOM pane, the divider sits between them, and an accessibility overlay covers everything. The
 * numbers are the anchor — every coordinate expectation below is derived from these literals by hand,
 * never from the function under test.
 */
const SCREEN = { width: 1080, height: 2400 };
const TOP = { left: 0, top: 0, right: 1080, bottom: 1200 };
const BOTTOM = { left: 0, top: 1210, right: 1080, bottom: 2400 };

const NATIVE_WINDOWS: AndroidA11yNativeWindows = {
  screen: SCREEN,
  windows: [
    {
      windowId: 1,
      packageName: "com.example.allowed",
      type: "application",
      layer: 10,
      active: true,
      focused: true,
      bounds: TOP,
    },
    {
      windowId: 2,
      packageName: "com.example.other",
      type: "application",
      layer: 9,
      active: false,
      focused: false,
      bounds: BOTTOM,
    },
    {
      windowId: 3,
      packageName: "com.android.systemui",
      type: "split-screen-divider",
      layer: 11,
      active: false,
      focused: false,
      bounds: { left: 0, top: 1200, right: 1080, bottom: 1210 },
    },
    {
      windowId: 4,
      packageName: "com.commandagi.mobile",
      type: "accessibility-overlay",
      layer: 100,
      active: false,
      focused: false,
      bounds: { left: 0, top: 0, right: 1080, bottom: 2400 },
    },
    {
      windowId: 5,
      packageName: "com.example.collapsed",
      type: "application",
      layer: 8,
      active: false,
      focused: false,
      bounds: { left: 0, top: 0, right: 0, bottom: 0 },
    },
    {
      windowId: 6,
      packageName: "com.android.magnification",
      type: "other",
      layer: 90,
      active: false,
      focused: false,
      bounds: { left: 0, top: 0, right: 1080, bottom: 400 },
    },
  ],
};

function windowFixture(id: number): AndroidA11yWindow {
  const found = normalizeWindows(NATIVE_WINDOWS).windows.find((w) => w.windowId === id);
  if (!found) throw new Error(`fixture window ${id} is not addressable`);
  return found;
}

const TOKEN = "12345678-1234-1234-1234-123456789abc";

function nativeMock(overrides: Partial<CommandagiA11yNativeModule> = {}) {
  let state: AndroidA11yNativeStatus = {
    provider: "android-accessibility-service",
    platformSupported: true,
    osAuthorized: true,
    serviceConnected: true,
    notificationsEnabled: true,
    embodimentLocked: false,
    activePackageName: "com.example.allowed",
    sessionActive: false,
    allowedPackages: [],
    sessionExpiresAt: null,
  };
  const base = {
    isEnabled: jest.fn(async () => true),
    status: jest.fn(async () => ({ ...state, allowedPackages: [...state.allowedPackages] })),
    openSettings: jest.fn(async () => {}),
    openNotificationSettings: jest.fn(async () => {}),
    listControllableApps: jest.fn(async () => []),
    startSession: jest.fn(async (packages: string[]) => {
      state = {
        ...state,
        sessionActive: true,
        allowedPackages: [...packages],
        sessionExpiresAt: Date.now() + 30 * 60_000,
      };
      return { token: TOKEN, status: { ...state } };
    }),
    stopSession: jest.fn(async () => {
      state = { ...state, sessionActive: false, allowedPackages: [], sessionExpiresAt: null };
      return { ...state };
    }),
    listWindows: jest.fn(async () => ({
      screen: { ...NATIVE_WINDOWS.screen },
      windows: NATIVE_WINDOWS.windows.map((w) => ({ ...w, bounds: { ...w.bounds } })),
    })),
    captureTree: jest.fn(async (_token: string, windowId: number | null) => ({
      packageName: "com.example.allowed",
      viewport: { width: 1080, height: 2400 },
      windowId,
      elements: [
        {
          bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
          aria_role: "Button",
          text: "Continue",
        },
      ],
    })),
    tap: jest.fn(async () => true),
    longPress: jest.fn(async () => true),
    swipe: jest.fn(async () => true),
    typeText: jest.fn(async () => true),
    globalAction: jest.fn(async () => true),
  };
  const module = Object.assign(
    base,
    overrides,
  ) as unknown as jest.Mocked<CommandagiA11yNativeModule>;
  return { module, state: () => state };
}

describe("Android accessibility session", () => {
  it("is absent in a build whose manifest leaves the service out (the Play build)", () => {
    const { module } = nativeMock();
    __setNativeModuleForTests({ ...module, serviceDeclared: false });
    expect(getAndroidA11ySessionController()).toBeNull();
    __setNativeModuleForTests({ ...module, serviceDeclared: true });
    expect(getAndroidA11ySessionController()).not.toBeNull();
    __setNativeModuleForTests(null);
  });

  it("requires an explicit app selection and keeps the token inside checked native calls", async () => {
    const { module } = nativeMock();
    const session = new AndroidA11ySessionController(module);

    await expect(session.startFromForeground()).rejects.toThrow(
      "accessibility_app_selection_required",
    );
    await expect(session.startFromForeground(["com.example.allowed"])).resolves.toBe(true);
    expect(session.status()).toMatchObject({
      sessionEnabled: true,
      allowedPackages: ["com.example.allowed"],
    });

    await session.perform({ type: "tap", x: 0.25, y: 0.75, count: 1 });
    // The trailing `null` is the foreground marker: no window named, display frame, unchanged path.
    expect(module.tap).toHaveBeenCalledWith(TOKEN, 0.25, 0.75, 1, null);
  });

  it("closes local authority before native stop finishes", async () => {
    let finishStop: (() => void) | undefined;
    const base = nativeMock();
    base.module.stopSession.mockImplementation(
      async () =>
        new Promise<AndroidA11yNativeStatus>((resolve) => {
          finishStop = () =>
            resolve({
              ...base.state(),
              sessionActive: false,
              allowedPackages: [],
              sessionExpiresAt: null,
            });
        }),
    );
    const session = new AndroidA11ySessionController(base.module);
    await session.startFromForeground(["com.example.allowed"]);

    const stopping = session.stop();
    expect(session.status().sessionEnabled).toBe(false);
    finishStop?.();
    await stopping;
  });

  it("fails closed when native refuses an action instead of reporting actuator success", async () => {
    const { module } = nativeMock({ tap: jest.fn(async () => false) });
    const session = new AndroidA11ySessionController(module);
    await session.startFromForeground(["com.example.allowed"]);
    const control = new AndroidA11yControl(session);

    await expect(control.execute({ type: "click", x: 640, y: 400 })).rejects.toThrow(
      "accessibility_action_refused",
    );
    await expect(control.execute({ type: "move", x: 1, y: 1 })).rejects.toThrow(
      "accessibility_host_action_unsupported:move",
    );
  });

  it("deduplicates continuous trees while preserving on-demand capture", async () => {
    const { module } = nativeMock();
    const session = new AndroidA11ySessionController(module);
    await session.startFromForeground(["com.example.allowed"]);
    const control = new AndroidA11yControl(session);

    await expect(control.pull()).resolves.toMatchObject({ elements: [{ text: "Continue" }] });
    await expect(control.pull()).resolves.toBeNull();
    await expect(control.capture()).resolves.toMatchObject({ elements: [{ text: "Continue" }] });
  });

  it("bounds and normalizes hostile native trees", () => {
    const elements = Array.from({ length: 700 }, (_, index) => ({
      bbox: { x: -1, y: 0.2, width: 5, height: 0.1 },
      text: `${index}:${"x".repeat(2_000)}`,
    }));
    const capture = boundedTree({
      viewport: { width: 1080, height: 2400 },
      elements,
    });

    expect(capture.elements.length).toBeLessThanOrEqual(MAX_A11Y_TREE_ELEMENTS);
    expect(capture.elements[0]?.text?.length).toBeLessThanOrEqual(512);
    expect(new TextEncoder().encode(JSON.stringify(capture)).byteLength).toBeLessThanOrEqual(
      MAX_A11Y_TREE_BYTES,
    );
    expect(capture.elements[0]?.bbox).toEqual({ x: 0, y: 0.2, width: 1, height: 0.1 });
  });
});

/**
 * THE KEY THE NATIVE SIDE ACTUALLY EMITS.
 *
 * The status parser reads `embodimentLocked` as `!== false`, so a MISSING key means LOCKED — and the
 * Kotlin module emitted `deviceLocked` (a pre-rename name) until 2026-08-19. `startFromForeground()`
 * gates on that field, so the accessibility control session could never start on a real device.
 *
 * Every existing test passed throughout, because `nativeMock` above supplies the NEW name: the fake and
 * the native module had drifted apart and nothing compared them. These go through the CONTROLLER, so
 * they exercise the same path a device does, and they assert the direction — an unrecognised shape must
 * fail closed, and only the shape the native module actually emits may unlock.
 */
describe("the lock key the native module emits", () => {
  it("refuses to start when the lock field is ABSENT — a rename must fail closed", async () => {
    const mod = nativeMock({
      status: jest.fn(async () => {
        const { embodimentLocked, ...withoutKey } = {
          provider: "android-accessibility-service",
          platformSupported: true,
          osAuthorized: true,
          serviceConnected: true,
          notificationsEnabled: true,
          embodimentLocked: false,
          activePackageName: null,
          sessionActive: false,
          allowedPackages: [] as string[],
          sessionExpiresAt: null,
        };
        void embodimentLocked;
        return withoutKey as never;
      }),
    });
    const c = new AndroidA11ySessionController(mod.module);
    expect((await c.refresh()).embodimentLocked).toBe(true);
    expect(await c.startFromForeground(["com.example.allowed"])).toBe(false);
  });

  it("treats the OLD `deviceLocked` name as absent — which is exactly what shipped", async () => {
    const mod = nativeMock({
      status: jest.fn(
        async () =>
          ({
            provider: "android-accessibility-service",
            platformSupported: true,
            osAuthorized: true,
            serviceConnected: true,
            notificationsEnabled: true,
            deviceLocked: false,
            activePackageName: null,
            sessionActive: false,
            allowedPackages: [] as string[],
            sessionExpiresAt: null,
          }) as never,
      ),
    });
    const c = new AndroidA11ySessionController(mod.module);
    expect((await c.refresh()).embodimentLocked).toBe(true);
    expect(await c.startFromForeground(["com.example.allowed"])).toBe(false);
  });

  it("starts on the shape the native module emits NOW", async () => {
    const c = new AndroidA11ySessionController(nativeMock().module);
    expect((await c.refresh()).embodimentLocked).toBe(false);
    expect(await c.startFromForeground(["com.example.allowed"])).toBe(true);
  });
});

/**
 * WINDOW TARGETING.
 *
 * What is exercised here is the logic that decides WHERE a gesture goes and WHETHER it is allowed:
 * the addressable-window filter, the window→screen coordinate translation, the per-window allowlist,
 * and stale-id refusal. Every one of those runs entirely in TS against the injected native seam.
 *
 * ⟨needs real host⟩ for the half that cannot run here: that `getWindows()` reports two application
 * windows at all (it needs a device actually in split-screen, and the flag in
 * commandagi_a11y_config.xml to be live), that `dispatchGesture` at a translated screen point lands in
 * the intended pane, and that `findFocus(FOCUS_INPUT)` resolves inside a non-focused window. The
 * service-side re-validation in `gesturePoint()` — re-resolve the window, refuse if the point no longer
 * falls inside it — is Kotlin and is likewise unverified here.
 */
describe("addressable windows", () => {
  it("keeps what a caller can aim at, drops chrome, and orders top-most first", () => {
    const { screen, windows } = normalizeWindows(NATIVE_WINDOWS);

    expect(screen).toEqual(SCREEN);
    // 4 = accessibility overlay (chrome), 5 = zero area (unhittable), 6 = unknown type.
    expect(windows.map((w) => w.windowId)).toEqual([3, 1, 2]);
    expect(windows.map((w) => w.type)).toEqual([
      "split-screen-divider",
      "application",
      "application",
    ]);
  });

  it("ENUMERATES a window the owner never selected — seeing is not reaching", () => {
    const windows = normalizeWindows(NATIVE_WINDOWS).windows;
    const other = windows.find((w) => w.packageName === "com.example.other");

    // It must be listed: a caller cannot reason about a split-screen layout it cannot see.
    expect(other).toBeDefined();
    // And it must not be actionable.
    expect(windowAllowed(other!, ["com.example.allowed"])).toBe(false);
    expect(windowAllowed(windowFixture(1), ["com.example.allowed"])).toBe(true);
  });

  it("refuses a window whose package the service could not read, and an empty allowlist", () => {
    const unnamed: AndroidA11yWindow = { ...windowFixture(1), packageName: null };
    expect(windowAllowed(unnamed, ["com.example.allowed"])).toBe(false);
    expect(windowAllowed(windowFixture(1), [])).toBe(false);
  });
});

describe("window→screen coordinate translation", () => {
  /**
   * The anchor is Android's own contract, not this code: `getBoundsInScreen` is screen pixels and
   * `dispatchGesture` consumes screen pixels, so the correct screen point for window fraction f is
   * `bounds.left + f * width`. These expectations are computed from the BOTTOM literal by hand.
   */
  it("maps the centre of the bottom pane to the arithmetic centre of its screen rect", () => {
    const bottom = windowFixture(2);
    const point = windowPointToScreen(bottom, SCREEN, 0.5, 0.5);

    const expectedX = (BOTTOM.left + 0.5 * (BOTTOM.right - BOTTOM.left)) / SCREEN.width;
    const expectedY = (BOTTOM.top + 0.5 * (BOTTOM.bottom - BOTTOM.top)) / SCREEN.height;
    expect(point.x).toBeCloseTo(expectedX, 10);
    expect(point.y).toBeCloseTo(expectedY, 10);
    expect(point.y).toBeCloseTo(1805 / 2400, 10);
  });

  it("MUST-FAIL CONTROL: the untranslated numbers land in the WRONG app", () => {
    // 0.5/0.5 read from the bottom pane's tree, sent as if it were a display fraction, is y=1200 —
    // inside TOP, the other application. That is the bug this whole feature exists to prevent, so the
    // translated point must differ from the naive one and must not fall in TOP.
    const bottom = windowFixture(2);
    const translated = windowPointToScreen(bottom, SCREEN, 0.5, 0.5);
    const naiveY = 0.5 * SCREEN.height;

    expect(naiveY).toBeLessThanOrEqual(TOP.bottom);
    expect(translated.y * SCREEN.height).toBeGreaterThan(TOP.bottom);
    expect(translated.y).not.toBeCloseTo(0.5, 3);
  });

  it("keeps every corner of the window inside the window and out of its neighbour", () => {
    const bottom = windowFixture(2);
    for (const [nx, ny] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [0.5, 1],
    ] as const) {
      const { x, y } = windowPointToScreen(bottom, SCREEN, nx, ny);
      const px = x * SCREEN.width;
      const py = y * SCREEN.height;
      expect(px).toBeGreaterThanOrEqual(BOTTOM.left);
      expect(px).toBeLessThan(BOTTOM.right);
      expect(py).toBeGreaterThanOrEqual(BOTTOM.top);
      expect(py).toBeLessThan(BOTTOM.bottom);
      // …and specifically not in the pane above it.
      expect(py).toBeGreaterThan(TOP.bottom);
    }
  });

  it("rejects out-of-frame fractions and a degenerate window instead of clamping into a neighbour", () => {
    const bottom = windowFixture(2);
    expect(() => windowPointToScreen(bottom, SCREEN, 1.5, 0.5)).toThrow("accessibility_x_invalid");
    expect(() => windowPointToScreen(bottom, SCREEN, 0.5, -0.1)).toThrow("accessibility_y_invalid");
    expect(() => windowPointToScreen(bottom, { width: 0, height: 0 }, 0.5, 0.5)).toThrow(
      "accessibility_screen_unknown",
    );
    const collapsed: AndroidA11yWindow = {
      ...bottom,
      bounds: { left: 10, top: 10, right: 10, bottom: 10 },
    };
    expect(() => windowPointToScreen(collapsed, SCREEN, 0.5, 0.5)).toThrow(
      "accessibility_window_degenerate",
    );
  });
});

describe("targeting a window through the controller", () => {
  async function started() {
    const mock = nativeMock();
    const session = new AndroidA11ySessionController(mock.module);
    await session.startFromForeground(["com.example.allowed"]);
    return { ...mock, session };
  }

  it("translates into the named window and tells native which window it meant", async () => {
    const { module, session } = await started();
    await session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: 1 });

    const expectedY = (TOP.top + 0.5 * (TOP.bottom - TOP.top)) / SCREEN.height;
    expect(module.tap).toHaveBeenCalledWith(TOKEN, 0.5, expectedY, 1, 1);
  });

  it("leaves the foreground path byte-for-byte unchanged when no window is named", async () => {
    const { module, session } = await started();
    await session.perform({ type: "tap", x: 0.25, y: 0.75, count: 1 });
    await session.perform({ type: "swipe", x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.4, durationMs: 200 });
    await session.perform({ type: "type-text", text: "hello" });

    expect(module.tap).toHaveBeenCalledWith(TOKEN, 0.25, 0.75, 1, null);
    expect(module.swipe).toHaveBeenCalledWith(TOKEN, 0.1, 0.2, 0.3, 0.4, 200, null);
    expect(module.typeText).toHaveBeenCalledWith(TOKEN, "hello", null);
    // No window was named, so no enumeration was needed to answer the question.
    expect(module.listWindows).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED on a window whose app the owner never selected", async () => {
    const { module, session } = await started();

    // Window 2 exists, is visible, and is enumerated — and is a different app.
    await expect(
      session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: 2 }),
    ).rejects.toThrow("accessibility_window_not_allowed");
    await expect(session.capture({ windowId: 2 })).rejects.toThrow(
      "accessibility_window_not_allowed",
    );
    expect(module.tap).not.toHaveBeenCalled();
    expect(module.captureTree).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED on the divider too — a system package is not an allowlisted one", async () => {
    const { module, session } = await started();
    await expect(
      session.perform({ type: "long-press", x: 0.5, y: 0.5, windowId: 3 }),
    ).rejects.toThrow("accessibility_window_not_allowed");
    expect(module.longPress).not.toHaveBeenCalled();
  });

  it("REFUSES a stale window id rather than falling back to the foreground", async () => {
    const { module, session } = await started();

    await expect(
      session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: 999 }),
    ).rejects.toThrow("accessibility_window_not_found");
    // The refusal must be a refusal, not a redirect: nothing was dispatched anywhere.
    expect(module.tap).not.toHaveBeenCalled();
  });

  it("REFUSES a window that closed between one enumeration and the next", async () => {
    const { module, session } = await started();
    expect((await session.windows()).map((w) => w.windowId)).toEqual([3, 1, 2]);

    module.listWindows.mockImplementation(async () => ({
      screen: { ...SCREEN },
      windows: NATIVE_WINDOWS.windows
        .filter((w) => w.windowId !== 1)
        .map((w) => ({ ...w, bounds: { ...w.bounds } })),
    }));

    await expect(
      session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: 1 }),
    ).rejects.toThrow("accessibility_window_not_found");
    expect(module.tap).not.toHaveBeenCalled();
  });

  it("rejects a malformed window id before it reaches native", async () => {
    const { module, session } = await started();
    await expect(
      session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: 1.5 }),
    ).rejects.toThrow("accessibility_window_id_invalid");
    await expect(
      session.perform({ type: "tap", x: 0.5, y: 0.5, count: 1, windowId: -1 }),
    ).rejects.toThrow("accessibility_window_id_invalid");
    expect(module.tap).not.toHaveBeenCalled();
    expect(module.listWindows).not.toHaveBeenCalled();
  });

  it("scopes a tree read to the window and treats a non-echo as a vanished window", async () => {
    const { module, session } = await started();
    await expect(session.capture({ windowId: 1 })).resolves.toMatchObject({
      elements: [{ text: "Continue" }],
    });
    expect(module.captureTree).toHaveBeenCalledWith(TOKEN, 1);

    // The service resolved something OTHER than what we named (or nothing at all). An empty-looking
    // tree from the wrong window is exactly the silent-wrong-app failure, so it must throw.
    module.captureTree.mockImplementation(async () => ({
      packageName: "com.example.allowed",
      viewport: { width: 1080, height: 1200 },
      windowId: null,
      elements: [],
    }));
    await expect(session.capture({ windowId: 1 })).rejects.toThrow(
      "accessibility_window_not_found",
    );
  });

  it("carries a window id through the Host control action vocabulary", async () => {
    const { module, session } = await started();
    const control = new AndroidA11yControl(session);

    await control.execute({ type: "click", x: 640, y: 400, windowId: 1 });
    const expectedY = (TOP.top + (400 / 800) * (TOP.bottom - TOP.top)) / SCREEN.height;
    expect(module.tap).toHaveBeenCalledWith(TOKEN, 0.5, expectedY, 1, 1);

    await expect(control.execute({ type: "click", x: 1, y: 1, windowId: "1" })).rejects.toThrow(
      "accessibility_window_id_invalid",
    );
  });

  it("keeps system navigation display-wide — there is no window to aim it at", async () => {
    const { module, session } = await started();
    await session.perform({ type: "global", name: "back" });
    expect(module.globalAction).toHaveBeenCalledWith(TOKEN, "back");
  });
});

/**
 * The reach table is the thing a future reader consults before spending a day on (b). It must keep
 * saying no, and it must say WHY — a row that quietly became `supported` or lost its reason would send
 * someone after a signature|privileged permission.
 */
describe("declared reach", () => {
  it("states offscreen virtual displays as BLOCKED, with the permission that blocks them", () => {
    const offscreen = ANDROID_CONTROL_REACH.find((r) => r.id === "offscreen-virtual-display");
    expect(offscreen?.support.status).toBe("blocked");
    expect(offscreen?.support).toHaveProperty("reason");
    const reason = (offscreen?.support as { reason: string }).reason;
    expect(reason).toContain("ADD_TRUSTED_DISPLAY");
    expect(reason).toContain("signature|privileged");
  });

  it("states the two things that DO work, and covers every reach id exactly once", () => {
    expect(ANDROID_CONTROL_REACH.map((r) => [r.id, r.support.status])).toEqual([
      ["foreground-app", "supported"],
      ["offscreen-virtual-display", "blocked"],
      ["multi-window", "supported"],
    ]);
  });

  it("is carried on the session status so a surface never has to import the table", async () => {
    const session = new AndroidA11ySessionController(nativeMock().module);
    expect(session.status().reach).toBe(ANDROID_CONTROL_REACH);
    expect((await session.refresh()).reach).toBe(ANDROID_CONTROL_REACH);
  });
});
