jest.mock("expo-notifications", () => ({
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("react-native-web/dist/exports/AppState", () => ({ currentState: "active" }), {
  virtual: true,
});
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android", isPad: false }), {
  virtual: true,
});

import {
  ExpoMobilePushNotificationsShim,
  MobilePushNotificationsController,
  type MobilePushEnrollmentInput,
  type MobilePushEnrollmentView,
  type MobilePushNotificationsBackend,
} from "./mobilePushNotifications";

class FakeSecureStore {
  value: string | null = null;
  readonly getItemAsync = jest.fn(async () => this.value);
  readonly setItemAsync = jest.fn(async (_key: string, value: string) => {
    this.value = value;
  });
  readonly deleteItemAsync = jest.fn(async () => {
    this.value = null;
  });
}

class FakeNotifications {
  readonly IosAuthorizationStatus = {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  };
  permission = permission("granted");
  token = "ExpoPushToken[private-token-1]";
  readonly getPermissionsAsync = jest.fn(async () => this.permission);
  readonly requestPermissionsAsync = jest.fn(async () => this.permission);
  readonly getExpoPushTokenAsync = jest.fn(async () => ({ data: this.token }));
}

class FakeBackend implements MobilePushNotificationsBackend {
  sequence = 0;
  current = new Map<string, MobilePushEnrollmentView>();
  readonly enroll = jest.fn(async (input: MobilePushEnrollmentInput) => {
    const createdAt = 1_000 + ++this.sequence;
    const view: MobilePushEnrollmentView = {
      enrollmentId: `enrollment-${this.sequence}`,
      embodimentId: input.embodimentId,
      projectId: input.projectId,
      platform: input.platform,
      previewMode: input.previewMode,
      soundEnabled: input.soundEnabled,
      status: "active",
      generation: 1,
      createdAt,
      updatedAt: createdAt,
    };
    this.current.set(view.enrollmentId, view);
    return view;
  });
  readonly updatePolicy = jest.fn(
    async (
      enrollmentId: string,
      policy: { previewMode: "generic" | "title-only" | "full"; soundEnabled: boolean },
    ) => {
      const current = this.required(enrollmentId);
      const view = { ...current, ...policy, updatedAt: current.updatedAt + 1 };
      this.current.set(enrollmentId, view);
      return view;
    },
  );
  readonly rotate = jest.fn(
    async (enrollmentId: string, input: { projectId: string; token: string }) => {
      if (!input.token.includes("private-token")) throw new Error("bad token");
      const current = this.required(enrollmentId);
      const view = {
        ...current,
        projectId: input.projectId,
        generation: current.generation + 1,
        updatedAt: current.updatedAt + 1,
      };
      this.current.set(enrollmentId, view);
      return view;
    },
  );
  readonly revoke = jest.fn(async (enrollmentId: string) => {
    this.current.delete(enrollmentId);
  });

  private required(id: string): MobilePushEnrollmentView {
    const value = this.current.get(id);
    if (!value) throw new Error("missing");
    return value;
  }
}

function permission(status: "granted" | "denied" | "undetermined", iosStatus?: number) {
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

function makeController(
  options: {
    backend?: FakeBackend | null;
    files?: FakeSecureStore;
    notifications?: FakeNotifications;
    foreground?: boolean;
    platform?: "android" | "ios" | "ipados" | "unsupported";
  } = {},
) {
  const backend = options.backend === undefined ? new FakeBackend() : options.backend;
  const files = options.files ?? new FakeSecureStore();
  const notifications = options.notifications ?? new FakeNotifications();
  let foreground = options.foreground ?? true;
  const controller = new MobilePushNotificationsController({
    backend,
    secureStore: files,
    notifications: notifications as never,
    platform: options.platform ?? "android",
    foreground: () => foreground,
  });
  return {
    backend,
    files,
    notifications,
    controller,
    setForeground(value: boolean) {
      foreground = value;
    },
  };
}

const PROJECT_1 = "5f93f2c5-b987-48fe-a61e-19b1ddba69c2";
const PROJECT_2 = "7e44b3d8-59ba-4d87-b1bd-25c0649cae15";

const enabled = {
  enabled: true as const,
  embodimentId: "phone-embodiment-1",
  projectId: PROJECT_1,
};

describe("MobilePushNotificationsController", () => {
  it("is off by default and exposes no remote enrollment authority", async () => {
    const context = makeController({ backend: null });
    const provider = new ExpoMobilePushNotificationsShim(context.controller);
    expect([provider.id, provider.shim]).toEqual([
      "mobile-push-notifications",
      "mobile-push-notifications/expo",
    ]);
    await expect(provider.available()).resolves.toBe(false);
    await expect(provider.call("authorize", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await expect(provider.call("disconnect", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    await expect(provider.call("rotate", {})).rejects.toThrow("user_initiated_operation_required");
    await expect(provider.call("status", {})).resolves.toMatchObject({
      ownerEnabled: false,
      enrolled: false,
      effective: false,
      previewMode: "generic",
      soundEnabled: false,
      delivery: "authenticated-cloud-attempt-best-effort",
      receipts: "none",
    });
  });

  it("requests OS permission only from an explicit foreground owner enable", async () => {
    const context = makeController({ foreground: false });
    await context.controller.status();
    expect(context.notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await expect(context.controller.configureFromForeground(enabled)).rejects.toThrow(
      "mobile_push_not_foreground",
    );
    expect(context.notifications.requestPermissionsAsync).not.toHaveBeenCalled();

    context.setForeground(true);
    context.notifications.permission = permission("denied");
    await expect(context.controller.configureFromForeground(enabled)).resolves.toMatchObject({
      permissionGranted: false,
      ownerEnabled: false,
    });
    expect(context.notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(context.notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(context.backend!.enroll).not.toHaveBeenCalled();
  });

  it("enrolls exact platform/embodiment/project policy without persisting or returning the token", async () => {
    const context = makeController();
    const status = await context.controller.configureFromForeground({
      ...enabled,
      previewMode: "title-only",
      soundEnabled: true,
    });

    expect(context.notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({
      projectId: PROJECT_1,
    });
    expect(context.backend!.enroll).toHaveBeenCalledWith({
      embodimentId: "phone-embodiment-1",
      projectId: PROJECT_1,
      token: "ExpoPushToken[private-token-1]",
      platform: "android",
      previewMode: "title-only",
      soundEnabled: true,
    });
    expect(status).toMatchObject({
      available: true,
      permissionGranted: true,
      ownerEnabled: true,
      enrolled: true,
      effective: true,
      enrollmentId: "enrollment-1",
      generation: 1,
      embodimentId: "phone-embodiment-1",
      projectId: PROJECT_1,
      platform: "android",
      previewMode: "title-only",
      soundEnabled: true,
      enrollmentStatus: "active",
      receipts: "none",
    });
    expect(JSON.stringify(status)).not.toContain("private-token");
    expect(context.files.value).not.toContain("private-token");
    expect(context.files.value).toContain("enrollment-1");
  });

  it("reloads bounded enrollment metadata and reports permission truthfully", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    context.notifications.permission = permission("denied");
    const restarted = makeController({
      backend: context.backend,
      files: context.files,
      notifications: context.notifications,
    });
    await expect(restarted.controller.status()).resolves.toMatchObject({
      ownerEnabled: true,
      enrolled: true,
      permissionGranted: false,
      effective: false,
      enrollmentId: "enrollment-1",
    });
    expect(context.backend!.enroll).toHaveBeenCalledTimes(1);
  });

  it("reports unreadable enrollment metadata as unknown rather than falsely disconnected", async () => {
    const files = new FakeSecureStore();
    files.value = "{not-valid-json";
    const context = makeController({ files });
    await expect(context.controller.status()).resolves.toMatchObject({
      available: false,
      storageAvailable: false,
      ownerEnabled: false,
      enrollmentStatus: "unknown",
    });
    await expect(context.controller.available()).resolves.toBe(false);

    await expect(context.controller.configureFromForeground({ enabled: false })).rejects.toThrow(
      "mobile_push_enrollment_state_unknown",
    );
  });

  it("rotates and refreshes without opening the permission prompt", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    context.notifications.requestPermissionsAsync.mockClear();
    context.notifications.token = "ExpoPushToken[private-token-2]";

    await context.controller.rotateFromForeground(PROJECT_2);
    await context.controller.refresh();
    expect(context.notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(context.notifications.getPermissionsAsync).toHaveBeenCalledTimes(2);
    expect(context.backend!.rotate).toHaveBeenNthCalledWith(1, "enrollment-1", {
      projectId: PROJECT_2,
      token: "ExpoPushToken[private-token-2]",
    });
    expect(context.backend!.rotate).toHaveBeenNthCalledWith(2, "enrollment-1", {
      projectId: PROJECT_2,
      token: "ExpoPushToken[private-token-2]",
    });
    expect(context.files.value).not.toContain("private-token");
  });

  it("updates owner preview/sound policy on an existing scoped enrollment", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    await context.controller.configureFromForeground({
      ...enabled,
      previewMode: "full",
      soundEnabled: true,
    });
    expect(context.backend!.rotate).toHaveBeenCalledTimes(1);
    expect(context.backend!.updatePolicy).toHaveBeenCalledWith("enrollment-1", {
      previewMode: "full",
      soundEnabled: true,
    });
    await expect(context.controller.status()).resolves.toMatchObject({
      previewMode: "full",
      soundEnabled: true,
    });
  });

  it("replaces a changed embodiment scope and revokes the old enrollment", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    await context.controller.configureFromForeground({
      ...enabled,
      embodimentId: "phone-embodiment-2",
    });
    expect(context.backend!.enroll).toHaveBeenCalledTimes(2);
    expect(context.backend!.revoke).toHaveBeenCalledWith("enrollment-1");
    await expect(context.controller.status()).resolves.toMatchObject({
      enrollmentId: "enrollment-2",
      embodimentId: "phone-embodiment-2",
    });
  });

  it("foreground disable and sign-out reset revoke before deleting local metadata", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    await context.controller.configureFromForeground({ enabled: false });
    expect(context.backend!.revoke).toHaveBeenCalledWith("enrollment-1");
    expect(context.files.value).toBeNull();
    await expect(context.controller.status()).resolves.toMatchObject({
      ownerEnabled: false,
      enrollmentStatus: "disabled",
    });

    await context.controller.configureFromForeground(enabled);
    await context.controller.reset();
    expect(context.backend!.revoke).toHaveBeenCalledWith("enrollment-2");
    expect(context.files.value).toBeNull();
  });

  it("preserves enrollment metadata when cloud revocation fails", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    context.backend!.revoke.mockRejectedValueOnce(new Error("raw backend secret"));
    await expect(context.controller.configureFromForeground({ enabled: false })).rejects.toThrow(
      "mobile_push_revocation_failed",
    );
    expect(context.files.value).toContain("enrollment-1");
    await expect(context.controller.status()).resolves.toMatchObject({
      ownerEnabled: true,
      enrollmentId: "enrollment-1",
    });
  });

  it("rejects malformed scopes, tokens, responses, and extra remote payload", async () => {
    const context = makeController();
    await expect(
      context.controller.configureFromForeground({
        ...enabled,
        projectId: "not-a-project-uuid",
      }),
    ).rejects.toThrow("mobile_push_project_id_invalid");
    await expect(
      context.controller.configureFromForeground({
        ...enabled,
        embodimentId: "bad embodiment",
      }),
    ).rejects.toThrow("mobile_push_embodiment_id_invalid");
    context.notifications.token = "not-an-expo-token";
    await expect(context.controller.configureFromForeground(enabled)).rejects.toThrow(
      "mobile_push_token_unavailable",
    );
    context.notifications.token = "ExpoPushToken[private-token-1]";
    context.backend!.enroll.mockResolvedValueOnce({
      ...(await context.backend!.enroll({
        embodimentId: "wrong-embodiment",
        projectId: PROJECT_1,
        token: context.notifications.token,
        platform: "android",
        previewMode: "generic",
        soundEnabled: false,
      })),
      embodimentId: "wrong-embodiment",
    });
    await expect(context.controller.configureFromForeground(enabled)).rejects.toThrow(
      "mobile_push_enrollment_response_invalid",
    );
    await expect(context.controller.call("status", { token: "leak" })).rejects.toThrow(
      "mobile_push_payload_unsupported",
    );
  });

  it("rejects a rotation response that does not advance enrollment generation", async () => {
    const context = makeController();
    await context.controller.configureFromForeground(enabled);
    context.backend!.rotate.mockImplementationOnce(async (enrollmentId) => {
      return context.backend!.current.get(enrollmentId)!;
    });
    await expect(context.controller.rotateFromForeground()).rejects.toThrow(
      "mobile_push_enrollment_response_invalid",
    );
    await expect(context.controller.status()).resolves.toMatchObject({
      enrollmentId: "enrollment-1",
      generation: 1,
    });
  });

  it.each([
    [2, "authorized", true],
    [3, "provisional", true],
    [4, "ephemeral", true],
    [1, "denied", false],
    [0, "not-determined", false],
  ] as const)("normalizes Apple permission %s as %s", async (ios, status, granted) => {
    const context = makeController({ platform: "ipados" });
    context.notifications.permission = permission(
      granted ? "granted" : ios === 0 ? "undetermined" : "denied",
      ios,
    );
    await expect(context.controller.status()).resolves.toMatchObject({
      platform: "ipados",
      permissionStatus: status,
      permissionGranted: granted,
    });
  });
});
