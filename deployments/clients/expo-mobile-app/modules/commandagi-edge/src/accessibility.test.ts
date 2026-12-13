jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import { AndroidA11ySessionController } from "../../commandagi-a11y";
import type {
  AndroidA11yNativeStatus,
  CommandagiA11yNativeModule,
} from "../../commandagi-a11y/src/CommandagiA11yModule";
import {
  AndroidAccessibilityEdgeShim,
  makeAndroidAccessibilityEdgeIntegrations,
  parseInteraction,
} from "./accessibility";

const TOKEN = "12345678-1234-1234-1234-123456789abc";

function setup() {
  let status: AndroidA11yNativeStatus = {
    provider: "android-accessibility-service",
    platformSupported: true,
    osAuthorized: true,
    serviceConnected: true,
    notificationsEnabled: true,
    embodimentLocked: false,
    activePackageName: "com.private.allowed",
    sessionActive: false,
    allowedPackages: [],
    sessionExpiresAt: null,
  };
  const base = {
    isEnabled: jest.fn(async () => true),
    status: jest.fn(async () => ({ ...status, allowedPackages: [...status.allowedPackages] })),
    openSettings: jest.fn(async () => {}),
    openNotificationSettings: jest.fn(async () => {}),
    listControllableApps: jest.fn(async () => []),
    startSession: jest.fn(async (packages: string[]) => {
      status = {
        ...status,
        sessionActive: true,
        allowedPackages: packages,
        sessionExpiresAt: Date.now() + 30 * 60_000,
      };
      return { token: TOKEN, status: { ...status } };
    }),
    stopSession: jest.fn(async () => {
      status = { ...status, sessionActive: false, allowedPackages: [], sessionExpiresAt: null };
      return { ...status };
    }),
    captureTree: jest.fn(async () => ({
      packageName: "com.private.allowed",
      viewport: { width: 1080, height: 2400 },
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
  const module = base as unknown as jest.Mocked<CommandagiA11yNativeModule>;
  const session = new AndroidA11ySessionController(module);
  return { module, session, provider: new AndroidAccessibilityEdgeShim({ session }) };
}

describe("AndroidAccessibilityEdgeShim", () => {
  it("registers the exact concrete binding only when a controller is injected", () => {
    const { session } = setup();
    expect(makeAndroidAccessibilityEdgeIntegrations()).toEqual([]);
    expect(
      makeAndroidAccessibilityEdgeIntegrations({ session }).map(({ id, shim }) => [id, shim]),
    ).toEqual([["accessibility-automation", "accessibility/android-mobile-control-session"]]);
  });

  it("redacts package names and tokens from status", async () => {
    const { session, provider } = setup();
    await session.startFromForeground(["com.private.allowed"]);
    const result = (await provider.call("status", {})) as Record<string, unknown>;

    expect(result).toMatchObject({
      provider: "android-mobile-control-session",
      sessionEnabled: true,
      allowedPackageCount: 1,
      activePackageAllowed: true,
      maxTreeElements: 500,
      maxTreeBytes: 256 * 1024,
    });
    expect(result).not.toHaveProperty("allowedPackages");
    expect(result).not.toHaveProperty("activePackageName");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain("com.private.allowed");
  });

  it("keeps authorization and start local-only while remote stop is safe", async () => {
    const { session, provider } = setup();
    await expect(provider.call("authorize", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await expect(provider.call("start-session", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await session.startFromForeground(["com.private.allowed"]);
    await expect(provider.call("stop-session", {})).resolves.toMatchObject({
      sessionEnabled: false,
      allowedPackageCount: 0,
    });
  });

  it("returns a bounded current tree as selected data and executes a closed action schema", async () => {
    const { module, session, provider } = setup();
    await session.startFromForeground(["com.private.allowed"]);

    await expect(provider.call("tree", {})).resolves.toMatchObject({
      capturedAt: expect.any(Number),
      activePackageName: "com.private.allowed",
      source: "a11y-android",
      elements: [{ text: "Continue" }],
    });
    await expect(provider.call("interact", { action: "tap", x: 0.25, y: 0.75 })).resolves.toEqual({
      performed: true,
      action: "tap",
      activePackageAllowed: true,
    });
    // The trailing `null` is the foreground marker: no window named, display frame, unchanged path.
    expect(module.tap).toHaveBeenCalledWith(TOKEN, 0.25, 0.75, 1, null);
  });

  it("rejects unknown actions, extra fields, unsafe text, and invalid coordinates", () => {
    expect(() => parseInteraction({ action: "launch-app", packageName: "private" })).toThrow(
      "accessibility_action_invalid",
    );
    expect(() => parseInteraction({ action: "tap", x: 0.5, y: 0.5, secret: "hidden" })).toThrow(
      "accessibility_payload_unsupported",
    );
    expect(() => parseInteraction({ action: "tap", x: -1, y: 0.5 })).toThrow(
      "accessibility_x_invalid",
    );
    expect(() => parseInteraction({ action: "type-text", text: "safe\u202eunsafe" })).toThrow(
      "accessibility_text_invalid",
    );
  });
});
